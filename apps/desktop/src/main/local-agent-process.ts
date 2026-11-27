import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { isKernelErrorCode } from '@pet/contracts';
import { KernelFault } from '@pet/host-kernel';
import { openPrivateDirectory } from '@pet/local-host';

const START_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 15_000;
const EXIT_TIMEOUT_MS = 5_000;

export interface LocalAgentProcess {
  readonly ready: Promise<{ baseUrl: string; token: string }>;
  readonly exited: Promise<number | null>;
  close(): Promise<number | null>;
}

export interface LocalAgentLaunch {
  readonly executable: string;
  readonly entry: string;
  readonly projectRoot: string;
  readonly dataDirectory: string;
  readonly magpieHandoffPath?: string;
  readonly magpieSettingsPath?: string;
}

/** Returns the owned child before readiness so a failed start can still be joined. */
export async function startLocalAgent(
  launch: LocalAgentLaunch,
  signal: AbortSignal,
): Promise<LocalAgentProcess> {
  const directory = await openPrivateDirectory(launch.dataDirectory);
  signal.throwIfAborted();
  const env: NodeJS.ProcessEnv = { ELECTRON_RUN_AS_NODE: '1', TSX_DISABLE_CACHE: '1' };
  for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'PATH', 'LANG', 'TZ']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  const token = randomBytes(32).toString('base64url');
  const child = fork(launch.entry, [], {
    execPath: launch.executable,
    execArgv: [],
    env,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const exited = new Promise<number | null>((resolve) => {
    // On Windows the IPC pipe may never emit `close` after an orderly `disconnect`.
    child.once('exit', resolve);
    child.once('error', () => {
      if (child.pid === undefined) resolve(null);
    });
  });
  async function waitForExit(timeout: number): Promise<number | null | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<undefined>((resolve) => {
      timer = setTimeout(resolve, timeout, undefined);
    });
    try {
      return await Promise.race([exited, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }
  async function stop(): Promise<number | null> {
    if (child.connected) child.disconnect();
    const graceful = await waitForExit(STOP_TIMEOUT_MS);
    if (graceful !== undefined) return graceful;
    try {
      child.kill('SIGKILL');
    } catch {
      // An exit may arrive even after a failed signal. Wait for the actual outcome below.
    }
    const forced = await waitForExit(EXIT_TIMEOUT_MS);
    if (forced === undefined) throw new KernelFault('timeout');
    return forced;
  }
  let closing: Promise<number | null> | undefined;
  const close = () =>
    (closing ??= stop().finally(() => {
      closing = undefined;
    }));

  const ready = new Promise<{ baseUrl: string; token: string }>((resolve, reject) => {
    const abort = () => fail(signal.reason);
    const deadline = setTimeout(() => fail(new KernelFault('timeout')), START_TIMEOUT_MS);
    const cleanup = () => {
      clearTimeout(deadline);
      signal.removeEventListener('abort', abort);
    };
    function fail(error: unknown) {
      cleanup();
      reject(error);
    }
    // Keep the error listener for the child's lifetime, including any later IPC or kill error.
    child.on('error', () => fail(new KernelFault('unavailable')));
    child.once('message', (message: { port?: unknown; code?: unknown } | null) => {
      const port = message?.port;
      if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
        fail(new KernelFault(isKernelErrorCode(message?.code) ? message.code : 'unavailable'));
        return;
      }
      cleanup();
      resolve({ baseUrl: `http://127.0.0.1:${port}`, token });
    });
    void exited.then(() => fail(new KernelFault('unavailable')));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    else
      child.send(
        {
          projectRoot: launch.projectRoot,
          dataDirectory: directory.path,
          magpieHandoffPath: launch.magpieHandoffPath,
          magpieSettingsPath: launch.magpieSettingsPath,
          token,
        },
        (error) => {
          if (error) fail(new KernelFault('unavailable'));
        },
      );
  });
  return { ready, exited, close };
}
