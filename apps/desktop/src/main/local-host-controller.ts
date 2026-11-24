import {
  isLocalHostConsoleView,
  makeError,
  type DesktopLocalHostBridge,
  type DesktopLocalHostState,
  type DesktopLocalHostAgentHandoff,
  type LocalHostConsoleTarget,
  type LocalHostConsoleMutation,
  type LocalHostConsoleView,
  type Result,
  type KernelError,
} from '@pet/contracts';
import { KernelFault } from '@pet/host-kernel';
import type { LocalManagementClient } from '@pet/local-host';
import { getSnapshot, getLocalHostSelection, selectLocalHost } from '@pet/text-client/protocol';
import type { DesktopCompanionController } from './companion-client-controller.js';
import { LOCAL_HOST_START_TIMEOUT_MS } from '../local-host/client.js';

type OpeningIntent = 'attach' | 'auto' | 'manual';
interface OpeningAttempt {
  intent: OpeningIntent;
  readonly controller: AbortController;
  readonly result: Promise<Result<DesktopLocalHostState>>;
}

interface Session {
  readonly client: LocalManagementClient;
  readonly target: LocalHostConsoleTarget;
  off(): void;
  read: Promise<void> | null;
  again: boolean;
  stopping: boolean;
}
const failed = <T>(code: Parameters<typeof makeError>[0]): Result<T> => ({
  ok: false,
  error: makeError(code, false),
});
const problem = (error: unknown): KernelError =>
  error instanceof KernelFault ? error.error : makeError('unavailable', false);

/** Main owns one management session and projection. Closing the GUI only detaches it. */
export class DesktopLocalHostController implements DesktopLocalHostBridge {
  readonly version = 1 as const;
  #state: DesktopLocalHostState = { revision: 0, phase: 'stopped', view: null, error: null };
  #session: Session | null = null;
  #opening: OpeningAttempt | null = null;
  readonly #openingWork = new Set<Promise<void>>();
  #closed = false;
  readonly #listeners = new Set<() => void>();
  constructor(
    private readonly options: {
      attach(signal: AbortSignal): Promise<LocalManagementClient>;
      start(signal: AbortSignal, beforeStart?: () => Promise<void>): Promise<LocalManagementClient>;
      recordFirstInvitation?(signal: AbortSignal): Promise<void>;
      readonly companion: Pick<DesktopCompanionController, 'handoffCurrentAgent'>;
      changed(state: DesktopLocalHostState): void;
    },
  ) {}
  onChanged(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
  #publish(patch: Partial<DesktopLocalHostState>): void {
    if (this.#closed) return;
    this.#state = { ...this.#state, ...patch, revision: this.#state.revision + 1 };
    this.options.changed(this.#state);
    for (const listener of this.#listeners) listener();
  }
  async getState(): Promise<Result<DesktopLocalHostState>> {
    return { ok: true, value: structuredClone(this.#state) };
  }
  async initialize(): Promise<void> {
    await this.#open('attach');
  }
  start(intent: 'manual' | 'auto' = 'manual'): Promise<Result<DesktopLocalHostState>> {
    return this.#open(intent);
  }
  cancelAutomaticStart(): void {
    if (this.#opening?.intent === 'auto')
      this.#opening.controller.abort(new KernelFault('cancelled'));
  }
  #open(intent: OpeningIntent): Promise<Result<DesktopLocalHostState>> {
    if (this.#closed) return Promise.resolve(failed('unavailable'));
    const pending = this.#opening;
    if (pending) {
      if (intent === 'manual' || (intent === 'auto' && pending.intent === 'attach'))
        pending.intent = intent;
      return pending.result;
    }
    if (this.#session?.stopping) return Promise.resolve(failed('not-ready'));
    if (this.#session && !this.#session.client.signal.aborted)
      return this.#refresh(this.#session).then(() => this.getState());

    const controller = new AbortController();
    const { signal } = controller;
    let complete = (_result: Result<DesktopLocalHostState>): void => {
      throw new Error('Local host attempt has no resolver');
    };
    const result = new Promise<Result<DesktopLocalHostState>>((resolve) => {
      complete = resolve;
    });
    const attempt: OpeningAttempt = { intent, controller, result };
    this.#opening = attempt;
    const timeout = setTimeout(
      () => controller.abort(new KernelFault('timeout')),
      LOCAL_HOST_START_TIMEOUT_MS,
    );
    const finish = (patch: Partial<DesktopLocalHostState>, error?: KernelError) => {
      if (this.#opening !== attempt) return;
      this.#opening = null;
      clearTimeout(timeout);
      signal.removeEventListener('abort', onAbort);
      try {
        this.#publish(patch);
      } finally {
        complete(error ? { ok: false, error } : { ok: true, value: structuredClone(this.#state) });
      }
    };
    const onAbort = () => {
      const error = problem(signal.reason);
      finish(
        error.code === 'timeout'
          ? { phase: 'failed', view: null, error }
          : { phase: 'stopped', view: null, error: null },
        error,
      );
    };
    signal.addEventListener('abort', onAbort, { once: true });
    // Keep the prior stopped projection until discovery confirms a start is needed.
    const work = (async () => {
      let session: Session | undefined;
      let client: LocalManagementClient | undefined;
      let adopted = false;
      try {
        client = await this.#connectLocal(attempt);
        signal.throwIfAborted();
        if (!client) {
          finish({ phase: 'stopped', view: null, error: null });
          return;
        }
        if (client.signal.aborted) throw new KernelFault('unavailable');
        session = {
          client,
          target: { hostId: client.identity.hostId, bootId: client.identity.bootId },
          off: () => {},
          read: null,
          again: false,
          stopping: false,
        };
        const current = session;
        session.off = client.onChanged(() => {
          if (this.#session === current) void this.#refresh(current);
          else current.again = true;
        });
        const view = await client.view(session.target, signal);
        signal.throwIfAborted();
        if (this.#opening !== attempt) return;
        if (!view.ok) {
          finish({ phase: 'failed', view: null, error: view.error }, view.error);
          return;
        }
        if (client.signal.aborted) throw new KernelFault('unavailable');
        if (!this.#validView(session, view.value)) throw new KernelFault('invalid-input');
        this.#session = session;
        adopted = true;
        client.signal.addEventListener(
          'abort',
          () => {
            if (this.#session === current && !current.stopping) {
              current.off();
              this.#session = null;
              this.#publish({ phase: 'failed', error: makeError('unavailable', false) });
            }
          },
          { once: true },
        );
        finish({ phase: 'running', view: view.value, error: null });
        if (current.again) void this.#refresh(current);
      } catch (error) {
        const fault = problem(error);
        finish({ phase: 'failed', view: null, error: fault }, fault);
      } finally {
        if (client && !adopted) {
          session?.off();
          await client.close();
        }
      }
    })();
    this.#openingWork.add(work);
    void work.then(
      () => this.#openingWork.delete(work),
      (error: unknown) => {
        this.#openingWork.delete(work);
        console.error('Local plugin management detach failed', problem(error).code);
      },
    );
    return result;
  }
  async #connectLocal(attempt: OpeningAttempt): Promise<LocalManagementClient | undefined> {
    const { signal } = attempt.controller;
    signal.throwIfAborted();
    if (attempt.intent === 'attach') {
      try {
        return await this.options.attach(signal);
      } catch (error) {
        signal.throwIfAborted();
        if (problem(error).code === 'not-ready') return;
        throw error;
      }
    }
    if (attempt.intent === 'auto') {
      return this.options.start(signal, async () => {
        signal.throwIfAborted();
        if (attempt.intent === 'auto') await this.options.recordFirstInvitation?.(signal);
        signal.throwIfAborted();
        this.#publish({ phase: 'starting', view: null, error: null });
      });
    }
    this.#publish({ phase: 'starting', view: null, error: null });
    signal.throwIfAborted();
    return this.options.start(signal);
  }
  #validView(session: Session, value: LocalHostConsoleView): boolean {
    return (
      isLocalHostConsoleView(value) &&
      value.identity.hostId === session.target.hostId &&
      value.identity.bootId === session.target.bootId &&
      value.identity.packageVersion === session.client.identity.packageVersion &&
      value.identity.protocolVersion === session.client.identity.protocolVersion
    );
  }
  #capture(target: LocalHostConsoleTarget): Session {
    const session = this.#session;
    if (
      this.#closed ||
      !session ||
      session.client.signal.aborted ||
      session.target.hostId !== target.hostId ||
      session.target.bootId !== target.bootId
    )
      throw new KernelFault('stale-owner');
    if (session.stopping) throw new KernelFault('not-ready');
    return session;
  }
  async #refresh(session: Session): Promise<void> {
    session.again = true;
    if (session.read) return session.read;
    const read = (async () => {
      try {
        while (session.again && this.#session === session && !this.#closed) {
          session.again = false;
          const result = await session.client.view(session.target);
          if (
            this.#session !== session ||
            this.#closed ||
            session.stopping ||
            session.client.signal.aborted
          )
            return;
          if (!result.ok) {
            this.#publish({ phase: 'failed', error: result.error });
            return;
          }
          if (!this.#validView(session, result.value)) {
            this.#publish({ phase: 'failed', error: makeError('invalid-input', false) });
            return;
          }
          this.#publish({ phase: 'running', view: result.value, error: null });
        }
      } catch (error) {
        if (this.#session === session && !session.stopping)
          this.#publish({ phase: 'failed', error: problem(error) });
      }
    })();
    session.read = read;
    try {
      await read;
    } finally {
      if (session.read === read) session.read = null;
    }
  }
  async #operate<T>(
    target: LocalHostConsoleTarget,
    operation: (client: LocalManagementClient) => Promise<Result<T>>,
  ): Promise<Result<T>> {
    try {
      const session = this.#capture(target);
      const result = await operation(session.client);
      // A native mutation receipt remains a fact of this captured host after GUI detachment.
      if (this.#session === session && !this.#closed) await this.#refresh(session);
      return result;
    } catch (error) {
      return { ok: false, error: problem(error) };
    }
  }
  async stop(target: LocalHostConsoleTarget): Promise<Result<DesktopLocalHostState>> {
    let session: Session | undefined;
    try {
      session = this.#capture(target);
      session.stopping = true;
      this.#publish({ phase: 'stopping', error: null });
      const result = await session.client.stop();
      if (!result.ok) {
        session.stopping = false;
        if (this.#session === session) this.#publish({ phase: 'failed', error: result.error });
        return result;
      }
      await session.client.close();
      if (this.#session === session) {
        session.off();
        this.#session = null;
        this.#publish({ phase: 'stopped', view: null, error: null });
      }
      return this.getState();
    } catch (error) {
      const fault = problem(error);
      if (session && this.#session === session) {
        session.stopping = false;
        this.#publish({ phase: 'failed', error: fault });
      }
      return { ok: false, error: fault };
    }
  }
  reviewSource(input: Parameters<DesktopLocalHostBridge['reviewSource']>[0]) {
    return this.#operate(input, (client) => client.reviewSource(input));
  }
  confirmSourceTrust(input: Parameters<DesktopLocalHostBridge['confirmSourceTrust']>[0]) {
    return this.#operate(input, (client) => client.confirmSourceTrust(input));
  }
  setSourcePreset(input: Parameters<DesktopLocalHostBridge['setSourcePreset']>[0]) {
    return this.#operate(input, (client) => client.setSourcePreset(input));
  }
  saveSource(input: Parameters<DesktopLocalHostBridge['saveSource']>[0]) {
    return this.#operate(input, (client) => client.saveSource(input));
  }
  setSourceEnabled(input: Parameters<DesktopLocalHostBridge['setSourceEnabled']>[0]) {
    return this.#operate(input, (client) => client.setSourceEnabled(input));
  }
  setAgentEnabled(input: Parameters<DesktopLocalHostBridge['setAgentEnabled']>[0]) {
    return this.#operate(input, (client) => client.setAgentEnabled(input));
  }
  setSourceCredential(input: Parameters<DesktopLocalHostBridge['setSourceCredential']>[0]) {
    const target = {
      hostId: input.hostId,
      bootId: input.bootId,
      purpose: 'qq-source' as const,
      protocol: input.protocol,
      expectedRevision: input.expectedRevision,
      expectedCredentialVersion: input.expectedCredentialVersion,
    };
    return this.#operate(input, (client) =>
      input.value === null
        ? client.clearCredential(target)
        : client.setCredential(target, input.value),
    );
  }
  setAgentCredential(input: Parameters<DesktopLocalHostBridge['setAgentCredential']>[0]) {
    const target = {
      hostId: input.hostId,
      bootId: input.bootId,
      purpose: 'agent-link' as const,
      expectedRevision: input.expectedRevision,
      expectedCredentialVersion: input.expectedCredentialVersion,
    };
    return this.#operate(input, (client) =>
      input.value === null
        ? client.clearCredential(target)
        : client.setCredential(target, input.value),
    );
  }
  linkCurrentAgent(input: DesktopLocalHostAgentHandoff): Promise<Result<LocalHostConsoleMutation>> {
    const target = { hostId: input.hostId, bootId: input.bootId };
    return this.#operate(target, async (client) => {
      let committed: LocalHostConsoleMutation | undefined;
      const result = await this.options.companion.handoffCurrentAgent<LocalHostConsoleMutation>(
        { connectionId: input.connectionId },
        async (agent, signal) => {
          const current = await client.view(target);
          if (!current.ok) return current;
          if (
            current.value.agentLink.revision !== input.expectedRevision ||
            current.value.agentLink.credentialVersion !== input.expectedCredentialVersion
          )
            return failed('conflict');
          if (signal.aborted) return failed('cancelled');
          const transport = { baseUrl: agent.baseUrl, token: agent.token };
          const snapshot = await getSnapshot(transport, signal);
          if (!snapshot.ok) return snapshot;
          if (
            snapshot.value.agent.id !== agent.agentId ||
            snapshot.value.epoch !== agent.agentEpoch
          )
            return failed('stale-owner');
          const selected = await getLocalHostSelection(transport, signal);
          if (!selected.ok) return selected;
          const beforeSave = await client.view(target);
          if (!beforeSave.ok) return beforeSave;
          if (
            this.#capture(input).client !== client ||
            beforeSave.value.agentLink.revision !== input.expectedRevision ||
            beforeSave.value.agentLink.credentialVersion !== input.expectedCredentialVersion ||
            signal.aborted
          )
            return failed('conflict');
          const saved = await client.saveAgentSettings({
            hostId: input.hostId,
            bootId: input.bootId,
            expectedRevision: input.expectedRevision,
            baseUrl: agent.baseUrl,
            agentId: agent.agentId,
            agentEpoch: agent.agentEpoch,
          });
          if (!saved.ok) return saved;
          committed = saved.value;
          if (saved.value.error) return saved;
          const next = saved.value.view.agentLink;
          const previous = current.value.agentLink;
          const unchanged =
            next.revision === input.expectedRevision &&
            previous.target.baseUrl === agent.baseUrl &&
            previous.target.agentId === agent.agentId &&
            previous.target.agentEpoch === agent.agentEpoch &&
            next.credentialVersion === input.expectedCredentialVersion;
          if (
            (!unchanged &&
              (next.revision !== input.expectedRevision + 1 ||
                next.credentialVersion === input.expectedCredentialVersion ||
                next.hasCredential)) ||
            next.target.baseUrl !== agent.baseUrl ||
            next.target.agentId !== agent.agentId ||
            next.target.agentEpoch !== agent.agentEpoch
          )
            return failed('conflict');
          if (signal.aborted) return failed('cancelled');
          const credential = await client.setCredential(
            {
              hostId: input.hostId,
              bootId: input.bootId,
              purpose: 'agent-link',
              expectedRevision: next.revision,
              expectedCredentialVersion: unchanged
                ? input.expectedCredentialVersion
                : next.credentialVersion,
            },
            agent.token,
            signal,
          );
          if (!credential.ok) return credential;
          committed = credential.value;
          if (credential.value.error) return credential;
          const linked = credential.value.view.agentLink;
          const live = await getSnapshot(transport, signal);
          if (!live.ok) return live;
          if (live.value.agent.id !== agent.agentId || live.value.epoch !== agent.agentEpoch)
            return failed('stale-owner');
          const local = await client.view(target);
          if (!local.ok) return local;
          if (
            this.#capture(input).client !== client ||
            local.value.agentLink.revision !== linked.revision ||
            local.value.agentLink.credentialVersion !== linked.credentialVersion ||
            local.value.agentLink.target.baseUrl !== agent.baseUrl ||
            local.value.agentLink.target.agentId !== agent.agentId ||
            local.value.agentLink.target.agentEpoch !== agent.agentEpoch ||
            signal.aborted
          )
            return failed('conflict');
          const alreadySelected =
            selected.value.selection.mode === 'remote-host' &&
            selected.value.selection.hostId === input.hostId;
          // A same-host POST would retire the existing bridge even for a Config no-op.
          const selection = alreadySelected
            ? await getLocalHostSelection(transport, signal)
            : await selectLocalHost(
                transport,
                {
                  expectedRevision: selected.value.revision,
                  selection: { mode: 'remote-host', hostId: input.hostId },
                },
                signal,
              );
          if (!selection.ok) return selection;
          if (
            selection.value.revision !== selected.value.revision + (alreadySelected ? 0 : 1) ||
            selection.value.selection.mode !== 'remote-host' ||
            selection.value.selection.hostId !== input.hostId
          )
            return failed('conflict');
          return selection.value.error ? { ok: false, error: selection.value.error } : credential;
        },
      );
      if (!result.ok && committed)
        return { ok: true, value: { ...committed, error: committed.error ?? result.error } };
      return result;
    });
  }
  beginClose(): void {
    this.#closed = true;
    this.#opening?.controller.abort(new KernelFault('cancelled'));
  }
  async close(): Promise<void> {
    this.beginClose();
    const session = this.#session;
    this.#session = null;
    session?.off();
    try {
      await session?.client.close();
      await Promise.all(this.#openingWork);
      await session?.read;
    } finally {
      this.#listeners.clear();
    }
  }
}
