import type { ChildProcess } from 'node:child_process';
import { fork } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import {
  COMPANION_MANUAL_CONNECTOR_ID,
  type CompanionModelView,
  type DesktopLocalAgentState,
  type Result,
} from '@pet/contracts';
import { MAX_CIPHERTEXT_BYTES } from '@pet/host-kernel';
import type { DesktopCompanionController } from './companion-client-controller.js';
import { LocalAgentLifecycle } from './local-agent-lifecycle.js';
import { startLocalAgent } from './local-agent-process.js';

vi.mock('node:child_process', () => ({ fork: vi.fn() }));
vi.mock('@pet/local-host', () => ({
  openPrivateDirectory: async (path: string) => ({ path }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

const launch = {
  executable: 'electron',
  entry: 'agent',
  projectRoot: 'root',
  dataDirectory: 'profile',
  builtinSkillsDir: 'builtin-skills',
  userSkillsDir: 'user-skills',
};

it('bounds shutdown and refuses a second writer when terminating the first child fails', async () => {
  vi.useFakeTimers();
  const child = Object.assign(new EventEmitter(), {
    connected: true,
    pid: 1,
    send: vi.fn().mockReturnValue(true),
    kill: vi.fn().mockReturnValue(false),
    disconnect: vi.fn(() => {
      child.connected = false;
    }),
  });
  vi.mocked(fork).mockReturnValue(child as unknown as ChildProcess);
  const companion = {
    setLocalAgent: vi.fn<(state: DesktopLocalAgentState) => void>(),
    selectDeployment: vi.fn().mockResolvedValue(undefined),
    connectOwnedAgent: vi.fn().mockResolvedValue({ ok: true, value: { phase: 'live' } }),
    retireOwnedAgent: vi.fn().mockResolvedValue(undefined),
  };
  const lifecycle = new LocalAgentLifecycle(
    companion as unknown as DesktopCompanionController,
    (signal) => startLocalAgent(launch, signal),
  );
  lifecycle.select('local');
  await vi.advanceTimersByTimeAsync(0);
  child.emit('message', { port: 49152 });
  await vi.advanceTimersByTimeAsync(0);
  expect(companion.connectOwnedAgent).toHaveBeenCalledOnce();

  lifecycle.select('remote');
  await vi.advanceTimersByTimeAsync(20_000);
  expect(child.disconnect).toHaveBeenCalledOnce();
  expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
  expect(companion.setLocalAgent).toHaveBeenLastCalledWith({
    phase: 'failed',
    error: expect.objectContaining({ code: 'timeout' }),
  });

  lifecycle.select('local');
  await vi.advanceTimersByTimeAsync(20_000);
  expect(fork).toHaveBeenCalledOnce();
  const closed = expect(lifecycle.close()).rejects.toMatchObject({ error: { code: 'timeout' } });
  await vi.advanceTimersByTimeAsync(20_000);
  await closed;
  expect(fork).toHaveBeenCalledOnce();
  child.emit('exit', null, 'SIGKILL');
});

it('keeps the first readiness message and scopes avatar request results to the owned child', async () => {
  const child = Object.assign(new EventEmitter(), { connected: true, send: vi.fn() });
  vi.mocked(fork).mockReturnValue(child as unknown as ChildProcess);
  const result = { ok: true, value: { avatarId: 'pack', activated: true } } as const;
  const install = vi.fn(async (_request: unknown, signal: AbortSignal) => {
    if (install.mock.calls.length === 2 && !signal.aborted) await onceAbort(signal);
    return result;
  });
  const service = await startLocalAgent(
    { ...launch, onAvatarInstall: install },
    new AbortController().signal,
  );
  expect(child.send).toHaveBeenCalledWith(
    expect.objectContaining({
      builtinSkillsDir: launch.builtinSkillsDir,
      userSkillsDir: launch.userSkillsDir,
    }),
    expect.any(Function),
  );
  child.emit('message', { port: 49152 });
  expect(await service.ready).toMatchObject({ baseUrl: 'http://127.0.0.1:49152' });
  const request = {
    type: 'avatar-install-request',
    requestId: 'first',
    packDir: '/workspace/pack',
    activate: true,
  };
  child.emit('message', request);
  await vi.waitFor(() =>
    expect(child.send).toHaveBeenLastCalledWith({
      type: 'avatar-install-result',
      requestId: 'first',
      result,
    }),
  );
  expect(install).toHaveBeenCalledWith(
    { packDir: request.packDir, activate: true },
    expect.any(AbortSignal),
  );
  child.emit('message', { ...request, requestId: 'pending' });
  child.emit('disconnect');
  expect(install.mock.calls[1]?.[1].aborted).toBe(true);
  child.emit('message', { ...request, requestId: 'disconnected' });
  await Promise.resolve();
  expect(install).toHaveBeenCalledTimes(2);
  expect(child.send).toHaveBeenCalledTimes(2);
  child.emit('exit', 0);
  await service.exited;
});

function onceAbort(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) =>
    signal.addEventListener('abort', () => resolve(), { once: true }),
  );
}

it('rejects malformed cipher requests and settles pending requests on abort', async () => {
  const child = Object.assign(new EventEmitter(), { connected: true, send: vi.fn() });
  vi.mocked(fork).mockReturnValue(child as unknown as ChildProcess);
  const attempt = new AbortController();
  let finish!: (value: Uint8Array) => void;
  const encrypt = vi.fn(
    () =>
      new Promise<Uint8Array>((resolve) => {
        finish = resolve;
      }),
  );
  const decrypt = vi.fn(async () => {
    throw new Error('private native diagnostic');
  });
  const service = await startLocalAgent(
    { ...launch, secretCipher: { encrypt, decrypt } },
    attempt.signal,
  );
  child.emit('message', { port: 49152 });
  await service.ready;
  const request = {
    type: 'secret-cipher-request',
    requestId: 'request',
    op: 'decrypt',
    payload: 'AQ==',
  };
  for (const invalid of [
    { ...request, requestId: '../invalid' },
    { ...request, op: 'erase' },
    { ...request, extra: 'property' },
    { ...request, payload: 'bad==encoding' },
    { ...request, op: 'encrypt', payload: 'x'.repeat(MAX_CIPHERTEXT_BYTES + 1) },
  ])
    child.emit('message', invalid);
  expect(encrypt).not.toHaveBeenCalled();
  expect(decrypt).not.toHaveBeenCalled();
  child.emit('message', request);
  await vi.waitFor(() =>
    expect(child.send).toHaveBeenLastCalledWith(
      { type: 'secret-cipher-result', requestId: 'request', op: 'decrypt', value: null },
      expect.any(Function),
    ),
  );
  child.emit('message', { ...request, op: 'encrypt', payload: 'secret' });
  expect(encrypt).toHaveBeenCalledExactlyOnceWith('secret');
  attempt.abort();
  expect(child.send).toHaveBeenLastCalledWith(
    { type: 'secret-cipher-result', requestId: 'request', op: 'encrypt', value: null },
    expect.any(Function),
  );
  finish(new Uint8Array([1, 2, 3]));
  await Promise.resolve();
  expect(child.send).toHaveBeenCalledTimes(3);
  child.emit('exit', 0);
  await service.exited;
});

it('round-trips the cipher through the real Agent entry and drains a pending decrypt on disconnect', async () => {
  const { fork: realFork } = await vi.importActual<{ fork: typeof fork }>('node:child_process');
  vi.mocked(fork).mockImplementationOnce(realFork).mockImplementationOnce(realFork);
  const temp = await realpath(tmpdir());
  const directory = await realpath(await mkdtemp(path.join(temp, 'pet-agent-cipher-')));
  if (path.dirname(directory) !== temp || !path.basename(directory).startsWith('pet-agent-cipher-'))
    throw new Error('Unexpected cleanup path');
  const endpoint = createServer((request, response) => {
    expect(request.headers.authorization).toBe('Bearer fixture-provider-key');
    response.end(JSON.stringify({ data: [{ id: 'fixture-model' }] }));
  });
  await new Promise<void>((resolve) => endpoint.listen(0, '127.0.0.1', resolve));
  let agent: Awaited<ReturnType<typeof startLocalAgent>> | undefined;
  try {
    const address = endpoint.address();
    if (!address || typeof address === 'string') throw new Error('Missing loopback endpoint');
    let payload: string | undefined;
    const decrypt = vi.fn(async (bytes: Uint8Array) => {
      if (bytes[0] !== 251 || payload === undefined) throw new Error('Invalid fixture ciphertext');
      return { plaintext: payload, shouldReEncrypt: false };
    });
    const settings = {
      ...launch,
      executable: process.execPath,
      entry: fileURLToPath(new URL('./local-agent-entry.mjs', import.meta.url)),
      projectRoot: fileURLToPath(new URL('../../../../', import.meta.url)),
      dataDirectory: directory,
      builtinSkillsDir: path.join(directory, 'builtin'),
      userSkillsDir: path.join(directory, 'skills'),
      secretCipher: {
        async encrypt(plaintext: string) {
          payload = plaintext;
          return new Uint8Array([251]);
        },
        decrypt,
      },
    };
    const start = async () => {
      agent = await startLocalAgent(settings, new AbortController().signal);
      return agent.ready;
    };
    let session = await start();
    async function request<T>(route: string, body?: unknown): Promise<Result<T>> {
      const response = await fetch(session.baseUrl + route, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Authorization: 'Bearer ' + session.token, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return response.json() as Promise<Result<T>>;
    }
    const connectorId = COMPANION_MANUAL_CONNECTOR_ID;
    const providerId = 'fixture';
    const current = async () => {
      const result = await request<CompanionModelView>('/api/model');
      if (!result.ok) throw new Error(result.error.code);
      const connector = result.value.connectors.find(({ id }) => id === connectorId);
      if (!connector) throw new Error('Missing manual connector');
      return { view: result.value, connector };
    };
    const binding = async () => {
      const { connector } = await current();
      const credential = connector.providerCredentials?.[providerId];
      if (!credential) throw new Error('Missing provider credential');
      return {
        providerId,
        expectedConfigRevision: connector.configRevision,
        expectedCredentialVersion: credential.version,
      };
    };
    const { view, connector } = await current();
    expect(
      await request('/api/model', {
        connectorId,
        commandId: 'save-provider',
        expectedConfigRevision: connector.configRevision,
        expectedProfileRevision: view.profileRevision,
        mode: 'model',
        activate: false,
        config: {
          activeProviderId: providerId,
          activeModelId: null,
          providers: [
            {
              id: providerId,
              label: 'Fixture',
              baseUrl: 'http://127.0.0.1:' + address.port + '/v1',
              authMode: 'api-key',
              models: [],
            },
          ],
        },
      }),
    ).toMatchObject({ ok: true });
    expect(
      await request('/api/model/credential', {
        ...(await binding()),
        connectorId,
        apiKey: 'fixture-provider-key',
      }),
    ).toMatchObject({ ok: true });
    expect(payload).toContain('fixture-provider-key');
    expect(await agent?.close()).toBe(0);
    session = await start();
    expect(await request('/api/model/fetch-models', await binding())).toMatchObject({
      ok: true,
      value: { providerId, models: [{ id: 'fixture-model' }] },
    });
    expect(decrypt).toHaveBeenCalledOnce();

    let resolvePending!: (value: { plaintext: string; shouldReEncrypt: boolean }) => void;
    decrypt.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePending = resolve;
        }),
    );
    const pending = request('/api/model/fetch-models', await binding()).catch(() => undefined);
    await vi.waitFor(() => expect(decrypt).toHaveBeenCalledTimes(2));
    try {
      expect(await agent?.close()).toBe(0);
    } finally {
      resolvePending({ plaintext: payload ?? '', shouldReEncrypt: false });
      await pending;
    }
  } finally {
    await agent?.close();
    endpoint.closeAllConnections();
    await new Promise<void>((resolve) => endpoint.close(() => resolve()));
    await rm(directory, { recursive: true });
  }
}, 20_000);
