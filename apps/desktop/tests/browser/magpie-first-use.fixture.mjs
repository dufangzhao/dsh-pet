/* global window */
import assert from 'node:assert/strict';

const connectorId = 'pet.model-connection-magpie/magpie';
const manualConnectorId = 'pet.model-connection-manual/manual';
const models = [
  { id: 'fixture/provider/model-alpha', label: 'Alpha 示例模型' },
  { id: 'fixture/provider/model-beta', label: 'Beta 示例模型' },
  ...Array.from({ length: 5 }, (_, index) => ({
    id: `fixture/provider/model-extra-${index}`,
    label: '同名候选',
  })),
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
const picker = (page) => page.getByTestId('magpie-model-picker');
const select = (surface) => surface.getByRole('combobox', { name: '文本模型' });

/**
 * 自定义下拉不是原生 `<select>`：先点触发器展开内联列表，再点 `[data-value]` 选项。
 *
 * 三处细节都是必需的：
 * - 先等触发器可用。原生 `selectOption` 自带这一步；目录刷新期间触发器是禁用的，
 *   直接点会静默落空。
 * - 列表用触发器自己的 `aria-controls` 定位。设置台的下拉会 portal 到 body，
 *   同一页还有别的下拉，按 `last()` 取会抓错；`useId()` 生成的 id 含非 ASCII
 *   字符，只能用属性选择器，不能拼 `#id`。
 * - 用选项自身的 click() 而不是坐标点击：抽屉刚重排过时，坐标点击可能落在已被
 *   替换的节点上，事件就此丢失。
 */
export async function pickOption(combobox, value, expect) {
  if (expect) await expect(combobox).toBeEnabled();
  await combobox.click();
  const listboxId = await combobox.getAttribute('aria-controls');
  if (!listboxId) throw new Error('combobox 没有 aria-controls，无法定位选项列表');
  const option = combobox
    .page()
    .locator(`[id="${listboxId}"] [role="option"][data-value="${value}"]`);
  await option.waitFor({ state: 'visible' });
  await option.evaluate((element) => element.click());
  if (expect) await expect(combobox).toHaveAttribute('data-value', value);
}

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
  let policy = {
    scope: 'workspace-write',
    approval: 'ask',
    workspaceRoot: null,
    preset: 'workspace-ask',
    networkPolicy: 'ask',
    policyEpoch: 1,
    revision: 1,
  };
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
    // 桌宠只剩本机 Magpie 一条来源，目录也只有一份。
    catalog: ok(directory('unlinked', null, [], 'local-gateway')),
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
          agentPolicy: policy,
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
        desired: { mode: 'model', connectorId: manualConnectorId },
        connectors: [
          connector,
          {
            ...connector,
            id: manualConnectorId,
            label: '手动供应商',
            model: modelId,
            magpie: undefined,
            configRevision: 1,
          },
        ],
        applied: { ...binding(), connectorId: manualConnectorId, configRevision: 1 },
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
          const current = agent.catalog;
          await agent.readPause?.(page, input.source);
          return current;
        }
        case 'saveModel': {
          const { command } = input;
          const [connector] = model.connectors;
          const catalog = agent.catalog.value;
          if (
            command.expectedProfileRevision !== model.profileRevision ||
            command.expectedConfigRevision !== connector.configRevision ||
            command.magpie.source !== 'local-gateway' ||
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
                magpie: { available: true, source: 'local-gateway' },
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
          deployment = { mode: 'local', timestamp: 2, pendingLocalWorkspace: true };
          await notify('deployment');
          return ok(deployment);
        case 'useDefaultWorkspace':
          assert.equal(input.expectedRevision, policy.revision);
          policy = {
            ...policy,
            workspaceRoot: 'C:/fixture-profile/workspace',
            revision: policy.revision + 1,
            policyEpoch: policy.policyEpoch + 1,
          };
          await update({ snapshot: { ...state.snapshot, agentPolicy: policy } });
          return ok(policy);
        case 'completeLocalWorkspaceSetup':
          assert.equal(deployment.pendingLocalWorkspace, true);
          assert.equal(input.expectedWorkspaceRoot, policy.workspaceRoot);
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

/**
 * 进入 Magpie 路线。
 *
 * 未验证时入口是选择卡「Magpie 网关」；已经验证通过时按设计只留「更换模型」；
 * 重连后如果路线本来就停在 Magpie，选模型表单已经在了，直接用它。
 */
export async function enterMagpie(bubble, expect) {
  const form = picker(bubble);
  if ((await form.count()) === 0) {
    const route = button(bubble, 'Magpie 网关');
    if ((await route.count()) === 0) await button(bubble, '更换模型').click();
    else await route.click();
  }
  await expect(form).toBeVisible();
  return form;
}
export async function finishWorkspace(bubble, expect) {
  const workspace = bubble.getByTestId('first-run-workspace');
  await workspace.getByTestId('first-run-workspace-default').click();
  await expect(workspace.getByTestId('first-run-workspace-preview')).toHaveText(
    'C:/fixture-profile/workspace',
  );
  const continueButton = workspace.getByTestId('first-run-workspace-continue');
  const repick = await workspace.getByTestId('first-run-workspace-repick').boundingBox();
  const next = await continueButton.boundingBox();
  assert.ok(repick && next, '确认态应同时显示重选和继续按钮');
  assert.ok(Math.abs(repick.y - next.y) < 1, '重选和继续应在同一行');
  assert.ok(Math.abs(repick.width - next.width) < 1, '重选和继续应等宽');
  await continueButton.click();
}

async function expectUnclippedBubble(bubble, expect) {
  await expect
    .poll(() =>
      bubble.evaluate((node) => {
        const wrap = node.closest('.pet-bubble-wrap');
        const content = wrap.closest('.pet-root__content');
        const panel = node.getBoundingClientRect();
        const bounds = content.getBoundingClientRect();
        return {
          excessHeight: Math.max(0, content.scrollHeight - content.clientHeight),
          topClipped: panel.top < bounds.top - 1,
          // 指针尖角向气泡底边外伸约 10px。
          tailClipped: panel.bottom + 10 > Math.min(bounds.bottom + 1, window.innerHeight),
        };
      }),
    )
    .toEqual({ excessHeight: 0, topClipped: false, tailClipped: false });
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
      await pet.addInitScript(() => {
        const ok = (value) => ({ ok: true, value });
        const providerRef = 'pet.asr-magpie/magpie';
        const bindingId = 'fixture-asr';
        const modelRef = 'xiaomi/mimo-v2.5-asr';
        const unsubscribe = () => () => {};
        window.petVoice = {
          version: 1,
          onChanged: unsubscribe,
          getState: async () =>
            ok({
              version: 1,
              revision: 1,
              connectionId: null,
              phase: 'idle',
              captureId: null,
              samples: 0,
              cleanup: 'settled',
              error: null,
            }),
          readVoice: async () =>
            ok({
              version: 1,
              feature: { providerRef, source: 'ready', configRevision: 1, finishMode: 'review' },
              providers: [{ providerRef, bindingId, settings: { modelRef } }],
            }),
          readAsrCatalog: async () =>
            ok({
              providerRef,
              bindingId,
              candidates: [modelRef, 'fixture/alternate-asr'].map((ref) => ({
                modelRef: ref,
                label: ref,
                role: 'asr',
                classification: 'metadata',
                protocol: 'mimo-native',
                selectable: true,
                reason: null,
              })),
            }),
        };
        window.petSharedSpeech = {
          version: 1,
          onChanged: unsubscribe,
          onAudio: unsubscribe,
          getState: async () => ok({ source: 'ready', phase: 'idle', connectionId: null }),
          readSpeech: async () =>
            ok({
              version: 1,
              feature: { providerRef: null, source: 'disabled', configRevision: 1 },
              providers: [],
            }),
        };
      });
      await Promise.all([pet.goto(petUrl), settings.goto(`${origin}/`)]);
      const bubble = pet.getByTestId('pet-bubble');
      await button(bubble, '本地部署').click();
      await expect(bubble.getByText('正在启动本地 Agent…', { exact: true })).toBeVisible();
      await expect(picker(pet)).toHaveCount(0);
      assert.deepEqual(agent.records('readMagpieCatalog'), []);
      await agent.connect('agent-a');
      await expect(bubble.getByText('已连接本地 Agent。', { exact: true })).toBeVisible();
      await expect(picker(pet)).toHaveCount(0);
      await button(bubble, '继续').press('Enter');
      const form = await enterMagpie(bubble, expect);
      // 选中 Magpie 路线后自动读取本机目录。
      await expect(form.getByRole('combobox', { name: 'Magpie 模型来源' })).toHaveCount(0);
      await expect.poll(() => agent.records('readMagpieCatalog', 'pet').length).toBe(1);
      await expect(form.getByRole('status')).toContainText('请启动本机 Magpie');
      assert.deepEqual(agent.records('readMagpieCatalog', 'pet').at(-1).input, {
        connectionId: 'agent-a',
        source: 'local-gateway',
      });
      await expect(select(form)).toBeDisabled();
      for (const [result, text] of [
        [ok(directory('empty', 'empty', [], 'local-gateway')), '模型目录为空'],
        [ok(directory('invalid', null, [], 'local-gateway')), '模型目录无效'],
        [fail('network'), '读取 Magpie 模型目录失败'],
        [ok(directory('ready', 'catalog-1', models, 'local-gateway')), null],
      ]) {
        agent.catalog = result;
        await button(form, '重新获取模型').click();
        if (text) {
          await expect(form.getByRole('status')).toContainText(text);
          await expect(select(form)).toBeDisabled();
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
      await expect(select(form).getByRole('option', { name: 'Alpha 示例模型' })).toHaveCount(0);
      await select(form).click();
      await expect(pet.getByRole('option', { name: 'Alpha 示例模型' })).toHaveAttribute(
        'data-value',
        alpha,
      );
      await pet.keyboard.press('Escape');
      await expect(button(form, '测试')).toBeDisabled();
      await expect(button(form, '继续')).toBeDisabled();
      await expect(button(bubble, invitationLabel)).toHaveCount(0);
      // 设置页同样只有一条来源，且与气泡共用同一份目录。
      await settings.getByTestId('nav-model').click();
      await expect(select(picker(settings))).toBeEnabled();
      assert.deepEqual(agent.records('testModel'), []);
    });

    await step('关闭未完成的本地引导时不提前显示 QQ 邀请，重开仍可续接', async () => {
      const bubble = pet.getByTestId('pet-bubble');
      const dismiss = bubble.getByTestId('pet-bubble-dismiss');
      const invitation = button(pet, invitationLabel);
      const route = button(bubble, 'Magpie 网关');

      await dismiss.click();
      await expect(picker(pet)).toHaveCount(0);
      await expect(invitation).toHaveCount(0);

      await pet.reload();
      await expect(route).toBeVisible();
      await dismiss.click();
      await expect(route).toHaveCount(0);
      await expect(invitation).toHaveCount(0);
      assert.deepEqual(agent.records('completeAgentSetup'), []);

      await pet.getByTestId('pet-avatar').press('Shift+F10');
      await pet.getByTestId('pet-menu-resume-first-run').click();
      const form = await enterMagpie(bubble, expect);
      await expect(select(form)).toBeEnabled();
    });

    await step('选中即保存并等同一份生效快照，目录变化如实反映在状态里', async () => {
      const form = picker(pet);
      await pickOption(select(form), alpha, expect);
      await expect.poll(() => agent.records('saveModel', 'pet').length).toBe(1);
      const { commandId, ...command } = agent.records('saveModel', 'pet')[0].input.command;
      assert.ok(commandId);
      assert.equal(agent.records('saveModel', 'pet')[0].input.connectionId, 'agent-a');
      assert.deepEqual(command, {
        expectedProfileRevision: 1,
        connectorId,
        expectedConfigRevision: 0,
        mode: 'model',
        magpie: { source: 'local-gateway', catalogRevision: 'catalog-1', modelId: alpha },
      });
      // 对齐已保存的快照后可以再选，测试仍须等待 Agent 应用。
      await expect(form.getByRole('status')).toContainText('已保存，正在等待 Agent 应用模型');
      await expect(select(form)).toBeEnabled();
      await expect(select(form)).toHaveAttribute('data-value', alpha);
      await expect(button(form, '测试')).toBeDisabled();
      await agent.apply();
      await expect(form.getByRole('status')).toContainText('Agent 已应用模型');
      await expect(button(form, '测试')).toBeEnabled();

      // 刷新目录不会把已保存的模型弄丢，也不会顺手再写一次。
      agent.catalog = ok(directory('ready', 'catalog-2', models, 'local-gateway'));
      await button(form, '重新获取模型').click();
      await expect(select(form)).toHaveAttribute('data-value', alpha);
      await expect(form.getByRole('status')).toContainText('Agent 已应用模型');
      assert.equal(agent.records('saveModel', 'pet').length, 1);

      // 模型从目录里消失：说清它不在目录中，并且不给一个测不了的测试按钮。
      agent.catalog = ok(directory('ready', 'catalog-3', [models[1]], 'local-gateway'));
      await button(form, '重新获取模型').click();
      await expect(form.getByRole('status')).toContainText('已不在当前目录中');
      await expect(button(form, '测试')).toBeDisabled();
      assert.deepEqual(agent.records('testModel'), []);

      // 目录回来后改选另一个模型：保存用的正是这份新目录的修订号。
      agent.catalog = ok(directory('ready', 'catalog-4', models, 'local-gateway'));
      await button(form, '重新获取模型').click();
      await pickOption(select(form), beta, expect);
      await expect.poll(() => agent.records('saveModel', 'pet').length).toBe(2);
      assert.deepEqual(agent.records('saveModel', 'pet').at(-1).input.command.magpie, {
        source: 'local-gateway',
        catalogRevision: 'catalog-4',
        modelId: beta,
      });
      await pickOption(select(form), alpha, expect);
      await expect.poll(() => agent.records('saveModel', 'pet').length).toBe(3);
      assert.deepEqual(agent.records('saveModel', 'pet').at(-1).input.command.magpie, {
        source: 'local-gateway',
        catalogRevision: 'catalog-4',
        modelId: alpha,
      });
      await agent.apply();
      await expect(button(form, '测试')).toBeEnabled();
      await expect(button(form, '继续')).toBeInViewport({ ratio: 0.95 });
      await screenshot(pet.getByTestId('pet-bubble'), 'magpie-first-use-saved.png');
    });

    await step('真实默认窗口 420×540 拿到完整内宽，老视口 380×420 也不裁切', async () => {
      const bubble = pet.getByTestId('pet-bubble');
      const form = picker(pet);
      const measure = () =>
        bubble.evaluate((node) => {
          const wrap = node.closest('.pet-bubble-wrap');
          const panel = wrap?.querySelector('.pet-popover');
          if (!panel) throw new Error('找不到引导气泡外框');
          const box = panel.getBoundingClientRect();
          // 真正要防的是「内容画到气泡框外」。右边缘取描边内沿：关闭按钮按设计
          // 用 margin-right: -4px 咬进内边距，那不是溢出。
          const right =
            box.right - Number.parseFloat(window.getComputedStyle(panel).borderRightWidth);
          const spilling = [...node.querySelectorAll('*')].filter(
            (child) => child.getBoundingClientRect().right > right + 1,
          );
          return {
            wrap: Math.round(wrap.getBoundingClientRect().width),
            inner: panel.clientWidth,
            spilling: spilling.map(
              (child) => `${child.tagName.toLowerCase()}.${child.className || '-'}`,
            ),
            bottom: Math.round(box.bottom),
          };
        });

      // 新默认尺寸：气泡上限 376px，减去 1.5px 边线与 16px 内边距后净宽约 325px。
      await pet.setViewportSize({ width: 420, height: 540 });
      await expect.poll(async () => (await measure()).inner).toBeGreaterThanOrEqual(320);
      const wide = await measure();
      assert.ok(wide.wrap <= 376, `420×540 下气泡宽 ${wide.wrap}px 超过 376px 上限`);
      assert.deepEqual(wide.spilling, [], '420×540 下有元素画到气泡框外');
      // 气泡本体不能被窗口底边裁掉；内部超出的部分靠 .pet-root__content 滚动可达。
      assert.ok(wide.bottom <= 540, `420×540 下气泡底边 ${wide.bottom}px 超出窗口`);
      await screenshot(bubble, 'magpie-first-use-420x540.png');
      await select(form).click();
      const search = form.getByRole('searchbox');
      await expect(search).toBeVisible();
      await expect(search).toBeFocused();
      await expectUnclippedBubble(bubble, expect);
      await expect(button(form, '继续')).toBeInViewport({ ratio: 1 });
      await expect(bubble.locator('.pet-speech__live')).toContainText('测试通过后继续。');
      await screenshot(
        pet.locator('.pet-bubble-wrap[data-onboarding="true"]'),
        'magpie-dropdown-420x540.png',
      );
      await search.fill('model-extra-4');
      await expect(form.getByRole('option')).toHaveCount(1);
      await expect(form.getByRole('option')).toBeInViewport({ ratio: 1 });
      await search.press('Escape');

      // 老视口只保证不裁切：内容区仍 252px，按设计允许滚动。
      await pet.setViewportSize({ width: 380, height: 420 });
      await expect.poll(async () => (await measure()).inner).toBeGreaterThanOrEqual(300);
      const narrow = await measure();
      assert.ok(narrow.wrap <= 356, `380×420 下气泡宽 ${narrow.wrap}px 超过 356px 上限`);
      assert.deepEqual(narrow.spilling, [], '380×420 下有元素画到气泡框外');
      assert.ok(narrow.bottom <= 420, `380×420 下气泡底边 ${narrow.bottom}px 超出窗口`);
      // 滚到底之后主 CTA 必须整颗露出——不能有永远够不到的死角。
      await pet.locator('.pet-root__content').evaluate((node) => {
        node.scrollTop = node.scrollHeight;
      });
      await expect(button(form, '继续')).toBeInViewport({ ratio: 1 });
      await screenshot(bubble, 'magpie-first-use-380x420.png');
    });

    await step('保存后中断可续接，旧目录和旧连接测试均不能放行', async () => {
      const bubble = pet.getByTestId('pet-bubble');
      await pet.reload();
      await expect(picker(pet)).toHaveCount(0);
      const form = await enterMagpie(bubble, expect);
      await expect(select(form)).toHaveAttribute('data-value', alpha);

      const pauseRead = Promise.withResolvers();
      const earlierReads = agent.records('readMagpieCatalog', 'pet').length;
      agent.catalog = ok(
        directory(
          'ready',
          'old-directory',
          [{ id: 'fixture/old', label: '过期目录占位' }],
          'local-gateway',
        ),
      );
      agent.readPause = (page) => (page === 'pet' ? pauseRead.promise : undefined);
      try {
        await button(form, '重新获取模型').click();
        await expect(form.getByRole('status')).toContainText('正在读取');
        await expect
          .poll(() => agent.records('readMagpieCatalog', 'pet').length)
          .toBe(earlierReads + 1);
        await agent.disconnect();
        await expect(form).toHaveCount(0);
        agent.catalog = ok(directory('ready', 'catalog-4', models, 'local-gateway'));
        agent.readPause = null;
        await agent.connect('agent-b');
        await enterMagpie(bubble, expect);
        await expect(select(form)).toHaveAttribute('data-value', alpha);
      } finally {
        agent.readPause = null;
        pauseRead.resolve();
      }
      await expect(form.getByRole('option', { name: '过期目录占位' })).toHaveCount(0);

      // 别的窗口测通过，不能替这一页收尾。
      await button(picker(settings), '测试连接').click();
      await expect.poll(() => agent.records('testModel', 'console').length).toBe(1);
      const externalId = agent.records('testModel', 'console')[0].input.command.commandId;
      await agent.setCheck('verified', externalId, 'network');
      await expect(picker(settings).getByRole('status')).toContainText('连接测试通过');
      await expect(button(form, '继续')).toBeDisabled();

      const pauseTest = Promise.withResolvers();
      agent.testPause = () => pauseTest.promise;
      try {
        await doubleClick(button(form, '测试'));
        await expect.poll(() => agent.records('testModel', 'pet').length).toBe(1);
        await expect(form.getByRole('status')).toContainText('正在测试连接');
        const lateId = agent.records('testModel', 'pet')[0].input.command.commandId;
        await agent.disconnect();
        await expect(form).toHaveCount(0);
        await agent.setCheck('verified', lateId, 'network');
        await agent.connect('agent-c');
        await enterMagpie(bubble, expect);
        await expect(select(form)).toHaveAttribute('data-value', alpha);
      } finally {
        agent.testPause = null;
        pauseTest.resolve();
      }
      await expect(button(form, '继续')).toBeDisabled();
      assert.deepEqual(agent.records('completeAgentSetup'), []);
    });

    await step('重载后按已保存的本机目录读回，测试仍需本页重新发起', async () => {
      const form = picker(pet);
      const bubble = pet.getByTestId('pet-bubble');
      await button(form, '测试').click();
      await expect(form.getByRole('status')).toContainText('正在测试连接');
      const priorTest = agent.records('testModel', 'pet').at(-1).input.command;
      await agent.setCheck('verified', priorTest.commandId, 'network');
      await expect(button(form, '继续')).toBeEnabled();

      // 同页刷新目录：已保存的模型还在，但验证仍属于刚测过的那个绑定。
      agent.catalog = ok(directory('ready', 'catalog-5', models, 'local-gateway'));
      await button(form, '重新获取模型').click();
      await expect(select(form)).toHaveAttribute('data-value', alpha);
      await expect(button(form, '继续')).toBeEnabled();

      await pet.reload();
      await enterMagpie(bubble, expect);
      await expect(select(form)).toHaveAttribute('data-value', alpha);
      assert.deepEqual(agent.records('readMagpieCatalog', 'pet').at(-1).input, {
        connectionId: 'agent-c',
        source: 'local-gateway',
      });
      await expect(button(form, '测试')).toBeEnabled();
      // 重载之后这一页没有自己的测试证据，收尾仍要重新验一次。
      await expect(button(form, '继续')).toBeDisabled();
    });

    await step('本次网络测试通过才能完成，失败可重试，设置页可独立读回和修改', async () => {
      const form = picker(pet);
      const bubble = pet.getByTestId('pet-bubble');
      const getLatestTest = () => agent.records('testModel', 'pet').at(-1).input.command.commandId;
      await button(form, '测试').click();
      await expect(form.getByRole('status')).toContainText('正在测试连接');
      const failedId = getLatestTest();
      await agent.setCheck('failed', failedId, null, { code: 'network' });
      await expect(form.getByRole('alert')).toContainText('连接测试失败');
      await expect(button(form, '继续')).toBeDisabled();
      await button(form, '测试').click();
      await expect(form.getByRole('status')).toContainText('正在测试连接');
      const verifiedId = getLatestTest();
      assert.notEqual(verifiedId, failedId);
      await agent.setCheck('verified', verifiedId, 'synthetic');
      await expect(form.getByRole('status')).toContainText('仍需验证网络连接');
      await expect(button(form, '继续')).toBeDisabled();
      await button(form, '测试').click();
      await expect(form.getByRole('status')).toContainText('正在测试连接');
      await agent.setCheck('verified', getLatestTest(), 'network');
      await expect(button(form, '继续')).toBeEnabled();
      await agent.changeCredential('client-2');
      await expect(button(form, '继续')).toBeDisabled();
      await button(form, '测试').click();
      await expect(form.getByRole('status')).toContainText('正在测试连接');
      const networkId = getLatestTest();
      await agent.setCheck('verified', networkId, 'network');
      await expect(button(form, '继续')).toBeEnabled();
      agent.failNextCompletion = true;
      await doubleClick(button(form, '继续'));
      await expect(form.getByRole('alert')).toContainText('没能完成 Agent 设置');
      await expect(button(bubble, invitationLabel)).toHaveCount(0);
      await button(form, '继续').click();
      await pet.setViewportSize({ width: 420, height: 540 });
      await finishWorkspace(bubble, expect);
      await expect(bubble).toContainText('为 Agent 配置语音输入和输出。');
      const asr = bubble.getByTestId('voice-model-asr');
      await expect(asr).toHaveValue('xiaomi/mimo-v2.5-asr');
      await expect(bubble.getByTestId('voice-model-tts')).toHaveCount(0);
      await expectUnclippedBubble(bubble, expect);
      await expect(button(bubble, '跳过')).toBeInViewport({ ratio: 1 });
      await expect(button(bubble, '保存')).toBeInViewport({ ratio: 1 });
      await expect(bubble.locator('.pet-speech__live')).toContainText('或直接跳过。');
      await screenshot(
        pet.locator('.pet-bubble-wrap[data-onboarding="true"]'),
        'voice-asr-420x540.png',
      );
      await button(bubble, '展开候选模型').click();
      await expect(bubble.getByRole('option')).toHaveCount(2);
      await expect(bubble.getByRole('option', { selected: true })).toHaveText(
        'xiaomi/mimo-v2.5-asr',
      );
      await bubble.getByRole('option', { name: 'fixture/alternate-asr', exact: true }).click();
      await expect(asr).toHaveValue('fixture/alternate-asr');
      await expect(asr).toHaveAttribute('aria-expanded', 'false');
      await asr.press('ArrowDown');
      await expect(bubble.getByRole('option')).toHaveCount(2);
      await asr.press('Escape');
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

      // 重试后先确认连接结果，再返回待完成的语音步骤。
      await agent.disconnect();
      await expect(
        bubble.getByText('本地 Agent 已启动，但没能连上。', { exact: true }),
      ).toBeVisible();
      await expect(button(bubble, '继续')).toHaveCount(0);
      await expect(skip()).toHaveCount(0);
      await button(bubble, '重连').click();
      // 重试只重新拉起本地服务，欠着的语音步骤跟着记录留下。
      await expect.poll(() => agent.records('setDeploymentChoice').length).toBe(2);
      await agent.starting();
      await expect(bubble.getByText('正在启动本地 Agent…', { exact: true })).toBeVisible();
      await expect(skip()).toHaveCount(0);
      await expect(button(bubble, '继续')).toHaveCount(0);
      await agent.connect('agent-d');
      await button(bubble, '继续').click();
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
      await expect(button(pet, '本地部署')).toHaveCount(0);
      await expect(bubble.getByText('已连接本地 Agent。', { exact: true })).toHaveCount(0);
      await settings.reload();
      await settings.getByTestId('nav-model').click();
      const settingsForm = picker(settings);
      await expect(select(settingsForm)).toHaveAttribute('data-value', alpha);
      assert.deepEqual(agent.records('readMagpieCatalog', 'console').at(-1).input, {
        // 设置页按当前绑定读目录，上一轮换绑后就是最后连上的那条连接。
        connectionId: 'agent-f',
        source: 'local-gateway',
      });
      // 换一个模型就是保存：没有第二次确认，也没有「保存选择」。
      await expect(button(settingsForm, '保存选择')).toHaveCount(0);
      agent.catalog = ok(directory('ready', 'gateway-2', models, 'local-gateway'));
      await button(settingsForm, '刷新模型').click();
      await pickOption(select(settingsForm), beta, expect);
      await expect.poll(() => agent.records('saveModel', 'console').length).toBe(1);
      assert.deepEqual(agent.records('saveModel', 'console')[0].input.command.magpie, {
        source: 'local-gateway',
        catalogRevision: 'gateway-2',
        modelId: beta,
      });
      await agent.apply();
      await expect(settingsForm.getByRole('status')).toContainText('Agent 已应用模型');

      // 换成手动供应商后，Magpie 选择器如实说它当前不生效。
      await agent.setManualModel(beta);
      await expect(select(settingsForm)).toBeEnabled();
      await expect(select(settingsForm)).toHaveAttribute('data-value', '');
      await expect(button(settingsForm, '测试连接')).toBeDisabled();
      await expect(settings.getByTestId('model-summary')).toHaveText(
        'Magpie 已配置，当前没有生效。',
      );
      assert.equal(agent.records('testModel', 'console').length, 1);
    });
  } finally {
    await Promise.all(pages.map((page) => page.close()));
  }
}
