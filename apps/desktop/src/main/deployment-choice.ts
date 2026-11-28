import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import {
  makeError,
  type DeploymentChoice,
  type DeploymentMode,
  type DesktopAgentSetupCompletion,
  type JsonObject,
  type Result,
} from '@pet/contracts';
import { FileConfigStore, KernelFault, exactKeys, type StoredConfig } from '@pet/host-kernel';
import { pointsToLocalAgent } from './local-endpoint.js';

export type DeploymentTarget = Exclude<DeploymentMode, 'unset'>;

const identity = { pluginId: 'host.deployment-choice', instanceId: 'default' };
const failure = <T>(code: Parameters<typeof makeError>[0]): Result<T> => ({
  ok: false,
  error: makeError(code, false),
});
const target = (value: unknown): value is DeploymentTarget =>
  value === 'local' || value === 'remote';

/**
 * The saved answer to "where does the Agent run", read by both trusted windows.
 * `unset` keeps the first-run question open, so nothing local starts until the user answers.
 */
export class DeploymentChoiceController {
  private writes: Promise<void> = Promise.resolve();

  private constructor(
    private readonly store: FileConfigStore,
    private current: StoredConfig,
    private readonly options: {
      /** Applies the answer now: starting or cancelling the local Agent is Main's job. */
      apply(mode: DeploymentTarget): void;
      changed(): void;
    },
  ) {}

  /**
   * `legacyEndpoint` is an endpoint saved before the question existed; it already answers it,
   * so those users are not asked again.
   */
  static async create(
    directory: string,
    legacyEndpoint: string,
    options: { apply(mode: DeploymentTarget): void; changed(): void },
  ): Promise<DeploymentChoiceController> {
    const root = path.join(directory, 'host-settings');
    await mkdir(root, { recursive: true });
    const store = new FileConfigStore(root);
    let current = await store.read(identity);
    if (!current) {
      const mode: DeploymentMode =
        legacyEndpoint === '' ? 'unset' : pointsToLocalAgent(legacyEndpoint) ? 'local' : 'remote';
      current = {
        format: 1,
        ...identity,
        schemaVersion: 1,
        revision: 1,
        data:
          mode === 'unset'
            ? { mode, timestamp: 0, pendingLocalModel: true }
            : { mode, timestamp: Date.now() },
      };
      if (!(await store.compareAndSet(identity, null, current))) throw new KernelFault('conflict');
    }
    const mode = current.data['mode'];
    if (
      current.schemaVersion !== 1 ||
      !(
        exactKeys(current.data, ['mode', 'timestamp']) ||
        (exactKeys(current.data, ['mode', 'timestamp', 'pendingLocalModel']) &&
          current.data['pendingLocalModel'] === true) ||
        (target(mode) &&
          exactKeys(current.data, ['mode', 'timestamp', 'pendingLocalVoice']) &&
          current.data['pendingLocalVoice'] === true)
      ) ||
      !(mode === 'unset' || target(mode)) ||
      !Number.isSafeInteger(current.data['timestamp']) ||
      (current.data['timestamp'] as number) < 0
    )
      throw new KernelFault('not-ready');
    return new DeploymentChoiceController(store, current, options);
  }

  /** The current answer; Main reads it before deciding whether to start anything local. */
  read(): DeploymentMode {
    return this.current.data['mode'] as DeploymentMode;
  }

  get(): Result<DeploymentChoice> {
    const mode = this.read();
    return {
      ok: true,
      value: {
        mode,
        timestamp: this.current.data['timestamp'] as number,
        ...(mode === 'local' && this.current.data['pendingLocalModel'] === true
          ? { pendingLocalModel: true }
          : {}),
        ...(mode === 'local' && this.current.data['pendingLocalVoice'] === true
          ? { pendingLocalVoice: true }
          : {}),
      },
    };
  }

  /** Saves run one at a time, so two quick answers never conflict on one stored revision. */
  set(mode: DeploymentTarget): Promise<Result<DeploymentChoice>> {
    return this.queue(async () => {
      if (!target(mode)) return failure('invalid-input');
      if (!(await this.write({ ...this.current.data, mode, timestamp: Date.now() })))
        return failure('conflict');
      this.options.apply(mode);
      this.options.changed();
      return this.get();
    });
  }

  complete(
    input: DesktopAgentSetupCompletion,
    verify: (input: DesktopAgentSetupCompletion, mode: DeploymentTarget) => Promise<Result<null>>,
  ): Promise<Result<DeploymentChoice>> {
    return this.queue(async () => {
      const mode = this.read();
      if (mode === 'unset') return failure('not-ready');
      const verified = await verify(input, mode);
      if (!verified.ok) return verified;
      if (this.current.data['pendingLocalModel'] !== true) return this.get();
      return this.saveProgress({
        mode,
        timestamp: this.current.data['timestamp'] as number,
        ...(mode === 'local' ? { pendingLocalVoice: true } : {}),
      });
    });
  }

  completeLocalVoiceSetup(
    verify: () => Promise<Result<AbortSignal>>,
  ): Promise<Result<DeploymentChoice>> {
    return this.queue(async () => {
      if (this.read() !== 'local') return failure('stale-owner');
      const verified = await verify();
      if (!verified.ok) return verified;
      if (verified.value.aborted) return failure('stale-owner');
      if (this.current.data['pendingLocalModel'] === true) return failure('not-ready');
      if (this.current.data['pendingLocalVoice'] !== true) return this.get();
      return this.saveProgress(
        { mode: 'local', timestamp: this.current.data['timestamp'] as number },
        verified.value,
      );
    });
  }

  private async saveProgress(
    data: JsonObject,
    signal?: AbortSignal,
  ): Promise<Result<DeploymentChoice>> {
    try {
      if (!(await this.write(data, signal))) return failure('conflict');
    } catch (error) {
      if (signal?.aborted) return failure('stale-owner');
      throw error;
    }
    this.options.changed();
    return this.get();
  }

  private queue(
    operation: () => Promise<Result<DeploymentChoice>>,
  ): Promise<Result<DeploymentChoice>> {
    const result = this.writes.then(operation);
    this.writes = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async write(data: JsonObject, signal?: AbortSignal): Promise<boolean> {
    const next: StoredConfig = {
      ...this.current,
      revision: this.current.revision + 1,
      data,
    };
    if (!(await this.store.compareAndSet(identity, this.current.revision, next, signal)))
      return false;
    this.current = next;
    return true;
  }
}
