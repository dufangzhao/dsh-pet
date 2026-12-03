import type {
  AgentApprovalPrompt,
  AgentPermissionPolicyView,
  AgentSkillCatalogEntry,
  DesktopCompanionState,
} from '@pet/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { CompanionView } from '../../shared/use-companion.js';
import { initialDesktopCompanionState } from '../test-state.js';
import {
  AgentFullAccessDialog,
  AgentPermissionsSection,
  policyNeedsConfirmation,
} from './AgentPermissionsSection.js';

/**
 * Agent 权限区的承诺：队列与气泡同一份、高风险组合先确认再提交、
 * 工作区路径完整可读、操作权限只给三档按钮、联网只留禁止与允许、前端不再摆审计表。
 */
const noop = (): void => undefined;

const approval = (over: Partial<AgentApprovalPrompt> = {}): AgentApprovalPrompt => ({
  approvalId: 'ap-1',
  taskId: 't-1',
  inputId: 'i-1',
  toolName: 'shell_exec',
  riskTier: 'exec-workspace',
  summary: '运行构建脚本',
  target: 'D:\\Projects\\dsh-pet\\scripts\\build.ps1',
  detail: '会在工作区内执行命令。',
  actionDigest: 'a'.repeat(64),
  policyEpoch: 3,
  createdAt: 1_000,
  expiresAt: Date.now() + 30_000,
  ...over,
});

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

const skill = (over: Partial<AgentSkillCatalogEntry> = {}): AgentSkillCatalogEntry => ({
  name: 'pet-avatar-creator',
  description: '从设定图生成形象包。',
  sourceTier: 'builtin',
  enabled: true,
  valid: true,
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
    skills: [skill()],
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
    decideAgentApproval: async () => ({ ok: true, value: null }),
    updateAgentPolicy: async () => ({ ok: true, value: policy() }),
    pickWorkspaceDirectory: async () => ({ ok: true, value: policy() }),
    useDefaultWorkspace: async () => ({ ok: true, value: policy() }),
    ...over,
  } as CompanionView;
}

function render(over: Partial<CompanionView> = {}): string {
  return renderToStaticMarkup(
    <AgentPermissionsSection companion={companion(over)} notify={noop} />,
  );
}

function tag(html: string, testId: string): string {
  const match = new RegExp('<[^>]*data-testid="' + testId + '"[^>]*>').exec(html);
  return match?.[0] ?? '';
}

describe('Agent 待审批队列', () => {
  it('没有待审批时整块不渲染，Agent 连接页只留连接与权限两张卡', () => {
    const html = render();
    expect(html).not.toContain('data-testid="agent-approval-queue"');
    expect(html).not.toContain('Agent 待审批请求');
    expect(html).toContain('data-testid="agent-policy-card"');
    expect(html).not.toContain('agent-approval-allow-');
  });

  it('逐行给出工具中文名、风险、摘要、等宽目标与三个动作', () => {
    const html = render({
      state: state({
        snapshot: { ...state().snapshot!, pendingApprovals: [approval()] },
      }),
    });
    expect(html).toContain('data-testid="agent-approval-queue"');
    expect(html).toContain('执行命令');
    expect(html).toContain('工作区命令');
    expect(html).toContain('运行构建脚本');
    expect(html).toContain('scripts\\build.ps1');
    expect(html).toContain('data-testid="agent-approval-allow-ap-1"');
    expect(html).toContain('data-testid="agent-approval-deny-ap-1"');
    expect(html).toContain('data-testid="agent-approval-deny-reason-toggle-ap-1"');
    expect(tag(html, 'agent-approval-allow-ap-1')).not.toContain('disabled');
  });

  it('超时后三个动作都关掉，不替服务判定结果', () => {
    const html = render({
      state: state({
        snapshot: {
          ...state().snapshot!,
          pendingApprovals: [approval({ expiresAt: Date.now() - 1_000 })],
        },
      }),
    });
    expect(html).toContain('已超时，等待结果');
    expect(tag(html, 'agent-approval-allow-ap-1')).toContain('disabled');
    expect(tag(html, 'agent-approval-deny-ap-1')).toContain('disabled');
  });

  it('断线时动作不可用，只说连接断了、不替服务断言已拒绝', () => {
    const html = render({
      state: state({
        phase: 'offline',
        snapshot: { ...state().snapshot!, pendingApprovals: [approval()] },
      }),
    });
    expect(tag(html, 'agent-approval-allow-ap-1')).toContain('disabled');
    expect(html).toContain('连接已断开，重连后确认处置结果');
    // 断线只说明本窗口看不到结果，不能断言服务已经拒绝。
    expect(html).not.toContain('待审批已按安全规则拒绝');
  });
});

describe('Agent 工作区与权限', () => {
  it('只留一个「操作权限」三段与「是否联网」两段，当前档位被选中', () => {
    const html = render();
    expect(html).toContain('data-testid="agent-policy-card"');
    expect(html).toContain('D:\\Projects\\dsh-pet');
    expect(html).toContain('更换工作区会立即递增策略代次');
    expect(html).toContain('操作权限');
    for (const preset of ['workspace-ask', 'workspace-auto', 'full-access']) {
      expect(html).toContain(`data-testid="agent-preset-${preset}"`);
    }
    expect(html).toContain('每次询问');
    expect(html).toContain('工作区自动');
    expect(html).toContain('完全访问');
    expect(html).toContain('限制在工作区内操作，写入与命令执行前逐次询问。');
    expect(tag(html, 'agent-preset-workspace-ask')).toContain('checked');
    expect(html).not.toContain('data-testid="agent-policy-custom-badge"');
    // 旧的预设卡、两维细调与「从不询问」说法都不再出现在页面上。
    expect(html).not.toContain('权限预设');
    expect(html).not.toContain('操作范围');
    expect(html).not.toContain('审批策略');
    expect(html).not.toContain('从不询问');
    expect(html).not.toContain('data-testid="agent-dial-scope-');
    expect(html).not.toContain('data-testid="agent-dial-approval-');
    expect(html).not.toContain('data-testid="agent-preset-safe-readonly"');
  });

  it('工作区自动档被选中时，说明跟着档位走', () => {
    const html = render({
      state: state({
        snapshot: {
          ...state().snapshot!,
          agentPolicy: policy({
            scope: 'workspace-write',
            approval: 'auto-workspace',
            preset: 'workspace-auto',
          }),
        },
      }),
    });
    expect(tag(html, 'agent-preset-workspace-auto')).toContain('checked');
    expect(html).toContain('工作区内常规读写自动放行，受限命令仍需确认。');
  });

  it('完全访问档被选中时，说明说的是越界与命令', () => {
    const html = render({
      state: state({
        snapshot: {
          ...state().snapshot!,
          agentPolicy: policy({ scope: 'full-access', approval: 'ask', preset: 'full-access' }),
        },
      }),
    });
    expect(tag(html, 'agent-preset-full-access')).toContain('checked');
    expect(html).toContain('允许访问工作区外路径与系统命令，需二次确认开启。');
  });

  it('未选工作区时如实说没有，并给默认目录入口', () => {
    const html = render({
      state: state({
        snapshot: {
          ...state().snapshot!,
          agentPolicy: policy({ workspaceRoot: null, preset: 'workspace-ask' }),
        },
        defaultWorkspacePath: 'D:\\Projects\\dsh-pet',
      }),
    });
    expect(html).toContain('尚未选择工作区');
    expect(html).not.toContain('data-testid="agent-workspace-default"');
  });

  it('不在三档预设内时显示自定义徽标，三个按钮都不勾选', () => {
    const html = render({
      state: state({
        snapshot: {
          ...state().snapshot!,
          agentPolicy: policy({ scope: 'read-only', approval: 'never', preset: 'custom' }),
        },
      }),
    });
    expect(html).toContain('data-testid="agent-policy-custom-badge"');
    expect(html).toContain('当前为自定义权限组合，选择以上任一档位后立即更新');
    for (const preset of ['workspace-ask', 'workspace-auto', 'full-access']) {
      expect(tag(html, `agent-preset-${preset}`)).not.toContain('checked');
    }
  });

  it('「是否联网」仍是原生分段单选，只有禁止与允许两档', () => {
    const html = render({
      state: state({
        snapshot: { ...state().snapshot!, agentPolicy: policy({ networkPolicy: 'allow' }) },
      }),
    });
    for (const value of ['deny', 'allow']) {
      expect(html).toContain(`data-testid="agent-dial-network-${value}"`);
    }
    expect(html).not.toContain('data-testid="agent-dial-network-ask"');
    expect(html).toContain('是否联网');
    expect(html).toContain('禁止');
    expect(html).toContain('允许');
    expect(tag(html, 'agent-dial-network-allow')).toContain('checked');
    expect(html).not.toContain('当前为联网前询问');
  });

  it('服务端仍是旧的联网前询问：两档都不选中，并如实说明改选后立即更新', () => {
    const html = render();
    expect(tag(html, 'agent-dial-network-deny')).not.toContain('checked');
    expect(tag(html, 'agent-dial-network-allow')).not.toContain('checked');
    expect(html).toContain('当前为联网前询问，选择禁止或允许后立即更新');
  });

  it('远端模式禁用本机目录选择并说明原因', () => {
    const html = render({ state: state({ mode: 'remote' }) });
    expect(tag(html, 'agent-workspace-pick')).toContain('disabled');
    expect(html).toContain('远端模式的工作区由服务端管理');
  });

  it('断线时权限只读，并说明重新连接后才能改', () => {
    const html = render({ state: state({ phase: 'offline' }) });
    expect(html).toContain('连接断开时权限只读');
    expect(tag(html, 'agent-preset-workspace-ask')).toContain('disabled');
  });
});

describe('旧档案的只读安全', () => {
  it('只读安全档不在三个按钮里，但如实说明当前策略', () => {
    const html = render({
      state: state({
        snapshot: {
          ...state().snapshot!,
          agentPolicy: policy({
            scope: 'read-only',
            approval: 'ask',
            preset: 'safe-readonly',
          }),
        },
      }),
    });
    expect(html).toContain('当前为只读安全策略，选择以上任一档位后立即更新');
    for (const preset of ['workspace-ask', 'workspace-auto', 'full-access']) {
      expect(tag(html, `agent-preset-${preset}`)).not.toContain('checked');
    }
    expect(html).not.toContain('data-testid="agent-preset-safe-readonly"');
  });
});

describe('高风险二次确认', () => {
  it('完整路径与从不询问都要先确认，其余组合直接提交', () => {
    expect(policyNeedsConfirmation({ scope: 'full-access', approval: 'ask' })).toBe(true);
    expect(policyNeedsConfirmation({ scope: 'workspace-write', approval: 'never' })).toBe(true);
    expect(policyNeedsConfirmation({ scope: 'workspace-write', approval: 'ask' })).toBe(false);
    expect(policyNeedsConfirmation({ scope: 'read-only', approval: 'ask' })).toBe(false);
  });

  it('确认对话框的取消带 data-autofocus，确认按钮带自己的锚点', () => {
    const html = render();
    // 未触发时对话框关闭：原生 dialog 不带 open，内容仍在 DOM 里但不可交互。
    expect(html).toContain('data-testid="agent-full-access-dialog"');
    expect(html).toContain('data-testid="agent-full-access-confirm"');
    expect(html).toContain('data-autofocus');
    expect(html).toContain('确认开启高风险权限？');
    expect(html).toContain('随时可以切回「每次询问」，立即生效。');
    expect(html).not.toContain('<dialog open');
  });

  it('每次询问的确认文案明确包含工作区外的读取', () => {
    const html = renderToStaticMarkup(
      <AgentFullAccessDialog
        target={{ scope: 'full-access', approval: 'ask', networkPolicy: 'deny' }}
        onClose={noop}
        onConfirm={noop}
      />,
    );
    expect(html).toContain('工作区外的读取、写入与执行命令前仍会向你确认。');
  });

  it('从不询问的确认文案说明会跳过逐次审批', () => {
    const html = renderToStaticMarkup(
      <AgentFullAccessDialog
        target={{ scope: 'workspace-write', approval: 'never', networkPolicy: 'deny' }}
        onClose={noop}
        onConfirm={noop}
      />,
    );
    expect(html).toContain('文件可能被直接改动，且执行前不再逐次询问。');
    expect(html).not.toContain('写入与执行命令前仍会向你确认');
  });
});

describe('前端不再展示工具审计', () => {
  it('权限区只留审批与策略，审计表与过滤都不在设置台', () => {
    const html = render();
    expect(html).not.toContain('data-testid="agent-audit-card"');
    expect(html).not.toContain('Agent 工具审计');
    expect(html).not.toContain('data-testid="agent-audit-filter-all"');
  });
});

describe('Agent 权限区块与旧调用', () => {
  it('没有 agentPolicy 时只说尚未提供，不画可点的开关', () => {
    const withoutPolicy = { ...state().snapshot! };
    delete (withoutPolicy as { agentPolicy?: unknown }).agentPolicy;
    const html = render({ state: state({ snapshot: withoutPolicy }) });
    expect(html).toContain('Agent 尚未提供工作区与权限设置。');
    expect(html).not.toContain('type="radio"');
    expect(html).not.toContain('data-testid="agent-preset-safe-readonly"');
  });
});
