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
import { exactKeys, KernelFault, record, type ConfigStore } from '@pet/host-kernel';
import { parseWebAddress } from '../web-address.js';

const identity = { pluginId: 'host.qq-setup', instanceId: 'default' };
const firstInvitationIdentity = { pluginId: 'host.qq-first-invitation', instanceId: 'default' };
type ManagementUrls = Partial<Record<QQClientChoice, string>>;
type SavedProgress = QQSetupProgress & { progressRevision: number; managementUrls: ManagementUrls };
const unwrap = <T>(result: Result<T>): T => {
  if (!result.ok) throw new KernelFault(result.error.code);
  return result.value;
};
export const isQQSetupSelection = (value: unknown): value is QQClientChoice | null =>
  value === null || value === 'napcat' || value === 'snowluma' || value === 'existing';

function managementAddress(input: string): string {
  const url = parseWebAddress(input);
  if (!url) throw new KernelFault('invalid-input');
  return url.href;
}

function currentSource(host: DesktopLocalHostState) {
  if (host.phase !== 'running' || !host.view) return null;
  const row = host.view.sources.find(
    (source) => source.protocol === 'onebot-v11' && source.sourcePluginId === QQ_ONEBOT_PLUGIN_ID,
  );
  if (row?.settings.protocol !== 'onebot-v11') return null;
  return { row, settings: row.settings, target: host.view.identity };
}

function isInitialSource({ row, settings }: NonNullable<ReturnType<typeof currentSource>>) {
  return (
    !settings.accountId &&
    !row.desiredEnabled &&
    !row.credential.available &&
    row.configRevision <= 1
  );
}

function reverseUrl(host: string, port: number, path: string): string {
  if (!port || host === '0.0.0.0' || host === '::' || host === '[::]') return '';
  const address = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `ws://${address}:${port}${path}`;
}

/** Main stores setup progress and service URLs. The daemon owns the account and transport. */
export class QQSetupController {
  #current: SavedProgress | undefined;
  #firstInvitationRetired = false;
  #retiringFirstInvitation: Promise<void> | undefined;
  #writing = false;
  constructor(
    private readonly options: {
      store: ConfigStore;
      host: Pick<DesktopLocalHostBridge, 'getState' | 'start' | 'saveSource'>;
      packageInstalled: boolean;
      freshProfile(): boolean;
      openExternal(url: string): Promise<void>;
      changed(): void;
    },
  ) {}

  // Called only after the attach-only probe confirmed there is no running host to read.
  async recordFirstInvitation(signal: AbortSignal): Promise<void> {
    if (!this.options.packageInstalled || !this.options.freshProfile()) return;
    const previous = await this.readFirstInvitation();
    signal.throwIfAborted();
    if (previous || !this.options.freshProfile()) return;
    if (
      !(await this.options.store.compareAndSet(
        firstInvitationIdentity,
        null,
        {
          ...firstInvitationIdentity,
          format: 1,
          schemaVersion: 1,
          revision: 1,
          data: { recorded: true },
        },
        signal,
      ))
    )
      throw new KernelFault('conflict');
  }

  async observeLocalHost(host: DesktopLocalHostState): Promise<void> {
    const live = currentSource(host);
    if (!live || isInitialSource(live)) return;
    this.#firstInvitationRetired = true;
    this.#retiringFirstInvitation ??= (async () => {
      const previous = await this.readFirstInvitation();
      if (!previous || previous.data['recorded'] !== true) return;
      if (
        !(await this.options.store.compareAndSet(firstInvitationIdentity, previous.revision, {
          ...previous,
          revision: previous.revision + 1,
          data: { recorded: false },
        }))
      )
        throw new KernelFault('conflict');
    })();
    try {
      await this.#retiringFirstInvitation;
    } catch (error) {
      this.#retiringFirstInvitation = undefined;
      throw error;
    }
  }

  private async readFirstInvitation() {
    const value = await this.options.store.read(firstInvitationIdentity);
    if (
      value &&
      (value.schemaVersion !== 1 ||
        !exactKeys(value.data, ['recorded']) ||
        typeof value.data['recorded'] !== 'boolean')
    )
      throw new KernelFault('invalid-input');
    return value;
  }

  private async unconfirmedFirstInvitation(host: DesktopLocalHostState, progress: SavedProgress) {
    if (host.phase === 'stopped' && this.options.freshProfile()) return true;
    if (this.#firstInvitationRetired || progress.selection !== null || progress.deferred)
      return false;
    const record = await this.readFirstInvitation();
    return !this.#firstInvitationRetired && record?.data['recorded'] === true;
  }

  private async readProgress(): Promise<SavedProgress> {
    const stored = await this.options.store.read(identity);
    const managementUrls: ManagementUrls = {};
    if (!stored) return { selection: null, deferred: false, progressRevision: 0, managementUrls };
    const { selection, deferred } = stored.data;
    if (!isQQSetupSelection(selection) || typeof deferred !== 'boolean')
      throw new KernelFault('invalid-input');
    const fields = ['selection', 'deferred'];
    if (stored.schemaVersion === 2) {
      fields.push('managementUrls');
      const urls = record(stored.data['managementUrls'] ?? null);
      if (!urls) throw new KernelFault('invalid-input');
      for (const [client, url] of Object.entries(urls)) {
        if (!isQQSetupSelection(client) || typeof url !== 'string')
          throw new KernelFault('invalid-input');
        managementUrls[client] = managementAddress(url);
      }
    } else if (stored.schemaVersion !== 1) throw new KernelFault('invalid-input');
    if (!exactKeys(stored.data, fields)) throw new KernelFault('invalid-input');
    return { selection, deferred, progressRevision: stored.revision, managementUrls };
  }

  private async snapshot() {
    if (!this.#current) {
      const loaded = await this.readProgress();
      this.#current ??= loaded;
    }
    // Keep the progress revision paired with the host read started for this snapshot.
    const progress = this.#current;
    const host = unwrap(await this.options.host.getState());
    const live = currentSource(host);
    const installed = host.phase === 'running' ? live !== null : this.options.packageInstalled;
    return { progress, host, live, installed };
  }

  async invitationState() {
    const { progress, host, live, installed } = await this.snapshot();
    // A saved first-run fact covers the interval before an authoritative source view arrives.
    const accountConfigured = live
      ? Boolean(live.settings.accountId)
      : (await this.unconfirmedFirstInvitation(host, progress))
        ? false
        : null;
    return { installed, deferred: progress.deferred, accountConfigured };
  }

  async getState(): Promise<QQSetupState> {
    const { progress, host, live, installed } = await this.snapshot();
    const autoPrompt =
      installed &&
      progress.selection === null &&
      !progress.deferred &&
      (live ? isInitialSource(live) : await this.unconfirmedFirstInvitation(host, progress));
    return {
      selection: progress.selection,
      deferred: progress.deferred,
      progressRevision: progress.progressRevision,
      managementUrl: (progress.selection && progress.managementUrls[progress.selection]) ?? null,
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

  private async persist({ selection, deferred, managementUrls, progressRevision }: SavedProgress) {
    const data = { selection, deferred, managementUrls };
    const revision = progressRevision + 1;
    const saved = await this.options.store.compareAndSet(identity, progressRevision || null, {
      ...identity,
      format: 1,
      schemaVersion: 2,
      revision,
      data,
    });
    this.#current = saved ? { ...data, progressRevision: revision } : undefined;
    this.options.changed();
    if (!saved) throw new KernelFault('conflict');
  }

  updateProgress({
    selection,
    deferred,
    expectedRevision,
  }: QQSetupProgress & { expectedRevision: number }) {
    return this.change(expectedRevision, async (previous) => {
      if (selection === previous.selection && deferred === previous.deferred) return;
      await this.persist({ ...previous, selection, deferred });
    });
  }

  saveManagementUrl(input: { expectedRevision: number; url: string | null }) {
    return this.change(input.expectedRevision, async (progress) => {
      const { selection } = progress;
      if (!selection) throw new KernelFault('not-ready');
      const url = input.url === null ? null : managementAddress(input.url);
      if ((progress.managementUrls[selection] ?? null) === url) return;
      const managementUrls = { ...progress.managementUrls };
      if (url === null) delete managementUrls[selection];
      else managementUrls[selection] = url;
      await this.persist({ ...progress, managementUrls });
    });
  }

  openManagement(input: { expectedRevision: number }) {
    return this.change(input.expectedRevision, async ({ selection, managementUrls }) => {
      const url = selection && managementUrls[selection];
      if (!url) throw new KernelFault('not-ready');
      await this.options.openExternal(url);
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
