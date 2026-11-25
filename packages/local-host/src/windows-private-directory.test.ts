import { spawn, type ChildProcess } from 'node:child_process';
import type * as ChildProcessModule from 'node:child_process';
import { once } from 'node:events';
import { link, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, expect, it, vi } from 'vitest';
import {
  windowsPrivateCommand,
  windowsPrivateFailure,
  parseWindowsPrivateIdentity,
  verifyWindowsPrivateDirectory,
  verifyWindowsPrivateFile,
  initializeWindowsPrivateDirectory,
} from './windows-private-directory.js';

vi.mock('node:child_process', { spy: true });
const spawnHelper = vi.mocked(spawn);
const nativeWindows = process.platform === 'win32' && process.arch === 'x64';

afterEach(() => {
  spawnHelper.mockReset();
  vi.useRealTimers();
});

async function stopChild(child: ChildProcess | undefined) {
  if (child && child.exitCode === null && child.signalCode === null) {
    const closed = once(child, 'close');
    child.kill();
    await closed;
  }
}

it('starts only the fixed OS executable and shipped script, without request data in argv', () => {
  const command = windowsPrivateCommand('C:\\Windows');
  expect(command.executable).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  expect(command.args).toEqual([
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    expect.stringMatching(/windows-private-directory\.ps1$/),
  ]);
  expect(() => windowsPrivateCommand('Windows')).toThrow();
});
it('checks only native identity shape and exact scoped path, never infers ACL proof from a DTO', async () => {
  const value = {
    version: 1,
    kind: 'file',
    path: 'C:\\Users\\fixture\\management\\host-id',
    userSid: 'S-1-5-21-100-200-300-1000',
    volumeId: '1234abcd',
    fileId: '0000000000001234',
    links: 1,
  };
  expect(parseWindowsPrivateIdentity(value, value.path.toLowerCase(), 'file')).toMatchObject({
    fileId: value.fileId,
  });
  for (const changed of [
    { links: 2 },
    { kind: 'directory' },
    { path: 'C:\\other\\host-id' },
    { fileId: 'bad' },
    { userSid: 'owner' },
    { arbitrary: true },
  ])
    expect(() =>
      parseWindowsPrivateIdentity({ ...value, ...changed }, value.path, 'file'),
    ).toThrow();
  await expect(verifyWindowsPrivateDirectory({ path: 'C:\\Users\\fixture' })).rejects.toMatchObject(
    { error: { code: 'permission-denied' } },
  );
});
it('ships real owner/DACL and handle checks while existing directories are verified without ACL repair', async () => {
  const source = await readFile(
    new URL('./windows-private-directory.ps1', import.meta.url),
    'utf8',
  );
  expect(source).toContain(
    "$Operation -cnotin @('InitializeDirectory', 'VerifyDirectory', 'VerifyFile')",
  );
  expect(source).toContain('[Security.Principal.WindowsIdentity]::GetCurrent().User');
  expect(source).toContain("SecurityIdentifier]::new('S-1-5-18')");
  expect(source).toContain('$security.SetAccessRuleProtection($true, $false)');
  expect(source).toContain('[IO.Directory]::CreateDirectory($target, $security)');
  expect(source).toContain(
    "$Operation -eq 'InitializeDirectory' -and -not [IO.Directory]::Exists($target)",
  );
  expect(source).not.toMatch(/Set-Acl|SetAccessControl\(/);
  expect(source).toContain('GetFileInformationByHandle');
  expect(source).toContain('GetFileType(handle) != 1');
  expect(source).toContain('0x02200000');
  expect(source).toContain('ReparsePoint');
  expect(source).toContain('$info.Links -ne 1');
  expect(source).toContain("$drive.DriveFormat -ne 'NTFS'");
});
it('does not misreport a Windows script failure as missing authorization or echo stderr', () => {
  const denied = windowsPrivateFailure(
    'local-host-private-profile-unavailable:foreign-access\r\n',
    1,
  );
  expect(denied.error.code).toBe('permission-denied');
  for (const stderr of [
    'local-host-private-profile-unavailable:script-error',
    "The term '//' is not recognized at C:\\Users\\private\\profile",
    'local-host-private-profile-unavailable:unknown-reason',
  ]) {
    const failure = windowsPrivateFailure(stderr, 1);
    expect(failure.error.code).toBe('internal');
    expect(failure.message).toBe('errors.internal');
    expect(Object.keys(failure.error).sort()).toEqual(['code', 'messageKey', 'retryable']);
  }
  expect(windowsPrivateFailure('', 2).error.code).toBe('not-ready');
  expect(windowsPrivateFailure('', 'ENOENT').error.code).toBe('not-ready');
  expect(windowsPrivateFailure('', 1, true).error.code).toBe('not-ready');
});
it.skipIf(!nativeWindows)(
  'reuses the Windows helper while rechecking native directory and file identities',
  async () => {
    const anchor = await mkdtemp(path.join(tmpdir(), 'pet-private-\u6d4b\u8bd5-'));
    try {
      await expect(initializeWindowsPrivateDirectory(anchor, '../other')).rejects.toMatchObject({
        error: { code: 'invalid-input' },
      });
      const directory = await initializeWindowsPrivateDirectory(anchor, 'qq-connection');
      const [identity, missing] = await Promise.all([
        verifyWindowsPrivateDirectory(directory),
        verifyWindowsPrivateFile(directory, 'fixture'),
      ]);
      expect(identity.kind).toBe('directory');
      expect(identity.path).toBe(directory.path);
      expect(missing).toBeNull();
      const file = path.join(directory.path, 'fixture');
      const alias = path.join(directory.path, 'alias');
      await writeFile(file, 'controlled fixture');
      const verified = await verifyWindowsPrivateFile(directory, 'fixture');
      expect(verified).toMatchObject({
        kind: 'file',
        userSid: identity.userSid,
        volumeId: identity.volumeId,
        links: 1,
      });
      await link(file, alias);
      await expect(verifyWindowsPrivateFile(directory, 'fixture')).rejects.toMatchObject({
        error: { code: 'permission-denied' },
      });
      await rm(alias);
      expect(await verifyWindowsPrivateFile(directory, 'fixture')).toEqual(verified);
      expect(spawnHelper).toHaveBeenCalledTimes(1);
    } finally {
      await stopChild(spawnHelper.mock.results[0]?.value);
      await rm(anchor, { recursive: true, force: true });
    }
  },
  30000,
);

it.skipIf(!nativeWindows).each([
  { script: "process.stdout.write('{}\\n')", error: 'permission-denied' },
  { script: 'process.exit(1)', error: 'internal' },
  { script: "process.stderr.write('received')", error: 'not-ready' },
])(
  'rejects the pending request on a helper failure: $error',
  async ({ script, error }) => {
    const actual = await vi.importActual<typeof ChildProcessModule>('node:child_process');
    const child = actual.spawn(
      process.execPath,
      ['-e', `process.stdin.on('data', () => { ${script}; });`],
      { stdio: 'pipe', windowsHide: true },
    );
    const closed = once(child, 'close');
    const received = error === 'not-ready' ? once(child.stderr, 'data') : undefined;
    if (received) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    spawnHelper.mockReturnValueOnce(child);
    try {
      const result = expect(
        initializeWindowsPrivateDirectory(tmpdir(), 'unused-fixture'),
      ).rejects.toMatchObject({ error: { code: error } });
      if (received) {
        await received;
        await vi.advanceTimersByTimeAsync(15_000);
      }
      await result;
      await closed;
      expect(spawnHelper).toHaveBeenCalledTimes(1);
    } finally {
      await stopChild(child);
    }
  },
  30000,
);
it.skipIf(!nativeWindows)(
  'lets the owner process exit after a private-directory check without leaking PowerShell',
  async () => {
    const anchor = await mkdtemp(path.join(tmpdir(), 'pet-private-exit-'));
    const moduleUrl = new URL('./windows-private-directory.ts', import.meta.url).href;
    const source = `
      import { createRequire, syncBuiltinESMExports } from 'node:module';
      const cp = createRequire(import.meta.url)('node:child_process');
      const spawn = cp.spawn;
      cp.spawn = (...args) => {
        const child = spawn(...args);
        process.stdout.write(String(child.pid));
        return child;
      };
      syncBuiltinESMExports();
      const { initializeWindowsPrivateDirectory } = await import(${JSON.stringify(moduleUrl)});
      await initializeWindowsPrivateDirectory(${JSON.stringify(anchor)}, 'exit-probe');
    `;
    try {
      const actual = await vi.importActual<typeof ChildProcessModule>('node:child_process');
      const { stdout } = await promisify(actual.execFile)(
        process.execPath,
        ['--import', 'tsx', '--input-type=module', '-e', source],
        { encoding: 'utf8', timeout: 20_000, windowsHide: true },
      );
      expect(stdout).toMatch(/^[1-9][0-9]*$/);
      const helperPid = Number(stdout);
      await vi.waitFor(
        () =>
          expect(() => process.kill(helperPid, 0)).toThrow(
            expect.objectContaining({ code: 'ESRCH' }),
          ),
        { timeout: 5000 },
      );
    } finally {
      await rm(anchor, { recursive: true, force: true });
    }
  },
  30000,
);
it("uses PowerShell comments outside the native helpers' embedded C#", async () => {
  for (const name of ['windows-private-directory.ps1', 'owned-process.ps1']) {
    const source = await readFile(new URL(`./${name}`, import.meta.url), 'utf8');
    let csharp = false;
    for (const [index, line] of source.split(/\r?\n/).entries()) {
      if (csharp) {
        if (line.trim() === "'@") csharp = false;
      } else if (line.trimEnd().endsWith("@'")) {
        csharp = true;
      } else {
        expect(line, `${name}:${index + 1}`).not.toMatch(/^\s*\/\//);
      }
    }
    expect(csharp, `${name}: unterminated C# here-string`).toBe(false);
  }
});
it.skipIf(process.platform === 'win32')(
  'does not pretend Linux exercised Windows OS ACLs',
  async () => {
    await expect(
      initializeWindowsPrivateDirectory('C:\\Users\\fixture', 'local-host'),
    ).rejects.toMatchObject({ error: { code: 'not-ready' } });
  },
);
