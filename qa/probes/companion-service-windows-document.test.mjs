import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import {
  fixture,
  KernelFault,
  patch,
  snapshot,
  task,
  until,
  value,
  within,
} from '../fixtures/companion-service/helpers.mjs';
import {
  assistantMessage,
  controlledClient,
  functionCall,
} from '../fixtures/companion-service/controlled-client.mjs';

const windows = process.platform === 'win32' && process.arch === 'x64';
const desktopOwned = { desktopOwned: true };
const documentName = '桌宠验收.md';
const content = '# 桌宠验收\n\n- 配置模型\n- 保存文档\n- 重启查看\n';
const documents = (f) => path.join(f.dataDirectory, 'plugin-data', 'pet.document-execution');
const terminal = (item) => ['completed', 'failed', 'cancelled', 'unknown'].includes(item.status);

async function startDocument(f, controlled, document = { path: documentName, content }) {
  const receipt = value(await f.post('/api/messages', {
    commandId: randomUUID(),
    text: '请生成一份名为桌宠验收.md 的 Markdown 文档，列出模型配置、保存文档和重启查看三项。',
  }));
  const first = await controlled.next(1);
  const start = first.request.tools.find((tool) => tool.name === 'start_work');
  assert.deepEqual(start.parameters.required, ['inputId', 'title', 'document']);
  first.complete([functionCall('start_work', 'document-work', {
    inputId: receipt.messageId,
    title: '生成验收清单',
    document,
  })]);
  const next = await controlled.next(2);
  const effect = next.request.input.find((item) =>
    item.type === 'function_call_output' && item.call_id === 'document-work');
  assert.ok(effect, 'the next real Cortico request carries the work receipt');
  assert.match(JSON.stringify(effect), /accepted/);
  next.complete([assistantMessage('已受理文档任务。')]);
  const finished = await until(
    () => snapshot(f),
    (state) => state.tasks.some(terminal),
    'terminal document task',
  );
  assert.equal(finished.tasks.length, 1);
  assert.ok(JSON.stringify(effect).includes(finished.tasks[0].id));
  await within(f.service.runtime.whenWorkSettled(), 'document work drain');
  return finished.tasks[0];
}

 test('fresh Windows desktop-owned service awaits a real model and refuses direct script work', { skip: !windows }, async (t) => {
  const f = await fixture(t, desktopOwned);
  try {
    const state = await snapshot(f);
    assert.equal(state.model.desired.mode, 'model');
    assert.equal(state.model.error.code, 'not-ready');
    assert.equal(state.agent.status, 'unavailable');
    assert.equal(state.agent.error.code, 'not-ready');
    const message = await f.post('/api/messages', { commandId: randomUUID(), text: '生成文档' });
    assert.equal(message.body.error.code, 'not-ready');
    const script = await f.post('/api/tasks', { commandId: randomUUID(), title: 'Direct script', code: 'console.log(1)' });
    assert.equal(script.body.ok, false);
    const after = await snapshot(f);
    assert.deepEqual(after.tasks, []);
    assert.deepEqual(after.messages, []);
    assert.deepEqual(await readdir(documents(f)), []);
  } finally { await f.close(); }
});

for (const lostOutcome of [false, true]) {
  const label = lostOutcome ? 'recovers published bytes without replay' : 'publishes real bytes and retains the completed receipt';
  test(`Windows supervised document work ${label}`, { skip: !windows }, async (t) => {
    const controlled = controlledClient();
    const f = await fixture(t, { ...desktopOwned, client: controlled.client });
    let restore;
    let original;
    try {
      if (lostOutcome) {
        restore = patch(f.service.runtime, 'state', (state) => async (method, input, ...args) => {
          if (method === 'updateTask' && input.status === 'completed') throw new KernelFault('unavailable');
          return state(method, input, ...args);
        });
      }
      original = await startDocument(f, controlled);
      assert.equal(original.status, lostOutcome ? 'unknown' : 'completed');
      assert.equal(original.artifacts.length, lostOutcome ? 0 : 1);
      assert.equal(await readFile(path.join(documents(f), original.executionId, documentName), 'utf8'), content);
      if (!lostOutcome) assert.equal(await f.artifact(original.artifacts[0].id), content);
    } finally {
      restore?.();
      controlled.close();
      await f.close();
    }
    const reopened = await fixture(t, { ...desktopOwned, dataDirectory: f.dataDirectory });
    try {
      const retained = await task(reopened, original.id);
      assert.equal(retained.executionId, original.executionId);
      assert.equal(retained.status, original.status);
      assert.equal(retained.artifacts.length, 1);
      const [artifact] = retained.artifacts;
      assert.equal(artifact.name, documentName);
      assert.equal(artifact.mediaType, 'text/markdown');
      assert.equal(artifact.sizeBytes, Buffer.byteLength(content));
      assert.equal(await reopened.artifact(artifact.id), content);
      if (!lostOutcome) assert.equal(artifact.id, original.artifacts[0].id);
      assert.deepEqual(await readdir(documents(reopened)), [original.executionId]);
      const cursor = (await snapshot(reopened)).cursor;
      await reopened.service.runtime.reconcileExecution();
      assert.equal((await snapshot(reopened)).cursor, cursor);
    } finally { await reopened.close(); }
  });
}

test('Windows document work refuses reserved device filenames', { skip: !windows }, async (t) => {
  const controlled = controlledClient();
  const f = await fixture(t, { ...desktopOwned, client: controlled.client });
  try {
    const result = await startDocument(f, controlled, { path: 'AUX.md', content });
    assert.equal(result.status, 'failed');
    assert.equal(result.error.code, 'invalid-input');
    assert.deepEqual(result.artifacts, []);
    assert.deepEqual(await readdir(documents(f)), []);
  } finally {
    controlled.close();
    await f.close();
  }
});
