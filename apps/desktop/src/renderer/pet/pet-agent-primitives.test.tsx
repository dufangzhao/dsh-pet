import type * as ReactModule from 'react';
import type { AgentApprovalPrompt, AgentInteractivePrompt } from '@pet/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  click,
  findAll,
  fire,
  flush,
  maybeTestId,
  mount,
  rerender,
  root,
  textOf,
} from '../shared/renderer-test-harness.js';
import type { AttachmentsView } from '../shared/use-attachments.js';
import {
  APPROVAL_ALLOW_GUARD_MS,
  PetApprovalCard,
  approvalNeedsDetail,
  approvalView,
} from './PetApprovalCard.js';
import {
  PetActivityStrip,
  activeBackgroundTask,
  activeToolActivity,
  activityElapsedSeconds,
  activityLine,
  activityStageLabel,
} from './PetActivityStrip.js';
import { PetComposer, watchFilePickerCancel } from './PetComposer.js';
import { PetPromptCard, basenameOf } from './PetPromptCard.js';
import { secondsLeft } from './countdown.js';
import { emptyVoiceState } from '@pet/text-client/voice-input-ui';

const approval = (over: Partial<AgentApprovalPrompt> = {}): AgentApprovalPrompt => ({
  approvalId: 'ap-1',
  taskId: 't-1',
  inputId: 'i-1',
  toolName: 'shell_exec',
  riskTier: 'write-workspace',
  summary: '把整理结果写入工作区',
  target: 'D:\\Projects\\dsh-pet\\notes\\summary.md',
  detail: '会覆盖同名文件。',
  actionDigest: 'a'.repeat(64),
  policyEpoch: 2,
  createdAt: 1_000,
  expiresAt: 70_000,
  ...over,
});

const renderApproval = (over: Partial<AgentApprovalPrompt> = {}): string =>
  renderToStaticMarkup(
    <PetApprovalCard
      approval={approval(over)}
      queueLength={3}
      now={1_000}
      live
      submitting={false}
      error={null}
      onDecide={() => {}}
    />,
  );

const askPrompt = (over: Partial<AgentInteractivePrompt> = {}): AgentInteractivePrompt => ({
  promptId: 'p-1',
  kind: 'ask-user',
  taskId: 't-1',
  inputId: 'i-1',
  question: '要处理哪一份文件？',
  options: ['全部', '只处理今天'],
  allowFreeText: true,
  createdAt: 1_000,
  expiresAt: 70_000,
  ...over,
});

const renderAsk = (over: Partial<AgentInteractivePrompt> = {}): string =>
  renderToStaticMarkup(
    <PetPromptCard
      prompt={askPrompt(over)}
      now={1_000}
      live
      submitting={false}
      error={null}
      remote={false}
      onAnswer={() => {}}
      onPickWorkspace={() => {}}
    />,
  );

const attachments = (over: Partial<AttachmentsView> = {}): AttachmentsView => ({
  items: [],
  alerts: null,
  warning: null,
  blocked: false,
  readyIds: [],
  add: () => {},
  remove: () => {},
  retry: () => {},
  clear: () => {},
  ...over,
});

vi.mock('react', async (importOriginal) => {
  const { mockRendererReact } = await import('../shared/renderer-test-harness.js');
  return mockRendererReact(await importOriginal<typeof ReactModule>());
});

describe('审批卡：防误确认、只展示一条、无关闭通道', () => {
  it('默认状态没有关闭按钮，唯一的允许按钮在防误窗内不可用', () => {
    const html = renderApproval();
    expect(html).toContain('data-testid="pet-approval-card"');
    expect(html).toContain('role="region"');
    expect(html).toContain('tabindex="-1"');
    expect(html).not.toContain('pet-bubble-dismiss');
    expect(html).not.toContain('pet-popover__close');
    expect(/data-testid="pet-approval-allow"[^>]*disabled/.test(html)).toBe(true);
  });

  it('风险标签、队列数与倒计时都来自真实字段', () => {
    const html = renderApproval();
    expect(html).toContain('data-testid="pet-approval-risk"');
    expect(html).toContain('工作区变更');
    expect(html).toContain('待审批 1 / 3');
    expect(html).toContain('69s');
    expect(html).toContain('data-testid="pet-approval-target"');
    expect(html).toContain('data-testid="pet-approval-expand"');
  });

  it('动作按钮按 Tab 顺序排列：拒绝 → 拒绝并说明 → 仅本次允许', () => {
    const html = renderApproval();
    const deny = html.indexOf('data-testid="pet-approval-deny"');
    const reason = html.indexOf('data-testid="pet-approval-deny-reason-toggle"');
    const allow = html.indexOf('data-testid="pet-approval-allow"');
    expect(deny).toBeGreaterThan(-1);
    expect(reason).toBeGreaterThan(deny);
    expect(allow).toBeGreaterThan(reason);
  });

  it('300ms 防误确认窗与终态禁用都由纯函数给出', () => {
    const base = { now: 1_000, expiresAt: 10_000, live: true, submitting: false };
    expect(approvalView({ ...base, armed: false }).allowDisabled).toBe(true);
    expect(approvalView({ ...base, armed: true })).toMatchObject({
      allowDisabled: false,
      disabled: false,
      status: null,
      expired: false,
    });
    expect(APPROVAL_ALLOW_GUARD_MS).toBe(300);
    expect(secondsLeft(10_000, 1_000)).toBe(9);
    expect(secondsLeft(10_000, 11_000)).toBe(0);
  });

  it('超时与断线时全部禁用并如实说明，不私自移除卡片', () => {
    const expired = approvalView({
      now: 20_000,
      expiresAt: 10_000,
      live: true,
      submitting: false,
      armed: true,
    });
    expect(expired.disabled).toBe(true);
    expect(expired.status).toBe('已超时，等待服务确认（默认拒绝）');
    const offline = approvalView({
      now: 1_000,
      expiresAt: 10_000,
      live: false,
      submitting: false,
      armed: true,
    });
    // 本窗口断线不代表远端已经拒绝：别的在线端可能还在应答，不能替它宣布结果。
    expect(offline.status).toBe('连接已断开，重连后确认处置结果。');
    expect(offline.status).not.toContain('已拒绝');
    expect(offline.disabled).toBe(true);
    const submitting = approvalView({
      now: 1_000,
      expiresAt: 10_000,
      live: true,
      submitting: true,
      armed: true,
    });
    expect(submitting.status).toBe('正在提交决定…');
    const html = renderToStaticMarkup(
      <PetApprovalCard
        approval={approval({ expiresAt: 500 })}
        queueLength={1}
        now={1_000}
        live={false}
        submitting={false}
        error="该审批已失效或已在其他位置处理。"
        onDecide={() => {}}
      />,
    );
    expect(html).toContain('已超时，等待服务确认（默认拒绝）');
    expect(html).toContain('role="alert"');
    expect(html).toContain('该审批已失效或已在其他位置处理。');
  });

  it('长目标才提供展开详情', () => {
    expect(approvalNeedsDetail('短路径', '')).toBe(false);
    expect(approvalNeedsDetail('x'.repeat(73), '')).toBe(true);
    expect(approvalNeedsDetail('短路径', '有补充')).toBe(true);
  });
});

describe('问答卡：单步提交与显式取消', () => {
  it('ask-user 展示选项、自由输入与取消，提交按钮初始不可用', () => {
    const html = renderAsk();
    expect(html).toContain('data-testid="pet-prompt-card"');
    expect(html).toContain('data-testid="pet-prompt-option-0"');
    expect(html).toContain('data-testid="pet-prompt-option-1"');
    expect(html).toContain('data-testid="pet-prompt-input"');
    expect(html).toContain('data-testid="pet-prompt-submit"');
    expect(html).toContain('data-testid="pet-prompt-cancel"');
    expect(/data-testid="pet-prompt-submit"[^>]*disabled/.test(html)).toBe(true);
    expect(html).not.toContain('pet-bubble-dismiss');
    expect(html).toContain('69s');
  });

  it('问答可展开、收起，再展开提交第 5 项', async () => {
    const onAnswer = vi.fn();
    const onGeometryChange = vi.fn();
    vi.stubGlobal('document', { hasFocus: () => false });
    try {
      mount({
        type: PetPromptCard,
        props: {
          prompt: askPrompt({
            options: ['第一项', '第二项', '第三项', '第四项', '第五项'],
            expiresAt: Date.now() + 30_000,
          }),
          now: Date.now(),
          live: true,
          submitting: false,
          error: null,
          remote: false,
          onAnswer,
          onPickWorkspace: () => {},
          onGeometryChange,
        },
      });
      expect(maybeTestId('pet-prompt-option-4')).toBeNull();
      const expand = () => click(byTestId('pet-prompt-options-expand'));
      onGeometryChange.mockClear();
      expand();
      await flush();
      expect(onGeometryChange).toHaveBeenCalled();
      expect(byTestId('pet-prompt-options-expand').props['aria-expanded']).toBe(true);
      expand();
      await flush();
      expect(maybeTestId('pet-prompt-option-4')).toBeNull();
      expand();
      await flush();
      click(byTestId('pet-prompt-option-4'));
      expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ selectedOption: '第五项' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('自由输入被禁用时只留选项与取消', () => {
    const html = renderAsk({ allowFreeText: false });
    expect(html).not.toContain('data-testid="pet-prompt-input"');
    expect(html).toContain('data-testid="pet-prompt-cancel"');
  });

  it('workspace-pick 在远端模式禁用本机目录并给说明', () => {
    const html = renderToStaticMarkup(
      <PetPromptCard
        prompt={askPrompt({ kind: 'workspace-pick', question: '想换到另一个项目目录。' })}
        now={1_000}
        live
        submitting={false}
        error={null}
        remote
        currentWorkspace={'D:\\Projects\\dsh-pet'}
        onAnswer={() => {}}
        onPickWorkspace={() => {}}
      />,
    );
    expect(html).toContain('data-testid="pet-prompt-workspace-pick"');
    expect(/data-testid="pet-prompt-workspace-pick"[^>]*disabled/.test(html)).toBe(true);
    expect(html).toContain('远端模式不支持绑定本机目录');
    expect(html).toContain('data-testid="pet-prompt-workspace-cancel"');
    expect(html).toContain('知道了');
    expect(html).toContain('当前：dsh-pet');
    expect(basenameOf('D:\\Projects\\dsh-pet')).toBe('dsh-pet');
    expect(basenameOf('/home/me/notes/')).toBe('notes');
  });

  it('workspace-pick 在本地可选，并回显建议路径', () => {
    const html = renderToStaticMarkup(
      <PetPromptCard
        prompt={askPrompt({
          kind: 'workspace-pick',
          question: '想换目录。',
          suggestedPath: 'D:\\Projects\\other',
        })}
        now={1_000}
        live
        submitting={false}
        error={null}
        remote={false}
        onAnswer={() => {}}
        onPickWorkspace={() => {}}
      />,
    );
    expect(/data-testid="pet-prompt-workspace-pick"[^>]*disabled/.test(html)).toBe(false);
    expect(html).toContain('建议参考：D:\\Projects\\other');
    expect(html).toContain('>取消<');
  });

  it('倒计时归零后本地禁用全部动作并说明已超时，卡片不自己消失', () => {
    const html = renderToStaticMarkup(
      <PetPromptCard
        prompt={askPrompt({ expiresAt: 70_000 })}
        now={70_000}
        live
        submitting={false}
        error={null}
        remote={false}
        onAnswer={() => {}}
        onPickWorkspace={() => {}}
      />,
    );
    expect(html).toContain('data-testid="pet-prompt-card"');
    expect(html).toContain('data-testid="pet-prompt-expired"');
    expect(html).toContain('已超时');
    for (const id of [
      'pet-prompt-option-0',
      'pet-prompt-option-1',
      'pet-prompt-submit',
      'pet-prompt-cancel',
    ]) {
      expect(new RegExp(`data-testid="${id}"[^>]*disabled`).test(html), id).toBe(true);
    }
    const workspace = renderToStaticMarkup(
      <PetPromptCard
        prompt={askPrompt({ kind: 'workspace-pick', question: '想换目录。', expiresAt: 70_000 })}
        now={99_000}
        live
        submitting={false}
        error={null}
        remote={false}
        onAnswer={() => {}}
        onPickWorkspace={() => {}}
      />,
    );
    expect(/data-testid="pet-prompt-workspace-pick"[^>]*disabled/.test(workspace)).toBe(true);
    expect(/data-testid="pet-prompt-workspace-cancel"[^>]*disabled/.test(workspace)).toBe(true);
  });
});

describe('工具活动条：只显示真实活动', () => {
  const activity = (over: Partial<Parameters<typeof activityLine>[0]> = {}) => ({
    callId: 'call-1',
    taskId: 't-1',
    toolName: 'fs_write',
    label: '',
    status: 'running' as const,
    startedAt: 1_000,
    updatedAt: 1_500,
    ...over,
  });

  it('取最后一条活跃工具；等待审批时换成等待语气', () => {
    const list = [
      activity({ callId: 'done', status: 'completed' }),
      activity({ callId: 'running' }),
      activity({ callId: 'waiting', status: 'waiting-approval', toolName: 'shell_exec' }),
    ];
    expect(activeToolActivity(list)?.callId).toBe('waiting');
    expect(activeToolActivity([])).toBeNull();
    expect(activeToolActivity(undefined)).toBeNull();
    expect(activityLine(activity())).toBe('正在写入文件…');
    expect(activityLine(activity({ status: 'waiting-approval' }))).toBe('等待你确认：写入文件');
    expect(activityLine(activity({ status: 'waiting-user' }))).toBe('等待你的答复：写入文件');
    expect(activityLine(activity({ label: '写入 notes.md' }))).toBe('写入 notes.md');
    expect(activityStageLabel('running')).toBe('执行中');
    expect(activityStageLabel('failed')).toBe('失败');
    expect(activityElapsedSeconds(1_000, 4_900)).toBe(3);
  });

  it('前台空闲时降级到后台任务', () => {
    expect(
      activeBackgroundTask([
        { id: 'a', status: 'completed' },
        { id: 'b', status: 'running' },
      ] as never)?.id,
    ).toBe('b');
    expect(activeBackgroundTask([])).toBeNull();
  });

  it('渲染单行、展开按钮与停止按钮；停止中禁用', () => {
    const html = renderToStaticMarkup(
      <PetActivityStrip
        activity={activity()}
        task={null}
        now={3_000}
        live
        stopping
        onStop={() => {}}
      />,
    );
    expect(html).toContain('data-testid="pet-activity-strip"');
    expect(html).toContain('data-testid="pet-activity-toggle"');
    expect(html).toContain('data-testid="pet-activity-stop"');
    expect(/data-testid="pet-activity-stop"[^>]*disabled/.test(html)).toBe(true);
    expect(html).toContain('停止中…');
    expect(html).toContain('2s');
    expect(html).not.toContain('data-testid="pet-activity-drawer"');
    expect(
      renderToStaticMarkup(
        <PetActivityStrip
          activity={null}
          task={null}
          now={1}
          live
          stopping={false}
          onStop={() => {}}
        />,
      ),
    ).toBe('');
  });
});

describe('输入框：附件、发送与 / 技能浮层', () => {
  const skills = [
    {
      name: 'pet-avatar-creator',
      description: '生成形象包',
      sourceTier: 'builtin' as const,
      enabled: true,
      valid: true,
    },
  ];

  it('不再展示工作区与权限胶囊，发送是带完整标签的回车图标按钮', () => {
    const html = renderToStaticMarkup(
      <PetComposer canSend sending={false} onSend={async () => true} attachments={attachments()} />,
    );
    expect(html).not.toContain('data-testid="pet-composer-workspace"');
    expect(html).not.toContain('data-testid="pet-composer-preset"');
    expect(html).toContain('data-testid="pet-composer-attach"');
    const send = /<button[^>]*data-testid="pet-composer-send"[^>]*>/.exec(html)?.[0] ?? '';
    expect(send).toContain('aria-label="发送"');
    expect(send).toContain('title="发送"');
    expect(send).toContain('aria-busy="false"');
    expect(send).toContain('data-sending="false"');
    expect(html).toContain('M16 3v6a3 3 0 0 1-3 3H4');
    expect(html).not.toContain('data-testid="pet-composer-expand"');
    expect(html).not.toContain('data-testid="pet-composer-voice-setup"');
    // 输入框不再套一层气泡框，也没有右上角的关闭 ×。
    expect(html).not.toContain('pet-popover');
    expect(html).not.toContain('data-testid="pet-composer-close"');
    expect(/class="pet-composer"[^>]*data-pet-surface/.test(html)).toBe(true);
  });

  it('点 + 上报文件框已打开，change 与 cancel 都会释放标记', () => {
    const picker = vi.fn();
    mount({
      type: PetComposer,
      props: {
        canSend: true,
        sending: false,
        onSend: async () => true,
        attachments: attachments(),
        onFilePickerStateChange: picker,
      },
    });
    expect(byTestId('pet-composer').props['className']).toBe('pet-composer');
    click(byTestId('pet-composer-attach'));
    expect(picker).toHaveBeenLastCalledWith(true);
    const input = findAll(
      root,
      (node) => node.tag === 'input' && node.props['type'] === 'file',
    )[0]!;
    fire(input, 'onChange', { target: { files: [], value: '' } });
    expect(picker).toHaveBeenLastCalledWith(false);
    click(byTestId('pet-composer-attach'));
    expect(picker).toHaveBeenLastCalledWith(true);
  });

  it('用户取消文件框时走原生 cancel，同样释放标记', () => {
    const release = vi.fn();
    const listeners = new Map<string, () => void>();
    const element = {
      addEventListener: (type: 'cancel', listener: () => void) => listeners.set(type, listener),
      removeEventListener: (type: 'cancel', listener: () => void) => {
        if (listeners.get(type) === listener) listeners.delete(type);
      },
    };
    const stop = watchFilePickerCancel(element, release);
    listeners.get('cancel')?.();
    expect(release).toHaveBeenCalledOnce();
    stop();
    expect(listeners.size).toBe(0);
  });

  it('发送中按回车图标保持忙碌态：标签、aria-busy 与 data-sending 一致', () => {
    const html = renderToStaticMarkup(
      <PetComposer canSend sending onSend={async () => true} attachments={attachments()} />,
    );
    const send = /<button[^>]*data-testid="pet-composer-send"[^>]*>/.exec(html)?.[0] ?? '';
    expect(send).toContain('aria-label="发送中…"');
    expect(send).toContain('title="发送中…"');
    expect(send).toContain('aria-busy="true"');
    expect(send).toContain('data-sending="true"');
    expect(send).toContain('disabled');
  });

  it('`/` 前缀打开技能浮层，只列启用且有效的技能', () => {
    const html = renderToStaticMarkup(
      <PetComposer
        canSend
        sending={false}
        onSend={async () => true}
        skills={skills}
        initialDraft="/pet"
      />,
    );
    expect(html).toContain('data-testid="pet-skill-picker"');
    expect(html).toContain('data-testid="pet-skill-option-pet-avatar-creator"');
    expect(html).toContain('aria-activedescendant');
    // 浮层自己就是一个命中表面：不补 data-pet-surface 就会掉进穿透区点不到。
    expect(/class="pet-skill-picker"[^>]*data-pet-surface/.test(html)).toBe(true);
    const empty = renderToStaticMarkup(
      <PetComposer
        canSend
        sending={false}
        onSend={async () => true}
        skills={skills}
        initialDraft="/nope"
      />,
    );
    expect(empty).toContain('没有匹配的技能');
    // 没有技能目录时 `/` 只是普通文本，不弹空浮层。
    expect(
      renderToStaticMarkup(
        <PetComposer canSend sending={false} onSend={async () => true} initialDraft="/pet" />,
      ),
    ).not.toContain('data-testid="pet-skill-picker"');
  });

  it('组词期间缺少原生 isComposing 标记的 Enter 保留技能浮层与输入', async () => {
    const onSkillChange = vi.fn();
    const onSend = vi.fn();
    mount({
      type: PetComposer,
      props: {
        canSend: true,
        sending: false,
        initialDraft: '/re',
        onSend,
        onSkillChange,
        skills: [
          { name: 'review', description: '', sourceTier: 'builtin', enabled: true, valid: true },
        ],
      },
    });
    expect(byTestId('pet-skill-option-review')).toBeDefined();
    fire(byTestId('pet-composer-input'), 'onCompositionStart');
    const preventDefault = vi.fn();
    const pressEnter = () =>
      fire(byTestId('pet-composer-input'), 'onKeyDown', {
        key: 'Enter',
        nativeEvent: { key: 'Enter', stopPropagation: () => {} },
        preventDefault,
      });
    pressEnter();
    await flush();
    expect(preventDefault).not.toHaveBeenCalled();
    expect(onSkillChange).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
    expect(byTestId('pet-composer-input').props['value']).toBe('/re');
    expect(maybeTestId('pet-skill-option-review')).not.toBeNull();
    fire(byTestId('pet-composer-input'), 'onCompositionEnd');
    pressEnter();
    await flush();
    expect(onSkillChange).toHaveBeenCalledExactlyOnceWith('review');
  });

  it('已选技能与附件芯片都带可访问的移除入口', () => {
    const html = renderToStaticMarkup(
      <PetComposer
        canSend
        sending={false}
        onSend={async () => true}
        attachments={attachments({
          items: [
            {
              id: 'a1',
              name: 'logo.png',
              mediaType: 'image/png',
              sizeBytes: 2048,
              kind: 'image',
              previewUrl: 'blob:preview',
              status: 'ready',
              materialId: 'm1',
              error: null,
            },
            {
              id: 'a2',
              name: 'notes.txt',
              mediaType: 'text/plain',
              sizeBytes: 12,
              kind: 'file',
              previewUrl: null,
              status: 'failed',
              materialId: null,
              error: '上传失败。',
            },
          ],
        })}
        skillHint="pet-avatar-creator"
        onSkillChange={() => {}}
      />,
    );
    expect(html).toContain('data-testid="pet-composer-skill-chip"');
    expect(html).toContain('data-testid="pet-attachment-chip-a1"');
    expect(html).toContain('data-testid="pet-attachment-remove-a1"');
    expect(html).toContain('aria-label="移除 logo.png"');
    expect(html).toContain('data-testid="pet-attachment-retry-a2"');
    const retry = /<button[^>]*data-testid="pet-attachment-retry-a2"[^>]*>/.exec(html)?.[0] ?? '';
    expect(retry).toContain('aria-label="重试上传"');
    expect(retry).toContain('title="重试上传"');
    expect(html).toContain('M3 12a9 9 0 0 1 15.5-6.3');
    expect(html).toContain('上传失败');
  });

  it('图片不被当前模型支持时给出诚实提示，且不假装能发', () => {
    const html = renderToStaticMarkup(
      <PetComposer
        canSend
        sending={false}
        onSend={async () => true}
        attachments={attachments({
          warning: '当前模型（deepseek-chat）不支持图片输入，图片不会被模型读取。',
          blocked: true,
          items: [
            {
              id: 'a1',
              name: 'photo.png',
              mediaType: 'image/png',
              sizeBytes: 1024,
              kind: 'image',
              previewUrl: 'blob:photo',
              status: 'uploading',
              materialId: null,
              error: null,
            },
          ],
        })}
      />,
    );
    expect(html).toContain('data-testid="pet-composer-image-unsupported"');
    expect(html).toContain('不支持图片输入');
    expect(/data-testid="pet-composer-send"[^>]*disabled/.test(html)).toBe(true);
  });

  it('只有附件没有文字时仍不许发送，附件小字提示已移除', () => {
    const html = renderToStaticMarkup(
      <PetComposer
        canSend
        sending={false}
        onSend={async () => true}
        attachments={attachments({
          items: [
            {
              id: 'a1',
              name: 'notes.txt',
              mediaType: 'text/plain',
              sizeBytes: 12,
              kind: 'file',
              previewUrl: null,
              status: 'ready',
              materialId: 'm1',
              error: null,
            },
          ],
          readyIds: ['m1'],
        })}
      />,
    );
    expect(html).not.toContain('data-testid="pet-composer-attachment-hint"');
    expect(html).not.toContain('附件要跟着一句话一起发');
    expect(/data-testid="pet-composer-send"[^>]*disabled/.test(html)).toBe(true);
  });

  it('附件错误以 role=alert 原样显示', () => {
    const html = renderToStaticMarkup(
      <PetComposer
        canSend
        sending={false}
        onSend={async () => true}
        attachments={attachments({ alerts: '单次最多附加 4 个文件。' })}
      />,
    );
    expect(html).toContain('data-testid="pet-attachment-alert"');
    expect(html).toContain('单次最多附加 4 个文件。');
  });

  const voice = (
    over: Partial<NonNullable<Parameters<typeof PetComposer>[0]['voice']>> = {},
  ): NonNullable<Parameters<typeof PetComposer>[0]['voice']> => ({
    state: emptyVoiceState,
    view: null,
    mode: 'send',
    hint: '',
    rules: { ok: true, reason: null },
    level: 0,
    reload: () => {},
    recover: () => {},
    start: () => {},
    finish: () => {},
    cancel: () => {},
    send: () => {},
    edit: () => {},
    ...over,
  });

  it('没有语音控制器时麦克风与活动条都不占位', () => {
    const html = renderToStaticMarkup(
      <PetComposer canSend sending={false} onSend={async () => true} attachments={attachments()} />,
    );
    expect(html).not.toContain('data-testid="pet-composer-voice"');
    expect(html).not.toContain('data-testid="pet-composer-voice-bar"');
  });

  it('待机只有一颗麦克风，活动条在空闲时整块不渲染', () => {
    const html = renderToStaticMarkup(
      <PetComposer
        canSend
        sending={false}
        onSend={async () => true}
        attachments={attachments()}
        voice={voice()}
      />,
    );
    const toggle = /<button[^>]*data-testid="pet-composer-voice"[^>]*>/.exec(html)?.[0] ?? '';
    // hint 为空时仍说清模式；不为空时 hint 会跟在逗号后面。
    expect(toggle).toContain('aria-label="语音输入（录完直接发送）"');
    expect(toggle).toContain('title="语音输入（录完直接发送）"');
    expect(toggle).not.toContain('disabled');
    expect(html).not.toContain('data-testid="pet-composer-voice-bar"');
    // 文本输入与发送仍在：录音入口不挤掉打字。
    expect(html).toContain('data-testid="pet-composer-input"');
    expect(html).toContain('data-testid="pet-composer-send"');
  });

  it('录音中是红色停止格，条上有音量、结束与取消', () => {
    const html = renderToStaticMarkup(
      <PetComposer
        canSend
        sending={false}
        onSend={async () => true}
        voice={voice({ state: { ...emptyVoiceState, phase: 'recording' }, level: 0.5 })}
      />,
    );
    const toggle = /<button[^>]*data-testid="pet-composer-voice"[^>]*>/.exec(html)?.[0] ?? '';
    expect(toggle).toContain('data-recording="true"');
    expect(toggle).toContain('aria-label="结束并发送"');
    expect(toggle).toContain('title="结束并发送"');
    expect(html).toContain('data-testid="pet-composer-voice-bar"');
    expect(html).toContain('正在录音');
    expect(html).toContain('data-testid="pet-voice-level"');
    expect(html).toContain('data-testid="pet-voice-finish"');
    expect(html).toContain('data-testid="pet-voice-cancel"');
    expect(html).toContain('<rect x="6" y="6"');
  });

  it('录音中点停止格结束，取消图标中断', async () => {
    const finish = vi.fn();
    const cancel = vi.fn();
    mount({
      type: PetComposer,
      props: {
        canSend: true,
        sending: false,
        onSend: async () => true,
        voice: voice({
          state: { ...emptyVoiceState, phase: 'recording' },
          finish,
          cancel,
        }),
      },
    });
    click(byTestId('pet-composer-voice'));
    expect(finish).toHaveBeenCalledOnce();
    click(byTestId('pet-voice-cancel'));
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('校对态给可编辑结果、发送与放弃，动作各自直达 owner', async () => {
    const send = vi.fn();
    const cancel = vi.fn();
    const edit = vi.fn();
    const html = renderToStaticMarkup(
      <PetComposer
        canSend
        sending={false}
        onSend={async () => true}
        voice={voice({
          state: { ...emptyVoiceState, phase: 'review', preview: '明天的日程' },
        })}
      />,
    );
    expect(html).toContain('data-testid="pet-voice-preview"');
    expect(html).toContain('明天的日程');
    expect(html).toContain('data-testid="pet-voice-send"');
    expect(html).toContain('data-testid="pet-voice-discard"');

    mount({
      type: PetComposer,
      props: {
        canSend: true,
        sending: false,
        onSend: async () => true,
        voice: voice({
          state: { ...emptyVoiceState, phase: 'review', preview: '明天的日程' },
          send,
          cancel,
          edit,
        }),
      },
    });
    fire(byTestId('pet-voice-preview'), 'onChange', { target: { value: '改过的' } });
    expect(edit).toHaveBeenCalledExactlyOnceWith('改过的');
    click(byTestId('pet-voice-send'));
    expect(send).toHaveBeenCalledOnce();
    click(byTestId('pet-voice-discard'));
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('出错时只留错误与关闭提示', () => {
    const html = renderToStaticMarkup(
      <PetComposer
        canSend
        sending={false}
        onSend={async () => true}
        voice={voice({
          state: { ...emptyVoiceState, phase: 'error', notice: '没有获得麦克风权限。' },
        })}
      />,
    );
    expect(html).toContain('data-testid="pet-voice-error"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('没有获得麦克风权限。');
    const close = /<button[^>]*data-testid="pet-voice-cancel"[^>]*>/.exec(html)?.[0] ?? '';
    expect(close).toContain('aria-label="关闭语音提示"');
  });

  it('关闭语音错误后，重试时即使复用原错误也重新显示', async () => {
    const start = vi.fn();
    const cancel = vi.fn();
    const controller = voice({
      state: { ...emptyVoiceState, phase: 'error', notice: '没有获得麦克风权限。' },
      start,
      cancel,
    });
    mount({
      type: PetComposer,
      props: { canSend: true, sending: false, onSend: async () => true, voice: controller },
    });

    click(byTestId('pet-voice-cancel'));
    await flush();
    expect(maybeTestId('pet-voice-error')).toBeNull();
    expect(start).not.toHaveBeenCalled();

    click(byTestId('pet-composer-voice'));
    await flush();
    expect(start).toHaveBeenCalledOnce();
    expect(textOf(byTestId('pet-voice-error').children)).toContain('没有获得麦克风权限。');

    click(byTestId('pet-voice-cancel'));
    await flush();
    expect(maybeTestId('pet-voice-error')).toBeNull();
    rerender({ voice: { ...controller, state: { ...controller.state } } });
    expect(textOf(byTestId('pet-voice-error').children)).toContain('没有获得麦克风权限。');
    expect(cancel).not.toHaveBeenCalled();
  });

  it('转写状态位播报恢复说明', () => {
    const controller = voice({ state: { ...emptyVoiceState, phase: 'transcribing' } });
    mount({
      type: PetComposer,
      props: { canSend: true, sending: false, onSend: async () => true, voice: controller },
    });
    expect(byTestId('pet-voice-state').props['role']).toBe('status');
    rerender({
      voice: { ...controller, state: { ...controller.state, notice: '结果还没回来。' } },
    });
    expect(byTestId('pet-voice-state').props['role']).toBe('status');
    expect(textOf(byTestId('pet-voice-state').children)).toBe('结果还没回来。');
  });
});
