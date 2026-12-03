import { mkdtemp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  SPEECH_SERVICE_PLUGIN_ID,
  SPEECH_TTS_PLUGIN_ID,
  SPEECH_TTS_PROVIDER,
  SPEECH_PLAN_TIMEOUT_MS,
  SPEECH_ATTACH_TIMEOUT_MS,
  SPEECH_NEXT_SEGMENT_GRACE_MS,
  VOICE_CONNECTION_TEST_TIMEOUT_MS,
  type Result,
  type CompanionMessage,
  type CompanionInputOrigin,
  type CompanionMaterialRef,
  type SpeechBegin,
  type SpeechSegmentKey,
} from '@pet/contracts';
import {
  beginSpeechUtterance,
  cancelSpeechUtterance,
  consumeSpeechAudio,
  getSpeech,
  getSpeechCatalog,
  getSpeechUtterance,
  reserveSpeechSegment,
  saveSpeechProvider,
  testTtsConnection,
  writeSpeechCredential,
} from '@pet/text-client/protocol';
import { createCompanionService, type CompanionService } from './service.js';
import { createAuthorizedSpeechTransport, SPEECH_TTS_USER_AGENT } from './speech-client.js';
import { SpeechController } from './speech-controller.js';
import type { SharedSpeechPorts, SpeechSynthesisOperation } from '@pet/companion-runtime';

interface Peer {
  baseUrl: string;
  snapshot: {
    requestCount: number;
    catalogCount: number;
    rejectedCount: number;
    openSockets: number;
    pendingHandlers: number;
    requests: Array<{ textSha256: string; pcmBytesWritten: number }>;
  };
  firstRequest: Promise<unknown>;
  beforeTerminal: Promise<unknown>;
  firstResponseAborted: Promise<unknown>;
  releaseTerminal(): void;
  close(): Promise<unknown>;
}
const fixtureUrl = new URL(
  '../../../qa/fixtures/companion-speech-output/controlled-magpie.mjs',
  import.meta.url,
).href;
const fixtures = (await import(/* @vite-ignore */ fixtureUrl)) as {
  startControlledSpeechMagpie(input: Record<string, unknown>): Promise<Peer>;
};
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanups.splice(0).reverse()) await close();
});
const unwrap = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
};
const deferred = () => {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
async function setup(options: Record<string, unknown> = {}) {
  const peer = await fixtures.startControlledSpeechMagpie({
    expectedUserAgent: SPEECH_TTS_USER_AGENT,
    expectedAuthorization: 'Bearer magpie-dsh-pet',
    voice: 'Mia',
    frames: 9600,
    pcmChunkBytes: 4801,
    ...options,
  });
  const directory = await mkdtemp(path.join(tmpdir(), 'companion-speech-test-'));
  const service: { current?: CompanionService } = {};
  cleanups.push(async () => {
    if (
      path.dirname(directory) !== tmpdir() ||
      !path.basename(directory).startsWith('companion-speech-test-')
    )
      throw new Error('Unexpected speech fixture root');
    try {
      await service.current?.close();
    } finally {
      await peer.close();
      await rm(directory, { recursive: true });
    }
  });
  service.current = await createCompanionService({
    dataDirectory: directory,
    token: 'controlled-speech-service-token-123456',
  });
  const active = service.current;
  const transport = { baseUrl: active.url, token: 'controlled-speech-service-token-123456' };
  const configure = async (
    modelRef = 'xiaomi/mimo-v2.5-tts',
    authMode: 'local-client-id' | 'gateway-key' = 'local-client-id',
  ) => {
    const view = unwrap(await getSpeech(transport));
    const provider = view.providers[0];
    if (!provider) throw new Error('No speech provider');
    return unwrap(
      await saveSpeechProvider(transport, {
        providerRef: SPEECH_TTS_PROVIDER,
        expectedRevision: provider.configRevision,
        settings: {
          baseUrl: peer.baseUrl,
          modelRef,
          authMode,
          protocol: 'mimo-native-pcm16-sse',
          voice: 'Mia',
        },
      }),
    );
  };
  let number = 0;
  const prepare = async (
    text = ' 正式回复🌳。\r\n保留空白。 ',
    clientId = 'speech-client',
    metadata: Pick<CompanionMessage, 'audience' | 'origins' | 'content' | 'materials'> & {
      inputId?: string;
    } = {},
  ): Promise<SpeechBegin> => {
    const before = await active.runtime.snapshot();
    const message = await active.runtime.state('appendMessage', {
      ...metadata,
      id: `tts-message-${++number}`,
      role: 'assistant',
      text,
    });
    const events = await active.runtime.state('events', {
      after: before.cursor,
      epoch: before.epoch,
      scope: { kind: 'management' },
    });
    const event = events.events.find(
      (event) => event.kind === 'message' && event.data['messageId'] === message.id,
    );
    const view = unwrap(await getSpeech(transport));
    const provider = view.providers[0];
    if (!event || !provider?.bindingId) throw new Error('No canonical event/provider binding');
    const input: SpeechBegin = {
      utteranceId: `utterance-${number}`,
      clientId,
      agentId: before.agent.id,
      serviceEpoch: before.epoch,
      messageId: message.id,
      eventSequence: event.sequence,
      expectedFeatureRevision: view.feature.configRevision,
      volume: 85,
      providerRef: SPEECH_TTS_PROVIDER,
      bindingId: provider.bindingId,
    };
    return input;
  };
  const begin = async (text = ' 正式回复🌳。\r\n保留空白。 ', clientId = 'speech-client') => {
    const input = await prepare(text, clientId);
    return { input, receipt: unwrap(await beginSpeechUtterance(transport, input)) };
  };
  const document = async (
    text: string,
    inputOrigin?: CompanionInputOrigin,
  ): Promise<Pick<CompanionMessage, 'audience' | 'origins' | 'content' | 'materials'>> => {
    const origin: CompanionInputOrigin = inputOrigin ?? {
      kind: 'owner',
      inputId: `doc-input-${++number}`,
      principalId: 'owner',
      audience: { kind: 'owner-private' },
      route: { kind: 'owner-private' },
      policyRevision: 0,
    };
    if (!origin.inputId) throw new Error('Fixture requires a real input');
    await active.runtime.state('createInput', {
      id: origin.inputId,
      commandId: `command-${origin.inputId}`,
      origin,
      evidence: {},
      materialIds: [],
    });
    await active.runtime.state('commitInput', { id: origin.inputId, text: 'Fixture question' });
    const material: CompanionMaterialRef = {
      id: `document-${origin.inputId}`,
      kind: 'text',
      name: 'complete.txt',
      mediaType: 'text/plain',
      sizeBytes: Buffer.byteLength(text),
      sha256: createHash('sha256').update(text).digest('hex'),
      durationMs: null,
      audience: origin.audience,
      originInputIds: [origin.inputId],
    };
    await active.runtime.state('putMaterial', {
      id: material.id,
      inputId: origin.inputId,
      observationId: null,
      audience: origin.audience,
      phase: 'ready',
      reference: material,
      storageKey: `materials/${material.id}`,
      cleanup: 'settled',
      error: null,
    });
    return {
      audience: origin.audience,
      origins: [origin],
      materials: [material],
      content: { kind: 'text-document', material },
    };
  };
  const reserve = async (
    receipt: Awaited<ReturnType<typeof begin>>['receipt'],
    segmentIndex = 0,
  ): Promise<SpeechSegmentKey> => {
    const key = {
      utteranceId: receipt.utteranceId,
      clientId: receipt.clientId,
      agentId: receipt.agentId,
      serviceEpoch: receipt.serviceEpoch,
      utteranceBindingId: receipt.utteranceBindingId,
      segmentIndex,
      requestId: `${receipt.utteranceId}-part-${segmentIndex}`,
    };
    unwrap(await reserveSpeechSegment(transport, key));
    return key;
  };
  return { peer, service: active, transport, configure, begin, prepare, document, reserve };
}

it('tests the saved TTS model over native streaming and requires valid, nonempty audio', async () => {
  const text = 'Hello, this is a voice test.';
  const f = await setup({ expectedText: text, responseModes: ['stop', 'zero-audio', 'auth'] });
  const saved = await f.configure();
  const bindingId = saved.providers[0]?.bindingId;
  if (!bindingId) throw new Error('No saved TTS binding');
  const input = {
    providerRef: SPEECH_TTS_PROVIDER,
    bindingId,
    expectedFeatureRevision: saved.feature.configRevision,
  };
  const before = await f.service.runtime.snapshot();
  const baselineTasks = f.service.host.tasks.diagnostics().pendingWork;
  const baselineLeases = f.service.host.permissions.diagnostics().leases;
  expect(unwrap(await testTtsConnection(f.transport, input)).connectionCheck).toEqual({
    providerRef: SPEECH_TTS_PROVIDER,
    bindingId,
    featureRevision: saved.feature.configRevision,
    status: 'passed',
    error: null,
  });
  expect(f.peer.snapshot.requests[0]).toMatchObject({
    textSha256: createHash('sha256').update(text).digest('hex'),
    pcmBytesWritten: 19200,
  });
  expect(unwrap(await getSpeech(f.transport)).connectionCheck).toBeUndefined();
  expect(unwrap(await testTtsConnection(f.transport, input)).connectionCheck).toMatchObject({
    status: 'failed',
    error: { code: 'audio-format' },
  });
  expect(unwrap(await testTtsConnection(f.transport, input)).connectionCheck).toMatchObject({
    status: 'failed',
    error: { code: 'auth-failed' },
  });
  const replacement = await f.configure('');
  expect(replacement.providers[0]?.bindingId).not.toBe(bindingId);
  expect(await testTtsConnection(f.transport, input)).toMatchObject({
    ok: false,
    error: { code: 'conflict' },
  });
  expect(f.peer.snapshot.requestCount).toBe(3);
  expect(f.peer.snapshot.catalogCount).toBe(0);
  expect(f.peer.snapshot.rejectedCount).toBe(0);
  expect((await f.service.runtime.snapshot()).messages).toEqual(before.messages);
  expect(f.service.host.tasks.diagnostics().pendingWork).toBe(baselineTasks);
  expect(f.service.host.permissions.diagnostics().leases).toBe(baselineLeases);
}, 15000);

it.each(['stalled gateway', 'delayed provider cleanup'] as const)(
  'returns a TTS connection timeout for %s while tracking cleanup',
  async (scenario) => {
    const text = 'Hello, this is a voice test.';
    const f = await setup({ expectedText: text, holdTerminal: true });
    const cleaning = deferred();
    const release = deferred();
    if (scenario === 'delayed provider cleanup') {
      const actual = f.service.speech.providers.portsFor.bind(f.service.speech.providers);
      vi.spyOn(f.service.speech.providers, 'portsFor').mockImplementation((context) => {
        const ports = actual(context);
        return {
          ...ports,
          bind: (provider) =>
            ports.bind({
              ...provider,
              async synthesize(input, signal) {
                try {
                  return await provider.synthesize(input, signal);
                } finally {
                  cleaning.resolve();
                  await release.promise;
                }
              },
            }),
        };
      });
    }
    const saved = await f.configure();
    const bindingId = saved.providers[0]?.bindingId;
    if (!bindingId) throw new Error('No saved TTS binding');
    const baselineTasks = f.service.host.tasks.diagnostics().pendingWork;
    const baselineLeases = f.service.host.permissions.diagnostics().leases;
    const deadline = new AbortController();
    const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
    const budget = vi
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation((ms) =>
        ms === VOICE_CONNECTION_TEST_TIMEOUT_MS ? deadline.signal : originalTimeout(ms),
      );
    let reply: Awaited<ReturnType<typeof testTtsConnection>> | undefined;
    const pending = testTtsConnection(f.transport, {
      providerRef: SPEECH_TTS_PROVIDER,
      bindingId,
      expectedFeatureRevision: saved.feature.configRevision,
    }).then((result) => (reply = result));
    try {
      await f.peer.beforeTerminal;
      expect(budget).toHaveBeenCalledWith(45_000);
      expect(f.service.host.permissions.diagnostics().leases).toBeGreaterThan(baselineLeases);
      deadline.abort(new DOMException('Fixture deadline', 'TimeoutError'));
      await f.peer.firstResponseAborted;
      if (scenario === 'delayed provider cleanup') await cleaning.promise;
      await vi.waitFor(() => expect(reply).toBeDefined(), { timeout: 1500 });
      expect(unwrap(await pending).connectionCheck).toMatchObject({
        providerRef: SPEECH_TTS_PROVIDER,
        bindingId,
        featureRevision: saved.feature.configRevision,
        status: 'failed',
        error: { code: 'timeout' },
      });
      if (scenario === 'delayed provider cleanup') {
        expect(f.service.host.tasks.diagnostics().pendingWork).toBeGreaterThan(baselineTasks);
        // Aborting the task revokes its authority while the provider still cleans up.
        expect(f.service.host.permissions.diagnostics().leases).toBe(baselineLeases);
      }
    } finally {
      deadline.abort();
      f.peer.releaseTerminal();
      release.resolve();
      await pending;
    }
    await vi.waitFor(() => {
      expect(f.service.host.tasks.diagnostics().pendingWork).toBe(baselineTasks);
      expect(f.service.host.permissions.diagnostics().leases).toBe(baselineLeases);
      expect(f.peer.snapshot.pendingHandlers).toBe(0);
    });
    expect(f.peer.snapshot.requestCount).toBe(1);
    expect(unwrap(await getSpeech(f.transport)).connectionCheck).toBeUndefined();
  },
  15000,
);

it.each(['plan', 'attach', 'next-segment'] as const)(
  'releases orphan %s native lifetime tasks and both leases without a status/cancel request',
  async (stage) => {
    const f = await setup({ frames: 4, pcmChunkBytes: 8, fragments: [65536] });
    await f.configure();
    const baselineTasks = f.service.host.tasks.diagnostics().pendingWork;
    const baselineLeases = f.service.host.permissions.diagnostics().leases;
    const budget =
      stage === 'plan'
        ? SPEECH_PLAN_TIMEOUT_MS
        : stage === 'attach'
          ? SPEECH_ATTACH_TIMEOUT_MS
          : SPEECH_NEXT_SEGMENT_GRACE_MS + 1;
    const originalTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, ms, ...args) =>
      originalTimeout(callback, ms === budget ? 500 : ms, ...args),
    );
    const { receipt } = await f.begin(
      stage === 'next-segment' ? '甲'.repeat(4000) + '乙'.repeat(2000) : 'orphan',
    );
    if (stage !== 'plan') {
      const key = await f.reserve(receipt);
      if (stage === 'next-segment')
        unwrap(
          await consumeSpeechAudio(f.transport, key, receipt, async (_header, audio) => {
            for await (const chunk of audio) expect(chunk.length).toBeGreaterThan(0);
          }),
        );
    }
    expect(f.service.host.tasks.diagnostics().pendingWork).toBeGreaterThan(baselineTasks);
    expect(f.service.host.permissions.diagnostics().leases).toBe(baselineLeases + 2);
    // These diagnostics do not call the feature, so only its actual watchdog/settled notification can release authority.
    await vi.waitFor(
      () => {
        expect(f.service.host.tasks.diagnostics().pendingWork).toBe(baselineTasks);
        expect(f.service.host.permissions.diagnostics().leases).toBe(baselineLeases);
      },
      { timeout: 4000, interval: 20 },
    );
    expect(f.peer.snapshot.requestCount).toBe(stage === 'next-segment' ? 1 : 0);
  },
  20000,
);

it('late old terminal callbacks cannot release a replacement logical lifetime', async () => {
  const callbacks: SharedSpeechPorts['settled'][] = [];
  const original = SpeechController.prototype.featurePorts;
  vi.spyOn(SpeechController.prototype, 'featurePorts').mockImplementation(function (
    this: SpeechController,
    context,
  ) {
    const ports = original.call(this, context);
    callbacks.push(ports.settled);
    return ports;
  });
  const f = await setup();
  await f.configure();
  const { input, receipt: oldReceipt } = await f.begin();
  await f.service.host.setEnabled(SPEECH_SERVICE_PLUGIN_ID, false);
  await f.service.host.setEnabled(SPEECH_SERVICE_PLUGIN_ID, true);
  const view = unwrap(await getSpeech(f.transport));
  const bindingId = view.providers[0]?.bindingId;
  if (!bindingId) throw new Error('No replacement binding');
  const currentReceipt = unwrap(
    await beginSpeechUtterance(f.transport, {
      ...input,
      bindingId,
      expectedFeatureRevision: view.feature.configRevision,
    }),
  );
  expect(currentReceipt.utteranceBindingId).not.toBe(oldReceipt.utteranceBindingId);
  const pending = f.service.host.tasks.diagnostics().pendingWork;
  const leases = f.service.host.permissions.diagnostics().leases;
  for (const callback of callbacks) callback(oldReceipt);
  await Promise.resolve();
  await Promise.resolve();
  expect(f.service.host.tasks.diagnostics().pendingWork).toBe(pending);
  expect(f.service.host.permissions.diagnostics().leases).toBe(leases);
  unwrap(await cancelSpeechUtterance(f.transport, currentReceipt));
}, 20000);

it('retains verified native produced progress ahead of a gated HTTP consumer on partial failure', async () => {
  const f = await setup({
    mode: 'length',
    holdTerminal: true,
    frames: 9600,
    pcmChunkBytes: 4800,
    fragments: [65536],
  });
  await f.configure();
  const original = f.service.speech.providers.synthesize.bind(f.service.speech.providers);
  let operation: SpeechSynthesisOperation | undefined;
  vi.spyOn(f.service.speech.providers, 'synthesize').mockImplementation(async (...args) => {
    const value = await original(...args);
    operation = value;
    return value;
  });
  const { receipt } = await f.begin();
  const key = await f.reserve(receipt);
  const first = deferred(),
    release = deferred();
  const work = f.service.speech
    .audio(key, new AbortController().signal, async (consumer) => {
      let blocked = false;
      for await (const chunk of consumer.audio) {
        expect(chunk.length).toBeGreaterThan(0);
        if (!blocked) {
          blocked = true;
          first.resolve();
          await release.promise;
        }
      }
    })
    .then(
      () => null,
      (error: unknown) => error,
    );
  try {
    await first.promise;
    await f.peer.beforeTerminal;
    await vi.waitFor(async () => {
      const status = unwrap(await getSpeechUtterance(f.transport, receipt));
      expect(status.currentSegment?.producedFrames).toBe(9600);
      expect(status.currentSegment?.drainedFrames).toBe(2400);
    });
    f.peer.releaseTerminal();
    if (!operation) throw new Error('No owned synthesis operation');
    await operation.settled;
    release.resolve();
    // The immediate transport failure is generic; the verified native reason is read below.
    expect(await work).toMatchObject({ error: { code: 'unavailable' } });
    const status = unwrap(await getSpeechUtterance(f.transport, receipt));
    expect(status).toMatchObject({
      outcome: 'failed',
      cleanup: 'settled',
      reason: 'partial-output',
      currentSegment: {
        producedFrames: 9600,
        drainedFrames: 2400,
        terminal: {
          outcome: 'failed',
          finishReason: 'length',
          producedBytes: 19200,
          drainedBytes: 4800,
        },
      },
    });
    expect(f.peer.snapshot.requestCount).toBe(1);
  } finally {
    f.peer.releaseTerminal();
    release.resolve();
    await work;
  }
}, 20000);

it('keeps TTS key CAS and full-path target ownership independent without leaking credentials', async () => {
  const secret = 'synthetic-tts-only-key-"quoted"-\\value';
  const f = await setup({
    expectedAuthorization: `Bearer ${secret}`,
    frames: 4,
    fragments: [65536],
  });
  const configured = await f.configure('xiaomi/mimo-v2.5-tts', 'gateway-key');
  const before = configured.providers[0];
  if (!before) throw new Error('No TTS provider');
  expect(before.credential.available).toBe(false);
  const command = {
    providerRef: before.providerRef,
    expectedRevision: before.configRevision,
    expectedCredentialVersion: before.credential.version,
    value: secret,
  };
  const saved = unwrap(await writeSpeechCredential(f.transport, command));
  const provider = saved.providers[0];
  if (!provider) throw new Error('No saved TTS provider');
  expect(provider.credential.available).toBe(true);
  expect(provider.credential.version).not.toBe(before.credential.version);
  expect((await writeSpeechCredential(f.transport, command)).ok).toBe(false);
  expect(JSON.stringify(saved)).not.toContain(secret);
  expect(f.peer.snapshot.requestCount).toBe(0);
  const { receipt } = await f.begin();
  const key = await f.reserve(receipt);
  unwrap(
    await consumeSpeechAudio(f.transport, key, receipt, async (_header, audio) => {
      for await (const chunk of audio) expect(chunk.length).toBeGreaterThan(0);
    }),
  );
  expect(f.peer.snapshot.requestCount).toBe(1);
  const current = unwrap(await getSpeech(f.transport)).providers[0];
  if (!current) throw new Error('No current provider');
  const retargeted = unwrap(
    await saveSpeechProvider(f.transport, {
      providerRef: current.providerRef,
      expectedRevision: current.configRevision,
      settings: { ...current.settings, baseUrl: `${f.peer.baseUrl}/alternate` },
    }),
  );
  expect(retargeted.providers[0]?.credential.available).toBe(false);
  expect(retargeted.providers[0]?.credential.version).not.toBe(current.credential.version);
  expect(JSON.stringify(await f.service.runtime.snapshot())).not.toContain(secret);
}, 20000);

it('scopes remote bindings to real service-feature generations and rejects stale metadata without inference', async () => {
  const f = await setup({ frames: 4, fragments: [65536] });
  await f.configure();
  const { input } = await f.begin();
  const old = unwrap(await getSpeech(f.transport));
  await f.service.host.setEnabled(SPEECH_SERVICE_PLUGIN_ID, false);
  const disabled = unwrap(await getSpeech(f.transport));
  expect(disabled.feature.source).toBe('disabled');
  expect(f.service.host.isEnabled(SPEECH_TTS_PLUGIN_ID)).toBe(true);
  await f.service.host.setEnabled(SPEECH_SERVICE_PLUGIN_ID, true);
  const enabled = unwrap(await getSpeech(f.transport));
  expect(enabled.feature.configRevision).toBe(old.feature.configRevision);
  expect(enabled.providers[0]?.bindingId).not.toBe(old.providers[0]?.bindingId);
  expect(
    (await beginSpeechUtterance(f.transport, { ...input, utteranceId: 'stale-feature' })).ok,
  ).toBe(false);
  expect(f.peer.snapshot.requestCount).toBe(0);
}, 20000);

it('provider policy withdrawal aborts and joins the owned native socket without stopping text', async () => {
  const f = await setup({ holdFirst: true });
  await f.configure();
  const { receipt } = await f.begin();
  const key = await f.reserve(receipt);
  const before = await f.service.runtime.snapshot();
  const download = consumeSpeechAudio(f.transport, key, receipt, async (_header, audio) => {
    for await (const chunk of audio) expect(chunk.byteLength).toBeGreaterThan(0);
  });
  await f.peer.firstRequest;
  f.service.host.permissionControl.setPreset(
    { pluginId: SPEECH_TTS_PLUGIN_ID, instanceId: 'default' },
    'deny',
  );
  expect((await download).ok).toBe(false);
  await f.peer.firstResponseAborted;
  expect((await f.service.runtime.snapshot()).agent.id).toBe(before.agent.id);
  expect(unwrap(await getSpeech(f.transport)).providers[0]?.source).toBe('unavailable');
}, 20000);

it('configures actual independent service sources without inference and excludes design/ASR', async () => {
  const f = await setup();
  expect(f.peer.snapshot.requestCount).toBe(0);
  const view = await f.configure('');
  expect(view.feature.sourcePluginId).toBe(SPEECH_SERVICE_PLUGIN_ID);
  expect(view.feature.source).toBe('ready');
  expect(f.service.host.isEnabled(SPEECH_TTS_PLUGIN_ID)).toBe(true);
  expect(f.peer.snapshot.requestCount).toBe(0);
  const provider = view.providers[0];
  if (!provider?.bindingId) throw new Error('No catalog binding');
  const catalog = unwrap(
    await getSpeechCatalog(f.transport, {
      providerRef: provider.providerRef,
      bindingId: provider.bindingId,
    }),
  );
  expect(catalog.candidates.find((p) => p.modelRef === 'xiaomi/mimo-v2.5-tts')?.selectable).toBe(
    true,
  );
  expect(catalog.candidates.filter((p) => p.selectable)).toHaveLength(1);
  expect(catalog.candidates.every((p) => !p.modelRef.includes('asr'))).toBe(true);
  expect(f.peer.snapshot.catalogCount).toBe(1);
  expect(f.peer.snapshot.requestCount).toBe(0);
}, 20000);

it.each(['native models', '404', 'credential echo'] as const)(
  'reads TTS candidates from Magpie with %s',
  async (scenario) => {
    const f = await setup();
    const provider = (await f.configure('')).providers[0];
    if (!provider?.bindingId) throw new Error('No catalog binding');
    const realFetch = globalThis.fetch;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      if (input === `${f.peer.baseUrl}/models?kind=all`)
        return Promise.resolve(Response.json({ data: [{ id: 'xiaomi/mimo-v2.6-flash' }] }));
      if (input === `${f.peer.baseUrl}/magpie/native/xiaomi/v1/models`) {
        if (scenario === '404') return Promise.resolve(new Response(null, { status: 404 }));
        const authorization = new Headers(init?.headers).get('Authorization');
        return Promise.resolve(
          Response.json({
            data: [
              { id: 'mimo-v2.5-asr' },
              {
                id: 'mimo-v2.5-tts',
                ...(scenario === 'credential echo' ? { display_name: authorization } : {}),
              },
              { id: 'xiaomi/mimo-v2.5-tts' },
            ],
          }),
        );
      }
      return realFetch(input, init);
    });
    const catalog = unwrap(
      await getSpeechCatalog(f.transport, {
        providerRef: provider.providerRef,
        bindingId: provider.bindingId,
      }),
    );
    expect(catalog.candidates).toEqual(
      scenario === 'native models'
        ? [
            expect.objectContaining({
              modelRef: 'xiaomi/mimo-v2.5-tts',
              selectable: true,
              protocol: 'mimo-native-pcm16-sse',
            }),
          ]
        : [],
    );
    expect(fetch).toHaveBeenCalledWith(
      `${f.peer.baseUrl}/magpie/native/xiaomi/v1/models`,
      expect.objectContaining({
        method: 'GET',
        redirect: 'error',
        headers: expect.objectContaining({ Authorization: 'Bearer magpie-dsh-pet' }),
      }),
    );
  },
);

it('aborts and releases the native TTS catalog reader when the transport closes', async () => {
  const f = await setup();
  const started = deferred();
  let body: ReadableStream<Uint8Array> | undefined;
  let nativeSignal: AbortSignal | undefined;
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    if (input === `${f.peer.baseUrl}/models?kind=all`)
      return Promise.resolve(Response.json({ data: [{ id: 'xiaomi/mimo-v2.6-flash' }] }));
    if (input !== `${f.peer.baseUrl}/magpie/native/xiaomi/v1/models`) return realFetch(input, init);
    const signal = init?.signal;
    if (!signal) throw new Error('Expected catalog abort signal');
    nativeSignal = signal;
    body = new ReadableStream(
      {
        start(controller) {
          signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        },
        pull() {
          if (body?.locked) started.resolve();
        },
      },
      { highWaterMark: 0 },
    );
    return Promise.resolve(new Response(body, { headers: { 'content-type': 'application/json' } }));
  });
  const transport = createAuthorizedSpeechTransport(
    f.service.host,
    SPEECH_TTS_PLUGIN_ID,
    {
      baseUrl: f.peer.baseUrl,
      modelRef: '',
      authMode: 'local-client-id',
      protocol: 'mimo-native-pcm16-sse',
      voice: 'Mia',
    },
    'magpie-dsh-pet',
  );
  const result = expect(transport.catalog(new AbortController().signal)).rejects.toMatchObject({
    error: { code: 'cancelled' },
  });
  try {
    await started.promise;
    expect(body?.locked).toBe(true);
  } finally {
    await transport.close();
  }
  await result;
  expect(nativeSignal?.aborted).toBe(true);
  expect(body?.locked).toBe(false);
});

it('streams owned TaskMediaPeer PCM before native completion and publishes terminal before HTTP EOF', async () => {
  const text = ' 正式回复🌳。\r\n保留空白。 ';
  const f = await setup({ holdTerminal: true, expectedText: text });
  await f.configure();
  await f.service.host.setEnabled('pet.shared-voice', false);
  await f.service.host.setEnabled('pet.asr-magpie', false);
  const { input, receipt } = await f.begin(text);
  const key = await f.reserve(receipt);
  expect(f.peer.snapshot.requestCount).toBe(0);
  const first = deferred();
  let bytes = 0;
  const download = consumeSpeechAudio(f.transport, key, receipt, async (_header, audio) => {
    for await (const chunk of audio) {
      bytes += chunk.byteLength;
      first.resolve();
    }
  });
  await first.promise;
  const during = unwrap(await getSpeechUtterance(f.transport, receipt));
  expect(during.currentSegment?.nativeSettled).toBe(false);
  expect(during.outcome).toBe('pending');
  f.peer.releaseTerminal();
  const consumed = unwrap(await download);
  expect(consumed.receivedBytes).toBe(19200);
  expect(bytes).toBe(19200);
  const status = unwrap(await getSpeechUtterance(f.transport, receipt));
  expect(status).toMatchObject({
    outcome: 'completed',
    cleanup: 'settled',
    deliveredThrough: 0,
    currentSegment: {
      terminal: {
        outcome: 'completed',
        finishReason: 'stop',
        nativeSettled: true,
        producedFrames: 9600,
        drainedFrames: 9600,
        transportCleanup: 'settled',
      },
    },
  });
  expect(f.peer.snapshot.requestCount).toBe(1);
  expect((await consumeSpeechAudio(f.transport, key, receipt, async () => {})).ok).toBe(false);
  expect(unwrap(await beginSpeechUtterance(f.transport, input))).toEqual(receipt);
  expect(f.peer.snapshot.requestCount).toBe(1);
}, 20000);

const avatarScriptProse = [
  '【注意】Check Promise<happy> and <section>. `【跳跃】<开心>`',
  '~~~',
  '【点头】<开心>',
  '~~~',
].join('\r\n');

it.each([
  { script: '【打招呼】你好<委屈>', text: '你好' },
  {
    script: `${avatarScriptProse}\r\n【跳跃、点头】你好<开心>！ `,
    text: `${avatarScriptProse}\r\n你好！ `,
  },
])(
  'synthesizes only the spoken text and keeps the original avatar script in history',
  async ({ script, text }) => {
    const f = await setup({ expectedText: text });
    await f.configure();
    const { input, receipt } = await f.begin(script);
    const key = await f.reserve(receipt);
    unwrap(
      await consumeSpeechAudio(f.transport, key, receipt, async (_header, audio) => {
        for await (const chunk of audio) expect(chunk.byteLength).toBeGreaterThan(0);
      }),
    );
    expect(f.peer.snapshot.requests.map((request) => request.textSha256)).toEqual([
      createHash('sha256').update(text).digest('hex'),
    ]);
    expect(
      await f.service.runtime.state('getMessage', {
        id: input.messageId,
        eventSequence: input.eventSequence,
      }),
    ).toMatchObject({ text: script });
  },
);

it('strips the avatar aliases captured for the owner input before speaking its reply', async () => {
  const text = '你好';
  const script = '【计个拍】你好<鱼鱼乐>';
  const f = await setup({ expectedText: text });
  await f.configure();
  const owner = await f.service.runtime.message({
    commandId: 'speech-custom-avatar',
    text: '试试形象动作',
    avatarVocab: { actions: ['计个拍'], expressions: ['鱼鱼乐'] },
  });
  if (!owner.messageId) throw new Error('Missing owner input');
  const input = await f.prepare(script, 'speech-client', { inputId: owner.messageId });
  const receipt = unwrap(await beginSpeechUtterance(f.transport, input));
  const key = await f.reserve(receipt);
  unwrap(
    await consumeSpeechAudio(f.transport, key, receipt, async (_header, audio) => {
      for await (const chunk of audio) expect(chunk.byteLength).toBeGreaterThan(0);
    }),
  );
  expect(f.peer.snapshot.requests.map((request) => request.textSha256)).toEqual([
    createHash('sha256').update(text).digest('hex'),
  ]);
  expect(
    await f.service.runtime.state('getMessage', {
      id: input.messageId,
      eventSequence: input.eventSequence,
    }),
  ).toMatchObject({ inputId: owner.messageId, text: script });
});

it('streams more than the old whole-buffer cap without a new native attempt', async () => {
  const f = await setup({ frames: 1_100_003, pcmChunkBytes: 8193, fragments: [65536] });
  await f.configure();
  const { receipt } = await f.begin();
  const key = await f.reserve(receipt);
  let max = 0;
  const read = unwrap(
    await consumeSpeechAudio(f.transport, key, receipt, async (_header, audio) => {
      for await (const chunk of audio) max = Math.max(max, chunk.byteLength);
    }),
  );
  expect(read.receivedBytes).toBe(2_200_006);
  expect(max).toBeLessThanOrEqual(256 * 1024);
  expect(
    unwrap(await getSpeechUtterance(f.transport, receipt)).currentSegment?.terminal?.outcome,
  ).toBe('completed');
  expect(f.peer.snapshot.requestCount).toBe(1);
}, 20000);

it('delivers all canonical long reply slices in order with cumulative audio above the old cap', async () => {
  const f = await setup({ frames: 400_003, pcmChunkBytes: 8193, fragments: [65536] });
  await f.configure();
  const sourceParts = ['甲'.repeat(2000) + '。', '乙'.repeat(2000) + '。', '尾'.repeat(2000)];
  const { receipt } = await f.begin(sourceParts.join(''));
  expect(receipt.segmentCount).toBe(3);
  let bytes = 0;
  for (let index = 0; index < receipt.segmentCount; index++) {
    const key = await f.reserve(receipt, index);
    const part = unwrap(
      await consumeSpeechAudio(f.transport, key, receipt, async (_header, audio) => {
        for await (const chunk of audio) expect(chunk.byteLength).toBeGreaterThan(0);
      }),
    );
    bytes += part.receivedBytes;
    const status = unwrap(await getSpeechUtterance(f.transport, receipt));
    expect(status.deliveredThrough).toBe(index);
    expect(status.outcome).toBe(index === 2 ? 'completed' : 'pending');
  }
  expect(bytes).toBe(2_400_018);
  expect(f.peer.snapshot.requestCount).toBe(3);
  expect(f.peer.snapshot.requests.map((request) => request.textSha256)).toEqual(
    sourceParts.map((text) => createHash('sha256').update(text).digest('hex')),
  );
}, 20000);

it('preserves canonical long reply segments and whole cancellation prevents the next model call', async () => {
  const f = await setup({ frames: 4, fragments: [65536] });
  await f.configure();
  const text = '开'.repeat(2000) + '。' + '中'.repeat(2000) + '。' + '尾'.repeat(2000);
  const { receipt } = await f.begin(text);
  expect(receipt.segmentCount).toBeGreaterThan(1);
  const first = await f.reserve(receipt);
  unwrap(
    await consumeSpeechAudio(f.transport, first, receipt, async (_header, audio) => {
      for await (const chunk of audio) expect(chunk.length).toBeGreaterThan(0);
    }),
  );
  await f.reserve(receipt, 1);
  expect(unwrap(await cancelSpeechUtterance(f.transport, receipt))).toMatchObject({
    outcome: 'cancelled',
    cleanup: 'settled',
    deliveredThrough: 0,
  });
  expect(
    (
      await reserveSpeechSegment(f.transport, {
        ...first,
        segmentIndex: 2,
        requestId: 'future-part',
      })
    ).ok,
  ).toBe(false);
  expect(f.peer.snapshot.requestCount).toBe(1);
}, 20000);

it.each([
  'length',
  'content-filter',
  'eof',
  'odd-tail',
  'invalid-base64',
  'audio-after-stop',
  'nonstream-json',
  'done-without-stop',
  'zero-audio',
  'usage-only',
  'truncated-event',
  'error-event',
  'oversized-event',
  'decoded-oversize',
  'auth',
  'forbidden',
  'rate-limited',
])(
  'keeps %s incomplete with actual cleanup and no replay',
  async (mode) => {
    const f = await setup({ mode, frames: 8, fragments: [65536] });
    await f.configure();
    const { receipt } = await f.begin();
    const key = await f.reserve(receipt);
    const result = await consumeSpeechAudio(f.transport, key, receipt, async (_header, audio) => {
      for await (const chunk of audio) expect(chunk.length).toBeGreaterThan(0);
    });
    expect(result.ok).toBe(false);
    const status = unwrap(await getSpeechUtterance(f.transport, receipt));
    expect(status.outcome).toBe('failed');
    expect(status.cleanup).toBe('settled');
    if (mode === 'length' || mode === 'content-filter')
      expect(status.currentSegment?.terminal?.finishReason).toBe(
        mode === 'length' ? 'length' : 'content_filter',
      );
    expect(f.peer.snapshot.requestCount).toBe(1);
  },
  20000,
);

it('fences cancel before admission and rejects wrong canonical role/target without native work', async () => {
  const f = await setup();
  await f.configure();
  const snapshot = await f.service.runtime.snapshot();
  const key = {
    utteranceId: 'cancel-before',
    clientId: 'client',
    agentId: snapshot.agent.id,
    serviceEpoch: snapshot.epoch,
  };
  expect(unwrap(await cancelSpeechUtterance(f.transport, key))).toMatchObject({
    outcome: 'cancelled',
    receipt: null,
  });
  const { input } = await f.begin();
  expect((await beginSpeechUtterance(f.transport, { ...input, ...key })).ok).toBe(false);
  expect(
    (
      await beginSpeechUtterance(f.transport, {
        ...input,
        utteranceId: 'wrong-target',
        agentId: 'other-agent',
      })
    ).ok,
  ).toBe(false);
  expect(f.peer.snapshot.requestCount).toBe(0);
  await cancelSpeechUtterance(f.transport, input);
}, 20000);

it('never synthesizes a document stub and resolves the exact owner-private body with existing M5 slices', async () => {
  const f = await setup({ frames: 4 });
  await f.configure();
  const text = ' 正文' + '林'.repeat(7990) + '\r\n';
  const metadata = await f.document(text);
  const input = await f.prepare('全文保存在材料中。', 'document-client', metadata);
  expect(await beginSpeechUtterance(f.transport, input)).toMatchObject({
    ok: false,
    error: { code: 'not-ready' },
  });
  expect(f.peer.snapshot.requestCount).toBe(0);
  f.service.speech.setCanonicalTextResolver(async () => '全文保存在材料中。');
  expect(
    await beginSpeechUtterance(f.transport, { ...input, utteranceId: 'wrong-document-body' }),
  ).toMatchObject({ ok: false, error: { code: 'invalid-input' } });
  expect(f.peer.snapshot.requestCount).toBe(0);
  const resolver = vi.fn(async (message: CompanionMessage, signal: AbortSignal) => {
    expect(message.id).toBe(input.messageId);
    expect(message.content).toEqual(metadata.content);
    expect(signal.aborted).toBe(false);
    return text;
  });
  f.service.speech.setCanonicalTextResolver(resolver);
  const receipt = unwrap(
    await beginSpeechUtterance(f.transport, { ...input, utteranceId: 'full-document-body' }),
  );
  expect(receipt.segmentCount).toBe(2);
  for (let index = 0; index < receipt.segmentCount; index++) {
    const key = await f.reserve(receipt, index);
    unwrap(
      await consumeSpeechAudio(f.transport, key, receipt, async (_header, audio) => {
        for await (const chunk of audio) expect(chunk.length).toBeGreaterThan(0);
      }),
    );
  }
  expect(resolver).toHaveBeenCalledTimes(1);
  expect(f.peer.snapshot.requests.map((request) => request.textSha256)).toEqual(
    [text.slice(0, 4000), text.slice(4000)].map((part) =>
      createHash('sha256').update(part).digest('hex'),
    ),
  );
}, 20000);

it('keeps QQ and unknown audience out of public Pet synthesis before any document resolver', async () => {
  const f = await setup({ frames: 4 });
  await f.configure();
  const account = {
    protocol: 'official' as const,
    sourcePluginId: 'pet.qq-official',
    instanceId: 'default' as const,
    accountId: 'fixture-app',
  };
  const audience = { kind: 'qq-group' as const, account, groupId: 'group-A' };
  const route = {
    kind: 'qq' as const,
    account,
    scene: 'group' as const,
    targetId: 'group-A',
    reference: {
      eventId: null,
      messageId: 'native-qq-message',
      occurredAt: 1,
      displayReference: null,
    },
  };
  const origin: CompanionInputOrigin = {
    kind: 'qq',
    inputId: 'qq-doc-input',
    principalId: 'person-1',
    audience,
    route,
    policyRevision: 1,
    actor: { account, scene: 'group', groupId: 'group-A', senderId: 'sender' },
    eventKey: 'host-qq-key',
    messageId: 'native-qq-message',
    trigger: 'mention',
    quote: null,
  };
  const metadata = await f.document('group-private text', origin),
    input = await f.prepare('private document', 'group-client', metadata);
  const resolver = vi.fn(async () => 'group-private text');
  f.service.speech.setCanonicalTextResolver(resolver);
  expect(await beginSpeechUtterance(f.transport, input)).toMatchObject({
    ok: false,
    error: { code: 'permission-denied' },
  });
  const personal = await f.prepare('owner-inline');
  const read = f.service.runtime.state.bind(f.service.runtime);
  const stateRead = vi
    .spyOn(f.service.runtime, 'state')
    .mockImplementation(async (method, body, signal) => {
      const value = await read(method, body, signal);
      return method === 'getMessage' ? Object.assign({}, value, { audience: undefined }) : value;
    });
  try {
    expect(await beginSpeechUtterance(f.transport, personal)).toMatchObject({
      ok: false,
      error: { code: 'permission-denied' },
    });
  } finally {
    stateRead.mockRestore();
  }
  expect(resolver).not.toHaveBeenCalled();
  expect(f.peer.snapshot.requestCount).toBe(0);
}, 20000);

it('cancels and joins a live held native response without touching Core identity', async () => {
  const f = await setup({ holdTerminal: true, frames: 9600 });
  await f.configure();
  const { receipt } = await f.begin();
  const key = await f.reserve(receipt);
  const first = deferred();
  const download = consumeSpeechAudio(f.transport, key, receipt, async (_header, audio) => {
    for await (const chunk of audio) {
      expect(chunk.length).toBeGreaterThan(0);
      first.resolve();
    }
  });
  await first.promise;
  const before = await f.service.runtime.snapshot();
  const cancelled = unwrap(await cancelSpeechUtterance(f.transport, receipt));
  expect(cancelled).toMatchObject({ outcome: 'cancelled', cleanup: 'settled' });
  expect((await download).ok).toBe(false);
  await f.peer.firstResponseAborted;
  expect((await f.service.runtime.snapshot()).agent.id).toBe(before.agent.id);
  expect(f.peer.snapshot.requestCount).toBe(1);
}, 20000);
