import type {
  AgentApprovalPrompt,
  AgentInteractivePrompt,
  AgentPermissionPolicyView,
  CompanionImageCatalog,
  CompanionMemoryView,
  CompanionModelCheckView,
  CompanionProfileView,
  DesktopCompanionState,
  ManualProviderProfile,
  Result,
  VoiceView,
} from '@pet/contracts';
import {
  COMPANION_DEFAULT_NAME,
  COMPANION_DEFAULT_PERSONA,
  COMPANION_MAGPIE_CONNECTOR_ID,
  COMPANION_MANUAL_CONNECTOR_ID,
  makeError,
} from '@pet/contracts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type * as ReactModule from 'react';
import { describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  click,
  findAll,
  fire,
  flush,
  hasPendingRender,
  maybeTestId,
  mount,
  rerender,
  root,
  textOf,
  type VNode,
} from '../../shared/renderer-test-harness.js';
import { sameMessageAttempt } from '../../shared/companion-state.js';
import type { CompanionView } from '../../shared/use-companion.js';
import { initialDesktopCompanionState } from '../test-state.js';
import { AgentPermissionsSection } from './AgentPermissionsSection.js';
import { AgentSkillsCard } from './AgentSkillsCard.js';
import { ManualProvidersCard } from './ManualProvidersCard.js';
import { ConversationPage } from './conversation.js';
import { ModelPage } from './model.js';
import { PersonaPage } from './persona.js';
import { PluginsPage } from './plugins.js';
import { VoiceCard } from './voice-card.js';
import { emptyVoiceState } from '@pet/text-client/voice-input-ui';
import type { VoiceController } from '@pet/text-client/voice-input-ui';

/**
 * 交互回归：这些缺陷都只在「点下去之后」才出现，静态标记看不见。
 *
 * 仓库没有 jsdom / testing-library，所以这里用一个自定义渲染器：它按组件函数
 * 逐层调用，把 hook 换成可推进的槽位，然后照常把 `onClick` / `onChange` 当函数调。
 */
const noop = (): void => undefined;

vi.mock('react', async (importOriginal) => {
  const { mockRendererReact } = await import('../../shared/renderer-test-harness.js');
  return mockRendererReact(await importOriginal<typeof ReactModule>());
});

function byId(id: string): VNode {
  const found = findAll(root, (node) => node.props['id'] === id);
  if (found.length !== 1) throw new Error(`期望唯一匹配 id=${id}，实际 ${found.length} 个`);
  return found[0]!;
}

/** 原生 radio / checkbox：真实交互走的是 change，不是 click。 */
function choose(node: VNode): void {
  fire(node, 'onChange', { target: { checked: true } });
}

function type(node: VNode, value: string): void {
  fire(node, 'onChange', { target: { value } });
}

function disabled(node: VNode): boolean {
  return node.props['disabled'] === true || node.props['disabled'] === '';
}

/** 展开某一家供应商的编辑器：点它那一行的「编辑」按钮。 */
function openEditor(providerId: string): void {
  const block = byTestId(`manual-provider-${providerId}`);
  const edit = findAll(block.children, (node) => {
    if (node.tag !== 'button') return false;
    const children = node.props['children'];
    return Array.isArray(children) ? children.includes('编辑') : children === '编辑';
  });
  if (edit.length !== 1) throw new Error(`供应商 ${providerId} 找不到「编辑」按钮`);
  click(edit[0]!);
}

/* ------------------------------------------------------------ 测试夹具 */

const policy = (over: Partial<AgentPermissionPolicyView> = {}): AgentPermissionPolicyView => ({
  scope: 'workspace-write',
  approval: 'ask',
  workspaceRoot: 'D:\\Projects\\dsh-pet',
  preset: 'workspace-ask',
  networkPolicy: 'ask',
  policyEpoch: 2,
  revision: 7,
  ...over,
});

const approval = (over: Partial<AgentApprovalPrompt> = {}): AgentApprovalPrompt => ({
  approvalId: 'ap-1',
  taskId: 't-1',
  inputId: 'i-1',
  toolName: 'fs_write',
  riskTier: 'write-workspace',
  summary: '写入整理结果',
  target: 'D:\\Projects\\dsh-pet\\notes.md',
  detail: '',
  actionDigest: 'a'.repeat(64),
  policyEpoch: 2,
  createdAt: 1_000,
  expiresAt: Date.now() + 30_000,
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
    agentPolicy: policy(),
    pendingApprovals: [],
    pendingPrompts: [],
    toolActivity: [],
    skills: [],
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
    ...over,
  } as CompanionView;
}

const provider = (over: Partial<ManualProviderProfile> = {}): ManualProviderProfile => ({
  id: 'p-a',
  label: 'A 供应商',
  baseUrl: 'https://a.example.com/v1',
  authMode: 'api-key',
  models: [
    {
      id: 'a-chat',
      label: 'a-chat',
      contextWindow: 128_000,
      maxOutputTokens: 8_192,
      supportsImages: false,
    },
  ],
  ...over,
});

function modelState(input: {
  readonly providers: readonly ManualProviderProfile[];
  readonly activeProviderId?: string | null;
  readonly activeModelId?: string | null;
  readonly configRevision?: number;
  readonly profileRevision?: number;
  readonly credentialVersions?: Readonly<Record<string, string>>;
  readonly keylessProviders?: readonly string[];
  readonly check?: CompanionModelCheckView;
  readonly diagnosticCheck?: CompanionModelCheckView;
  readonly useMagpie?: boolean;
  readonly writable?: boolean;
  readonly mode?: 'local-host' | 'remote';
}): DesktopCompanionState {
  const activeProviderId = input.activeProviderId ?? null;
  const activeModelId = input.activeModelId ?? null;
  const useMagpie = input.useMagpie ?? activeProviderId === null;
  const versions = input.credentialVersions ?? {};
  const writable = input.writable ?? true;
  return state({
    mode: input.mode ?? 'local-host',
    snapshot: {
      ...state().snapshot!,
      model: {
        profileRevision: input.profileRevision ?? 2,
        desired: {
          mode: 'model',
          connectorId: useMagpie ? COMPANION_MAGPIE_CONNECTOR_ID : COMPANION_MANUAL_CONNECTOR_ID,
        },
        applied: useMagpie
          ? {
              connectorId: COMPANION_MAGPIE_CONNECTOR_ID,
              configRevision: 9,
              credentialVersion: 'magpie-c9',
            }
          : {
              connectorId: COMPANION_MANUAL_CONNECTOR_ID,
              configRevision: input.configRevision ?? 5,
              credentialVersion: versions[activeProviderId!] ?? 'c5',
              providerId: activeProviderId!,
              ...(activeModelId === null ? {} : { modelId: activeModelId }),
            },
        enabled: true,
        connectors: [
          {
            id: COMPANION_MAGPIE_CONNECTOR_ID,
            label: 'Magpie',
            synthetic: false,
            configRevision: 9,
            settings: {
              baseUrl: 'http://127.0.0.1:3425/v1',
              model: 'magpie-chat',
              authMode: 'local-client-id',
            },
            model: 'magpie-chat',
            credential: {
              required: false,
              available: true,
              source: 'local-client-id',
              version: 'magpie-c9',
              writable: false,
            },
          },
          {
            id: COMPANION_MANUAL_CONNECTOR_ID,
            label: '手动供应商',
            synthetic: false,
            configRevision: input.configRevision ?? 5,
            settings: null,
            model: activeModelId,
            credential: {
              required: false,
              available: true,
              source: 'not-required',
              version: 'c5',
              writable: false,
            },
            manual: { providers: input.providers, activeProviderId, activeModelId },
            providerCredentials: Object.fromEntries(
              input.providers.map((entry) => [
                entry.id,
                {
                  required: entry.authMode === 'api-key',
                  available: !input.keylessProviders?.includes(entry.id),
                  source: input.keylessProviders?.includes(entry.id) ? 'none' : 'stored',
                  version: versions[entry.id] ?? 'c5',
                  writable,
                },
              ]),
            ),
          },
        ],
        check: input.check ?? {
          state: 'configured',
          commandId: null,
          binding: null,
          startedAt: null,
          checkedAt: null,
          elapsedMs: null,
          evidence: null,
          error: null,
        },
        ...(input.diagnosticCheck ? { diagnosticCheck: input.diagnosticCheck } : {}),
        error: null,
      },
    },
  });
}

function fiveOptionPrompt(): AgentInteractivePrompt {
  return {
    promptId: 'five-options',
    kind: 'ask-user',
    taskId: 't-1',
    inputId: 'i-1',
    question: '要处理哪一份文件？',
    options: ['第一项', '第二项', '第三项', '第四项', '第五项'],
    allowFreeText: false,
    createdAt: 1,
    expiresAt: Date.now() + 30_000,
  };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/* -------------------------------------------------- 1 · 高风险确认绑定连接 */

describe('高风险确认框绑定原连接与策略版本', () => {
  it('在 A 打开确认框后切到 B：确认框自动关闭，B 收到 0 次 updateAgentPolicy', async () => {
    const updates: unknown[] = [];
    const update = async (command: unknown): Promise<never> => {
      updates.push(command);
      return { ok: true, value: policy() } as never;
    };
    mount({
      type: AgentPermissionsSection,
      props: { companion: companion({ updateAgentPolicy: update }), notify: noop },
    });

    // 在连接 A（revision 7）上点「完整权限」：只登记待确认，不立即提交。
    choose(byTestId('agent-preset-full-access'));
    await flush();
    expect(updates).toHaveLength(0);
    expect(byTestId('agent-full-access-dialog')).toBeDefined();

    // 切到连接 B：另一条连接、另一个策略版本。
    rerender({
      companion: companion({
        updateAgentPolicy: update,
        state: state({
          connectionId: 'c2',
          snapshot: {
            ...state().snapshot!,
            agentPolicy: policy({ revision: 11, scope: 'read-only' }),
          },
        }),
      }),
    });
    await flush();

    // 过期确认必须作废：弹窗内容随 pending 一起消失，确认按钮点下去也不该发出写。
    const confirm = maybeTestId('agent-full-access-confirm');
    if (confirm !== null) click(confirm);
    await flush();
    expect(updates).toHaveLength(0);
    // 弹窗里的具体条目已经清掉，说明 pending 被置空。
    expect(textOf(root)).not.toContain('访问工作区之外的路径');
  });

  it('确认时用捕获的原 revision，不取新连接的 revision', async () => {
    const update = vi.fn<NonNullable<CompanionView['updateAgentPolicy']>>().mockResolvedValue({
      ok: true,
      value: policy(),
    });
    mount({
      type: AgentPermissionsSection,
      props: { companion: companion({ updateAgentPolicy: update }), notify: noop },
    });

    choose(byTestId('agent-preset-full-access'));
    await flush();
    // 点「完全访问」先开确认框：越界能力写清楚了，还没发出任何写。
    expect(textOf(root)).toContain('访问工作区之外的路径');
    expect(textOf(root)).toContain('写入与执行命令前仍会向你确认');
    expect(textOf(root)).not.toContain('不会再有确认提示');
    expect(update).not.toHaveBeenCalled();
    click(byTestId('agent-full-access-confirm'));
    await flush();

    expect(update).toHaveBeenCalledExactlyOnceWith(
      {
        scope: 'full-access',
        approval: 'ask',
        networkPolicy: 'ask',
        expectedRevision: 7,
        confirmFullAccess: true,
      },
      { expectedAgentId: 'agent-1', expectedEpoch: 'e' },
    );
  });

  it.each(['agentId', 'epoch'])('同一连接更换 %s 时立即作废确认', async (changed) => {
    const updateAgentPolicy = vi.fn();
    mount({
      type: AgentPermissionsSection,
      props: { companion: companion({ updateAgentPolicy }), notify: noop },
    });
    choose(byTestId('agent-preset-full-access'));
    await flush();
    expect(textOf(root)).toContain('访问工作区之外的路径');
    const before = state().snapshot!;
    rerender(
      {
        companion: companion({
          updateAgentPolicy,
          state: state({
            snapshot: {
              ...before,
              agent: { ...before.agent, id: changed === 'agentId' ? 'agent-2' : before.agent.id },
              epoch: changed === 'epoch' ? 'e2' : before.epoch,
            },
          }),
        }),
      },
      () => expect(textOf(root)).not.toContain('访问工作区之外的路径'),
    );
    click(byTestId('agent-full-access-confirm'));
    await flush();
    expect(updateAgentPolicy).not.toHaveBeenCalled();
  });

  it('完全访问下禁止联网直接提交当前版本', async () => {
    const current = policy({ scope: 'full-access', approval: 'ask', networkPolicy: 'allow' });
    const updateAgentPolicy = vi
      .fn<NonNullable<CompanionView['updateAgentPolicy']>>()
      .mockResolvedValue({
        ok: true,
        value: { ...current, networkPolicy: 'deny' },
      });
    mount({
      type: AgentPermissionsSection,
      props: {
        companion: companion({
          updateAgentPolicy,
          state: state({ snapshot: { ...state().snapshot!, agentPolicy: current } }),
        }),
        notify: noop,
      },
    });
    choose(byTestId('agent-dial-network-deny'));
    await flush();
    expect(textOf(root)).not.toContain('访问工作区之外的路径');
    expect(updateAgentPolicy).toHaveBeenCalledExactlyOnceWith(
      {
        scope: 'full-access',
        approval: 'ask',
        networkPolicy: 'deny',
        expectedRevision: current.revision,
      },
      { expectedAgentId: 'agent-1', expectedEpoch: 'e' },
    );
  });

  it('策略版本在弹窗期间前进：确认框同样作废', async () => {
    const updates: unknown[] = [];
    const update = async (command: unknown): Promise<never> => {
      updates.push(command);
      return { ok: true, value: policy() } as never;
    };
    mount({
      type: AgentPermissionsSection,
      props: { companion: companion({ updateAgentPolicy: update }), notify: noop },
    });
    choose(byTestId('agent-preset-full-access'));
    await flush();

    rerender({
      companion: companion({
        updateAgentPolicy: update,
        state: state({
          snapshot: {
            ...state().snapshot!,
            agentPolicy: policy({ revision: 8 }),
          },
        }),
      }),
    });
    await flush();

    const confirm = maybeTestId('agent-full-access-confirm');
    if (confirm !== null) click(confirm);
    await flush();
    expect(updates).toHaveLength(0);
  });
});

/* ---------------------------------------- 2 · 列表动作 CAS 与保存/启用解耦 */

describe('手动供应商：列表动作自带 CAS 基线', () => {
  it('没打开编辑器就点「设为当前」也会真的保存', async () => {
    const saves: Array<Record<string, unknown>> = [];
    const saveModel = async (command: Record<string, unknown>): Promise<never> => {
      saves.push(command);
      return { ok: false, error: { code: 'not-ready', messageKey: 'e', retryable: true } } as never;
    };
    mount({
      type: ManualProvidersCard,
      props: {
        companion: companion({
          saveModel: saveModel as never,
          state: modelState({
            providers: [provider(), provider({ id: 'p-b', label: 'B 供应商' })],
            activeProviderId: 'p-a',
            activeModelId: 'a-chat',
          }),
        }),
        notify: noop,
      },
    });

    click(byTestId('manual-provider-activate-p-b'));
    await flush();

    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({
      connectorId: COMPANION_MANUAL_CONNECTOR_ID,
      expectedProfileRevision: 2,
      expectedConfigRevision: 5,
      activate: true,
    });
    const config = saves[0]!['config'] as Record<string, unknown>;
    expect(config['activeProviderId']).toBe('p-b');
  });

  it('Magpie 生效时可把之前选过的手动供应商重新设为当前', async () => {
    const saveModel = vi.fn<CompanionView['saveModel']>().mockResolvedValue({
      ok: false,
      error: makeError('not-ready'),
    });
    mount({
      type: ModelPage,
      props: {
        companion: companion({
          saveModel,
          state: modelState({
            providers: [provider()],
            activeProviderId: 'p-a',
            activeModelId: 'a-chat',
            useMagpie: true,
          }),
        }),
      },
    });

    expect(textOf(byTestId('manual-provider-p-a').children)).not.toContain('当前使用');
    const activate = byTestId('manual-provider-activate-p-a');
    expect(disabled(activate)).toBe(false);
    click(activate);
    await flush();

    expect(saveModel).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        activate: true,
        connectorId: COMPANION_MANUAL_CONNECTOR_ID,
        config: expect.objectContaining({ activeProviderId: 'p-a', activeModelId: 'a-chat' }),
      }),
    );
  });

  it('清除密钥后拦截设为当前，Magpie 仍生效', async () => {
    const providers = [provider()];
    const before = modelState({ providers });
    const after = modelState({
      providers,
      keylessProviders: ['p-a'],
      credentialVersions: { 'p-a': 'cleared' },
    });
    const saveModel = vi.fn<CompanionView['saveModel']>();
    const writeModelCredential = vi
      .fn<NonNullable<CompanionView['writeModelCredential']>>()
      .mockResolvedValue({ ok: true, value: after.snapshot!.model! });
    const notify = vi.fn();
    const withState = (state: DesktopCompanionState) =>
      companion({ state, saveModel, writeModelCredential });
    mount({ type: ModelPage, props: { companion: withState(before), notify } });

    openEditor('p-a');
    await flush();
    click(byTestId('manual-provider-clear-key'));
    await flush();
    expect(writeModelCredential).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ providerId: 'p-a', apiKey: null }),
    );
    rerender({ companion: withState(after) });
    notify.mockClear();

    const activate = byTestId('manual-provider-activate-p-a');
    expect(disabled(activate)).toBe(true);
    expect(activate.props['aria-label']).toContain('请先配置 API Key');
    // The harness dispatches handlers directly, exercising the guard behind the disabled button.
    click(activate);
    await flush();
    expect(saveModel).not.toHaveBeenCalled();
    expect(notify.mock.calls).toEqual([
      ['该供应商尚未配置 API Key，请先编辑并填写密钥后再设为当前。', 'danger'],
    ]);
    expect(after.snapshot?.model?.applied).toEqual(before.snapshot?.model?.applied);
    expect(textOf(byTestId('manual-provider-p-a').children)).not.toContain('当前使用');
  });

  it('切换回执没有 applied 绑定时提示失败', async () => {
    const state = modelState({ providers: [provider()] });
    const saveModel = vi.fn<CompanionView['saveModel']>().mockResolvedValue({
      ok: true,
      value: { ...state.snapshot!.model!, applied: null, enabled: false },
    });
    const notify = vi.fn();
    mount({ type: ModelPage, props: { companion: companion({ state, saveModel }), notify } });
    click(byTestId('manual-provider-activate-p-a'));
    await flush();
    expect(notify.mock.calls).toEqual([['切换未生效，请检查供应商配置。', 'danger']]);
  });

  it('没打开编辑器就确认「删除」也会真的保存，且不顺手切换连接器', async () => {
    const saves: Array<Record<string, unknown>> = [];
    const saveModel = async (command: Record<string, unknown>): Promise<never> => {
      saves.push(command);
      return { ok: false, error: { code: 'not-ready', messageKey: 'e', retryable: true } } as never;
    };
    mount({
      type: ManualProvidersCard,
      props: {
        companion: companion({
          saveModel: saveModel as never,
          state: modelState({
            providers: [provider(), provider({ id: 'p-b', label: 'B 供应商' })],
            activeProviderId: 'p-a',
            activeModelId: 'a-chat',
          }),
        }),
        notify: noop,
      },
    });

    click(byTestId('manual-provider-delete-p-b'));
    await flush();
    click(byTestId('manual-provider-delete-confirm'));
    await flush();

    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({ expectedProfileRevision: 2, activate: false });
    const config = saves[0]!['config'] as Record<string, unknown>;
    expect(config['activeProviderId']).toBe('p-a');
    const kept = config['providers'] as Array<{ id: string }>;
    expect(kept.map((entry) => entry.id)).toEqual(['p-a']);
  });

  it('当前用 Magpie 时保存备用手动供应商：activate 为 false，不抢走 Magpie', async () => {
    const saves: Array<Record<string, unknown>> = [];
    const saveModel = async (command: Record<string, unknown>): Promise<never> => {
      saves.push(command);
      return { ok: false, error: { code: 'not-ready', messageKey: 'e', retryable: true } } as never;
    };
    mount({
      type: ManualProvidersCard,
      props: {
        companion: companion({
          saveModel: saveModel as never,
          state: modelState({
            providers: [provider()],
            activeProviderId: null,
            activeModelId: null,
          }),
        }),
        notify: noop,
      },
    });

    click(byTestId('manual-provider-add'));
    await flush();
    type(byTestId('manual-provider-name'), '备用供应商');
    type(byTestId('manual-provider-base-url'), 'https://backup.example.com/v1');
    await flush();
    click(byTestId('manual-provider-save'));
    await flush();

    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({ activate: false });
    const config = saves[0]!['config'] as Record<string, unknown>;
    // Magpie 仍是激活连接器：激活供应商字段保持 null。
    expect(config['activeProviderId']).toBeNull();
    expect(config['activeModelId']).toBeNull();
  });

  it.each([true, false])('新供应商先写密钥，成功后才激活（写入成功=%s）', async (keyWritten) => {
    const initialSave = deferred<Awaited<ReturnType<CompanionView['saveModel']>>>();
    const saveModel = vi.fn<CompanionView['saveModel']>().mockReturnValueOnce(initialSave.promise);
    const writeModelCredential = vi.fn<NonNullable<CompanionView['writeModelCredential']>>();
    const notify = vi.fn();
    mount({
      type: ManualProvidersCard,
      props: {
        companion: companion({
          state: modelState({ providers: [] }),
          saveModel,
          writeModelCredential,
        }),
        notify,
      },
    });

    click(byTestId('manual-provider-add'));
    await flush();
    type(byTestId('manual-provider-name'), '新供应商');
    type(byTestId('manual-provider-base-url'), 'https://new.example.com/v1');
    type(byTestId('manual-model-add-input'), 'new-chat');
    await flush();
    click(byTestId('manual-model-add'));
    await flush();
    const modelChoice = findAll(
      byTestId('manual-model-row-new-chat').children,
      (node) => node.props['name'] === 'manual-active-model',
    )[0]!;
    choose(modelChoice);
    await flush();
    click(byTestId('manual-provider-save-activate'));
    await flush();
    expect(textOf(root)).toContain('请先填写 API Key，再设为当前供应商。');
    expect(saveModel).not.toHaveBeenCalled();

    type(byTestId('manual-provider-api-key'), 'key-for-new-provider');
    await flush();
    click(byTestId('manual-provider-save-activate'));
    await flush();
    const command = saveModel.mock.calls[0]?.[0];
    expect(command).toMatchObject({ activate: false, config: { activeProviderId: null } });
    expect(writeModelCredential).not.toHaveBeenCalled();
    const providers = command?.config?.['providers'] as unknown as ManualProviderProfile[];
    const id = providers[0]!.id;
    const configured = modelState({
      providers,
      configRevision: 6,
      keylessProviders: [id],
      credentialVersions: { [id]: 'new-slot' },
    }).snapshot!.model!;
    const written = modelState({ providers, configRevision: 7, profileRevision: 3 }).snapshot!
      .model!;
    writeModelCredential.mockResolvedValueOnce(
      keyWritten ? { ok: true, value: written } : { ok: false, error: makeError('conflict') },
    );
    saveModel.mockResolvedValueOnce({
      ok: true,
      value: modelState({ providers, activeProviderId: id, activeModelId: 'new-chat' }).snapshot!
        .model!,
    });
    initialSave.resolve({ ok: true, value: configured });
    await flush();
    expect(writeModelCredential).toHaveBeenCalledExactlyOnceWith({
      connectorId: COMPANION_MANUAL_CONNECTOR_ID,
      providerId: id,
      apiKey: 'key-for-new-provider',
      expectedConfigRevision: 6,
      expectedCredentialVersion: 'new-slot',
    });
    if (!keyWritten) {
      expect(saveModel).toHaveBeenCalledTimes(1);
      expect(notify).not.toHaveBeenCalled();
      return;
    }
    expect(saveModel).toHaveBeenCalledTimes(2);
    expect(saveModel).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        activate: true,
        expectedProfileRevision: 3,
        expectedConfigRevision: 7,
        config: expect.objectContaining({ activeProviderId: id, activeModelId: 'new-chat' }),
      }),
    );
    expect(saveModel.mock.invocationCallOrder[1]).toBeGreaterThan(
      writeModelCredential.mock.invocationCallOrder[0]!,
    );
    expect(saveModel.mock.calls[1]?.[0].commandId).not.toBe(command?.commandId);
    expect(notify.mock.calls).toEqual([['已保存供应商、密钥并设为当前。', 'ok']]);
  });

  it('列表和编辑器在回执 applied.modelId 与请求模型不符时不报切换成功', async () => {
    const dual = provider({
      id: 'p-a',
      label: 'A 供应商',
      models: [
        {
          id: 'requested-model',
          label: '请求模型',
          contextWindow: 128_000,
          maxOutputTokens: 8_192,
          supportsImages: true,
        },
        {
          id: 'other-model',
          label: '其他模型',
          contextWindow: 128_000,
          maxOutputTokens: 8_192,
          supportsImages: true,
        },
      ],
    });
    const mismatchedView = modelState({
      providers: [dual],
      activeProviderId: 'p-a',
      activeModelId: 'other-model',
    }).snapshot!.model!;
    const notify = vi.fn();
    const saveModel = vi.fn(async () => ({ ok: true as const, value: mismatchedView }));
    mount({
      type: ManualProvidersCard,
      props: {
        companion: companion({
          state: modelState({
            providers: [dual],
            useMagpie: true,
            activeProviderId: 'p-a',
            activeModelId: 'other-model',
          }),
          saveModel,
        }),
        notify,
      },
    });

    click(byTestId('manual-provider-activate-p-a'));
    await flush();
    expect(notify.mock.calls).toEqual([['切换未生效，请检查供应商配置。', 'danger']]);

    notify.mockClear();
    openEditor('p-a');
    await flush();
    const requestedChoice = findAll(
      byTestId('manual-model-row-requested-model').children,
      (node) => node.props['name'] === 'manual-active-model',
    )[0]!;
    choose(requestedChoice);
    await flush();
    click(byTestId('manual-provider-save-activate'));
    await flush();
    expect(textOf(root)).toContain('供应商已保存，但尚未生效。');
    expect(notify).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------- 3 · 精确匹配测试结论与证据 */

describe('手动供应商：测试结论只属于它自己的绑定', () => {
  it.each([false, true])(
    '同一连接内从 A 切到 B 后丢弃 A 的失败回执（B 已开始测试=%s）',
    async (testB) => {
      type TestResult = Awaited<ReturnType<CompanionView['testModel']>>;
      const a = deferred<TestResult>();
      const b = deferred<TestResult>();
      const testModel = vi
        .fn<CompanionView['testModel']>()
        .mockReturnValueOnce(a.promise)
        .mockReturnValueOnce(b.promise);
      const state = modelState({
        providers: [provider(), provider({ id: 'p-b', label: 'B 供应商' })],
      });
      mount({
        type: ManualProvidersCard,
        props: { companion: companion({ state, testModel }), notify: noop },
      });

      openEditor('p-a');
      await flush();
      click(byTestId('manual-provider-test'));
      await flush();
      expect(disabled(byTestId('manual-provider-save'))).toBe(true);
      openEditor('p-b');
      await flush();
      expect(byTestId('manual-provider-check-status').props['children']).toBe('未测试');
      expect(disabled(byTestId('manual-provider-test'))).toBe(false);

      if (testB) {
        click(byTestId('manual-provider-test'));
        await flush();
      }
      expect(testModel.mock.calls.map(([command]) => command.providerId)).toEqual(
        testB ? ['p-a', 'p-b'] : ['p-a'],
      );
      a.resolve({ ok: false, error: makeError('auth-failed') });
      await Promise.resolve();
      expect(hasPendingRender()).toBe(false);
      await flush();
      expect(textOf(root)).not.toContain('连接测试失败');
      expect(byTestId('manual-provider-check-status').props['children']).toBe(
        testB ? '正在测试连接…' : '未测试',
      );
      expect(disabled(byTestId('manual-provider-save'))).toBe(testB);

      if (testB) {
        b.resolve({ ok: false, error: makeError('not-ready') });
        await flush();
        expect(disabled(byTestId('manual-provider-save'))).toBe(false);
      }
    },
  );

  it('A 生效并通过，备用 B 的失败只显示在 B 的卡片和编辑器', async () => {
    const binding = {
      connectorId: COMPANION_MANUAL_CONNECTOR_ID,
      configRevision: 5,
      credentialVersion: 'c5',
      providerId: 'p-a',
      modelId: 'a-chat',
    };
    const check = {
      state: 'verified',
      commandId: 'test-a',
      binding,
      startedAt: 1,
      checkedAt: 2,
      elapsedMs: 4,
      evidence: 'network',
      error: null,
    } as const;
    mount({
      type: ModelPage,
      props: {
        companion: companion({
          state: modelState({
            providers: [provider(), provider({ id: 'p-b', label: '备用 B' })],
            activeProviderId: 'p-a',
            activeModelId: 'a-chat',
            check,
            diagnosticCheck: {
              ...check,
              binding: { ...binding, providerId: 'p-b' },
              commandId: 'test-b',
              state: 'failed',
              evidence: null,
              error: makeError('network'),
            },
          }),
        }),
      },
    });

    expect(textOf(byTestId('model-active-summary').children)).toContain('真实网络已通过');
    expect(textOf(byTestId('manual-provider-check-p-a').children)).toContain('连接测试通过');
    expect(textOf(byTestId('manual-provider-check-p-b').children)).toContain('连接测试失败');
    openEditor('p-b');
    await flush();
    expect(byTestId('manual-provider-check-status').props['data-tone']).toBe('danger');
  });

  it('A 已通过测试时编辑 B，B 不显示通过；点测试传 B 的 providerId / modelId / 凭据版本', async () => {
    const tests: Array<Record<string, unknown>> = [];
    const testModel = async (command: Record<string, unknown>): Promise<never> => {
      tests.push(command);
      return { ok: false, error: { code: 'not-ready', messageKey: 'e', retryable: true } } as never;
    };
    const providers = [
      provider(),
      provider({
        id: 'p-b',
        label: 'B 供应商',
        baseUrl: 'https://b.example.com/v1',
        models: [
          {
            id: 'b-chat',
            label: 'b-chat',
            contextWindow: 64_000,
            maxOutputTokens: 4_096,
            supportsImages: false,
          },
        ],
      }),
    ];
    mount({
      type: ManualProvidersCard,
      props: {
        companion: companion({
          testModel: testModel as never,
          state: modelState({
            providers,
            activeProviderId: 'p-a',
            activeModelId: 'a-chat',
            credentialVersions: { 'p-a': 'kA', 'p-b': 'kB' },
            // 服务端的通过结论属于 A 的凭据与模型。
            check: {
              state: 'verified',
              commandId: 'c-1',
              binding: {
                connectorId: COMPANION_MANUAL_CONNECTOR_ID,
                configRevision: 5,
                credentialVersion: 'kA',
                providerId: 'p-a',
                modelId: 'a-chat',
              },
              startedAt: 1,
              checkedAt: 2,
              elapsedMs: 30,
              evidence: 'network',
              error: null,
            },
          }),
        }),
        notify: noop,
      },
    });

    // A 自己的行显示通过。
    expect(textOf(root)).toContain('连接测试通过');

    // 展开 B：B 的编辑器绝不能借用 A 的通过态。
    openEditor('p-b');
    await flush();
    expect(textOf(root)).toContain('B 供应商');
    // B 的编辑器里没有任何「通过」字样，A 的结论没有借过来。
    expect(byTestId('manual-provider-check-status').props['children']).toBe('未测试');

    click(byTestId('manual-provider-test'));
    await flush();

    expect(tests).toHaveLength(1);
    expect(tests[0]).toMatchObject({
      connectorId: COMPANION_MANUAL_CONNECTOR_ID,
      providerId: 'p-b',
      modelId: 'b-chat',
      expectedConfigRevision: 5,
      expectedCredentialVersion: 'kB',
    });
  });
});

/* --------------------------------------------- 4 · 远端手动供应商严格只读 */

describe('手动供应商：远端 / 不可写时严格只读', () => {
  it('远端模式下输入与按钮全部禁用，点下去也不发任何写', async () => {
    const saves: unknown[] = [];
    const writes: unknown[] = [];
    mount({
      type: ManualProvidersCard,
      props: {
        companion: companion({
          saveModel: (async (command: unknown) => {
            saves.push(command);
            return { ok: false, error: { code: 'not-ready', messageKey: 'e', retryable: true } };
          }) as never,
          writeModelCredential: (async (command: unknown) => {
            writes.push(command);
            return { ok: false, error: { code: 'not-ready', messageKey: 'e', retryable: true } };
          }) as never,
          state: modelState({
            providers: [provider()],
            activeProviderId: 'p-a',
            activeModelId: 'a-chat',
            mode: 'remote',
          }),
        }),
        notify: noop,
      },
    });

    expect(textOf(root)).toContain('远端 Agent 的手动供应商配置为只读');
    expect(disabled(byTestId('manual-provider-add'))).toBe(true);
    expect(disabled(byTestId('manual-provider-delete-p-a'))).toBe(true);
    const activate = maybeTestId('manual-provider-activate-p-a');
    if (activate !== null) expect(disabled(activate)).toBe(true);

    // 即使把保存处理函数叫起来，也必须前置短路。
    const add = maybeTestId('manual-provider-add');
    if (add !== null && !disabled(add)) click(add);
    await flush();
    expect(saves).toHaveLength(0);
    expect(writes).toHaveLength(0);
  });

  it('凭据槽 writable=false 时同样只读', async () => {
    const saves: unknown[] = [];
    mount({
      type: ManualProvidersCard,
      props: {
        companion: companion({
          saveModel: (async (command: unknown) => {
            saves.push(command);
            return { ok: false, error: { code: 'not-ready', messageKey: 'e', retryable: true } };
          }) as never,
          state: modelState({
            providers: [provider()],
            activeProviderId: 'p-a',
            activeModelId: 'a-chat',
            writable: false,
          }),
        }),
        notify: noop,
      },
    });
    expect(disabled(byTestId('manual-provider-add'))).toBe(true);
    expect(disabled(byTestId('manual-provider-delete-p-a'))).toBe(true);
    expect(saves).toHaveLength(0);
  });
});

/* ------------------------------------ 6 · 手动草稿与明文 Key 的换连接清理 */

describe('手动供应商：换连接清空草稿与明文 Key', () => {
  it('A 的保存失败晚到时，不更新 B 的错误、忙态或通知', async () => {
    const old = deferred<Awaited<ReturnType<CompanionView['saveModel']>>>();
    const fresh = deferred<Awaited<ReturnType<CompanionView['saveModel']>>>();
    const notify = vi.fn();
    const views = (connectionId: string, saveModel: CompanionView['saveModel']) =>
      companion({
        saveModel,
        state: { ...modelState({ providers: [provider()] }), connectionId },
      });
    const saveA = vi.fn(() => old.promise);
    mount({ type: ModelPage, props: { companion: views('a', saveA), notify } });
    openEditor('p-a');
    await flush();
    type(byTestId('manual-provider-api-key'), 'key-owned-by-a');
    await flush();
    click(byTestId('manual-provider-save'));
    await flush();
    expect(saveA).toHaveBeenCalledTimes(1);

    const saveB = vi.fn(() => fresh.promise);
    rerender({ companion: views('b', saveB) }, () => {
      expect(maybeTestId('manual-provider-api-key')).toBeNull();
      expect(disabled(byTestId('manual-provider-activate-p-a'))).toBe(false);
    });
    openEditor('p-a');
    await flush();
    click(byTestId('manual-provider-save'));
    await flush();
    expect(saveB).toHaveBeenCalledTimes(1);
    expect(disabled(byTestId('manual-provider-save'))).toBe(true);

    old.resolve({ ok: false, error: makeError('stale-owner') });
    await Promise.resolve();
    await Promise.resolve();
    expect(hasPendingRender()).toBe(false);
    expect(textOf(root)).not.toContain('插件实例已失效');
    expect(disabled(byTestId('manual-provider-save'))).toBe(true);
    expect(notify).not.toHaveBeenCalled();
    fresh.resolve({ ok: false, error: makeError('not-ready') });
    await flush();
  });

  it('在 A 输入明文 Key 后切到 B：草稿、Key 与基线全部作废', async () => {
    const writes: unknown[] = [];
    const companionWithKey = (connectionId: string): CompanionView =>
      companion({
        writeModelCredential: (async (command: unknown) => {
          writes.push(command);
          return { ok: false, error: { code: 'not-ready', messageKey: 'e', retryable: true } };
        }) as never,
        state: {
          ...modelState({
            providers: [provider()],
            activeProviderId: 'p-a',
            activeModelId: 'a-chat',
          }),
          connectionId,
        },
      });

    mount({
      type: ModelPage,
      props: { companion: companionWithKey('c1'), notify: noop },
    });
    click(byTestId('manual-provider-add'));
    await flush();
    type(byTestId('manual-provider-api-key'), 'sk-plaintext-canary');
    await flush();
    expect(byTestId('manual-provider-api-key').props['value']).toBe('sk-plaintext-canary');

    rerender({ companion: companionWithKey('c2') }, () => {
      expect(maybeTestId('manual-provider-api-key')).toBeNull();
    });
    await flush();

    // 换连接后编辑器整个收起，明文 Key 不可能留在界面里。
    expect(maybeTestId('manual-provider-api-key')).toBeNull();
    expect(textOf(root)).not.toContain('sk-plaintext-canary');
    expect(writes).toHaveLength(0);
  });
});

/* ---------------------------------------- 7 · 对话页内联卡走完整契约 */

describe('对话页内联卡：审批与问答走完整契约', () => {
  function voice(): never {
    return {
      state: emptyVoiceState,
      view: null,
      mode: 'send',
      hint: '',
      rules: { ok: false, reason: '未连接' },
      level: 0,
      reload: noop,
      recover: noop,
      start: noop,
      finish: noop,
      cancel: noop,
      send: noop,
      edit: noop,
    } as never;
  }

  function conversationState(prompts: readonly AgentInteractivePrompt[]): DesktopCompanionState {
    return state({
      snapshot: {
        ...state().snapshot!,
        agentPolicy: policy({ revision: 7 }),
        pendingPrompts: prompts,
      },
    });
  }

  it('workspace-pick 携带 promptId 调 pickWorkspaceDirectory', async () => {
    const picks: Array<Record<string, unknown>> = [];
    const pick = async (input: Record<string, unknown>): Promise<never> => {
      picks.push(input);
      return { ok: true, value: null } as never;
    };
    mount({
      type: ConversationPage,
      props: {
        companion: companion({
          pickWorkspaceDirectory: pick as never,
          state: conversationState([
            {
              promptId: 'prompt-9',
              kind: 'workspace-pick',
              taskId: 't-1',
              inputId: 'i-1',
              question: '想换到另一个项目目录。',
              createdAt: 1,
              expiresAt: Date.now() + 30_000,
            },
          ]),
        }),
        voice: voice(),
        notify: noop,
        onGoToStart: noop,
      },
    });

    click(byTestId('conversation-prompt-workspace-pick'));
    await flush();

    expect(picks).toHaveLength(1);
    expect(picks[0]).toMatchObject({ expectedRevision: 7, promptId: 'prompt-9' });
  });

  it('allowFreeText=false 时隐藏自由输入，只留选项与取消', async () => {
    mount({
      type: ConversationPage,
      props: {
        companion: companion({
          state: conversationState([
            {
              promptId: 'prompt-1',
              kind: 'ask-user',
              taskId: 't-1',
              inputId: 'i-1',
              question: '要处理哪一份文件？',
              options: ['全部', '只处理今天'],
              allowFreeText: false,
              createdAt: 1,
              expiresAt: Date.now() + 30_000,
            },
          ]),
        }),
        voice: voice(),
        notify: noop,
        onGoToStart: noop,
      },
    });
    expect(maybeTestId('conversation-prompt-input')).toBeNull();
    expect(maybeTestId('conversation-prompt-option-0')).not.toBeNull();
    expect(maybeTestId('conversation-prompt-cancel')).not.toBeNull();
  });

  it('可以展开问答选项并提交第 5 项', async () => {
    const answerAgentPrompt = vi
      .fn<NonNullable<CompanionView['answerAgentPrompt']>>()
      .mockResolvedValue({
        ok: false,
        error: makeError('not-ready'),
      });
    mount({
      type: ConversationPage,
      props: {
        companion: companion({
          answerAgentPrompt,
          state: conversationState([fiveOptionPrompt()]),
        }),
        voice: voice(),
        notify: noop,
        onGoToStart: noop,
      },
    });
    expect(maybeTestId('conversation-prompt-option-4')).toBeNull();
    click(byTestId('console-prompt-options-expand'));
    await flush();
    expect(byTestId('console-prompt-options-expand').props['aria-expanded']).toBe(true);
    click(byTestId('conversation-prompt-option-4'));
    await flush();
    expect(answerAgentPrompt).toHaveBeenCalledExactlyOnceWith({
      promptId: 'five-options',
      selectedOption: '第五项',
    });
  });

  it('从 A 附加上传成功的图片后切到 B，首帧不展示缩略图，发送不带旧材料 ID', async () => {
    const send = vi
      .fn<CompanionView['send']>()
      .mockResolvedValue({ outcome: 'accepted', error: null });
    const uploadMaterial = vi.fn<NonNullable<CompanionView['uploadMaterial']>>().mockResolvedValue({
      ok: true,
      value: {
        id: 'material-a',
        kind: 'image',
        name: 'a.png',
        mediaType: 'image/png',
        sizeBytes: 1,
        sha256: 'a'.repeat(64),
        durationMs: null,
        audience: { kind: 'owner-private' },
        originInputIds: [],
      },
    });
    mount({
      type: ConversationPage,
      props: {
        companion: companion({ uploadMaterial }),
        voice: voice(),
        notify: noop,
        onGoToStart: noop,
      },
    });

    fire(byTestId('conversation-attach-input'), 'onChange', {
      target: { files: [new File(['a'], 'a.png', { type: 'image/png' })] },
    });
    type(byTestId('conversation-input'), '查看附件');
    await flush();
    expect(byTestId('conversation-attachments').children[0]?.props['data-status']).toBe('ready');
    expect(
      findAll(byTestId('conversation-attachments').children, (node) => node.tag === 'img'),
    ).toHaveLength(1);

    rerender({ companion: companion({ send, state: state({ connectionId: 'c2' }) }) }, () => {
      expect(maybeTestId('conversation-attachments')).toBeNull();
      expect(disabled(byTestId('conversation-send'))).toBe(false);
      fire(byId('conversation-compose'), 'onSubmit', { preventDefault: noop });
    });
    await flush();
    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      '查看附件',
      undefined,
      undefined,
    );
  });

  it('队首换人时旧的拒绝理由与输入草稿自动清空', async () => {
    const conversation = (approvalId: string, promptId: string): CompanionView =>
      companion({
        state: state({
          snapshot: {
            ...state().snapshot!,
            pendingApprovals: [approval({ approvalId })],
            pendingPrompts: [
              {
                promptId,
                kind: 'ask-user',
                taskId: 't-1',
                inputId: 'i-1',
                question: '要不要继续？',
                allowFreeText: true,
                createdAt: 1,
                expiresAt: Date.now() + 30_000,
              },
            ],
          },
        }),
      });

    mount({
      type: ConversationPage,
      props: {
        companion: conversation('ap-1', 'p-1'),
        voice: voice(),
        notify: noop,
        onGoToStart: noop,
      },
    });

    click(byTestId('conversation-approval-reason-toggle'));
    await flush();
    type(byTestId('conversation-approval-reason'), '不批准的理由');
    type(byTestId('conversation-prompt-input'), '第一份答复');
    await flush();
    expect(byTestId('conversation-approval-reason').props['value']).toBe('不批准的理由');

    rerender({ companion: conversation('ap-2', 'p-2') });
    await flush();

    // 新的一条审批/询问带着全新的局部状态：旧的输入一个字都不留。
    expect(maybeTestId('conversation-approval-reason')).toBeNull();
    expect(byTestId('conversation-prompt-input').props['value']).toBe('');
  });

  it('倒计时归零后审批与问答动作全部禁用', async () => {
    mount({
      type: ConversationPage,
      props: {
        companion: companion({
          state: state({
            snapshot: {
              ...state().snapshot!,
              pendingApprovals: [approval({ expiresAt: Date.now() - 1_000 })],
              pendingPrompts: [
                {
                  promptId: 'p-1',
                  kind: 'ask-user',
                  taskId: 't-1',
                  inputId: 'i-1',
                  question: '还在吗？',
                  allowFreeText: true,
                  createdAt: 1,
                  expiresAt: Date.now() - 1_000,
                },
              ],
            },
          }),
        }),
        voice: voice(),
        notify: noop,
        onGoToStart: noop,
      },
    });
    await flush();

    expect(disabled(byTestId('conversation-approval-allow'))).toBe(true);
    expect(disabled(byTestId('conversation-approval-deny'))).toBe(true);
    expect(disabled(byTestId('conversation-prompt-cancel'))).toBe(true);
    expect(textOf(root)).toContain('已超时');
  });
});

/* ------------------------------ 11 · 输入框先处理 IME 与 Shift+Enter */

describe('对话输入框：IME 与 Shift+Enter 优先', () => {
  function mountConversation(onSend: (...args: unknown[]) => Promise<unknown>): void {
    mount({
      type: ConversationPage,
      props: {
        companion: companion({
          send: onSend as never,
          state: state({
            snapshot: {
              ...state().snapshot!,
              skills: [
                {
                  name: 'pet-avatar-creator',
                  description: '从设定图生成形象包。',
                  sourceTier: 'builtin',
                  enabled: true,
                  valid: true,
                },
              ],
            },
          }),
        }),
        voice: {
          state: emptyVoiceState,
          view: null,
          mode: 'send',
          hint: '',
          rules: { ok: false, reason: '未连接' },
          level: 0,
          reload: noop,
          recover: noop,
          start: noop,
          finish: noop,
          cancel: noop,
          send: noop,
          edit: noop,
        } as never,
        notify: noop,
        onGoToStart: noop,
      },
    });
  }

  /** 一次 Enter 按键事件；`native` 模拟浏览器给的原生字段。 */
  function key(over: Record<string, unknown> = {}, native: Record<string, unknown> = {}) {
    return {
      key: 'Enter',
      shiftKey: false,
      nativeEvent: { isComposing: false, keyCode: 13, ...native },
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
      ...over,
    };
  }

  it('输入法组合态的 Enter 不发送', async () => {
    const sent: unknown[] = [];
    mountConversation(async (...args) => {
      sent.push(args);
      return { outcome: 'accepted', error: null };
    });
    type(byTestId('conversation-input'), '你好');
    await flush();

    fire(byTestId('conversation-input'), 'onKeyDown', key({}, { isComposing: true }));
    await flush();
    fire(byTestId('conversation-input'), 'onKeyDown', key({}, { keyCode: 229 }));
    await flush();
    expect(sent).toHaveLength(0);
  });

  it('Shift+Enter 只换行，不发送', async () => {
    const sent: unknown[] = [];
    mountConversation(async (...args) => {
      sent.push(args);
      return { outcome: 'accepted', error: null };
    });
    type(byTestId('conversation-input'), '第一行');
    await flush();

    fire(byTestId('conversation-input'), 'onKeyDown', key({ shiftKey: true }));
    await flush();
    expect(sent).toHaveLength(0);
  });

  it('`/` 浮层打开时 Shift+Enter 仍然换行，不被浮层抢去选技能', async () => {
    const sent: unknown[] = [];
    mountConversation(async (...args) => {
      sent.push(args);
      return { outcome: 'accepted', error: null };
    });
    type(byTestId('conversation-input'), '/pet');
    await flush();
    // 浮层确实开着：否则这条断言就没有守到东西。
    expect(maybeTestId('conversation-skill-picker')).not.toBeNull();

    fire(byTestId('conversation-input'), 'onKeyDown', key({ shiftKey: true }));
    await flush();
    expect(sent).toHaveLength(0);
    // 也没有把草稿换成已选技能。
    expect(byTestId('conversation-input').props['value']).toBe('/pet');
  });
});

/* --------------------------- 11 · 对话页语音条的动作直达 owner */

function controller(over: Partial<VoiceController> = {}): VoiceController {
  return {
    state: emptyVoiceState,
    view: null,
    mode: 'send',
    hint: '',
    rules: { ok: true, reason: null },
    level: 0,
    reload: noop,
    recover: noop,
    start: noop,
    finish: noop,
    cancel: noop,
    send: noop,
    edit: noop,
    ...over,
  };
}

describe('对话页语音条：图标按钮直达 owner', () => {
  function mountPage(voice: VoiceController): void {
    mount({
      type: ConversationPage,
      props: { companion: companion(), voice, notify: noop, onGoToStart: noop },
    });
  }

  it('待机点麦克风开始一次采集', () => {
    const start = vi.fn();
    mountPage(controller({ start }));
    click(byTestId('conversation-voice-toggle'));
    expect(start).toHaveBeenCalledOnce();
  });

  it('录音中点停止格结束，取消图标中断这次采集', () => {
    const finish = vi.fn();
    const cancel = vi.fn();
    mountPage(
      controller({
        state: { ...emptyVoiceState, phase: 'recording' },
        level: 0.4,
        finish,
        cancel,
      }),
    );
    click(byTestId('conversation-voice-toggle'));
    expect(finish).toHaveBeenCalledOnce();
    click(byTestId('voice-cancel'));
    expect(cancel).toHaveBeenCalledOnce();
    expect(byTestId('voice-level').props['aria-valuenow']).toBe(40);
  });

  it('校对态发送与放弃各自走对应动作，编辑只改预览', () => {
    const send = vi.fn();
    const cancel = vi.fn();
    const edit = vi.fn();
    mountPage(
      controller({
        state: { ...emptyVoiceState, phase: 'review', preview: '草稿' },
        send,
        cancel,
        edit,
      }),
    );
    fire(byTestId('voice-preview'), 'onChange', { target: { value: '改过的' } });
    expect(edit).toHaveBeenCalledExactlyOnceWith('改过的');
    click(byTestId('voice-send'));
    expect(send).toHaveBeenCalledOnce();
    click(byTestId('voice-discard'));
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('关闭语音错误后，重试时即使复用原错误也重新显示', async () => {
    const cancel = vi.fn();
    const start = vi.fn();
    const voice = controller({
      state: { ...emptyVoiceState, phase: 'error', notice: '没有获得麦克风权限。' },
      cancel,
      start,
    });
    mountPage(voice);
    expect(textOf(byTestId('voice-error').children)).toContain('没有获得麦克风权限。');
    click(byTestId('voice-cancel'));
    await flush();
    // 取消会把释放状态重置成已结算；关闭提示只是本地的，不动 owner。
    expect(cancel).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(maybeTestId('voice-error')).toBeNull();

    click(byTestId('conversation-voice-toggle'));
    await flush();
    expect(start).toHaveBeenCalledOnce();
    expect(textOf(byTestId('voice-error').children)).toContain('没有获得麦克风权限。');

    click(byTestId('voice-cancel'));
    await flush();
    expect(maybeTestId('voice-error')).toBeNull();
    rerender({ voice: { ...voice, state: { ...voice.state } } });
    expect(textOf(byTestId('voice-error').children)).toContain('没有获得麦克风权限。');
    expect(cancel).not.toHaveBeenCalled();
  });

  it('释放没有确认时保留提示与禁用麦克风，绝不调用取消', () => {
    const cancel = vi.fn();
    mountPage(
      controller({
        state: {
          ...emptyVoiceState,
          phase: 'error',
          notice: '麦克风没有确认放开。请重试，或重新开始一次。',
          release: 'failed',
        },
        rules: { ok: false, reason: '上一次采集的设备没有确认放开，请重试或重启。' },
        cancel,
      }),
    );
    expect(textOf(byTestId('voice-error').children)).toContain('麦克风没有确认放开');
    expect(maybeTestId('voice-cancel')).toBeNull();
    expect(byTestId('conversation-voice-toggle').props['disabled']).toBe(true);
    expect(cancel).not.toHaveBeenCalled();
  });

  it('转写中把 owner 的说明放回状态位，不拿阶段文案盖掉恢复指引', () => {
    const voice = controller({ state: { ...emptyVoiceState, phase: 'transcribing' } });
    mountPage(voice);
    expect(byTestId('voice-state').props['role']).toBe('status');
    rerender({ voice: { ...voice, state: { ...voice.state, notice: '结果还没回来。' } } });
    expect(byTestId('voice-state').props['role']).toBe('status');
    expect(textOf(byTestId('voice-state').children)).toBe('结果还没回来。');
    expect(maybeTestId('voice-recover')).not.toBeNull();
  });

  it('转写中先取消，再按提示重新读取一次', () => {
    const cancel = vi.fn();
    const recover = vi.fn();
    mountPage(
      controller({
        state: {
          ...emptyVoiceState,
          phase: 'transcribing',
          notice: '结果还没回来。',
        },
        cancel,
        recover,
      }),
    );
    click(byTestId('voice-recover'));
    expect(recover).toHaveBeenCalledOnce();
    click(byTestId('voice-cancel'));
    expect(cancel).toHaveBeenCalledOnce();
  });
});

/* ------------------------------------- 8 · 允许 blob: 附件缩略图预览 */
describe('设置台 CSP 允许 blob: 缩略图', () => {
  it('img-src 带 blob:，其余限制不变', () => {
    const html = readFileSync(fileURLToPath(new URL('../index.html', import.meta.url)), 'utf8');
    const policy = /content="([^"]+)"/.exec(html)?.[1] ?? '';
    expect(policy).toContain("img-src 'self' data: blob:");
    // 只放开图片这一条：脚本、样式与网络连接的限制一条都不放松。
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("script-src 'self'");
    expect(policy).toContain("connect-src 'none'");
  });
});

/* ------------------------------- 5 + 6 · 技能卡实盘重扫与按连接隔离 */

describe('技能卡：刷新走实盘重扫，旧连接目录不盖住新快照', () => {
  const skill = (name: string, description: string) => ({
    name,
    description,
    sourceTier: 'workspace' as const,
    enabled: true,
    valid: true,
  });

  it('点刷新调用 rescanSkills，并展示重扫回来的新增条目', async () => {
    const rescans: number[] = [];
    mount({
      type: AgentSkillsCard,
      props: {
        companion: companion({
          rescanSkills: (async () => {
            rescans.push(1);
            return {
              ok: true,
              value: {
                skills: [skill('brand-new', '刚扫出来的技能')],
                revision: 9,
              },
            };
          }) as never,
        }),
        notify: noop,
      },
    });

    click(byTestId('skills-refresh'));
    await flush();

    expect(rescans).toHaveLength(1);
    expect(textOf(root)).toContain('刚扫出来的技能');
    expect(maybeTestId('skill-row-workspace-brand-new')).not.toBeNull();
  });

  it('A 的技能切换失败晚到时，不更新 B 的错误、忙态或通知', async () => {
    type Toggle = NonNullable<CompanionView['toggleSkill']>;
    const old = deferred<Awaited<ReturnType<Toggle>>>();
    const fresh = deferred<Awaited<ReturnType<Toggle>>>();
    const notify = vi.fn();
    const view = (connectionId: string, toggleSkill: Toggle): CompanionView => {
      const skills = [skill('same', connectionId)];
      return companion({
        state: state({ connectionId, snapshot: { ...state().snapshot!, skills } }),
        readSkills: async () => ({ ok: true, value: { skills, revision: 3 } }),
        toggleSkill,
      });
    };
    const toggleA = vi.fn(() => old.promise);
    mount({
      type: PluginsPage,
      props: {
        companion: view('a', toggleA),
        notify,
        available: true,
        loading: false,
        error: null,
        onRetry: noop,
        onOpenPermissions: noop,
        pending: new Map(),
        snapshot: {
          host: {
            runtime: 'ready',
            installedPlugins: 0,
            activePlugins: 0,
            unreadyPlugins: 0,
            pendingRestartPlugins: 0,
            runningTasks: 0,
            pendingWork: 0,
          },
          plugins: [],
        },
      },
    });
    choose(byTestId('skill-toggle-workspace-same'));
    await flush();
    expect(toggleA).toHaveBeenCalledTimes(1);

    const toggleB = vi.fn(() => fresh.promise);
    rerender({ companion: view('b', toggleB) }, () => {
      expect(disabled(byTestId('skill-toggle-workspace-same'))).toBe(false);
      expect(textOf(byTestId('skill-row-workspace-same').children)).toContain('b');
    });
    choose(byTestId('skill-toggle-workspace-same'));
    await flush();
    expect(toggleB).toHaveBeenCalledTimes(1);
    old.resolve({ ok: false, error: makeError('stale-owner') });
    await Promise.resolve();
    await Promise.resolve();
    expect(hasPendingRender()).toBe(false);
    expect(textOf(root)).not.toContain('插件实例已失效');
    expect(disabled(byTestId('skill-toggle-workspace-same'))).toBe(true);
    expect(notify).not.toHaveBeenCalled();
    fresh.resolve({ ok: false, error: makeError('not-ready') });
    await flush();
  });

  it('换连接时旧目录立刻清空；在途旧请求晚到也不污染新连接', async () => {
    let settle: (value: unknown) => void = () => undefined;
    const rescanSkills = (): Promise<unknown> =>
      new Promise((resolve) => {
        settle = resolve;
      });
    const view = (connectionId: string, names: readonly string[]): CompanionView =>
      companion({
        rescanSkills: rescanSkills as never,
        state: state({
          connectionId,
          snapshot: {
            ...state().snapshot!,
            skills: names.map((name) => skill(name, `${name} 的描述`)),
          },
        }),
      });

    mount({ type: AgentSkillsCard, props: { companion: view('c1', ['a-skill']), notify: noop } });
    click(byTestId('skills-refresh'));
    await flush();

    // 切到连接 B：A 的目录必须立刻消失，先显示 B 自己的快照。
    rerender({ companion: view('c2', ['b-skill']) });
    await flush();
    expect(textOf(root)).not.toContain('a-skill 的描述');
    expect(textOf(root)).toContain('b-skill 的描述');

    // A 的重扫这时才回来：它属于上一条连接，不能盖住 B。
    settle({
      ok: true,
      value: { skills: [skill('a-skill', 'a-skill 的描述')], revision: 3 },
    });
    await flush();
    expect(textOf(root)).not.toContain('a-skill 的描述');
    expect(textOf(root)).toContain('b-skill 的描述');
  });
});

/* ------------------------------------- 6 · 模型页按连接隔离生图目录 */
describe('语音输入：测试只属于发起时的配置', () => {
  const asr: VoiceView = {
    version: 1,
    feature: { providerRef: 'asr', finishMode: 'send', source: 'ready', configRevision: 2 },
    providers: [
      {
        providerRef: 'asr',
        label: 'ASR',
        synthetic: false,
        source: 'ready',
        configRevision: 1,
        settings: {
          baseUrl: 'https://asr.example.test/v1',
          modelRef: 'mimo-asr',
          authMode: 'gateway-key',
          protocol: 'mimo-native',
        },
        bindingId: 'binding',
        credential: { available: true, writable: false, source: 'memory', version: 'v1' },
        readiness: 'configured',
        reason: null,
      },
    ],
  };

  it.each(['feature revision', 'connection'] as const)(
    '%s change releases the old test and discards its late verdict',
    async (change) => {
      const old = deferred<Result<VoiceView>>();
      const result: Result<VoiceView> = {
        ok: true,
        value: {
          ...asr,
          connectionCheck: {
            providerRef: 'asr',
            bindingId: 'binding',
            featureRevision: 2,
            status: 'passed',
            error: null,
          },
        },
      };
      const testAsrConnection = vi.fn(() => old.promise);
      const reload = vi.fn();
      const voice = controller({ view: asr, reload });
      mount({
        type: VoiceCard,
        props: { companion: companion({ testAsrConnection }), voice, notify: noop },
      });
      click(byTestId('voice-test'));
      await flush();
      expect(testAsrConnection).toHaveBeenCalledExactlyOnceWith({
        providerRef: 'asr',
        bindingId: 'binding',
        expectedFeatureRevision: 2,
      });
      expect(disabled(byTestId('voice-test'))).toBe(true);

      rerender({
        companion: companion({
          testAsrConnection,
          state: state({ connectionId: change === 'connection' ? 'c2' : 'c1' }),
        }),
        voice: {
          ...voice,
          view: {
            ...asr,
            feature: { ...asr.feature, configRevision: change === 'feature revision' ? 3 : 2 },
          },
        },
      });
      expect(disabled(byTestId('voice-test'))).toBe(false);
      old.resolve(result);
      await flush();
      expect(reload).not.toHaveBeenCalled();
      expect(maybeTestId('voice-test-result')).toBeNull();
    },
  );
});

describe('模型页：生图目录与模型视图按 Agent 目标隔离', () => {
  const catalog = (id: string, label = id): CompanionImageCatalog => ({
    status: 'ready',
    connectorId: 'magpie',
    models: [{ id, label }],
    defaultModelId: id,
  });

  /** 一次可控的目录读取：测试决定它什么时候、带什么回来。 */
  const deferredReads = (): {
    readImageCatalog: () => Promise<Result<CompanionImageCatalog>>;
    pending: ((value: Result<CompanionImageCatalog>) => void)[];
  } => {
    const pending: ((value: Result<CompanionImageCatalog>) => void)[] = [];
    return {
      readImageCatalog: () =>
        new Promise<Result<CompanionImageCatalog>>((resolve) => {
          pending.push(resolve);
        }),
      pending,
    };
  };

  it('挂载即自动读一次目录；换连接后旧目录立刻消失，在途旧请求也不污染新连接', async () => {
    const { readImageCatalog, pending } = deferredReads();
    const view = (connectionId: string): CompanionView =>
      companion({
        readImageCatalog,
        state: { ...state({ connectionId }), snapshot: { ...state().snapshot! } },
      });

    mount({ type: ModelPage, props: { companion: view('c1'), notify: noop } });
    await flush();
    // 不再需要用户先点一次「重新获取模型」。
    expect(pending).toHaveLength(1);
    pending[0]!({ ok: true, value: catalog('img-from-connection-a', 'A 的生图模型') });
    await flush();
    expect(textOf(root)).toContain('A 的生图模型');

    // 再点一次刷新：这一次的请求还挂在路上。
    click(byTestId('model-magpie-image-refresh'));
    await flush();
    expect(pending).toHaveLength(2);

    rerender({ companion: view('c2') }, () => {
      expect(textOf(root)).not.toContain('A 的生图模型');
    });
    await flush();
    // 新连接自己也要读一份。
    expect(pending).toHaveLength(3);

    // A 的旧请求这时才回来：它已经属于上一条连接，不能落在 B 的界面上。
    pending[1]!({ ok: true, value: catalog('img-from-connection-a', 'A 的生图模型') });
    await flush();
    expect(textOf(root)).not.toContain('A 的生图模型');

    pending[2]!({ ok: true, value: catalog('img-from-connection-b', 'B 的生图模型') });
    await flush();
    expect(textOf(root)).toContain('B 的生图模型');
  });

  it('自动读取失败后不再自动重试，只有手动刷新或换目标才会再读', async () => {
    const readImageCatalog = vi.fn(async () => ({
      ok: false as const,
      error: makeError('unavailable', false),
    }));
    mount({
      type: ModelPage,
      props: {
        companion: companion({
          readImageCatalog: readImageCatalog as never,
          state: { ...state({ connectionId: 'c1' }), snapshot: { ...state().snapshot! } },
        }),
        notify: noop,
      },
    });
    await flush();
    await flush();
    expect(readImageCatalog).toHaveBeenCalledTimes(1);
    expect(byTestId('model-magpie-image-refresh')).toBeDefined();

    click(byTestId('model-magpie-image-refresh'));
    await flush();
    expect(readImageCatalog).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['c2', 'e'],
    ['c1', 'e2'],
  ])('换目标（连接 %s，代次 %s）清除旧结论并重读目录', async (connectionId, epoch) => {
    const readImageCatalog = vi.fn(async () => ({
      ok: true as const,
      value: catalog('codex/gpt-image-2', 'GPT Image · ChatGPT'),
    }));
    const view = (connectionId: string, epoch = 'e'): CompanionView =>
      companion({
        readImageCatalog,
        state: state({ connectionId, snapshot: { ...state().snapshot!, epoch } }),
      });

    mount({ type: ModelPage, props: { companion: view('c1'), notify: noop } });
    await flush();
    // 自动读取一次之后，「测试连接」再发一次自己的请求。
    const before = readImageCatalog.mock.calls.length;
    click(byTestId('model-magpie-image-test'));
    await flush();
    expect(readImageCatalog.mock.calls.length).toBe(before + 1);
    expect(textOf([byTestId('model-magpie-image-test-result')])).toMatch(
      /^连接正常 · GPT Image · ChatGPT（\d+ ms）$/u,
    );

    const fresh = deferred<{ ok: true; value: CompanionImageCatalog }>();
    readImageCatalog.mockImplementationOnce(() => fresh.promise);
    rerender({ companion: view(connectionId, epoch) }, () => {
      expect(maybeTestId('model-magpie-image-test-result')).toBeNull();
      expect(maybeTestId('model-magpie-image-active')).toBeNull();
    });
    await flush();
    expect(readImageCatalog).toHaveBeenCalledTimes(before + 2);
    fresh.resolve({ ok: true, value: catalog('fresh-image', '新目标的生图模型') });
    await flush();
    expect(textOf([byTestId('model-magpie-image-active')])).toContain('新目标的生图模型');
  });
});

/* ------------------------------------------ 12 · 断线审批提示诚实化 */
describe('对话页断线审批：只说连接断了', () => {
  it('断线时禁用动作，并说明重连后再确认结果', async () => {
    mount({
      type: ConversationPage,
      props: {
        companion: companion({
          state: state({
            phase: 'offline',
            snapshot: {
              ...state().snapshot!,
              pendingApprovals: [approval()],
            },
          }),
        }),
        voice: {
          state: emptyVoiceState,
          view: null,
          mode: 'send',
          hint: '',
          rules: { ok: false, reason: '未连接' },
          level: 0,
          reload: noop,
          recover: noop,
          start: noop,
          finish: noop,
          cancel: noop,
          send: noop,
          edit: noop,
        } as never,
        notify: noop,
        onGoToStart: noop,
      },
    });

    expect(disabled(byTestId('conversation-approval-allow'))).toBe(true);
    expect(textOf(root)).toContain('连接已断开，重连后确认处置结果');
    expect(textOf(root)).not.toContain('待审批已按安全规则拒绝');
  });
});

/* ------------------------------------------------ 10 · 重试比较完整负载 */

describe('对话重试：负载变了就换 commandId', () => {
  const base = {
    text: '整理这些文件',
    materialIds: ['m-1', 'm-2'],
    skillHint: 'pet-avatar-creator',
    connectionId: 'c1',
  };
  const attempt = { ...base, commandId: 'cmd-1' };

  it('整份负载一致才算同一次提交', () => {
    expect(sameMessageAttempt(attempt, { ...base })).toBe(true);
  });

  it('正文、附件（含顺序）、技能或连接任一变化都不算同一次提交', () => {
    expect(sameMessageAttempt(attempt, { ...base, text: '整理这些文件。' })).toBe(false);
    // 附件换了：不同的一份材料，绝不能复用旧 commandId。
    expect(sameMessageAttempt(attempt, { ...base, materialIds: ['m-1', 'm-3'] })).toBe(false);
    // 顺序变了也是不同的一次提交。
    expect(sameMessageAttempt(attempt, { ...base, materialIds: ['m-2', 'm-1'] })).toBe(false);
    expect(sameMessageAttempt(attempt, { ...base, materialIds: ['m-1'] })).toBe(false);
    expect(sameMessageAttempt(attempt, { ...base, skillHint: null })).toBe(false);
    expect(sameMessageAttempt(attempt, { ...base, connectionId: 'c2' })).toBe(false);
  });

  it('内容不变的「结果未知」重试复用同一个 commandId', async () => {
    const sent: Array<{ commandId: string; body: unknown }> = [];
    const send = async (
      commandId: string,
      _text: string,
      _taskId: unknown,
      body: unknown,
    ): Promise<{ outcome: string; error: null }> => {
      sent.push({ commandId, body });
      return { outcome: 'uncertain', error: null };
    };
    mount({
      type: ConversationPage,
      props: {
        companion: companion({ send: send as never, state: state() }),
        voice: {
          state: emptyVoiceState,
          view: null,
          mode: 'send',
          hint: '',
          rules: { ok: false, reason: '未连接' },
          level: 0,
          reload: noop,
          recover: noop,
          start: noop,
          finish: noop,
          cancel: noop,
          send: noop,
          edit: noop,
        } as never,
        notify: noop,
        onGoToStart: noop,
      },
    });

    type(byTestId('conversation-input'), '整理这些文件');
    await flush();
    // 发送是表单提交：回车与点按钮走的是同一条 onSubmit。
    fire(byId('conversation-compose'), 'onSubmit', { preventDefault: () => undefined });
    await flush();
    expect(sent).toHaveLength(1);

    fire(byId('conversation-compose'), 'onSubmit', { preventDefault: () => undefined });
    await flush();
    expect(sent).toHaveLength(2);
    expect(sent[1]!.commandId).toBe(sent[0]!.commandId);
  });
});

/* ------------------------------------- 13 · 人格页连上即自动读取 */

describe('人格页：连上就自动读取', () => {
  const profile = (over: Partial<CompanionProfileView> = {}): CompanionProfileView => ({
    agentId: 'agent-1',
    name: '阿蓝',
    persona: '你是阿蓝，说话简短。',
    revision: 1,
    management: {
      application: { appliedRevision: 1, error: null },
      launchOverrides: { name: false, persona: false },
    },
    ...over,
  });

  const memory = (): CompanionMemoryView => ({
    agentId: 'agent-1',
    revision: 0,
    application: { appliedRevision: null, error: null },
    usage: { count: 0, dataBytes: 0, originBytes: 0 },
    facts: [],
  });

  const reader = (): {
    readProfile: CompanionView['readProfile'];
    readMemory: CompanionView['readMemory'];
  } => ({
    readProfile: vi.fn(async () => ({ ok: true as const, value: profile() })),
    readMemory: vi.fn(async () => ({ ok: true as const, value: memory() })),
  });

  it('live 挂载即读取人格与记忆，正文直接进输入框', async () => {
    const { readProfile, readMemory } = reader();
    mount({
      type: PersonaPage,
      props: { companion: companion({ readProfile, readMemory }), notify: noop },
    });
    await flush();

    expect(readProfile).toHaveBeenCalledTimes(1);
    expect(readMemory).toHaveBeenCalledTimes(1);
    expect(byTestId('profile-name').props['value']).toBe('阿蓝');
    expect(byTestId('profile-persona').props['value']).toBe('你是阿蓝，说话简短。');
    expect(maybeTestId('profile-save')).not.toBeNull();
    expect(maybeTestId('profile-reset-default')).not.toBeNull();
    // 读取是自动的：页面不再留手动读取按钮。
    expect(maybeTestId('persona-read')).toBeNull();
  });

  it('断线时不读；重新连上后自动读一次', async () => {
    const { readProfile, readMemory } = reader();
    const view = (phase: DesktopCompanionState['phase']): CompanionView =>
      companion({ readProfile, readMemory, state: state({ phase }) });
    mount({ type: PersonaPage, props: { companion: view('offline'), notify: noop } });
    await flush();
    expect(readProfile).not.toHaveBeenCalled();
    expect(readMemory).not.toHaveBeenCalled();

    rerender({ companion: view('live') });
    await flush();
    expect(readProfile).toHaveBeenCalledTimes(1);
    expect(readMemory).toHaveBeenCalledTimes(1);
  });

  it('换连接：清掉旧正文并自动读新连接的人格', async () => {
    const readMemory = vi.fn(async () => ({ ok: true as const, value: memory() }));
    const view = (
      connectionId: string,
      name: string,
    ): { companion: CompanionView; readProfile: CompanionView['readProfile'] } => {
      const readProfile = vi.fn(async () => ({ ok: true as const, value: profile({ name }) }));
      return {
        companion: companion({ readProfile, readMemory, state: state({ connectionId }) }),
        readProfile,
      };
    };

    const first = view('c1', 'A 的人格');
    mount({ type: PersonaPage, props: { companion: first.companion, notify: noop } });
    await flush();
    expect(byTestId('profile-name').props['value']).toBe('A 的人格');

    const second = view('c2', 'B 的人格');
    rerender({ companion: second.companion });
    await flush();
    expect(second.readProfile).toHaveBeenCalledTimes(1);
    expect(byTestId('profile-name').props['value']).toBe('B 的人格');
  });

  it('「重置为默认」把内置默认人格填回输入框', async () => {
    const { readProfile, readMemory } = reader();
    mount({
      type: PersonaPage,
      props: { companion: companion({ readProfile, readMemory }), notify: noop },
    });
    await flush();

    click(byTestId('profile-reset-default'));
    await flush();
    expect(byTestId('profile-name').props['value']).toBe(COMPANION_DEFAULT_NAME);
    expect(byTestId('profile-persona').props['value']).toBe(COMPANION_DEFAULT_PERSONA);
  });

  it.each(['agentId', 'epoch'])('同一连接更换 %s 后清除旧草稿并读取新正文', async (changed) => {
    const { readProfile, readMemory } = reader();
    mount({
      type: PersonaPage,
      props: { companion: companion({ readProfile, readMemory }), notify: noop },
    });
    await flush();
    type(byTestId('profile-name'), 'A 的未保存草稿');
    await flush();
    expect(byTestId('profile-name').props['value']).toBe('A 的未保存草稿');
    const stale = deferred<Result<CompanionProfileView>>();
    const before = state().snapshot!;
    const edited = { ...before, agent: { ...before.agent, profileRevision: 2 } };
    const readOldProfile = vi.fn(() => stale.promise);
    rerender({
      companion: companion({
        readProfile: readOldProfile,
        readMemory,
        state: state({ snapshot: edited }),
      }),
    });
    expect(readOldProfile).toHaveBeenCalledOnce();

    const agentId = changed === 'agentId' ? 'agent-2' : before.agent.id;
    const readNewProfile = vi.fn(async () => ({
      ok: true as const,
      value: profile({ agentId, name: 'B 的人格', revision: 2 }),
    }));
    rerender(
      {
        companion: companion({
          readProfile: readNewProfile,
          readMemory,
          state: state({
            snapshot: {
              ...edited,
              agent: { ...edited.agent, id: agentId },
              epoch: changed === 'epoch' ? 'e2' : edited.epoch,
            },
          }),
        }),
      },
      () => expect(byTestId('profile-name').props['value']).toBe(''),
    );
    stale.resolve({ ok: true, value: profile({ name: 'A 的迟到响应', revision: 2 }) });
    await flush();
    expect(readNewProfile).toHaveBeenCalledOnce();
    expect(byTestId('profile-name').props['value']).toBe('B 的人格');
  });

  it.each(['reload failure', 'late initial read'])(
    '%s keeps persona editable and supports retry',
    async (scenario) => {
      const initial = deferred<Result<CompanionProfileView>>();
      const { readMemory } = reader();
      const readProfile = vi
        .fn<CompanionView['readProfile']>()
        .mockReturnValueOnce(initial.promise)
        .mockResolvedValueOnce(
          scenario === 'reload failure'
            ? { ok: false, error: makeError('unavailable') }
            : { ok: true, value: profile() },
        )
        .mockResolvedValue({ ok: true, value: profile({ name: '第二版', revision: 2 }) });
      mount({
        type: PersonaPage,
        props: { companion: companion({ readProfile, readMemory }), notify: noop },
      });
      const settleInitial = () => initial.resolve({ ok: true, value: profile() });
      if (scenario === 'reload failure') {
        settleInitial();
        await flush();
      }
      const before = state().snapshot!;
      rerender({
        companion: companion({
          readProfile,
          readMemory,
          state: state({ snapshot: { ...before, agent: { ...before.agent, profileRevision: 2 } } }),
        }),
      });
      if (scenario === 'late initial read') {
        expect(readProfile).toHaveBeenCalledOnce();
        settleInitial();
      }
      await flush();
      expect(readProfile).toHaveBeenCalledTimes(2);
      expect(byTestId('profile-name').props['value']).toBe('阿蓝');
      expect(byTestId('profile-persona').props['readOnly']).not.toBe(true);
      if (scenario === 'reload failure') expect(maybeTestId('persona-error')).not.toBeNull();
      click(byTestId('profile-retry'));
      await flush();
      expect(readProfile).toHaveBeenCalledTimes(3);
      expect(byTestId('profile-name').props['value']).toBe('第二版');
      expect(maybeTestId('profile-retry')).toBeNull();
    },
  );
});
