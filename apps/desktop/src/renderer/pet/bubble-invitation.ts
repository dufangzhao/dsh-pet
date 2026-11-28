import type { PetState } from '@pet/contracts';

/**
 * 气泡只有一个槽：插件邀请什么时候可以占它。
 *
 * 首用结束后的 QQ 邀请是可选项，用户不点也不会消失；所以它一旦能压过真正的回复，
 * 完成通知和工作附件就再也露不出来（0.1.0-agent-mvp.20261128.12 实机即如此）。
 * 有回复或错误提示在显示时邀请让位，那条气泡收起后邀请自己回来。
 */
export interface BubbleInvitationGate {
  /** 首用提问没在显示、设置面板和菜单都没开。 */
  readonly firstRun: boolean;
  /** 部署方式已答且没有正在进行的保存或本机模型/语音准备。 */
  readonly deploymentReady: boolean;
  /** 首用语音步骤刚走完，邀请该出现了。 */
  readonly afterFirstRun: boolean;
  readonly saidBubble: boolean;
  /** 有一条回复或错误提示正显示在气泡里。 */
  readonly showMessage: boolean;
  readonly chatting: boolean;
  readonly speaking: boolean;
  readonly state: PetState;
}

export function invitationAllowed(gate: BubbleInvitationGate): boolean {
  if (!gate.firstRun || !gate.deploymentReady) return false;
  // 邀请不能顶替正在显示的实际回复和它的附件。
  if (gate.showMessage) return false;
  if (gate.afterFirstRun) return true;
  // 没有回复可让位时才轮到空闲条件：邀请不和说话、输入或思考抢同一块地方。
  return (
    gate.saidBubble &&
    !gate.chatting &&
    !gate.speaking &&
    gate.state !== 'listening' &&
    gate.state !== 'thinking'
  );
}
