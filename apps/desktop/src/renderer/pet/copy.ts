/**
 * 桌宠窗口的中文文案集中处：以后加语言只需替换这一份。
 *
 * 只写宿主真的给得了的内容：没连上宿主就不说有状态，演示回复必须带着「脚本演示」，
 * 出错文案都说清是哪一次调用失败。开发阶段的模拟/预览说明不属于产品界面，已移除。
 */
import type { PetState } from '@pet/contracts';

export const PET_COPY = {
  /** 角色名来自同一份 profile；没读到就不编名字，只说"桌宠角色"。 */
  avatarLabel(name: string | null): string {
    return name === null || name === '' ? '桌宠角色（按住可拖动）' : `桌宠 ${name}（按住可拖动）`;
  },
  menuLabel: '桌宠菜单',
  nameHint: '它现在的名字',
  settings: '设置',
  settingsOpening: '打开中…',
  settingsTitle: '打开设置台',
  settingsUnavailable: '设置入口不可用',
  settingsFailed: '设置窗口打开失败。',
  deploymentQuestion: '初次见面！先选一下 Agent 的运行方式，之后也能在设置里改。',
  deploymentLocal: '自动部署本地 Agent',
  deploymentRemote: '连接远端 Agent',
  firstRunContinue: '继续',
  firstRunRetryLocal: '重试启动',
  firstRunReconnect: '重新连接',
  firstRunSwitchLocal: '改用本地 Agent',
  firstRunSwitchRemote: '改用远端 Agent',
  firstRunSaving: '正在保存部署方式…',
  firstRunSwitching: '正在切换…',
  firstRunLocalStarting: '正在启动本地 Agent…',
  firstRunLocalConnecting: '本地 Agent 已启动，正在连接…',
  firstRunLocalLive: '已连接本地 Agent。',
  firstRunModel: '为本地 Agent 选择一个 Magpie 模型。',
  firstRunCompletionFailed: '没能完成 Agent 设置。请确认连接后再试。',
  firstRunLocalFailedStart: '本地 Agent 没能启动。',
  firstRunLocalFailedConnect: '本地 Agent 已启动，但没能连上。',
  firstRunLocalFailed: '本地 Agent 没能就绪。',
  firstRunRemoteAsk: '填入远端地址和管理令牌。',
  firstRunRemoteConnecting: '正在连接远端 Agent…',
  firstRunRemoteLive: '已连接远端 Agent。',
  firstRunRemoteFailed: '这次没能连接，改一下再试。',
  firstRunAuthFailed: 'Agent 拒绝了管理令牌，请核对后重试。',
  firstRunConnectFailed: '这次没能连接 Agent。',
  firstRunAddressConflict:
    'Agent 地址已在其他位置更新。请先读取最新地址，再确认要连接的地址并重新输入令牌。',
  firstRunReadLatestAddress: '读取最新 Agent 地址',
  firstRunAddress: '远端地址',
  firstRunAddressPlaceholder: 'http://127.0.0.1:4151',
  firstRunToken: '管理令牌',
  firstRunConnect: '连接',
  firstRunAddressMissing: '请填远端地址。',
  firstRunTokenMissing: '请填管理令牌。',
  firstRunVoiceAsk: '为 Agent 配置语音输入和输出。',
  firstRunVoiceAsrEnable: '启用语音输入（ASR）',
  firstRunVoiceTtsEnable: '启用语音输出（TTS）',
  firstRunVoiceModel: '模型',
  firstRunVoiceTestConnection: '测试连接',
  firstRunVoiceTestPassed: '已连接',
  firstRunVoiceTestFailed: '连接失败',
  firstRunVoiceTestStale: '配置已变化，请重新测试。',
  firstRunVoiceTestTimeout: '测试没有返回结果，请重试。',
  firstRunVoiceSave: '保存',
  firstRunVoiceSkip: '跳过',
  firstRunVoiceSaving: '保存中…',
  firstRunVoiceConfigFailed: '语音配置没能保存。',
  firstRunVoiceReadFailed: '语音配置读取失败。',
  firstRunVoiceSaveFailed: '保存失败。',
  firstRunVoiceEnableFailed: '语音开关没能保存。',
  firstRunVoiceCatalogFailed: '模型目录读取失败。',
  firstRunVoiceCatalogEmpty: '没有可选的模型，直接填完整模型 ID。',
  firstRunVoiceRefresh: '刷新目录',
  firstRunVoiceTesting: '测试中…',
  firstRunVoiceTestRequired: '请先测试连接。',
  firstRunVoiceReverifyFailed: '语音连接状态已变化，请重新测试。',
  firstRunVoiceCompletionFailed: '没能完成语音步骤，请重试。',
  firstRunVoiceProviderUnavailable: '当前没有可用的语音服务。',
  firstRunVoiceLoading: '正在读取语音配置…',
  firstRunVoiceModelPlaceholder: '完整模型 ID',
  voiceSetup: '语音设置',
  voiceSetupClose: '关闭语音设置',
  guide: '引导',
  guideBusy: '引导中…',
  guideTitle: '重播应用引导',
  guideUnavailable: '应用未连接，暂时不能重播引导',
  stop: '停止',
  stopping: '停止中…',
  stopTitle: '请求宿主停止这一次；不会退出桌宠',
  stopFailed: '停止请求没有被宿主接受，可以再点一次。',
  quit: '退出桌宠',
  quitHint: '只有你点这个按钮才会退出，不会因为失焦或拖拽而关闭。',
  readFailed: '读取宿主状态失败，界面保留最近一次快照。',
  /** 演示脚本给出的回复必须带着这个标签，不能让人误以为是 AI 说的。 */
  replyTag: '脚本演示｜',
  /** 回复附件：名字与大小都来自回复本身，这里只说动作和结果。 */
  replyMaterialSaveTitle(name: string): string {
    return `保存 ${name}`;
  },
  replyMaterialSaved(name: string, size: string): string {
    return `已保存 ${name}（${size}）`;
  },
  replyMaterialCancelled: '已取消，没有写入文件',
  replyMaterialSaveFailed(reason: string): string {
    return `没有保存成功：${reason}`;
  },
  errorPrefix: '出错：',
  /** 日常文字输入走宿主既有 sendText：不新建会话，也不本地回显。 */
  send: '发送',
  sending: '发送中…',
  sendPlaceholder: '输入想说的话…',
  expandInput: '展开输入框',
  collapseInput: '收起多行输入',
  closeInput: '收起输入框',
  sendLabel: '要说的话',
  sendFailed: '这条消息没有发出去：',
  sendBlocked: '现在还不能发送，等它空下来再试。',
  bridgeMissing: '未检测到主进程桥（window.pet），此页面需要在 Electron 桌宠窗口中打开。',
  bridgeError: '与主进程通信失败，界面仍可查看，但状态不会同步。',
  quitFailed: '退出请求没有成功，窗口仍然打开。可以再点一次，或用系统方式关闭。',
  /**
   * 应用桥（window.petApplication）的文案。
   * 冒号结尾的几句后面接宿主给出的固定错误名，说清是哪一次调用失败。
   */
  app: {
    readFailed: '读取应用状态失败：',
    answerFailed: '这一步没有生效：',
    guideFailed: '引导没有开始：',
    interactFailed: '这次触碰没有被记录：',
    snapshotError: '宿主报告的问题：',
    unknownFailure: '调用没有被宿主完成。',
    reload: '重新读取',
    reloading: '读取中…',
  },
  /** 可操作气泡：问题与选项都来自宿主的 ApplicationDialog，界面自己不加。 */
  dialog: {
    choicesLabel: '可选操作',
    busy: '正在处理这一步……',
    secretHint: '输入内容不会显示在屏幕上。',
    noChoice: '这条提示没有可选项，无法在这里完成，请在设置里继续。',
  },
  /** 气泡的兜底一行：状态来自宿主快照，这里只是把它说成人话。 */
  stateBubbles: {
    idle: '待命，等你开始。',
    listening: '正在听你说话……',
    thinking: '正在处理，稍等。',
    replying: '正在回答。',
    error: '这一步出错了。',
  },
} as const;

export function stateBubble(state: PetState): string {
  return PET_COPY.stateBubbles[state];
}
