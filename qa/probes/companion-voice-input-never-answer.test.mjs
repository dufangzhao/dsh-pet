// Owned loopback peer only: no product, browser, microphone or gateway is started.
// This is the offline half of the A5 `--arm=timeout` probe: it proves the fixture really
// accepts and validates an upload, writes the 200 head, and then never writes a body — even
// when `release()` is called. The probe's on-screen half is
// `companion-voice-first-use-windows.mjs --arm=timeout`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startControlledMagpie } from '../fixtures/companion-voice-input/controlled-magpie.mjs';
import { SAMPLE_COUNT, syntheticWav } from '../fixtures/companion-voice-input/synthetic-audio.mjs';

const ua = 'dsh-pet-voice/1';
const authorization = 'Bearer voice-fixture-synthetic-canary';
const url = (peer) => new URL(peer.baseUrl).origin + '/v1/magpie/native/xiaomi/v1/chat/completions';
const body = () => {
  const wav = syntheticWav();
  return JSON.stringify({
    model: 'mimo-v2.5-asr',
    max_completion_tokens: 1024,
    messages: [
      {
        role: 'user',
        content: [{ type: 'input_audio', input_audio: { data: `data:audio/wav;base64,${wav.toString('base64')}` } }],
      },
    ],
  });
};
const headers = () => ({ 'content-type': 'application/json', 'user-agent': ua, authorization });

async function within(promise, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Fixture barrier timeout: ${label}`)), 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function withPeer(options, run) {
  const peer = await startControlledMagpie({
    expectedAuthorization: authorization,
    ...options,
  });
  try {
    await run(peer);
  } finally {
    await within(peer.close(), 'close');
  }
}

test('never-answer peer accepts and validates the upload, then never finishes the body', async () => {
  await withPeer({ neverAnswer: true }, async (peer) => {
    assert.equal(new URL(peer.baseUrl).hostname, '127.0.0.1');

    const catalog = await fetch(peer.baseUrl + '/models?kind=all', { headers: headers() }).then((r) => r.json());
    assert.ok(catalog.data.some((row) => row.id === 'xiaomi/mimo-v2.5-asr'));

    const controller = new AbortController();
    const response = await fetch(url(peer), {
      method: 'POST',
      headers: headers(),
      body: body(),
      signal: controller.signal,
    });
    // The head arrives: the client is not stuck in connect, it is stuck waiting for a body.
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^application\/json/);

    // Give the fixture every chance to misbehave: the upload was validated, so it could have
    // answered. It must not, and `release()` must not make it answer either.
    await new Promise((resolve) => setTimeout(resolve, 250));
    peer.release();
    await new Promise((resolve) => setTimeout(resolve, 250));

    const settled = await within(
      Promise.race([
        response.text().then(() => 'body'),
        new Promise((resolve) => setTimeout(() => resolve('pending'), 500)),
      ]),
      'pending body',
    );
    assert.equal(settled, 'pending', 'never-answer peer sent a body');

    // The upload itself must have been accepted and fully inspected, or the arm would prove
    // nothing about a real timeout.
    const snapshot = peer.snapshot;
    assert.equal(snapshot.audioCount, 1);
    assert.equal(snapshot.catalogCount, 1);
    assert.equal(snapshot.requests.length, 2);
    const observation = snapshot.requests.at(-1);
    assert.equal(observation.method, 'POST');
    assert.equal(observation.wavBytes, syntheticWav().length);
    assert.equal(observation.samples, SAMPLE_COUNT);
    assert.equal(JSON.stringify(snapshot).includes(authorization), false);
    assert.equal(JSON.stringify(snapshot).includes('base64,'), false);

    // A real client can only leave this state by aborting; that is the abort the probe's
    // timeout arm is waiting for, so the peer must count it rather than hide it.
    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(peer.snapshot.abortedResponses, 1);
  });
});

test('never-answer peer still rejects an invalid upload instead of parking it', async () => {
  await withPeer({ neverAnswer: true }, async (peer) => {
    const invalid = JSON.parse(body());
    invalid.model = 'mimo-v2.5-tts';
    const response = await fetch(url(peer), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify(invalid),
      signal: AbortSignal.timeout(5000),
    });
    // Validation failures must stay loud: a parked bad request would look like a timeout.
    assert.equal(response.status, 400);
    assert.equal(await response.text(), '{"error":"fixture-request-invalid"}');
    await assert.rejects(within(peer.firstAudio, 'firstAudio'));
    assert.equal(peer.snapshot.audioCount, 1);
  });
});

test('hold and neverAnswer stay distinct: release() still answers a held request', async () => {
  await withPeer({ hold: true }, async (peer) => {
    const response = await fetch(url(peer), {
      method: 'POST',
      headers: headers(),
      body: body(),
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 200);
    peer.release();
    const payload = JSON.parse(await response.text());
    assert.equal(payload.choices[0].message.content, '受控测试转录');
    assert.equal(peer.snapshot.abortedResponses, 0);
  });
});
