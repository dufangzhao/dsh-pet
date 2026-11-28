// Windows QA runner for PRD A5 (first-use voice step) against a packaged Pet.exe.
// Run with: node --import tsx qa/probes/companion-voice-first-use-windows.mjs <Pet.exe> --arm=success|disabled|failure|timeout
//
// Serial run against ONE final candidate package (each arm needs the machine to itself: it
// binds ephemeral loopback peers and a fresh %TEMP% profile, so the arms must not overlap):
//   PET="dist/portable/windows-agent-mvp-<candidate>/Pet.exe"
//   node --import tsx qa/probes/companion-voice-first-use-windows.mjs "$PET" --arm=success
//   node --import tsx qa/probes/companion-voice-first-use-windows.mjs "$PET" --arm=disabled
//   node --import tsx qa/probes/companion-voice-first-use-windows.mjs "$PET" --arm=failure
//   node --import tsx qa/probes/companion-voice-first-use-windows.mjs "$PET" --arm=timeout
// `--arm=failure` is the 401 arm: the peer answers 401 and the bubble must show a real error.
// `--arm=timeout` is the never-answer arm: the peer accepts the upload, writes the 200 head and
// never writes a body, so the step must end 「测试中」on its own and leave a retry available.
// `--import tsx` is required: the runner imports fixture-model.ts, whose
// `model-connection-types.js` specifier plain `node` cannot resolve (ERR_MODULE_NOT_FOUND).
//
// Isolation: fresh userData under %TEMP%, isolated XDG_CONFIG_HOME, ephemeral loopback peers.
// Never touches port 3425, the daily profile, the daily Magpie settings, or a physical microphone.
// Everything is reported as pass / fail / unavailable with an evidence file; a missing hook is
// `unavailable`, never `pass`.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron, expect } from '@playwright/test';
import { createFixtureModelClient } from '../../packages/companion-runtime/src/fixture-model.ts';
import { startControlledMagpie } from '../fixtures/companion-voice-input/controlled-magpie.mjs';
import { startControlledSpeechMagpie } from '../fixtures/companion-speech-output/controlled-magpie.mjs';

const ARMS = new Set(['success', 'disabled', 'failure', 'timeout']);
const arm = (process.argv.find((value) => value.startsWith('--arm=')) ?? '').slice(6) || 'success';
assert.equal(process.platform, 'win32', 'Windows x64 only');
assert.equal(process.arch, 'x64', 'Windows x64 only');
assert.ok(ARMS.has(arm), `--arm must be one of ${[...ARMS].join(', ')}`);
assert.ok(process.argv[2] && !process.argv[2].startsWith('--'), 'Provide the packaged Pet.exe');
const executablePath = await realpath(process.argv[2]);

const repo = fileURLToPath(new URL('../../', import.meta.url));
const evidenceRoot = path.join(repo, '.cache', 'companion-voice-first-use');
await mkdir(evidenceRoot, { recursive: true });
const evidence = await mkdtemp(path.join(evidenceRoot, `qa-a5-voice-${arm}-`));
const profile = await realpath(await mkdtemp(path.join(os.tmpdir(), `pet-a5-voice-${arm}-`)));
const xdg = await realpath(await mkdtemp(path.join(os.tmpdir(), 'pet-a5-xdg-')));

const checks = [];
const record = (id, outcome, detail) => {
  checks.push({ id, outcome, detail });
  console.log(`${outcome.toUpperCase().padEnd(11)} ${id}${detail ? ` — ${detail}` : ''}`);
};
const pass = (id, detail) => record(id, 'pass', detail);
const fail = (id, detail) => record(id, 'fail', detail);
const unavailable = (id, detail) => record(id, 'unavailable', detail);

// ---------------------------------------------------------------- controlled peers
// Text model: a Responses-API peer so the local Magpie model step can be verified with
// `evidence:'network'` without any real gateway. `createFixtureModelClient` builds the
// protocol object; this server only decides what the model answers.
const native = createFixtureModelClient();
const modelCalls = [];
const modelPeer = createServer((incoming, outgoing) => {
  void (async () => {
    if (incoming.method !== 'POST' || incoming.url !== '/v1/responses') {
      outgoing.writeHead(404);
      outgoing.end();
      return;
    }
    const parts = [];
    for await (const part of incoming) parts.push(Buffer.from(part));
    const request = JSON.parse(Buffer.concat(parts).toString('utf8'));
    modelCalls.push({ model: request.model, stream: request.stream === true, at: Date.now() });
    if (incoming.headers.authorization !== 'Bearer magpie-dsh-pet') {
      outgoing.writeHead(401, { 'Content-Type': 'application/json' });
      outgoing.end(JSON.stringify({ error: { message: 'Controlled model peer refused' } }));
      return;
    }
    const generation = await native.respond({ model: request.model, input: [] });
    const completed = {
      ...generation.response,
      model: request.model,
      output: generation.response.output.map((item) => ({
        ...item,
        content: [
          { type: 'output_text', text: '受控回环模型：OK（未调用真实模型）。', annotations: [] },
        ],
      })),
    };
    if (request.stream === true) {
      // The Responses stream parser rejects a terminal event that carries output items it
      // never saw announced ("Terminal response contains unannounced output items"), and the
      // model probe then reports 连接测试失败：当前不可用. Announce the message item and its
      // text part, stream one delta, then close every level before the terminal event.
      const text = '受控回环模型：OK（未调用真实模型）。';
      const itemId = `fixture-message-${randomUUID()}`;
      const finalItem = {
        type: 'message',
        id: itemId,
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text, annotations: [] }],
      };
      const finalPart = { type: 'output_text', text, annotations: [] };
      const events = [
        { type: 'response.created', sequence_number: 0, response: { ...completed, status: 'in_progress', output: [] } },
        {
          type: 'response.output_item.added',
          sequence_number: 1,
          output_index: 0,
          item: { ...finalItem, status: 'in_progress', content: [] },
        },
        {
          type: 'response.content_part.added',
          sequence_number: 2,
          output_index: 0,
          item_id: itemId,
          content_index: 0,
          part: { type: 'output_text', text: '', annotations: [] },
        },
        {
          type: 'response.output_text.delta',
          sequence_number: 3,
          output_index: 0,
          item_id: itemId,
          content_index: 0,
          delta: text,
        },
        {
          type: 'response.output_text.done',
          sequence_number: 4,
          output_index: 0,
          item_id: itemId,
          content_index: 0,
          text,
        },
        {
          type: 'response.content_part.done',
          sequence_number: 5,
          output_index: 0,
          item_id: itemId,
          content_index: 0,
          part: finalPart,
        },
        { type: 'response.output_item.done', sequence_number: 6, output_index: 0, item: finalItem },
        {
          type: 'response.completed',
          sequence_number: 7,
          response: { ...completed, status: 'completed', output: [finalItem] },
        },
      ];
      outgoing.writeHead(200, { 'Content-Type': 'text/event-stream' });
      outgoing.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''));
    } else {
      outgoing.writeHead(200, { 'Content-Type': 'application/json' });
      outgoing.end(JSON.stringify(completed));
    }
  })().catch(() => outgoing.destroy());
});
const modelPort = await new Promise((resolve) =>
  modelPeer.listen(0, '127.0.0.1', () => resolve(modelPeer.address().port)),
);
const modelBaseUrl = `http://127.0.0.1:${modelPort}/v1`;

const handoffPath = path.join(xdg, 'magpie-agent.json');
await writeFile(
  handoffPath,
  JSON.stringify({
    version: 1,
    baseUrl: modelBaseUrl,
    clientId: 'magpie-dsh-pet',
    models: [{ id: 'loopback-ok', label: '受控回环模型' }],
  }),
);

const asrPeer = await startControlledMagpie({
  result: arm === 'failure' ? 'auth' : 'final',
  catalogResult: 'catalog',
  // No `expectedWav`: the connection test uploads the bundled Flite sample, not a QA WAV.
  // The fixture still asserts UA, model, 16 kHz mono WAV framing and the native body shape.
  expectedAuthorization: 'Bearer magpie-dsh-pet',
  // Only the success arm needs to observe the in-progress state, so only it parks responses.
  hold: arm === 'success',
  // The timeout arm accepts and validates the upload, writes the 200 head, and then never
  // sends a body — `release()` is ignored on purpose. That is the service's 45 s budget, not
  // the UI's 60 s deadline, that must produce the first receipt here.
  neverAnswer: arm === 'timeout',
});
const ttsPeer = await startControlledSpeechMagpie({
  expectedUserAgent: 'dsh-pet-speech/1',
  expectedAuthorization: 'Bearer magpie-dsh-pet',
  expectedText: 'Hello, this is a voice test.',
  // The provider setting seeded above decides the wire voice; the fixture asserts exact equality.
  voice: 'mimo_default',
  holdTerminal: arm === 'success',
});

// ---------------------------------------------------------------- seeded provider config
// The first-use voice step only edits `modelRef`; baseUrl/authMode come from the provider
// settings. Seeding the four per-plugin config files is how the step is pointed at the
// controlled peers without opening a settings window. The config store only reads these.
//
// The Agent data directory must be created by the product's own private-directory helper.
// `windows-private-directory.ps1` applies the private descriptor only when it creates the
// directory itself ("applies the descriptor during creation, rather than repairing existing
// ACLs"); a plain mkdir leaves inherited ACEs, Assert-PrivateAcl then throws
// `unprotected-directory` and the bubble reports「本地 Agent 没能启动。没有获得授权」.
// Reproduced without a window by .cache/qa-a5-start-probe/probe-private-dir.mjs.
async function prepareAgentDirectory() {
  const { register } = await import('tsx/esm/api');
  register({ tsconfig: false });
  const { openPrivateDirectory } = await import('../../packages/local-host/src/rendezvous.ts');
  return openPrivateDirectory(path.join(profile, 'companion-agent'));
}
let agentDirectory;
try {
  agentDirectory = await prepareAgentDirectory();
} catch (error) {
  const reason = error?.code ?? error?.message ?? String(error);
  await writeFile(
    path.join(evidence, 'acceptance.json'),
    `${JSON.stringify(
      {
        arm,
        executablePath,
        profile,
        startedAt: new Date().toISOString(),
        checks: [
          {
            id: 'A5.private-directory',
            outcome: 'unavailable',
            detail: `私有目录初始化失败：${reason}`,
          },
        ],
        screenshots: [],
      },
      null,
      2,
    )}\n`,
  );
  console.error(`\nCannot create the private Agent directory: ${reason}`);
  console.error(`evidence: ${evidence}`);
  console.error(`Cleanup: rm -rf "${profile}" "${xdg}"`);
  process.exit(2);
}
const configuration = path.join(agentDirectory.path, 'configuration');
await mkdir(configuration);
const seed = async (pluginId, file, data) => {
  await writeFile(
    path.join(configuration, file),
    JSON.stringify({ format: 1, pluginId, instanceId: 'default', schemaVersion: 1, revision: 1, data }),
  );
};
await seed('pet.asr-magpie', 'e05293c0b852c08af2c741f619b2305bb5d6dd3f8808f605e1c5cc4e8e5c602f.config.json', {
  baseUrl: asrPeer.baseUrl,
  modelRef: '',
  authMode: 'local-client-id',
  protocol: 'mimo-native',
});
await seed('pet.tts-magpie', '871f46cc830120482d5cd365cde576662fed4661dc8affa7f1aed92bfacc423d.config.json', {
  baseUrl: ttsPeer.baseUrl,
  modelRef: '',
  authMode: 'local-client-id',
  protocol: 'mimo-native-pcm16-sse',
  voice: 'mimo_default',
});
await seed('pet.shared-voice', 'f1745e2ba0e5d04f6cc1328c0cb600c3591790469e8440bdf2844839e748c549.config.json', {
  providerRef: 'pet.asr-magpie/magpie',
  finishMode: 'send',
});
await seed('pet.shared-speech', '41b11a2e2448323ab14771e0fba382833aa50ab0bc3029b97984171f9cd7ab83.config.json', {
  providerRef: 'pet.tts-magpie/magpie',
});

// ---------------------------------------------------------------- app lifecycle
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) =>
    /^(systemroot|windir|temp|tmp|path|userprofile|appdata|localappdata|homedrive|homepath)$/i.test(name),
  ),
);
env.PET_MAGPIE_HANDOFF_PATH = handoffPath;
env.XDG_CONFIG_HOME = xdg;

const captureObserver = (await readFile(
  new URL('../fixtures/companion-voice-input/evidence/native-observers.mjs', import.meta.url),
  'utf8',
)).replaceAll('export function', 'function');
const speechObserver = (await readFile(
  new URL('../fixtures/companion-speech-output/player-observers.mjs', import.meta.url),
  'utf8',
)).replaceAll('export function', 'function');

let app;
let pet;
let consolePage;
const screenshots = [];
const shot = async (name) => {
  const file = path.join(evidence, `${name}.png`);
  await pet.screenshot({ path: file });
  screenshots.push(path.basename(file));
  return file;
};
const settingsVisible = () =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().some(
      (window) =>
        window.webContents.getURL().endsWith('/console/index.html') && window.isVisible(),
    ),
  );

async function launch() {
  app = await _electron.launch({
    executablePath,
    args: [`--user-data-dir=${profile}`],
    chromiumSandbox: true,
    env,
    timeout: 60000,
  });
  await expect
    .poll(() => app.windows().some((w) => w.url().endsWith('/pet/index.html')), { timeout: 40000 })
    .toBe(true);
  await expect
    .poll(() => app.windows().some((w) => w.url().endsWith('/console/index.html')), { timeout: 40000 })
    .toBe(true);
  pet = app.windows().find((w) => w.url().endsWith('/pet/index.html'));
  consolePage = app.windows().find((w) => w.url().endsWith('/console/index.html'));
  pet.setDefaultTimeout(20000);
  // The observers are plain functions of `window`; publish them on the page so the later
  // reads only pass a serializable arrow that touches `window` (never a Node binding).
  await pet.evaluate(
    `${captureObserver}\n${speechObserver}\n` +
      'window.__qaObservers = { capture: installCaptureObservers, speech: installSpeechObservers, ' +
      'readCapture: readCaptureObservations, readSpeech: readSpeechObservations };' +
      'window.__qaObservers.capture(); window.__qaObservers.speech();',
  );
  const installed = await pet.evaluate(() => typeof window.__qaObservers === 'object');
  assert.equal(installed, true, 'capture/speech observers did not install on the pet page');
}

async function close() {
  if (!app) return;
  const running = app;
  try {
    await running.close();
    await expect.poll(() => running.process().exitCode, { timeout: 20000 }).toBe(0);
  } finally {
    app = undefined;
    pet = undefined;
    consolePage = undefined;
  }
}

// ---------------------------------------------------------------- bubble driving
const bubble = () => pet.getByTestId('pet-bubble');
const voiceSections = () => bubble().locator('section.pet-bubble__voice-section');
const section = (index) => voiceSections().nth(index);
const choice = (label) => bubble().locator('.pet-bubble__choice', { hasText: label }).first();
const voiceStatus = (index) => section(index).locator('span.pet-bubble__voice-status');
const voiceError = (index) => section(index).locator('p.pet-bubble__action-error');

async function reachVoiceStep() {
  await expect(bubble()).toBeVisible();
  await shot('01-ask');
  const local = choice('自动部署本地 Agent');
  if ((await local.count()) === 0) {
    unavailable('A5.reach-voice-step', '首用气泡没有「自动部署本地 Agent」选项');
    return false;
  }
  await local.click();
  try {
    await expect
      .poll(async () => (await pet.evaluate(() => window.petCompanion.getState())).value?.phase, {
        timeout: 90000,
      })
      .toBe('live');
  } catch (error) {
    // Make the start failure observable: phase, local-agent stage/error, and bubble copy.
    const state = await pet.evaluate(() => window.petCompanion.getState()).catch(() => null);
    const text = await bubble().innerText().catch(() => '');
    const local = state?.value?.localAgent ?? null;
    await shot('99-local-agent-failed');
    fail(
      'A5.local-agent-live',
      `本地 Agent 未 live：phase=${state?.value?.phase ?? '?'} ` +
        `localAgent=${
          local ? `${local.phase}/${local.failureStage ?? '-'}/${local.error?.code ?? '-'}` : '?'
        } ` +
        `bubble=${JSON.stringify((text ?? '').trim().slice(0, 160))}`,
    );
    throw error;
  }
  pass('A5.local-agent-live', '本地 Agent 已在同一会话内 live');

  // The live bubble only offers「继续」; the model picker belongs to the next step.
  // Clicking it is part of the product flow, so assert the order instead of waiting for
  // the picker straight after `live` (the 0ArKop run timed out exactly there).
  const picker = bubble().getByTestId('magpie-model-picker');
  if ((await picker.count()) > 0) {
    fail('A5.live-continue', '模型选择在「继续」之前就出现了（跳过了连接确认）');
  } else {
    const liveContinue = choice('继续');
    if ((await liveContinue.count()) === 0) {
      unavailable('A5.live-continue', '已连接本地 Agent 后气泡没有「继续」');
      return false;
    }
    await liveContinue.click();
    pass('A5.live-continue', '先点「继续」再进入模型选择');
  }
  await expect(picker).toBeVisible({ timeout: 30000 });
  const selects = picker.locator('select.pet-bubble__input');
  await selects.nth(0).selectOption('handoff');
  await expect
    .poll(async () => selects.nth(1).locator('option').count(), { timeout: 20000 })
    .toBeGreaterThan(1);
  await selects.nth(1).selectOption('loopback-ok');
  await picker.getByRole('button', { name: '保存选择', exact: true }).click();
  await expect(picker.getByRole('button', { name: '测试连接', exact: true })).toBeEnabled({
    timeout: 30000,
  });
  await picker.getByRole('button', { name: '测试连接', exact: true }).click();
  const proceed = picker.getByRole('button', { name: '继续', exact: true });
  await expect(proceed).toBeEnabled({ timeout: 60000 });
  await shot('02-model-verified');
  await proceed.click();

  await expect(voiceSections().first()).toBeVisible({ timeout: 30000 });
  return true;
}

const toggleOf = (index) =>
  section(index).locator('label.pet-bubble__voice-toggle input[type=checkbox]');

async function setEnabled(index, on) {
  const input = toggleOf(index);
  // `connectionId === null` disables the checkbox (VoiceSetupStep.tsx:815); clicking a
  // disabled input is silently ignored, so wait for the channel to be ready first.
  await expect(input).toBeEnabled({ timeout: 30000 });
  // The visual checkbox may be styled away, so drive the label and assert the real input.
  if ((await input.isChecked()) !== on) await section(index).locator('label.pet-bubble__voice-toggle').click();
  await expect(input).toBeChecked({ checked: on, timeout: 20000 });
}

async function enable(index) {
  await setEnabled(index, true);
  const body = section(index).locator('div.pet-bubble__voice-body');
  await expect(body).toBeVisible({ timeout: 20000 });
  // The body is rendered as soon as the toggle is on — while the channel is still reading
  // its provider (「正在读取语音配置…」) and also when no provider is bound. Neither state
  // contains the model field, so waiting for the body alone returned too early in Qjy1R0
  // (body visible, 0 fields, A5.asr-model unavailable). Wait for the field the step needs.
  const kind = index === 0 ? 'asr' : 'tts';
  try {
    await expect(body.getByTestId(`voice-model-${kind}`)).toBeVisible({ timeout: 45000 });
  } catch {
    const text = (await section(index).innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    await shot(`98-voice-${kind}-no-model`);
    unavailable(`A5.${kind}-model`, `通道已展开但没有模型字段：${text.slice(0, 180)}`);
    return false;
  }
  return true;
}

async function chooseModel(index) {
  const kind = index === 0 ? 'asr' : 'tts';
  const body = section(index).locator('div.pet-bubble__voice-body');
  const free = body.getByTestId(`voice-model-${kind}`);
  if ((await free.count()) === 0) {
    // Older build: a <select> of catalog models instead of the free-text field.
    const select = body.locator('select').first();
    if ((await select.count()) === 0) {
      const text = (await section(index).innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
      console.log(`no model field (${kind}): ${text.slice(0, 200)}`);
      return null;
    }
    const options = await select.locator('option').evaluateAll((nodes) =>
      nodes.map((node) => ({ value: node.value, label: node.textContent ?? '' })),
    );
    const target = options.find((option) => option.value && option.value !== '');
    if (!target) return null;
    await select.selectOption(target.value);
    return target.value;
  }
  // Current build: free-text input + datalist. `fill()` can set the DOM value without
  // React's onChange, leaving `state.model === ''` and the 测试连接 button disabled
  // (seen on the .5 real machine). Clear with Control+A/Backspace, type with real
  // keystrokes, read the value back, then require the product's own gate — the button
  // enabled by that state — before returning.
  const model = kind === 'asr' ? 'xiaomi/mimo-v2.5-asr' : 'xiaomi/mimo-v2.5-tts';
  await free.click();
  await free.press('Control+a');
  await free.press('Backspace');
  await expect(free).toHaveValue('', { timeout: 5000 });
  await free.pressSequentially(model, { delay: 15 });
  await expect(free).toHaveValue(model, { timeout: 10000 });
  const testButton = section(index)
    .locator('button.pet-bubble__submit', { hasText: '测试连接' })
    .first();
  await expect(testButton).toBeEnabled({ timeout: 20000 });
  return model;
}

async function testConnection(index, { hold = null, expectPass = true } = {}) {
  const button = section(index).locator('button.pet-bubble__submit', { hasText: '测试连接' }).first();
  await expect(button).toBeEnabled({ timeout: 20000 });
  await button.click();
  if (hold) {
    // In-progress feedback must be observable while the peer holds the response open.
    const busy = section(index).locator('button.pet-bubble__submit[aria-busy="true"]');
    await expect(busy).toBeVisible({ timeout: 15000 });
    await expect(busy).toHaveText('测试中…', { timeout: 5000 });
    await shot(`03-testing-${index}`);
    hold();
  }
  if (expectPass) {
    const started = Date.now();
    try {
      await expect(voiceStatus(index)).toHaveText('已连接', { timeout: 60000 });
      return;
    } catch (error) {
      // Record why the pass never appeared: the section's own copy plus the peer's
      // request/abort counters distinguish「请求没到」/「客户端中止」/「协议失败」.
      const text = (await section(index).innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
      const peer = index === 0 ? asrPeer.snapshot : ttsPeer.snapshot;
      console.log(
        `test ${index} not passed after ${Date.now() - started}ms: ${text.slice(0, 240)}`,
      );
      console.log(
        `peer ${index}: ${JSON.stringify({
          audioCount: peer.audioCount ?? peer.requestCount,
          abortedResponses: peer.abortedResponses,
          catalogCount: peer.catalogCount,
        })}`,
      );
      await shot(`99-test-failed-${index}`);
      throw error;
    }
  }
  // Failure arm: wait until the channel stops testing. This only proves the request
  // settled; the caller must still wait for visible error copy.
  await expect(
    section(index).locator('button.pet-bubble__submit[aria-busy="true"]'),
  ).toHaveCount(0, { timeout: 60000 });
}

// ---------------------------------------------------------------- arm: success / failure
async function runVoiceStep() {
  if (!(await reachVoiceStep())) return;
  pass('A5.voice-step-visible', '本地模型验证后进入语音步骤');
  await shot('04-voice-step');

  const toggles = await voiceSections().count();
  if (toggles !== 2) {
    fail('A5.two-channels', `语音步骤有 ${toggles} 个通道，应为 ASR/TTS 两个`);
    return;
  }
  pass('A5.two-channels', 'ASR 与 TTS 两个独立开关都在');
  // The voice plugins may already be active on a fresh profile, so the initial state is
  // recorded as an observation, never asserted; independence is what A5 must prove.
  const initial = [await toggleOf(0).isChecked(), await toggleOf(1).isChecked()];
  report.initialToggles = initial;
  console.log(`initial toggles: ASR=${initial[0]} TTS=${initial[1]}`);

  if (arm === 'failure') {
    if (!(await enable(0))) return;
    const model = await chooseModel(0);
    if (model === null) {
      unavailable('A5.failure-model', '目录里没有可选 ASR 模型');
      return;
    }
    await testConnection(0, { expectPass: false });
    // The peer answers 401, so 已连接 must NOT appear, and the failure must be visible.
    // Waiting only for `aria-busy` to clear proves the request settled, not that the user
    // got feedback; an empty error node used to be recorded as PASS. Wait for non-empty
    // copy and fail when it never appears.
    let errorText = '';
    try {
      await expect(voiceError(0).first()).toBeVisible({ timeout: 30000 });
      await expect
        .poll(
          async () => ((await voiceError(0).first().textContent().catch(() => '')) ?? '').trim(),
          { timeout: 30000 },
        )
        .not.toBe('');
      errorText = ((await voiceError(0).first().textContent()) ?? '').trim();
    } catch {
      // Reported as a failure below; keep going so the save gate is still checked.
    }
    // The 已连接 span only exists on a pass, so read it with a short timeout: on the
    // expected failure it is absent, and the default 20 s wait would just stall.
    const statusText = (
      (await voiceStatus(0).textContent({ timeout: 1000 }).catch(() => '')) ?? ''
    ).trim();
    if (statusText.includes('已连接')) fail('A5.failure-feedback', '401 之后仍显示已连接');
    else if (errorText === '')
      fail('A5.failure-feedback', '401 之后没有可见错误文案（静默失败不能算通过）');
    else pass('A5.failure-feedback', `失败可见：${errorText}`);
    const save = bubble()
      .locator('div.pet-bubble__voice-actions button.pet-bubble__submit', { hasText: '保存' })
      .first();
    const enabled = (await save.count()) > 0 && (await save.isEnabled());
    if (enabled) fail('A5.failure-blocks-save', '未通过测试仍可保存');
    else pass('A5.failure-blocks-save', '未通过测试时保存不可用');
    await shot('05-failure');
    return;
  }

  if (arm === 'timeout') {
    // The peer accepts and validates the upload, writes the 200 head, and never sends a body.
    // Nothing in the app may wait forever: the service's 45 s budget produces a timeout
    // receipt, and the UI's 60 s deadline is the last-resort fallback. Both are acceptable
    // here — what must hold is that 「测试中」ends by itself, the copy is retryable, 已连接
    // never appears, and saving stays blocked. Mic/playback silence is A5.quiet.timeout.
    if (!(await enable(0))) return;
    const model = await chooseModel(0);
    if (model === null) {
      unavailable('A5.timeout-model', '目录里没有可选 ASR 模型');
      return;
    }
    const testButton = section(0)
      .locator('button.pet-bubble__submit', { hasText: '测试连接' })
      .first();
    await expect(testButton).toBeEnabled({ timeout: 20000 });
    await testButton.click();

    // 1. It must really enter 测试中, otherwise a fast local failure would fake the rest.
    try {
      const busy = section(0).locator('button.pet-bubble__submit[aria-busy="true"]').first();
      await expect(busy).toBeVisible({ timeout: 15000 });
      await expect(busy).toHaveText('测试中…', { timeout: 5000 });
      pass('A5.timeout-testing', '测试连接进入「测试中」并停住');
    } catch {
      fail('A5.timeout-testing', '测试连接没有停在「测试中」，超时分支没有被覆盖');
      await shot('99-timeout-not-testing');
      return;
    }
    await shot('05-timeout-testing');

    // 2. Only the product's own deadline may end it — the peer will never answer.
    const startedAt = Date.now();
    try {
      await expect(section(0).locator('button.pet-bubble__submit[aria-busy="true"]')).toHaveCount(0, {
        timeout: 90000,
      });
    } catch {
      fail('A5.timeout-settles', '90 秒后仍停在「测试中」，超时没有回执');
      await shot('99-timeout-stuck');
      return;
    }
    const seconds = Math.round((Date.now() - startedAt) / 1000);
    pass('A5.timeout-settles', `无对端应答时「测试中」在 ${seconds} 秒后自行结束`);

    // 3. The receipt must be retry copy, not 已连接 and not a silent stop.
    // The service receipt renders through contracts' ERROR_MESSAGES ('操作超时'); the UI
    // deadline renders PET_COPY.firstRunVoiceTestTimeout ('测试没有返回结果，请重试。').
    const TIMEOUT_COPY = ['测试没有返回结果，请重试。', '操作超时'];
    let errorText = '';
    try {
      await expect(voiceError(0).first()).toBeVisible({ timeout: 15000 });
      await expect
        .poll(
          async () => ((await voiceError(0).first().textContent().catch(() => '')) ?? '').trim(),
          { timeout: 15000 },
        )
        .not.toBe('');
      errorText = ((await voiceError(0).first().textContent()) ?? '').trim();
    } catch {
      // Reported as a failure below; keep going so the save gate is still checked.
    }
    const statusText = (
      (await voiceStatus(0).textContent({ timeout: 1000 }).catch(() => '')) ?? ''
    ).trim();
    if (statusText.includes('已连接')) fail('A5.timeout-feedback', '超时之后仍显示已连接');
    else if (errorText === '')
      fail('A5.timeout-feedback', '超时之后没有可见错误文案（静默失败不能算通过）');
    else if (!TIMEOUT_COPY.some((copy) => errorText.includes(copy)))
      fail('A5.timeout-feedback', `超时文案不是可重试的提示：${errorText}`);
    else pass('A5.timeout-feedback', `超时可见且可重试：${errorText}`);

    // 4. A retry must still be possible — a stuck button would strand the user.
    const retryable = (await testButton.count()) > 0 && (await testButton.isEnabled());
    if (retryable) pass('A5.timeout-retryable', '超时后「测试连接」可以再次点击');
    else fail('A5.timeout-retryable', '超时后「测试连接」不可用，用户无法重试');

    // 5. The upload must actually have reached the peer, or the timeout proves nothing.
    const asr = asrPeer.snapshot;
    if (asr.audioCount < 1)
      fail('A5.timeout-uploaded', '超时分支没有把音频上传到受控对端');
    else pass('A5.timeout-uploaded', `受控对端收到 ${asr.audioCount} 次上传且始终未应答`);

    const save = bubble()
      .locator('div.pet-bubble__voice-actions button.pet-bubble__submit', { hasText: '保存' })
      .first();
    const saveEnabled = (await save.count()) > 0 && (await save.isEnabled());
    if (saveEnabled) fail('A5.timeout-blocks-save', '超时未通过测试仍可保存');
    else pass('A5.timeout-blocks-save', '超时未通过测试时保存不可用');
    await shot('05-timeout');
    return;
  }

  // success arm: ASR first (held open to observe 测试中…), then TTS.
  if (!(await enable(0))) return;
  if ((await toggleOf(1).isChecked()) !== initial[1])
    fail('A5.independent-enable', '启用 ASR 改变了 TTS 开关');
  else pass('A5.independent-enable', `启用 ASR 后 TTS 仍${initial[1] ? '勾选' : '未勾选'}`);
  const asrModel = await chooseModel(0);
  if (asrModel === null) {
    unavailable('A5.asr-model', '目录里没有可选 ASR 模型');
    return;
  }
  pass('A5.asr-model', `ASR 模型可选：${asrModel}`);
  await testConnection(0, { hold: () => asrPeer.release() });
  pass('A5.asr-test', 'ASR 测试连接显示进行中后变为已连接');

  if (!(await enable(1))) return;
  if (!(await toggleOf(0).isChecked())) fail('A5.independent-enable.tts', '启用 TTS 关闭了 ASR');
  else pass('A5.independent-enable.tts', '启用 TTS 不影响 ASR 开关');
  const ttsModel = await chooseModel(1);
  if (ttsModel === null) {
    unavailable('A5.tts-model', '目录里没有可选 TTS 模型');
    return;
  }
  pass('A5.tts-model', `TTS 模型可选：${ttsModel}`);
  await testConnection(1, { hold: () => ttsPeer.releaseTerminal() });
  pass('A5.tts-test', 'TTS 测试连接显示进行中后变为已连接');

  // Continue with ONE channel enabled: turn TTS off, ASR stays verified.
  await setEnabled(1, false);
  if (!(await toggleOf(0).isChecked())) fail('A5.independent-disable', '关闭 TTS 同时关闭了 ASR');
  else pass('A5.independent-disable', '关闭 TTS 后 ASR 仍启用');
  await expect(voiceStatus(0)).toHaveText('已连接', { timeout: 10000 });
  const save = bubble()
    .locator('div.pet-bubble__voice-actions button.pet-bubble__submit', { hasText: '保存' })
    .first();
  await expect(save).toBeEnabled({ timeout: 20000 });
  await save.click();
  await expect(voiceSections()).toHaveCount(0, { timeout: 30000 });
  pass('A5.continue-one-enabled', '仅启用 ASR 时保存并离开语音步骤');

  // The next first-run step is the QQ invitation (preview.14). Its prompt replaces the
  // bubble, and dismissing it collapses the bubble entirely; the daily composer lives
  // behind the chat tool (pet-chat, shown while the pet is hovered). Record what appeared,
  // dismiss it like a user would, then open the chat surface and assert the composer.
  // QQ itself is out of scope for A5.
  const composer = pet.getByTestId('pet-composer-input');
  if (!(await composer.isVisible().catch(() => false))) {
    const promptText = (await bubble().innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    report.postVoicePrompt = promptText.slice(0, 200);
    console.log(`post-voice prompt: ${promptText.slice(0, 160)}`);
    const dismiss = bubble().getByTestId('pet-bubble-dismiss');
    if ((await dismiss.count()) > 0) await dismiss.click();
    // Dismissing the invitation collapses the bubble; a double click on the pet is the
    // product's own "start typing" gesture (preferences.doubleClickTyping defaults true).
    const avatar = pet.locator('.pet-root__avatar').first();
    const box = await avatar.boundingBox();
    if (box !== null) {
      await pet.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    }
  }
  await expect(composer).toBeVisible({ timeout: 20000 });
  pass('A5.daily-bubble', '语音步骤结束后回到日常气泡输入');
  await shot('06-after-continue');
}

// ---------------------------------------------------------------- arm: disabled
async function runDisabled() {
  if (!(await reachVoiceStep())) return;
  pass('A5.voice-step-visible', '本地模型验证后进入语音步骤');
  const initial = [await toggleOf(0).isChecked(), await toggleOf(1).isChecked()];
  report.initialToggles = initial;
  console.log(`initial toggles: ASR=${initial[0]} TTS=${initial[1]}`);
  // "Both off" must be an explicit state, not an assumption about the defaults.
  await setEnabled(0, false);
  await setEnabled(1, false);
  await expect(toggleOf(0)).not.toBeChecked();
  await expect(toggleOf(1)).not.toBeChecked();
  pass('A5.both-disabled', '两个通道都能单独关闭');
  const save = bubble()
    .locator('div.pet-bubble__voice-actions button.pet-bubble__submit', { hasText: '保存' })
    .first();
  await expect(save).toBeEnabled({ timeout: 20000 });
  await save.click();
  await expect(voiceSections()).toHaveCount(0, { timeout: 30000 });
  pass('A5.continue-both-disabled', '两个通道都不启用时可直接保存离开');
  const asrAudio = asrPeer.snapshot;
  if (asrAudio.audioCount === 0) pass('A5.no-asr-request', '未启用 ASR 时没有转录请求');
  else fail('A5.no-asr-request', `未启用 ASR 却发出 ${asrAudio.audioCount} 次请求`);
  await shot('07-both-disabled');
}

// ---------------------------------------------------------------- zero-capture proof
async function assertQuiet(label) {
  const capture = await pet.evaluate(() => window.__qaObservers.readCapture());
  const speech = await pet.evaluate(() => window.__qaObservers.readSpeech());
  const quiet =
    capture.calls === 0 &&
    capture.contexts.length === 0 &&
    capture.frames.length === 0 &&
    speech.starts === 0 &&
    speech.scheduledFrames === 0;
  const detail = `mic calls=${capture.calls} contexts=${capture.contexts.length} frames=${capture.frames.length} playback starts=${speech.starts} frames=${speech.scheduledFrames}`;
  if (quiet) pass(`A5.quiet.${label}`, detail);
  else fail(`A5.quiet.${label}`, detail);
  return { capture, speech };
}

// ---------------------------------------------------------------- main
const report = {
  arm,
  executablePath,
  profile,
  startedAt: new Date().toISOString(),
  checks,
  screenshots,
  initialToggles: null,
  postVoicePrompt: null,
  peers: { asr: asrPeer.baseUrl, tts: ttsPeer.baseUrl, model: modelBaseUrl },
  modelCalls,
};
let failure = null;
try {
  await launch();
  const runtime = await app.evaluate(({ app }) => ({
    packaged: app.isPackaged,
    version: app.getVersion(),
    profile: app.getPath('userData'),
    sandboxDisabled: app.commandLine.hasSwitch('no-sandbox'),
  }));
  report.runtime = runtime;
  assert.ok(runtime.packaged && !runtime.sandboxDisabled, 'must be the packaged build, sandboxed');
  assert.equal(path.resolve(runtime.profile), path.resolve(profile));

  if (await settingsVisible()) fail('A5.settings-hidden', '设置窗在首用过程中可见');
  else pass('A5.settings-hidden', '设置窗全程隐藏');

  if (arm === 'disabled') await runDisabled();
  else await runVoiceStep();

  if (await settingsVisible()) fail('A5.settings-hidden-after', '保存后设置窗被打开');
  else pass('A5.settings-hidden-after', '保存后设置窗仍然隐藏');

  const { capture, speech } = await assertQuiet(arm);
  report.observations = { capture, speech };
  const asr = asrPeer.snapshot;
  report.asr = {
    audioCount: asr.audioCount,
    catalogCount: asr.catalogCount,
    // On the timeout arm this counts the client giving up on the unanswered upload; any
    // other arm must leave it at 0, so the evidence says which mechanism ended the test.
    abortedResponses: asr.abortedResponses,
  };
  report.tts = ttsPeer.snapshot;
  report.modelCalls = modelCalls;
} catch (error) {
  failure = error;
  fail('runner', error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  if (pet && !pet.isClosed()) await shot('99-failure').catch(() => {});
} finally {
  await close().catch(() => {});
  await asrPeer.close();
  await ttsPeer.close();
  await new Promise((resolve) => modelPeer.close(resolve));
  report.finishedAt = new Date().toISOString();
  report.failure = failure ? (failure instanceof Error ? failure.message : String(failure)) : null;
  await writeFile(path.join(evidence, 'acceptance.json'), `${JSON.stringify(report, null, 2)}\n`);
}

const failed = checks.filter((check) => check.outcome === 'fail');
const missing = checks.filter((check) => check.outcome === 'unavailable');
console.log(`\n${checks.length} checks: ${checks.length - failed.length - missing.length} pass, ${failed.length} fail, ${missing.length} unavailable`);
console.log(`evidence: ${evidence}`);
if (failure || failed.length > 0) {
  console.error(`\nNot accepted. Cleanup if needed: rm -rf "${profile}" "${xdg}"`);
  process.exitCode = 1;
} else if (missing.length > 0) {
  // A missing hook is not a pass: the build does not expose what A5 needs.
  console.error(`\nIncomplete: ${missing.length} item(s) unavailable on this build.`);
  process.exitCode = 2;
}
