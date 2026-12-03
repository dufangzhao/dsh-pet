import { makeError, type DeploymentMode, type DesktopLocalAgentState } from '@pet/contracts';
import { KernelFault, type SecretCipher } from '@pet/host-kernel';
import type { DesktopCompanionController } from './companion-client-controller.js';
import type { LocalAgentProcess } from './local-agent-process.js';

const problem = (error: unknown) =>
  error instanceof KernelFault ? error.error : makeError('unavailable', false);

/** One profile has one desktop-owned service. Each replacement joins the former process first. */
export class LocalAgentLifecycle {
  #mode: DeploymentMode = 'unset';
  #phase: DesktopLocalAgentState['phase'] = 'stopped';
  #attempt?: AbortController;
  #service: LocalAgentProcess | null = null;
  #work = Promise.resolve();
  #closed = false;

  constructor(
    private readonly companion: DesktopCompanionController,
    private readonly start: (
      signal: AbortSignal,
      secretCipher?: SecretCipher,
    ) => Promise<LocalAgentProcess>,
    private readonly secretCipher?: SecretCipher,
  ) {}

  select(mode: DeploymentMode, retry = false): void {
    if (this.#closed) return;
    if (this.#mode === mode) {
      if (!retry) return;
      if (mode === 'local' && this.#phase === 'running') {
        const reconnecting = this.companion.reconnectOwnedAgent();
        if (reconnecting)
          this.#work = Promise.all([this.#work, reconnecting]).then(() => undefined);
        return;
      }
      if (this.#phase !== 'failed') return;
    }
    this.#mode = mode;
    this.#attempt?.abort();
    const attempt = new AbortController();
    this.#attempt = attempt;
    const { signal } = attempt;
    const draining = this.companion.selectDeployment(mode);
    const nextPhase =
      mode === 'local' ? 'starting' : this.#phase === 'stopped' ? 'stopped' : 'stopping';
    this.#publish(nextPhase);
    this.#work = Promise.allSettled([this.#work, draining]).then(async ([, connection]) => {
      try {
        await this.#stop();
        if (signal.aborted) return;
        if (connection.status === 'rejected') throw connection.reason;
        if (mode !== 'local') {
          this.#publish('stopped');
          return;
        }
      } catch (error) {
        if (!signal.aborted) this.#publish('failed', error);
        return;
      }
      let failureStage: DesktopLocalAgentState['failureStage'] = 'start';
      try {
        const service = await this.start(signal, this.secretCipher);
        this.#service = service;
        const endpoint = await service.ready;
        signal.throwIfAborted();
        void service.exited.then(() => this.#unexpectedExit(service, attempt));
        this.#publish('running');
        failureStage = 'connect';
        const result = await this.companion.connectOwnedAgent(endpoint, signal);
        signal.throwIfAborted();
        if (!result.ok) throw new KernelFault(result.error.code);
        if (result.value.phase !== 'live')
          throw new KernelFault(result.value.error?.code ?? 'unavailable');
      } catch (error) {
        const active = !signal.aborted;
        attempt.abort();
        let failure = error;
        try {
          await this.#stop();
        } catch (cleanupError) {
          failure = cleanupError;
        }
        if (active && this.#attempt === attempt && !this.#closed)
          this.#publish('failed', failure, failureStage);
      }
    });
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#attempt?.abort();
    const [deployment, work] = await Promise.allSettled([
      Promise.resolve().then(() => this.companion.selectDeployment('unset')),
      this.#work,
    ]);
    const code = await this.#stop();
    if (code !== undefined && code !== 0) throw new KernelFault('unavailable');
    if (deployment.status === 'rejected') throw deployment.reason;
    if (work.status === 'rejected') throw work.reason;
  }

  #publish(
    phase: DesktopLocalAgentState['phase'],
    error?: unknown,
    failureStage?: DesktopLocalAgentState['failureStage'],
  ): void {
    this.#phase = phase;
    this.companion.setLocalAgent({
      phase,
      error: error === undefined ? null : problem(error),
      ...(failureStage === undefined ? {} : { failureStage }),
    });
  }

  async #stop(): Promise<number | null | undefined> {
    const service = this.#service;
    if (!service) return;
    let retirementError: unknown;
    let retirementFailed = false;
    try {
      await this.companion.retireOwnedAgent();
    } catch (error) {
      retirementError = error;
      retirementFailed = true;
    }
    // Do not forget the child until close confirms that it exited.
    const code = await service.close();
    this.#service = null;
    if (retirementFailed) throw retirementError;
    return code;
  }

  #unexpectedExit(service: LocalAgentProcess, attempt: AbortController): void {
    if (this.#service !== service || attempt.signal.aborted) return;
    this.#service = null;
    attempt.abort();
    this.#publish('failed', new KernelFault('unavailable'));
    this.#work = this.#work
      .then(() => this.companion.retireOwnedAgent())
      .catch((error: unknown) => {
        if (this.#attempt === attempt) this.#publish('failed', error);
      });
  }
}
