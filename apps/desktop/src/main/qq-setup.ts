import {
  QQ_OFFICIAL_PLUGIN_ID,
  QQ_ONEBOT_PLUGIN_ID,
  type DesktopLocalHostBridge,
  type DesktopLocalHostState,
  type QQClientChoice,
  type QQSetupAccount,
  type QQSetupOfficialCommand,
  type QQSetupOfficialTarget,
  type QQSetupProgress,
  type QQSetupState,
  type QQSourceView,
  type Result,
} from '@pet/contracts';
import { exactKeys, KernelFault, record, type ConfigStore } from '@pet/host-kernel';
import { parseWebAddress } from '../web-address.js';

const identity = { pluginId: 'host.qq-setup', instanceId: 'default' };
const firstInvitationIdentity = { pluginId: 'host.qq-first-invitation', instanceId: 'default' };
type OneBotChoice = Exclude<QQClientChoice, 'official'>;
type ManagementUrls = Partial<Record<OneBotChoice, string>>;
type SavedProgress = QQSetupProgress & { progressRevision: number; managementUrls: ManagementUrls };
const unwrap = <T>(result: Result<T>): T => {
  if (!result.ok) throw new KernelFault(result.error.code);
  return result.value;
};
const isOneBotChoice = (value: unknown): value is OneBotChoice =>
  value === 'napcat' || value === 'snowluma' || value === 'existing';
export const isQQSetupSelection = (value: unknown): value is QQClientChoice | null =>
  value === null || value === 'official' || isOneBotChoice(value);

function managementAddress(input: string): string {
  const url = parseWebAddress(input);
  if (!url) throw new KernelFault('invalid-input');
  return url.href;
}

function oneBotSource(host: DesktopLocalHostState) {
  if (host.phase !== 'running' || !host.view) return null;
  const row = host.view.sources.find(
    (source) => source.protocol === 'onebot-v11' && source.sourcePluginId === QQ_ONEBOT_PLUGIN_ID,
  );
  if (row?.settings.protocol !== 'onebot-v11') return null;
  return { row, settings: row.settings, target: host.view.identity };
}

function officialSource(host: DesktopLocalHostState) {
  if (host.phase !== 'running' || !host.view) return null;
  const row = host.view.sources.find(
    (source) => source.protocol === 'official' && source.sourcePluginId === QQ_OFFICIAL_PLUGIN_ID,
  );
  if (row?.settings.protocol !== 'official') return null;
  return {
    row,
    settings: row.settings,
    target: host.view.identity,
    revision: host.view.sourcesRevision,
  };
}

function isInitialSource(row: QQSourceView, accountId: string) {
  return !accountId && !row.desiredEnabled && !row.credential.available && row.configRevision <= 1;
}

function hasConfiguredSource(
  oneBot: ReturnType<typeof oneBotSource>,
  official: ReturnType<typeof officialSource>,
): boolean {
  return (
    (oneBot !== null && !isInitialSource(oneBot.row, oneBot.settings.accountId)) ||
    (official !== null && !isInitialSource(official.row, official.settings.appId))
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
      host: Pick<
        DesktopLocalHostBridge,
        | 'getState'
        | 'start'
        | 'saveSource'
        | 'setSourceCredential'
        | 'setSourceEnabled'
        | 'reviewSource'
        | 'confirmSourceTrust'
        | 'setSourcePreset'
      >;
      packageInstalled: boolean;
      officialPackageInstalled: boolean;
      freshProfile(): boolean;
      openExternal(url: string): Promise<void>;
      changed(): void;
    },
  ) {}

  // Called only after the attach-only probe confirmed there is no running host to read.
  async recordFirstInvitation(signal: AbortSignal): Promise<void> {
    if (
      (!this.options.packageInstalled && !this.options.officialPackageInstalled) ||
      !this.options.freshProfile()
    )
      return;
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
    if (!hasConfiguredSource(oneBotSource(host), officialSource(host))) return;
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
        if (!isOneBotChoice(client) || typeof url !== 'string')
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
    const live = oneBotSource(host);
    const official = officialSource(host);
    const officialInstalled =
      host.phase === 'running' ? official !== null : this.options.officialPackageInstalled;
    const oneBotInstalled =
      host.phase === 'running' ? live !== null : this.options.packageInstalled;
    return {
      progress,
      host,
      live,
      official,
      officialInstalled,
      installed: officialInstalled || oneBotInstalled,
    };
  }

  async invitationState() {
    const { progress, host, live, official, installed } = await this.snapshot();
    // A saved first-run fact covers the interval before an authoritative source view arrives.
    const accountConfigured =
      live || official
        ? Boolean(live?.settings.accountId || official?.settings.appId)
        : (await this.unconfirmedFirstInvitation(host, progress))
          ? false
          : null;
    return { installed, deferred: progress.deferred, accountConfigured };
  }

  async getState(): Promise<QQSetupState> {
    const { progress, host, live, official, installed, officialInstalled } = await this.snapshot();
    const autoPrompt =
      installed &&
      progress.selection === null &&
      !progress.deferred &&
      (live || official
        ? !hasConfiguredSource(live, official)
        : await this.unconfirmedFirstInvitation(host, progress));
    return {
      selection: progress.selection,
      deferred: progress.deferred,
      progressRevision: progress.progressRevision,
      managementUrl: isOneBotChoice(progress.selection)
        ? (progress.managementUrls[progress.selection] ?? null)
        : null,
      revision: host.revision + progress.progressRevision,
      installed,
      officialInstalled,
      autoPrompt,
      hostPhase: host.phase,
      officialSource: official && {
        hostId: official.target.hostId,
        bootId: official.target.bootId,
        appId: official.settings.appId,
        configRevision: official.row.configRevision,
        controlRevision: official.revision,
        appliedRevision: official.row.appliedRevision,
        desiredEnabled: official.row.desiredEnabled,
        credential: official.row.credential,
        phase: official.row.phase,
        error: official.row.error,
      },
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
  private async change<T>(
    expectedRevision: number,
    action: (state: Awaited<ReturnType<QQSetupController['snapshot']>>) => Promise<T>,
  ): Promise<T> {
    if (this.#writing) throw new KernelFault('conflict');
    this.#writing = true;
    try {
      const state = await this.snapshot();
      if (state.progress.progressRevision !== expectedRevision) throw new KernelFault('conflict');
      if (!state.installed) throw new KernelFault('not-ready');
      return await action(state);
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
    return this.change(expectedRevision, async ({ progress: previous }) => {
      if (selection === previous.selection && deferred === previous.deferred) return;
      await this.persist({ ...previous, selection, deferred });
    });
  }

  saveManagementUrl(input: { expectedRevision: number; url: string | null }) {
    return this.change(input.expectedRevision, async ({ progress }) => {
      const { selection } = progress;
      if (!isOneBotChoice(selection)) throw new KernelFault('not-ready');
      const url = input.url === null ? null : managementAddress(input.url);
      if ((progress.managementUrls[selection] ?? null) === url) return;
      const managementUrls = { ...progress.managementUrls };
      if (url === null) delete managementUrls[selection];
      else managementUrls[selection] = url;
      await this.persist({ ...progress, managementUrls });
    });
  }

  openManagement(input: { expectedRevision: number }) {
    return this.change(
      input.expectedRevision,
      async ({ progress: { selection, managementUrls } }) => {
        const url = isOneBotChoice(selection) && managementUrls[selection];
        if (!url) throw new KernelFault('not-ready');
        await this.options.openExternal(url);
      },
    );
  }

  prepare(input: { expectedRevision: number }) {
    return this.change(input.expectedRevision, async ({ progress, officialInstalled }) => {
      if (!progress.selection || progress.deferred) throw new KernelFault('not-ready');
      if (progress.selection === 'official' && !officialInstalled)
        throw new KernelFault('not-ready');
      const started = unwrap(await this.options.host.start());
      const live =
        progress.selection === 'official' ? officialSource(started) : oneBotSource(started);
      if (!live) throw new KernelFault(started.error?.code ?? 'not-ready');
    });
  }

  saveAccount(input: QQSetupAccount) {
    return this.change(input.expectedProgressRevision, async ({ progress, live }) => {
      if (!isOneBotChoice(progress.selection) || progress.deferred)
        throw new KernelFault('not-ready');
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

  private changeOfficial<T>(
    input: QQSetupOfficialTarget,
    action: (source: NonNullable<ReturnType<typeof officialSource>>) => Promise<T>,
  ): Promise<T> {
    return this.change(input.expectedProgressRevision, async ({ progress, official }) => {
      if (progress.selection !== 'official' || progress.deferred)
        throw new KernelFault('not-ready');
      if (
        !official ||
        official.target.hostId !== input.hostId ||
        official.target.bootId !== input.bootId
      )
        throw new KernelFault('stale-owner');
      return action(official);
    });
  }

  reviewOfficial(input: QQSetupOfficialTarget) {
    return this.changeOfficial(input, async () =>
      unwrap(
        await this.options.host.reviewSource({
          hostId: input.hostId,
          bootId: input.bootId,
          protocol: 'official',
        }),
      ),
    );
  }

  manageOfficial(input: QQSetupOfficialCommand) {
    return this.changeOfficial(input, async ({ settings, row }) => {
      const host = this.options.host;
      const target = { hostId: input.hostId, bootId: input.bootId, protocol: 'official' as const };
      const check = async (pending: ReturnType<DesktopLocalHostBridge['saveSource']>) => {
        const saved = unwrap(await pending);
        if (saved.error) throw new KernelFault(saved.error.code);
      };
      switch (input.kind) {
        case 'save-app-id':
          return check(
            host.saveSource({
              ...target,
              expectedRevision: input.expectedConfigRevision,
              settings: { ...settings, appId: input.appId },
            }),
          );
        case 'set-secret':
          if (!settings.appId) throw new KernelFault('not-ready');
          return check(
            host.setSourceCredential({
              ...target,
              expectedRevision: input.expectedConfigRevision,
              expectedCredentialVersion: input.expectedCredentialVersion,
              value: input.value,
            }),
          );
        case 'set-enabled':
          if (input.enabled && (!settings.appId || !row.credential.available))
            throw new KernelFault('not-ready');
          return check(
            host.setSourceEnabled({
              ...target,
              enabled: input.enabled,
              expectedControlRevision: input.expectedControlRevision,
              expectedConfigRevision: input.expectedConfigRevision,
              expectedCredentialVersion: input.expectedCredentialVersion,
            }),
          );
        case 'trust':
          return check(
            host.confirmSourceTrust({
              ...target,
              expectedDigest: input.expectedDigest,
              expectedPermissionEpoch: input.expectedPermissionEpoch,
              trusted: true,
            }),
          );
        case 'allow': {
          const review = unwrap(await host.reviewSource(target));
          if (!review.trusted) throw new KernelFault('permission-denied');
          return check(
            host.setSourcePreset({
              ...target,
              expectedDigest: input.expectedDigest,
              expectedPermissionEpoch: input.expectedPermissionEpoch,
              preset: 'allow',
            }),
          );
        }
      }
    });
  }
}
