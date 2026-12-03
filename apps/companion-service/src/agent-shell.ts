import { makeError, type AgentToolActivityView, type Result } from '@pet/contracts';
import {
  EXECUTION_CAPABILITY,
  type AgentPermissionPolicyManager,
  type CompanionPluginHost,
} from '@pet/companion-runtime';
import type { CloudExecutionResult } from '@pet/cloud-exec';
import { KernelFault, type TaskHandle } from '@pet/host-kernel';
import type {
  ShellBackgroundJob,
  ShellBackgroundPort,
  ShellSandboxExecutor,
} from '@pet/agent-tools';

export const AGENT_TOOLS_PLUGIN_ID = 'pet.agent-tools';

export function createCloudShellExecutor(
  host: CompanionPluginHost,
  pluginId: string,
  timeoutMs: number,
): ShellSandboxExecutor {
  return {
    async isReady() {
      if (!host.isEnabled(pluginId)) return false;
      const config = await host.configs.get({ pluginId, instanceId: 'default' });
      return config.ok && config.value.data['image'] !== 'unconfigured';
    },
    async execute(command, { callId, signal }) {
      // cloud-exec runs this module inside its Docker job with only the per-job /work mounted.
      const code = [
        "import { spawnSync } from 'node:child_process';",
        `const shell = spawnSync('/bin/sh', ['-c', ${JSON.stringify(command)}], { stdio: 'inherit' });`,
        'if (shell.error) throw shell.error;',
        'process.exitCode = shell.status ?? 1;',
      ].join('\n');
      const task = host.runCapability(
        EXECUTION_CAPABILITY,
        'execute',
        { executionId: 'shell-' + callId, code },
        { signal, timeoutMs: timeoutMs + 30_000 },
      );
      const result = await task.result;
      await task.settled;
      if (!result.ok) return result;
      const reply = result.value as unknown as Result<CloudExecutionResult>;
      if (!reply.ok)
        return reply.error.code === 'unavailable'
          ? { ok: false, error: makeError('not-ready') }
          : reply;
      const { status, settled, exitCode, stdout, stderr, logsTruncated, error } = reply.value;
      if (!settled) return { ok: false, error: makeError('unavailable') };
      if (status !== 'exited')
        return {
          ok: false,
          error: makeError(
            status === 'cancelled' ? 'cancelled' : status === 'timed-out' ? 'timeout' : 'not-ready',
          ),
        };
      if (error) return { ok: false, error };
      return { ok: true, value: { status: 'completed', exitCode, stdout, stderr, logsTruncated } };
    },
  };
}

interface RunningShell {
  readonly handle: TaskHandle;
  readonly stop: () => Promise<Result<null>>;
  readonly finished: Promise<void>;
}

export class AgentShellJobs implements ShellBackgroundPort {
  private readonly jobs = new Map<string, RunningShell>();
  private readonly offPolicy: () => void;
  private closed = false;

  constructor(
    private readonly host: CompanionPluginHost,
    private readonly policy: AgentPermissionPolicyManager,
    private readonly activity: (
      callId: string,
      taskId: string,
      status: AgentToolActivityView['status'],
    ) => void,
  ) {
    this.offPolicy = policy.subscribe(() => {
      for (const job of this.jobs.values()) if (job.handle.signal.aborted) void job.stop();
    });
  }

  promote(job: ShellBackgroundJob): Result<{ taskId: string }> {
    if (this.closed) return { ok: false, error: makeError('not-ready') };
    const signal = this.policy.epochSignal;
    let handle: TaskHandle;
    try {
      handle = this.host.runFor(
        AGENT_TOOLS_PLUGIN_ID,
        async () => {
          const result = await job.completion;
          if (!result.ok) throw new KernelFault(result.error.code);
          if (result.value.exitCode !== 0) throw new KernelFault('unavailable');
          return null;
        },
        { signal },
      );
    } catch (error) {
      return {
        ok: false,
        error: error instanceof KernelFault ? error.error : makeError('internal', false),
      };
    }

    const { taskId } = handle;
    let stopping: Promise<Result<null>> | undefined;
    let firstStop: Promise<Result<null>> | undefined;
    const stop = (): Promise<Result<null>> => {
      if (stopping) return stopping;
      stopping = job.stop().then((result) => {
        if (result.ok) void finished.then(() => this.jobs.delete(taskId));
        else stopping = undefined;
        return result;
      });
      firstStop ??= stopping;
      return stopping;
    };
    const abort = (): void => {
      void stop();
    };
    const finished = (async (): Promise<void> => {
      const result = await job.completion;
      await handle.settled;
      handle.signal.removeEventListener('abort', abort);
      if (!firstStop && !result.ok) void stop();
      const cleanup = await firstStop;
      this.activity(
        job.callId,
        taskId,
        cleanup?.ok === false
          ? 'failed'
          : result.ok
            ? result.value.exitCode === 0
              ? 'completed'
              : 'failed'
            : result.error.code === 'cancelled'
              ? 'cancelled'
              : 'failed',
      );
      if (!cleanup || cleanup.ok) this.jobs.delete(taskId);
    })();
    this.jobs.set(taskId, { handle, stop, finished });
    handle.signal.addEventListener('abort', abort, { once: true });
    if (handle.signal.aborted) abort();
    this.activity(job.callId, taskId, 'running');
    return { ok: true, value: { taskId } };
  }

  async stop(taskId: string): Promise<boolean> {
    const job = this.jobs.get(taskId);
    if (!job) return false;
    job.handle.cancel();
    const result = await job.stop();
    await job.finished;
    if (!result.ok) throw new KernelFault(result.error.code);
    return true;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.offPolicy();
    const running = [...this.jobs.values()];
    for (const { handle } of running) handle.cancel('shutdown');
    const results = await Promise.all(running.map(({ stop }) => stop()));
    await Promise.all(running.map(({ finished }) => finished));
    const failed = results.find((result) => !result.ok);
    if (failed) throw new KernelFault(failed.error.code);
  }
}
