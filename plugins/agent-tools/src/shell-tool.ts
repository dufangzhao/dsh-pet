import { spawn } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { makeError, type JsonObject, type Result } from '@pet/contracts';
import type { AgentToolDefinition, AgentToolExecutionContext } from '@pet/companion-runtime';
import { KernelFault } from '@pet/host-kernel';
import { ShellOutput, type OutputStream, type ShellOutputRedactor } from './shell-output.js';
import { assessSandboxShell, assessShell } from './shell-risk.js';
import {
  checkEffect,
  errno,
  failed,
  fitsJson,
  objectInput,
  pathInput,
  tool,
} from './tool-helpers.js';
import { startWindowsJob } from './win-job.js';
import {
  missingWorkspace,
  recheckPath,
  workspaceRequired,
  workspaceRequiredAssessment,
} from './workspace-path.js';

export interface ShellCompleted {
  readonly status: 'completed';
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly spillFile?: string;
}

export interface ShellBackgroundJob {
  readonly callId: string;
  readonly taskId: string;
  readonly inputId: string;
  readonly cwd: string;
  readonly completion: Promise<Result<ShellCompleted>>;
  /** Resolves after the process and output streams close, or reports a cleanup failure. */
  stop(): Promise<Result<null>>;
}

export interface ShellBackgroundPort {
  /** Adopt an already running process into the host supervisor and return its tracked ID. */
  promote(job: ShellBackgroundJob): Result<{ taskId: string }>;
}

export interface ShellSandboxExecutor {
  isReady(): Promise<boolean>;
  execute(
    command: string,
    context: AgentToolExecutionContext,
  ): Promise<Result<ShellCompleted & { readonly logsTruncated: boolean }>>;
}

export type AgentShellOptions =
  | {
      readonly executionMode: 'sandbox-only';
      readonly sandboxExecutor?: ShellSandboxExecutor;
    }
  | LocalShellOptions;

interface LocalShellOptions {
  readonly executionMode: 'local-host';
  readonly background: ShellBackgroundPort;
  /** A host-controlled absolute directory inside the workspace, for normal fs_read access. */
  readonly spillDir: string | ((context: AgentToolExecutionContext) => string);
  readonly redactor: ShellOutputRedactor;
  readonly foregroundWaitMs?: number;
}

const windows = process.platform === 'win32';
const defaultForegroundWaitMs = 5_000;
const stopWaitMs = 5_000;
const terminateGraceMs = 500;
const groupPollMs = 50;
const safeEnv = new Set([
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'SYSTEMDRIVE',
  'OS',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'PROGRAMW6432',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'TMP',
  'TEMP',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
]);

function shellEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => safeEnv.has(key.toUpperCase())),
  );
}

function windowsExecutable(...pieces: string[]): string {
  const systemRoot = process.env['SystemRoot'];
  if (!systemRoot || !/^[a-z]:[\\]/iu.test(systemRoot)) throw new KernelFault('not-ready');
  return path.join(systemRoot, 'System32', ...pieces);
}

function completionValue(output: ShellOutput, exitCode: number | null): ShellCompleted {
  const value = { status: 'completed' as const, exitCode, ...output.snapshot() };
  if (fitsJson(value)) return value;
  // Control characters can expand when encoded as JSON. Keep the spill file's raw bytes.
  const clip = (text: string): string => {
    const chars = Array.from(text);
    return chars.length <= 4096 ? text : chars.slice(0, 4096).join('') + '\n[truncated]';
  };
  return {
    ...value,
    stdout: clip(value.stdout),
    stderr: clip(value.stderr),
  };
}

function startShell(
  command: string,
  cwd: string,
  context: AgentToolExecutionContext,
  output: ShellOutput,
): ShellBackgroundJob {
  const env = shellEnvironment();
  checkEffect(context);
  const windowsJob = windows
    ? startWindowsJob(
        windowsExecutable('WindowsPowerShell', 'v1.0', 'powershell.exe'),
        command,
        cwd,
        env,
      )
    : undefined;
  const child =
    windowsJob?.child ??
    spawn('/bin/bash', ['--noprofile', '-lc', command], {
      cwd,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const processExit = new Promise<Result<number | null>>((resolve) => {
    child.once('error', () => resolve(failed('unavailable', 'The shell could not start.')));
    child.once('exit', (code) => resolve({ ok: true, value: code }));
  });
  const exited = windowsJob
    ? Promise.all([processExit, windowsJob.result]).then(
        ([supervisor, exitCode]): Result<number | null> =>
          supervisor.ok && supervisor.value === 0 && exitCode !== undefined
            ? { ok: true, value: exitCode }
            : failed('unavailable', 'The Windows shell supervisor could not confirm completion.'),
      )
    : processExit;

  let groupDrained = false;
  const signalGroup = (signal: NodeJS.Signals | 0): boolean => {
    if (groupDrained || child.pid === undefined) return false;
    try {
      process.kill(-child.pid, signal);
      return true;
    } catch (error) {
      if (errno(error) !== 'ESRCH') throw error;
      if (signal === 0) groupDrained = true;
      return false;
    }
  };
  const waitForGroup = async (deadline: number): Promise<boolean> => {
    while (signalGroup(0)) {
      if (performance.now() >= deadline) return false;
      await delay(groupPollMs);
    }
    return true;
  };

  let stopping: Promise<Result<null>> | undefined;
  let firstStop: Promise<Result<null>> | undefined;
  let settleStop!: () => void;
  const stopSettled = new Promise<undefined>((resolve) => {
    settleStop = () => resolve(undefined);
  });
  const stop = (): Promise<Result<null>> => {
    if (stopping) return stopping;
    const attempt = (async (): Promise<Result<null>> => {
      let timer: NodeJS.Timeout | undefined;
      const unavailable = { ok: false, error: makeError('unavailable') } as const;
      try {
        if (!windowsJob) {
          const start = performance.now();
          signalGroup('SIGTERM');
          if (!(await waitForGroup(start + terminateGraceMs))) {
            signalGroup('SIGKILL');
            if (!(await waitForGroup(start + stopWaitMs))) return unavailable;
          }
          return { ok: true, value: null };
        }
        windowsJob.child.stdin.destroy();
        const deadline = new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), stopWaitMs);
        });
        const result = await Promise.race([exited, deadline]);
        if (result?.ok) return { ok: true, value: null };
        // Closing the supervisor still closes its Job handle. A timeout supplies no drain proof.
        if (!result) child.kill('SIGKILL');
        return unavailable;
      } catch {
        return unavailable;
      } finally {
        clearTimeout(timer);
        child.stdout.destroy();
        child.stderr.destroy();
        windowsJob?.report.destroy();
        settleStop();
      }
    })();
    stopping = attempt;
    firstStop ??= attempt;
    void attempt.then((result) => {
      if (!result.ok) stopping = undefined;
    });
    return attempt;
  };
  const abort = () => {
    void stop();
  };
  context.signal.addEventListener('abort', abort, { once: true });
  if (context.signal.aborted) abort();

  const consume = async (key: OutputStream) => {
    try {
      for await (const chunk of child[key] as AsyncIterable<Buffer>)
        await output.append(key, chunk);
    } catch (error) {
      if (firstStop && errno(error) === 'ERR_STREAM_PREMATURE_CLOSE') return;
      const result = await stop();
      if (!result.ok) throw new KernelFault(result.error.code);
      throw error;
    }
  };
  const completion = (async (): Promise<Result<ShellCompleted>> => {
    try {
      const streams = await Promise.allSettled([consume('stdout'), consume('stderr')]);
      for (const stream of streams) if (stream.status === 'rejected') throw stream.reason;
      const result = await Promise.race([exited, stopSettled]);
      // The leader can exit after a descendant closes or redirects its inherited streams.
      if (!windowsJob) {
        while (!firstStop && signalGroup(0)) await delay(groupPollMs);
      }
      await output.finish();
      if (firstStop) {
        const stoppedResult = await firstStop;
        return stoppedResult.ok ? failed('cancelled') : stoppedResult;
      }
      if (context.signal.aborted) return failed('cancelled');
      if (!result?.ok) return result ?? failed('unavailable');
      return { ok: true, value: completionValue(output, result.value) };
    } catch (error) {
      try {
        await output.discard();
      } catch {
        return failed('unavailable', 'Could not clean up the shell log.');
      }
      return error instanceof KernelFault
        ? { ok: false, error: error.error }
        : failed('unavailable', 'Could not capture shell output.');
    } finally {
      context.signal.removeEventListener('abort', abort);
    }
  })();
  return {
    callId: context.callId,
    taskId: context.taskId,
    inputId: context.inputId,
    cwd,
    completion,
    stop,
  };
}

async function waitForForeground(
  job: ShellBackgroundJob,
  foregroundWaitMs: number,
  signal: AbortSignal,
): Promise<Result<ShellCompleted> | 'background'> {
  let timer: NodeJS.Timeout | undefined;
  let abort = () => {};
  try {
    const wait = new Promise<'background' | Result<ShellCompleted>>((resolve) => {
      timer = setTimeout(() => resolve('background'), foregroundWaitMs);
      abort = () => {
        void job.stop().then((status) => resolve(status.ok ? failed('cancelled') : status));
      };
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    });
    return await Promise.race([job.completion, wait]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}

export function createShellTool(options: AgentShellOptions): AgentToolDefinition {
  const sandbox = options.executionMode === 'local-host' ? undefined : options.sandboxExecutor;
  const sandboxOnly = options.executionMode !== 'local-host';
  const sandboxReason =
    '远端服务禁止直接在宿主机执行 Shell；请配置并启用受控容器执行（cloud-exec）或使用受控任务。';
  const sandboxCwd = (cwd?: string) => cwd === undefined || cwd === '.' || cwd === '/work';
  const foregroundWaitMs =
    (options.executionMode === 'local-host' ? options.foregroundWaitMs : undefined) ??
    defaultForegroundWaitMs;
  if (
    !Number.isSafeInteger(foregroundWaitMs) ||
    foregroundWaitMs < 0 ||
    foregroundWaitMs > 2_147_483_647
  )
    throw new KernelFault('invalid-input');
  return tool<{ command: string; cwd?: string }>({
    name: 'shell_exec',
    description: sandboxOnly
      ? 'Run a shell command in an isolated execution container with a fresh /work directory.'
      : 'Run a shell command in the selected working directory. Long commands return a supervised task ID.',
    inputSchema: objectInput(
      { command: { type: 'string', minLength: 1, maxLength: 16_000 }, cwd: pathInput },
      ['command'],
    ),
    interruptible: true,
    async classify(args, context) {
      if (sandboxOnly) {
        if (sandboxCwd(args.cwd) && (await sandbox?.isReady()))
          return assessSandboxShell(args.command);
        return {
          riskTier: 'read-workspace',
          target: '',
          summary: 'Check isolated shell availability',
          detail: 'Execution requires a ready container and its /work directory.',
        };
      }
      if (workspaceRequired(context.policy)) return workspaceRequiredAssessment();
      const cwd = args.cwd ?? context.policy.workspaceRoot ?? process.cwd();
      return (await assessShell(args.command, cwd, context)).assessment;
    },
    async execute(args, context, assessment) {
      if (options.executionMode !== 'local-host') {
        const unavailable = {
          ok: false,
          error: makeError('not-ready'),
          reason: sandboxReason,
        } as const;
        if (!sandbox || !(await sandbox.isReady())) return unavailable;
        if (!sandboxCwd(args.cwd))
          return failed(
            'invalid-input',
            'Container shell commands use the isolated /work directory.',
          );
        // Read-only preflight can never authorize execution if the provider just became ready.
        if (assessment.riskTier !== 'exec-workspace' || !assessment.processIsolated)
          return unavailable;
        checkEffect(context);
        const result = await sandbox.execute(args.command, context);
        return result.ok
          ? { ok: true, value: { ...result.value } }
          : result.error.code === 'not-ready'
            ? unavailable
            : result;
      }
      if (workspaceRequired(context.policy)) return missingWorkspace();
      let job: ShellBackgroundJob | undefined;
      try {
        const requested = args.cwd ?? context.policy.workspaceRoot ?? process.cwd();
        const check = await assessShell(args.command, requested, context);
        if (
          check.cwd.root === null ||
          (check.assessment.riskTier === 'exec-outside' && context.policy.scope !== 'full-access')
        )
          return failed('permission-denied');
        if (
          assessment.target !== args.command ||
          assessment.detail !== check.assessment.detail ||
          assessment.riskTier !== check.assessment.riskTier ||
          Boolean(assessment.destructive) !== Boolean(check.assessment.destructive) ||
          Boolean(assessment.processIsolated) !== check.assessment.processIsolated
        )
          return failed('conflict', 'The command target changed before execution.');
        if (!(await lstat(check.cwd.target)).isDirectory()) return failed('invalid-input');
        const spillDir =
          typeof options.spillDir === 'string' ? options.spillDir : options.spillDir(context);
        const output = new ShellOutput(
          context.policy.workspaceRoot,
          spillDir,
          context.callId,
          options.redactor,
        );
        await recheckPath(check.cwd);
        job = startShell(args.command, check.cwd.target, context, output);
        const result = await waitForForeground(job, foregroundWaitMs, context.signal);
        if (result !== 'background')
          return result.ok ? { ok: true, value: { ...result.value } } : result;
        checkEffect(context);
        const promoted = options.background.promote(job);
        if (!promoted.ok) {
          const stopped = await job.stop();
          return stopped.ok ? promoted : stopped;
        }
        const { stdout, stderr, spillFile } = completionValue(output, null);
        const value: JsonObject = {
          status: 'running',
          taskId: promoted.value.taskId,
          partialStdout: stdout,
          partialStderr: stderr,
          ...(spillFile === undefined ? {} : { spillFile }),
        };
        return { ok: true, value };
      } catch (error) {
        if (job) {
          const stopped = await job.stop();
          if (!stopped.ok) return stopped;
        }
        if (context.signal.aborted) return failed('cancelled');
        if (error instanceof KernelFault) return { ok: false, error: error.error };
        return failed('unavailable');
      }
    },
  });
}
