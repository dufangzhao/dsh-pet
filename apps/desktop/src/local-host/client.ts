import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { access, lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { KernelFault } from '@pet/host-kernel';
import {
  attachLocalManagement,
  LocalManagementConnectionRefused,
  type LocalManagementClient,
} from '../../../../packages/local-host/src/management.js';
import {
  openPrivateDirectory,
  readRendezvousSnapshot,
  type LocalHostRendezvousSnapshot,
} from '../../../../packages/local-host/src/rendezvous.js';

// Windows verifies native ACLs while opening and publishing the new profile.
export const LOCAL_HOST_START_TIMEOUT_MS = process.platform === 'win32' ? 60_000 : 30_000;

async function managementDirectory(profileDirectory: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (process.platform === 'win32') await openPrivateDirectory(profileDirectory);
  signal?.throwIfAborted();
  return openPrivateDirectory(path.join(profileDirectory, 'management'));
}

type RendezvousFileIdentity = LocalHostRendezvousSnapshot['file'];
interface LocalHostDiscovery {
  readonly client: LocalManagementClient | null;
  readonly refused: LocalHostRendezvousSnapshot | null;
}
function sameRendezvousFile(a: RendezvousFileIdentity, b: RendezvousFileIdentity): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs &&
    a.ctimeMs === b.ctimeMs
  );
}
async function currentRendezvousFile(file: string): Promise<RendezvousFileIdentity | null> {
  try {
    const info = await lstat(file);
    return {
      dev: info.dev,
      ino: info.ino,
      size: info.size,
      mtimeMs: info.mtimeMs,
      ctimeMs: info.ctimeMs,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
async function discoverLocalHost(
  directory: Awaited<ReturnType<typeof managementDirectory>>,
  packageVersion: string,
  signal?: AbortSignal,
): Promise<LocalHostDiscovery> {
  signal?.throwIfAborted();
  const snapshot = await readRendezvousSnapshot(directory);
  signal?.throwIfAborted();
  if (!snapshot) return { client: null, refused: null };
  if (snapshot.value.packageVersion !== packageVersion) throw new KernelFault('conflict');
  try {
    return { client: await attachLocalManagement(snapshot.value, signal), refused: null };
  } catch (error) {
    if (error instanceof LocalManagementConnectionRefused)
      return { client: null, refused: snapshot };
    throw error;
  }
}

export async function attachLocalHost(
  profileDirectory: string,
  packageVersion: string,
  signal?: AbortSignal,
): Promise<LocalManagementClient> {
  signal?.throwIfAborted();
  // Discovery of a cold profile must leave its directories to the explicit start path.
  await lstat(path.join(profileDirectory, 'management')).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') throw new KernelFault('not-ready');
    throw error;
  });
  const directory = await managementDirectory(profileDirectory, signal);
  const { client } = await discoverLocalHost(directory, packageVersion, signal);
  if (!client) throw new KernelFault('not-ready');
  return client;
}

/** OS-native startup only; a GUI environment is not an implicit credential or Node-loader handoff. */
export async function resolveLocalHostExecutable(executablePath: string): Promise<string> {
  return realpath(executablePath);
}

export function localHostEnvironment(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const name of [
    'SystemRoot',
    'SystemDrive',
    'WINDIR',
    'TEMP',
    'TMP',
    'TMPDIR',
    'PATH',
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'DISPLAY',
    'WAYLAND_DISPLAY',
    'XAUTHORITY',
    'XDG_RUNTIME_DIR',
    'XDG_CONFIG_HOME',
    'XDG_CACHE_HOME',
    'XDG_DATA_HOME',
    'XDG_DATA_DIRS',
    'DBUS_SESSION_BUS_ADDRESS',
    'LANG',
    'LANGUAGE',
    'LC_ALL',
    'LC_CTYPE',
    'LC_MESSAGES',
    'TZ',
  ]) {
    if (source[name] !== undefined) environment[name] = source[name];
  }
  return environment;
}
/** Main-only bundled launch descriptor. Renderer methods never receive either executable or entry. */
export interface LocalHostLaunch {
  readonly executablePath: string;
  readonly entryPath: string;
  /** Explicit native/test composition override, never a renderer value or the entire GUI environment. */
  readonly environment?: NodeJS.ProcessEnv;
  /** Explicit Linux acceptance environment only; never a claim of OS sandbox verification. */
  readonly noSandbox?: boolean;
}
// A retry can join a child launched by this Main before it published its rendezvous.
const children = new Map<string, ChildProcess>();

export async function startOrAttachLocalHost(options: {
  readonly profileDirectory: string;
  readonly packageVersion: string;
  readonly launch: LocalHostLaunch;
  readonly signal?: AbortSignal;
  readonly beforeStart?: () => Promise<void>;
}): Promise<LocalManagementClient> {
  const signal = options.signal ?? AbortSignal.timeout(LOCAL_HOST_START_TIMEOUT_MS);
  try {
    const directory = await managementDirectory(options.profileDirectory, signal);
    const initial = await discoverLocalHost(directory, options.packageVersion, signal);
    if (initial.client) return initial.client;
    // Only a confirmed refusal at the old record's endpoint permits replacing it.
    let refused = initial.refused;
    for (const name of [options.launch.executablePath, options.launch.entryPath]) {
      if (!path.isAbsolute(name) || (await realpath(name)) !== name)
        throw new KernelFault('permission-denied');
      signal.throwIfAborted();
      await access(name);
      signal.throwIfAborted();
    }
    await options.beforeStart?.();
    signal.throwIfAborted();
    let child = children.get(directory.path);
    if (!child) {
      const launched = spawn(
        options.launch.executablePath,
        [
          ...(options.launch.noSandbox ? ['--no-sandbox'] : []),
          options.launch.entryPath,
          `--local-host-profile=${options.profileDirectory}`,
        ],
        {
          detached: true,
          stdio: 'ignore',
          env: options.launch.environment ?? localHostEnvironment(),
        },
      );
      const forget = () => {
        if (children.get(directory.path) === launched) children.delete(directory.path);
      };
      children.set(directory.path, launched);
      launched.once('exit', forget);
      launched.once('error', forget);
      await once(launched, 'spawn');
      launched.unref();
      child = launched;
    }
    const rendezvousPath = path.join(directory.path, 'rendezvous.json');
    for (;;) {
      signal.throwIfAborted();
      const current =
        process.platform === 'win32' ? await currentRendezvousFile(rendezvousPath) : null;
      if (process.platform === 'win32' && !current) refused = null;
      const sameRefusedRecord = !!current && !!refused && sameRendezvousFile(current, refused.file);
      if (process.platform !== 'win32' || (current && !sameRefusedRecord)) {
        const next = await discoverLocalHost(directory, options.packageVersion, signal);
        if (next.client) return next.client;
        refused = next.refused;
      }
      if (children.get(directory.path) !== child) throw new KernelFault('unavailable');
      await delay(25, undefined, { signal });
    }
  } catch (error) {
    if (signal.aborted) throw options.signal ? signal.reason : new KernelFault('timeout');
    throw error;
  }
}
