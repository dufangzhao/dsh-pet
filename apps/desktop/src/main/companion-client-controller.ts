import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import {
  COMPANION_MAGPIE_CONNECTOR_ID,
  COMPANION_MANUAL_CONNECTOR_ID,
  DESKTOP_COMPANION_MAX_PENDING,
  isAvatarPromptVocab,
  isCompanionAudience,
  isCompanionConversationAudience,
  isQQStatus,
  type CompanionProfileSaveCommand,
  type CompanionMemoryView,
  type CompanionMemoryUpsertCommand,
  type CompanionMemoryForgetCommand,
  type CompanionMemoryMutationResult,
  DESKTOP_COMPANION_MAX_STATE_BYTES,
  makeError,
  type DesktopCompanionState,
  type DesktopCompanionBridge,
  type DesktopLocalAgentState,
  type DeploymentMode,
  type DesktopCompanionPending,
  type DesktopCompanionTarget,
  type DesktopAgentSetupCompletion,
  type DesktopWorkspaceSetupCompletion,
  type CompanionMagpieCatalog,
  type CompanionMagpieSource,
  type CompanionSnapshot,
  type CompanionCommandReceipt,
  type CompanionStopCommand,
  type CompanionProfileView,
  type CompanionTask,
  type CompanionModelView,
  type CompanionModelSaveCommand,
  type CompanionModelTestCommand,
  type DesktopMaterialUpload,
  type DesktopWorkspacePickRequest,
  type AgentPermissionPolicyView,
  type DesktopAgentPolicyUpdateRequest,
  type AgentApprovalDecisionCommand,
  type AgentPromptAnswerCommand,
  type AgentAuditPage,
  type AgentSkillCatalogView,
  type AgentSkillToggleCommand,
  type CompanionMaterialKind,
  type CompanionMaterialRef,
  type CompanionModelCredentialCommand,
  type CompanionModelFetchCommand,
  type CompanionModelFetchResult,
  type CompanionImageCatalog,
  type DesktopArtifactSave,
  type OwnerRef,
  type Result,
  type KernelError,
  type VoiceView,
  type VoiceTicket,
  type VoiceBeginSelection,
  type VoiceResultKey,
  type VoiceSettingsCommand,
  type VoiceProviderCommand,
  VOICE_FEATURE_PLUGIN_ID,
  SPEECH_SERVICE_PLUGIN_ID,
  type SpeechView,
  type SpeechUtteranceKey,
} from '@pet/contracts';
import { KernelFault } from '@pet/host-kernel';
import {
  getSnapshot,
  REQUEST_TIMEOUT_MS,
  getMemory,
  saveProfile,
  upsertFact,
  forgetFact,
  getProfile,
  getTask,
  sendMessage,
  stopTask,
  stopForeground,
  readMagpieCatalog,
  readModel,
  saveModel,
  testModel,
  uploadMaterial,
  getAgentPolicy,
  updateAgentPolicy,
  decideAgentApproval,
  answerAgentPrompt,
  getAgentAudit,
  getSkills,
  rescanSkills,
  toggleSkill,
  fetchManualModels,
  writeModelCredential,
  getImageCatalog,
  streamEvents,
  getVoice,
  saveVoiceSettings,
  saveAsrProvider,
  getVoiceCatalog,
  beginVoiceCapture,
  getVoiceCapture,
  cancelVoiceCapture,
  uploadVoiceCapture,
  getSpeech,
  saveSpeechProvider,
  getSpeechCatalog,
  testAsrConnection,
  testTtsConnection,
  setCompanionPluginEnabled,
  beginSpeechUtterance,
  reserveSpeechSegment,
  getSpeechUtterance,
  cancelSpeechUtterance,
  consumeSpeechAudio,
  type ClientTransport,
} from '@pet/text-client/protocol';
import { requestJson } from '../../../../plugins/text-client/src/client/request.js';
import type {
  DesktopCompanionHostPort,
  DesktopCompanionSource,
  DesktopCompanionEndpointSave,
  DesktopArtifactDestination,
  DesktopAgentDirectories,
} from './companion-client-types.js';
import {
  saveCompanionArtifact,
  saveCompanionMaterial,
  isCommittedArtifactSave,
  type ArtifactSaveCommit,
} from './companion-artifact.js';

import type { CompanionVoiceSession } from './companion-voice-service.js';
import type { CompanionSpeechSession, SpeechConnectionEvent } from './companion-speech-service.js';

import { hasControls, parseWebAddress } from '../web-address.js';

export function companionEndpoint(input: string): string {
  const url = parseWebAddress(input);
  if (url?.pathname !== '/') throw new KernelFault('invalid-input');
  return url.origin;
}
export function initialDesktopCompanionState(): DesktopCompanionState {
  return {
    version: 1,
    revision: 0,
    source: 'unavailable',
    mode: null,
    localAgent: { phase: 'stopped', error: null },
    baseUrl: '',
    configRevision: 0,
    connectionId: null,
    phase: 'idle',
    confirmedAt: null,
    snapshot: null,
    pending: [],
    error: null,
  };
}
export function desktopModelView(
  view: CompanionModelView,
  allowManualCredentials = false,
): CompanionModelView {
  return {
    ...view,
    connectors: view.connectors.map((item) =>
      allowManualCredentials && item.id === COMPANION_MANUAL_CONNECTOR_ID
        ? item
        : {
            ...item,
            credential: { ...item.credential, writable: false },
            ...(item.providerCredentials && {
              providerCredentials: Object.fromEntries(
                Object.entries(item.providerCredentials).map(([id, credential]) => [
                  id,
                  { ...credential, writable: false },
                ]),
              ),
            }),
          },
    ),
  };
}
/** This bridge is the personal projection, never the operator's broader management view. */
export function desktopPersonalSnapshot(snapshot: CompanionSnapshot): CompanionSnapshot {
  if (snapshot.qq !== undefined && !isQQStatus(snapshot.qq)) throw new KernelFault('invalid-input');
  return {
    ...snapshot,
    messages: snapshot.messages.filter(
      (message) =>
        isCompanionConversationAudience(message.audience) &&
        message.audience.kind === 'owner-private',
    ),
    tasks: snapshot.tasks.filter(
      (task) =>
        isCompanionConversationAudience(task.origin?.audience) &&
        task.origin.audience.kind === 'owner-private',
    ),
    facts: snapshot.facts.filter(
      (fact) =>
        isCompanionAudience(fact.audience) &&
        (fact.audience.kind === 'owner-private' || fact.audience.kind === 'public'),
    ),
  };
}
const fail = <T>(code: KernelError['code']): Result<T> => ({
  ok: false,
  error: makeError(code, false),
});
const problem = (error: unknown): KernelError =>
  error instanceof KernelFault ? error.error : makeError('unavailable', false);
const terminal = (status: string) =>
  ['completed', 'cancelled', 'failed', 'interrupted'].includes(status);
interface Pending {
  readonly key: string;
  readonly view: DesktopCompanionPending;
  readonly promise?: Promise<Result<CompanionCommandReceipt>>;
}
interface Connection {
  readonly id: string;
  readonly clientId: string;
  readonly source: DesktopCompanionSource;
  readonly baseUrl: string;
  readonly owned: boolean;
  token: string;
  readonly abort: AbortController;
  epochAbort: AbortController;
  readonly work: Set<Promise<unknown>>;
  readonly pending: Map<string, Pending>;
  readonly tasks: Map<string, CompanionTask>;
  rejectsAvatarVocab: boolean;
  refresh: Promise<void> | null;
  refreshAgain: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  offSource: () => void;
  confirmation: number;
  follow: Promise<void> | null;
  streaming: boolean;
  restartFollow: boolean;
}

/** One native connection/projection owner shared by both trusted windows. */
export class DesktopCompanionController {
  #state = initialDesktopCompanionState();
  #connection: Connection | null = null;
  #retiring: Promise<void> | null = null;
  #control = false;
  #connecting: Promise<Result<DesktopCompanionState>> | null = null;
  #deploymentChange: Promise<void> = Promise.resolve();
  #deployment: DeploymentMode = 'unset';
  #deploymentRevision = 0;
  #closed = false;
  readonly #voiceRetiring = new Set<(connectionId: string) => Promise<void>>();
  readonly #speechRetiring = new Set<(connectionId: string) => Promise<void>>();
  readonly #speechEvents = new Set<(event: SpeechConnectionEvent) => void>();
  onSpeechEvent(listener: (event: SpeechConnectionEvent) => void): () => void {
    this.#speechEvents.add(listener);
    return () => {
      this.#speechEvents.delete(listener);
    };
  }
  onSpeechRetiring(listener: (connectionId: string) => Promise<void>): () => void {
    this.#speechRetiring.add(listener);
    return () => {
      this.#speechRetiring.delete(listener);
    };
  }
  #speechEvent(event: SpeechConnectionEvent): void {
    for (const listener of this.#speechEvents) listener(event);
  }
  #initialization = 0;
  readonly #offCommit: () => void;
  constructor(
    private readonly host: DesktopCompanionHostPort,
    private readonly destination: DesktopArtifactDestination,
    private readonly changed: () => void,
    private readonly openExternal?: (url: string) => Promise<void>,
    private readonly directories?: DesktopAgentDirectories,
  ) {
    this.#offCommit = host.onConfigurationCommit((revision, baseUrl) => {
      if (revision < this.#state.configRevision) return;
      const active = this.#connection;
      if (active && active.source.configRevision !== revision) {
        const retiring = this.#retire(); // fence token/I/O before any fallible notification
        this.#adoptEndpoint(baseUrl, revision, { snapshot: null, confirmedAt: null, pending: [] });
        void retiring
          .then(async () => {
            if (!this.#control) await this.initialize();
          })
          .catch((error: unknown) =>
            this.#publish({ source: 'unavailable', error: problem(error) }),
          );
      } else this.#adoptEndpoint(baseUrl, revision);
    });
  }
  get mode(): DesktopCompanionState['mode'] {
    return this.#state.mode;
  }
  get baseUrl(): string {
    return this.#state.baseUrl;
  }
  setLocalAgent(state: DesktopLocalAgentState): void {
    this.#publish({ localAgent: state });
  }
  /** Fence the old projection before a new deployment can connect. */
  selectDeployment(mode: DeploymentMode): Promise<void> {
    if (this.#deployment === mode) return this.#deploymentChange;
    this.#deployment = mode;
    this.#deploymentRevision++;
    const previous = this.#deploymentChange;
    const connecting = this.#connecting;
    const retiring = this.#retire();
    if (this.#connection || connecting)
      this.#publish({ snapshot: null, confirmedAt: null, pending: [], error: null });
    const draining = Promise.all([previous, retiring, connecting]).then(() => undefined);
    this.#deploymentChange = draining.catch(() => {});
    return draining;
  }
  #adoptEndpoint(
    baseUrl: string,
    configRevision: number,
    patch?: Partial<DesktopCompanionState>,
  ): void {
    if (
      configRevision < this.#state.configRevision ||
      (!patch &&
        this.#state.baseUrl === baseUrl &&
        this.#state.configRevision === configRevision &&
        this.#state.mode !== null)
    )
      return;
    this.#initialization++;
    this.#publish({ ...patch, baseUrl, configRevision });
  }
  async initialize(): Promise<void> {
    const issued = ++this.#initialization;
    const endpoint = await this.host.readEndpoint();
    const source = await this.host.readSource();
    if (this.#closed || issued !== this.#initialization) return;
    this.#publish({
      ...(endpoint.ok
        ? { baseUrl: endpoint.value.baseUrl, configRevision: endpoint.value.revision }
        : {}),
      source: source.ok ? 'ready' : endpoint.ok ? 'disabled' : 'unavailable',
      error: source.ok ? null : source.error,
    });
  }
  async getState(consoleRole = false): Promise<Result<DesktopCompanionState>> {
    const state = structuredClone(this.#state);
    const snapshot = state.snapshot;
    const connection = this.#connection;
    return {
      ok: true,
      value: {
        ...state,
        ...(snapshot?.model && {
          snapshot: {
            ...snapshot,
            model: desktopModelView(
              snapshot.model,
              consoleRole && connection?.owned === true && this.#current(connection),
            ),
          },
        }),
      },
    };
  }
  #publish(patch: Partial<DesktopCompanionState>): void {
    if (this.#closed) return;
    const mode =
      patch.mode ??
      (patch.baseUrl === undefined
        ? this.#state.mode
        : this.#connection?.owned || !patch.baseUrl
          ? 'local-host'
          : 'remote');
    const next = {
      ...this.#state,
      ...patch,
      mode,
      revision: this.#state.revision + 1,
    };
    if (mode === 'local-host' && this.directories)
      next.defaultWorkspacePath = this.directories.defaultWorkspace;
    else delete next.defaultWorkspacePath;
    if (
      Buffer.byteLength(JSON.stringify({ ok: true, value: next })) >
      DESKTOP_COMPANION_MAX_STATE_BYTES
    )
      throw new KernelFault('quota-exceeded');
    const wasLive = this.#state.phase === 'live';
    this.#state = next;
    if (this.#connection && wasLive && next.phase !== 'live')
      this.#speechEvent({
        kind: 'fence',
        connectionId: this.#connection.id,
        error: next.error ?? makeError('stale-owner', false),
      });
    if (this.#connection && !wasLive && next.phase === 'live')
      this.#speechEvent({ kind: 'live', connectionId: this.#connection.id });
    this.changed();
  }
  #current(connection: Connection): boolean {
    return (
      !this.#closed &&
      this.#connection === connection &&
      !connection.abort.signal.aborted &&
      !connection.source.signal.aborted
    );
  }
  #binding(target: DesktopCompanionTarget, live = true): Connection {
    const active = this.#connection;
    if (!active || target.connectionId !== active.id || !this.#current(active))
      throw new KernelFault('stale-owner');
    if (live && this.#state.phase !== 'live') throw new KernelFault('not-ready');
    return active;
  }
  /** Native-only handoff to the explicitly selected local host; never exposed as a secret getter. */
  async handoffCurrentAgent<T>(
    target: DesktopCompanionTarget,
    receive: (
      agent: {
        readonly baseUrl: string;
        readonly agentId: string;
        readonly agentEpoch: string;
        readonly token: string;
      },
      signal: AbortSignal,
    ) => Promise<Result<T>>,
  ): Promise<Result<T>> {
    try {
      const connection = this.#binding(target);
      const snapshot = this.#state.snapshot;
      if (!snapshot) return fail('not-ready');
      const agentId = snapshot.agent.id;
      const agentEpoch = snapshot.epoch;
      return await this.#run(connection, async (transport, signal) => {
        if (
          !this.#current(connection) ||
          this.#state.snapshot?.agent.id !== agentId ||
          this.#state.snapshot?.epoch !== agentEpoch
        )
          return fail('stale-owner');
        return receive(
          { baseUrl: transport.baseUrl, agentId, agentEpoch, token: transport.token },
          signal,
        );
      });
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }
  async #run<T>(
    connection: Connection,
    operation: (transport: ClientTransport, signal: AbortSignal) => Promise<Result<T>>,
    commit?: ArtifactSaveCommit,
  ): Promise<Result<T>> {
    if (!this.#current(connection)) return fail('stale-owner');
    const work = (async (): Promise<Result<T>> => {
      try {
        const result = await this.host.withToken(
          connection.source,
          connection.token,
          AbortSignal.any([connection.abort.signal, connection.source.signal]),
          (token, signal) => operation({ baseUrl: connection.baseUrl, token }, signal),
          commit,
        );
        if (
          commit?.connectionId === connection.id &&
          isCommittedArtifactSave(result, commit, connection.source)
        )
          return result;
        if (!this.#current(connection)) return fail('stale-owner');
        const sourceCurrent = await this.host.isCurrent(connection.source);
        if (!this.#current(connection)) return fail('stale-owner');
        if (!sourceCurrent) {
          this.#invalidate(connection, makeError('permission-denied', false));
          return fail('stale-owner');
        }
        return result;
      } catch (error) {
        if (this.#current(connection)) {
          const sourceCurrent = await this.host.isCurrent(connection.source).catch(() => false);
          if (this.#current(connection) && !sourceCurrent)
            this.#invalidate(connection, problem(error));
        }
        return { ok: false, error: problem(error) };
      }
    })();
    connection.work.add(work);
    try {
      return await work;
    } finally {
      connection.work.delete(work);
    }
  }
  onVoiceRetiring(listener: (connectionId: string) => Promise<void>): () => void {
    this.#voiceRetiring.add(listener);
    return () => {
      this.#voiceRetiring.delete(listener);
    };
  }
  voiceSession(target: DesktopCompanionTarget): CompanionVoiceSession {
    const connection = this.#binding(target);
    const agent = this.#state.snapshot?.agent;
    if (!agent || agent.status === 'unavailable') throw new KernelFault('not-ready');
    const agentId = agent.id;
    const serviceEpoch = this.#state.snapshot?.epoch;
    const current = () =>
      this.#current(connection) &&
      this.#state.phase === 'live' &&
      this.#state.snapshot?.agent.id === agentId &&
      this.#state.snapshot.epoch === serviceEpoch;
    const run = <T>(
      operation: (transport: ClientTransport, signal: AbortSignal) => Promise<Result<T>>,
      signal?: AbortSignal,
    ) => {
      if (!current()) return Promise.resolve(fail<T>('stale-owner'));
      return this.#run(connection, async (transport, authorized) => {
        if (!current()) return fail<T>('stale-owner');
        const value = await operation(
          transport,
          signal ? AbortSignal.any([authorized, signal]) : authorized,
        );
        return current() ? value : fail<T>('stale-owner');
      });
    };
    const view = (value: VoiceView) => ({
      ...value,
      providers: value.providers.map((provider) => ({
        ...provider,
        credential: { ...provider.credential, writable: false },
      })),
    });
    const manage = async (operation: Parameters<typeof run<VoiceView>>[0]) => {
      const result = await run(operation);
      return result.ok ? { ok: true as const, value: view(result.value) } : result;
    };
    return Object.freeze<CompanionVoiceSession>({
      connectionId: connection.id,
      clientId: connection.clientId,
      agentId,
      signal: connection.abort.signal,
      isCurrent: async () => {
        if (!current()) return false;
        const valid = await this.host.isCurrent(connection.source);
        return current() && valid;
      },
      readVoice: async (signal?: AbortSignal) => {
        const result = await run((t, s) => getVoice(t, s), signal);
        return result.ok ? { ok: true as const, value: view(result.value) } : result;
      },
      saveSettings: (command: VoiceSettingsCommand) =>
        manage((t, s) => saveVoiceSettings(t, command, s)),
      saveProvider: (command: VoiceProviderCommand) =>
        manage((t, s) => saveAsrProvider(t, command, s)),
      catalog: (input: { providerRef: string; bindingId: string }) =>
        run((t, s) => getVoiceCatalog(t, input, s)),
      setEnabled: (enabled) =>
        manage(async (t, s) => {
          const result = await setCompanionPluginEnabled(
            t,
            VOICE_FEATURE_PLUGIN_ID,
            { commandId: randomUUID(), enabled },
            s,
          );
          this.#schedule(connection);
          if (!result.ok) return result;
          const current = await getVoice(t, s);
          return current.ok && current.value.feature.source !== (enabled ? 'ready' : 'disabled')
            ? fail('not-ready')
            : current;
        }),
      testConnection: (input) => manage((t, s) => testAsrConnection(t, input, s)),
      begin: (selection: VoiceBeginSelection, signal: AbortSignal) =>
        run<VoiceTicket>(
          (t, s) =>
            beginVoiceCapture(t, { ...selection, clientId: connection.clientId, agentId }, s),
          signal,
        ),
      upload: (ticket: VoiceTicket, samples: number, pcm: Uint8Array, signal: AbortSignal) =>
        ticket.clientId !== connection.clientId || ticket.agentId !== agentId
          ? Promise.resolve(fail('stale-owner'))
          : run((t, s) => uploadVoiceCapture(t, ticket, samples, pcm, s), signal),
      result: (key: VoiceResultKey, signal?: AbortSignal) =>
        key.clientId !== connection.clientId || key.agentId !== agentId
          ? Promise.resolve(fail('stale-owner'))
          : run((t, s) => getVoiceCapture(t, key, s), signal),
      cancel: (ticket: VoiceTicket) =>
        ticket.clientId !== connection.clientId || ticket.agentId !== agentId
          ? Promise.resolve(fail('stale-owner'))
          : run((t, s) => cancelVoiceCapture(t, ticket, s)),
    });
  }
  speechSession(target: DesktopCompanionTarget): CompanionSpeechSession {
    const connection = this.#binding(target);
    const snapshot = this.#state.snapshot;
    if (!snapshot || snapshot.agent.status === 'unavailable') throw new KernelFault('not-ready');
    const agentId = snapshot.agent.id,
      serviceEpoch = snapshot.epoch;
    const current = () =>
      this.#current(connection) &&
      this.#state.phase === 'live' &&
      this.#state.snapshot?.agent.id === agentId &&
      this.#state.snapshot.epoch === serviceEpoch;
    const run = <T>(
      operation: (t: ClientTransport, s: AbortSignal) => Promise<Result<T>>,
      signal?: AbortSignal,
    ): Promise<Result<T>> => {
      if (!current()) return Promise.resolve(fail('stale-owner'));
      return this.#run(connection, async (t, authorized) => {
        if (!current()) return fail('stale-owner');
        const result = await operation(
          t,
          signal ? AbortSignal.any([authorized, signal]) : authorized,
        );
        return current() ? result : fail('stale-owner');
      });
    };
    const matches = (key: SpeechUtteranceKey) =>
      key.clientId === connection.clientId &&
      key.agentId === agentId &&
      key.serviceEpoch === serviceEpoch;
    const view = (value: SpeechView): SpeechView => ({
      ...value,
      providers: value.providers.map((p) => ({
        ...p,
        credential: { ...p.credential, writable: false },
      })),
    });
    return Object.freeze<CompanionSpeechSession>({
      connectionId: connection.id,
      clientId: connection.clientId,
      agentId,
      serviceEpoch,
      signal: AbortSignal.any([connection.abort.signal, connection.source.signal]),
      isCurrent: async () =>
        current() && (await this.host.isCurrent(connection.source)) && current(),
      baseline: (signal) =>
        run(async (t, s) => {
          const result = await getSnapshot(t, s);
          return result.ok &&
            result.value.agent.id === agentId &&
            result.value.epoch === serviceEpoch
            ? {
                ok: true,
                value: {
                  connectionId: connection.id,
                  clientId: connection.clientId,
                  agentId,
                  serviceEpoch,
                  cursor: result.value.cursor,
                },
              }
            : result.ok
              ? fail('stale-owner')
              : result;
        }, signal),
      readSpeech: async (signal) => {
        const result = await run(getSpeech, signal);
        return result.ok ? { ok: true, value: view(result.value) } : result;
      },
      saveProvider: async (command) => {
        const result = await run((t, s) => saveSpeechProvider(t, command, s));
        this.#schedule(connection);
        return result.ok ? { ok: true, value: view(result.value) } : result;
      },
      catalog: (input) => run((t, s) => getSpeechCatalog(t, input, s)),
      setEnabled: async (enabled) => {
        const result = await run(async (t, s) => {
          const changed = await setCompanionPluginEnabled(
            t,
            SPEECH_SERVICE_PLUGIN_ID,
            { commandId: randomUUID(), enabled },
            s,
          );
          return changed.ok ? getSpeech(t, s) : changed;
        });
        this.#schedule(connection);
        if (!result.ok) return result;
        return result.value.feature.source === (enabled ? 'ready' : 'disabled')
          ? { ok: true, value: view(result.value) }
          : fail('not-ready');
      },
      testConnection: async (input) => {
        const result = await run((t, s) => testTtsConnection(t, input, s));
        return result.ok ? { ok: true, value: view(result.value) } : result;
      },
      begin: (input, signal) =>
        matches(input)
          ? run((t, s) => beginSpeechUtterance(t, input, s), signal)
          : Promise.resolve(fail('stale-owner')),
      reserve: (input, signal) =>
        matches(input)
          ? run((t, s) => reserveSpeechSegment(t, input, s), signal)
          : Promise.resolve(fail('stale-owner')),
      consumeAudio: (input, binding, signal, consume) =>
        matches(input)
          ? run(async (t, s) => {
              const result = await consumeSpeechAudio(t, input, binding, consume, s);
              return result.ok ? { ok: true, value: null } : result;
            }, signal)
          : Promise.resolve(fail('stale-owner')),
      status: (input, signal) =>
        matches(input)
          ? run((t, s) => getSpeechUtterance(t, input, s), signal)
          : Promise.resolve(fail('stale-owner')),
      cancel: (input) =>
        matches(input)
          ? run((t, s) => cancelSpeechUtterance(t, input, s))
          : Promise.resolve(fail('stale-owner')),
    });
  }
  connect(
    input: Parameters<DesktopCompanionBridge['connect']>[0],
    requireRemoteDeployment = false,
  ): Promise<Result<DesktopCompanionState>> {
    if (requireRemoteDeployment && this.#deployment !== 'remote')
      return Promise.resolve(fail('permission-denied'));
    return this.#startConnection(input, input.expectedRevision);
  }
  connectOwnedAgent(
    endpoint: { baseUrl: string; token: string },
    signal: AbortSignal,
  ): Promise<Result<DesktopCompanionState>> {
    return this.#startConnection(endpoint, null, signal);
  }
  #startConnection(
    endpoint: { baseUrl: string; token: string },
    expectedRevision: number | null,
    signal?: AbortSignal,
  ): Promise<Result<DesktopCompanionState>> {
    if (
      this.#closed ||
      this.#control ||
      (this.#deployment === 'local') !== (expectedRevision === null)
    )
      return Promise.resolve(fail('conflict'));
    const revision = this.#deploymentRevision;
    const current = () =>
      !this.#closed && revision === this.#deploymentRevision && !signal?.aborted;
    this.#control = true;
    const pending = this.#connect(endpoint, expectedRevision, current).finally(() => {
      this.#connecting = null;
      this.#control = false;
    });
    this.#connecting = pending;
    return pending;
  }
  async #connect(
    input: { baseUrl: string; token: string },
    expectedRevision: number | null,
    selected: () => boolean,
  ): Promise<Result<DesktopCompanionState>> {
    this.#initialization++;
    let committed: DesktopCompanionEndpointSave | null = null;
    try {
      await this.#deploymentChange;
      if (!selected()) return fail('stale-owner');
      const baseUrl = companionEndpoint(input.baseUrl);
      const bytes = Buffer.byteLength(input.token);
      if (bytes < 24 || bytes > 512 || hasControls(input.token)) return fail('invalid-input');
      const source = await this.host.readSource();
      if (!selected()) return fail('stale-owner');
      if (!source.ok) return source;
      if (expectedRevision === null) {
        // Admission uses the saved source revision, while the transport address is process-owned.
        committed = {
          baseUrl: source.value.baseUrl,
          configRevision: source.value.configRevision,
          source,
        };
      } else {
        const saved = await this.host.saveEndpoint(baseUrl, expectedRevision);
        if (!saved.ok) return saved;
        committed = saved.value;
      }
      if (!selected()) return fail('stale-owner');
      const retiring = this.#retire();
      this.#adoptEndpoint(committed.baseUrl, committed.configRevision);
      try {
        await retiring;
      } catch (error) {
        if (!selected()) return fail('stale-owner');
        if (this.#state.configRevision > committed.configRevision) return fail('conflict');
        this.#publish({ error: problem(error), source: 'unavailable' });
        return this.getState();
      }
      if (!selected()) return fail('stale-owner');
      if (this.#state.configRevision > committed.configRevision) return fail('conflict');
      if (!committed.source.ok) {
        this.#publish({
          source: 'unavailable',
          phase: 'offline',
          error: committed.source.error,
        });
        return this.getState();
      }
      const current = await this.host.readSource();
      if (!selected()) return fail('stale-owner');
      if (this.#state.configRevision > committed.configRevision) return fail('conflict');
      if (!current.ok) {
        this.#publish({ error: current.error, source: 'unavailable' });
        return this.getState();
      }
      if (
        current.value.configRevision !== committed.configRevision ||
        current.value.signal.aborted
      ) {
        this.#publish({
          baseUrl: current.value.baseUrl,
          configRevision: current.value.configRevision,
          source: 'unavailable',
          phase: 'offline',
          error: makeError(current.value.signal.aborted ? 'stale-owner' : 'conflict', false),
        });
        return this.getState();
      }
      const connection: Connection = {
        id: randomUUID(),
        clientId: randomUUID(),
        source: current.value,
        baseUrl,
        owned: expectedRevision === null,
        token: input.token,
        abort: new AbortController(),
        epochAbort: new AbortController(),
        work: new Set(),
        pending: new Map(),
        tasks: new Map(),
        rejectsAvatarVocab: false,
        refresh: null,
        refreshAgain: false,
        timer: null,
        offSource: () => {},
        confirmation: 0,
        follow: null,
        streaming: false,
        restartFollow: false,
      };
      this.#connection = connection;
      const sourceAborted = () => {
        void this.retireSource(connection.source.owner).catch((error: unknown) =>
          this.#publish({ source: 'unavailable', error: problem(error) }),
        );
      };
      connection.source.signal.addEventListener('abort', sourceAborted, { once: true });
      connection.offSource = () =>
        connection.source.signal.removeEventListener('abort', sourceAborted);
      if (connection.source.signal.aborted) {
        await this.retireSource(connection.source.owner);
        if (this.#state.configRevision > committed.configRevision) return fail('conflict');
        this.#publish({
          source: 'unavailable',
          phase: 'offline',
          error: makeError('stale-owner', false),
        });
        return this.getState();
      }
      this.#publish({
        source: 'ready',
        mode: connection.owned ? 'local-host' : 'remote',
        baseUrl: current.value.baseUrl,
        configRevision: current.value.configRevision,
        connectionId: connection.id,
        phase: 'connecting',
        snapshot: null,
        pending: [],
        confirmedAt: null,
        error: null,
      });
      await this.#refresh(connection);
      if (!selected()) return fail('stale-owner');
      if (this.#current(connection) && this.#state.phase === 'live') this.#startFollow(connection);
      return this.getState();
    } catch (error) {
      if (!selected()) return fail('stale-owner');
      if (committed) {
        let failure = problem(error);
        try {
          await this.#retire();
        } catch (drainError) {
          failure = problem(drainError);
        }
        if (this.#state.configRevision > committed.configRevision) return fail('conflict');
        this.#publish({ source: 'unavailable', error: failure });
        return this.getState();
      }
      return { ok: false, error: problem(error) };
    }
  }
  /** The deployment choice can retry only the current desktop-owned connection. */
  reconnectOwnedAgent(): Promise<Result<DesktopCompanionState>> | null {
    const connection = this.#connection;
    if (
      this.#deployment !== 'local' ||
      this.#control ||
      this.#state.phase !== 'offline' ||
      !connection?.owned ||
      !this.#current(connection)
    )
      return null;
    return this.reconnect({ connectionId: connection.id });
  }
  async reconnect(
    target: DesktopCompanionTarget,
    consoleRole = false,
  ): Promise<Result<DesktopCompanionState>> {
    if (this.#control) return fail('conflict');
    this.#control = true;
    try {
      const active = this.#binding(target, false);
      if (this.#state.phase === 'live') return this.getState(consoleRole);
      this.#publish({ phase: 'connecting', error: null });
      active.confirmation++;
      if (active.refresh) await active.refresh;
      await this.#refresh(active);
      const next = await this.getState();
      if (this.#current(active) && next.ok && next.value.phase === 'live')
        this.#startFollow(active);
      return this.getState(consoleRole);
    } catch (error) {
      return { ok: false, error: problem(error) };
    } finally {
      this.#control = false;
    }
  }
  async disconnect(target: DesktopCompanionTarget): Promise<Result<DesktopCompanionState>> {
    if (this.#control) return fail('conflict');
    this.#control = true;
    try {
      this.#binding(target, false);
      await this.#retire();
      this.#publish({ phase: 'idle', connectionId: null, pending: [], error: null });
      return this.getState();
    } catch (error) {
      this.#publish({ source: 'unavailable', error: problem(error) });
      return this.getState();
    } finally {
      this.#control = false;
    }
  }
  async openWeb(target: DesktopCompanionTarget): Promise<Result<null>> {
    try {
      const connection = this.#binding(target);
      const open = this.openExternal;
      if (!open) return fail('not-ready');
      const url = companionEndpoint(connection.baseUrl);
      const work = (async (): Promise<Result<null>> => {
        const current = await this.host.isCurrent(connection.source);
        if (!this.#current(connection) || this.#state.phase !== 'live') return fail('stale-owner');
        if (!current) {
          this.#invalidate(connection, makeError('permission-denied', false));
          return fail('stale-owner');
        }
        await open(url);
        return { ok: true, value: null };
      })();
      connection.work.add(work);
      try {
        return await work;
      } finally {
        connection.work.delete(work);
      }
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }
  async refresh(
    target: DesktopCompanionTarget,
    consoleRole = false,
  ): Promise<Result<DesktopCompanionState>> {
    try {
      await this.#refresh(this.#binding(target));
      return this.getState(consoleRole);
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }
  #adopt(connection: Connection, snapshot: CompanionSnapshot): void {
    if (!this.#current(connection)) return;
    try {
      snapshot = desktopPersonalSnapshot(snapshot);
    } catch (error) {
      this.#publish({ phase: 'offline', error: problem(error) });
      return;
    }
    const previous = this.#state.snapshot;
    if (
      previous &&
      (previous.agent.id !== snapshot.agent.id || previous.epoch !== snapshot.epoch)
    ) {
      connection.epochAbort.abort();
      connection.epochAbort = new AbortController();
      // Fence the captured audio intent before publishing a replacement Agent/service epoch.
      this.#speechEvent({
        kind: 'fence',
        connectionId: connection.id,
        error: makeError('stale-owner', false),
      });
      void Promise.allSettled(
        [...this.#voiceRetiring, ...this.#speechRetiring].map((listener) =>
          listener(connection.id),
        ),
      );
    }
    for (const [id, pending] of connection.pending) {
      if (pending.view.kind === 'message' && snapshot.messages.some((item) => item.inputId === id))
        connection.pending.delete(id);
      if (
        pending.view.kind === 'stop' &&
        snapshot.tasks.some((item) => item.id === pending.view.taskId && terminal(item.status))
      )
        connection.pending.delete(id);
    }
    this.#publish({
      phase: 'live',
      error: null,
      confirmedAt: Date.now(),
      snapshot,
      pending: [...connection.pending.values()].map((item) => item.view),
    });
  }
  #schedule(connection: Connection): void {
    if (!this.#current(connection) || connection.timer || this.#state.phase !== 'live') return;
    connection.timer = setTimeout(() => {
      connection.timer = null;
      if (this.#state.phase === 'live') void this.#refresh(connection);
    }, 120);
  }
  async #refresh(connection: Connection): Promise<void> {
    if (connection.refresh) {
      connection.refreshAgain = true;
      return connection.refresh;
    }
    const confirmation = connection.confirmation;
    const refresh = (async () => {
      const result = await this.#run(connection, (transport, signal) =>
        getSnapshot(transport, signal),
      );
      if (!this.#current(connection)) return;
      if (confirmation !== connection.confirmation) return;
      if (result.ok) {
        this.#adopt(connection, result.value);
        this.#speechEvent({ kind: 'refresh', connectionId: connection.id });
      } else this.#publish({ phase: 'offline', error: result.error });
    })();
    connection.refresh = refresh;
    try {
      await refresh;
    } finally {
      connection.refresh = null;
      if (connection.refreshAgain) {
        connection.refreshAgain = false;
        this.#schedule(connection);
      }
    }
  }
  #startFollow(connection: Connection): void {
    if (connection.follow) {
      connection.restartFollow = !connection.streaming;
      return;
    }
    connection.restartFollow = false;
    const work = this.#follow(connection);
    connection.follow = work;
    void work
      .catch((error: unknown) => {
        if (this.#current(connection)) this.#publish({ phase: 'offline', error: problem(error) });
      })
      .finally(() => {
        connection.follow = null;
        if (connection.restartFollow && this.#current(connection) && this.#state.phase === 'live')
          this.#startFollow(connection);
      });
  }
  async #follow(connection: Connection): Promise<void> {
    while (this.#current(connection)) {
      const snapshot = this.#state.snapshot;
      if (!snapshot) return;
      connection.streaming = true;
      this.#speechEvent({ kind: 'live', connectionId: connection.id });
      const result = await this.#run(connection, async (transport, signal) => ({
        ok: true,
        value: await streamEvents(
          transport,
          {
            after: snapshot.cursor,
            epoch: snapshot.epoch,
            signal,
            onInvalidEvent: () => {
              if (this.#current(connection))
                this.#speechEvent({
                  kind: 'invalid',
                  connectionId: connection.id,
                });
            },
          },
          (message) => {
            if (!this.#current(connection)) return;
            if (message.kind === 'companion')
              this.#speechEvent({
                kind: 'event',
                baseline: {
                  connectionId: connection.id,
                  clientId: connection.clientId,
                  agentId: this.#state.snapshot?.agent.id ?? snapshot.agent.id,
                  serviceEpoch: snapshot.epoch,
                  cursor: snapshot.cursor,
                },
                event: message.event,
              });
            void this.host
              .isCurrent(connection.source)
              .then((valid) => {
                if (!this.#current(connection)) return;
                if (valid) this.#schedule(connection);
                else this.#invalidate(connection, makeError('permission-denied', false));
              })
              .catch((error: unknown) => {
                if (this.#current(connection)) this.#invalidate(connection, problem(error));
              });
          },
        ),
      }));
      if (!this.#current(connection)) return;
      connection.streaming = false;
      const confirmation = ++connection.confirmation;
      if (connection.timer) clearTimeout(connection.timer);
      connection.timer = null;
      connection.refreshAgain = false;
      const error = !result.ok
        ? result.error
        : result.value.kind === 'failed'
          ? result.value.error
          : makeError('network');
      this.#publish({ phase: 'offline', error });
      if (error.code === 'auth-failed') return;
      const next = await this.#run(connection, (transport, signal) =>
        getSnapshot(transport, signal),
      );
      if (!this.#current(connection) || connection.confirmation !== confirmation) return;
      if (!next.ok) {
        this.#publish({ phase: 'offline', error: next.error });
        return;
      }
      if (next.value.epoch === snapshot.epoch && next.value.agent.id === snapshot.agent.id) return;
      this.#adopt(connection, next.value);
    }
  }
  async #command(
    connection: Connection,
    id: string,
    kind: 'message' | 'stop',
    payload: string,
    taskId: string | null,
    operation: (
      transport: ClientTransport,
      signal: AbortSignal,
    ) => Promise<Result<CompanionCommandReceipt>>,
  ): Promise<Result<CompanionCommandReceipt>> {
    const existing = connection.pending.get(id);
    if (existing && existing.key !== payload) return fail('conflict');
    if (existing?.promise) return existing.promise;
    if (!existing && connection.pending.size >= DESKTOP_COMPANION_MAX_PENDING)
      return fail('quota-exceeded');
    const view: DesktopCompanionPending = { commandId: id, kind, taskId, status: 'sending' };
    const work = this.#run(connection, operation);
    const pending: Pending = { key: payload, view, promise: work };
    connection.pending.set(id, pending);
    this.#publish({ pending: [...connection.pending.values()].map((item) => item.view) });
    const result = await work;
    if (!this.#current(connection)) return fail('stale-owner');
    if (connection.pending.get(id) !== pending) return result;
    if (result.ok || ['network', 'timeout', 'unavailable', 'internal'].includes(result.error.code))
      connection.pending.set(id, {
        key: payload,
        view: { ...view, status: result.ok ? 'accepted' : 'uncertain' },
      });
    else connection.pending.delete(id);
    this.#publish({ pending: [...connection.pending.values()].map((item) => item.view) });
    this.#schedule(connection); // One reconciliation also resolves uncertain receipts; never resend.
    return result;
  }
  async sendMessage(
    input: Parameters<DesktopCompanionBridge['sendMessage']>[0],
  ): Promise<Result<CompanionCommandReceipt>> {
    try {
      const { commandId, avatarVocab, materialIds, skillHint } = input;
      if (avatarVocab !== undefined && !isAvatarPromptVocab(avatarVocab))
        return fail('invalid-input');
      const connection = this.#binding(input);
      const text = input.text.trim();
      if (!text || text.length > 8000) return fail('invalid-input');
      const command = {
        commandId,
        text,
        ...(materialIds === undefined ? {} : { materialIds }),
        ...(skillHint === undefined ? {} : { skillHint }),
      };
      return await this.#command(
        connection,
        commandId,
        'message',
        JSON.stringify(['message', text, materialIds ?? [], skillHint ?? null]),
        null,
        async (transport, signal) => {
          if (avatarVocab === undefined || connection.rejectsAvatarVocab)
            return sendMessage(transport, command, signal);
          const tagged = { ...command, avatarVocab };
          const result = await sendMessage(transport, tagged, signal);
          if (
            result.ok ||
            result.error.code !== 'invalid-input' ||
            connection.owned ||
            signal.aborted ||
            !this.#current(connection)
          )
            return result;
          // Older remote Agents reject the extra key before admitting the command.
          const legacy = await sendMessage(transport, command, signal);
          if (legacy.ok) connection.rejectsAvatarVocab = true;
          return legacy;
        },
      );
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }
  recordPetInteraction(
    input: Parameters<DesktopCompanionBridge['recordPetInteraction']>[0],
  ): Promise<Result<null>> {
    return this.#agent(
      input,
      async (transport, signal) => {
        const result = await requestJson(
          transport,
          '/api/pet-interactions',
          {
            method: 'POST',
            signal,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(input.command),
          },
          REQUEST_TIMEOUT_MS,
        );
        if (!result.ok) return result;
        return result.value === null ? { ok: true, value: null } : fail('unavailable');
      },
      true,
    );
  }

  async stopTask(
    input: DesktopCompanionTarget & CompanionStopCommand & { taskId: string },
  ): Promise<Result<CompanionCommandReceipt>> {
    try {
      const connection = this.#binding(input);
      return await this.#command(
        connection,
        input.commandId,
        'stop',
        JSON.stringify(['stop', input.taskId]),
        input.taskId,
        (transport, signal) =>
          stopTask(transport, input.taskId, { commandId: input.commandId }, signal),
      );
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }
  async stopForeground(input: DesktopCompanionTarget): Promise<Result<null>> {
    try {
      const connection = this.#binding(input);
      return await this.#run(connection, (transport, signal) =>
        stopForeground(transport, randomUUID(), signal),
      );
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }
  async readProfile(input: DesktopCompanionTarget): Promise<Result<CompanionProfileView>> {
    try {
      const connection = this.#binding(input);
      const result = await this.#run(connection, getProfile);
      if (
        result.ok &&
        (result.value.agentId !== this.#state.snapshot?.agent.id ||
          result.value.revision !== this.#state.snapshot?.agent.profileRevision)
      ) {
        this.#schedule(connection);
        return fail('conflict');
      }
      return result;
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }
  readMemory(input: DesktopCompanionTarget): Promise<Result<CompanionMemoryView>> {
    return this.#managed(input, getMemory, (view) => view.agentId, false);
  }
  saveProfile(
    input: DesktopCompanionTarget & { command: CompanionProfileSaveCommand },
  ): Promise<Result<CompanionProfileView>> {
    return this.#managed(
      input,
      (t, s) => saveProfile(t, input.command, s),
      (view) => view.agentId,
      true,
    );
  }
  upsertFact(
    input: DesktopCompanionTarget & { command: CompanionMemoryUpsertCommand },
  ): Promise<Result<CompanionMemoryMutationResult>> {
    return this.#managed(
      input,
      (t, s) => upsertFact(t, input.command, s),
      (value) => value.view.agentId,
      true,
    );
  }
  forgetFact(
    input: DesktopCompanionTarget & { command: CompanionMemoryForgetCommand },
  ): Promise<Result<CompanionMemoryMutationResult>> {
    return this.#managed(
      input,
      (t, s) => forgetFact(t, input.command, s),
      (value) => value.view.agentId,
      true,
    );
  }
  async #managed<T>(
    input: DesktopCompanionTarget,
    operation: (t: ClientTransport, s: AbortSignal) => Promise<Result<T>>,
    identity: (value: T) => string,
    mutation: boolean,
  ): Promise<Result<T>> {
    try {
      const connection = this.#binding(input);
      const agentId = this.#state.snapshot?.agent.id;
      const result = await this.#run(connection, operation);
      if (mutation) this.#schedule(connection);
      return result.ok && identity(result.value) !== agentId ? fail('unavailable') : result;
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }
  async readTask(
    input: DesktopCompanionTarget & { taskId: string },
  ): Promise<Result<CompanionTask>> {
    try {
      const connection = this.#binding(input);
      const result = await this.#run(connection, (transport, signal) =>
        getTask(transport, input.taskId, signal),
      );
      if (result.ok) {
        if (connection.tasks.size >= 16) connection.tasks.clear();
        connection.tasks.set(result.value.id, result.value);
      }
      return result;
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }
  async readMagpieCatalog(
    input: DesktopCompanionTarget & { source?: CompanionMagpieSource },
  ): Promise<Result<CompanionMagpieCatalog>> {
    try {
      const connection = this.#binding(input);
      if (!connection.owned || this.#deployment !== 'local') return fail('permission-denied');
      const epochSignal = connection.epochAbort.signal;
      const result = await this.#run(connection, (transport, signal) =>
        readMagpieCatalog(transport, AbortSignal.any([signal, epochSignal]), input.source),
      );
      if (epochSignal.aborted) return fail('stale-owner');
      if (result.ok) this.#schedule(connection);
      return result;
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }
  async #agent<T>(
    input: DesktopCompanionTarget,
    operation: (transport: ClientTransport, signal: AbortSignal) => Promise<Result<T>>,
    mutation = false,
    requireOwned = false,
  ): Promise<Result<T>> {
    try {
      const connection = this.#binding(input);
      if (requireOwned && (!connection.owned || this.#deployment !== 'local'))
        return fail('permission-denied');
      const result = await this.#run(connection, operation);
      if (result.ok && mutation) this.#schedule(connection);
      return result;
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }

  uploadMaterial(
    { connectionId, ...material }: DesktopMaterialUpload,
    kind: Exclude<CompanionMaterialKind, 'voice'>,
  ): Promise<Result<CompanionMaterialRef>> {
    return this.#agent({ connectionId }, (transport, signal) =>
      uploadMaterial(transport, { ...material, kind }, signal),
    );
  }

  updateAgentPolicy(
    input: DesktopAgentPolicyUpdateRequest,
  ): Promise<Result<AgentPermissionPolicyView>> {
    return this.#agent(
      input,
      (transport, signal) => {
        const snapshot = this.#state.snapshot;
        if (
          (input.expectedAgentId !== undefined && snapshot?.agent.id !== input.expectedAgentId) ||
          (input.expectedEpoch !== undefined && snapshot?.epoch !== input.expectedEpoch)
        )
          return Promise.resolve(fail('stale-owner'));
        const policy = snapshot?.agentPolicy;
        if (!policy) return Promise.resolve(fail('not-ready'));
        if (policy.revision !== input.command.expectedRevision)
          return Promise.resolve(fail('conflict'));
        return updateAgentPolicy(
          transport,
          { ...input.command, workspaceRoot: policy.workspaceRoot },
          signal,
        );
      },
      true,
    );
  }

  pickWorkspaceDirectory(
    input: DesktopWorkspacePickRequest,
    senderId: number,
    stillTrusted: () => boolean,
  ): Promise<Result<AgentPermissionPolicyView | null>> {
    return this.#selectWorkspace(input, async (directories) => {
      const selected = await directories.pickWorkspace(senderId);
      if (!stillTrusted()) throw new KernelFault('permission-denied');
      return selected;
    });
  }

  useDefaultWorkspace(
    input: DesktopCompanionTarget & { expectedRevision: number },
  ): Promise<Result<AgentPermissionPolicyView>> {
    return this.#selectWorkspace(input, async (directories) => directories.defaultWorkspace, true);
  }

  #selectWorkspace(
    input: DesktopWorkspacePickRequest,
    select: (directories: DesktopAgentDirectories) => Promise<string>,
    create: true,
  ): Promise<Result<AgentPermissionPolicyView>>;
  #selectWorkspace(
    input: DesktopWorkspacePickRequest,
    select: (directories: DesktopAgentDirectories) => Promise<string | null>,
  ): Promise<Result<AgentPermissionPolicyView | null>>;
  async #selectWorkspace(
    input: DesktopWorkspacePickRequest,
    select: (directories: DesktopAgentDirectories) => Promise<string | null>,
    create = false,
  ): Promise<Result<AgentPermissionPolicyView | null>> {
    try {
      const connection = this.#binding(input);
      if (!connection.owned) return fail('permission-denied');
      if (!this.directories) return fail('not-ready');
      const captured = this.#state.snapshot;
      const policy = captured?.agentPolicy;
      if (!policy) return fail('not-ready');
      if (policy.revision !== input.expectedRevision) return fail('conflict');
      const workspaceRoot = await select(this.directories);
      const current = this.#state.snapshot;
      if (
        this.#binding(input) !== connection ||
        current?.epoch !== captured.epoch ||
        current?.agent.id !== captured.agent.id
      )
        return fail('stale-owner');
      if (workspaceRoot === null) return { ok: true, value: null };
      return this.#agent(
        input,
        async (transport, signal) => {
          if (signal.aborted) return fail('stale-owner');
          if (create) await mkdir(workspaceRoot, { recursive: true });
          if (signal.aborted) return fail('stale-owner');
          const { scope, approval, networkPolicy } = policy;
          return updateAgentPolicy(
            transport,
            {
              scope,
              approval,
              networkPolicy,
              workspaceRoot,
              expectedRevision: input.expectedRevision,
              ...(input.promptId === undefined ? {} : { completePromptId: input.promptId }),
            },
            signal,
          );
        },
        true,
      );
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }

  decideAgentApproval(
    input: DesktopCompanionTarget & { command: AgentApprovalDecisionCommand },
  ): Promise<Result<null>> {
    return this.#agent(
      input,
      (transport, signal) => decideAgentApproval(transport, input.command, signal),
      true,
    );
  }

  answerAgentPrompt(
    input: DesktopCompanionTarget & { command: Omit<AgentPromptAnswerCommand, 'workspacePath'> },
  ): Promise<Result<null>> {
    return this.#agent(
      input,
      (transport, signal) => answerAgentPrompt(transport, input.command, signal),
      true,
    );
  }

  readAgentAudit(
    input: DesktopCompanionTarget & { cursor?: string | null; limit?: number },
  ): Promise<Result<AgentAuditPage>> {
    return this.#agent(input, (transport, signal) => getAgentAudit(transport, input, signal));
  }

  readSkills(input: DesktopCompanionTarget): Promise<Result<AgentSkillCatalogView>> {
    return this.#agent(input, getSkills);
  }

  rescanSkills(input: DesktopCompanionTarget): Promise<Result<AgentSkillCatalogView>> {
    return this.#agent(input, rescanSkills, true);
  }

  toggleSkill(
    input: DesktopCompanionTarget & { command: AgentSkillToggleCommand },
  ): Promise<Result<AgentSkillCatalogView>> {
    return this.#agent(
      input,
      (transport, signal) => toggleSkill(transport, input.command, signal),
      true,
    );
  }

  async openUserSkillsDirectory(input: DesktopCompanionTarget): Promise<Result<null>> {
    try {
      const connection = this.#binding(input);
      if (!connection.owned) return fail('permission-denied');
      const directories = this.directories;
      if (!directories) return fail('not-ready');
      return await this.#run(connection, async (_transport, signal) => {
        if (signal.aborted) return fail('stale-owner');
        await mkdir(directories.userSkills, { recursive: true });
        if (signal.aborted) return fail('stale-owner');
        return (await directories.openDirectory(directories.userSkills))
          ? fail('unavailable')
          : { ok: true, value: null };
      });
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }

  fetchModels(
    input: DesktopCompanionTarget & { command: CompanionModelFetchCommand },
  ): Promise<Result<CompanionModelFetchResult>> {
    return this.#agent(
      input,
      (transport, signal) => fetchManualModels(transport, input.command, signal),
      false,
      true,
    );
  }

  writeModelCredential(
    input: DesktopCompanionTarget & { command: CompanionModelCredentialCommand },
  ): Promise<Result<CompanionModelView>> {
    return this.#model(
      input,
      (transport, signal) => writeModelCredential(transport, input.command, signal),
      true,
      true,
    );
  }

  readImageCatalog(input: DesktopCompanionTarget): Promise<Result<CompanionImageCatalog>> {
    return this.#agent(input, getImageCatalog, true);
  }

  /** The owned child's install request is scoped to its current connection and workspace. */
  async withOwnedWorkspace<T>(
    requestSignal: AbortSignal,
    operation: (
      workspaceRoot: string,
      check: () => Promise<void>,
      signal: AbortSignal,
    ) => Promise<Result<T>>,
  ): Promise<Result<T>> {
    const connection = this.#connection;
    if (!connection?.owned || this.#state.phase !== 'live') return fail('not-ready');
    const snapshot = this.#state.snapshot;
    return this.#run(connection, async (transport, connectionSignal) => {
      const signal = AbortSignal.any([requestSignal, connectionSignal]);
      if (signal.aborted) return fail('cancelled');
      const policy = await getAgentPolicy(transport, signal);
      if (!policy.ok) return policy;
      const { workspaceRoot, policyEpoch } = policy.value;
      if (!workspaceRoot) return fail('not-ready');
      const check = async () => {
        if (signal.aborted) throw new KernelFault('cancelled');
        const current = await getAgentPolicy(transport, signal);
        if (!current.ok) throw new KernelFault(current.error.code);
        const trusted = await this.host.isCurrent(connection.source);
        if (signal.aborted) throw new KernelFault('cancelled');
        if (
          !trusted ||
          !this.#current(connection) ||
          this.#state.phase !== 'live' ||
          this.#state.snapshot?.epoch !== snapshot?.epoch ||
          this.#state.snapshot?.agent.id !== snapshot?.agent.id
        )
          throw new KernelFault('stale-owner');
        if (
          current.value.workspaceRoot !== workspaceRoot ||
          current.value.policyEpoch !== policyEpoch
        )
          throw new KernelFault('stale-owner');
      };
      return operation(workspaceRoot, check, signal);
    });
  }

  async verifyAgentSetup(
    input: DesktopAgentSetupCompletion,
    mode: Exclude<DeploymentMode, 'unset'>,
  ): Promise<Result<AbortSignal | null>> {
    try {
      const connection = this.#binding(input);
      if (this.#deployment !== mode || connection.owned !== (mode === 'local'))
        return fail('stale-owner');
      if (mode === 'remote') {
        if (input.commandId !== undefined) return fail('invalid-input');
        const current = await this.host.isCurrent(connection.source);
        return current && this.#binding(input) === connection
          ? { ok: true, value: null }
          : fail('stale-owner');
      }
      if (input.commandId === undefined) return fail('not-ready');
      const snapshot = this.#state.snapshot;
      const result = await this.#run(connection, readModel);
      if (!result.ok) return result;
      if (
        this.#binding(input) !== connection ||
        this.#state.snapshot?.agent.id !== snapshot?.agent.id ||
        this.#state.snapshot?.epoch !== snapshot?.epoch
      )
        return fail('stale-owner');
      const { applied, check, desired, enabled } = result.value;
      if (
        !enabled ||
        desired.mode !== 'model' ||
        !applied ||
        desired.connectorId !== applied.connectorId ||
        (applied.connectorId !== COMPANION_MAGPIE_CONNECTOR_ID &&
          applied.connectorId !== COMPANION_MANUAL_CONNECTOR_ID) ||
        (applied.connectorId === COMPANION_MANUAL_CONNECTOR_ID &&
          (!applied.providerId || !applied.modelId)) ||
        check.state !== 'verified' ||
        check.evidence !== 'network' ||
        check.commandId !== input.commandId ||
        check.binding?.connectorId !== applied.connectorId ||
        check.binding.configRevision !== applied.configRevision ||
        check.binding.credentialVersion !== applied.credentialVersion ||
        check.binding.providerId !== applied.providerId ||
        check.binding.modelId !== applied.modelId
      )
        return fail('not-ready');
      return {
        ok: true,
        value: AbortSignal.any([connection.abort.signal, connection.source.signal]),
      };
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }
  async verifyLocalVoiceSetup(input: DesktopCompanionTarget): Promise<Result<AbortSignal>> {
    return this.#verifyLocalStep(input, false);
  }

  async verifyLocalWorkspaceSetup(
    input: DesktopWorkspaceSetupCompletion,
  ): Promise<Result<AbortSignal>> {
    return this.#verifyLocalStep(input, true);
  }

  async #verifyLocalStep(
    input: DesktopWorkspaceSetupCompletion,
    requireWorkspace: boolean,
  ): Promise<Result<AbortSignal>> {
    try {
      const connection = this.#binding(input);
      if (this.#deployment !== 'local' || !connection.owned) return fail('stale-owner');
      const snapshot = this.#state.snapshot;
      if (requireWorkspace) {
        const policy = await this.#run(connection, getAgentPolicy);
        if (!policy.ok) return policy;
        if (
          input.expectedWorkspaceRoot !== undefined &&
          policy.value.workspaceRoot !== input.expectedWorkspaceRoot
        )
          return fail('conflict');
        if (!policy.value.workspaceRoot) return fail('not-ready');
      }
      const trusted = await this.host.isCurrent(connection.source);
      if (
        !trusted ||
        this.#binding(input) !== connection ||
        this.#state.snapshot?.agent.id !== snapshot?.agent.id ||
        this.#state.snapshot?.epoch !== snapshot?.epoch
      )
        return fail('stale-owner');
      return {
        ok: true,
        value: AbortSignal.any([connection.abort.signal, connection.source.signal]),
      };
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }
  async saveModel(
    input: DesktopCompanionTarget & { command: CompanionModelSaveCommand },
    fromPet = false,
  ): Promise<Result<CompanionModelView>> {
    return this.#model(
      input,
      async (transport, signal) => {
        if (fromPet && input.command.activate === false) return fail('permission-denied');
        if (fromPet && !input.command.magpie) {
          const current = await readModel(transport, signal);
          if (!current.ok) return current;
          const allowed = this.#checkPetModel(current.value, input.command);
          if (!allowed.ok) return allowed;
        }
        return saveModel(transport, input.command, signal);
      },
      fromPet ||
        input.command.magpie !== undefined ||
        input.command.connectorId === COMPANION_MANUAL_CONNECTOR_ID,
      !fromPet,
    );
  }
  async testModel(
    input: DesktopCompanionTarget & { command: CompanionModelTestCommand },
    fromPet = false,
  ): Promise<Result<CompanionModelView>> {
    return this.#model(
      input,
      async (transport, signal) => {
        if (fromPet) {
          const current = await readModel(transport, signal);
          if (!current.ok) return current;
          const allowed = this.#checkPetModel(current.value, input.command);
          if (!allowed.ok) return allowed;
        }
        return testModel(transport, input.command, signal);
      },
      fromPet,
      !fromPet,
    );
  }
  #checkPetModel(
    view: CompanionModelView,
    command: CompanionModelSaveCommand | CompanionModelTestCommand,
  ): Result<null> {
    if ('activate' in command && command.activate === false) return fail('permission-denied');
    const connector = view.connectors.find(({ id }) => id === command.connectorId);
    if (!connector) return fail('not-ready');
    if (connector.configRevision !== command.expectedConfigRevision) return fail('conflict');
    if (connector.id === COMPANION_MANUAL_CONNECTOR_ID) {
      const config = 'config' in command ? command.config : undefined;
      if (!connector.manual) return fail('not-ready');
      if (config && !isDeepStrictEqual(config['providers'], connector.manual.providers))
        return fail('permission-denied');
      const providerId = config
        ? config['activeProviderId']
        : (('providerId' in command ? command.providerId : undefined) ??
          connector.manual.activeProviderId);
      const modelId = config
        ? config['activeModelId']
        : (('modelId' in command ? command.modelId : undefined) ??
          (providerId === connector.manual.activeProviderId
            ? connector.manual.activeModelId
            : undefined));
      const provider = connector.manual.providers.find(({ id }) => id === providerId);
      if (
        !provider?.models.some(({ id }) => id === modelId) ||
        (provider.authMode !== 'none' &&
          connector.providerCredentials?.[provider.id]?.available !== true)
      )
        return fail('not-ready');
    } else if (connector.id !== COMPANION_MAGPIE_CONNECTOR_ID || !connector.magpie?.available) {
      return fail('not-ready');
    }
    return { ok: true, value: null };
  }
  async #model(
    input: DesktopCompanionTarget,
    operation: (
      transport: ClientTransport,
      signal: AbortSignal,
    ) => Promise<Result<CompanionModelView>>,
    requireOwned = false,
    consoleRole = false,
  ): Promise<Result<CompanionModelView>> {
    try {
      const connection = this.#binding(input);
      if (requireOwned && (!connection.owned || this.#deployment !== 'local'))
        return fail('permission-denied');
      const result = await this.#run(connection, operation);
      if (!result.ok) return result;
      this.#schedule(connection);
      return { ok: true, value: desktopModelView(result.value, consoleRole && connection.owned) };
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }
  async saveArtifact(
    input: DesktopCompanionTarget & { artifactId: string },
    senderId: number,
  ): Promise<Result<DesktopArtifactSave>> {
    try {
      const connection = this.#binding(input);
      const tasks = [...(this.#state.snapshot?.tasks ?? []), ...connection.tasks.values()];
      const artifact = tasks
        .flatMap((task) => task.artifacts)
        .find((item) => item.id === input.artifactId);
      if (!artifact) return fail('invalid-input');
      const commit: ArtifactSaveCommit = Object.freeze({
        source: connection.source,
        connectionId: connection.id,
      });
      return await this.#run(
        connection,
        (transport, signal) =>
          saveCompanionArtifact(
            transport,
            artifact,
            this.destination,
            senderId,
            signal,
            () => this.#current(connection),
            commit,
          ),
        commit,
      );
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }
  /** A reply material is only ever one the service attached to a message we already hold. */
  async saveMaterial(
    input: DesktopCompanionTarget & { materialId: string },
    senderId: number,
  ): Promise<Result<DesktopArtifactSave>> {
    try {
      const connection = this.#binding(input);
      const materials = (this.#state.snapshot?.messages ?? []).flatMap((message) => [
        ...(message.materials ?? []),
        ...(message.content?.kind === 'text-document' ? [message.content.material] : []),
      ]);
      const material = materials.find((item) => item.id === input.materialId);
      if (!material) return fail('invalid-input');
      const commit: ArtifactSaveCommit = Object.freeze({
        source: connection.source,
        connectionId: connection.id,
      });
      return await this.#run(
        connection,
        (transport, signal) =>
          saveCompanionMaterial(
            transport,
            material,
            this.destination,
            senderId,
            signal,
            () => this.#current(connection),
            commit,
          ),
        commit,
      );
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }
  #invalidate(connection: Connection, error: KernelError): void {
    if (!this.#current(connection)) return;
    void this.#retire()
      .then(() => {
        if (!this.#connection) this.#publish({ source: 'unavailable', error });
      })
      .catch((failure: unknown) => {
        if (!this.#connection || this.#connection === connection)
          this.#publish({ source: 'unavailable', error: problem(failure) });
      });
  }
  async #retire(): Promise<void> {
    if (this.#retiring) return this.#retiring;
    const connection = this.#connection;
    if (!connection) return;
    connection.offSource();
    connection.abort.abort();
    connection.token = '';
    if (connection.timer) clearTimeout(connection.timer);
    connection.timer = null;
    this.#publish({ phase: 'retiring' });
    const retireVoice = [...this.#voiceRetiring, ...this.#speechRetiring].map((listener) =>
      Promise.resolve().then(() => listener(connection.id)),
    );
    const retiring = (async () => {
      const results = await Promise.allSettled([...retireVoice, ...connection.work]);
      if (results.some((item) => item.status === 'rejected')) throw new KernelFault('unavailable');
      if (this.#connection === connection) this.#connection = null;
      this.#publish({ phase: 'offline', connectionId: null, pending: [] });
    })();
    this.#retiring = retiring;
    try {
      await retiring;
    } finally {
      this.#retiring = null;
    }
  }
  async retireOwnedAgent(): Promise<void> {
    if (!this.#connection?.owned) return;
    await this.#retire();
    if (!this.#connection) this.#publish({ snapshot: null, confirmedAt: null, pending: [] });
  }
  async retireSource(owner: OwnerRef): Promise<void> {
    const active = this.#connection;
    if (
      !active ||
      active.source.owner.pluginId !== owner.pluginId ||
      active.source.owner.instanceId !== owner.instanceId ||
      active.source.owner.generation !== owner.generation
    )
      return;
    await this.#retire();
    if (this.#connection && this.#connection !== active) return;
    this.#publish({ source: 'disabled', error: makeError('not-ready', false) });
  }
  async close(): Promise<void> {
    this.#offCommit();
    await this.#retire();
    this.#closed = true;
  }
}
