import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { evaluateAgentAction } from '@pet/companion-runtime';
import { makeError } from '@pet/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createFsTools } from './fs-tools.js';
import { ShellOutput } from './shell-output.js';
import { createShellTool, type ShellBackgroundJob } from './shell-tool.js';
import { testDirectories, testRuntime } from './test-helpers.js';
import * as windowsJob from './win-job.js';

const windows = process.platform === 'win32';
let directories: Awaited<ReturnType<typeof testDirectories>>;
let runtime: Awaited<ReturnType<typeof testRuntime>>;
let jobs: ShellBackgroundJob[];
let spillDir: string;

function shell(foregroundWaitMs?: number) {
  const definition = createShellTool({
    executionMode: 'local-host',
    ...(foregroundWaitMs === undefined ? {} : { foregroundWaitMs }),
    spillDir,
    redactor: runtime.redactor,
    background: {
      promote(job) {
        jobs.push(job);
        return { ok: true, value: { taskId: 'supervised-task' } };
      },
    },
  });
  runtime.register([definition]);
  return definition;
}

async function approveShell(args: { command: string; cwd?: string }) {
  const result = runtime.invoke('shell_exec', args);
  const approval = await vi.waitFor(() => {
    expect(runtime.broker.listApprovals()).toHaveLength(1);
    return runtime.broker.listApprovals()[0]!;
  });
  const { approvalId, actionDigest, policyEpoch } = approval;
  expect(
    runtime.broker.decideApproval({ approvalId, approved: true, actionDigest, policyEpoch }).ok,
  ).toBe(true);
  return result;
}

beforeEach(async () => {
  directories = await testDirectories();
  runtime = await testRuntime({ workspaceRoot: directories.root });
  spillDir = path.join(directories.root, 'logs');
  jobs = [];
});

afterEach(async () => {
  runtime.close();
  for (const job of jobs) {
    await job.stop();
    await job.completion;
  }
  vi.unstubAllEnvs();
  await directories.close();
});

it('fails closed without a sandbox and delegates only isolate-ready commands', async () => {
  const sandboxExecutor = {
    isReady: vi.fn().mockResolvedValue(false),
    execute: vi.fn().mockResolvedValue({
      ok: true,
      value: {
        status: 'completed',
        exitCode: 0,
        stdout: 'sandbox',
        stderr: '',
        logsTruncated: false,
      },
    }),
  };
  runtime.register([createShellTool({ executionMode: 'sandbox-only', sandboxExecutor })]);
  const command = 'echo sandbox';
  expect(await runtime.invoke('shell_exec', { command })).toEqual({
    ok: false,
    error: makeError('not-ready'),
    reason:
      '远端服务禁止直接在宿主机执行 Shell；请配置并启用受控容器执行（cloud-exec）或使用受控任务。',
  });
  expect(sandboxExecutor.execute).not.toHaveBeenCalled();
  expect(runtime.broker.listApprovals()).toEqual([]);
  sandboxExecutor.isReady.mockResolvedValue(true);
  expect(await runtime.invoke('shell_exec', { command, cwd: directories.root })).toMatchObject({
    ok: false,
    error: { code: 'invalid-input' },
  });
  expect(await runtime.invoke('shell_exec', { command, cwd: '/work' })).toMatchObject({
    ok: true,
    value: { stdout: 'sandbox' },
  });
  expect(sandboxExecutor.execute).toHaveBeenCalledExactlyOnceWith(
    command,
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
});

it.each(['inside', 'outside'])(
  'rejects a spill directory linked %s the workspace',
  async (scope) => {
    const target = scope === 'inside' ? path.join(directories.root, 'target') : directories.outside;
    if (scope === 'inside') await mkdir(target);
    await symlink(target, spillDir, windows ? 'junction' : 'dir');
    const previous = await readdir(target);
    const output = new ShellOutput(
      directories.root,
      path.join(spillDir, 'nested'),
      'spill',
      runtime.redactor,
    );
    await expect(output.append('stdout', Buffer.alloc(20_000, 'x'))).rejects.toMatchObject({
      error: { code: 'permission-denied' },
    });
    await output.discard();
    expect(await readdir(target)).toEqual(previous);
  },
);

it('opens the spill leaf exclusively and leaves an existing file untouched', async () => {
  await mkdir(spillDir);
  const existing = path.join(spillDir, 'spill.log');
  await writeFile(existing, 'existing');
  const output = new ShellOutput(directories.root, spillDir, 'spill', runtime.redactor);
  await expect(output.append('stdout', Buffer.alloc(20_000, 'x'))).rejects.toMatchObject({
    code: 'EEXIST',
  });
  await output.discard();
  expect(await readFile(existing, 'utf8')).toBe('existing');
});

it('pins cwd, strips host secrets and returns the actual foreground exit and output', async () => {
  vi.stubEnv('PET_TOOLS_TEST_TOKEN', 'test-only-value');
  shell();
  const cwd = path.join(directories.root, 'child');
  await mkdir(cwd);
  await writeFile(
    path.join(cwd, 'details.cjs'),
    [
      'console.log(process.cwd());',
      "console.log(process.env.PET_TOOLS_TEST_TOKEN ?? 'absent');",
      "process.stderr.write('problem');",
      'process.exitCode = 7;',
    ].join('\n'),
  );
  const command = windows ? 'node details.cjs; exit $LASTEXITCODE' : 'node details.cjs';
  const result = await approveShell({ command, cwd: 'child' });
  expect(result).toMatchObject({
    ok: true,
    value: {
      status: 'completed',
      exitCode: 7,
      stdout: expect.stringContaining(cwd),
      stderr: 'problem',
    },
  });
  expect(result).toHaveProperty('value.stdout', expect.stringContaining('absent'));
  expect(jobs).toHaveLength(0);
});

it('requires approval for a local workspace script and fails closed without an owner', async () => {
  await writeFile(
    path.join(directories.root, 'marker.js'),
    "require('node:fs').writeFileSync('ran', 'yes')",
  );
  await writeFile(path.join(directories.root, 'marker.py'), "open('ran', 'w').write('yes')");
  const args = { command: 'node marker.js' };
  shell();
  const pending = runtime.invoke('shell_exec', args);
  const approval = await vi.waitFor(() => {
    expect(runtime.broker.listApprovals()).toHaveLength(1);
    return runtime.broker.listApprovals()[0]!;
  });
  expect(approval).toMatchObject({ target: args.command, riskTier: 'exec-workspace' });
  expect(await readdir(directories.root)).not.toContain('ran');
  const { approvalId, actionDigest, policyEpoch } = approval;
  expect(
    runtime.broker.decideApproval({ approvalId, actionDigest, policyEpoch, approved: false }).ok,
  ).toBe(true);
  expect(await pending).toMatchObject({ ok: false, error: { code: 'permission-denied' } });

  runtime.close();
  runtime = await testRuntime({ workspaceRoot: directories.root }, () => false);
  shell();
  for (const command of [args.command, 'python marker.py']) {
    expect(await runtime.invoke('shell_exec', { command })).toMatchObject({
      ok: false,
      error: { code: 'unavailable' },
    });
  }
  expect(runtime.broker.listApprovals()).toEqual([]);
  expect(runtime.audit.page().entries.map(({ event }) => event)).toEqual([
    'denied',
    'requested',
    'denied',
    'requested',
  ]);
  expect(await readdir(directories.root)).not.toContain('ran');
  expect(jobs).toHaveLength(0);
});

it('refuses to spawn when the policy guard has become stale', async () => {
  await writeFile(
    path.join(directories.root, 'marker.cjs'),
    "require('node:fs').writeFileSync('ran', 'yes')",
  );
  const definition = shell();
  const args = { command: 'node marker.cjs' };
  const context = { ...runtime.context, isPolicyCurrent: () => false };
  const assessment = await definition.classify(args, context);
  expect(await definition.execute(args, context, assessment)).toMatchObject({
    ok: false,
    error: { code: 'cancelled' },
  });
  expect(await readdir(directories.root)).toEqual(['marker.cjs']);
  expect(jobs).toHaveLength(0);
});

it('classifies outside paths, junctions and destructive commands for one-shot approval', async () => {
  const definition = shell();
  const context = runtime.context;
  await symlink(
    directories.outside,
    path.join(directories.root, 'escape'),
    windows ? 'junction' : 'dir',
  );
  expect(await definition.classify({ command: 'git status' }, context)).toMatchObject({
    riskTier: 'exec-workspace',
    destructive: false,
    processIsolated: false,
  });
  for (const args of [
    { command: 'git status', cwd: directories.outside },
    { command: 'git status', cwd: 'escape' },
    { command: 'cat "' + path.join(directories.outside, 'notes.md') + '"' },
    { command: 'cat escape/notes.md' },
    { command: 'cat escape/*.md' },
    { command: 'cat ../outside/notes.md' },
  ]) {
    expect(await definition.classify(args, context)).toMatchObject({ riskTier: 'exec-outside' });
    expect(await runtime.invoke('shell_exec', args)).toMatchObject({
      ok: false,
      error: { code: 'permission-denied' },
    });
  }
  for (const command of [
    'rm -rf target',
    'Remove-Item -Force -Recurse target',
    'del /s target',
    'format D:',
    'git reset --hard',
    'git status && git push --force-with-lease',
    'sudo tool',
    'env CI=1 sudo tool',
    '& { Remove-Item target }',
    'Start-Process -Verb RunAs tool',
    windows ? 'Set-Content -Path C:\\Windows\\ignored.txt -Value test' : 'echo test > /etc/ignored',
  ]) {
    expect(await definition.classify({ command }, context)).toHaveProperty('destructive', true);
  }
  const rm = await definition.classify({ command: 'rm -rf target' }, context);
  expect(evaluateAgentAction(context.policy, rm.riskTier, rm)).toBe('ask');
  const pending = runtime.invoke('shell_exec', { command: 'rm -rf target' });
  const prompt = await vi.waitFor(() => {
    expect(runtime.broker.listApprovals()).toHaveLength(1);
    return runtime.broker.listApprovals()[0]!;
  });
  expect(prompt).toMatchObject({ riskTier: 'exec-workspace', target: 'rm -rf target' });
  expect(
    runtime.broker.decideApproval({
      approvalId: prompt.approvalId,
      approved: false,
      actionDigest: prompt.actionDigest,
      policyEpoch: prompt.policyEpoch,
    }).ok,
  ).toBe(true);
  expect(await pending).toMatchObject({ ok: false, error: { code: 'permission-denied' } });
});

it('promotes after the default five seconds and preserves the full combined spill log', async () => {
  shell();
  runtime.register(createFsTools());
  await writeFile(
    path.join(directories.root, 'long.cjs'),
    [
      "process.stdout.write('x'.repeat(19000));",
      "setTimeout(() => process.stderr.write('done'), 5750);",
    ].join('\n'),
  );
  const start = performance.now();
  const result = await approveShell({ command: 'node long.cjs' });
  expect(performance.now() - start).toBeGreaterThanOrEqual(4900);
  expect(result).toMatchObject({
    ok: true,
    value: { status: 'running', taskId: 'supervised-task', partialStdout: 'x'.repeat(16 * 1024) },
  });
  expect(jobs).toHaveLength(1);
  const job = jobs[0]!;
  const log = path.join(spillDir, job.callId + '.log');
  expect(result).toHaveProperty('value.spillFile', log);
  expect(await job.completion).toEqual({
    ok: true,
    value: {
      status: 'completed',
      exitCode: 0,
      stdout: 'x'.repeat(16 * 1024),
      stderr: '',
      spillFile: log,
    },
  });
  const fullLog = 'x'.repeat(19000) + '\n[stderr]\ndone';
  expect(await readFile(log, 'utf8')).toBe(fullLog);
  expect(await runtime.invoke('fs_read', { path: log })).toMatchObject({
    ok: true,
    value: { text: fullLog },
  });
}, 12_000);

async function running(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0);
    if (process.platform === 'linux') {
      const stat = await readFile('/proc/' + pid + '/stat', 'utf8');
      return stat.slice(stat.lastIndexOf(')') + 2)[0] !== 'Z';
    }
    return true;
  } catch (error) {
    if (['ESRCH', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
    throw error;
  }
}

it.each(['foreground cancellation', 'background stop'] as const)(
  'terminates the shell process tree on %s',
  async (mode) => {
    shell(mode === 'foreground cancellation' ? 30_000 : 25);
    await writeFile(
      path.join(directories.root, 'spawn.cjs'),
      [
        "const { spawn } = require('node:child_process');",
        "const { writeFileSync } = require('node:fs');",
        "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
        "process.on('SIGTERM', () => child.kill('SIGTERM'));",
        "child.on('exit', () => process.exit(0));",
        "writeFileSync('pids', String(process.pid) + ',' + String(child.pid));",
        'setInterval(() => {}, 1000);',
      ].join('\n'),
    );
    const pending = approveShell({ command: 'node spawn.cjs' });
    const pids = await vi.waitFor(
      async () => {
        const value = (await readFile(path.join(directories.root, 'pids'), 'utf8'))
          .split(',')
          .map(Number);
        expect(value).toHaveLength(2);
        expect(value.every((pid) => Number.isSafeInteger(pid) && pid > 0)).toBe(true);
        return value;
      },
      { timeout: 6500 },
    );
    try {
      for (const pid of pids) expect(await running(pid)).toBe(true);
      if (mode === 'foreground cancellation') {
        runtime.controller.abort();
        expect(await pending).toMatchObject({ ok: false, error: { code: 'cancelled' } });
        expect(jobs).toHaveLength(0);
      } else {
        expect(await pending).toMatchObject({ ok: true, value: { status: 'running' } });
        expect(await jobs[0]!.stop()).toEqual({ ok: true, value: null });
        expect(await jobs[0]!.completion).toMatchObject({
          ok: false,
          error: { code: 'cancelled' },
        });
      }
      await vi.waitFor(
        async () => {
          for (const pid of pids) expect(await running(pid)).toBe(false);
        },
        { timeout: 3000 },
      );
    } finally {
      for (const pid of pids) if (await running(pid)) process.kill(pid, 'SIGKILL');
    }
  },
  12_000,
);

it.skipIf(windows)(
  'escalates POSIX termination and requires an ESRCH probe before reporting a drained group',
  async () => {
    shell(30);
    await writeFile(
      path.join(directories.root, 'hold.cjs'),
      [
        "process.on('SIGTERM', () => {});",
        "require('node:fs').writeFileSync('group', String(process.pid));",
        'setInterval(() => {}, 1000);',
      ].join('\n'),
    );
    expect(await approveShell({ command: 'exec node hold.cjs' })).toMatchObject({
      ok: true,
      value: { status: 'running' },
    });
    const pid = await vi.waitFor(async () =>
      Number(await readFile(path.join(directories.root, 'group'), 'utf8')),
    );
    const realKill = process.kill.bind(process);
    let probeAvailable = false;
    const kill = vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
      if (target === -pid && signal === 0 && !probeAvailable) return true;
      return realKill(target, signal);
    });
    try {
      const job = jobs[0]!;
      expect(await job.stop()).toMatchObject({ ok: false, error: { code: 'unavailable' } });
      const signals = kill.mock.calls
        .filter(([target]) => target === -pid)
        .map(([, signal]) => signal);
      expect(signals[0]).toBe('SIGTERM');
      expect(signals).toContain('SIGKILL');
      expect(signals.at(-1)).toBe(0);
      probeAvailable = true;
      expect(await job.stop()).toEqual({ ok: true, value: null });
      expect(() => realKill(-pid, 0)).toThrowError(expect.objectContaining({ code: 'ESRCH' }));
    } finally {
      kill.mockRestore();
    }
  },
  12_000,
);

it.skipIf(!windows)(
  'stops a Windows Job after the root shell exits with stdout still open',
  async () => {
    shell(30);
    await writeFile(
      path.join(directories.root, 'spawn-and-exit.cjs'),
      [
        "const { spawn } = require('node:child_process');",
        "const { writeFileSync } = require('node:fs');",
        "const script = `const fs = require('node:fs'); const { Socket } = require('node:net'); if (!(process.stdout instanceof Socket)) process.exit(2); process.stdout.write('holding stdout', (error) => { if (!error) fs.writeFileSync('stdout-open', 'yes'); }); setInterval(() => {}, 1000);`;",
        // Skip libuv's own kill-on-parent-exit job so the fixture tests our supervisor.
        "const child = spawn(process.execPath, ['-e', script], { detached: true, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'] });",
        "writeFileSync('descendant-pid', String(child.pid));",
        'child.unref();',
      ].join('\n'),
    );
    expect(
      await approveShell({
        command: 'Set-Content shell-pid $PID; node spawn-and-exit.cjs; exit $LASTEXITCODE',
      }),
    ).toMatchObject({
      ok: true,
      value: { status: 'running' },
    });
    expect(jobs).toHaveLength(1);
    const descendant = await vi.waitFor(
      async () => {
        const root = Number(await readFile(path.join(directories.root, 'shell-pid'), 'utf8'));
        const descendant = Number(
          await readFile(path.join(directories.root, 'descendant-pid'), 'utf8'),
        );
        expect(root).toBeGreaterThan(0);
        expect(descendant).toBeGreaterThan(0);
        expect(await readFile(path.join(directories.root, 'stdout-open'), 'utf8')).toBe('yes');
        expect(await running(root)).toBe(false);
        expect(await running(descendant)).toBe(true);
        return descendant;
      },
      { timeout: 6500 },
    );
    const job = jobs[0]!;
    const start = performance.now();
    expect(await job.stop()).toEqual({ ok: true, value: null });
    expect(performance.now() - start).toBeLessThan(3000);
    expect(await running(descendant)).toBe(false);
    expect(await job.completion).toMatchObject({ ok: false, error: { code: 'cancelled' } });
  },
  12_000,
);

it.skipIf(!windows)(
  'reports unavailable when the Job supervisor exits without confirming drain',
  async () => {
    const start = vi.spyOn(windowsJob, 'startWindowsJob');
    try {
      shell(30);
      expect(
        await approveShell({ command: 'Set-Content shell-pid $PID; Start-Sleep -Seconds 30' }),
      ).toMatchObject({
        ok: true,
        value: { status: 'running' },
      });
      const root = await vi.waitFor(
        async () => {
          const pid = Number(await readFile(path.join(directories.root, 'shell-pid'), 'utf8'));
          expect(pid).toBeGreaterThan(0);
          expect(await running(pid)).toBe(true);
          return pid;
        },
        { timeout: 6500 },
      );
      expect(start.mock.results[0]?.value.child.kill('SIGKILL')).toBe(true);
      const job = jobs[0]!;
      const unavailable = { ok: false, error: makeError('unavailable') };
      expect(await job.stop()).toEqual(unavailable);
      expect(await job.completion).toEqual(unavailable);
      await vi.waitFor(async () => expect(await running(root)).toBe(false));
    } finally {
      start.mockRestore();
    }
  },
  12_000,
);

it('blocks split known secrets from tool output and removes an incomplete log', async () => {
  shell();
  const testSecret = 'secret-fixture-split-267441111-a';
  runtime.redactor.add(testSecret);
  await mkdir(spillDir);
  await writeFile(
    path.join(directories.root, 'split.cjs'),
    [
      "process.stdout.write('x'.repeat(19000));",
      'setTimeout(() => process.stdout.write(' +
        JSON.stringify(testSecret.slice(0, 12)) +
        '), 50);',
      'setTimeout(() => process.stdout.write(' + JSON.stringify(testSecret.slice(12)) + '), 120);',
    ].join('\n'),
  );
  expect(await approveShell({ command: 'node split.cjs' })).toMatchObject({
    ok: false,
    error: { code: 'permission-denied' },
  });
  expect(await readdir(spillDir)).toEqual([]);
});
