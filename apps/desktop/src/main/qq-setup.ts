import {
  QQ_ONEBOT_PLUGIN_ID,
  type DesktopLocalHostBridge,
  type DesktopLocalHostState,
  type QQClientChoice,
  type QQSetupAccount,
  type QQSetupProgress,
  type QQSetupState,
  type Result,
} from '@pet/contracts';
import { exactKeys, KernelFault, type ConfigStore } from '@pet/host-kernel';

const identity = { pluginId: 'host.qq-setup', instanceId: 'default' };
type SavedProgress = QQSetupProgress & { progressRevision: number };
const unwrap = <T>(result: Result<T>): T => {
  if (!result.ok) throw new KernelFault(result.error.code);
  return result.value;
};
export const isQQSetupSelection = (value: unknown): value is QQClientChoice | null =>
  value === null || value === 'napcat' || value === 'snowluma' || value === 'existing';

function currentSource(host: DesktopLocalHostState) {
  if (host.phase !== 'running' || !host.view) return null;
  const row = host.view.sources.find(
    (source) => source.protocol === 'onebot-v11' && source.sourcePluginId === QQ_ONEBOT_PLUGIN_ID,
  );
  if (row?.settings.protocol !== 'onebot-v11') return null;
  return { row, settings: row.settings, target: host.view.identity };
}

function reverseUrl(host: string, port: number, path: string): string {
  if (!port || host === '0.0.0.0' || host === '::' || host === '[::]') return '';
  const address = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `ws://${address}:${port}${path}`;
}

/** Main owns the choice and deferral. The daemon owns the account and transport. */
export class QQSetupController {
  #current: SavedProgress | undefined;
  #writing = false;
  constructor(
    private readonly options: {
      store: ConfigStore;
      host: Pick<DesktopLocalHostBridge, 'getState' | 'start' | 'saveSource'>;
      packageInstalled: boolean;
      freshProfile(): boolean;
      changed(): void;
    },
  ) {}

  private async readProgress(): Promise<SavedProgress> {
    const stored = await this.options.store.read(identity);
    if (!stored) return { selection: null, deferred: false, progressRevision: 0 };
    const { selection, deferred } = stored.data;
    if (
      stored.schemaVersion !== 1 ||
      !exactKeys(stored.data, ['selection', 'deferred']) ||
      !isQQSetupSelection(selection) ||
      typeof deferred !== 'boolean'
    )
      throw new KernelFault('invalid-input');
    return { selection, deferred, progressRevision: stored.revision };
  }

  private async snapshot() {
    if (!this.#current) {
      const loaded = await this.readProgress();
      this.#current ??= loaded;
    }
    // Capture both Main-owned snapshots in the same turn before awaiting host readback.
    const progress = this.#current;
    const host = unwrap(await this.options.host.getState());
    const live = currentSource(host);
    const installed = host.phase === 'running' ? live !== null : this.options.packageInstalled;
    return { progress, host, live, installed };
  }

  async getState(): Promise<QQSetupState> {
    const { progress, host, live, installed } = await this.snapshot();
    const autoPrompt =
      installed &&
      progress.selection === null &&
      !progress.deferred &&
      (live
        ? !live.settings.accountId &&
          !live.row.desiredEnabled &&
          !live.row.credential.available &&
          live.row.configRevision <= 1
        : host.phase === 'stopped' && this.options.freshProfile());
    return {
      ...progress,
      revision: host.revision + progress.progressRevision,
      installed,
      autoPrompt,
      hostPhase: host.phase,
      source: live && {
        hostId: live.target.hostId,
        bootId: live.target.bootId,
        configRevision: live.row.configRevision,
        appliedRevision: live.row.appliedRevision,
        accountId: live.settings.accountId,
        reverseUrl: reverseUrl(
          live.settings.listenHost,
          live.settings.listenPort,
          live.settings.path,
        ),
        phase: live.row.phase,
      },
    };
  }

  // A selection change in the other window cannot overtake an account save or explicit start.
  private async change(
    expectedRevision: number,
    action: (progress: SavedProgress, live: ReturnType<typeof currentSource>) => Promise<void>,
  ): Promise<void> {
    if (this.#writing) throw new KernelFault('conflict');
    this.#writing = true;
    try {
      const { progress, installed, live } = await this.snapshot();
      if (progress.progressRevision !== expectedRevision) throw new KernelFault('conflict');
      if (!installed) throw new KernelFault('not-ready');
      await action(progress, live);
    } finally {
      this.#writing = false;
    }
  }

  updateProgress({
    selection,
    deferred,
    expectedRevision,
  }: QQSetupProgress & { expectedRevision: number }) {
    return this.change(expectedRevision, async (previous) => {
      if (selection === previous.selection && deferred === previous.deferred) return;
      const next = { selection, deferred, progressRevision: expectedRevision + 1 };
      const saved = await this.options.store.compareAndSet(identity, expectedRevision || null, {
        ...identity,
        format: 1,
        schemaVersion: 1,
        revision: next.progressRevision,
        data: { selection, deferred },
      });
      this.#current = saved ? next : undefined;
      this.options.changed();
      if (!saved) throw new KernelFault('conflict');
    });
  }

  prepare(input: { expectedRevision: number }) {
    return this.change(input.expectedRevision, async (progress) => {
      if (!progress.selection || progress.deferred) throw new KernelFault('not-ready');
      const started = unwrap(await this.options.host.start());
      if (!currentSource(started)) throw new KernelFault(started.error?.code ?? 'not-ready');
    });
  }

  saveAccount(input: QQSetupAccount) {
    return this.change(input.expectedProgressRevision, async (progress, live) => {
      if (!progress.selection || progress.deferred) throw new KernelFault('not-ready');
      if (!live || live.target.hostId !== input.hostId || live.target.bootId !== input.bootId)
        throw new KernelFault('stale-owner');
      if (live.row.configRevision !== input.expectedConfigRevision)
        throw new KernelFault('conflict');
      const saved = unwrap(
        await this.options.host.saveSource({
          hostId: input.hostId,
          bootId: input.bootId,
          protocol: 'onebot-v11',
          expectedRevision: input.expectedConfigRevision,
          settings: { ...live.settings, accountId: input.accountId },
        }),
      );
      if (saved.error) throw new KernelFault(saved.error.code);
    });
  }
}
