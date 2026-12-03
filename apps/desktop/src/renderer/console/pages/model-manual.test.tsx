import type {
  CompanionModelConnectorView,
  CompanionModelView,
  DesktopCompanionState,
  ManualProviderProfile,
} from '@pet/contracts';
import { COMPANION_MANUAL_CONNECTOR_ID } from '@pet/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { CompanionView } from '../../shared/use-companion.js';
import { initialDesktopCompanionState } from '../test-state.js';
import {
  ManualProvidersCard,
  fetchBlockedReason,
  importSelectedModels,
  manualBaseUrlProblem,
  manualConfigOf,
  manualModelIdProblem,
  mergeFetchedModels,
  newProviderId,
} from './ManualProvidersCard.js';
import { sameModelBinding } from '../../shared/magpie-model.js';
import { ModelPage, formatCount, summarizeModel } from './model.js';

/**
 * 手动供应商页的承诺只有三条：地址只允许 HTTPS 或本机回环；明文 Key 从不回显、
 * 空输入不等于删除；元数据与「获取模型」都保留用户已改过的部分。
 */
const noop = (): void => undefined;

const provider = (over: Partial<ManualProviderProfile> = {}): ManualProviderProfile => ({
  id: 'p-demo',
  label: '自建网关',
  baseUrl: 'https://api.example.com/v1',
  authMode: 'api-key',
  models: [
    {
      id: 'demo-chat',
      label: 'demo-chat',
      contextWindow: 128_000,
      maxOutputTokens: 8_192,
      supportsImages: true,
    },
  ],
  ...over,
});

const manualConnector = (
  over: Partial<CompanionModelConnectorView> = {},
): CompanionModelConnectorView => ({
  id: COMPANION_MANUAL_CONNECTOR_ID,
  label: '手动供应商',
  synthetic: false,
  configRevision: 5,
  settings: null,
  model: 'demo-chat',
  credential: {
    required: false,
    available: true,
    source: 'not-required',
    version: 'c5',
    writable: false,
  },
  manual: { providers: [provider()], activeProviderId: 'p-demo', activeModelId: 'demo-chat' },
  providerCredentials: {
    'p-demo': {
      required: true,
      available: true,
      source: 'memory',
      version: 'k5',
      writable: true,
    },
  },
  capabilities: { contextWindow: 128_000, maxOutputTokens: 8_192, supportsImages: true },
  ...over,
});

const model = (over: Partial<CompanionModelView> = {}): CompanionModelView => ({
  profileRevision: 2,
  desired: { mode: 'model', connectorId: COMPANION_MANUAL_CONNECTOR_ID },
  applied: {
    connectorId: COMPANION_MANUAL_CONNECTOR_ID,
    configRevision: 5,
    credentialVersion: 'k5',
    providerId: 'p-demo',
    modelId: 'demo-chat',
  },
  enabled: true,
  connectors: [manualConnector()],
  check: {
    state: 'configured',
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

const state = (over: Partial<DesktopCompanionState> = {}): DesktopCompanionState => ({
  ...initialDesktopCompanionState(),
  source: 'ready',
  mode: 'local-host',
  phase: 'live',
  connectionId: 'c1',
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
    model: model(),
  },
  ...over,
});

function companion(over: Partial<CompanionView> = {}): CompanionView {
  return {
    available: true,
    state: state(),
    loading: false,
    readError: null,
    notice: null,
    refresh: noop,
    send: async () => ({ outcome: 'accepted', error: null }),
    saveModel: async () => ({
      ok: false,
      error: { code: 'not-ready', messageKey: 'errors.not-ready', retryable: true },
    }),
    ...over,
  } as CompanionView;
}

function renderCard(over: Partial<CompanionView> = {}): string {
  return renderToStaticMarkup(<ManualProvidersCard companion={companion(over)} notify={noop} />);
}

describe('手动供应商地址与模型 ID 的边界', () => {
  it('HTTPS 与回环 HTTP 通过，公网 HTTP 与其他协议拒绝', () => {
    expect(manualBaseUrlProblem('https://api.example.com/v1')).toBeNull();
    expect(manualBaseUrlProblem('http://127.0.0.1:4000/v1')).toBeNull();
    expect(manualBaseUrlProblem('http://localhost:8080')).toBeNull();
    expect(manualBaseUrlProblem('http://api.example.com/v1')).toContain('必须使用 HTTPS');
    expect(manualBaseUrlProblem('ftp://127.0.0.1/v1')).toContain('只支持 HTTP 或 HTTPS');
    expect(manualBaseUrlProblem('')).toContain('请填写 Base URL');
    expect(manualBaseUrlProblem(' https://a.example.com')).toContain('首尾不能有空白');
    expect(manualBaseUrlProblem('not a url')).toContain('不能包含空白');
  });

  it('模型 ID 与服务端同一条规则：非空、无首尾空白、无控制字符', () => {
    expect(manualModelIdProblem('demo-chat')).toBeNull();
    expect(manualModelIdProblem('')).toContain('不能为空');
    expect(manualModelIdProblem(' demo')).toContain('首尾不能有空白');
    expect(manualModelIdProblem('a\u0007b')).toContain('控制字符');
  });
});

describe('远端目录合并', () => {
  it('新增的用默认元数据补齐，已有的保留用户改过的值', () => {
    const merged = mergeFetchedModels(
      [provider().models[0]!],
      [
        { id: 'demo-chat', label: 'demo-chat', capabilities: { contextWindow: 1 } },
        { id: 'demo-vision', label: 'demo-vision', capabilities: { supportsImages: true } },
      ],
    );
    expect(merged).toHaveLength(2);
    expect(merged[0]?.contextWindow).toBe(128_000);
    expect(merged[1]?.id).toBe('demo-vision');
    expect(merged[1]?.supportsImages).toBe(true);
  });
});

describe('手动供应商卡片', () => {
  it('列出已保存的供应商与当前使用标记，并给出新增入口', () => {
    const html = renderCard();
    expect(html).toContain('data-testid="model-manual-card"');
    expect(html).toContain('data-testid="manual-provider-add"');
    expect(html).toContain('data-testid="manual-provider-p-demo"');
    expect(html).toContain('自建网关');
    expect(html).toContain('https://api.example.com/v1');
    expect(html).toContain('当前使用');
    expect(html).toContain('已保存 Key');
    expect(html).toContain('data-testid="manual-provider-delete-p-demo"');
    // 未展开时不渲染表单，也不把明文输入框摆出来。
    expect(html).not.toContain('data-testid="manual-provider-api-key"');
  });

  it('未配置任何供应商时说明这里是空的，不假装已经连上', () => {
    const html = renderCard({
      state: state({
        snapshot: {
          ...state().snapshot!,
          model: model({
            applied: null,
            enabled: false,
            connectors: [
              manualConnector({
                model: null,
                manual: { providers: [], activeProviderId: null, activeModelId: null },
                providerCredentials: {},
              }),
            ],
          }),
        },
      }),
    });
    expect(html).toContain('尚未配置自定义供应商。');
    expect(html).toContain('data-testid="manual-provider-add-empty"');
  });

  it('没有手动连接器时如实说没有这条通道', () => {
    const html = renderCard({
      state: state({
        snapshot: { ...state().snapshot!, model: model({ connectors: [] }) },
      }),
    });
    expect(html).toContain('Agent 尚未提供手动供应商连接。');
  });

  it('未连接 Agent 时新增与保存都不可用', () => {
    const html = renderCard({ state: state({ phase: 'offline' }) });
    expect(html).toContain('disabled');
  });
});

describe('模型网关概览', () => {
  it('生效模型、能力与真实校验状态都来自快照', () => {
    const html = renderToStaticMarkup(<ModelPage companion={companion()} />);
    expect(html).toContain('data-testid="model-active-summary"');
    expect(html).toContain('data-testid="model-magpie-card"');
    expect(html).toContain('data-testid="model-manual-card"');
    expect(html).toContain('手动供应商');
    expect(html).toContain('128,000');
    expect(html).toContain('已配置，未测试');
  });

  it('没有真实网络证据时只说模拟验证，不说已通过', () => {
    const html = renderToStaticMarkup(
      <ModelPage
        companion={companion({
          state: state({
            snapshot: {
              ...state().snapshot!,
              model: model({
                check: {
                  state: 'verified',
                  commandId: 'c-1',
                  binding: model().applied,
                  startedAt: 1,
                  checkedAt: 2,
                  elapsedMs: 3,
                  evidence: 'synthetic',
                  error: null,
                },
              }),
            },
          }),
        })}
      />,
    );
    expect(html).toContain('这次只有模拟验证，没有真的连上模型。');
    // 模拟校验绝不能借用「真实网络已通过」的绿色结论。
    expect(html).toContain('模拟校验（非真实网络）');
    expect(html).not.toContain('真实网络已通过');
  });

  it('绑定与生效模型不一致时不说通过，只说结论已过期', () => {
    const html = renderToStaticMarkup(
      <ModelPage
        companion={companion({
          state: state({
            snapshot: {
              ...state().snapshot!,
              model: model({
                check: {
                  state: 'verified',
                  commandId: 'c-1',
                  // 凭据版本是上一版的：这条结论不再代表现在生效的绑定。
                  binding: { ...model().applied!, credentialVersion: 'old-key' },
                  startedAt: 1,
                  checkedAt: 2,
                  elapsedMs: 3,
                  evidence: 'network',
                  error: null,
                },
              }),
            },
          }),
        })}
      />,
    );
    expect(html).toContain('测试结论已过期');
    expect(html).not.toContain('真实网络已通过');
  });

  it.each(['failed', 'validating'] as const)('拒绝把不匹配的 %s 绑定放到顶栏', (state) => {
    const current = model({});
    const check = {
      ...current.check,
      state,
      binding: { ...current.applied!, credentialVersion: 'old-key' },
    };
    expect(summarizeModel({ ...current, check })).toMatchObject({
      checkLabel: '测试结论已过期',
      checkTone: 'warn',
    });
  });

  it('真实网络证据且绑定完整一致时才显示绿色通过', () => {
    const html = renderToStaticMarkup(
      <ModelPage
        companion={companion({
          state: state({
            snapshot: {
              ...state().snapshot!,
              model: model({
                check: {
                  state: 'verified',
                  commandId: 'c-1',
                  binding: model().applied,
                  startedAt: 1,
                  checkedAt: 2,
                  elapsedMs: 3,
                  evidence: 'network',
                  error: null,
                },
              }),
            },
          }),
        })}
      />,
    );
    expect(html).toContain('真实网络已通过');
  });

  it('手动供应商的 providerId / modelId 也要参与绑定比对', () => {
    expect(
      sameModelBinding(
        {
          connectorId: COMPANION_MANUAL_CONNECTOR_ID,
          configRevision: 5,
          credentialVersion: 'c5',
          providerId: 'p-a',
          modelId: 'a-chat',
        },
        {
          connectorId: COMPANION_MANUAL_CONNECTOR_ID,
          configRevision: 5,
          credentialVersion: 'c5',
          providerId: 'p-b',
          modelId: 'a-chat',
        },
      ),
    ).toBe(false);
    expect(sameModelBinding(null, null)).toBe(false);
    expect(
      sameModelBinding(null, { connectorId: 'x', configRevision: 1, credentialVersion: 'v' }),
    ).toBe(false);
  });

  it('图像模型未配置时给诚实的引导，不拿文本模型冒充', () => {
    const html = renderToStaticMarkup(
      <ModelPage
        companion={companion({
          state: state({
            snapshot: {
              ...state().snapshot!,
              imageModels: {
                status: 'unlinked',
                connectorId: null,
                models: [],
                defaultModelId: null,
              },
            },
          }),
        })}
      />,
    );
    expect(html).toContain('data-testid="model-magpie-image-select"');
    expect(html).toContain('还没有连接 Magpie 网关');
    // 说明写的是这条能力本身，不再把它绑在某个技能上。
    expect(html).toContain('Agent 的图像生成模型');
    expect(html).not.toContain('pet-avatar-creator');
    expect(html).toContain('data-testid="model-magpie-image-refresh"');
    expect(html).toContain('data-testid="model-magpie-image-test"');
  });

  it('图像模型就绪时展示 Magpie 的默认模型名与 ID，并标成已同步', () => {
    const html = renderToStaticMarkup(
      <ModelPage
        companion={companion({
          state: state({
            snapshot: {
              ...state().snapshot!,
              imageModels: {
                status: 'ready',
                connectorId: 'magpie',
                models: [
                  { id: 'codex/gpt-image-2', label: 'GPT Image · ChatGPT' },
                  { id: 'img-b', label: 'img-b' },
                ],
                defaultModelId: 'codex/gpt-image-2',
              },
            },
          }),
        })}
      />,
    );
    // 名字用 Magpie 的标签，ID 作为等宽小字放在旁边。
    expect(html).toContain('GPT Image · ChatGPT');
    expect(html).toContain('codex/gpt-image-2');
    expect(html).toContain('已同步');
    expect(html).not.toContain('img-b');
  });
});

describe('纯函数', () => {
  it('概览在没有绑定模型时不编一个模型名', () => {
    expect(summarizeModel(undefined)).toBeNull();
    const summary = summarizeModel(model({ applied: null, enabled: false }));
    expect(summary?.modelLabel).toBe('demo-chat');
    expect(summary?.checkLabel).toBe('已配置，未测试');
  });

  it('整份 manual 配置原样给出三样字段', () => {
    const config = manualConfigOf([provider()], 'p-demo', 'demo-chat');
    expect(config['activeProviderId']).toBe('p-demo');
    expect(config['activeModelId']).toBe('demo-chat');
    expect(Array.isArray(config['providers'])).toBe(true);
  });

  it('新供应商 ID 不与已有 ID 撞车', () => {
    const id = newProviderId(['p-demo']);
    expect(id).not.toBe('p-demo');
    expect(id.startsWith('p-')).toBe(true);
  });

  it('千位分隔不依赖区域设置', () => {
    expect(formatCount(128_000)).toBe('128,000');
    expect(formatCount(8192)).toBe('8,192');
  });
});

/**
 * 回归（P2-3）：拉取目录前必须已落盘，导入必须尊重 64 条上限。
 *
 * 这两条都是「看起来能用、实际会把配置写坏」的类型：拿旧地址去拉会误导用户，
 * 把 256 条全并进 64 条上限的配置会让整次保存在校验阶段失败。
 */
describe('获取模型的前置条件', () => {
  const draft = (over: Partial<Parameters<typeof fetchBlockedReason>[0]> = {}) => ({
    id: 'p-demo',
    label: '自建网关',
    baseUrl: 'https://api.example.com/v1',
    authMode: 'api-key' as const,
    models: [],
    activeModelId: null,
    apiKey: '',
    ...over,
  });

  it('地址或鉴权有未保存改动时拦下，不拿旧地址去拉', () => {
    const saved = provider();
    expect(fetchBlockedReason(draft(), saved)).toBeNull();
    expect(fetchBlockedReason(draft({ baseUrl: 'https://new.example.com/v1' }), saved)).toContain(
      '地址有未保存的改动',
    );
    expect(fetchBlockedReason(draft({ authMode: 'none' }), saved)).toContain(
      '鉴权方式有未保存的改动',
    );
  });

  it('待写的新 Key 也拦下；还没保存过的供应商同样拦下', () => {
    expect(fetchBlockedReason(draft({ apiKey: 'sk-typed' }), provider())).toContain(
      '请先保存 API Key',
    );
    expect(fetchBlockedReason(draft(), null)).toContain('请先保存供应商地址');
  });
});

describe('远端目录按勾选导入并守住 64 条上限', () => {
  const remoteCatalog = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      id: `remote-${index}`,
      label: `remote-${index}`,
    }));

  it('只导入勾选的那几条，没勾的一个都不进来', () => {
    const fetched = remoteCatalog(80);
    const selected = new Set(['remote-0', 'remote-5', 'remote-79']);
    const merged = importSelectedModels([], fetched, selected);
    expect(merged.map((model) => model.id)).toEqual(['remote-0', 'remote-5', 'remote-79']);
  });

  it('80 个远端模型全勾也只合并到 64 条，绝不超上限', () => {
    const fetched = remoteCatalog(80);
    const selected = new Set(fetched.map((model) => model.id));
    const merged = importSelectedModels([], fetched, selected);
    expect(merged).toHaveLength(64);
    expect(merged.at(-1)?.id).toBe('remote-63');
  });

  it('已有的模型占位，导入后总数仍不超过 64', () => {
    const existing = Array.from({ length: 60 }, (_, index) => ({
      id: `kept-${index}`,
      label: `kept-${index}`,
      contextWindow: 128_000,
      maxOutputTokens: 8_192,
      supportsImages: false,
    }));
    const fetched = remoteCatalog(80);
    const merged = importSelectedModels(
      existing,
      fetched,
      new Set(fetched.map((model) => model.id)),
    );
    expect(merged).toHaveLength(64);
    // 已经存在的保留原样，只补前 4 个新条目。
    expect(merged.slice(0, 60).map((model) => model.id)).toEqual(existing.map((m) => m.id));
    expect(merged.slice(60).map((model) => model.id)).toEqual([
      'remote-0',
      'remote-1',
      'remote-2',
      'remote-3',
    ]);
  });
});
