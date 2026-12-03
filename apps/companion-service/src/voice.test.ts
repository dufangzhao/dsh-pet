import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  beginVoiceCapture,
  cancelVoiceCapture,
  testAsrConnection,
} from '@pet/text-client/protocol';
import { createAuthorizedAsrTransport } from './voice-client.js';
import { createMagpieAsrPlugin, parseMagpieAsrSettings } from '@pet/asr-magpie';
import {
  SPEECH_SERVICE_PLUGIN_ID,
  VOICE_ASR_TIMEOUT_MS,
  VOICE_FEATURE_PLUGIN_ID,
  type VoiceView,
  type VoiceTicket,
  type VoiceCaptureResult,
  type SpeechView,
  type Result,
  type PluginManifest,
} from '@pet/contracts';
import { createCompanionService, type CompanionService } from './service.js';

function deferred<T = void>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const token = 'isolated-service-voice-test-token-123456';
const ref = 'pet.asr-magpie/magpie';
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  try {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  } finally {
    vi.restoreAllMocks();
  }
});
async function fixture(
  handler?: (
    request: IncomingMessage,
    response: ServerResponse,
    body: Record<string, unknown>,
  ) => void,
  alternate = false,
) {
  const requests: Array<{
    path: string;
    method: string;
    headers: IncomingMessage['headers'];
    body: Record<string, unknown>;
  }> = [];
  const peer = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body: unknown = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
      const record = body as Record<string, unknown>;
      requests.push({
        path: request.url ?? '',
        method: request.method ?? '',
        headers: request.headers,
        body: record,
      });
      if (handler) {
        handler(request, response, record);
        return;
      }
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify(
          request.method === 'GET'
            ? {
                data: [
                  { id: 'xiaomi/mimo-v2.5-asr' },
                  { id: 'xiaomi/mimo-v2.5-tts' },
                  { id: 'xiaomi/mimo-v2.5-tts-voicedesign' },
                  { id: 'vendor/audio-chat', kind: 'chat', input_modalities: ['audio'] },
                  { id: 'vendor/whisper' },
                ],
              }
            : {
                choices: [{ message: { content: ' fixture transcript ' }, finish_reason: 'stop' }],
              },
        ),
      );
    })().catch(() => response.destroy());
  });
  await new Promise<void>((resolve) => peer.listen(0, '127.0.0.1', resolve));
  const address = peer.address();
  if (!address || typeof address === 'string') throw new Error('peer address');
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  const directory = await mkdtemp(path.join(tmpdir(), 'companion-voice-test-'));
  const service: { current?: CompanionService } = {};
  cleanups.push(async () => {
    if (
      path.dirname(directory) !== tmpdir() ||
      !path.basename(directory).startsWith('companion-voice-test-')
    )
      throw new Error('Unexpected fixture directory');
    try {
      await service.current?.close();
    } finally {
      peer.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        peer.close((error) => (error ? reject(error) : resolve())),
      );
      await rm(directory, { recursive: true });
    }
  });
  const asrDirectory = path.resolve(import.meta.dirname, '../../../plugins/asr-magpie');
  const asrManifest = JSON.parse(
    await readFile(path.join(asrDirectory, 'plugin.json'), 'utf8'),
  ) as PluginManifest;
  service.current = await createCompanionService({
    dataDirectory: directory,
    token,
    ...(alternate
      ? {
          voicePlugins: [
            (portsFor) => ({
              manifest: { ...asrManifest, id: 'pet.asr-alternative' },
              directory: asrDirectory,
              preset: 'allow',
              enabled: true,
              hostCredentials: ['asr-api-key'],
              definition: createMagpieAsrPlugin(portsFor),
              asr: {
                providerId: 'magpie',
                label: 'Synthetic alternate',
                synthetic: true,
                parseConfig: parseMagpieAsrSettings,
              },
            }),
          ],
        }
      : {}),
  });
  const active = service.current;
  async function call<T>(
    route: string,
    body?: unknown,
  ): Promise<{ status: number; result: Result<T> }> {
    const response = await fetch(`${active.url}${route}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
    return { status: response.status, result: (await response.json()) as Result<T> };
  }
  const unwrap = <T>(value: { result: Result<T> }): T => {
    if (!value.result.ok) throw new Error(JSON.stringify(value.result.error));
    return value.result.value;
  };
  async function view() {
    return unwrap(await call<VoiceView>('/api/voice'));
  }
  async function configure(
    modelRef = 'xiaomi/mimo-v2.5-asr',
    authMode: 'local-client-id' | 'gateway-key' = 'local-client-id',
  ) {
    const current = await view(),
      provider = current.providers[0];
    if (!provider) throw new Error('missing provider');
    return unwrap(
      await call<VoiceView>('/api/voice/provider', {
        providerRef: ref,
        expectedRevision: provider.configRevision,
        settings: { baseUrl, modelRef, authMode, protocol: 'mimo-native' },
      }),
    );
  }
  let next = 0;
  async function begin(clientId = 'client-a') {
    const current = await view(),
      snapshot = await active.runtime.snapshot();
    const binding = current.providers[0]?.bindingId;
    if (!binding) throw new Error('missing binding');
    const input = {
      captureId: `capture-${++next}`,
      clientId,
      agentId: snapshot.agent.id,
      expectedFeatureRevision: current.feature.configRevision,
      providerRef: ref,
      bindingId: binding,
      finishMode: current.feature.finishMode,
    };
    return { input, ticket: unwrap(await call<VoiceTicket>('/api/voice/captures', input)) };
  }
  async function upload(ticket: VoiceTicket, samples = 3, bytes?: Uint8Array) {
    const pcm = bytes ?? new Uint8Array(new Float32Array([0, 0.5, -1]).buffer);
    const response = await fetch(`${active.url}/api/voice/captures/${ticket.captureId}/audio`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/octet-stream',
        'X-Pet-Voice-Client': ticket.clientId,
        'X-Pet-Voice-Agent': ticket.agentId,
        'X-Pet-Voice-Epoch': ticket.serviceEpoch,
        'X-Pet-Voice-Samples': String(samples),
      },
      body: Buffer.from(pcm),
    });
    return {
      status: response.status,
      result: (await response.json()) as Result<VoiceCaptureResult>,
    };
  }
  const result = (ticket: VoiceTicket) =>
    call<VoiceCaptureResult>(
      `/api/voice/captures/${ticket.captureId}?clientId=${ticket.clientId}&agentId=${ticket.agentId}&serviceEpoch=${ticket.serviceEpoch}`,
    );
  return {
    service: active,
    call,
    view,
    configure,
    begin,
    upload,
    result,
    unwrap,
    requests,
    baseUrl,
  };
}

it('rejects a transport model mismatch before credential/network use', async () => {
  const f = await fixture();
  const transport = createAuthorizedAsrTransport(
    f.service.host,
    'pet.asr-magpie',
    {
      baseUrl: f.baseUrl,
      modelRef: 'xiaomi/mimo-v2.5-asr',
      authMode: 'gateway-key',
      protocol: 'mimo-native',
    },
    undefined,
  );
  try {
    await expect(
      transport.mimoAsr(
        { modelRef: 'other/mimo-asr', wav: new Uint8Array(44) },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ error: { code: 'permission-denied' } });
  } finally {
    await transport.close();
  }
  expect(f.requests).toHaveLength(0);
});

it('applies the exact 40s native budget and joins actual HTTP cancellation (accelerated timer)', async () => {
  const closed = deferred();
  const f = await fixture((_request, response) => response.once('close', () => closed.resolve()));
  await f.configure();
  const { ticket } = await f.begin();
  const original = AbortSignal.timeout.bind(AbortSignal),
    budgets: number[] = [];
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    budgets.push(ms);
    return original(ms === 40000 ? 100 : ms);
  });
  expect(f.unwrap(await f.upload(ticket))).toMatchObject({
    phase: 'failed',
    cleanup: 'settled',
    error: { code: 'timeout' },
  });
  await closed.promise;
  expect(budgets).toContain(40000);
  expect(f.requests).toHaveLength(1);
});

it.each(['native models', '404', 'credential echo'] as const)(
  'reads ASR candidates from Magpie with %s',
  async (scenario) => {
    const f = await fixture((request, response) => {
      response.setHeader('Content-Type', 'application/json');
      if (request.url === '/v1/models?kind=all') {
        response.end(JSON.stringify({ data: [{ id: 'xiaomi/mimo-v2.6-flash' }] }));
      } else if (scenario === '404') {
        response.writeHead(404).end();
      } else {
        response.end(
          JSON.stringify({
            data: [
              {
                id: 'mimo-v2.5-asr',
                ...(scenario === 'credential echo'
                  ? { display_name: request.headers.authorization }
                  : {}),
              },
              { id: 'xiaomi/mimo-v2.5-asr' },
              { id: 'mimo-v2.5-tts' },
            ],
          }),
        );
      }
    });
    const view = await f.configure('');
    const catalog = f.unwrap(
      await f.call<{ candidates: unknown[] }>(
        `/api/voice/catalog?providerRef=${ref}&bindingId=${view.providers[0]?.bindingId}`,
      ),
    );
    expect(catalog.candidates).toEqual(
      scenario === 'native models'
        ? [
            expect.objectContaining({
              modelRef: 'xiaomi/mimo-v2.5-asr',
              selectable: true,
              protocol: 'mimo-native',
            }),
          ]
        : [],
    );
    expect(
      f.requests.map(({ path, method, headers }) => [path, method, headers.authorization]),
    ).toEqual([
      ['/v1/models?kind=all', 'GET', 'Bearer magpie-dsh-pet'],
      ['/v1/magpie/native/xiaomi/v1/models', 'GET', 'Bearer magpie-dsh-pet'],
    ]);
  },
);

it('cancels a scoped native ASR catalog stream and drains it on close', async () => {
  const started = deferred();
  const closed = deferred();
  const f = await fixture((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/v1/models?kind=all') {
      response.end(JSON.stringify({ data: [{ id: 'xiaomi/mimo-v2.6-flash' }] }));
      return;
    }
    response.once('close', () => closed.resolve());
    response.write('{"data":[');
    started.resolve();
  });
  const transport = createAuthorizedAsrTransport(
    f.service.host,
    'pet.asr-magpie',
    { baseUrl: f.baseUrl, modelRef: '', authMode: 'local-client-id', protocol: 'mimo-native' },
    'magpie-dsh-pet',
  );
  const controller = new AbortController();
  const result = expect(transport.catalog(controller.signal)).rejects.toMatchObject({
    error: { code: 'cancelled' },
  });
  try {
    await started.promise;
    controller.abort();
    await result;
    await closed.promise;
  } finally {
    await transport.close();
  }
});

it('starts ordinary sources with empty-model catalog, own identity and no inference at save/begin', async () => {
  const f = await fixture();
  expect(f.requests).toHaveLength(0);
  let view = await f.configure('');
  expect(f.requests).toHaveLength(0);
  const provider = view.providers[0];
  expect(provider?.readiness).toBe('unconfigured');
  expect(provider?.reason).toBe('model-unconfigured');
  const catalog = await f.call<{ candidates: Array<{ modelRef: string; selectable: boolean }> }>(
    `/api/voice/catalog?providerRef=${ref}&bindingId=${provider?.bindingId}`,
  );
  expect(catalog.status).toBe(200);
  expect(f.unwrap(catalog).candidates).toEqual([
    expect.objectContaining({ modelRef: 'vendor/whisper', selectable: false }),
    expect.objectContaining({ modelRef: 'xiaomi/mimo-v2.5-asr', selectable: true }),
  ]);
  expect(f.requests[0]).toMatchObject({
    path: '/v1/models?kind=all',
    headers: { 'user-agent': 'dsh-pet-voice/1', authorization: 'Bearer magpie-dsh-pet' },
  });
  view = await f.configure();
  const { ticket } = await f.begin();
  expect(ticket.finishMode).toBe('send');
  expect(f.requests).toHaveLength(1);
  expect(view.feature.source).toBe('ready');
});

it('admits the first capture from the saved voice view without restarting the service', async () => {
  const f = await fixture();
  const provisional = await f.configure('');
  const oldBindingId = provisional.providers[0]?.bindingId;
  if (!oldBindingId) throw new Error('No provisional ASR binding');
  const configured = await f.configure();
  const saved = f.unwrap(
    await f.call<VoiceView>('/api/voice/settings', {
      expectedRevision: configured.feature.configRevision,
      providerRef: configured.feature.providerRef,
      finishMode: 'review',
    }),
  );
  const bindingId = saved.providers.find(
    (provider) => provider.providerRef === saved.feature.providerRef,
  )?.bindingId;
  if (!bindingId) throw new Error('No saved ASR binding');
  const selection = {
    providerRef: saved.feature.providerRef,
    bindingId,
    expectedFeatureRevision: saved.feature.configRevision,
  };
  const transport = { baseUrl: f.service.url, token };
  expect(await testAsrConnection(transport, selection)).toMatchObject({
    ok: true,
    value: { connectionCheck: { status: 'passed' } },
  });

  const { agent } = await f.service.runtime.snapshot();
  const input = {
    ...selection,
    captureId: 'capture-first-use',
    clientId: 'client-a',
    agentId: agent.id,
    finishMode: saved.feature.finishMode,
  };
  for (const stale of [
    { bindingId: oldBindingId },
    { expectedFeatureRevision: configured.feature.configRevision },
  ]) {
    expect(await f.call('/api/voice/captures', { ...input, ...stale })).toMatchObject({
      status: 409,
      result: { ok: false, error: { code: 'conflict' } },
    });
  }
  const admitted = await f.call<VoiceTicket>('/api/voice/captures', input);
  expect(admitted.status).toBe(201);
  const ticket = f.unwrap(admitted);
  expect(ticket).toMatchObject({ bindingId, finishMode: 'review' });
  expect(f.requests).toHaveLength(1);

  expect(f.unwrap(await f.upload(ticket))).toMatchObject({
    phase: 'final',
    cleanup: 'settled',
    outcome: { kind: 'final', text: 'fixture transcript' },
  });
  expect(f.requests).toHaveLength(2);
});

it('tests the saved ASR model with bundled speech and fences a replaced binding', async () => {
  let reject = false;
  const f = await fixture((_request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (reject) response.statusCode = 401;
    response.end(
      JSON.stringify(
        reject
          ? {}
          : {
              choices: [
                { message: { content: 'Hello, this is a voice test.' }, finish_reason: 'stop' },
              ],
            },
      ),
    );
  });
  const saved = await f.configure();
  const bindingId = saved.providers[0]?.bindingId;
  if (!bindingId) throw new Error('No saved ASR binding');
  const input = {
    providerRef: ref,
    bindingId,
    expectedFeatureRevision: saved.feature.configRevision,
  };
  const transport = { baseUrl: f.service.url, token };
  const before = await f.service.runtime.snapshot();
  expect(await testAsrConnection(transport, input)).toMatchObject({
    ok: true,
    value: { connectionCheck: { providerRef: ref, bindingId, status: 'passed', error: null } },
  });
  expect(f.requests).toHaveLength(1);
  const request = f.requests[0];
  expect(request).toMatchObject({
    path: '/v1/magpie/native/xiaomi/v1/chat/completions',
    method: 'POST',
    headers: { authorization: 'Bearer magpie-dsh-pet' },
    body: { model: 'mimo-v2.5-asr' },
  });
  const messages = request?.body['messages'] as Array<{
    content: Array<{ input_audio: { data: string } }>;
  }>;
  const data = messages[0]?.content[0]?.input_audio.data;
  expect(data).toMatch(/^data:audio\/wav;base64,/);
  const wav = Buffer.from(data?.split(',')[1] ?? '', 'base64');
  expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
  expect(wav.readUInt32LE(24)).toBe(16000);
  const sample = await readFile(new URL('./voice-connection-sample.pcm', import.meta.url));
  expect(sample.byteLength).toBeGreaterThan(32000);
  expect(wav.subarray(44)).toEqual(sample);
  expect((await f.view()).connectionCheck).toBeUndefined();

  reject = true;
  expect(await testAsrConnection(transport, input)).toMatchObject({
    ok: true,
    value: { connectionCheck: { status: 'failed', error: { code: 'auth-failed' } } },
  });
  const replaced = await f.configure('xiaomi/mimo-asr');
  expect(replaced.providers[0]?.bindingId).not.toBe(bindingId);
  expect(await testAsrConnection(transport, input)).toMatchObject({
    ok: false,
    error: { code: 'conflict' },
  });
  expect(f.requests).toHaveLength(2);
  expect((await f.service.runtime.snapshot()).messages).toEqual(before.messages);
  expect(f.service.host.permissions.diagnostics().leases).toBe(0);
});

it.each([
  ['deadline', 'timeout'],
  ['user', 'cancelled'],
] as const)(
  'reports ASR task %s as %s and permits retry on the saved binding',
  async (reason, code) => {
    const uploaded = deferred();
    const disconnected = deferred();
    let respond = false;
    const f = await fixture((_request, response) => {
      if (respond) {
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ choices: [{ message: { content: 'fixture transcript' } }] }));
      } else {
        response.once('close', () => disconnected.resolve());
        uploaded.resolve();
      }
    });
    const saved = await f.configure();
    const bindingId = saved.providers[0]?.bindingId;
    if (!bindingId) throw new Error('No saved ASR binding');
    const input = {
      providerRef: ref,
      bindingId,
      expectedFeatureRevision: saved.feature.configRevision,
    };
    const transport = { baseUrl: f.service.url, token };
    const runFor = f.service.host.runFor.bind(f.service.host);
    let recognition: ReturnType<typeof runFor> | undefined;
    vi.spyOn(f.service.host, 'runFor').mockImplementation((pluginId, work, options) => {
      const task = runFor(pluginId, work, options);
      if (pluginId === VOICE_FEATURE_PLUGIN_ID && options?.timeoutMs === VOICE_ASR_TIMEOUT_MS)
        recognition = task;
      return task;
    });

    const pending = testAsrConnection(transport, input);
    await uploaded.promise;
    // The deadline case fires the same cancellation as the production 40-second timer.
    expect(recognition?.cancel(reason)).toBe(true);
    expect(await recognition?.result).toMatchObject({ ok: false, error: { code } });
    await disconnected.promise;
    expect(await pending).toMatchObject({
      ok: true,
      value: {
        connectionCheck: {
          bindingId,
          status: 'failed',
          error: { code, messageKey: `errors.${code}` },
        },
      },
    });
    expect(f.requests).toHaveLength(1);
    expect(f.service.host.permissions.diagnostics().leases).toBe(0);

    respond = true;
    expect(await testAsrConnection(transport, input)).toMatchObject({
      ok: true,
      value: { connectionCheck: { bindingId, status: 'passed', error: null } },
    });
    expect(f.requests).toHaveLength(2);
  },
  15000,
);

it('an ASR gateway-key rotation aborts a running test and rejects the old binding', async () => {
  const started = deferred();
  const closed = deferred();
  const f = await fixture((_request, response) => {
    response.once('close', () => closed.resolve());
    started.resolve();
  });
  const configured = (await f.configure('xiaomi/mimo-v2.5-asr', 'gateway-key')).providers[0];
  if (!configured) throw new Error('No configured ASR provider');
  const writeKey = async (version: string, value: string) =>
    f.unwrap(
      await f.call<VoiceView>('/api/voice/credential', {
        providerRef: ref,
        expectedRevision: configured.configRevision,
        expectedCredentialVersion: version,
        value,
      }),
    );
  const saved = await writeKey(configured.credential.version, 'fixture-asr-key-one');
  const provider = saved.providers[0];
  if (!provider?.bindingId) throw new Error('No saved ASR key binding');
  const input = {
    providerRef: ref,
    bindingId: provider.bindingId,
    expectedFeatureRevision: saved.feature.configRevision,
  };
  const pending = testAsrConnection({ baseUrl: f.service.url, token }, input);
  await started.promise;
  const replacement = await writeKey(provider.credential.version, 'fixture-asr-key-two');
  await closed.promise;
  expect(await pending).toMatchObject({ ok: false, error: { code: 'conflict' } });
  expect(replacement.providers[0]?.bindingId).not.toBe(provider.bindingId);
  expect(f.requests).toHaveLength(1);
  expect(f.requests[0]?.headers.authorization).toBe('Bearer fixture-asr-key-one');
  expect(f.service.host.permissions.diagnostics().leases).toBe(0);
}, 15000);

it('runs actual owned media and native MiMo bytes once, recovers retained results without writing messages', async () => {
  const f = await fixture();
  await f.configure();
  const before = await f.service.runtime.snapshot();
  const { ticket, input } = await f.begin();
  expect(f.unwrap(await f.call<VoiceTicket>('/api/voice/captures', input))).toEqual(ticket);
  expect((await f.call('/api/voice/captures', { ...input, finishMode: 'review' })).status).toBe(
    409,
  );
  const uploaded = f.unwrap(await f.upload(ticket));
  expect(uploaded).toMatchObject({
    phase: 'final',
    cleanup: 'settled',
    outcome: { kind: 'final', text: 'fixture transcript' },
    samples: 3,
  });
  expect(f.requests).toHaveLength(1);
  const request = f.requests[0];
  expect(request).toMatchObject({
    path: '/v1/magpie/native/xiaomi/v1/chat/completions',
    method: 'POST',
    body: { model: 'mimo-v2.5-asr', max_completion_tokens: 1024 },
  });
  const messages = request?.body['messages'] as Array<{
    role: string;
    content: Array<{ type: string; input_audio: { data: string } }>;
  }>;
  const audio = messages[0]?.content[0]?.input_audio.data;
  if (!audio) throw new Error('missing WAV');
  expect(audio.startsWith('data:audio/wav;base64,')).toBe(true);
  const wav = Buffer.from(audio.split(',')[1] ?? '', 'base64');
  expect(wav.length).toBe(50);
  expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
  expect(wav.toString('ascii', 8, 12)).toBe('WAVE');
  expect(wav.readUInt32LE(24)).toBe(16000);
  expect(wav.readInt16LE(44)).toBe(0);
  expect(wav.readInt16LE(46)).toBe(16384);
  expect(wav.readInt16LE(48)).toBe(-32768);
  expect(f.unwrap(await f.result(ticket))).toEqual(uploaded);
  expect((await f.upload(ticket)).status).toBe(409);
  expect(f.requests).toHaveLength(1);
  const after = await f.service.runtime.snapshot();
  expect(after.messages).toEqual(before.messages);
  expect(after.facts).toEqual(before.facts);
  expect(after.tasks).toEqual(before.tasks);
  expect(f.service.host.permissions.diagnostics().leases).toBe(0);
});

it('rejects invalid PCM and foreign ownership with zero model calls, empty input is no-speech', async () => {
  const f = await fixture();
  await f.configure();
  const first = await f.begin();
  expect(f.unwrap(await f.upload(first.ticket, 0, new Uint8Array()))).toMatchObject({
    phase: 'empty',
    outcome: { kind: 'no-speech' },
  });
  const second = await f.begin();
  expect(
    f.unwrap(await f.upload(second.ticket, 1, new Uint8Array(new Float32Array([NaN]).buffer))),
  ).toMatchObject({ phase: 'failed', error: { code: 'audio-format' }, outcome: null });
  const third = await f.begin();
  expect((await f.upload({ ...third.ticket, clientId: 'foreign' })).status).toBe(503);
  expect(f.requests).toHaveLength(0);
});

it.each([401, 403])(
  'keeps provider %i failures inside HTTP200 and leaves text bearer healthy',
  async (status) => {
    const f = await fixture((_request, response) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: 'private provider body' }));
    });
    const view = await f.configure();
    const catalog = await f.call(
      `/api/voice/catalog?providerRef=${ref}&bindingId=${view.providers[0]?.bindingId}`,
    );
    expect(catalog).toMatchObject({
      status: 200,
      result: { ok: false, error: { code: 'auth-failed' } },
    });
    const { ticket } = await f.begin();
    expect(await f.upload(ticket)).toMatchObject({
      status: 200,
      result: { ok: true, value: { phase: 'failed', error: { code: 'auth-failed' } } },
    });
    expect((await f.call('/api/snapshot')).status).toBe(200);
  },
);

it('preference-only committed CAS preserves captures; provider reload fences captures', async () => {
  const f = await fixture();
  await f.configure();
  const { ticket } = await f.begin();
  const view = await f.view();
  expect(
    (
      await f.call('/api/voice/settings', {
        expectedRevision: view.feature.configRevision,
        providerRef: ref,
        finishMode: 'review',
      })
    ).status,
  ).toBe(200);
  expect(f.unwrap(await f.result(ticket)).phase).toBe('awaiting-audio');
  const config = await f.service.host.configs.get({
    pluginId: 'pet.shared-voice',
    instanceId: 'default',
  });
  if (!config.ok) throw new Error('feature config');
  const saved = await f.service.host.configs.save(
    { pluginId: 'pet.shared-voice', instanceId: 'default' },
    { ...config.value.data, finishMode: 'send' },
    config.value.revision,
  );
  expect(saved.ok).toBe(true);
  expect(f.unwrap(await f.result(ticket)).phase).toBe('awaiting-audio');
  const provider = (await f.view()).providers[0];
  if (!provider) throw new Error('provider');
  expect(
    (
      await f.call('/api/voice/provider', {
        providerRef: ref,
        expectedRevision: provider.configRevision - 1,
        settings: provider.settings,
      })
    ).status,
  ).toBe(409);
  expect(f.unwrap(await f.result(ticket)).phase).toBe('awaiting-audio');
  await f.configure('xiaomi/mimo-v2.5-asr-2');
  expect(f.unwrap(await f.result(ticket)).phase).toBe('cancelled');
  expect(f.requests).toHaveLength(0);
});

it('ordinary feature/provider disable drains captures while same-Agent text remains available', async () => {
  const f = await fixture();
  await f.configure();
  const before = await f.service.runtime.snapshot();
  const first = await f.begin();
  expect(
    (await f.call('/api/plugins/pet.asr-magpie', { commandId: 'disable-asr', enabled: false }))
      .status,
  ).toBe(200);
  expect(f.unwrap(await f.result(first.ticket)).phase).toBe('cancelled');
  expect((await f.view()).providers[0]?.source).toBe('disabled');
  expect(
    (await f.call('/api/plugins/pet.asr-magpie', { commandId: 'enable-asr', enabled: true }))
      .status,
  ).toBe(200);
  await f.begin();
  expect(
    (await f.call('/api/plugins/pet.shared-voice', { commandId: 'disable-voice', enabled: false }))
      .status,
  ).toBe(200);
  expect((await f.view()).feature.source).toBe('disabled');
  expect((await f.view()).providers[0]?.bindingId).toBeNull();
  expect(
    (await f.call('/api/plugins/pet.shared-voice', { commandId: 'enable-voice', enabled: true }))
      .status,
  ).toBe(200);
  expect((await f.service.runtime.snapshot()).agent.id).toBe(before.agent.id);
  expect((await f.call('/api/snapshot')).status).toBe(200);
  expect(f.requests).toHaveLength(0);
});

it('persists independent ASR and TTS feature choices without calling a provider', async () => {
  const f = await fixture();
  const setEnabled = async (pluginId: string, enabled: boolean) => {
    f.unwrap(
      await f.call(`/api/plugins/${pluginId}`, { commandId: `${pluginId}-${enabled}`, enabled }),
    );
  };
  const speech = async () => f.unwrap(await f.call<SpeechView>('/api/speech'));

  await setEnabled(VOICE_FEATURE_PLUGIN_ID, false);
  expect((await f.view()).feature.source).toBe('disabled');
  expect((await speech()).feature.source).toBe('ready');
  const asrDisabled = await f.service.runtime.profile();
  expect(asrDisabled.data['disabledPlugins']).toContain(VOICE_FEATURE_PLUGIN_ID);
  expect(asrDisabled.data['disabledPlugins']).not.toContain(SPEECH_SERVICE_PLUGIN_ID);

  await setEnabled(SPEECH_SERVICE_PLUGIN_ID, false);
  expect((await speech()).feature.source).toBe('disabled');
  const bothDisabled = await f.service.runtime.profile();
  expect(bothDisabled.data['disabledPlugins']).toEqual(
    expect.arrayContaining([VOICE_FEATURE_PLUGIN_ID, SPEECH_SERVICE_PLUGIN_ID]),
  );

  await setEnabled(VOICE_FEATURE_PLUGIN_ID, true);
  expect((await f.view()).feature.source).toBe('ready');
  expect((await speech()).feature.source).toBe('disabled');
  const ttsDisabled = await f.service.runtime.profile();
  expect(ttsDisabled.data['disabledPlugins']).not.toContain(VOICE_FEATURE_PLUGIN_ID);
  expect(ttsDisabled.data['disabledPlugins']).toContain(SPEECH_SERVICE_PLUGIN_ID);
  expect(f.requests).toHaveLength(0);
});

it('rotates process-only credential CAS on target/auth change and preserves it for model-only saves', async () => {
  const f = await fixture();
  await f.configure('xiaomi/mimo-v2.5-asr', 'gateway-key');
  let provider = (await f.view()).providers[0];
  if (!provider) throw new Error('provider');
  expect(provider.reason).toBe('key-required');
  const key = 'voice-quoted-"canary\\\\-123456';
  const command = {
    providerRef: ref,
    expectedRevision: provider.configRevision,
    expectedCredentialVersion: provider.credential.version,
    value: key,
  };
  expect(
    (await f.call('/api/voice/credential', { ...command, expectedCredentialVersion: 'stale' }))
      .status,
  ).toBe(409);
  let view = f.unwrap(await f.call<VoiceView>('/api/voice/credential', command));
  provider = view.providers[0];
  if (!provider) throw new Error('provider');
  const version = provider.credential.version;
  expect(provider.credential).toMatchObject({ available: true, source: 'memory' });
  expect(JSON.stringify(view)).not.toContain(key);
  await f.configure('xiaomi/mimo-v2.5-asr-2', 'gateway-key');
  provider = (await f.view()).providers[0];
  expect(provider?.credential.version).toBe(version);
  const { ticket } = await f.begin();
  await f.upload(ticket);
  expect(f.requests[0]?.headers.authorization).toBe(`Bearer ${key}`);
  if (!provider) throw new Error('provider');
  view = f.unwrap(
    await f.call<VoiceView>('/api/voice/provider', {
      providerRef: ref,
      expectedRevision: provider.configRevision,
      settings: { ...provider.settings, baseUrl: `${f.baseUrl}/different` },
    }),
  );
  expect(view.providers[0]?.credential).toMatchObject({ available: false, source: 'none' });
  expect(view.providers[0]?.credential.version).not.toBe(version);
  expect((await f.call('/api/voice/credential', command)).status).toBe(409);
});

it('rejects decoded quoted/backslash provider secret echoes', async () => {
  const key = 'voice-quoted-"key\\\\-canary-123456';
  const f = await fixture((_request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ choices: [{ message: { content: key } }] }));
  });
  await f.configure('xiaomi/mimo-v2.5-asr', 'gateway-key');
  const provider = (await f.view()).providers[0];
  if (!provider) throw new Error('provider');
  f.unwrap(
    await f.call('/api/voice/credential', {
      providerRef: ref,
      expectedRevision: provider.configRevision,
      expectedCredentialVersion: provider.credential.version,
      value: key,
    }),
  );
  const { ticket } = await f.begin();
  expect(f.unwrap(await f.upload(ticket))).toMatchObject({
    phase: 'failed',
    outcome: null,
    error: { code: 'permission-denied' },
  });
});

it('cancels a full client ticket before another capture from the same client', async () => {
  const f = await fixture();
  await f.configure();
  const { input, ticket } = await f.begin();
  const transport = { baseUrl: f.service.url, token };
  const next = { ...input, captureId: 'capture-retry' };
  expect(await beginVoiceCapture(transport, next)).toMatchObject({
    ok: false,
    error: { code: 'conflict' },
  });

  const cancelled = await cancelVoiceCapture(transport, ticket);
  const first = f.unwrap(await f.result(ticket));
  const retried = await beginVoiceCapture(transport, next);
  expect({
    cancelled: cancelled.ok ? cancelled.value.phase : cancelled.error.code,
    previous: [first.phase, first.cleanup],
    retried: retried.ok ? retried.value.captureId : retried.error.code,
  }).toEqual({
    cancelled: 'cancelled',
    previous: ['cancelled', 'settled'],
    retried: next.captureId,
  });
  expect(f.requests).toHaveLength(0);
});

it('admits one racing upload, isolates cancellation from another client and awaits the real HTTP socket close', async () => {
  const started = deferred(),
    closed = deferred();
  let pending: ServerResponse | undefined;
  const f = await fixture((_request, response) => {
    if (!pending) {
      pending = response;
      response.once('close', () => closed.resolve());
      started.resolve();
    } else {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ choices: [{ message: { content: 'other client' } }] }));
    }
  });
  await f.configure();
  const first = await f.begin('client-a'),
    second = await f.begin('client-b');
  const running = f.upload(first.ticket);
  await started.promise;
  expect((await f.upload(first.ticket)).status).toBe(409);
  expect(f.unwrap(await f.result(first.ticket)).phase).toBe('transcribing');
  const cancel = f.call<VoiceCaptureResult>(
    `/api/voice/captures/${first.ticket.captureId}/cancel`,
    {
      clientId: first.ticket.clientId,
      agentId: first.ticket.agentId,
      serviceEpoch: first.ticket.serviceEpoch,
    },
  );
  expect(f.unwrap(await cancel)).toMatchObject({ phase: 'cancelled', cleanup: 'settled' });
  await closed.promise;
  expect(f.unwrap(await running).phase).toBe('cancelled');
  expect(f.unwrap(await f.upload(second.ticket))).toMatchObject({
    phase: 'final',
    outcome: { kind: 'final', text: 'other client' },
  });
  expect(f.requests).toHaveLength(2);
  expect((await f.view()).providers[0]?.readiness).toBe('configured');
});

it('fences selected-provider changes synchronously at commit and preserves a healthy binding when selected again', async () => {
  const f = await fixture(undefined, true);
  await f.configure();
  const { ticket } = await f.begin();
  const config = await f.service.host.configs.get({
    pluginId: 'pet.shared-voice',
    instanceId: 'default',
  });
  if (!config.ok) throw new Error('feature config');
  const saved = await f.service.host.configs.save(
    { pluginId: 'pet.shared-voice', instanceId: 'default' },
    { ...config.value.data, providerRef: 'pet.asr-alternative/magpie' },
    config.value.revision,
  );
  expect(saved.ok).toBe(true);
  expect(f.unwrap(await f.result(ticket)).phase).toBe('cancelled');
  const current = await f.view();
  f.unwrap(
    await f.call('/api/voice/settings', {
      expectedRevision: current.feature.configRevision,
      providerRef: ref,
      finishMode: 'send',
    }),
  );
  expect((await f.view()).providers[0]?.readiness).toBe('configured');
  expect(f.requests).toHaveLength(0);
});

it.each([
  [{ choices: [{ message: { content: '' } }] }, 'empty', undefined],
  [{ choices: [{ message: { reasoning_content: 'not transcription' } }] }, 'failed', 'asr-failed'],
  [{ choices: [{ message: { content: { text: 'wrong type' } } }] }, 'failed', 'asr-failed'],
  [
    { choices: [{ message: { content: 'words', tool_calls: [{ name: 'tool' }] } }] },
    'failed',
    'asr-failed',
  ],
  [
    { choices: [{ message: { content: 'partial' }, finish_reason: 'length' }] },
    'failed',
    'asr-failed',
  ],
  [{ choices: [{ message: { content: '字'.repeat(8001) } }] }, 'failed', 'quota-exceeded'],
])('decodes only complete bounded final content (case %#)', async (body, phase, code) => {
  const f = await fixture((_request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(body));
  });
  await f.configure();
  const { ticket } = await f.begin();
  const result = f.unwrap(await f.upload(ticket));
  expect(result.phase).toBe(phase);
  expect(result.error?.code).toBe(code);
  expect((await f.service.runtime.snapshot()).messages).toHaveLength(0);
});
