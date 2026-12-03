/**
 * 桌宠窗口的中文文案集中处：以后加语言只需替换这一份。
 *
 * 只写宿主真的给得了的内容：没连上宿主就不说有状态，
 * 出错文案都说清是哪一次调用失败。开发阶段的模拟/预览说明不属于产品界面，已移除。
 */
import type { PetState } from '@pet/contracts';

export const PET_COPY = {
  /** 角色名来自同一份 profile；没读到就不编名字，只说"桌宠角色"。 */
  avatarLabel(name: string | null): string {
    return name === null || name === '' ? '桌宠角色（按住可拖动）' : `桌宠 ${name}（按住可拖动）`;
  },
  menuLabel: '桌宠菜单',
  settings: '设置',
  settingsOpening: '打开中…',
  settingsTitle: '打开设置台',
  settingsUnavailable: '设置入口不可用',
  settingsFailed: '设置窗口打开失败。',
  deploymentQuestion: '初次见面！先选一下 Agent 的运行方式，之后也能在设置里改。',
  deploymentLocal: '本地部署',
  deploymentLocalHint: '本机自动启停，退出时停止',
  deploymentRemote: '连接远端',
  deploymentRemoteHint: '填入服务地址与管理令牌',
  /** 选择卡右侧的浅蓝微标；同一屏最多一处。 */
  firstRunRecommended: '推荐',
  firstRunContinue: '继续',
  firstRunRetryLocal: '重试',
  firstRunReconnect: '重连',
  firstRunSwitchLocal: '改用本地',
  firstRunSwitchRemote: '改用远端',
  firstRunSaving: '正在保存部署方式…',
  firstRunSwitching: '正在切换…',
  firstRunLocalStarting: '正在启动本地 Agent…',
  firstRunLocalConnecting: '本地 Agent 已启动，正在连接…',
  firstRunLocalLive: '已连接本地 Agent。',
  firstRunModelIntro: '我需要 Magpie 作为内置模型网关，先为我配置好一个模型，然后进行交流吧。',
  /** Magpie 路线自己的引导语：图 1 里这里原本完全没有桌宠说话。 */
  firstRunModelMagpiePrompt: '选择 Magpie 模型，测试通过后继续。',
  firstRunModelMagpie: 'Magpie 网关',
  firstRunModelMagpieHint: '读取本机目录，免填密钥',
  firstRunModelManual: '手动配置',
  firstRunModelManualHint: '在设置台填自定义接口',
  firstRunModelWaitTitle:
    '已打开设置台的「模型网关」页。请在那里配置自定义供应商、保存模型并点击「测试模型」通过后回到这里。',
  firstRunModelWaitEmpty: '等待配置：尚未保存自定义供应商模型。',
  firstRunModelReopen: '打开设置',
  firstRunModelBack: '返回',
  firstRunModelNext: '下一步',
  firstRunModelKeepRemote: '保持现状',
  firstRunModelRemoteTitle: '远端 Agent 的模型由它自己管理。',
  firstRunModelSettingsFailed: '设置窗口打开失败，请稍后重试，或右键桌宠打开设置。',
  firstRunWorkspaceIntro:
    '为我选一个工作区文件夹吧。我只会在你授权的范围内读写这里的文件，之后随时可以更换。',
  firstRunWorkspacePick: '选择目录',
  /** 与上方路径槽标题「默认目录」同词，比「使用默认工作区」少两个字、绝不换行。 */
  firstRunWorkspaceDefault: '默认目录',
  firstRunWorkspaceDefaultHint(defaultPath: string): string {
    return `默认目录：${defaultPath}`;
  },
  firstRunWorkspaceDefaultLabel: '默认目录',
  firstRunWorkspaceCancelled: '未选择文件夹，可重新选择或使用默认目录。',
  firstRunWorkspaceConfirmed:
    '工作区已设置好，默认采用「工作区协作」权限（写入与执行命令前都会先问你）。',
  firstRunWorkspaceContinue: '继续',
  firstRunWorkspaceRepick: '重选',
  firstRunWorkspaceMissing: '还没有读到工作区状态，稍等片刻再试。',
  firstRunWorkspaceMoved: '工作区已在别处改为另一个路径，请确认真实路径后再继续。',
  firstRunWorkspaceRemoteManaged(remoteBasename: string | null): string {
    return remoteBasename === null
      ? '远端 Agent 暂未绑定工作区，可在设置 → Agent 连接查看状态。'
      : `远端 Agent 工作区由服务端管理（当前：${remoteBasename}）。`;
  },
  firstRunWorkspaceRemoteFinish: '开始对话',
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
  firstRunReadLatestAddress: '读取地址',
  firstRunAddress: '远端地址',
  firstRunAddressPlaceholder: 'http://127.0.0.1:4151',
  firstRunToken: '管理令牌',
  firstRunTokenPlaceholder: '粘贴管理令牌',
  firstRunConnect: '连接',
  firstRunAddressMissing: '请填远端地址。',
  firstRunTokenMissing: '请填管理令牌。',
  /** 保留前半句：既有断言依赖「为 Agent 配置语音输入和输出」。 */
  firstRunVoiceAsk: '为 Agent 配置语音输入和输出。可按需开启，或直接跳过。',
  firstRunVoiceAsrEnable: '语音输入 (ASR)',
  firstRunVoiceTtsEnable: '语音输出 (TTS)',
  firstRunVoiceModel: '模型',
  firstRunVoiceTestConnection: '测试',
  firstRunVoiceTestPassed: '已连接',
  firstRunVoiceTestFailed: '连接失败',
  firstRunVoiceTestStale: '配置已变化，请重新测试。',
  firstRunVoiceTestTimeout: '测试没有返回结果，请重试。',
  firstRunVoiceSave: '保存',
  firstRunVoiceSkip: '跳过',
  firstRunVoiceSaving: '保存中…',
  firstRunVoiceReadFailed: '语音配置读取失败。',
  firstRunVoiceSaveFailed: '保存失败。',
  firstRunVoiceEnableFailed: '语音开关没能保存。',
  firstRunVoiceCatalogFailed: '模型目录读取失败。',
  firstRunVoiceCatalogEmpty: '没有可选的模型，直接填完整模型 ID。',
  firstRunVoiceNoMatch: '没有匹配的模型。',
  firstRunVoiceRefresh: '刷新目录',
  firstRunVoiceTesting: '测试中…',
  firstRunVoiceTestRequired: '请先测试连接。',
  firstRunVoiceReverifyFailed: '语音连接状态已变化，请重新测试。',
  firstRunVoiceCompletionFailed: '没能完成语音步骤，请重试。',
  firstRunVoiceProviderUnavailable: '当前没有可用的语音服务。',
  firstRunVoiceLoading: '正在读取语音配置…',
  firstRunVoiceModelPlaceholder: '完整模型 ID',
  stop: '停止',
  stopping: '停止中…',
  stopTitle: '请求宿主停止这一次；不会退出桌宠',
  stopFailed: '停止请求没有被宿主接受，可以再点一次。',
  quit: '退出桌宠',
  quitHint: '只有你点这个按钮才会退出，不会因为失焦或拖拽而关闭。',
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
  /** 日常文字输入走宿主既有 sendText：不新建会话，也不本地回显。 */
  send: '发送',
  sending: '发送中…',
  sendPlaceholder: '输入想说的话…',
  sendLabel: '要说的话',
  sendFailed: '这条消息没有发出去：',
  sendBlocked: '现在还不能发送，等它空下来再试。',
  bridgeMissing: '未检测到主进程桥（window.pet），此页面需要在 Electron 桌宠窗口中打开。',
  bridgeError: '与主进程通信失败，界面仍可查看，但状态不会同步。',
  quitFailed: '退出请求没有成功，窗口仍然打开。可以再点一次，或用系统方式关闭。',
  /** Agent 连接区的刷新文案。 */
  app: {
    reload: '重新读取',
    reloading: '读取中…',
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
