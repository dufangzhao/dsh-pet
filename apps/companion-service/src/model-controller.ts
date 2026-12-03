import { createHash, randomUUID } from 'node:crypto';
import {
  isCompanionMagpieSource,
  makeError,
  type CompanionMagpieCatalog,
  type CompanionMagpieSource,
  type CompanionImageCatalog,
  type CompanionModelBindingView,
  type CompanionModelCheckView,
  type CompanionModelCommandResult,
  type CompanionModelConnectorView,
  type CompanionModelFetchResult,
  type CompanionModelSaveCommand,
  type CompanionModelView,
  type JsonObject,
  type KernelError,
  type ManualProviderProfile,
  type OwnerRef,
  type ResponsesConnectionSettings,
  type Result,
} from '@pet/contracts';
import {
  validateCompanionImageCatalog,
  validateCompanionModelCredentialCommand,
  validateCompanionModelFetchCommand,
  validateCompanionModelFetchResult,
  validateCompanionModelSaveCommand,
  validateCompanionModelTestCommand,
} from '@pet/contracts/validation';
import {
  CredentialError,
  KernelFault,
  SecretRedactor,
  type CredentialBroker,
  type FileConfigStore,
} from '@pet/host-kernel';
import {
  COMPANION_HOST_ID,
  MAGPIE_CONNECTION,
  MANUAL_CONNECTION,
  ModelConnections,
  emptyModelCheck,
  validateModelConnectionDescription,
  parseResponsesConnectionSettings,
  withSourceAuthority,
  type AuthorizedResponseTransport,
  type CompanionPluginHost,
  type CompanionRuntime,
  type ImageModelProvider,
  type ModelConnectionDescription,
  type ModelConnectionRegistration,
  type ResponseClient,
} from '@pet/companion-runtime';
import {
  MAGPIE_LOCAL_CLIENT_ID,
  readMagpieHandoff,
  readMagpieLocalGateway,
  type MagpieCatalogFeed,
} from '@pet/model-connection-magpie';
import { fetchManualProviderModels } from '@pet/model-connection-manual';
import type { AgentAvailableModel, AgentModelCatalog, AgentModelSelection } from '@pet/agent-tools';
import { createAuthorizedModelClient, type StoredModelCredential } from './model-client.js';
import { isNativeProtocolError } from './native-provider.mjs';

const identity = (pluginId: string) => ({ pluginId, instanceId: 'default' });
const vaultJournal = identity('host.model-credential-keys');
const vaultKey = ({ id, baseUrl }: ManualProviderProfile): string =>
  'manual-' + createHash('sha256').update(`${id}\0${baseUrl}`).digest('hex').slice(0, 32);
const manualVaultKeys = (providers: readonly ManualProviderProfile[] = []): Set<string> =>
  new Set(providers.filter(({ authMode }) => authMode === 'api-key').map(vaultKey));
const equal = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
function sameBinding(
  a: CompanionModelBindingView | null | undefined,
  b: CompanionModelBindingView | null | undefined,
): boolean {
  return Boolean(
    a &&
    b &&
    a.connectorId === b.connectorId &&
    a.configRevision === b.configRevision &&
    a.credentialVersion === b.credentialVersion &&
    a.providerId === b.providerId &&
    a.modelId === b.modelId,
  );
}
const savedMagpieSource = (config: JsonObject): CompanionMagpieSource =>
  config['magpieSource'] === 'local-gateway' ? 'local-gateway' : 'handoff';
const unlinkedImages: CompanionImageCatalog = {
  status: 'unlinked',
  connectorId: null,
  defaultModelId: null,
  models: [],
};
const readPluginData = { kind: 'files', scope: 'plugin-data', access: 'read' } as const;
function problem(error: unknown): KernelError {
  if (error instanceof KernelFault) return error.error;
  if (error instanceof CredentialError) return makeError(error.code, false);
  if (isNativeProtocolError(error)) return makeError('unavailable', false);
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
  return makeError(
    status === 401 || status === 403
      ? 'auth-failed'
      : status === 429
        ? 'rate-limited'
        : status === 400 || status === 404
          ? 'unavailable'
          : 'network',
  );
}
interface CredentialSlot {
  readonly baseUrl: string | null;
  readonly authMode: ResponsesConnectionSettings['authMode'] | null;
  version: string;
  value: string | undefined;
  source: 'none' | 'environment' | 'memory' | 'stored';
  readonly vaultKey?: string;
}

const hasCredential = (slot: CredentialSlot): boolean =>
  slot.source === 'stored' || slot.value !== undefined;

type ModelSwitchRequest = AgentModelSelection & { readonly providerId?: string };
type SwitchTarget = {
  readonly selection: AgentModelSelection;
  readonly command?: Omit<CompanionModelSaveCommand, 'commandId'>;
};
type ModelCheckRun = { readonly abort: AbortController; readonly work: Promise<void> };

export class ModelConnectionController {
  readonly connections: ModelConnections;
  readonly imageProvider: ImageModelProvider | undefined;
  private readonly processGeneration = randomUUID();
  private readonly slots = new Map<string, CredentialSlot>();
  private readonly manualSlots = new Map<string, CredentialSlot>();
  private activeManualSlot: CredentialSlot | undefined;
  private readonly lifetime = new AbortController();
  private magpieSignal: AbortSignal | undefined;
  private imageCatalog: CompanionImageCatalog = unlinkedImages;
  private imageCatalogSource: { owner: OwnerRef; epoch: number } | undefined;
  private appliedKey: string | null = null;
  private appliedCredentialVersion: string | null = null;
  private check: CompanionModelCheckView = emptyModelCheck(false);
  private diagnosticCheck: CompanionModelCheckView | null = null;
  private error: KernelError | null = null;
  private checkRun: ModelCheckRun | undefined;
  private diagnosticRun: ModelCheckRun | undefined;
  private closed = false;

  constructor(
    readonly host: CompanionPluginHost,
    readonly runtime: CompanionRuntime,
    registrations: readonly ModelConnectionRegistration[],
    participationTransport?: (owner: OwnerRef, baseUrl: string) => AuthorizedResponseTransport,
    private readonly magpiePaths: Readonly<
      Partial<Record<CompanionMagpieSource, string | undefined>>
    > = {},
    private readonly desktopOwned = false,
    private readonly redactor = new SecretRedactor(),
    imageProvider?: ImageModelProvider,
    private readonly modelCredentials?: {
      readonly broker: CredentialBroker;
      readonly store: FileConfigStore;
    },
  ) {
    this.connections = new ModelConnections(
      host,
      registrations,
      (owner, baseUrl) => {
        const key = this.connections
          .list()
          .find(([, registration]) => registration.manifest.id === owner.pluginId)?.[0];
        if (!key) throw new KernelFault('not-ready');
        if (this.connections.purpose(key) === 'qq-participation') {
          if (!participationTransport) throw new KernelFault('not-ready');
          return participationTransport(owner, baseUrl);
        }
        const slot = key === MANUAL_CONNECTION ? this.activeManualSlot : this.slots.get(key);
        if (!slot) throw new KernelFault('not-ready');
        if (slot.baseUrl !== baseUrl) throw new KernelFault('permission-denied');
        return this.modelClient(key, baseUrl, slot);
      },
      async (key, config, revision) => {
        if (key === MAGPIE_CONNECTION && config['magpieManaged'] === true) {
          if (!(await this.magpieAvailable(config, revision))) throw new KernelFault('not-ready');
        }
      },
    );
    this.imageProvider = imageProvider && {
      catalog: (signal) =>
        this.withImageSource(signal, async (sourceSignal) => {
          const checked = validateCompanionImageCatalog(await imageProvider.catalog(sourceSignal));
          if (!checked.ok || this.redactor.containsValue(checked.value))
            throw new KernelFault('unavailable');
          return checked.value;
        }),
      generate: (request, signal) =>
        this.withImageSource(signal, (sourceSignal) =>
          imageProvider.generate(request, sourceSignal),
        ),
    };
  }

  isApplyingManual(): boolean {
    return this.appliedKey === MANUAL_CONNECTION;
  }

  private storedCredential(slot: CredentialSlot): StoredModelCredential | undefined {
    if (slot.source !== 'stored' || !slot.vaultKey || !this.modelCredentials) return undefined;
    return {
      broker: this.modelCredentials.broker,
      key: slot.vaultKey,
      keys: [...this.manualSlots.values()].flatMap(({ vaultKey }) => (vaultKey ? [vaultKey] : [])),
    };
  }

  private modelClient(key: string, baseUrl: string, slot: CredentialSlot, direct = false) {
    const { manifest, connection } = this.connections.registration(key);
    const stored = this.storedCredential(slot);
    const apiKey =
      slot.authMode === 'local-client-id'
        ? key === MANUAL_CONNECTION
          ? null
          : MAGPIE_LOCAL_CLIENT_ID
        : slot.value;
    if (!stored && apiKey === undefined) throw new KernelFault('not-ready');
    return createAuthorizedModelClient(this.host, manifest.id, {
      baseUrl,
      redactor: this.redactor,
      ...(connection.nativeProvider ? { providerFactory: connection.nativeProvider } : {}),
      ...(direct ? { sourcePermissions: [readPluginData] } : {}),
      ...(stored ? { stored } : { apiKey: apiKey ?? null }),
    });
  }

  private async ensureManualSource(pluginId: string): Promise<void> {
    this.requireSource(pluginId);
    if (!this.host.isEnabled(pluginId)) await this.host.setEnabled(pluginId, true);
  }

  private magpieFeed(source: CompanionMagpieSource, requested = false): Promise<MagpieCatalogFeed> {
    const filePath = this.magpiePaths[source];
    if (requested && !filePath) throw new KernelFault('not-ready');
    if (source === 'handoff') return readMagpieHandoff(filePath);

    const { manifest } = this.connections.registration(MAGPIE_CONNECTION);
    const policy = this.host.permissionControl.inspect(identity(manifest.id));
    if (!policy || policy.blocked || policy.preset === 'deny') {
      if (requested) throw new KernelFault('permission-denied');
      return readMagpieLocalGateway();
    }
    if (!this.host.verifySource(manifest.id)) throw new KernelFault('package-changed');
    return readMagpieLocalGateway(filePath);
  }

  private async magpieAvailable(
    config: JsonObject,
    revision: number,
    feed?: MagpieCatalogFeed,
  ): Promise<boolean> {
    const { baseUrl, catalog } = feed ?? (await this.magpieFeed(savedMagpieSource(config)));
    const available =
      config['baseUrl'] === baseUrl && catalog.models.some(({ id }) => id === config['model']);
    if (
      !available &&
      this.check.binding?.connectorId === MAGPIE_CONNECTION &&
      this.check.binding.configRevision === revision
    ) {
      this.check = emptyModelCheck(true);
      this.checkRun?.abort.abort();
      this.runtime.notify();
    }
    return available;
  }

  async readMagpieCatalog(
    source: CompanionMagpieSource = 'handoff',
  ): Promise<CompanionMagpieCatalog> {
    const current = await this.configured(MAGPIE_CONNECTION);
    const feed = await this.magpieFeed(source, true);
    if (current.config['magpieManaged'] === true && savedMagpieSource(current.config) === source)
      await this.magpieAvailable(current.config, current.revision, feed);
    return feed.catalog;
  }

  imageCatalogView(): CompanionImageCatalog {
    const source = this.imageCatalogSource;
    const policy = source && this.host.permissionControl.inspect(identity(source.owner.pluginId));
    return source && this.host.manager.isActive(source.owner) && policy?.epoch === source.epoch
      ? this.imageCatalog
      : unlinkedImages;
  }

  async readImageCatalog(): Promise<CompanionImageCatalog> {
    const { manifest } = this.connections.registration(MAGPIE_CONNECTION);
    this.requireSource(manifest.id);
    if (!this.imageProvider) return unlinkedImages;
    const owner = this.host.owner(manifest.id);
    const policy = this.host.permissionControl.inspect(identity(manifest.id));
    if (!policy) throw new KernelFault('permission-denied');
    const catalog = await this.imageProvider.catalog();
    if (
      !this.host.manager.isActive(owner) ||
      this.host.permissionControl.inspect(identity(manifest.id))?.epoch !== policy.epoch
    )
      throw new KernelFault('cancelled');
    const changed = !equal(catalog, this.imageCatalogView());
    this.imageCatalog = catalog;
    this.imageCatalogSource = { owner, epoch: policy.epoch };
    if (changed) this.runtime.notify();
    return catalog;
  }

  private async withImageSource<T>(
    caller: AbortSignal | undefined,
    run: (sourceSignal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const { manifest } = this.connections.registration(MAGPIE_CONNECTION);
    this.requireSource(manifest.id);
    const activation = this.magpieSignal;
    if (!activation || activation.aborted) throw new KernelFault('not-ready');
    return withSourceAuthority(
      this.host,
      manifest.id,
      [readPluginData],
      async (sourceSignal) => {
        this.requireSource(manifest.id);
        const result = await run(sourceSignal);
        if (sourceSignal.aborted) throw new KernelFault('cancelled');
        this.requireSource(manifest.id);
        return result;
      },
      {
        signal: AbortSignal.any([activation, this.lifetime.signal, ...(caller ? [caller] : [])]),
      },
    );
  }

  async admitForeground(): Promise<void> {
    if (this.appliedKey !== MAGPIE_CONNECTION) return;
    const { manifest } = this.connections.registration(MAGPIE_CONNECTION);
    const current = await this.host.configs.get(identity(manifest.id));
    if (!current.ok) throw new KernelFault(current.error.code);
    const { data, revision } = current.value;
    if (data['magpieManaged'] === true && !(await this.magpieAvailable(data, revision)))
      throw new KernelFault('not-ready');
  }

  private version(): string {
    return `${this.processGeneration}:${randomUUID()}`;
  }

  private slot(
    slots: Map<string, CredentialSlot>,
    key: string,
    baseUrl: CredentialSlot['baseUrl'],
    authMode: CredentialSlot['authMode'],
    persistentKey?: string,
  ): CredentialSlot {
    let slot = slots.get(key);
    if (!slot || slot.baseUrl !== baseUrl || slot.authMode !== authMode) {
      slot = {
        baseUrl,
        authMode,
        version: this.version(),
        value: undefined,
        source: 'none',
        ...(persistentKey === undefined ? {} : { vaultKey: persistentKey }),
      };
      slots.set(key, slot);
    }
    return slot;
  }

  private async providerSlots(
    providers: readonly ManualProviderProfile[],
    pluginId: string,
  ): Promise<Map<string, CredentialSlot>> {
    const slots = new Map<string, CredentialSlot>();
    for (const provider of providers) {
      const key = vaultKey(provider);
      const requiresKey = provider.authMode === 'api-key';
      const slot = this.slot(
        this.manualSlots,
        key,
        provider.baseUrl,
        requiresKey ? 'gateway-key' : 'local-client-id',
        requiresKey && this.modelCredentials ? key : undefined,
      );
      slots.set(provider.id, slot);
    }
    await Promise.all(
      [...slots.values()].map(async (slot) => {
        if (!slot.vaultKey || !this.modelCredentials) return;
        const version = slot.version;
        const available = await this.modelCredentials.broker.hasSecret(
          identity(pluginId),
          slot.vaultKey,
        );
        const source = available ? 'stored' : 'none';
        if (slot.version === version && slot.source !== source) {
          slot.source = source;
          slot.version = this.version();
        }
      }),
    );
    return slots;
  }

  private async reconcileVaultKeys(
    pluginId: string,
    active?: ReadonlySet<string>,
    added: Iterable<string> = [],
  ): Promise<void> {
    if (!this.modelCredentials) return;
    const { broker, store } = this.modelCredentials;
    const record = await store.read(vaultJournal);
    const tracked = record ? record.data['trackedKeys'] : [];
    if (
      (record && record.schemaVersion !== 1) ||
      !Array.isArray(tracked) ||
      !tracked.every(
        (key): key is string => typeof key === 'string' && /^manual-[a-f0-9]{32}$/.test(key),
      )
    )
      throw new KernelFault('not-ready');

    // The committed provider config decides which registered keys are pending deletion.
    const keys = new Set([...tracked, ...added]);
    if (!keys.size) return;
    const currentKeys =
      active ??
      manualVaultKeys((await this.configured(MANUAL_CONNECTION)).description.manual?.providers);
    for (const key of keys) {
      if (currentKeys.has(key)) continue;
      await broker.deleteSecret(identity(pluginId), key);
      keys.delete(key);
    }
    const next = [...keys];
    if (equal(tracked, next)) return;
    const revision = record?.revision ?? null;
    const saved = await store.compareAndSet(vaultJournal, revision, {
      ...vaultJournal,
      format: 1,
      schemaVersion: 1,
      revision: (revision ?? 0) + 1,
      data: { trackedKeys: next },
    });
    if (!saved) throw new KernelFault('conflict');
  }

  private requireSource(pluginId: string): void {
    if (!this.host.verifySource(pluginId)) throw new KernelFault('package-changed');
    const policy = this.host.permissionControl.inspect(identity(pluginId));
    if (!policy || policy.blocked || policy.preset === 'deny')
      throw new KernelFault('permission-denied');
  }

  private async configured(key: string): Promise<{
    config: JsonObject;
    revision: number;
    description: ModelConnectionDescription;
    slot: CredentialSlot;
    providerSlots: ReadonlyMap<string, CredentialSlot>;
  }> {
    const registration = this.connections.registration(key);
    if (this.connections.purpose(key) !== 'foreground') throw new KernelFault('invalid-input');
    if (!this.host.verifySource(registration.manifest.id)) throw new KernelFault('package-changed');
    const snapshot = await this.host.configs.get(identity(registration.manifest.id));
    if (!snapshot.ok) throw new KernelFault(snapshot.error.code);
    const description = validateModelConnectionDescription(
      registration.connection.describeConfig(snapshot.value.data),
    );
    if (this.redactor.containsValue(description)) throw new KernelFault('invalid-input');
    const providerSlots =
      key === MANUAL_CONNECTION
        ? await this.providerSlots(description.manual?.providers ?? [], registration.manifest.id)
        : new Map<string, CredentialSlot>();
    const slot =
      providerSlots.get(description.manual?.activeProviderId ?? '') ??
      this.slot(
        this.slots,
        key,
        description.settings?.baseUrl ?? null,
        description.settings?.authMode ?? null,
      );
    return {
      config: snapshot.value.data,
      revision: snapshot.value.revision,
      description,
      slot,
      providerSlots,
    };
  }

  private async desired(): Promise<{
    connectorId: string;
    mode: 'scripted' | 'model';
    profileRevision: number;
    data: JsonObject;
  }> {
    const profile = await this.runtime.profile();
    const selected = profile.data['modelConnection'];
    const mode = this.desktopOwned ? 'model' : profile.data['modelMode'];
    return {
      connectorId: typeof selected === 'string' ? selected : MAGPIE_CONNECTION,
      mode: mode === 'model' || mode === 'scripted' ? mode : this.runtime.options.mode,
      profileRevision: profile.revision,
      data: profile.data,
    };
  }

  async seedEnvironment(key: string, apiKey: string, baseUrl: string): Promise<void> {
    const current = await this.configured(key);
    const target = parseResponsesConnectionSettings({
      baseUrl,
      model: current.description.model ?? '',
      authMode: 'gateway-key',
    });
    if (
      !current.description.credentialRequired ||
      current.description.settings?.baseUrl !== target.baseUrl
    )
      throw new KernelFault('invalid-input');
    this.validateKey(apiKey);
    this.redactor.add(apiKey);
    current.slot.value = apiKey;
    current.slot.source = 'environment';
    current.slot.version = this.version();
  }

  private validateKey(value: unknown): asserts value is string {
    if (
      typeof value !== 'string' ||
      !value ||
      Buffer.byteLength(value) > 4096 ||
      Buffer.from(value, 'utf8').toString('utf8') !== value ||
      [...value].some(
        (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      )
    )
      throw new KernelFault('invalid-input');
  }

  private retireCredential(key: string): void {
    const slot = this.slots.get(key);
    if (slot) {
      slot.value = undefined;
      slot.source = 'none';
      slot.version = this.version();
    }
  }

  isChecking(): boolean {
    return this.checkRun !== undefined;
  }

  private clearDiagnosticCheck(connectorId: string, providerId?: string): void {
    const binding = this.diagnosticCheck?.binding;
    if (binding?.connectorId !== connectorId || (providerId && binding.providerId !== providerId))
      return;
    this.diagnosticCheck = null;
    this.diagnosticRun?.abort.abort();
  }

  async initialize(): Promise<void> {
    const desired = await this.desired();
    if (this.modelCredentials) {
      const { manifest } = this.connections.registration(MANUAL_CONNECTION);
      await this.reconcileVaultKeys(manifest.id);
    }
    try {
      await this.activateSources(desired.connectorId, desired.data['disabledPlugins']);
      if (desired.mode === 'scripted' && !this.appliedKey) this.error = null;
    } catch (error) {
      this.error = problem(error);
    }
  }

  bindMagpieActivation(signal: AbortSignal): boolean {
    this.magpieSignal = signal;
    return this.appliedKey === MAGPIE_CONNECTION;
  }

  private async activateSources(key: string, disabled: JsonObject[string] | undefined) {
    const { manifest } = this.connections.registration(MAGPIE_CONNECTION);
    const magpieDisabled = Array.isArray(disabled) && disabled.includes(manifest.id);
    this.connections.select(key);
    if (key === MAGPIE_CONNECTION && magpieDisabled) {
      this.error = makeError('not-ready');
    } else {
      await this.activateConnection(key);
    }
    if (
      !this.imageProvider ||
      magpieDisabled ||
      this.host.isEnabled(manifest.id) ||
      this.host.isUnavailable(manifest.id)
    )
      return;
    const policy = this.host.permissionControl.inspect(identity(manifest.id));
    if (policy && !policy.blocked && policy.preset !== 'deny')
      await this.host.setEnabled(manifest.id, true);
  }

  private async activateConnection(key: string): Promise<void> {
    const current = await this.configured(key);
    if (
      !current.description.model ||
      (current.description.credentialRequired && !hasCredential(current.slot))
    ) {
      this.error = makeError('not-ready');
      return;
    }
    if (key === MAGPIE_CONNECTION || key === MANUAL_CONNECTION) {
      const { manifest } = this.connections.registration(key);
      // Image-only and manual diagnostic activations have no text binding to reuse.
      if (this.host.isEnabled(manifest.id) && !this.connections.binding(key))
        await this.connections.disable(key);
    }
    // Retain the attempted owner even on activation failure: pending_restart blocks replacement.
    this.appliedKey = key;
    this.activeManualSlot = key === MANUAL_CONNECTION ? current.slot : undefined;
    await this.connections.enable(key);
    if (!this.connections.binding(key)) throw new KernelFault('not-ready');
    this.appliedCredentialVersion = current.slot.version;
    if (sameBinding(this.diagnosticCheck?.binding, this.configuredBinding(key, current)))
      this.clearDiagnosticCheck(key);
    this.error = null;
  }

  private async retire(): Promise<void> {
    await this.runtime.retireForeground();
    if (this.appliedKey) await this.connections.disable(this.appliedKey);
    this.appliedKey = null;
    this.appliedCredentialVersion = null;
    this.activeManualSlot = undefined;
  }

  private async activate(): Promise<void> {
    const desired = await this.desired();
    await this.activateSources(desired.connectorId, desired.data['disabledPlugins']);
    if (desired.mode === 'scripted' || this.appliedKey) await this.runtime.activateForeground();
    if (desired.mode === 'scripted' && !this.appliedKey) this.error = null;
    this.runtime.notify();
  }

  async foreground(
    owner: Parameters<ModelConnections['clientFor']>[0],
  ): Promise<{ mode: 'scripted' | 'model'; model?: string; client?: ResponseClient }> {
    const desired = await this.desired();
    if (desired.mode === 'scripted') return { mode: 'scripted' };
    const current = await this.configured(desired.connectorId);
    const binding = this.connections.binding(desired.connectorId);
    if (
      !binding ||
      binding.revision !== current.revision ||
      this.appliedCredentialVersion !== current.slot.version
    )
      throw new KernelFault('not-ready');
    return { mode: 'model', model: binding.model, client: this.connections.clientFor(owner) };
  }

  async supportsImages(): Promise<boolean> {
    if (!this.appliedKey) return true;
    const current = await this.configured(this.appliedKey);
    if (this.appliedKey === MAGPIE_CONNECTION && current.config['magpieManaged'] === true) {
      const { catalog } = await this.magpieFeed(savedMagpieSource(current.config));
      return (
        catalog.models.find(({ id }) => id === current.description.model)?.capabilities
          ?.supportsImages ?? true
      );
    }
    return current.description.capabilities?.supportsImages ?? true;
  }

  private credentialView(
    slot: CredentialSlot,
    required: boolean,
    writable: boolean,
  ): CompanionModelConnectorView['credential'] {
    return {
      required,
      available: !required || hasCredential(slot),
      source: required
        ? slot.source
        : slot.authMode === 'local-client-id'
          ? 'local-client-id'
          : 'not-required',
      version: slot.version,
      writable,
    };
  }

  private configuredBinding(
    connectorId: string,
    { revision, slot, description }: Awaited<ReturnType<ModelConnectionController['configured']>>,
  ): CompanionModelBindingView {
    const { activeProviderId, activeModelId } = description.manual ?? {};
    return {
      connectorId,
      configRevision: revision,
      credentialVersion: slot.version,
      ...(activeProviderId ? { providerId: activeProviderId } : {}),
      ...(activeModelId ? { modelId: activeModelId } : {}),
    };
  }

  async view(): Promise<CompanionModelView> {
    const desired = await this.desired();
    const connectors: CompanionModelConnectorView[] = [];
    let selected: Awaited<ReturnType<ModelConnectionController['configured']>> | undefined;
    let selectedAvailable = true;
    let sourceError: KernelError | null = null;
    for (const [key, registration] of this.connections.list('foreground')) {
      try {
        const current = await this.configured(key);
        const { description, slot } = current;
        const source = savedMagpieSource(current.config);
        const feed =
          key === MAGPIE_CONNECTION && current.config['magpieManaged'] === true
            ? await this.magpieFeed(source)
            : undefined;
        const magpie = feed
          ? {
              available: await this.magpieAvailable(current.config, current.revision, feed),
              ...(source === 'local-gateway' ? { source: 'local-gateway' as const } : {}),
            }
          : undefined;
        if (key === desired.connectorId) {
          selected = current;
          selectedAvailable = magpie?.available ?? true;
        }
        const capabilities =
          feed?.catalog.models.find(({ id }) => id === description.model)?.capabilities ??
          description.capabilities;
        connectors.push({
          id: key,
          label: description.label,
          synthetic: description.synthetic,
          configRevision: current.revision,
          settings: magpie ? null : description.settings,
          model: description.model,
          ...(magpie ? { magpie } : {}),
          credential: this.credentialView(
            slot,
            description.credentialRequired,
            description.credentialWritable,
          ),
          ...(description.manual === undefined ? {} : { manual: description.manual }),
          ...(key === MANUAL_CONNECTION
            ? {
                providerCredentials: Object.fromEntries(
                  [...current.providerSlots].map(([id, provider]) => {
                    const requiresKey = provider.authMode === 'gateway-key';
                    return [id, this.credentialView(provider, requiresKey, requiresKey)];
                  }),
                ),
              }
            : {}),
          ...(capabilities ? { capabilities } : {}),
        });
      } catch (error) {
        if (key === desired.connectorId) sourceError = problem(error);
        const slot = this.slots.get(key) ?? this.slot(this.slots, key, null, null);
        connectors.push({
          id: key,
          label: (registration.manifest.displayName['en'] ?? registration.manifest.id).slice(0, 80),
          synthetic: false,
          configRevision: 0,
          settings: null,
          model: null,
          credential: {
            required: true,
            available: false,
            source: 'none',
            version: slot.version,
            writable: false,
          },
        });
      }
    }
    const binding = this.connections.binding(desired.connectorId);
    const policy = selected
      ? this.host.permissionControl.inspect(
          identity(this.connections.registration(desired.connectorId).manifest.id),
        )
      : null;
    const allowed = !sourceError && policy && !policy.blocked && policy.preset !== 'deny';
    const selectedBinding = selected && this.configuredBinding(desired.connectorId, selected);
    const applied: CompanionModelBindingView | null =
      allowed &&
      selectedAvailable &&
      selectedBinding &&
      binding?.revision === selectedBinding.configRevision &&
      this.appliedKey === desired.connectorId &&
      this.appliedCredentialVersion === selectedBinding.credentialVersion
        ? selectedBinding
        : null;
    if (
      !this.check.binding ||
      (!this.isChecking() &&
        (!sameBinding(this.check.binding, selectedBinding) ||
          (this.check.state === 'verified' && !applied)))
    )
      this.check = emptyModelCheck(Boolean(selected?.description.model));
    return {
      profileRevision: desired.profileRevision,
      desired: { mode: desired.mode, connectorId: desired.connectorId },
      applied,
      enabled: Boolean(applied && desired.mode === 'model' && this.runtime.isModelEnabled()),
      connectors,
      check: this.check,
      ...(this.diagnosticCheck ? { diagnosticCheck: this.diagnosticCheck } : {}),
      error:
        sourceError ??
        (policy && (policy.blocked || policy.preset === 'deny')
          ? makeError('permission-denied')
          : this.error) ??
        (desired.mode === 'model' && !applied ? makeError('not-ready') : null),
    };
  }

  async save(input: unknown, signal?: AbortSignal): Promise<CompanionModelCommandResult> {
    const checked = validateCompanionModelSaveCommand(input);
    if (!checked.ok) throw new KernelFault(checked.error.code);
    const command = checked.value;
    const activate = command.activate !== false;
    if (activate && this.desktopOwned && command.mode === 'scripted')
      throw new KernelFault('permission-denied');
    return this.runtime.withModelControl(async () => {
      let applicationChanged = false;
      try {
        const desired = await this.desired();
        const current = await this.configured(command.connectorId);
        const lookup = {
          commandId: command.commandId,
          kind: 'model.save',
          payload: command as unknown as JsonObject,
        };
        const known = await this.runtime.state('getCommand', lookup);
        if (
          !known &&
          (current.revision !== command.expectedConfigRevision ||
            desired.profileRevision !== command.expectedProfileRevision)
        )
          throw new KernelFault('conflict');
        let config = command.config ?? current.config;
        if (command.magpie) {
          const { catalogRevision, modelId, source = 'handoff' } = command.magpie;
          const feed = await this.magpieFeed(source, true);
          const { baseUrl, catalog } = feed;
          if (
            current.config['magpieManaged'] === true &&
            savedMagpieSource(current.config) === source
          )
            await this.magpieAvailable(current.config, current.revision, feed);
          if (
            catalog.revision !== catalogRevision ||
            !baseUrl ||
            !catalog.models.some(({ id }) => id === modelId)
          )
            throw new KernelFault('conflict');
          config = {
            baseUrl,
            model: modelId,
            authMode: 'local-client-id',
            magpieManaged: true,
            ...(source === 'local-gateway' ? { magpieSource: source } : {}),
          };
        }
        const registration = this.connections.registration(command.connectorId);
        const description = validateModelConnectionDescription(
          registration.connection.describeConfig(config),
        );
        if (command.connectorId === MANUAL_CONNECTION)
          config = description.manual as unknown as JsonObject;
        else if (description.settings) config = { ...config, ...description.settings };
        if (this.redactor.containsValue(config)) throw new KernelFault('permission-denied');
        const definition = this.host.configs.definition(identity(registration.manifest.id));
        if (!definition?.validate(config).ok) throw new KernelFault('invalid-input');
        if (
          known &&
          !equal(config, current.config) &&
          current.revision !== command.expectedConfigRevision
        )
          throw new KernelFault('conflict');
        const savedMode = this.desktopOwned ? desired.data['modelMode'] : desired.mode;
        const desiredMatches =
          desired.connectorId === command.connectorId && savedMode === command.mode;
        if (
          activate &&
          known &&
          !desiredMatches &&
          desired.profileRevision !== command.expectedProfileRevision
        )
          throw new KernelFault('conflict');
        if (activate && command.connectorId === MANUAL_CONNECTION && command.mode === 'model') {
          if (!description.model) throw new KernelFault('not-ready');
          if (description.credentialRequired) {
            const previous = current.description.manual?.providers.find(
              ({ id, baseUrl, authMode }) =>
                id === description.manual?.activeProviderId &&
                baseUrl === description.settings?.baseUrl &&
                authMode === 'api-key',
            );
            const slot = previous && current.providerSlots.get(previous.id);
            if (!slot || !hasCredential(slot)) throw new KernelFault('not-ready');
          }
        }
        if (signal?.aborted) throw new KernelFault('cancelled');
        const receipt = known ?? (await this.runtime.state('recordCommand', lookup));
        if (signal?.aborted) throw new KernelFault('cancelled');
        const configChanged = !equal(config, current.config);
        const manualChanged = command.connectorId === MANUAL_CONNECTION && configChanged;
        const nextProviders = description.manual?.providers ?? [];
        const nextAuthKeys = manualVaultKeys(nextProviders);
        if (command.connectorId === MANUAL_CONNECTION && this.modelCredentials) {
          const pluginId = registration.manifest.id;
          const previousAuthKeys = manualVaultKeys(current.description.manual?.providers);
          const retired = [...previousAuthKeys].filter((key) => !nextAuthKeys.has(key));
          // Register retiring keys before the config commit, including legacy unregistered keys.
          await this.reconcileVaultKeys(pluginId, previousAuthKeys, retired);
          for (const key of nextAuthKeys) {
            // A new target starts empty even if a legacy save left unregistered ciphertext.
            if (!previousAuthKeys.has(key))
              await this.modelCredentials.broker.deleteSecret(identity(pluginId), key);
          }
        }
        if (configChanged) {
          const saved = await this.host.configs.save(
            identity(registration.manifest.id),
            config,
            current.revision,
          );
          if (!saved.ok) throw new KernelFault(saved.error.code);
          if (saved.value.snapshot.revision !== current.revision)
            this.clearDiagnosticCheck(command.connectorId);
          applicationChanged =
            desired.connectorId === command.connectorId &&
            saved.value.snapshot.revision !== current.revision;
          if (manualChanged) {
            const nextByKey = new Map(
              nextProviders.map((provider) => [vaultKey(provider), provider]),
            );
            for (const provider of current.description.manual?.providers ?? []) {
              const key = vaultKey(provider);
              if (nextByKey.get(key)?.authMode === provider.authMode) continue;
              this.manualSlots.delete(key);
            }
            if (!applicationChanged && this.host.isEnabled(registration.manifest.id))
              await this.host.setEnabled(registration.manifest.id, false);
            await this.reconcileVaultKeys(registration.manifest.id, nextAuthKeys);
          }
        }
        if (activate && !desiredMatches) {
          const saved = await this.host.configs.save(
            identity(COMPANION_HOST_ID),
            { ...desired.data, modelConnection: command.connectorId, modelMode: command.mode },
            desired.profileRevision,
          );
          if (!saved.ok) throw new KernelFault(saved.error.code);
          applicationChanged = true;
        }
        const retryApplication =
          known &&
          desired.connectorId === command.connectorId &&
          this.appliedKey === command.connectorId &&
          !this.connections.binding(command.connectorId);
        if (!activate && !applicationChanged && !retryApplication)
          return { receipt, view: await this.view() };
        this.check = emptyModelCheck(Boolean(description.model));
        applicationChanged = true;
        // Once the new selection commits, retire its predecessor's key before cleanup can fail.
        // Broker-owned native work remains tracked and physically drained by retire().
        if (desired.connectorId !== command.connectorId) {
          if (desired.connectorId !== MANUAL_CONNECTION) this.retireCredential(desired.connectorId);
          this.connections.invalidate(desired.connectorId);
        }
        await this.retire();
        await this.activate();
        return { receipt, view: await this.view() };
      } catch (error) {
        if (applicationChanged) this.error = problem(error);
        throw error;
      }
    });
  }

  async credential(input: unknown): Promise<CompanionModelView> {
    const checked = validateCompanionModelCredentialCommand(input);
    if (!checked.ok) throw new KernelFault(checked.error.code);
    const command = checked.value;
    if (command.apiKey !== null) this.validateKey(command.apiKey);
    if (command.providerId !== undefined && command.connectorId !== MANUAL_CONNECTION)
      throw new KernelFault('invalid-input');
    return this.runtime.withModelControl(async () => {
      let applicationChanged = false;
      try {
        const desired = await this.desired();
        const current = await this.configured(command.connectorId);
        const manual = command.connectorId === MANUAL_CONNECTION;
        const providerId = command.providerId ?? current.description.manual?.activeProviderId;
        const slot = manual ? current.providerSlots.get(providerId ?? '') : current.slot;
        if (
          (!manual && desired.connectorId !== command.connectorId) ||
          !slot ||
          current.revision !== command.expectedConfigRevision ||
          slot.version !== command.expectedCredentialVersion
        )
          throw new KernelFault('conflict');
        if (!(manual ? slot.authMode === 'gateway-key' : current.description.credentialWritable))
          throw new KernelFault('permission-denied');
        const active = desired.connectorId === command.connectorId && current.slot === slot;
        if (slot.vaultKey && this.modelCredentials) {
          const pluginId = this.connections.registration(command.connectorId).manifest.id;
          const { broker } = this.modelCredentials;
          if (command.apiKey === null) await broker.deleteSecret(identity(pluginId), slot.vaultKey);
          else {
            await this.reconcileVaultKeys(
              pluginId,
              manualVaultKeys(current.description.manual?.providers),
              [slot.vaultKey],
            );
            await broker.setSecret(identity(pluginId), slot.vaultKey, command.apiKey);
          }
          slot.value = undefined;
          slot.source = command.apiKey === null ? 'none' : 'stored';
        } else {
          if (command.apiKey !== null) this.redactor.add(command.apiKey);
          slot.value = command.apiKey ?? undefined;
          slot.source = command.apiKey === null ? 'none' : 'memory';
        }
        slot.version = this.version();
        this.clearDiagnosticCheck(command.connectorId, providerId ?? undefined);
        if (active) {
          applicationChanged = true;
          this.connections.invalidate(command.connectorId);
          await this.retire();
          this.check = emptyModelCheck(Boolean(current.description.model));
          await this.activate();
        }
        return this.view();
      } catch (error) {
        if (applicationChanged) this.error = problem(error);
        throw error;
      }
    });
  }

  async fetchModels(input: unknown): Promise<CompanionModelFetchResult> {
    const checked = validateCompanionModelFetchCommand(input);
    if (!checked.ok) throw new KernelFault(checked.error.code);
    const { providerId, expectedConfigRevision, expectedCredentialVersion } = checked.value;
    const { manifest } = this.connections.registration(MANUAL_CONNECTION);
    this.requireSource(manifest.id);
    const current = await this.configured(MANUAL_CONNECTION);
    const provider = current.description.manual?.providers.find(({ id }) => id === providerId);
    const slot = current.providerSlots.get(providerId);
    if (
      !provider ||
      !slot ||
      current.revision !== expectedConfigRevision ||
      slot.version !== expectedCredentialVersion
    )
      throw new KernelFault('conflict');
    const fetch = (signal: AbortSignal, apiKey?: string) =>
      fetchManualProviderModels({
        baseUrl: provider.baseUrl,
        authMode: provider.authMode,
        ...(apiKey === undefined ? {} : { apiKey }),
        signal,
      });
    const stored = this.storedCredential(slot);
    if (stored && !this.host.isEnabled(manifest.id))
      await this.runtime.withModelControl(() => this.ensureManualSource(manifest.id));
    const result = stored
      ? await withSourceAuthority(
          this.host,
          manifest.id,
          [readPluginData],
          async (signal, context) => {
            let work: ReturnType<typeof fetch> | undefined;
            try {
              return await stored.broker.withSecretForHost(
                context.owner,
                stored.keys,
                stored.key,
                { taskId: context.taskId, signal },
                (secret, useSignal) => (work = fetch(useSignal, secret)),
              );
            } finally {
              await work?.catch(() => undefined);
            }
          },
          { signal: this.lifetime.signal },
        )
      : await fetch(this.lifetime.signal, slot.value);
    this.requireSource(manifest.id);
    const latest = await this.configured(MANUAL_CONNECTION);
    if (
      latest.revision !== expectedConfigRevision ||
      latest.providerSlots.get(providerId)?.version !== expectedCredentialVersion
    )
      throw new KernelFault('conflict');
    if (!result.ok) throw new KernelFault(result.error.code);
    const value = validateCompanionModelFetchResult({ providerId, models: result.value });
    if (!value.ok || this.redactor.containsValue(value.value)) throw new KernelFault('unavailable');
    return value.value;
  }

  async listModels(): Promise<Result<AgentModelCatalog>> {
    try {
      const view = await this.view();
      const models: AgentAvailableModel[] = [];
      for (const source of ['handoff', 'local-gateway'] as const) {
        if (!this.magpiePaths[source]) continue;
        const { catalog } = await this.magpieFeed(source);
        if (catalog.status !== 'ready' || !catalog.revision) continue;
        for (const { id: modelId, label, capabilities } of catalog.models)
          models.push({
            connectorId: MAGPIE_CONNECTION,
            source,
            modelId,
            label,
            catalogRevision: catalog.revision,
            ...(capabilities ? { capabilities } : {}),
          });
      }
      const manual = view.connectors.find(({ id }) => id === MANUAL_CONNECTION);
      if (manual) {
        for (const { id: source, models: configured } of manual.manual?.providers ?? []) {
          const slot = manual.providerCredentials?.[source];
          if (!slot) continue;
          for (const { id: modelId, label, ...capabilities } of configured)
            models.push({
              connectorId: MANUAL_CONNECTION,
              source,
              modelId,
              label,
              catalogRevision: `${manual.configRevision}:${slot.version}`,
              capabilities,
            });
        }
      }
      const connector = view.enabled
        ? view.connectors.find(({ id }) => id === view.applied?.connectorId)
        : undefined;
      let active: AgentAvailableModel | null = null;
      if (connector?.model) {
        const source =
          connector.manual?.activeProviderId ??
          (connector.magpie ? (connector.magpie.source ?? 'handoff') : undefined);
        active = models.find(
          (model) =>
            model.connectorId === connector.id &&
            model.modelId === connector.model &&
            model.source === source,
        ) ?? {
          connectorId: connector.id,
          modelId: connector.model,
          label: connector.model,
          ...(connector.capabilities ? { capabilities: connector.capabilities } : {}),
        };
        if (!models.includes(active)) models.unshift(active);
      }
      if (this.redactor.containsValue({ active, models }))
        throw new KernelFault('permission-denied');
      return { ok: true, value: { active, models } };
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }

  private async resolveSwitch(request: ModelSwitchRequest): Promise<SwitchTarget> {
    const { connectorId, modelId, providerId, source, catalogRevision } = request;
    if (providerId !== undefined && (connectorId !== MANUAL_CONNECTION || source !== undefined))
      throw new KernelFault('invalid-input');
    const registration = this.connections.registration(connectorId);
    this.requireSource(registration.manifest.id);
    const [desired, current] = await Promise.all([this.desired(), this.configured(connectorId)]);
    const base = {
      connectorId,
      expectedProfileRevision: desired.profileRevision,
      expectedConfigRevision: current.revision,
      mode: 'model' as const,
    };
    const select = (next: AgentModelSelection): AgentModelSelection => {
      if (catalogRevision !== undefined && catalogRevision !== next.catalogRevision)
        throw new KernelFault('conflict');
      return next;
    };
    const manual = current.description.manual;
    if (connectorId === MANUAL_CONNECTION && manual) {
      const targetProvider = providerId ?? source ?? manual.activeProviderId;
      const provider = manual.providers.find(({ id }) => id === targetProvider);
      const slot = provider && current.providerSlots.get(provider.id);
      if (!provider?.models.some(({ id }) => id === modelId) || !slot)
        throw new KernelFault('invalid-input');
      if (slot.authMode === 'gateway-key' && !hasCredential(slot))
        throw new KernelFault('not-ready');
      return {
        selection: select({
          connectorId,
          modelId,
          source: provider.id,
          catalogRevision: `${current.revision}:${slot.version}`,
        }),
        command: {
          ...base,
          config: {
            ...manual,
            activeProviderId: provider.id,
            activeModelId: modelId,
          } as unknown as JsonObject,
        },
      };
    }
    if (
      connectorId === MAGPIE_CONNECTION &&
      (source ||
        current.description.model !== modelId ||
        current.config['magpieManaged'] === true ||
        desired.connectorId !== connectorId)
    ) {
      if (source !== undefined && !isCompanionMagpieSource(source))
        throw new KernelFault('invalid-input');
      const preferred = savedMagpieSource(current.config);
      const alternate: CompanionMagpieSource =
        preferred === 'handoff' ? 'local-gateway' : 'handoff';
      for (const kind of source === undefined ? [preferred, alternate] : [source]) {
        if (!this.magpiePaths[kind]) continue;
        const { catalog } = await this.magpieFeed(kind);
        if (
          catalog.status === 'ready' &&
          catalog.revision &&
          catalog.models.some(({ id }) => id === modelId)
        ) {
          const magpie = { source: kind, catalogRevision: catalog.revision, modelId };
          return { selection: select({ connectorId, ...magpie }), command: { ...base, magpie } };
        }
      }
      throw new KernelFault(catalogRevision === undefined ? 'not-ready' : 'conflict');
    }
    if (
      source === undefined &&
      desired.mode === 'model' &&
      desired.connectorId === connectorId &&
      this.connections.binding(connectorId) &&
      current.description.model === modelId
    )
      return { selection: select({ connectorId, modelId }) };
    throw new KernelFault('invalid-input');
  }

  async validateSwitch(selection: AgentModelSelection): Promise<Result<AgentModelSelection>> {
    try {
      return { ok: true, value: (await this.resolveSwitch(selection)).selection };
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }

  async switchModel(selection: ModelSwitchRequest, signal?: AbortSignal): Promise<Result<null>> {
    try {
      const { command } = await this.resolveSwitch(selection);
      if (signal?.aborted) throw new KernelFault('cancelled');
      if (command) {
        const saved = await this.save({ ...command, commandId: randomUUID() }, signal);
        if (!saved.view.enabled) throw new KernelFault(saved.view.error?.code ?? 'not-ready');
      }
      return { ok: true, value: null };
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }

  async test(input: unknown): Promise<CompanionModelCommandResult> {
    const checked = validateCompanionModelTestCommand(input);
    if (!checked.ok) throw new KernelFault(checked.error.code);
    const command = checked.value;
    const lookup = {
      commandId: command.commandId,
      kind: 'model.test',
      payload: command as unknown as JsonObject,
    };
    // A duplicate receipt never admits I/O, even after restart or while its first use is pending.
    const known = await this.runtime.state('getCommand', lookup);
    if (known) return { receipt: known, view: await this.view() };
    return this.runtime.withModelControl(async () => {
      const target = this.connections.registration(command.connectorId);
      if (!this.host.verifySource(target.manifest.id)) throw new KernelFault('package-changed');
      const policy = this.host.permissionControl.inspect(identity(target.manifest.id));
      if (policy?.blocked || policy?.preset === 'deny') throw new KernelFault('permission-denied');
      const current = await this.configured(command.connectorId);
      const { applied, desired } = await this.view();
      let binding: CompanionModelBindingView;
      let modelId: string;
      let manualTarget: { baseUrl: string; slot: CredentialSlot } | undefined;
      if (command.connectorId === MANUAL_CONNECTION) {
        const manual = current.description.manual;
        const providerId = command.providerId ?? manual?.activeProviderId;
        const model =
          command.modelId ??
          (providerId === manual?.activeProviderId ? manual?.activeModelId : undefined);
        const provider = manual?.providers.find(({ id }) => id === providerId);
        const slot = provider && current.providerSlots.get(provider.id);
        if (!provider || !slot || !model || !provider.models.some(({ id }) => id === model))
          throw new KernelFault('not-ready');
        if (
          current.revision !== command.expectedConfigRevision ||
          slot.version !== command.expectedCredentialVersion
        )
          throw new KernelFault('conflict');
        if (provider.authMode === 'api-key' && !hasCredential(slot))
          throw new KernelFault('not-ready');
        await this.ensureManualSource(target.manifest.id);
        modelId = model;
        binding = {
          connectorId: command.connectorId,
          configRevision: current.revision,
          credentialVersion: slot.version,
          providerId: provider.id,
          modelId,
        };
        manualTarget = { baseUrl: provider.baseUrl, slot };
      } else {
        if (
          command.connectorId !== desired.connectorId ||
          !applied ||
          command.expectedConfigRevision !== applied.configRevision ||
          command.expectedCredentialVersion !== applied.credentialVersion
        )
          throw new KernelFault(applied ? 'conflict' : 'not-ready');
        if (!current.description.model) throw new KernelFault('not-ready');
        modelId = current.description.model;
        binding = applied;
      }
      const isApplied = sameBinding(binding, applied);
      const checkField = isApplied ? 'check' : 'diagnosticCheck';
      const runField = isApplied ? 'checkRun' : 'diagnosticRun';
      if (this[runField]) throw new KernelFault('conflict');
      const direct =
        manualTarget &&
        this.modelClient(command.connectorId, manualTarget.baseUrl, manualTarget.slot, true);
      const client = direct?.client ?? this.connections.clientFor(this.host.owner());
      const receipt = await this.runtime.state('recordCommand', lookup);
      // The atomic insertion is authoritative even if a pre-lock lookup observed absence.
      if (receipt.status === 'duplicate') return { receipt, view: await this.view() };
      const abort = new AbortController();
      const timeout = AbortSignal.timeout(15000);
      const signal = AbortSignal.any([timeout, abort.signal]);
      const started = performance.now();
      this[checkField] = {
        state: 'validating',
        commandId: command.commandId,
        binding,
        startedAt: Date.now(),
        checkedAt: null,
        elapsedMs: null,
        evidence: null,
        error: null,
      };
      const work = (async () => {
        let error: KernelError | null = null;
        try {
          const generation = await client.respond(
            {
              model: modelId,
              input: [{ type: 'message', role: 'user', content: 'Reply with OK.' }],
              max_output_tokens: 256,
            },
            { signal, diagnostic: true, role: 'probe', onEvent: () => {} },
          );
          if (
            generation.response.status !== 'completed' ||
            !generation.response.output.some(
              (item) =>
                item.type === 'message' &&
                item.role === 'assistant' &&
                item.content.some((part) => part.type === 'output_text' && part.text.trim()),
            )
          )
            throw new KernelFault('unavailable');
          if (current.config['magpieManaged'] === true)
            await this.magpieAvailable(current.config, current.revision);
        } catch (cause) {
          const policy = this.host.permissionControl.inspect(
            identity(this.connections.registration(command.connectorId).manifest.id),
          );
          error = !this.host.verifySource(
            this.connections.registration(command.connectorId).manifest.id,
          )
            ? makeError('package-changed')
            : policy?.blocked || policy?.preset === 'deny'
              ? makeError('permission-denied')
              : timeout.aborted
                ? makeError('timeout')
                : abort.signal.aborted
                  ? makeError('cancelled')
                  : problem(cause);
        } finally {
          await direct?.close();
        }
        const check = this[checkField];
        if (check?.commandId === command.commandId && sameBinding(check.binding, binding))
          this[checkField] = {
            ...check,
            state: error ? 'failed' : 'verified',
            error,
            checkedAt: Date.now(),
            elapsedMs: Math.round(performance.now() - started),
            evidence: current.description.synthetic ? 'synthetic' : 'network',
          };
      })();
      this[runField] = { abort, work };
      void work.then(() => {
        this[runField] = undefined;
        this.runtime.notify();
      });
      this.runtime.notify();
      return { receipt, view: await this.view() };
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.lifetime.abort();
    this.checkRun?.abort.abort();
    this.diagnosticRun?.abort.abort();
    await Promise.all([this.checkRun?.work, this.diagnosticRun?.work]);
    for (const slot of this.slots.values()) slot.value = undefined;
    for (const slot of this.manualSlots.values()) slot.value = undefined;
    this.redactor.clear();
  }
}
