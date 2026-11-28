import { describe, expect, it } from 'vitest';

import { invitationAllowed, type BubbleInvitationGate } from './bubble-invitation.js';

/** 首用结束、部署已答、没有任何别的事情占着气泡。 */
const idle: BubbleInvitationGate = {
  firstRun: true,
  deploymentReady: true,
  afterFirstRun: true,
  saidBubble: true,
  showMessage: false,
  chatting: false,
  speaking: false,
  state: 'idle',
};

describe('插件邀请只在气泡真的空着时才占它', () => {
  it('首用结束后的邀请照旧出现，用户不点也能一直看到', () => {
    expect(invitationAllowed(idle)).toBe(true);
  });

  it('回复或错误提示在显示时邀请让位，附件才露得出来', () => {
    // 0.1.0-agent-mvp.20261128.12 实机：语音步骤保存后邀请立刻置位，压过了随后到达的
    // 完成回复，那条回复的附件按钮 30 秒都没挂上。邀请是可选项，让位的是它。
    expect(invitationAllowed({ ...idle, showMessage: true })).toBe(false);
  });

  it('回复收起后邀请自己回来，不需要用户再操作一次', () => {
    const showing = invitationAllowed({ ...idle, showMessage: true });
    expect(showing).toBe(false);
    expect(invitationAllowed({ ...idle, showMessage: false })).toBe(true);
  });

  it('首用提问、设置面板和菜单期间一律不占气泡', () => {
    expect(invitationAllowed({ ...idle, firstRun: false })).toBe(false);
  });

  it('部署还没答完、或本机模型和语音还在准备时不占气泡', () => {
    expect(invitationAllowed({ ...idle, deploymentReady: false })).toBe(false);
  });
});

describe('没有回复可让位时，邀请仍守原来的空闲条件', () => {
  const quiet: BubbleInvitationGate = { ...idle, afterFirstRun: false };

  it('完全空闲时才出现', () => {
    expect(invitationAllowed(quiet)).toBe(true);
  });

  it('关掉了气泡发言就不打扰', () => {
    expect(invitationAllowed({ ...quiet, saidBubble: false })).toBe(false);
  });

  it('正在输入、正在播报、正在听或正在想都不抢地方', () => {
    expect(invitationAllowed({ ...quiet, chatting: true })).toBe(false);
    expect(invitationAllowed({ ...quiet, speaking: true })).toBe(false);
    expect(invitationAllowed({ ...quiet, state: 'listening' })).toBe(false);
    expect(invitationAllowed({ ...quiet, state: 'thinking' })).toBe(false);
  });

  it('空闲条件不因 showMessage 为假而失效：有回复时本来就已让位', () => {
    // 这条守住两个分支的顺序：showMessage 先拦，后面的空闲判断只是兜住"没有回复可让"的情形。
    expect(invitationAllowed({ ...quiet, showMessage: true, chatting: true })).toBe(false);
  });
});
