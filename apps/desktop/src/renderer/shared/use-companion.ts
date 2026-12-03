/**
 * 两个窗口共用的服务连接视图：唯一的快照所有者是 Main，这里只读它、只发动作。
 *
 * 三条约束来自上一阶段的实际教训：
 * - 读取带 revision：晚到的旧读不能盖掉新的一份；动作返回的 Result 永远不写进快照。
 * - 动作按 connectionId 换代：返回时目标已经换了，就丢掉这次结果，不清任何草稿、不报成功。
 * - 命令结果只有「已受理」才允许调用方清草稿；未知/被拒/过期都保留原文，重试复用同一 commandId。
 *
 * 换代判定只认一个来源：`latest` —— 已采用的最高 revision 状态。
 * 确认读取失败、返回 null、或返回更旧的 revision 时，`latest` 原样不动，
 * 因此旧动作的结果不会因为「没读到」而被当成仍然有效。
 *
 * 桥缺失是真实状态（这台机器没有这条通道），不画假数据，也不本地造一个连接。
 */
import type {
  AgentApprovalDecisionCommand,
  DesktopAgentPolicyUpdateRequest,
  AgentPermissionPolicyView,
  AgentPromptAnswerCommand,
  AgentSkillCatalogView,
  AgentSkillToggleCommand,
  AvatarPromptVocab,
  CompanionImageCatalog,
  CompanionMagpieCatalog,
  CompanionMagpieSource,
  CompanionMaterialRef,
  CompanionModelCredentialCommand,
  CompanionModelFetchCommand,
  CompanionModelFetchResult,
  CompanionModelSaveCommand,
  CompanionModelTestCommand,
  CompanionModelView,
  CompanionMemoryForgetCommand,
  CompanionMemoryMutationResult,
  CompanionMemoryUpsertCommand,
  CompanionMemoryView,
  CompanionProfileSaveCommand,
  CompanionProfileView,
  CompanionPetInteractionCommand,
  CompanionTask,
  DesktopArtifactSave,
  DeploymentChoice,
  DesktopCompanionAgentBridge,
  DesktopCompanionBridge,
  DesktopCompanionState,
  DesktopSpeechBridge,
  DesktopVoiceBridge,
  Result,
  SpeechCatalog,
  SpeechProviderCommand,
  SpeechView,
  VoiceAsrSettings,
  VoiceCatalog,
  VoiceConnectionTest,
  VoiceProviderCommand,
  VoiceSettingsCommand,
  VoiceView,
} from '@pet/contracts';
import { makeError } from '@pet/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';

import { readLocalHostBridge } from '../console/local-host/read-bridge.js';
import { errorText, settleTarget, type TargetSettlement } from './companion-state.js';
import {
  appliedMagpieBinding,
  isLiveLocalAgent,
  sameModelBinding,
  verifiesModelProof,
  type MagpieModelProof,
  type ModelSetupProof,
} from './magpie-model.js';

/** 一次动作的真实结论；只有 accepted 允许清草稿。 */
export type CompanionOutcome = 'accepted' | 'uncertain' | 'failed' | 'stale';

export interface CompanionResult {
  readonly outcome: CompanionOutcome;
  readonly error: string | null;
}

/**
 * connect 的返回值多带一个事实：这次写入真正落下的 Config 版本。
 *
 * 表单用它推进自己的 CAS 基线——不能猜「旧版本+1」，也不能拿随便一份最新
 * 视图去抹掉别人同时做的更新。它只服务这一个表单，不写进全局快照。
 */
export interface ConnectResult extends CompanionResult {
  readonly configRevision: number | null;
  readonly endpoint: Pick<DesktopCompanionState, 'baseUrl' | 'connectionId'> | null;
}

const OK: CompanionResult = { outcome: 'accepted', error: null };
const STALE: CompanionResult = { outcome: 'stale', error: null };

/** 「请求可能已经被处理」才算未知；服务端明确拒绝不能假装未知。 */
export function isUnknownOutcome(code: string): boolean {
  return ['network', 'timeout', 'unavailable', 'internal'].includes(code);
}

/** 语音桥：与 companion 桥分开暴露；缺失就是这台机器没有这条通道。 */
function readVoiceBridge(): DesktopVoiceBridge | null {
  if (typeof window === 'undefined') return null;
  const candidate = (window as { petVoice?: DesktopVoiceBridge }).petVoice;
  return typeof candidate === 'object' && candidate !== null && candidate.version === 1
    ? candidate
    : null;
}

/** 语音输出桥：与语音输入桥在同一层，缺失同样是真实状态。 */
function readSpeechBridge(): DesktopSpeechBridge | null {
  if (typeof window === 'undefined') return null;
  const candidate = (window as { petSharedSpeech?: DesktopSpeechBridge }).petSharedSpeech;
  return typeof candidate === 'object' && candidate !== null && candidate.version === 1
    ? candidate
    : null;
}

function readBridge(): DesktopCompanionBridge | null {
  if (typeof window === 'undefined') return null;
  const candidate = (window as { petCompanion?: DesktopCompanionBridge }).petCompanion;
  return typeof candidate === 'object' && candidate !== null && candidate.version === 1
    ? candidate
    : null;
}

/**
 * WP7a 新增的 Agent 桥动作。
 *
 * 单独成组是为了让 `CompanionView` 保持向后兼容：旧消费方（已有的设置页测试替身）
 * 只实现了原有动作，不必被迫补齐这些入口。`useCompanion()` 返回的
 * `CompanionAgentView` 保证它们全部存在，桌宠与新设置页直接用。
 */
export interface CompanionAgentActions {
  recordPetInteraction(command: CompanionPetInteractionCommand): Promise<Result<null>>;
  /** 上传一个待发送附件；返回的 id 才是发送时能引用的材料身份。 */
  uploadMaterial(input: {
    name: string;
    mediaType: string;
    bytes: Uint8Array;
  }): Promise<Result<CompanionMaterialRef>>;
  /** 改 Agent 权限；`workspaceRoot` 由 Main 按本机目录选择器给出，渲染层不填路径。 */
  updateAgentPolicy(
    command: DesktopAgentPolicyUpdateRequest['command'],
    expected?: Pick<DesktopAgentPolicyUpdateRequest, 'expectedAgentId' | 'expectedEpoch'>,
  ): Promise<Result<AgentPermissionPolicyView>>;
  /** 原生目录选择；用户取消时 value 为 null，不是错误。 */
  pickWorkspaceDirectory(input: {
    expectedRevision: number;
    promptId?: string;
  }): Promise<Result<AgentPermissionPolicyView | null>>;
  useDefaultWorkspace(expectedRevision: number): Promise<Result<AgentPermissionPolicyView>>;
  decideAgentApproval(command: AgentApprovalDecisionCommand): Promise<Result<null>>;
  answerAgentPrompt(
    command: Omit<AgentPromptAnswerCommand, 'workspacePath'>,
  ): Promise<Result<null>>;
  readSkills(): Promise<Result<AgentSkillCatalogView>>;
  rescanSkills(): Promise<Result<AgentSkillCatalogView>>;
  toggleSkill(command: AgentSkillToggleCommand): Promise<Result<AgentSkillCatalogView>>;
  openUserSkillsDirectory(): Promise<Result<null>>;
  fetchModels(command: CompanionModelFetchCommand): Promise<Result<CompanionModelFetchResult>>;
  /**
   * 写/清自定义供应商的 API Key。
   *
   * 命令原样过桥，渲染层不留存、不回显、不写日志：明文只在这一次调用里存在。
   */
  writeModelCredential(
    command: CompanionModelCredentialCommand,
  ): Promise<Result<CompanionModelView>>;
  readImageCatalog(): Promise<Result<CompanionImageCatalog>>;
}

export interface CompanionView extends Partial<CompanionAgentActions> {
  /** 桥存在时为 true；false 就是这台机器没有连接通道。 */
  available: boolean;
  /** 最近一次成功读取的状态；读取失败时保留上一份。 */
  state: DesktopCompanionState | null;
  loading: boolean;
  /** 读取失败的一句话；与连接自己的 error 不是同一件事。 */
  readError: string | null;
  /** 最近一次动作的一句话回执。 */
  notice: string | null;
  refresh(): void;
  /** 期望版本由调用方从它读到的草稿基线给出，不是这里取最新的一份。 */
  connect(input: {
    baseUrl: string;
    token: string;
    expectedRevision: number;
  }): Promise<ConnectResult>;
  /** 通过本机宿主桥启动插件服务。 */
  start(): Promise<CompanionResult>;
  reconnect(): Promise<CompanionResult>;
  disconnect(): Promise<CompanionResult>;
  /**
   * 发送一句话。
   *
   * `materialIds` 与 `skillHint` 只在调用方真的给出时才出现：没有附件就不带空数组，
   * 没选技能就不带空串，服务端看到的是「没有这条字段」而不是「空值」。
   */
  send(
    commandId: string,
    text: string,
    avatarVocab?: AvatarPromptVocab,
    options?: { readonly materialIds?: readonly string[]; readonly skillHint?: string },
  ): Promise<CompanionResult>;
  stopTask(commandId: string, taskId: string): Promise<CompanionResult>;
  stopForeground(): Promise<CompanionResult>;
  /**
   * 打开服务 Web 的管理页。
   *
   * 只传**当前渲染捕获的** connectionId；URL 由 Main 自己按已连接的配置拼，
   * 渲染层拿不到也传不了任意地址或 operator token。
   */
  openWeb(): Promise<CompanionResult>;
  readProfile(): Promise<Result<CompanionProfileView>>;
  readMemory(): Promise<Result<CompanionMemoryView>>;
  saveProfile(command: CompanionProfileSaveCommand): Promise<Result<CompanionProfileView>>;
  upsertFact(command: CompanionMemoryUpsertCommand): Promise<Result<CompanionMemoryMutationResult>>;
  forgetFact(command: CompanionMemoryForgetCommand): Promise<Result<CompanionMemoryMutationResult>>;
  readTask(taskId: string): Promise<Result<CompanionTask>>;
  saveArtifact(artifactId: string): Promise<Result<DesktopArtifactSave>>;
  /** 保存回复里已有的材料（附件）；只按材料 id，渲染层不自己命名字节。 */
  saveMaterial(materialId: string): Promise<Result<DesktopArtifactSave>>;
  readMagpieCatalog(source?: CompanionMagpieSource): Promise<Result<CompanionMagpieCatalog>>;
  saveModel(command: CompanionModelSaveCommand): Promise<Result<CompanionModelView>>;
  testModel(
    command: CompanionModelTestCommand,
    proof?: MagpieModelProof,
  ): Promise<Result<CompanionModelView>>;
  completeAgentSetup(proof?: ModelSetupProof): Promise<Result<DeploymentChoice>>;
  /** 语音步骤收尾：`connectionId` 是进入语音步骤时捕获的那个本地连接，不是此刻的连接。 */
  completeLocalVoiceSetup(connectionId: string): Promise<Result<DeploymentChoice>>;
  /** 语音设置：与文字模型分开的一份，保存它不改连接也不重建 Core。 */
  readVoice(): Promise<Result<VoiceView>>;
  saveVoiceSettings(command: VoiceSettingsCommand): Promise<Result<VoiceView>>;
  saveAsrProvider(command: {
    providerRef: string;
    expectedRevision: number;
    settings: VoiceAsrSettings;
  }): Promise<Result<VoiceView>>;
  /** 只读已保存绑定的 ASR 目录；同样受 connectionId 栅栏。 */
  readAsrCatalog(input: { providerRef: string; bindingId: string }): Promise<Result<VoiceCatalog>>;
  /** 语音输出：与 ASR 对称的一套读写。 */
  readSpeech(): Promise<Result<SpeechView>>;
  saveTtsProvider(command: SpeechProviderCommand): Promise<Result<SpeechView>>;
  readTtsCatalog(input: { providerRef: string; bindingId: string }): Promise<Result<SpeechCatalog>>;
  /** 开关与连接测试；测试结果是否算通过由调用方按 connectionCheck 判定。 */
  setVoiceEnabled(enabled: boolean): Promise<Result<VoiceView>>;
  setSpeechEnabled(enabled: boolean): Promise<Result<SpeechView>>;
  testAsrConnection(input: VoiceConnectionTest): Promise<Result<VoiceView>>;
  testTtsConnection(input: VoiceConnectionTest): Promise<Result<SpeechView>>;
  /** 跟随桥的变更信号重读；返回退订。 */
  onVoiceChanged(listener: () => void): () => void;
  onSpeechChanged(listener: () => void): () => void;
  /** 清掉当前回执；页面切换时用。 */
  clearNotice(): void;
}

/** 真实 hook 一定实现了 WP7a 的全部动作；旧消费方仍可以只依赖 CompanionView。 */
export type CompanionAgentView = CompanionView & CompanionAgentActions;

export function useCompanion(): CompanionAgentView {
  const bridgeRef = useRef<DesktopCompanionBridge | null>(readBridge());
  const [state, setState] = useState<DesktopCompanionState | null>(null);
  const [loading, setLoading] = useState(bridgeRef.current !== null);
  const [readError, setReadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const alive = useRef(true);
  /** 已采用的最高 revision；更小的读一律丢弃。 */
  const adopted = useRef(-1);
  /**
   * 唯一权威的最新状态：换代判定与动作的目标都读它，不读渲染闭包里的 state。
   * 它只在 accept 真的采纳了新快照时前进。
   */
  const latest = useRef<DesktopCompanionState | null>(null);

  const accept = useCallback((next: DesktopCompanionState): boolean => {
    if (next.revision <= adopted.current) return false;
    adopted.current = next.revision;
    latest.current = next;
    setState(next);
    setReadError(null);
    return true;
  }, []);

  const read = useCallback(
    async (visible: boolean): Promise<void> => {
      const bridge = bridgeRef.current;
      if (bridge === null) return;
      if (visible) {
        setLoading(true);
        setReadError(null);
      }
      try {
        const result = await bridge.getState();
        if (!alive.current) return;
        if (result.ok) accept(result.value);
        else setReadError(errorText(result.error) ?? '读取连接状态失败。');
      } catch {
        if (alive.current) setReadError('读取连接状态失败。');
      } finally {
        if (alive.current && visible) setLoading(false);
      }
    },
    [accept],
  );

  useEffect(() => {
    alive.current = true;
    const bridge = bridgeRef.current;
    if (bridge === null) {
      setLoading(false);
      return;
    }
    const off = bridge.onChanged(() => void read(false));
    void read(true);
    return () => {
      alive.current = false;
      off();
    };
  }, [read]);

  /**
   * 一次动作之后的对账：先试着采纳一次确认读取，再用 `latest` 判定结果还算不算数。
   *
   * 确认读取只是**顺手**更新缓存；它失败或返回更旧的一份，都不改变 `latest`。
   * 栅栏只按已采纳状态判定，所以「没读到」既不会放行旧目标，也不会把
   * 确知受理的提交改判成「可能没送达」。
   */
  const settle = useCallback(
    async (bridge: DesktopCompanionBridge, target: string | null): Promise<TargetSettlement> => {
      const confirmation = await bridge.getState().catch(() => null);
      if (confirmation !== null && confirmation.ok) accept(confirmation.value);
      return settleTarget(latest.current, target);
    },
    [accept],
  );

  const run = useCallback(
    async <T>(
      call: (bridge: DesktopCompanionBridge) => Promise<Result<T>>,
      target: string | null,
    ): Promise<{ result: CompanionResult; value: T | null }> => {
      const bridge = bridgeRef.current;
      if (bridge === null)
        return { result: { outcome: 'failed', error: '这台机器没有连接通道。' }, value: null };
      // 派发前就比一次：这一帧的意图属于 A，而缓存已经前进到 B，
      // 就什么都不发。绝不把 A 的动作改投到 B 上——那会让旧按钮操作错连接。
      if (settleTarget(latest.current, target) === 'stale') return { result: STALE, value: null };
      let reply: Result<T>;
      try {
        reply = await call(bridge);
      } catch {
        // 抛出的那次也要过同一道栅栏：旧目标的错误不能落到新目标上。
        const settlement = await settle(bridge, target);
        if (settlement === 'stale') return { result: STALE, value: null };
        return {
          result: { outcome: 'uncertain', error: '这次调用没有返回结果。' },
          value: null,
        };
      }
      if ((await settle(bridge, target)) === 'stale') return { result: STALE, value: null };
      if (reply.ok) return { result: OK, value: reply.value };
      return {
        result: isUnknownOutcome(reply.error.code)
          ? { outcome: 'uncertain', error: errorText(reply.error) }
          : { outcome: 'failed', error: errorText(reply.error) },
        value: null,
      };
    },
    [settle],
  );

  const connect = useCallback(
    async (input: {
      baseUrl: string;
      token: string;
      expectedRevision: number;
    }): Promise<ConnectResult> => {
      const bridge = bridgeRef.current;
      if (bridge === null || state === null)
        return {
          outcome: 'failed',
          error: '这台机器没有连接通道。',
          configRevision: null,
          endpoint: null,
        };
      setNotice(null);
      // 期望版本是草稿读入时那一份 Config 的 CAS 版本，不是 Main 的投影序，
      // 也不是「现在最新」的那一份——否则别处的改动会被静默覆盖。
      const { result, value } = await run(
        (target) =>
          target.connect({
            expectedRevision: input.expectedRevision,
            baseUrl: input.baseUrl,
            token: input.token,
          }),
        null,
      );
      await read(false);
      if (result.outcome !== 'accepted') setNotice(result.error);
      // Main 在保存后察觉外部更新时，也可能以快照报告冲突。
      if (value?.error?.code === 'conflict') {
        return {
          outcome: 'failed',
          error: errorText(value.error),
          configRevision: null,
          endpoint: null,
        };
      }
      return {
        ...result,
        configRevision: value?.configRevision ?? null,
        endpoint:
          value === null ? null : { baseUrl: value.baseUrl, connectionId: value.connectionId },
      };
    },
    [read, run, state],
  );

  const start = useCallback(async (): Promise<CompanionResult> => {
    const bridge = readLocalHostBridge();
    if (bridge === null) return { outcome: 'failed', error: '当前无法管理本地 Agent 服务。' };
    try {
      const reply = await bridge.start();
      if (reply.ok && reply.value.phase === 'running') return OK;
      const error = reply.ok ? reply.value.error : reply.error;
      return { outcome: 'failed', error: errorText(error) ?? '本地 Agent 服务未能启动。' };
    } catch {
      return { outcome: 'uncertain', error: '无法确认本地 Agent 服务的启动结果。' };
    }
  }, []);

  const reconnect = useCallback(async (): Promise<CompanionResult> => {
    // 用这一帧渲染出来的连接：latest 可能已经前进，但界面上的按钮属于旧视图。
    const current = state;
    if (current === null || current.connectionId === null)
      return { outcome: 'failed', error: '没有可重新连接的连接。' };
    const target = current.connectionId;
    setNotice(null);
    const { result } = await run((bridge) => bridge.reconnect({ connectionId: target }), target);
    await read(false);
    if (result.outcome !== 'accepted') setNotice(result.error);
    return result;
  }, [read, run, state]);

  const disconnect = useCallback(async (): Promise<CompanionResult> => {
    const current = state;
    if (current === null || current.connectionId === null)
      return { outcome: 'failed', error: '当前没有连接。' };
    const target = current.connectionId;
    setNotice(null);
    const { result } = await run((bridge) => bridge.disconnect({ connectionId: target }), target);
    await read(false);
    if (result.outcome !== 'accepted') setNotice(result.error);
    return result;
  }, [read, run, state]);

  const send = useCallback(
    async (
      commandId: string,
      text: string,
      avatarVocab?: AvatarPromptVocab,
      options?: { readonly materialIds?: readonly string[]; readonly skillHint?: string },
    ): Promise<CompanionResult> => {
      const current = state;
      if (current === null || current.connectionId === null)
        return { outcome: 'failed', error: '连接断开时不能发送。' };
      const target = current.connectionId;
      setNotice(null);
      const { result } = await run(
        (bridge) =>
          bridge.sendMessage({
            connectionId: target,
            commandId,
            text,
            // 词表只描述当前形象能演什么；没有形象包时整条字段不出现。
            ...(avatarVocab === undefined ? {} : { avatarVocab }),
            ...(options?.materialIds === undefined || options.materialIds.length === 0
              ? {}
              : { materialIds: options.materialIds }),
            ...(options?.skillHint === undefined ? {} : { skillHint: options.skillHint }),
          }),
        target,
      );
      if (result.outcome === 'uncertain')
        setNotice('发送结果未知。重试会复用同一次提交，不会重复发送。');
      else if (result.outcome === 'failed')
        setNotice(`这条消息没有发出去：${result.error ?? '未知原因'}`);
      else if (result.outcome === 'stale')
        setNotice('连接已经切换，这次发送的结果不再计入当前连接。');
      return result;
    },
    [run, state],
  );

  const stopTask = useCallback(
    async (commandId: string, taskId: string): Promise<CompanionResult> => {
      const current = state;
      if (current === null || current.connectionId === null)
        return { outcome: 'failed', error: '连接断开时不能停止任务。' };
      const target = current.connectionId;
      setNotice(null);
      const { result } = await run(
        (bridge) => bridge.stopTask({ connectionId: target, commandId, taskId }),
        target,
      );
      if (result.outcome === 'uncertain') setNotice('停止请求结果未知。任务实际状态以服务端为准。');
      else if (result.outcome === 'failed')
        setNotice(`停止请求没有送达：${result.error ?? '未知原因'}`);
      return result;
    },
    [run, state],
  );

  const stopForeground = useCallback(async (): Promise<CompanionResult> => {
    const current = state;
    if (current === null || current.connectionId === null)
      return { outcome: 'failed', error: '连接断开时不能停止回应。' };
    const target = current.connectionId;
    setNotice(null);
    const { result } = await run(
      (bridge) => bridge.stopForeground({ connectionId: target }),
      target,
    );
    if (result.outcome === 'uncertain')
      setNotice('停止回应的结果未知；它没有持久回执，不能保证重复点击只生效一次。');
    return result;
  }, [run, state]);

  const openWeb = useCallback(async (): Promise<CompanionResult> => {
    const current = state;
    if (current === null || current.connectionId === null)
      return { outcome: 'failed', error: '还没有连接服务，先连上再打开管理页。' };
    const target = current.connectionId;
    setNotice(null);
    // 走同一条栅栏：换连接之后旧闭包的结果不落地。
    const { result } = await run((bridge) => bridge.openWeb({ connectionId: target }), target);
    return result;
  }, [run, state]);

  /**
   * 读取类动作：结果只对发起时那个 connectionId 成立。
   * 返回前同样过栅栏；换代的旧读取一律变成 stale-owner，界面据此不采纳旧正文。
   */
  const connectionId = state?.connectionId ?? null;
  const readWith = useCallback(
    async <T>(
      call: (bridge: DesktopCompanionBridge, connectionId: string) => Promise<Result<T>>,
    ): Promise<Result<T>> => {
      const bridge = bridgeRef.current;
      const target = connectionId;
      if (bridge === null || target === null)
        return { ok: false, error: makeError('not-ready', false) };
      // 派发前先比一次：这一帧属于 A，而缓存已前进到 B，就一个请求都不发。
      if (settleTarget(latest.current, target) === 'stale')
        return { ok: false, error: makeError('stale-owner', false) };
      const result = await call(bridge, target);
      if ((await settle(bridge, target)) === 'stale')
        return { ok: false, error: makeError('stale-owner', false) };
      return result;
    },
    [settle, connectionId],
  );

  type AgentBridge = DesktopCompanionBridge & DesktopCompanionAgentBridge;

  /**
   * WP7a 的 Agent 动作走同一条换代栅栏。
   *
   * 老 Main 可能没有这些通道：调用会抛（方法不存在），这里统一记成 not-ready，
   * 而不是让异常冒到界面或假装成功。栅栏与 readWith 完全一致。
   */
  const readAgentWith = useCallback(
    async <T>(
      call: (bridge: AgentBridge, connectionId: string) => Promise<Result<T>>,
    ): Promise<Result<T>> => {
      const bridge = bridgeRef.current;
      const target = connectionId;
      if (bridge === null || target === null)
        return { ok: false, error: makeError('not-ready', false) };
      if (settleTarget(latest.current, target) === 'stale')
        return { ok: false, error: makeError('stale-owner', false) };
      let result: Result<T>;
      try {
        result = await call(bridge as AgentBridge, target);
      } catch {
        result = { ok: false, error: makeError('not-ready') };
      }
      if ((await settle(bridge, target)) === 'stale')
        return { ok: false, error: makeError('stale-owner', false) };
      return result;
    },
    [settle, connectionId],
  );

  const readProfile = useCallback(
    () => readWith((bridge, connectionId) => bridge.readProfile({ connectionId })),
    [readWith, state],
  );
  const readMemory = useCallback(
    () => readWith((bridge, connectionId) => bridge.readMemory({ connectionId })),
    [readWith, state],
  );
  const saveProfile = useCallback(
    (command: CompanionProfileSaveCommand) =>
      readWith((bridge, connectionId) => bridge.saveProfile({ connectionId, command })),
    [readWith, state],
  );
  const upsertFact = useCallback(
    (command: CompanionMemoryUpsertCommand) =>
      readWith((bridge, connectionId) => bridge.upsertFact({ connectionId, command })),
    [readWith, state],
  );
  const forgetFact = useCallback(
    (command: CompanionMemoryForgetCommand) =>
      readWith((bridge, connectionId) => bridge.forgetFact({ connectionId, command })),
    [readWith, state],
  );
  const readTask = useCallback(
    (taskId: string) =>
      readWith((bridge, connectionId) => bridge.readTask({ connectionId, taskId })),
    [readWith, state],
  );
  const saveArtifact = useCallback(
    (artifactId: string) =>
      readWith((bridge, connectionId) => bridge.saveArtifact({ connectionId, artifactId })),
    [readWith, state],
  );
  const saveMaterial = useCallback(
    (materialId: string) =>
      readWith((bridge, connectionId) => bridge.saveMaterial({ connectionId, materialId })),
    [readWith, state],
  );
  const readMagpieCatalog = useCallback(
    async (source?: CompanionMagpieSource): Promise<Result<CompanionMagpieCatalog>> => {
      if (!isLiveLocalAgent(latest.current)) return { ok: false, error: makeError('not-ready') };
      const result = await readWith(async (bridge, target) => {
        try {
          return await bridge.readMagpieCatalog({
            connectionId: target,
            ...(source === undefined ? {} : { source }),
          });
        } catch {
          return { ok: false, error: makeError('network') };
        }
      });
      return isLiveLocalAgent(latest.current)
        ? result
        : { ok: false, error: makeError('stale-owner') };
    },
    [readWith],
  );
  const saveModel = useCallback(
    (command: CompanionModelSaveCommand) =>
      readWith(async (bridge, target): Promise<Result<CompanionModelView>> => {
        if (command.magpie && !isLiveLocalAgent(latest.current))
          return { ok: false, error: makeError('stale-owner') };
        try {
          return await bridge.saveModel({ connectionId: target, command });
        } catch {
          return { ok: false, error: makeError('network') };
        }
      }),
    [readWith],
  );
  const testModel = useCallback(
    (command: CompanionModelTestCommand, proof?: MagpieModelProof) =>
      readWith(async (bridge, target): Promise<Result<CompanionModelView>> => {
        if (
          proof &&
          (!isLiveLocalAgent(latest.current) ||
            !sameModelBinding(
              appliedMagpieBinding(latest.current?.snapshot?.model, proof.modelId),
              proof.binding,
            ))
        )
          return { ok: false, error: makeError('conflict') };
        try {
          return await bridge.testModel({ connectionId: target, command });
        } catch {
          return { ok: false, error: makeError('network') };
        }
      }),
    [readWith],
  );
  const completeAgentSetup = useCallback(
    async (proof?: ModelSetupProof): Promise<Result<DeploymentChoice>> => {
      const matches = () => {
        const current = latest.current;
        if (
          !state ||
          current?.source !== 'ready' ||
          current.phase !== 'live' ||
          current.connectionId !== state.connectionId
        )
          return false;
        // 本地 Step 2 收口只认「真实网络测试通过、且绑定没变」；
        // Magpie 与手动自定义供应商走同一条判定，不再只认 Magpie。
        return proof
          ? isLiveLocalAgent(current) && verifiesModelProof(current.snapshot?.model, proof)
          : current.mode === 'remote' &&
              current.baseUrl === state.baseUrl &&
              current.configRevision === state.configRevision;
      };
      if (!matches()) return { ok: false, error: makeError('stale-owner') };
      const result = await readWith(async (bridge, target): Promise<Result<DeploymentChoice>> => {
        try {
          return await bridge.completeAgentSetup({
            connectionId: target,
            ...(proof ? { commandId: proof.commandId } : {}),
          });
        } catch {
          return { ok: false, error: makeError('network') };
        }
      });
      return matches() ? result : { ok: false, error: makeError('stale-owner') };
    },
    [readWith, state],
  );

  const recordPetInteraction = useCallback(
    (command: CompanionPetInteractionCommand) =>
      readAgentWith((bridge, connectionId) =>
        bridge.recordPetInteraction({ connectionId, command }),
      ),
    [readAgentWith],
  );
  const uploadMaterial = useCallback(
    (input: { name: string; mediaType: string; bytes: Uint8Array }) =>
      readAgentWith((bridge, connectionId) => bridge.uploadMaterial({ connectionId, ...input })),
    [readAgentWith],
  );
  const updateAgentPolicy = useCallback<NonNullable<CompanionView['updateAgentPolicy']>>(
    (command, expected) =>
      readAgentWith((bridge, connectionId) =>
        bridge.updateAgentPolicy({ connectionId, command, ...expected }),
      ),
    [readAgentWith],
  );
  const pickWorkspaceDirectory = useCallback(
    (input: { expectedRevision: number; promptId?: string }) =>
      readAgentWith((bridge, connectionId) =>
        bridge.pickWorkspaceDirectory({ connectionId, ...input }),
      ),
    [readAgentWith],
  );
  const useDefaultWorkspace = useCallback(
    (expectedRevision: number) =>
      readAgentWith(async (bridge, connectionId): Promise<Result<AgentPermissionPolicyView>> => {
        // `useDefaultWorkspace` 在契约里是可选通道：老 Main 没有它时如实报 not-ready。
        const call = bridge.useDefaultWorkspace;
        return call === undefined
          ? { ok: false, error: makeError('not-ready') }
          : call({ connectionId, expectedRevision });
      }),
    [readAgentWith],
  );
  const decideAgentApproval = useCallback(
    (command: AgentApprovalDecisionCommand) =>
      readAgentWith((bridge, connectionId) =>
        bridge.decideAgentApproval({ connectionId, command }),
      ),
    [readAgentWith],
  );
  const answerAgentPrompt = useCallback(
    (command: Omit<AgentPromptAnswerCommand, 'workspacePath'>) =>
      readAgentWith((bridge, connectionId) => bridge.answerAgentPrompt({ connectionId, command })),
    [readAgentWith],
  );
  const readSkills = useCallback(
    () => readAgentWith((bridge, connectionId) => bridge.readSkills({ connectionId })),
    [readAgentWith],
  );
  const rescanSkills = useCallback(
    () =>
      readAgentWith((bridge, connectionId) => {
        const call = bridge.rescanSkills;
        return call === undefined
          ? Promise.resolve({ ok: false as const, error: makeError('not-ready', false) })
          : call({ connectionId });
      }),
    [readAgentWith],
  );
  const toggleSkill = useCallback(
    (command: AgentSkillToggleCommand) =>
      readAgentWith((bridge, connectionId) => bridge.toggleSkill({ connectionId, command })),
    [readAgentWith],
  );
  const openUserSkillsDirectory = useCallback(
    () => readAgentWith((bridge, connectionId) => bridge.openUserSkillsDirectory({ connectionId })),
    [readAgentWith],
  );
  const fetchModels = useCallback(
    (command: CompanionModelFetchCommand) =>
      readAgentWith((bridge, connectionId) => bridge.fetchModels({ connectionId, command })),
    [readAgentWith],
  );
  const writeModelCredential = useCallback(
    (command: CompanionModelCredentialCommand) =>
      readAgentWith(async (bridge, connectionId): Promise<Result<CompanionModelView>> => {
        const call = bridge.writeModelCredential;
        return call === undefined
          ? { ok: false, error: makeError('not-ready') }
          : call({ connectionId, command });
      }),
    [readAgentWith],
  );
  const readImageCatalog = useCallback(
    () =>
      readAgentWith(async (bridge, connectionId): Promise<Result<CompanionImageCatalog>> => {
        const call = bridge.readImageCatalog;
        return call === undefined
          ? { ok: false, error: makeError('not-ready') }
          : call({ connectionId });
      }),
    [readAgentWith],
  );

  /**
   * 语音步骤收尾。目标取调用方捕获的那个连接：语音步骤可能跨过多次状态刷新，
   * 用「此刻的连接」会把收尾写到另一个 Agent 上。
   */
  const completeLocalVoiceSetup = useCallback(
    async (connectionId: string): Promise<Result<DeploymentChoice>> => {
      const bridge = bridgeRef.current;
      if (bridge === null || !isLiveLocalAgent(latest.current))
        return { ok: false, error: makeError('stale-owner') };
      if (settleTarget(latest.current, connectionId) === 'stale')
        return { ok: false, error: makeError('stale-owner') };
      let result: Result<DeploymentChoice>;
      try {
        result = await bridge.completeLocalVoiceSetup({ connectionId });
      } catch {
        result = { ok: false, error: makeError('network') };
      }
      if ((await settle(bridge, connectionId)) === 'stale')
        return { ok: false, error: makeError('stale-owner') };
      return result;
    },
    [settle],
  );

  /**
   * 语音读写的栅栏与其它读取一致：结果只对发起时那个 connectionId 成立，
   * 换连接后旧回执变成 stale-owner，界面不采纳。
   */
  const readVoice = useCallback(async (): Promise<Result<VoiceView>> => {
    const bridge = readVoiceBridge();
    const companion = bridgeRef.current;
    // 读权威 ref，不把 state 放进依赖：同一连接的新快照不该换掉动作身份。
    const current = latest.current;
    if (bridge === null || companion === null || current === null || current.connectionId === null)
      return { ok: false, error: makeError('not-ready', false) };
    const target = current.connectionId;
    if (settleTarget(latest.current, target) === 'stale')
      return { ok: false, error: makeError('stale-owner', false) };
    const result = await bridge.readVoice({ connectionId: target });
    if ((await settle(companion, target)) === 'stale')
      return { ok: false, error: makeError('stale-owner', false) };
    return result;
  }, [settle]);

  const voiceWrite = useCallback(
    async <T>(
      call: (bridge: DesktopVoiceBridge, connectionId: string) => Promise<Result<T>>,
    ): Promise<Result<T>> => {
      const bridge = readVoiceBridge();
      const companion = bridgeRef.current;
      const current = latest.current;
      if (
        bridge === null ||
        companion === null ||
        current === null ||
        current.connectionId === null
      )
        return { ok: false, error: makeError('not-ready', false) };
      const target = current.connectionId;
      if (settleTarget(latest.current, target) === 'stale')
        return { ok: false, error: makeError('stale-owner', false) };
      const result = await call(bridge, target);
      if ((await settle(companion, target)) === 'stale')
        return { ok: false, error: makeError('stale-owner', false) };
      return result;
    },
    [settle],
  );

  const speechWrite = useCallback(
    async <T>(
      call: (bridge: DesktopSpeechBridge, connectionId: string) => Promise<Result<T>>,
    ): Promise<Result<T>> => {
      const bridge = readSpeechBridge();
      const companion = bridgeRef.current;
      const current = latest.current;
      if (
        bridge === null ||
        companion === null ||
        current === null ||
        current.connectionId === null
      )
        return { ok: false, error: makeError('not-ready', false) };
      const target = current.connectionId;
      if (settleTarget(latest.current, target) === 'stale')
        return { ok: false, error: makeError('stale-owner', false) };
      const result = await call(bridge, target);
      if ((await settle(companion, target)) === 'stale')
        return { ok: false, error: makeError('stale-owner', false) };
      return result;
    },
    [settle],
  );

  const saveVoiceSettings = useCallback(
    (command: VoiceSettingsCommand) =>
      voiceWrite((bridge, connectionId) => bridge.saveVoiceSettings({ connectionId, command })),
    [voiceWrite],
  );
  const saveAsrProvider = useCallback(
    (command: VoiceProviderCommand) =>
      voiceWrite((bridge, connectionId) => bridge.saveAsrProvider({ connectionId, command })),
    [voiceWrite],
  );
  const readAsrCatalog = useCallback(
    (input: { providerRef: string; bindingId: string }) =>
      voiceWrite((bridge, connectionId) => bridge.readAsrCatalog({ connectionId, ...input })),
    [voiceWrite],
  );
  const setVoiceEnabled = useCallback(
    (enabled: boolean) =>
      voiceWrite((bridge, connectionId) => bridge.setVoiceEnabled({ connectionId, enabled })),
    [voiceWrite],
  );
  const testAsrConnection = useCallback(
    (input: VoiceConnectionTest) =>
      voiceWrite((bridge, connectionId) => bridge.testAsrConnection({ connectionId, ...input })),
    [voiceWrite],
  );
  const readSpeech = useCallback(
    () => speechWrite((bridge, connectionId) => bridge.readSpeech({ connectionId })),
    [speechWrite],
  );
  const saveTtsProvider = useCallback(
    (command: SpeechProviderCommand) =>
      speechWrite((bridge, connectionId) => bridge.saveTtsProvider({ connectionId, command })),
    [speechWrite],
  );
  const readTtsCatalog = useCallback(
    (input: { providerRef: string; bindingId: string }) =>
      speechWrite((bridge, connectionId) => bridge.readTtsCatalog({ connectionId, ...input })),
    [speechWrite],
  );
  const setSpeechEnabled = useCallback(
    (enabled: boolean) =>
      speechWrite((bridge, connectionId) => bridge.setSpeechEnabled({ connectionId, enabled })),
    [speechWrite],
  );
  const testTtsConnection = useCallback(
    (input: VoiceConnectionTest) =>
      speechWrite((bridge, connectionId) => bridge.testTtsConnection({ connectionId, ...input })),
    [speechWrite],
  );
  const onVoiceChanged = useCallback(
    (listener: () => void): (() => void) => readVoiceBridge()?.onChanged(listener) ?? (() => {}),
    [],
  );
  const onSpeechChanged = useCallback(
    (listener: () => void): (() => void) => readSpeechBridge()?.onChanged(listener) ?? (() => {}),
    [],
  );

  const refresh = useCallback(() => void read(true), [read]);
  const clearNotice = useCallback(() => setNotice(null), []);

  return {
    available: bridgeRef.current !== null,
    state,
    loading,
    readError,
    notice,
    refresh,
    connect,
    start,
    reconnect,
    disconnect,
    send,
    stopTask,
    stopForeground,
    openWeb,
    readProfile,
    readMemory,
    saveProfile,
    upsertFact,
    forgetFact,
    readTask,
    saveArtifact,
    saveMaterial,
    readMagpieCatalog,
    saveModel,
    testModel,
    completeAgentSetup,
    completeLocalVoiceSetup,
    recordPetInteraction,
    uploadMaterial,
    updateAgentPolicy,
    pickWorkspaceDirectory,
    useDefaultWorkspace,
    decideAgentApproval,
    answerAgentPrompt,
    readSkills,
    rescanSkills,
    toggleSkill,
    openUserSkillsDirectory,
    fetchModels,
    writeModelCredential,
    readImageCatalog,
    readVoice,
    saveVoiceSettings,
    saveAsrProvider,
    readAsrCatalog,
    readSpeech,
    saveTtsProvider,
    readTtsCatalog,
    setVoiceEnabled,
    setSpeechEnabled,
    testAsrConnection,
    testTtsConnection,
    onVoiceChanged,
    onSpeechChanged,
    clearNotice,
  };
}
