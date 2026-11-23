import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { access, lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { KernelFault } from '@pet/host-kernel';
import {
  attachLocalManagement,
  type LocalManagementClient,
} from '../../../../packages/local-host/src/management.js';
import {
  openPrivateDirectory,
  readRendezvous,
} from '../../../../packages/local-host/src/rendezvous.js';

// Windows verifies native ACLs while opening and publishing the new profile.
export const LOCAL_HOST_START_TIMEOUT_MS = process.platform === 'win32' ? 60_000 : 30_000;

async function managementDirectory(profileDirectory: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (process.platform === 'win32') await openPrivateDirectory(profileDirectory);
  signal?.throwIfAborted();
  return openPrivateDirectory(path.join(profileDirectory, 'management'));
}

async function discoverLocalHost(
  directory: Awaited<ReturnType<typeof managementDirectory>>,
  packageVersion: string,
  signal?: AbortSignal,
): Promise<LocalManagementClient | null> {
  signal?.throwIfAborted();
  const captured = await readRendezvous(directory);
  signal?.throwIfAborted();
  if (!captured) return null;
  if (captured.packageVersion !== packageVersion) throw new KernelFault('conflict');
  return attachLocalManagement(captured, signal);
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
  const client = await discoverLocalHost(directory, packageVersion, signal);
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
}): Promise<LocalManagementClient> {
  const signal = options.signal ?? AbortSignal.timeout(LOCAL_HOST_START_TIMEOUT_MS);
  try {
    const directory = await managementDirectory(options.profileDirectory, signal);
    const attached = await discoverLocalHost(directory, options.packageVersion, signal);
    // Failed authentication of an existing record propagates before we consider a spawn.
    if (attached) return attached;
    for (const name of [options.launch.executablePath, options.launch.entryPath]) {
      if (!path.isAbsolute(name) || (await realpath(name)) !== name)
        throw new KernelFault('permission-denied');
      signal.throwIfAborted();
      await access(name);
      signal.throwIfAborted();
    }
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
    for (;;) {
      const ready = await discoverLocalHost(directory, options.packageVersion, signal);
      if (ready) return ready;
      if (children.get(directory.path) !== child) throw new KernelFault('unavailable');
      await delay(25, undefined, { signal });
    }
  } catch (error) {
    if (signal.aborted) throw options.signal ? signal.reason : new KernelFault('timeout');
    throw error;
  }
}
