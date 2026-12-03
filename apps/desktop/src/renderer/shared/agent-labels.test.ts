import {
  AGENT_TOOL_RISK_TIERS,
  COMPANION_MAGPIE_CONNECTOR_ID,
  COMPANION_MANUAL_CONNECTOR_ID,
  type CompanionMagpieCatalog,
  type CompanionModelConnectorView,
  type CompanionModelView,
} from '@pet/contracts';
import { describe, expect, it } from 'vitest';

import {
  AGENT_NETWORK_LABELS,
  AGENT_NETWORK_OPTIONS,
  activeModelLabel,
  activeModelSupportsImages,
  activeModelView,
  agentPolicyIsRisky,
  agentPresetCapsuleLabel,
  agentPresetLabel,
  agentPresetViews,
  agentRiskView,
  agentToolActivity,
  agentToolLabel,
  availableSwitchableModels,
  credentialSourceLabel,
  modelSwitchCommand,
} from './agent-labels.js';

const binding = (connectorId: string, configRevision = 4) => ({
  connectorId,
  configRevision,
  credentialVersion: 'v1',
});

const magpieConnector: CompanionModelConnectorView = {
  id: COMPANION_MAGPIE_CONNECTOR_ID,
  label: 'Magpie',
  synthetic: false,
  configRevision: 4,
  settings: {
    baseUrl: 'http://127.0.0.1:3425/v1',
    model: 'deepseek-chat',
    authMode: 'gateway-key',
  },
  model: 'deepseek-chat',
  credential: {
    required: false,
    available: true,
    source: 'not-required',
    version: 'v1',
    writable: false,
  },
  capabilities: { supportsImages: false },
  magpie: { available: true, source: 'local-gateway' },
};

const manualConnector: CompanionModelConnectorView = {
  id: COMPANION_MANUAL_CONNECTOR_ID,
  label: 'Manual',
  synthetic: false,
  configRevision: 7,
  settings: { baseUrl: 'https://api.example.test/v1', model: 'gpt-4o', authMode: 'gateway-key' },
  model: 'gpt-4o',
  credential: {
    required: true,
    available: true,
    source: 'memory',
    version: 'v1',
    writable: true,
  },
  capabilities: { supportsImages: true },
  providerCredentials: {
    p1: {
      required: true,
      available: true,
      source: 'stored',
      version: 'v1',
      writable: true,
    },
  },
  manual: {
    providers: [
      {
        id: 'p1',
        label: 'OpenAI',
        baseUrl: 'https://api.example.test/v1',
        authMode: 'api-key',
        models: [
          {
            id: 'gpt-4o',
            label: 'gpt-4o',
            contextWindow: 128_000,
            maxOutputTokens: 8192,
            supportsImages: true,
          },
        ],
      },
    ],
    activeProviderId: 'p1',
    activeModelId: 'gpt-4o',
  },
};

const manualView = (over: Partial<CompanionModelView> = {}): CompanionModelView => ({
  profileRevision: 3,
  desired: { mode: 'model', connectorId: COMPANION_MANUAL_CONNECTOR_ID },
  applied: binding(COMPANION_MANUAL_CONNECTOR_ID),
  enabled: true,
  connectors: [magpieConnector, manualConnector],
  check: {
    state: 'verified',
    commandId: 'test-1',
    binding: binding(COMPANION_MANUAL_CONNECTOR_ID),
    startedAt: 1,
    checkedAt: 2,
    elapsedMs: 10,
    evidence: 'network',
    error: null,
  },
  error: null,
  ...over,
});

const catalog: CompanionMagpieCatalog = {
  status: 'ready',
  revision: 'r9',
  source: 'local-gateway',
  models: [
    { id: 'deepseek-chat', label: 'DeepSeek Chat', capabilities: { supportsImages: false } },
    { id: 'deepseek-vl', label: '', capabilities: { supportsImages: true } },
  ],
};

describe('Agent 中文标签', () => {
  it('8 档风险都有中文标签与语气，未知工具回退原始 ID', () => {
    const views = AGENT_TOOL_RISK_TIERS.map(agentRiskView);
    expect(views.map((view) => view.label)).toEqual([
      '工作区读取',
      '越界读取',
      '工作区变更',
      '越界写入',
      '工作区命令',
      '越界命令',
      '网络请求',
      '宿主影响',
    ]);
    expect(views.filter((view) => view.level === 'low')).toHaveLength(1);
    expect(views.filter((view) => view.level === 'critical')).toHaveLength(3);
    expect(agentToolLabel('shell_exec')).toBe('执行命令');
    expect(agentToolActivity('fs_search')).toBe('搜索文件');
    expect(agentToolLabel('unknown.tool')).toBe('unknown.tool');
  });

  it('列出三档可选预设与两档联网策略，并保留旧值的标签', () => {
    const presets = agentPresetViews();
    expect(presets.map((preset) => preset.id)).toEqual([
      'workspace-ask',
      'workspace-auto',
      'full-access',
    ]);
    expect(presets.map((preset) => preset.shortLabel)).toEqual(['协作', '自动', '完整权限']);
    expect(agentPresetLabel('safe-readonly')).toBe('只读安全');
    expect(AGENT_NETWORK_OPTIONS.map((policy) => AGENT_NETWORK_LABELS[policy])).toEqual([
      '禁止',
      '允许',
    ]);
    expect(AGENT_NETWORK_LABELS.ask).toBe('联网前询问');
    expect(presets.at(-1)?.risky).toBe(true);
    expect(agentPresetCapsuleLabel({ preset: 'workspace-ask' })).toBe('工作区 · 需询问');
    expect(agentPresetCapsuleLabel({ preset: 'custom' })).toBe('自定义');
    expect(agentPolicyIsRisky({ scope: 'full-access', approval: 'ask' })).toBe(true);
    expect(agentPolicyIsRisky({ scope: 'workspace-write', approval: 'never' })).toBe(true);
    expect(agentPolicyIsRisky(null)).toBe(false);
  });
});

describe('活动模型能力推导', () => {
  it('脚本模式与未应用模型时如实说未配置，不编模型名', () => {
    expect(activeModelView(undefined)).toBeNull();
    expect(activeModelLabel(undefined)).toBe('未配置模型');
    const scripted = manualView({ desired: { mode: 'scripted', connectorId: 'x' }, applied: null });
    expect(activeModelLabel(scripted)).toBe('未配置模型');
    expect(activeModelSupportsImages(scripted)).toBe(false);
  });

  it('手动供应商生效时显示模型名、来源与图片能力', () => {
    const view = activeModelView(manualView());
    expect(view).toMatchObject({
      connectorId: COMPANION_MANUAL_CONNECTOR_ID,
      modelId: 'gpt-4o',
      sourceLabel: 'OpenAI',
      supportsImages: true,
    });
    expect(activeModelSupportsImages(manualView())).toBe(true);
  });

  it('合并 Magpie 目录与手动供应商模型，并标出当前项', () => {
    const models = availableSwitchableModels(manualView(), catalog);
    expect(models.map((model) => `${model.source}:${model.modelId}`)).toEqual([
      'magpie:deepseek-chat',
      'magpie:deepseek-vl',
      'manual:gpt-4o',
    ]);
    expect(models.find((model) => model.modelId === 'gpt-4o')?.active).toBe(true);
    expect(models.find((model) => model.modelId === 'gpt-4o')?.credentialSource).toBe('stored');
    expect(models.find((model) => model.modelId === 'deepseek-vl')?.label).toBe('deepseek-vl');
    expect(models.find((model) => model.modelId === 'deepseek-vl')?.supportsImages).toBe(true);
    // 目录没读到时只保留当前生效的 Magpie 模型，不猜其他模型。
    const magpieActive = manualView({
      desired: { mode: 'model', connectorId: COMPANION_MAGPIE_CONNECTOR_ID },
      applied: binding(COMPANION_MAGPIE_CONNECTOR_ID),
    });
    expect(availableSwitchableModels(magpieActive, null).map((model) => model.modelId)).toEqual([
      'deepseek-chat',
      'gpt-4o',
    ]);
  });

  it('两家供应商都有同一个 modelId 时，只有当前那一家被标成当前', () => {
    const view = manualView({
      applied: {
        ...binding(COMPANION_MANUAL_CONNECTOR_ID),
        providerId: 'p2',
        modelId: 'gpt-4o',
      },
      connectors: [
        magpieConnector,
        {
          ...manualConnector,
          providerCredentials: {
            p1: {
              required: true,
              available: true,
              source: 'stored',
              version: 'v1',
              writable: true,
            },
            p2: {
              required: true,
              available: true,
              source: 'memory',
              version: 'v2',
              writable: true,
            },
          },
          manual: {
            providers: [
              { ...manualConnector.manual!.providers[0]!, id: 'p1', label: 'OpenAI' },
              { ...manualConnector.manual!.providers[0]!, id: 'p2', label: '自建网关' },
            ],
            activeProviderId: 'p2',
            activeModelId: 'gpt-4o',
          },
        },
      ],
    });
    const gpt = availableSwitchableModels(view, null).filter((model) => model.modelId === 'gpt-4o');
    expect(gpt.map((model) => [model.providerId, model.active])).toEqual([
      ['p1', false],
      ['p2', true],
    ]);
    // 两家都能真的切过去：另一家不是当前项，点击不会把 Agent 切坏。
    expect(gpt.filter((model) => model.active)).toHaveLength(1);
  });

  it('凭据来源说得清，stored 明确是「已加密保存」', () => {
    expect(credentialSourceLabel('stored')).toBe('已加密保存');
    expect(credentialSourceLabel('not-required')).toBe('免 Key');
    expect(credentialSourceLabel('none')).toBe('未设置 Key');
    for (const source of [
      'stored',
      'memory',
      'environment',
      'local-client-id',
      'not-required',
      'none',
    ] as const)
      expect(credentialSourceLabel(source)).not.toBe('');
  });

  it('缺必需 API Key 的手动供应商不作为可切换项', () => {
    const view = manualView({
      connectors: [
        magpieConnector,
        {
          ...manualConnector,
          providerCredentials: {
            p1: {
              required: true,
              available: false,
              source: 'none',
              version: 'v1',
              writable: true,
            },
          },
        },
      ],
    });
    expect(availableSwitchableModels(view, catalog).map((model) => model.source)).toEqual([
      'magpie',
      'magpie',
    ]);
    // 免 Key 供应商照常列出：它不需要凭据就能用。
    const noKey = manualView({
      connectors: [
        magpieConnector,
        {
          ...manualConnector,
          providerCredentials: {},
          manual: {
            providers: [{ ...manualConnector.manual!.providers[0]!, authMode: 'none' }],
            activeProviderId: 'p1',
            activeModelId: 'gpt-4o',
          },
        },
      ],
    });
    expect(availableSwitchableModels(noKey, null).map((model) => model.modelId)).toEqual([
      'gpt-4o',
    ]);
  });

  it('切换命令与设置台同一条 CAS：Magpie 带目录版本，手动带完整 providers', () => {
    const view = manualView();
    const magpieChoice = availableSwitchableModels(view, catalog).find(
      (model) => model.modelId === 'deepseek-chat',
    );
    expect(modelSwitchCommand(view, magpieChoice!, 'cmd-1')).toEqual({
      commandId: 'cmd-1',
      expectedProfileRevision: 3,
      connectorId: COMPANION_MAGPIE_CONNECTOR_ID,
      expectedConfigRevision: 4,
      mode: 'model',
      magpie: { catalogRevision: 'r9', modelId: 'deepseek-chat', source: 'local-gateway' },
    });
    const manualChoice = availableSwitchableModels(view, null).find(
      (model) => model.modelId === 'gpt-4o',
    );
    expect(modelSwitchCommand(view, manualChoice!, 'cmd-2')).toMatchObject({
      commandId: 'cmd-2',
      connectorId: COMPANION_MANUAL_CONNECTOR_ID,
      expectedConfigRevision: 7,
      config: { activeProviderId: 'p1', activeModelId: 'gpt-4o' },
    });
    // 目录版本缺失时不给命令，调用方据此禁用。
    expect(
      modelSwitchCommand(
        view,
        {
          connectorId: COMPANION_MAGPIE_CONNECTOR_ID,
          modelId: 'deepseek-chat',
          label: 'DeepSeek Chat',
          source: 'magpie',
          sourceLabel: 'Magpie',
          supportsImages: false,
          active: false,
        },
        'cmd-3',
      ),
    ).toBeNull();
  });
});
