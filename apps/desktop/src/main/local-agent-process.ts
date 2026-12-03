import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  isCompanionRecordId,
  isKernelErrorCode,
  makeError,
  type JsonObject,
  type Result,
} from '@pet/contracts';
import { jsonPreflight } from '@pet/contracts/validation';
import {
  exactKeys,
  KernelFault,
  MAX_CIPHERTEXT_BYTES,
  record,
  type SecretCipher,
} from '@pet/host-kernel';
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
  readonly builtinSkillsDir: string;
  readonly userSkillsDir: string;
  readonly secretCipher?: SecretCipher;
  readonly onAvatarInstall?: (
    request: { readonly packDir: string; readonly activate: boolean },
    signal: AbortSignal,
  ) => Promise<Result<{ readonly avatarId: string; readonly activated: boolean }>>;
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
  const cipherRequests = new Map<string, 'encrypt' | 'decrypt'>();
  const cleanupCipherRequests = () => {
    child.off('message', onCipherMessage);
    signal.removeEventListener('abort', abortCipherRequests);
    cipherRequests.clear();
  };
  const abortCipherRequests = () => {
    if (child.connected) {
      for (const [requestId, op] of cipherRequests)
        child.send({ type: 'secret-cipher-result', requestId, op, value: null }, () => {});
    }
    cleanupCipherRequests();
  };
  child.on('message', onCipherMessage);
  child.once('disconnect', cleanupCipherRequests);
  signal.addEventListener('abort', abortCipherRequests, { once: true });
  void exited.then(cleanupCipherRequests);

  function onCipherMessage(message: unknown): void {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;
    const body = message as JsonObject;
    const { type, requestId, op, payload } = body;
    const cipher = launch.secretCipher;
    if (type !== 'secret-cipher-request' || !isCompanionRecordId(requestId) || !cipher) return;
    if (
      !exactKeys(body, ['type', 'requestId', 'op', 'payload']) ||
      (op !== 'encrypt' && op !== 'decrypt') ||
      typeof payload !== 'string' ||
      cipherRequests.has(requestId)
    )
      return;
    let ciphertext: Buffer | undefined;
    if (op === 'encrypt') {
      if (!payload || Buffer.byteLength(payload, 'utf8') > MAX_CIPHERTEXT_BYTES) return;
    } else {
      if (!payload || payload.length > Math.ceil(MAX_CIPHERTEXT_BYTES / 3) * 4) return;
      ciphertext = Buffer.from(payload, 'base64');
      if (
        !ciphertext.length ||
        ciphertext.length > MAX_CIPHERTEXT_BYTES ||
        ciphertext.toString('base64') !== payload
      )
        return;
    }
    cipherRequests.set(requestId, op);
    void (async () => {
      let value: string | Awaited<ReturnType<SecretCipher['decrypt']>> | null = null;
      try {
        if (ciphertext) {
          const { plaintext, shouldReEncrypt } = await cipher.decrypt(ciphertext);
          if (
            typeof plaintext === 'string' &&
            plaintext &&
            Buffer.byteLength(plaintext, 'utf8') <= MAX_CIPHERTEXT_BYTES &&
            typeof shouldReEncrypt === 'boolean'
          )
            value = { plaintext, shouldReEncrypt };
        } else {
          const encrypted = await cipher.encrypt(payload);
          if (
            encrypted instanceof Uint8Array &&
            encrypted.byteLength > 0 &&
            encrypted.byteLength <= MAX_CIPHERTEXT_BYTES
          )
            value = Buffer.from(encrypted).toString('base64');
        }
      } catch {
        // Only the fixed failure reaches the child. Platform errors may include private data.
      }
      if (!cipherRequests.delete(requestId) || !child.connected || signal.aborted) return;
      child.send({ type: 'secret-cipher-result', requestId, op, value }, () => {});
    })();
  }

  const avatarRequests = new Map<string, AbortController>();
  const cleanupAvatarRequests = () => {
    child.off('message', onAvatarMessage);
    for (const pending of avatarRequests.values()) pending.abort();
    avatarRequests.clear();
  };
  child.once('disconnect', cleanupAvatarRequests);
  void exited.then(cleanupAvatarRequests);

  function onAvatarMessage(message: unknown): void {
    const checked = jsonPreflight(message);
    const body = checked.ok ? record(checked.value) : null;
    if (!body) return;
    const { type, requestId, packDir, activate } = body;
    if (!isCompanionRecordId(requestId)) return;
    if (type === 'avatar-install-cancel' && exactKeys(body, ['type', 'requestId'])) {
      avatarRequests.get(requestId)?.abort();
      avatarRequests.delete(requestId);
      return;
    }
    if (
      type !== 'avatar-install-request' ||
      !exactKeys(body, ['type', 'requestId', 'packDir', 'activate']) ||
      typeof packDir !== 'string' ||
      typeof activate !== 'boolean' ||
      avatarRequests.has(requestId)
    )
      return;
    const pending = new AbortController();
    avatarRequests.set(requestId, pending);
    const requestSignal = AbortSignal.any([signal, pending.signal]);
    const install = launch.onAvatarInstall;
    void (async () => {
      let result: Awaited<ReturnType<NonNullable<LocalAgentLaunch['onAvatarInstall']>>>;
      try {
        result =
          install && !requestSignal.aborted
            ? await install({ packDir, activate }, requestSignal)
            : {
                ok: false,
                error: makeError(requestSignal.aborted ? 'cancelled' : 'not-ready', false),
              };
      } catch (error) {
        result = {
          ok: false,
          error: error instanceof KernelFault ? error.error : makeError('unavailable', false),
        };
      }
      if (avatarRequests.get(requestId) !== pending) return;
      avatarRequests.delete(requestId);
      if (child.connected) child.send({ type: 'avatar-install-result', requestId, result });
    })();
  }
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
      child.off('message', onReady);
      signal.removeEventListener('abort', abort);
    };
    function fail(error: unknown) {
      cleanup();
      reject(error);
    }
    // Keep the error listener for the child's lifetime, including any later IPC or kill error.
    child.on('error', () => fail(new KernelFault('unavailable')));
    const onReady = (message: { port?: unknown; code?: unknown; type?: unknown } | null) => {
      if (message?.type === 'secret-cipher-request') return;
      child.off('message', onReady);
      const port = message?.port;
      if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
        fail(new KernelFault(isKernelErrorCode(message?.code) ? message.code : 'unavailable'));
        return;
      }
      cleanup();
      child.on('message', onAvatarMessage);
      resolve({ baseUrl: `http://127.0.0.1:${port}`, token });
    };
    child.on('message', onReady);
    void exited.then(() => fail(new KernelFault('unavailable')));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    else
      child.send(
        {
          projectRoot: launch.projectRoot,
          dataDirectory: directory.path,
          builtinSkillsDir: launch.builtinSkillsDir,
          userSkillsDir: launch.userSkillsDir,
          secretCipher: launch.secretCipher !== undefined,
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
