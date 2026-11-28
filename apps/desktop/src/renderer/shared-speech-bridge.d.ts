import type { DesktopSpeechBridge } from '@pet/contracts';
declare global {
  interface Window {
    /**
     * 共享语音输出桥（v1）。缺失就是这台机器还没有这条通道，界面据此显示真实不可用。
     */
    readonly petSharedSpeech?: DesktopSpeechBridge;
  }
}
export {};
