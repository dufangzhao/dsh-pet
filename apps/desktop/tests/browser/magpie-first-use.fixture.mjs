/* global window */
import assert from 'node:assert/strict';

const connectorId = 'pet.model-connection-magpie/magpie';
const models = [
  { id: 'fixture/provider/model-alpha', label: 'Alpha 示例模型' },
  { id: 'fixture/provider/model-beta', label: 'Beta 示例模型' },
];
const [alpha, beta] = models.map(({ id }) => id);
const ok = (value) => ({ ok: true, value });
const fail = (code) => ({ ok: false, error: { code, retryable: true } });
const directory = (status, revision = null, entries = []) => ({
  status,
  revision,
  models: entries,
});
const button = (surface, name) => surface.getByRole('button', { name, exact: true });
const picker = (page) => page.getByRole('region', { name: 'Magpie 模型' });
const select = (surface) => surface.getByRole('combobox', { name: '选择 Magpie 模型' });

function check(state, binding = null, commandId = null, evidence = null, error = null) {
  return {
    state,
    commandId,
    binding,
    evidence,
    error,
    startedAt: null,
    checkedAt: null,
    elapsedMs: null,
  };
}

/** Both production renderers read the same Main/service state through separate bridge subscriptions. */
function createAgent(pages) {
  let state = {
    version: 1,
    source: 'ready',
    revision: 1,
    mode: null,
    localAgent: { phase: 'stopped', error: null },
    phase: 'idle',
    baseUrl: '',
    configRevision: 0,
    connectionId: null,
    confirmedAt: null,
    snapshot: null,
    pending: [],
    error: null,
  };
  let deployment = { mode: 'unset', timestamp: 0 };
  let model = {
    profileRevision: 1,
    desired: { mode: 'scripted', connectorId },
    applied: null,
    enabled: false,
    connectors: [
      {
        id: connectorId,
        label: 'Magpie',
        synthetic: false,
        configRevision: 0,
        settings: null,
        model: null,
        credential: {
          required: false,
          available: true,
          writable: false,
          source: 'local-client-id',
          version: 'client-1',
        },
      },
    ],
    check: check('unconfigured'),
    error: null,
  };
  const calls = [];

  async function notify(event) {
    await Promise.all(
      pages.map((page) => page.evaluate((kind) => window.__agentFixtureChanged(kind), event)),
    );
  }

  async function update(patch) {
    state = { ...state, ...patch, revision: state.revision + 1 };
    await notify('state');
  }

  function binding() {
    const [connector] = model.connectors;
    return {
      connectorId,
      configRevision: connector.configRevision,
      credentialVersion: connector.credential.version,
    };
  }

  async function updateModel(patch) {
    model = { ...model, ...patch };
    if (state.snapshot !== null) await update({ snapshot: { ...state.snapshot, model } });
  }

  const agent = {
    catalog: ok(directory('unlinked')),
    readPause: null,
    testPause: null,
    failNextCompletion: false,
    records: (method, page) =>
      calls.filter((call) => call.method === method && (!page || call.page === page)),
    async connect(connectionId) {
      await update({
        mode: 'local-host',
        localAgent: { phase: 'running', error: null },
        baseUrl: 'http://127.0.0.1:4120',
        configRevision: 1,
        connectionId,
        confirmedAt: 1,
        phase: 'live',
        snapshot: {
          protocolVersion: 1,
          cursor: 1,
          epoch: 'fixture-magpie',
          now: 1,
          agent: {
            id: 'fixture-agent',
            name: '助手',
            profileRevision: 1,
            harness: 'fixture',
            mode: 'scripted',
            status: 'ready',
            error: null,
          },
          model,
          messages: [],
          tasks: [],
          facts: [],
          plugins: [],
        },
      });
    },
    disconnect: () => update({ phase: 'offline', connectionId: null, snapshot: null }),
    apply: () => updateModel({ applied: binding() }),
    setCheck: (status, commandId, evidence, error) =>
      updateModel({ check: check(status, binding(), commandId, evidence, error) }),
    setAvailability: (available) =>
      updateModel({
        connectors: [{ ...model.connectors[0], magpie: { available } }],
      }),
    async changeCredential(version) {
      const [connector] = model.connectors;
      await updateModel({
        applied: { ...binding(), credentialVersion: version },
        connectors: [{ ...connector, credential: { ...connector.credential, version } }],
      });
    },
    async setManualModel(modelId) {
      const [connector] = model.connectors;
      await updateModel({
        connectors: [
          {
            ...connector,
            model: modelId,
            magpie: undefined,
            configRevision: connector.configRevision + 1,
          },
        ],
        applied: null,
        check: check('configured'),
      });
    },
    async call(page, method, input) {
      if (method === 'getState') return ok(state);
      if (method === 'getDeploymentChoice') return ok(deployment);
      calls.push({ page, method, input });
      if (method === 'setDeploymentChoice') {
        assert.equal(input, 'local');
        deployment = { mode: 'local', timestamp: 1, pendingLocalModel: true };
        await notify('deployment');
        return ok(deployment);
      }
      if (input.connectionId !== state.connectionId || state.phase !== 'live')
        return fail('stale-owner');
      switch (method) {
        case 'readMagpieCatalog': {
          const current = agent.catalog;
          await agent.readPause?.(page);
          return current;
        }
        case 'saveModel': {
          const { command } = input;
          const [connector] = model.connectors;
          const catalog = agent.catalog.value;
          if (
            command.expectedProfileRevision !== model.profileRevision ||
            command.expectedConfigRevision !== connector.configRevision ||
            command.magpie.catalogRevision !== catalog?.revision ||
            !catalog.models.some(({ id }) => id === command.magpie.modelId)
          )
            return fail('conflict');
          await updateModel({
            profileRevision: model.profileRevision + 1,
            desired: { mode: 'model', connectorId },
            enabled: true,
            applied: null,
            connectors: [
              {
                ...connector,
                configRevision: connector.configRevision + 1,
                model: command.magpie.modelId,
                magpie: { available: true },
              },
            ],
            check: check('configured'),
          });
          // A private command response may race ahead of the public snapshot.
          return ok({ ...model, applied: binding() });
        }
        case 'testModel': {
          const { command } = input;
          assert.deepEqual(model.applied, {
            connectorId: command.connectorId,
            configRevision: command.expectedConfigRevision,
            credentialVersion: command.expectedCredentialVersion,
          });
          await agent.setCheck('validating', command.commandId);
          const accepted = model;
          await agent.testPause?.();
          return ok(accepted);
        }
        case 'completeAgentSetup':
          assert.equal(input.commandId, model.check.commandId);
          assert.equal(model.check.state, 'verified');
          assert.equal(model.check.evidence, 'network');
          assert.deepEqual(model.check.binding, model.applied);
          if (agent.failNextCompletion) {
            agent.failNextCompletion = false;
            return fail('not-ready');
          }
          deployment = { mode: 'local', timestamp: 2 };
          await notify('deployment');
          return ok(deployment);
        default:
          throw new Error(`unknown fixture Agent method ${method}`);
      }
    },
  };
  return agent;
}

async function doubleClick(locator) {
  await locator.evaluate((element) => {
    element.click();
    element.click();
  });
}

export async function runMagpieFirstUse({
  browser,
  origin,
  expect,
  step,
  installStubs,
  pageErrors,
  screenshot,
  invitationLabel,
}) {
  const pages = [];
  const agent = createAgent(pages);
  const petUrl = `${origin}/pet/`;
  let pet, settings;
  try {
    await step('全新资料在本地 Agent 连通后，气泡继续进入目录并逐项提示读取状态', async () => {
      pet = await browser.newPage({ viewport: { width: 380, height: 420 } });
      settings = await browser.newPage({ viewport: { width: 1280, height: 960 } });
      pages.push(pet, settings);
      for (const page of pages) page.on('pageerror', (error) => pageErrors.push(String(error)));
      await installStubs(pet, 'pet', { firstUse: true, callAgent: agent.call });
      await installStubs(settings, 'console', { callAgent: agent.call });
      await Promise.all([pet.goto(petUrl), settings.goto(`${origin}/`)]);
      const bubble = pet.getByTestId('pet-bubble');
      await button(bubble, '自动部署本地 Agent').click();
      await expect(bubble.getByText('正在启动本地 Agent…', { exact: true })).toBeVisible();
      await expect(picker(pet)).toHaveCount(0);
      assert.deepEqual(agent.records('readMagpieCatalog'), []);
      await agent.connect('agent-a');
      await expect(bubble.getByText('已连接本地 Agent。', { exact: true })).toBeVisible();
      await expect(picker(pet)).toHaveCount(0);
      await button(bubble, '继续').press('Enter');
      const form = picker(pet);
      await expect(form.getByRole('status')).toContainText('请在 Magpie 中连接桌宠 Agent');
      await expect(select(form)).toBeDisabled();
      for (const [result, text] of [
        [ok(directory('empty', 'empty')), '模型目录为空'],
        [ok(directory('invalid')), '模型目录无效'],
        [fail('network'), '读取 Magpie 模型目录失败'],
        [ok(directory('ready', 'catalog-1', models)), null],
      ]) {
        agent.catalog = result;
        await button(form, '刷新目录').click();
        if (text) {
          await expect(form.getByRole('status')).toContainText(text);
          await expect(button(form, '保存选择')).toBeDisabled();
        }
      }
      await expect(select(form)).toBeEnabled();
      await select(form).hover();
      await expect
        .poll(() => pet.evaluate(async () => (await window.pet.getSnapshot()).value.clickThrough))
        .toBe(false);
      await pet.mouse.move(0, 0);
      await expect
        .poll(() => pet.evaluate(async () => (await window.pet.getSnapshot()).value.clickThrough))
        .toBe(true);
      await expect(select(form).getByRole('option', { name: 'Alpha 示例模型' })).toHaveAttribute(
        'value',
        alpha,
      );
      await expect(button(form, '测试连接')).toBeDisabled();
      await expect(button(form, '继续')).toBeDisabled();
      await expect(button(bubble, invitationLabel)).toHaveCount(0);
      await settings.getByTestId('nav-model').click();
      await expect(select(picker(settings))).toBeEnabled();
      assert.deepEqual(agent.records('testModel'), []);
    });

    await step('关闭未完成的本地引导时不提前显示 QQ 邀请，重开仍可续接', async () => {
      const bubble = pet.getByTestId('pet-bubble');
      const dismiss = bubble.getByTestId('pet-bubble-dismiss');
      const invitation = button(pet, invitationLabel);
      const connected = bubble.getByText('已连接本地 Agent。', { exact: true });

      await dismiss.click();
      await expect(picker(pet)).toHaveCount(0);
      await expect(invitation).toHaveCount(0);

      await pet.reload();
      await expect(connected).toBeVisible();
      await dismiss.click();
      await expect(connected).toHaveCount(0);
      await expect(invitation).toHaveCount(0);
      assert.deepEqual(agent.records('completeAgentSetup'), []);

      await pet.reload();
      await expect(connected).toBeVisible();
      await button(bubble, '继续').click();
      await expect(select(picker(pet))).toBeEnabled();
    });

    await step('目录过期保留完整选择，保存使用修订校验，两窗口等待同一份生效快照', async () => {
      const form = picker(pet);
      await select(form).selectOption(alpha);
      agent.catalog = ok(directory('ready', 'catalog-2', models));
      await button(form, '刷新目录').click();
      await expect(select(form)).toHaveValue(alpha);
      await expect(button(form, '保存选择')).toBeDisabled();
      await button(form, '确认选择').click();
      await doubleClick(button(form, '保存选择'));
      await expect(form.getByRole('status')).toContainText('正在等待 Agent 应用模型');
      await expect(picker(settings)).toContainText(`已保存模型：${alpha}`);
      const matches = agent.records('saveModel');
      assert.equal(matches.length, 1);
      const { commandId, ...command } = matches[0].input.command;
      assert.ok(commandId);
      assert.equal(matches[0].input.connectionId, 'agent-a');
      assert.deepEqual(command, {
        expectedProfileRevision: 1,
        connectorId,
        expectedConfigRevision: 0,
        mode: 'model',
        magpie: { catalogRevision: 'catalog-2', modelId: alpha },
      });
      await expect(button(form, '测试连接')).toBeDisabled();
      await agent.apply();
      await expect(button(form, '测试连接')).toBeEnabled();
      await agent.setAvailability(false);
      agent.catalog = ok(directory('ready', 'catalog-3', [models[1]]));
      await button(form, '刷新目录').click();
      await expect(form.getByRole('status')).toContainText('已不在当前目录中');
      await expect(button(form, '保存选择')).toBeDisabled();
      await expect(button(form, '测试连接')).toBeDisabled();
      assert.deepEqual(agent.records('testModel'), []);
      agent.catalog = ok(directory('ready', 'catalog-4', models));
      await button(form, '刷新目录').click();
      await expect(form.getByRole('status')).toContainText('请重新选择并保存');
      await select(form).selectOption(alpha);
      await button(form, '保存选择').click();
      await expect(form.getByRole('status')).toContainText('正在等待 Agent 应用模型');
      assert.deepEqual(agent.records('saveModel', 'pet').at(-1).input.command.magpie, {
        catalogRevision: 'catalog-4',
        modelId: alpha,
      });
      await agent.apply();
      await expect(button(form, '测试连接')).toBeEnabled();
      await expect(button(form, '改用远端 Agent')).toBeInViewport({ ratio: 0.95 });
      await screenshot(pet.getByTestId('pet-bubble'), 'magpie-first-use-saved.png');
    });

    await step('保存后中断可续接，旧目录和旧连接测试均不能放行', async () => {
      const bubble = pet.getByTestId('pet-bubble');
      await pet.reload();
      await expect(bubble.getByText('已连接本地 Agent。', { exact: true })).toBeVisible();
      await expect(picker(pet)).toHaveCount(0);
      await button(bubble, '继续').click();
      const form = picker(pet);
      await expect(select(form)).toHaveValue(alpha);

      const pauseRead = Promise.withResolvers();
      const earlierReads = agent.records('readMagpieCatalog', 'pet').length;
      agent.catalog = ok(
        directory('ready', 'old-directory', [{ id: 'fixture/old', label: '过期目录占位' }]),
      );
      agent.readPause = (page) => (page === 'pet' ? pauseRead.promise : undefined);
      try {
        await button(form, '刷新目录').click();
        await expect(form.getByRole('status')).toContainText('正在读取');
        await expect
          .poll(() => agent.records('readMagpieCatalog', 'pet').length)
          .toBe(earlierReads + 1);
        await agent.disconnect();
        await expect(form).toHaveCount(0);
        agent.catalog = ok(directory('ready', 'catalog-4', models));
        agent.readPause = null;
        await agent.connect('agent-b');
        await button(bubble, '继续').click();
        await expect(select(form)).toHaveValue(alpha);
      } finally {
        agent.readPause = null;
        pauseRead.resolve();
      }
      await expect(form.getByRole('option', { name: '过期目录占位' })).toHaveCount(0);

      await button(picker(settings), '测试连接').click();
      await expect.poll(() => agent.records('testModel', 'console').length).toBe(1);
      const externalId = agent.records('testModel', 'console')[0].input.command.commandId;
      await agent.setCheck('verified', externalId, 'network');
      await expect(picker(settings).getByRole('status')).toContainText('连接测试通过');
      await expect(button(form, '继续')).toBeDisabled();

      const pauseTest = Promise.withResolvers();
      agent.testPause = () => pauseTest.promise;
      try {
        await doubleClick(button(form, '测试连接'));
        await expect.poll(() => agent.records('testModel', 'pet').length).toBe(1);
        await expect(form.getByRole('status')).toContainText('正在测试连接');
        const lateId = agent.records('testModel', 'pet')[0].input.command.commandId;
        await agent.disconnect();
        await expect(form).toHaveCount(0);
        await agent.setCheck('verified', lateId, 'network');
        await agent.connect('agent-c');
        await button(bubble, '继续').click();
        await expect(select(form)).toHaveValue(alpha);
      } finally {
        agent.testPause = null;
        pauseTest.resolve();
      }
      await expect(button(form, '继续')).toBeDisabled();
      assert.deepEqual(agent.records('completeAgentSetup'), []);
    });

    await step('本次网络测试通过才能完成，失败可重试，设置页可独立读回和修改', async () => {
      const form = picker(pet);
      const bubble = pet.getByTestId('pet-bubble');
      const getLatestTest = () => agent.records('testModel', 'pet').at(-1).input.command.commandId;
      await button(form, '测试连接').click();
      await expect(form.getByRole('status')).toContainText('正在测试连接');
      const failedId = getLatestTest();
      await agent.setCheck('failed', failedId, null, { code: 'network' });
      await expect(form.getByRole('alert')).toContainText('连接测试失败');
      await expect(button(form, '继续')).toBeDisabled();
      await button(form, '测试连接').click();
      await expect(form.getByRole('status')).toContainText('正在测试连接');
      const verifiedId = getLatestTest();
      assert.notEqual(verifiedId, failedId);
      await agent.setCheck('verified', verifiedId, 'synthetic');
      await expect(form.getByRole('status')).toContainText('仍需验证网络连接');
      await expect(button(form, '继续')).toBeDisabled();
      await button(form, '测试连接').click();
      await expect(form.getByRole('status')).toContainText('正在测试连接');
      await agent.setCheck('verified', getLatestTest(), 'network');
      await expect(button(form, '继续')).toBeEnabled();
      await agent.changeCredential('client-2');
      await expect(button(form, '继续')).toBeDisabled();
      await button(form, '测试连接').click();
      await expect(form.getByRole('status')).toContainText('正在测试连接');
      const networkId = getLatestTest();
      await agent.setCheck('verified', networkId, 'network');
      await expect(button(form, '继续')).toBeEnabled();
      agent.failNextCompletion = true;
      await doubleClick(button(form, '继续'));
      await expect(form.getByRole('alert')).toContainText('没能完成 Agent 设置');
      await expect(button(bubble, invitationLabel)).toHaveCount(0);
      await button(form, '继续').click();
      await expect(button(bubble, invitationLabel)).toBeVisible();
      assert.deepEqual(
        agent.records('completeAgentSetup').map(({ input }) => input),
        [
          { connectionId: 'agent-c', commandId: networkId },
          { connectionId: 'agent-c', commandId: networkId },
        ],
      );
      assert.deepEqual(await pet.evaluate(() => window.__settingsOpenRequests), []);
      await pet.reload();
      await pet.waitForFunction(() => window.__pluginListReplies > 0);
      await expect(picker(pet)).toHaveCount(0);
      await expect(button(pet, '自动部署本地 Agent')).toHaveCount(0);
      await expect(bubble.getByText('已连接本地 Agent。', { exact: true })).toHaveCount(0);
      await settings.reload();
      await settings.getByTestId('nav-model').click();
      const settingsForm = picker(settings);
      await expect(select(settingsForm)).toHaveValue(alpha);
      await agent.setManualModel(beta);
      await expect(select(settingsForm)).toHaveValue('');
      await select(settingsForm).selectOption(beta);
      await button(settingsForm, '保存选择').click();
      await expect(settingsForm).toContainText(`已保存模型：${beta}`);
      assert.equal(agent.records('saveModel', 'console')[0].input.command.magpie.modelId, beta);
      assert.equal(agent.records('testModel', 'console').length, 1);
      await settings.getByTestId('model-open').click();
      await expect(settings.getByRole('dialog')).toBeVisible();
    });
  } finally {
    await Promise.all(pages.map((page) => page.close()));
  }
}
