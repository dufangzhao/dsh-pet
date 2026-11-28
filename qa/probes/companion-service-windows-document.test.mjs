import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  fixture,
  http,
  KernelFault,
  patch,
  profile,
  snapshot,
  task,
  until,
  value,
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
const unavailable = (error) => error instanceof KernelFault && error.error.code === 'unavailable';

async function startDocument(f, controlled, name = documentName) {
  const receipt = value(
    await f.post('/api/messages', {
      commandId: randomUUID(),
      text: `请生成一份名为${name}的 Markdown 文档，列出模型配置、保存文档和重启查看三项。`,
    }),
  );
  const first = await controlled.next(1);
  const start = first.request.tools.find((tool) => tool.name === 'start_work');
  assert.deepEqual(start.parameters.required, ['inputId', 'title', 'document']);
  first.complete([
    functionCall('start_work', 'document-work', {
      inputId: receipt.messageId,
      title: '生成验收清单',
      document: { path: name, content },
    }),
  ]);
  const next = await controlled.next(2);
  const effect = next.request.input.find(
    (item) => item.type === 'function_call_output' && item.call_id === 'document-work',
  );
  assert.ok(effect, 'the next Cortico request carries the work receipt');
  assert.match(JSON.stringify(effect), /accepted/);
  next.complete([assistantMessage('已受理文档任务。')]);
  const finished = await until(
    () => snapshot(f),
    (state) => state.tasks.some(terminal),
    'terminal document task',
  );
  assert.equal(finished.tasks.length, 1);
  assert.ok(JSON.stringify(effect).includes(finished.tasks[0].id));
  return finished.tasks[0];
}

test(
  'the Windows desktop Agent role waits for model configuration and refuses direct scripts',
  { skip: !windows },
  async (t) => {
    const { startLocalAgent } = await import('../../apps/desktop/src/main/local-agent-process.ts');
    const repository = fileURLToPath(new URL('../../', import.meta.url));
    const portable = process.env.PET_WINDOWS_AGENT_PACKAGE_DIR;
    const projectRoot = portable ? path.resolve(portable, 'resources') : repository;
    const app = path.join(projectRoot, 'app');
    if (portable) {
      const manifest = JSON.parse(await readFile(path.join(app, 'package.json'), 'utf8'));
      t.diagnostic(`Portable package ${manifest.version}: ${path.resolve(portable)}`);
    }
    const root = await profile(t);
    const dataDirectory = path.join(root, 'companion-agent');
    const agent = await startLocalAgent(
      {
        executable: portable ? path.resolve(portable, 'Pet.exe') : process.execPath,
        entry: portable
          ? path.join(app, 'dist/local-agent/main.mjs')
          : path.join(repository, 'apps/desktop/src/main/local-agent-entry.mjs'),
        projectRoot,
        dataDirectory,
        magpieHandoffPath: path.join(root, 'no-handoff.json'),
        magpieSettingsPath: path.join(root, 'no-magpie-settings.json'),
      },
      AbortSignal.timeout(35000),
    );
    let exit;
    try {
      const { baseUrl, token } = await agent.ready;
      const f = { ...http(baseUrl, token), dataDirectory };
      const state = await snapshot(f);
      assert.equal(state.model.desired.mode, 'model');
      assert.equal(state.model.error.code, 'not-ready');
      assert.equal(state.agent.status, 'unavailable');
      assert.equal(state.agent.error.code, 'not-ready');
      const message = await f.post('/api/messages', { commandId: randomUUID(), text: '生成文档' });
      assert.equal(message.body.error.code, 'not-ready');
      const script = await f.post('/api/tasks', {
        commandId: randomUUID(),
        title: 'Direct script',
        code: 'console.log(1)',
      });
      assert.equal(script.body.ok, false);
      const after = await snapshot(f);
      assert.deepEqual(after.tasks, []);
      assert.deepEqual(after.messages, []);
      assert.deepEqual(await readdir(documents(f)), []);
    } finally {
      exit = await agent.close();
      t.diagnostic(`Desktop Agent exit code: ${exit}`);
    }
    assert.equal(exit, 0);
  },
);

test(
  'Windows restores a committed document after losing its State4 outcome update',
  { skip: !windows },
  async (t) => {
    const controlled = controlledClient();
    const f = await fixture(t, { ...desktopOwned, client: controlled.client });
    const restore = patch(f.service.runtime, 'state', (state) => async (method, input, ...args) => {
      if (method === 'updateTask' && input.status === 'completed')
        throw new KernelFault('unavailable');
      return state(method, input, ...args);
    });
    let original;
    try {
      original = await startDocument(f, controlled);
      assert.equal(original.status, 'unknown');
      assert.deepEqual(original.artifacts, []);
      assert.equal(
        await readFile(path.join(documents(f), original.executionId, documentName), 'utf8'),
        content,
      );
      await assert.rejects(f.service.runtime.whenWorkSettled(), unavailable);
    } finally {
      restore();
      controlled.close();
      await assert.rejects(f.close(), unavailable);
    }
    const reopened = await fixture(t, { ...desktopOwned, dataDirectory: f.dataDirectory });
    try {
      const retained = await task(reopened, original.id);
      assert.equal(retained.executionId, original.executionId);
      assert.equal(retained.status, 'unknown');
      assert.equal(retained.artifacts.length, 1);
      const [artifact] = retained.artifacts;
      assert.equal(artifact.name, documentName);
      assert.equal(artifact.mediaType, 'text/markdown');
      assert.equal(artifact.sizeBytes, Buffer.byteLength(content));
      assert.equal(await reopened.artifact(artifact.id), content);
      assert.deepEqual(await readdir(documents(reopened)), [original.executionId]);
      const cursor = (await snapshot(reopened)).cursor;
      await reopened.service.runtime.reconcileExecution();
      assert.equal((await snapshot(reopened)).cursor, cursor);
    } finally {
      await reopened.close();
    }
  },
);

test('Windows document work refuses reserved device filenames', { skip: !windows }, async (t) => {
  const controlled = controlledClient();
  const f = await fixture(t, { ...desktopOwned, client: controlled.client });
  try {
    const result = await startDocument(f, controlled, 'AUX.md');
    assert.equal(result.status, 'failed');
    assert.equal(result.error.code, 'invalid-input');
    assert.deepEqual(result.artifacts, []);
    assert.deepEqual(await readdir(documents(f)), []);
  } finally {
    controlled.close();
    await f.close();
  }
});
