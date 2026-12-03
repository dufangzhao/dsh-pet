import {
  COMPANION_MAGPIE_CONNECTOR_ID,
  type CompanionMagpieCatalog,
  type CompanionModelSaveCommand,
  type CompanionModelTestCommand,
  type CompanionModelView,
  type DesktopCompanionState,
  type KernelError,
  type Result,
} from '@pet/contracts';
import type * as ReactModule from 'react';
import { describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  click,
  findAll,
  fire,
  flush,
  mount,
  rerender,
  root,
  textOf,
  type VNode,
} from '../../shared/renderer-test-harness.js';
import { MagpieModelPicker } from '../../shared/MagpieModelPicker.js';
import type { CompanionView } from '../../shared/use-companion.js';
import { initialDesktopCompanionState } from '../test-state.js';

/**
 * Magpie 选择器只剩一条路：本机 Magpie 目录，选模型即保存。
 *
 * 这里守的是「用户点一下之后」的行为：没有第二次确认、保存期间不能再选、
 * 失败要回到真正生效的那个模型，首用引导仍然要在测试通过后才放行。
 */
vi.mock('react', async (importOriginal) => {
  const { mockRendererReact } = await import('../../shared/renderer-test-harness.js');
  return mockRendererReact(await importOriginal<typeof ReactModule>());
});

function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

const models = [
  { id: 'alpha/model', label: 'Alpha 示例模型' },
  { id: 'beta/model', label: 'Beta 示例模型' },
];

const catalog = (
  status: CompanionMagpieCatalog['status'] = 'ready',
  revision: string | null = 'rev-1',
  entries = models,
): CompanionMagpieCatalog => ({
  status,
  revision: status === 'ready' ? revision : null,
  models: status === 'ready' ? entries : [],
  source: 'local-gateway',
});

const modelView = (over: Partial<CompanionModelView> = {}): CompanionModelView => ({
  profileRevision: 1,
  desired: { mode: 'model', connectorId: COMPANION_MAGPIE_CONNECTOR_ID },
  applied: null,
  enabled: false,
  connectors: [
    {
      id: COMPANION_MAGPIE_CONNECTOR_ID,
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
        version: 'local-1',
      },
      magpie: { available: true, source: 'local-gateway' },
    },
  ],
  check: {
    state: 'unconfigured',
    commandId: null,
    binding: null,
    startedAt: null,
    checkedAt: null,
    elapsedMs: null,
    evidence: null,
    error: null,
  },
  error: null,
  ...over,
});

const state = (model: CompanionModelView): DesktopCompanionState => ({
  ...initialDesktopCompanionState(),
  source: 'ready',
  mode: 'local-host',
  localAgent: { phase: 'running', error: null },
  baseUrl: 'http://127.0.0.1:4120',
  configRevision: 1,
  connectionId: 'c1',
  phase: 'live',
  confirmedAt: 1,
  snapshot: {
    protocolVersion: 1,
    epoch: 'e',
    cursor: 1,
    now: 1,
    agent: {
      id: 'agent-1',
      name: '阿蓝',
      profileRevision: 1,
      harness: 'cortico',
      mode: 'model',
      status: 'ready',
      error: null,
    },
    messages: [],
    tasks: [],
    facts: [],
    plugins: [],
    model,
  },
});

function companion(over: Partial<CompanionView> = {}, model = modelView()): CompanionView {
  return {
    available: true,
    state: state(model),
    loading: false,
    readError: null,
    notice: null,
    refresh: () => undefined,
    readMagpieCatalog: async () => ok(catalog()),
    saveModel: async () => ok(model),
    testModel: async () => ok(model),
    ...over,
  } as CompanionView;
}

function modelSelect(): VNode {
  const found = findAll(
    [byTestId('magpie-model-picker')],
    (node) => node.props['role'] === 'combobox',
  );
  if (found.length !== 1) throw new Error(`期望唯一一个组合框，实际 ${found.length}`);
  return found[0]!;
}

async function pickModel(value: string): Promise<void> {
  click(modelSelect());
  await flush();
  const option = findAll(
    root,
    (node) => node.props['role'] === 'option' && node.props['data-value'] === value,
  )[0];
  expect(option).toBeDefined();
  click(option!);
  await flush();
}

const buttons = (): { name: string; node: VNode }[] =>
  findAll(root, (node) => node.tag === 'button' && node.props['role'] !== 'combobox').map(
    (node) => ({
      name: String(node.props['aria-label'] ?? textOf(node.children)),
      node,
    }),
  );

const button = (name: string): VNode => {
  const match = buttons().filter((entry) => entry.name === name);
  if (match.length !== 1) throw new Error(`期望唯一按钮「${name}」，实际 ${match.length}`);
  return match[0]!.node;
};

const failure = (code: KernelError['code'], retryable: boolean): Result<CompanionModelView> => ({
  ok: false,
  error: { code, messageKey: `errors.${code}`, retryable },
});

describe('Magpie 选择器：只有本机 Magpie，选模型即保存', () => {
  it('没有来源下拉，也没有「保存选择」按钮；目录在挂载时就自动读一次', async () => {
    const readMagpieCatalog = vi.fn(async () => ok(catalog()));
    mount({ type: MagpieModelPicker, props: { companion: companion({ readMagpieCatalog }) } });
    await flush();
    expect(readMagpieCatalog).toHaveBeenCalledExactlyOnceWith('local-gateway');
    expect(textOf(root)).not.toContain('Magpie 模型来源');
    expect(textOf(root)).not.toContain('Pet Agent 专属目录');
    expect(() => button('保存选择')).toThrow();
    expect(textOf(root)).not.toContain('已保存模型');
    // 一个动作行：刷新模型 + 测试连接。
    expect(buttons().map((entry) => entry.name)).toEqual(['刷新模型', '测试连接']);
  });

  it('选中模型就立刻保存，用的正是目录与配置版本', async () => {
    const saveModel = vi.fn(async (_command: CompanionModelSaveCommand) => ok(modelView()));
    mount({ type: MagpieModelPicker, props: { companion: companion({ saveModel }) } });
    await flush();
    await pickModel('beta/model');
    expect(saveModel).toHaveBeenCalledTimes(1);
    const command = saveModel.mock.calls[0]![0];
    expect(command.expectedProfileRevision).toBe(1);
    expect(command.expectedConfigRevision).toBe(0);
    expect(command.mode).toBe('model');
    expect(command.magpie).toEqual({
      source: 'local-gateway',
      catalogRevision: 'rev-1',
      modelId: 'beta/model',
    });
  });

  it('保存期间下拉框禁用，避免同一份 CAS 被连续提交', async () => {
    let release: (value: Result<CompanionModelView>) => void = () => undefined;
    const saveModel = vi.fn(
      (_command: CompanionModelSaveCommand) =>
        new Promise<Result<CompanionModelView>>((resolve) => {
          release = resolve;
        }),
    );
    mount({ type: MagpieModelPicker, props: { companion: companion({ saveModel }) } });
    await flush();
    await pickModel('beta/model');
    expect(modelSelect().props['disabled']).toBe(true);
    expect(textOf(root)).toContain('正在保存并应用…');

    release(ok(modelView()));
    await flush();
    expect(saveModel).toHaveBeenCalledTimes(1);
  });

  it('同一连接换 Agent 代次后，重新读目录并用新代次的低版本保存', async () => {
    const readMagpieCatalog = vi.fn(async () => ok(catalog()));
    const initial = modelView({
      profileRevision: 7,
      connectors: [{ ...modelView().connectors[0]!, configRevision: 9 }],
    });
    const receipt = modelView({
      profileRevision: 8,
      connectors: [{ ...initial.connectors[0]!, configRevision: 10 }],
    });
    const saveModel = vi.fn(async (_command: CompanionModelSaveCommand) => ok(receipt));
    mount({
      type: MagpieModelPicker,
      props: { companion: companion({ readMagpieCatalog, saveModel }, initial) },
    });
    await flush();
    await pickModel('alpha/model');
    expect(textOf(root)).toContain('已提交保存，正在等待 Agent 确认。');
    expect(modelSelect().props['disabled']).toBe(true);

    const next = state(modelView());
    rerender({
      companion: companion({
        readMagpieCatalog,
        saveModel,
        state: { ...next, snapshot: { ...next.snapshot!, epoch: 'next-epoch' } },
      }),
    });
    await flush();
    expect(readMagpieCatalog).toHaveBeenCalledTimes(2);
    expect(textOf(root)).not.toContain('正在等待 Agent 确认');
    expect(modelSelect().props['disabled']).toBe(false);
    expect(modelSelect().props['data-value']).toBe('');
    await pickModel('beta/model');
    expect(saveModel).toHaveBeenCalledTimes(2);
    expect(saveModel.mock.calls[1]![0]).toMatchObject({
      expectedProfileRevision: 1,
      expectedConfigRevision: 0,
      magpie: { modelId: 'beta/model' },
    });
  });

  it.each([
    { available: true, source: 'handoff' },
    { available: false, source: 'local-gateway' },
  ] as const)('允许重新选择唯一的同名模型（%o）', async (magpie) => {
    const current = modelView({
      enabled: true,
      connectors: [{ ...modelView().connectors[0]!, model: 'alpha/model', magpie }],
    });
    const saveModel = vi.fn(async (_command: CompanionModelSaveCommand) => ok(current));
    mount({
      type: MagpieModelPicker,
      props: {
        companion: companion(
          { readMagpieCatalog: async () => ok(catalog('ready', 'rev-1', [models[0]!])), saveModel },
          current,
        ),
      },
    });
    await flush();
    expect(modelSelect().props['data-value']).toBe('');
    expect(modelSelect().props['disabled']).toBe(false);
    expect(textOf([modelSelect()])).toContain('请选择');
    await pickModel('alpha/model');
    expect(saveModel).toHaveBeenCalledTimes(1);
    expect(saveModel.mock.calls[0]![0].magpie).toEqual({
      modelId: 'alpha/model',
      source: 'local-gateway',
      catalogRevision: 'rev-1',
    });
  });

  it('保存失败时下拉框回到真正生效的模型，并给一句确切原因', async () => {
    const saveModel = vi.fn(async (_command: CompanionModelSaveCommand) =>
      failure('invalid-input', false),
    );
    mount({ type: MagpieModelPicker, props: { companion: companion({ saveModel }) } });
    await flush();
    await pickModel('beta/model');
    expect(modelSelect().props['data-value']).toBe('');
    expect(textOf(root)).toContain('模型选择保存失败');
    // 明确的失败不是目录冲突：目录仍然有效，用户可以直接再选一次。
    expect(modelSelect().props['disabled']).toBe(false);
  });

  it('结果未知的网络失败不谎报成功，也不丢掉重试用的同一笔写入', async () => {
    const saveModel = vi.fn(async (_command: CompanionModelSaveCommand) =>
      failure('network', true),
    );
    mount({ type: MagpieModelPicker, props: { companion: companion({ saveModel }) } });
    await flush();
    await pickModel('beta/model');
    expect(textOf(root)).toContain('保存结果待确认');
    expect(textOf(root)).not.toContain('Agent 已应用模型。');

    // 同一个模型再选一次：复用同一条命令，服务端据此认出是同一笔写入。
    await pickModel('beta/model');
    expect(saveModel).toHaveBeenCalledTimes(2);
    const [first, retried] = saveModel.mock.calls;
    expect(retried![0].commandId).toBe(first![0].commandId);
  });

  it('目录冲突后要求重新获取模型，不再拿旧目录继续写', async () => {
    const saveModel = vi.fn(async (_command: CompanionModelSaveCommand) =>
      failure('conflict', false),
    );
    mount({ type: MagpieModelPicker, props: { companion: companion({ saveModel }) } });
    await flush();
    await pickModel('beta/model');
    expect(textOf(root)).toContain('请重新获取 Magpie 模型目录。');
    expect(modelSelect().props['disabled']).toBe(true);
  });

  it('已生效的模型不再显示成「正在等待应用」，直接说 Agent 已应用', async () => {
    const applied = modelView({
      applied: {
        connectorId: COMPANION_MAGPIE_CONNECTOR_ID,
        configRevision: 0,
        credentialVersion: 'local-1',
      },
      enabled: true,
      connectors: [
        {
          ...modelView().connectors[0]!,
          model: 'alpha/model',
          magpie: { available: true, source: 'local-gateway' },
        },
      ],
    });
    mount({ type: MagpieModelPicker, props: { companion: companion({}, applied) } });
    await flush();
    expect(modelSelect().props['data-value']).toBe('alpha/model');
    expect(textOf(root)).toContain('Agent 已应用模型。');
  });
});

describe('Magpie 选择器：首用引导仍然要测试通过才放行', () => {
  const applied = modelView({
    applied: {
      connectorId: COMPANION_MAGPIE_CONNECTOR_ID,
      configRevision: 0,
      credentialVersion: 'local-1',
    },
    enabled: true,
    connectors: [
      {
        ...modelView().connectors[0]!,
        model: 'alpha/model',
        magpie: { available: true, source: 'local-gateway' },
      },
    ],
  });

  it('同行刷新保留可访问名称，抽屉按 ID 区分并搜索同名模型', async () => {
    const readMagpieCatalog = vi.fn(async () =>
      ok(
        catalog('ready', 'rev-1', [
          { id: 'alpha/model', label: '同名模型' },
          { id: 'beta/model', label: '同名模型' },
          { id: 'beta/model', label: '同名模型' },
        ]),
      ),
    );
    const onGeometryChange = vi.fn();
    mount({
      type: MagpieModelPicker,
      props: {
        companion: companion({ readMagpieCatalog }, applied),
        onContinue: async () => true,
        onGeometryChange,
      },
    });
    await flush();
    const trigger = modelSelect();
    const [label] = findAll(
      root,
      (node) => node.tag === 'label' && node.props['htmlFor'] === trigger.props['id'],
    );
    expect(label?.props['id']).toBe(trigger.props['aria-labelledby']);
    expect(textOf(label!.children)).toBe('文本模型');
    expect(button('重新获取模型').props['aria-label']).toBe('重新获取模型');
    click(button('重新获取模型'));
    await flush();
    expect(readMagpieCatalog).toHaveBeenCalledTimes(2);

    onGeometryChange.mockClear();
    click(modelSelect());
    await flush();
    expect(onGeometryChange).toHaveBeenCalled();
    const [drawer] = findAll(root, (node) => node.props['className'] === 'cs-drawer');
    const options = findAll([drawer!], (node) => node.props['role'] === 'option');
    expect(options.map((option) => textOf(option.children))).toEqual([
      '同名模型alpha/model',
      '同名模型beta/model',
    ]);
    const subtitles = findAll([drawer!], (node) => node.props['className'] === 'cs-subtitle');
    expect(subtitles.map((subtitle) => subtitle.props['title'])).toEqual([
      'alpha/model',
      'beta/model',
    ]);

    onGeometryChange.mockClear();
    const [search] = findAll([drawer!], (node) => node.props['role'] === 'searchbox');
    fire(search!, 'onChange', { target: { value: 'BETA' } });
    await flush();
    expect(
      findAll(root, (node) => node.props['role'] === 'option').map(
        (node) => node.props['data-value'],
      ),
    ).toEqual(['beta/model']);
    expect(onGeometryChange).toHaveBeenCalled();
  });

  it('选完模型不需要再点保存；测试通过后「继续」才可用', async () => {
    const testModel = vi.fn(async (_command: CompanionModelTestCommand) => ok(applied));
    const onContinue = vi.fn(async () => true);
    mount({
      type: MagpieModelPicker,
      props: { companion: companion({ testModel }, applied), onContinue },
    });
    await flush();
    // 没有经过一次真实网络测试，继续是禁用的。
    expect(button('继续').props['disabled']).toBe(true);

    click(button('测试'));
    await flush();
    expect(testModel).toHaveBeenCalledTimes(1);
    expect(button('继续').props['disabled']).toBe(true);

    // 服务端把这次命令标成真实网络通过：同一份证明才点亮「继续」。
    const commandId = testModel.mock.calls[0]![0].commandId;
    const verified = modelView({
      ...applied,
      check: {
        state: 'verified',
        commandId,
        binding: applied.applied,
        startedAt: 1,
        checkedAt: 2,
        elapsedMs: 5,
        evidence: 'network',
        error: null,
      },
    });
    rerender({ companion: companion({ testModel }, verified) });
    await flush();
    expect(button('继续').props['disabled']).toBe(false);
    expect(button('继续').props['className']).toContain('pet-btn--primary');
    const [status] = findAll(root, (node) => node.props['role'] === 'status');
    expect(status?.props['data-tone']).toBe('ok');
    expect(textOf(status!.children)).toBe('连接测试通过。');

    click(button('继续'));
    await flush();
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it('模拟校验不点亮「继续」', async () => {
    const testModel = vi.fn(async (_command: CompanionModelTestCommand) => ok(applied));
    const onContinue = vi.fn(async () => true);
    mount({
      type: MagpieModelPicker,
      props: { companion: companion({ testModel }, applied), onContinue },
    });
    await flush();
    click(button('测试'));
    await flush();
    const commandId = testModel.mock.calls[0]![0].commandId;
    rerender({
      companion: companion(
        { testModel },
        modelView({
          ...applied,
          check: {
            state: 'verified',
            commandId,
            binding: applied.applied,
            startedAt: 1,
            checkedAt: 2,
            elapsedMs: 5,
            evidence: 'synthetic',
            error: null,
          },
        }),
      ),
    });
    await flush();
    expect(button('继续').props['disabled']).toBe(true);
    expect(textOf(root)).toContain('仍需验证网络连接');
  });
});
