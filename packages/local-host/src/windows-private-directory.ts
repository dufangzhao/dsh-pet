import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KernelFault } from '@pet/host-kernel';

export interface WindowsPrivateIdentity {
  readonly path: string;
  readonly userSid: string;
  readonly volumeId: string;
  readonly fileId: string;
  readonly links: number;
  readonly kind: 'directory' | 'file';
}
export interface WindowsPrivateDirectory {
  readonly path: string;
}
const captured = new WeakMap<WindowsPrivateDirectory, WindowsPrivateIdentity>();
const script = fileURLToPath(new URL('./windows-private-directory.ps1', import.meta.url));
const HELPER_TIMEOUT_MS = 15_000;
const HELPER_MAX_BUFFER_BYTES = 8192;
const samePath = (left: string, right: string): boolean =>
  path.win32.normalize(left).toLowerCase() === path.win32.normalize(right).toLowerCase();
const nameOK = (name: string): boolean =>
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) || /^\.rendezvous-[a-f0-9-]{36}$/.test(name);
type PrivateOperation = 'InitializeDirectory' | 'VerifyDirectory' | 'VerifyFile';
type HelperRequest = { operation: PrivateOperation; anchor: string; name: string };
type HelperReply = { id: string } & (
  { code: 0; value: unknown } | { code: 1 | 2 | 3; value: string }
);
type PendingRequest = {
  readonly timer: NodeJS.Timeout;
  readonly resolve: (reply: HelperReply) => void;
  readonly reject: (fault: KernelFault) => void;
};
type PrivateWorker = {
  readonly systemRoot: string;
  request(input: HelperRequest): Promise<HelperReply>;
  close(fault: KernelFault): void;
};
let worker: PrivateWorker | undefined;

/** Fixed OS binary and shipped script; request values never reach the command line. */
export function windowsPrivateCommand(systemRoot: string): { executable: string; args: string[] } {
  if (!/^[A-Za-z]:\\/.test(systemRoot)) throw new KernelFault('invalid-input');
  return {
    executable: path.win32.join(
      systemRoot,
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    ),
    args: [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      script,
    ],
  };
}

export function parseWindowsPrivateIdentity(
  value: unknown,
  expected: string,
  kind: 'directory' | 'file',
): WindowsPrivateIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new KernelFault('permission-denied');
  const v = value as Record<string, unknown>;
  if (
    Object.keys(v).sort().join(',') !== 'fileId,kind,links,path,userSid,version,volumeId' ||
    v['version'] !== 1 ||
    v['kind'] !== kind ||
    typeof v['path'] !== 'string' ||
    !samePath(v['path'], expected) ||
    typeof v['userSid'] !== 'string' ||
    !/^S-1-[0-9]{1,15}(?:-[0-9]{1,10}){1,15}$/.test(v['userSid']) ||
    typeof v['volumeId'] !== 'string' ||
    !/^[a-f0-9]{8}$/.test(v['volumeId']) ||
    typeof v['fileId'] !== 'string' ||
    !/^[a-f0-9]{16}$/.test(v['fileId']) ||
    typeof v['links'] !== 'number' ||
    !Number.isSafeInteger(v['links']) ||
    v['links'] < 1 ||
    (kind === 'file' && v['links'] !== 1)
  )
    throw new KernelFault('permission-denied');
  return {
    path: v['path'],
    userSid: v['userSid'],
    volumeId: v['volumeId'],
    fileId: v['fileId'],
    links: v['links'],
    kind,
  };
}
/** Native script failures are distinct from a positively identified access denial. */
export function windowsPrivateFailure(
  stderr: string,
  exitCode: string | number | null | undefined,
  killed = false,
): KernelFault {
  if (exitCode === 2 || exitCode === 'ENOENT' || killed) return new KernelFault('not-ready');
  const denied =
    /^local-host-private-profile-unavailable:(?:reparse-entry|foreign-owner|unprotected-directory|unexpected-denial|foreign-access|owner-rights-missing|outside-anchor|wrong-kind|nonregular-entry|nonregular-or-hardlinked-file|not-directory)$/m;
  return new KernelFault(denied.test(stderr.trim()) ? 'permission-denied' : 'internal');
}

function parseReply(line: string): HelperReply | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line.replace(/^\uFEFF/, ''));
  } catch {
    return undefined;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const reply = value as Record<string, unknown>;
  if (Object.keys(reply).sort().join(',') !== 'code,id,value' || typeof reply['id'] !== 'string')
    return undefined;
  const { id, code, value: result } = reply;
  if (code === 0) return { id, code, value: result };
  if ((code === 1 || code === 2 || code === 3) && typeof result === 'string')
    return { id, code, value: result };
  return undefined;
}

function startWorker(
  systemRoot: string,
  command: ReturnType<typeof windowsPrivateCommand>,
): PrivateWorker {
  const env: NodeJS.ProcessEnv = { SystemRoot: systemRoot, WINDIR: systemRoot };
  for (const key of ['TEMP', 'TMP']) if (process.env[key]) env[key] = process.env[key];
  const child = spawn(command.executable, command.args, { env, windowsHide: true, stdio: 'pipe' });
  const pending = new Map<string, PendingRequest>();
  let stdout = '';
  let stderrBytes = 0;
  let closed = false;
  const state: PrivateWorker = {
    systemRoot,
    close(fault) {
      if (closed) return;
      closed = true;
      if (worker === state) worker = undefined;
      for (const request of pending.values()) {
        clearTimeout(request.timer);
        request.reject(fault);
      }
      pending.clear();
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null)
        child.kill();
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    },
    request(input) {
      if (closed) return Promise.reject(new KernelFault('not-ready'));
      const id = randomUUID();
      return new Promise<HelperReply>((resolve, reject) => {
        const timer = setTimeout(
          () => state.close(new KernelFault('not-ready')),
          HELPER_TIMEOUT_MS,
        );
        pending.set(id, { timer, resolve, reject });
        child.stdin.write(`${JSON.stringify({ id, ...input })}\n`, (error) => {
          if (error) streamError(error);
        });
      });
    },
  };
  const streamError = (error: NodeJS.ErrnoException) =>
    state.close(windowsPrivateFailure('', error.code));
  child.on('error', streamError);
  child.on('close', (code, signal) =>
    state.close(windowsPrivateFailure('', code, signal !== null)),
  );
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    if (closed) return;
    stdout += chunk;
    for (let end = stdout.indexOf('\n'); end >= 0; end = stdout.indexOf('\n')) {
      const line = stdout.slice(0, end);
      stdout = stdout.slice(end + 1);
      if (Buffer.byteLength(line) > HELPER_MAX_BUFFER_BYTES)
        return state.close(new KernelFault('internal'));
      const reply = parseReply(line);
      const request = reply && pending.get(reply.id);
      if (!reply || !request) return state.close(new KernelFault('permission-denied'));
      pending.delete(reply.id);
      clearTimeout(request.timer);
      request.resolve(reply);
    }
    if (Buffer.byteLength(stdout) > HELPER_MAX_BUFFER_BYTES)
      state.close(new KernelFault('internal'));
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderrBytes += chunk.byteLength;
    if (stderrBytes > HELPER_MAX_BUFFER_BYTES) state.close(new KernelFault('internal'));
  });

  // An idle helper must not keep its owning Main/daemon alive; pending calls keep their deadline timer.
  child.unref();
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    stream.on('error', streamError);
    if ('unref' in stream && typeof stream.unref === 'function') stream.unref();
  }
  return state;
}

process.once('exit', () => worker?.close(new KernelFault('not-ready')));

async function inspect(
  operation: PrivateOperation,
  anchor: string,
  name: string,
): Promise<WindowsPrivateIdentity | null> {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new KernelFault('not-ready');
  const systemRoot = process.env['SystemRoot'];
  if (!systemRoot || (process.env['WINDIR'] && !samePath(process.env['WINDIR'], systemRoot)))
    throw new KernelFault('not-ready');
  if (
    !/^[A-Za-z]:\\/.test(anchor) ||
    !nameOK(name) ||
    name === '.' ||
    name === '..' ||
    name.endsWith('.') ||
    /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name)
  )
    throw new KernelFault('invalid-input');
  const command = windowsPrivateCommand(systemRoot);
  for (const file of [command.executable, script]) {
    const info = await lstat(file).catch(() => {
      throw new KernelFault('not-ready');
    });
    if (!info.isFile() || info.isSymbolicLink() || !samePath(await realpath(file), file))
      throw new KernelFault('not-ready');
  }
  if (!worker || !samePath(worker.systemRoot, systemRoot)) {
    worker?.close(new KernelFault('not-ready'));
    worker = startWorker(systemRoot, command);
  }
  const reply = await worker.request({ operation, anchor, name });
  if (reply.code === 3 && operation === 'VerifyFile') return null;
  if (reply.code !== 0) throw windowsPrivateFailure(reply.value, reply.code);
  return parseWindowsPrivateIdentity(
    reply.value,
    path.win32.join(anchor, name),
    operation === 'VerifyFile' ? 'file' : 'directory',
  );
}
/** Anchor is captured by native Main from this role's UserData parent, never supplied by a renderer. */
export async function initializeWindowsPrivateDirectory(
  userDataAnchor: string,
  relativeName: string,
): Promise<WindowsPrivateDirectory> {
  const identity = await inspect('InitializeDirectory', userDataAnchor, relativeName);
  if (!identity) throw new KernelFault('not-ready');
  const directory = Object.freeze({ path: identity.path });
  captured.set(directory, identity);
  return directory;
}
export async function verifyWindowsPrivateDirectory(
  directory: WindowsPrivateDirectory,
): Promise<WindowsPrivateIdentity> {
  const previous = captured.get(directory);
  if (!previous) throw new KernelFault('permission-denied');
  const current = await inspect(
    'VerifyDirectory',
    path.win32.dirname(directory.path),
    path.win32.basename(directory.path),
  );
  if (
    !current ||
    current.userSid !== previous.userSid ||
    current.volumeId !== previous.volumeId ||
    current.fileId !== previous.fileId
  )
    throw new KernelFault('permission-denied');
  return current;
}
export async function verifyWindowsPrivateFile(
  directory: WindowsPrivateDirectory,
  relativeName: string,
): Promise<WindowsPrivateIdentity | null> {
  const previous = captured.get(directory);
  if (!previous) throw new KernelFault('permission-denied');
  const current = await inspect('VerifyFile', directory.path, relativeName);
  if (current && (current.userSid !== previous.userSid || current.volumeId !== previous.volumeId))
    throw new KernelFault('permission-denied');
  return current;
}
