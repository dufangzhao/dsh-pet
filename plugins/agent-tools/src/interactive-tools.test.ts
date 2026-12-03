import type * as dns from 'node:dns/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createInteractiveTools } from './interactive-tools.js';
import { testRuntime } from './test-helpers.js';

const dnsLookup = vi.hoisted(() => vi.fn());
vi.mock('node:dns/promises', async (original) => ({
  ...(await original<typeof dns>()),
  lookup: dnsLookup,
}));

let runtime: Awaited<ReturnType<typeof testRuntime>>;

beforeEach(async () => {
  dnsLookup.mockReset();
  runtime = await testRuntime({ workspaceRoot: null });
});

afterEach(() => runtime.close());

it('waits for a real broker prompt, reports the selected answer and preserves cancellation', async () => {
  runtime.register(createInteractiveTools(runtime.prompts));
  const args = { question: 'Which folder?', options: ['One', 'Two'], allowFreeText: false };
  const pending = runtime.invoke('ask_user', args);
  const prompt = await vi.waitFor(() => {
    expect(runtime.broker.listPrompts()).toHaveLength(1);
    return runtime.broker.listPrompts()[0]!;
  });
  expect(prompt).toMatchObject({ kind: 'ask-user', ...args, inputId: runtime.context.inputId });
  expect(runtime.broker.answerPrompt({ promptId: prompt.promptId, selectedOption: 'Two' }).ok).toBe(
    true,
  );
  expect(await pending).toEqual({ ok: true, value: { status: 'answered', selectedOption: 'Two' } });

  const cancelled = runtime.invoke('ask_user', { question: 'Continue?' });
  const next = await vi.waitFor(() => {
    expect(runtime.broker.listPrompts()).toHaveLength(1);
    return runtime.broker.listPrompts()[0]!;
  });
  expect(runtime.broker.answerPrompt({ promptId: next.promptId, cancelled: true }).ok).toBe(true);
  expect(await cancelled).toMatchObject({ ok: false, error: { code: 'cancelled' } });
});

it('fails closed when the owner is offline and when network policy denies', async () => {
  const offline = await testRuntime({ workspaceRoot: null, networkPolicy: 'deny' }, () => false);
  const fetchImpl = vi.fn<typeof fetch>();
  offline.register(createInteractiveTools(offline.prompts, { fetchImpl }));
  try {
    expect(await offline.invoke('ask_user', { question: 'Are you there?' })).toMatchObject({
      ok: false,
      error: { code: 'unavailable' },
    });
    expect(await offline.invoke('web_fetch', { url: 'https://1.1.1.1/' })).toMatchObject({
      ok: false,
      error: { code: 'permission-denied' },
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  } finally {
    offline.close();
  }
});

it.each([
  'http://127.1/',
  'http://2130706433/',
  'http://localhost./',
  'http://10.0.0.8/',
  'http://169.254.169.254/',
  'http://[::1]/',
  'http://[::ffff:192.168.0.1]/',
  'http://[fd00::1]/',
  'http://[fe80::1]/',
])('refuses private or local destination %s before fetching', async (url) => {
  const fetchImpl = vi.fn<typeof fetch>();
  runtime.register(createInteractiveTools(runtime.prompts, { fetchImpl }));
  expect(await runtime.invoke('web_fetch', { url })).toMatchObject({
    ok: false,
    error: { code: 'permission-denied' },
  });
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(dnsLookup).not.toHaveBeenCalled();
});

it('rejects a DNS result that contains a private address before the native socket connects', async () => {
  dnsLookup.mockResolvedValueOnce([
    { address: '1.1.1.1', family: 4 },
    { address: '192.168.1.3', family: 4 },
  ]);
  runtime.register(createInteractiveTools(runtime.prompts));
  expect(await runtime.invoke('web_fetch', { url: 'http://dns-fixture.test/' })).toMatchObject({
    ok: false,
    error: { code: 'permission-denied' },
  });
  expect(dnsLookup).toHaveBeenCalledExactlyOnceWith('dns-fixture.test', { all: true });
});

it('uses manual redirects and only permits local test URLs with an explicit injected fetch', async () => {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
    new Response(null, {
      status: 302,
      headers: { Location: 'http://127.0.0.2/' },
    }),
  );
  runtime.register(
    createInteractiveTools(runtime.prompts, { fetchImpl, allowPrivateTestTargets: true }),
  );
  const url = 'http://127.0.0.1/';
  expect(await runtime.invoke('web_fetch', { url })).toMatchObject({
    ok: false,
    error: { code: 'network' },
    reason: expect.stringMatching(/redirected/u),
  });
  expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(new URL(url), {
    redirect: 'manual',
    signal: expect.any(AbortSignal),
  });
  expect(await runtime.invoke('web_fetch', { url: 'file:///tmp/data' })).toMatchObject({
    ok: false,
    error: { code: 'invalid-input' },
  });
  expect(() =>
    createInteractiveTools(runtime.prompts, { allowPrivateTestTargets: true }),
  ).toThrow();
});

it('rejects oversize responses and returns a UTF-8-safe prefix within the requested budget', async () => {
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response('small', { headers: { 'Content-Length': '262145' } }))
    .mockResolvedValueOnce(new Response(new Uint8Array(262145)))
    .mockResolvedValueOnce(new Response('A你好B'));
  runtime.register(createInteractiveTools(runtime.prompts, { fetchImpl }));
  const url = 'https://1.1.1.1/';
  for (let index = 0; index < 2; index++) {
    expect(await runtime.invoke('web_fetch', { url })).toMatchObject({
      ok: false,
      error: { code: 'quota-exceeded' },
    });
  }
  expect(await runtime.invoke('web_fetch', { url, maxBytes: 5 })).toEqual({
    ok: true,
    value: { url, status: 200, text: 'A你\n[truncated]', truncated: true },
  });
});

it('cancels a streaming response when the turn stops', async () => {
  const cancelledBody = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(Buffer.from('partial'));
    },
    cancel: cancelledBody,
  });
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(body));
  runtime.register(createInteractiveTools(runtime.prompts, { fetchImpl }));
  const result = runtime.invoke('web_fetch', { url: 'https://1.1.1.1/' });
  await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
  runtime.controller.abort();
  expect(await result).toMatchObject({ ok: false, error: { code: 'cancelled' } });
  expect(cancelledBody).toHaveBeenCalledOnce();
});
