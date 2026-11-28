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
const directory = (status, revision = null, entries = [], source) => ({
  status,
  revision,
  models: entries,
  ...(source === undefined ? {} : { source }),
});
const button = (surface, name) => surface.getByRole('button', { name, exact: true });
const picker = (page) => page.getByRole('region', { name: 'Magpie 模型' });
const select = (surface) => surface.getByRole('combobox', { name: '文本模型' });
const sourceSelect = (surface) => surface.getByRole('combobox', { name: 'Magpie 模型来源' });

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
export function createAgent(pages) {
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
  // 全新资料和 Main 一样已经欠着本地模型这一步，之后每步只改它自己那一段。
  let deployment = { mode: 'unset', timestamp: 0, pendingLocalModel: true };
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
    gatewayCatalog: ok(directory('unlinked', null, [], 'local-gateway')),
    readPause: null,
    testPause: null,
    voicePause: null,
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
    // 桌宠重新拉起本地服务时的投影：还没连上，也没有连接可以认领。
    starting: () =>
      update({
        phase: 'idle',
        connectionId: null,
        confirmedAt: null,
        snapshot: null,
        localAgent: { phase: 'starting', error: null },
      }),
    apply: () => updateModel({ applied: binding() }),
    setCheck: (status, commandId, evidence, error) =>
      updateModel({ check: check(status, binding(), commandId, evidence, error) }),
    setAvailability: (available) =>
      updateModel({
        connectors: [
          { ...model.connectors[0], magpie: { ...model.connectors[0].magpie, available } },
        ],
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
        deployment = { ...deployment, mode: 'local', timestamp: deployment.timestamp + 1 };
        await notify('deployment');
        return ok(deployment);
      }
      if (input.connectionId !== state.connectionId || state.phase !== 'live')
        return fail('stale-owner');
      switch (method) {
        case 'readMagpieCatalog': {
          const current = input.source === 'local-gateway' ? agent.gatewayCatalog : agent.catalog;
          await agent.readPause?.(page, input.source);
          return current;
        }
        case 'saveModel': {
          const { command } = input;
          const [connector] = model.connectors;
          const direct = command.magpie.source === 'local-gateway';
          const catalog = (direct ? agent.gatewayCatalog : agent.catalog).value;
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
                magpie: { available: true, ...(direct ? { source: 'local-gateway' } : {}) },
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
          deployment = { mode: 'local', timestamp: 2, pendingLocalVoice: true };
          await notify('deployment');
          return ok(deployment);
        case 'completeLocalVoiceSetup':
          assert.equal(deployment.pendingLocalVoice, true);
          await agent.voicePause?.();
          // 暂停期间换了绑定，旧连接上的收尾不能落到新连接。
          if (input.connectionId !== state.connectionId || state.phase !== 'live')
            return fail('stale-owner');
          deployment = { mode: 'local', timestamp: 3 };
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
      await expect(sourceSelect(form)).toHaveValue('');
      await expect(select(form)).toBeDisabled();
      assert.deepEqual(agent.records('readMagpieCatalog'), []);
      await sourceSelect(form).selectOption({ label: '本机 Magpie' });
      await expect(form.getByRole('status')).toContainText('请启动本机 Magpie');
      assert.deepEqual(agent.records('readMagpieCatalog', 'pet').at(-1).input, {
        connectionId: 'agent-a',
        source: 'local-gateway',
      });
      await sourceSelect(form).selectOption({ label: 'Pet Agent 专属目录' });
      await expect(form.getByRole('status')).toContainText('请在 Magpie 中连接桌宠 Agent');
      assert.deepEqual(agent.records('readMagpieCatalog', 'pet').at(-1).input, {
        connectionId: 'agent-a',
        source: 'handoff',
      });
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
      await expect(sourceSelect(picker(settings))).toHaveValue('');
      await expect(select(picker(settings))).toBeDisabled();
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
      const form = picker(pet);
      await sourceSelect(form).selectOption('handoff');
      await expect(select(form)).toBeEnabled();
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
        magpie: { source: 'handoff', catalogRevision: 'catalog-2', modelId: alpha },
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
        source: 'handoff',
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

    await step('相同模型换用本机目录仍须重新保存并验证，重载后按已保存来源读回', async () => {
      const form = picker(pet);
      const bubble = pet.getByTestId('pet-bubble');
      await expect(sourceSelect(form)).toHaveValue('handoff');
      await button(form, '测试连接').click();
      await expect(form.getByRole('status')).toContainText('正在测试连接');
      const priorTest = agent.records('testModel', 'pet').at(-1).input.command;
      await agent.setCheck('verified', priorTest.commandId, 'network');
      await expect(button(form, '继续')).toBeEnabled();

      const pendingRead = Promise.withResolvers();
      const reads = agent.records('readMagpieCatalog', 'pet').length;
      const handoff = agent.catalog;
      agent.catalog = ok(directory('ready', 'handoff-late', [{ id: alpha, label: '旧目录模型' }]));
      agent.gatewayCatalog = ok(
        directory('ready', 'gateway-1', [{ id: alpha, label: 'Alpha 本机模型' }], 'local-gateway'),
      );
      agent.readPause = (page, source) =>
        page === 'pet' && source === 'handoff' ? pendingRead.promise : undefined;
      try {
        await button(form, '刷新目录').click();
        await expect.poll(() => agent.records('readMagpieCatalog', 'pet').length).toBe(reads + 1);
        await sourceSelect(form).selectOption('local-gateway');
        await expect(select(form).getByRole('option', { name: 'Alpha 本机模型' })).toHaveCount(1);
        await expect(select(form)).toHaveValue('');
      } finally {
        agent.catalog = handoff;
        agent.readPause = null;
        pendingRead.resolve();
      }

      await select(form).selectOption(alpha);
      await expect(button(form, '测试连接')).toBeDisabled();
      await expect(button(form, '继续')).toBeDisabled();
      await button(form, '保存选择').click();
      await expect(form.getByRole('status')).toContainText('正在等待 Agent 应用模型');
      const { command } = agent.records('saveModel', 'pet').at(-1).input;
      assert.equal(command.expectedConfigRevision, priorTest.expectedConfigRevision);
      assert.deepEqual(command.magpie, {
        source: 'local-gateway',
        catalogRevision: 'gateway-1',
        modelId: alpha,
      });
      await expect(picker(settings)).toContainText(`已保存模型：${alpha}（本机 Magpie）`);
      await expect(button(form, '测试连接')).toBeDisabled();
      await agent.apply();
      await pet.reload();
      await button(bubble, '继续').click();
      await expect(sourceSelect(form)).toHaveValue('local-gateway');
      await expect(select(form)).toHaveValue(alpha);
      assert.deepEqual(agent.records('readMagpieCatalog', 'pet').at(-1).input, {
        connectionId: 'agent-c',
        source: 'local-gateway',
      });
      await expect(button(form, '测试连接')).toBeEnabled();
      await expect(button(form, '继续')).toBeDisabled();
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
      // 模型验证通过后气泡停在语音步骤，跳过它才算收尾。
      await expect(bubble).toContainText('为 Agent 配置语音输入和输出。');
      await expect(button(bubble, invitationLabel)).toHaveCount(0);
      assert.deepEqual(
        agent.records('completeAgentSetup').map(({ input }) => input),
        [
          { connectionId: 'agent-c', commandId: networkId },
          { connectionId: 'agent-c', commandId: networkId },
        ],
      );
      assert.deepEqual(await pet.evaluate(() => window.__settingsOpenRequests), []);
    });

    await step('语音步骤在重载、重连和换绑后仍接当前连接，旧提交不能替新连接收尾', async () => {
      const bubble = pet.getByTestId('pet-bubble');
      const skip = () => button(bubble, '跳过');
      // 保存或跳过之前重载：持久标记把气泡停回语音步骤，这里没有普通「继续」能结束它。
      await pet.reload();
      await expect(skip()).toBeVisible();
      await expect(button(bubble, '保存')).toBeVisible();
      await expect(button(bubble, '继续')).toHaveCount(0);

      // 本地没连上时，语音步骤给的是本地失败重试和启动进度，连上后表单自己回来。
      await agent.disconnect();
      await expect(
        bubble.getByText('本地 Agent 已启动，但没能连上。', { exact: true }),
      ).toBeVisible();
      await expect(button(bubble, '继续')).toHaveCount(0);
      await expect(skip()).toHaveCount(0);
      await button(bubble, '重新连接').click();
      // 重试只重新拉起本地服务，欠着的语音步骤跟着记录留下。
      await expect.poll(() => agent.records('setDeploymentChoice').length).toBe(2);
      await agent.starting();
      await expect(bubble.getByText('正在启动本地 Agent…', { exact: true })).toBeVisible();
      await expect(skip()).toHaveCount(0);
      await expect(button(bubble, '继续')).toHaveCount(0);
      await agent.connect('agent-d');
      await expect(skip()).toBeVisible();

      // 同页换绑定：表单留在原地，收尾认的是换过来的那条连接。
      await agent.connect('agent-e');
      await expect(skip()).toBeVisible();
      const pause = Promise.withResolvers();
      agent.voicePause = () => pause.promise;
      try {
        await skip().click();
        await expect.poll(() => agent.records('completeLocalVoiceSetup').length).toBe(1);
        // 提交在途时换绑定：旧连接上的收尾不能落到新连接。
        await agent.connect('agent-f');
        pause.resolve();
        await expect(bubble.getByText('没能完成语音步骤，请重试。').first()).toBeVisible();
        await expect(button(bubble, invitationLabel)).toHaveCount(0);
        await expect(skip()).toBeEnabled();
      } finally {
        agent.voicePause = null;
        pause.resolve();
      }
      await skip().click();
      await expect(button(bubble, invitationLabel)).toBeVisible();
      assert.deepEqual(
        agent.records('completeLocalVoiceSetup').map(({ input }) => input),
        [{ connectionId: 'agent-e' }, { connectionId: 'agent-f' }],
      );
    });

    await step('完成后设置页可独立读回和修改', async () => {
      const bubble = pet.getByTestId('pet-bubble');
      await pet.reload();
      await pet.waitForFunction(() => window.__pluginListReplies > 0);
      await expect(picker(pet)).toHaveCount(0);
      await expect(button(pet, '自动部署本地 Agent')).toHaveCount(0);
      await expect(bubble.getByText('已连接本地 Agent。', { exact: true })).toHaveCount(0);
      await settings.reload();
      await settings.getByTestId('nav-model').click();
      const settingsForm = picker(settings);
      await expect(sourceSelect(settingsForm)).toHaveValue('local-gateway');
      await expect(select(settingsForm)).toHaveValue(alpha);
      assert.deepEqual(agent.records('readMagpieCatalog', 'console').at(-1).input, {
        // 设置页按当前绑定读目录，上一轮换绑后就是最后连上的那条连接。
        connectionId: 'agent-f',
        source: 'local-gateway',
      });
      await sourceSelect(settingsForm).selectOption('handoff');
      await expect(select(settingsForm)).toBeEnabled();
      await expect(select(settingsForm)).toHaveValue('');
      await expect(button(settingsForm, '测试连接')).toBeDisabled();
      await select(settingsForm).selectOption(alpha);
      await expect(button(settingsForm, '保存选择')).toBeEnabled();
      await sourceSelect(settingsForm).selectOption('local-gateway');
      await expect(select(settingsForm)).toHaveValue(alpha);
      agent.gatewayCatalog = ok(directory('ready', 'gateway-2', models, 'local-gateway'));

      const readsBeforeManualConfig = agent.records('readMagpieCatalog', 'console').length;
      await agent.setManualModel(beta);
      await expect(sourceSelect(settingsForm)).toHaveValue('');
      await expect(select(settingsForm)).toBeDisabled();
      assert.equal(agent.records('readMagpieCatalog', 'console').length, readsBeforeManualConfig);
      await sourceSelect(settingsForm).selectOption('local-gateway');
      await select(settingsForm).selectOption(beta);
      await button(settingsForm, '保存选择').click();
      await expect(settingsForm).toContainText(`已保存模型：${beta}（本机 Magpie）`);
      assert.deepEqual(agent.records('saveModel', 'console')[0].input.command.magpie, {
        source: 'local-gateway',
        catalogRevision: 'gateway-2',
        modelId: beta,
      });
      assert.equal(agent.records('testModel', 'console').length, 1);
      await settings.getByTestId('model-open').click();
      await expect(settings.getByRole('dialog')).toBeVisible();
    });
  } finally {
    await Promise.all(pages.map((page) => page.close()));
  }
}
