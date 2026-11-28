/**
 * 桌宠窗口的 React 根组件。
 *
 * 三条数据来源，各自职责不重叠，也不互相冒充：
 * - window.pet（PetPrototypeBridge）：窗口本身的状态、穿透与拖拽。
 * - window.petApplication（ApplicationBridge）：同一份 profile（名字/形态/配色/大小/
 *   减少动画/允许拖动）与宿主给的可操作提示 ApplicationDialog。
 * - window.petDemo（DemoBridge）：录音与回复的真实阶段，直到 Core 桥接完成前都保留。
 * 没读到快照时沿用窗口原型自己的状态，不伪造真实内容。
 *
 * 交互约束（对应 qa/M0-06-bridge.md）：
 * - 窗口默认鼠标穿透，只有指针落在角色实际绘制的形状、真实按钮或提示的真实矩形上
 *   才 setInteraction(true)。角色的外接矩形（更别说含气泡的容器）里有大量透明角，
 *   不能拿来当命中区。
 * - 角色按住拖动：按下 beginDrag()，松开 endDrag()；坐标完全由主进程读取，渲染器不传。
 * - 拖拽用 pointer capture，并在 pointerup/pointercancel/lostpointercapture/blur/
 *   Escape/超时六条路径上都释放，避免窗口卡在拖拽态。
 * - 空白区域、指针离开、失焦、Esc 立即恢复穿透；拖拽超时只结束拖拽，
 *   hover 意图由最后一次真实指针位置决定，不再由主进程定时清空。
 *
 * hover 意图的缓存（HoverTracker）必须与主进程的权威快照保持一致：
 * 主进程可能在失焦/隐藏/故障时单方面释放交互，此时本地不能继续声称“可交互”，
 * 否则再也不会重新上报，窗口要么永久挡住下层，要么永久点不动。因此：
 * - 拖拽结束先用最近一次指针位置重算意图，再 endDrag（主进程据此决定穿透）；
 * - 每次权威快照都做一次对账，发现分叉立即自愈（只清缓存或主动释放，不重复加锁）；
 * - 提示出现/消失、角色换尺寸时同样重算一次，静止的指针也能覆盖到新矩形。
 *
 * 触碰记录：只有真的做完一个物理动作才向宿主记一条事件（戳/摸/拖动完成），
 * 判断依据是主进程给的 bounds 是否真的变过与按住时长；证据不足就什么都不记。
 * 表情（脸红）只在它真的画到屏幕之后才回报一次：时间线见 expression.ts，
 * 隐藏窗口不回报，旧的计时也不能替新的一次记事件。
 */
import { PET_PREFERENCE_DEFAULTS, type PetBounds, type PetSnapshot } from '@pet/contracts';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { PetAvatar } from './PetAvatar.js';
import { PetBubble } from './PetBubble.js';
import { PetComposer } from './PetComposer.js';
import { PetMenu } from './PetMenu.js';
import { PetTools } from './PetTools.js';
import { ReplyMaterials } from './ReplyMaterials.js';
import { SharedSpeechPlaybackMount } from '../speech-output/shared-playback-owner.js';
import { usePetSpeechStatus } from './use-pet-speech.js';
import { useConsoleVoice, type ConsoleVoice } from '../console/use-console-voice.js';
import { bubbleLifetime } from './bubble-lifetime.js';
import { invitationAllowed } from './bubble-invitation.js';
import { useBubblePresence, useReducedMotion } from './use-bubble-motion.js';
import { petPresentationStyle, usePetSettings } from './use-pet-settings.js';
import { PET_COPY } from './copy.js';
import {
  PetDragController,
  type DragEndReason,
  type PointerCaptureTarget,
} from './drag-controller.js';
import {
  avatarHitShapes,
  isPointInHitShapes,
  toHitRect,
  type HitShape,
  type PetFigure,
  type PointLike,
} from './hit-regions.js';
import { ExpressionTimeline, type PetExpression } from './expression.js';
import { classifyGesture, type PetGesture } from './pet-gesture.js';
import { readBridge, usePetBridge } from './use-pet-bridge.js';
import { newCommandId } from '../shared/commands.js';
import { useCompanion } from '../shared/use-companion.js';
import { useDeploymentChoice } from '../shared/use-deployment-choice.js';
import { useQQSetup } from '../shared/use-qq-setup.js';
import { pluginSectionKey, usePluginSettings } from '../shared/use-plugin-settings.js';
import { PetPluginSettings, type PetPluginPanel } from './PetPluginSettings.js';
import { usePluginInvitation } from './use-plugin-invitation.js';
import { MagpieModelPicker } from '../shared/MagpieModelPicker.js';
import { FirstRunForm } from './FirstRunForm.js';
import { VoiceSetupPanel, VoiceSetupStep } from './VoiceSetupStep.js';
import { useFirstRun } from './use-first-run.js';
import { useLocalPresentation } from '../shared/use-local-presentation.js';
import {
  clipBubbleText,
  connectionView,
  lastAssistant,
  petStateOf,
  sendBlockedReason,
} from '../shared/companion-state.js';

/** 拖拽兜底：与主进程看门狗一致，避免指针事件丢失后卡在拖拽态。 */
export { RENDERER_DRAG_TIMEOUT_MS } from './drag-controller.js';

function popoverHitShape(element: HTMLElement | null): HitShape | null {
  if (element === null || element.closest('[inert], [hidden]')) return null;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const radius = Number.parseFloat(getComputedStyle(element).borderTopLeftRadius);
  const scale = element.offsetWidth > 0 ? rect.width / element.offsetWidth : 1;
  const viewport = element.closest('.pet-root__content')?.getBoundingClientRect();
  return {
    kind: 'roundedRect',
    ...toHitRect(rect),
    radius: radius * scale,
    ...(viewport ? { clip: toHitRect(viewport) } : {}),
  };
}

/**
 * hover 意图缓存：记录“最近一次指针位置”和“上次上报的命中状态”。
 *
 * 去重是必要的（pointermove 与 mousemove 会重复到达），但去重键只能是
 * 本地缓存；一旦主进程单方面释放，就必须靠 resync/forget 把缓存拉回真实状态。
 */
export class HoverTracker {
  /**
   * 上次上报给主进程的命中状态（去重键），只在真正上报时更新。
   *
   * 它同时承担“主进程此刻是否还挡着”的近似：本地每上报一次，主进程就会
   * 跟着进入对应状态。因此 forget() 必须把它清掉，让下一次移动重新上报。
   */
  private reported = false;
  /**
   * 由最近一次真实指针位置推导出的命中结果；null 表示“不知道”
   * （从未收到指针、指针已离开窗口、或权威快照显示主进程已释放）。
   *
   * 与 reported 分开存放是必要的：forget() 把 reported 清成 false 只代表
   * “去重缓存作废”，绝不能拿来断言“指针此刻在命中区之外”——后者会驱动
   * 一次相反的 release 请求，把仍停在角色上的窗口放回穿透。
   */
  private derived: boolean | null = null;
  private point: PointLike | null = null;

  /** 上次上报给主进程的命中状态（拖拽中不随指针移动更新）。 */
  get interactive(): boolean {
    return this.reported;
  }

  /**
   * 按最后一次真实位置推导的命中结果；null 表示“没有依据”。
   *
   * 对账必须用它，而不是 interactive：后者只是去重缓存，可能是 false
   * 而指针其实还停在角色上（刚 forget / 刚从拖拽态恢复）。
   */
  get hit(): boolean | null {
    return this.derived;
  }

  get lastPoint(): PointLike | null {
    return this.point;
  }

  /** 只记录位置，不改变命中状态（拖拽中指针位置仍要更新，松手后才有依据）。 */
  track(point: PointLike): void {
    this.point = { x: point.x, y: point.y };
  }

  /** 记录一次指针移动；返回 true 表示命中状态变化、需要上报主进程。 */
  move(point: PointLike, shapes: readonly HitShape[]): boolean {
    this.track(point);
    return this.derive(isPointInHitShapes(point, shapes));
  }

  /** 指针离开窗口：必须回到穿透，并丢弃位置（否则松手后会用过期坐标重算）。 */
  leave(): boolean {
    this.point = null;
    this.derived = false;
    return this.apply(false);
  }

  /**
   * 用最近一次指针位置重算命中状态；返回 true 表示需要上报。
   *
   * 位置未知时只清去重缓存、不推导命中：宁可让下一次真实移动重新上报，
   * 也不能凭“没有位置”就断定指针在外面。
   */
  resync(shapes: readonly HitShape[]): boolean {
    const point = this.point;
    if (point === null) {
      this.derived = null;
      return false;
    }
    return this.derive(isPointInHitShapes(point, shapes));
  }

  /**
   * 权威快照显示主进程已经释放交互：清掉去重缓存并作废推导结果。
   *
   * 只清 reported 会让本地继续声称“可交互”，窗口再也点不动；
   * 顺手把 derived 也清掉，则避免用“缓存 false”冒充“指针在外面”。
   * 最后一次指针位置保留，下一次移动/松手仍能据它重算真实意图。
   */
  forget(): void {
    this.reported = false;
    this.derived = null;
  }

  private derive(next: boolean): boolean {
    this.derived = next;
    return this.apply(next);
  }

  private apply(next: boolean): boolean {
    if (next === this.reported) return false;
    this.reported = next;
    return true;
  }
}

export type HoverReconcile = 'none' | 'forget' | 'release';

/**
 * 权威快照与本地缓存对账。
 *
 * - 主进程说“已穿透”，本地却以为可交互：只清缓存（主进程已经放行，无需再发请求），
 *   下一次指针移动会重新上报 true。
 * - 主进程仍挡着，而本地缓存却说“已穿透”：**不能**据此释放。
 *   缓存 false 只说明“没上报过/已作废”，不说明指针真的在外面；
 *   只有按最后真实位置算出的 hit === false 才是释放依据。
 * - 拖拽中不干预：拖拽期间穿透由主进程统一在 stopDrag 处理。
 *
 * 已知边界（本次修复）：主进程的快照可能比本地事件旧。若先收到一条
 * clickThrough=true 的快照触发 forget，随后又收到它自己对 setInteraction(true)
 * 的回执（clickThrough=false），拿“缓存 false”去对账就会反手发一次 release，
 * 把仍停在命中区的窗口重新放回穿透。因此第三参数必须传 hit，而不是 interactive。
 */
export function reconcileHover(
  snapshot: Pick<PetSnapshot, 'clickThrough' | 'dragging'> | null,
  inside: boolean,
  hit: boolean | null = inside,
): HoverReconcile {
  if (snapshot === null || snapshot.dragging) return 'none';
  // 主进程已穿透：本地还声称可交互才需要清缓存（否则本来就一致）。
  if (snapshot.clickThrough) return inside ? 'forget' : 'none';
  // 主进程仍挡着：只有“最后真实位置确实不在命中区”才主动释放。
  // hit === true（指针还在角色上）或 null（位置未知）都不能释放——释放是
  // 一个会立刻改变窗口行为的外部请求，不能建立在“没有证据”之上。
  return hit === false ? 'release' : 'none';
}

export interface PetInteractionSessionOptions {
  beginDrag(): void;
  endDrag(): void;
  collectHitShapes(): HitShape[];
  setInteraction(interactive: boolean): void;
  onDraggingChange(active: boolean): void;
  /** 会话已被 cleanup/卸载：此时既不能 setState，也不能再申请交互。 */
  isUnmounting(): boolean;
  /** 覆盖拖拽超时，仅供测试。 */
  timeoutMs?: number;
}

/**
 * 一次交互会话的全部可变状态。
 *
 * 放在一个对象里，是为了让“创建 / 销毁”成为原子操作：React 每次重新
 * setup 都得到全新的一套，cleanup 后旧对象整体作废，不会出现
 * “控制器已 dispose、tracker 还在用”的半死状态。
 */
export interface PetInteractionSession {
  tracker: HoverTracker;
  isActive(): boolean;
  /** 最近一次结束原因；用于只在真正松手（pointerup）时记录触碰。 */
  endReason(): DragEndReason | null;
  begin(event: { button: number; pointerId: number }, target: PointerCaptureTarget | null): boolean;
  end(reason?: DragEndReason): void;
  cancel(reason: DragEndReason): void;
  /** 结束拖拽并让本会话永久失效；重复调用安全。 */
  dispose(): void;
}

/**
 * 创建一个可独立销毁的交互会话。
 *
 * 之所以是工厂而不是模块级单例：React StrictMode 会把 effect 跑成
 * setup → cleanup → setup。cleanup 必须 dispose，否则拖拽计时器和指针捕获
 * 会泄漏；而 dispose 之后的对象按契约不可再用，所以第二次 setup 必须能
 * 拿到一套全新的状态（控制器 + hover 缓存），否则拖拽会永久失灵。
 */
export function createPetInteractionSession(
  options: PetInteractionSessionOptions,
): PetInteractionSession {
  const tracker = new HoverTracker();
  let disposed = false;
  const controller = new PetDragController({
    bridge: {
      beginDrag: () => options.beginDrag(),
      endDrag: () => options.endDrag(),
    },
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    onActiveChange: (active) => {
      // dispose 也会走 active=false。卸载路径上不能再向主进程申请交互，
      // 否则窗口会在渲染器已经消失后仍被锁在非穿透态。
      if (!active && !options.isUnmounting()) {
        // 松手：先用最近一次指针位置重算真实 hover 意图，再让 PetDragController
        // 调用 endDrag。顺序不能反——主进程 stopDrag 只按 interactive 决定穿透，
        // 若此时意图还是旧值，光标停在角色上也会被判定为“已离开”而穿透。
        //
        // 这里必须“重述”意图而不是只在变化时上报：主进程可能已经单方面释放
        // （失焦/隐藏/故障），本地缓存却仍是 true，不重述就会永久点不动。
        tracker.resync(options.collectHitShapes());
        if (tracker.interactive) options.setInteraction(true);
      }
      if (!options.isUnmounting()) options.onDraggingChange(active);
    },
  });

  return {
    tracker,
    isActive: () => !disposed && controller.isActive(),
    endReason: () => controller.endReason(),
    begin: (event, target) => (disposed ? false : controller.begin(event, target)),
    end: (reason) => {
      if (!disposed) controller.end(reason);
    },
    cancel: (reason) => {
      if (!disposed) controller.cancel(reason);
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      controller.dispose();
    },
  };
}

/** 一次按压的证据：按下时刻、按下时的窗口边界、是否真的发起了拖拽。 */
export interface PressRecord {
  at: number;
  before: PetBounds | null;
  startedDrag: boolean;
  /** 已经看到过主进程确认 dragging=true，才可能判定“拖动完成”。 */
  sawDragging: boolean;
}

/**
 * 决定这次按压要不要向宿主记一条触碰事件（纯函数，便于单测）。
 *
 * 只在“主进程确认过这次真的在拖，且现在结束了”之后判定；
 * 没确认过就继续等，被 Esc/失焦打断则整条证据作废——那不是用户做完的一次拖动。
 */
export function gestureAfterDrag(
  press: PressRecord,
  snapshot: { dragging: boolean; bounds: PetBounds },
  now: number,
): { next: PressRecord | null; gesture: PetGesture | null } {
  if (snapshot.dragging) return { next: { ...press, sawDragging: true }, gesture: null };
  if (!press.sawDragging) return { next: press, gesture: null };
  return {
    next: null,
    gesture: classifyGesture({
      startedDrag: true,
      before: press.before,
      after: snapshot.bounds,
      heldMs: now - press.at,
    }),
  };
}

export interface PetAppProps {
  /** 测试注入；正常运行时从 window.pet 读取。 */
  bridge?: unknown;
  /** 测试注入；正常运行时从 window.petApplication 读取。 */
  application?: unknown;
}

/** 提示的存在会改变矩形集合，尺寸/形态也一样。 */
function geometryKey(figure: PetFigure, size: string): string {
  return figure + ':' + size;
}

/**
 * 首用最后一步可能刚保存语音。控制器的视图只在连接变化时重读，
 * 不在这里刷新一次，日常聊天就只有「语音设置」，没有麦克风。
 */
export function continueFirstRun(
  voice: Pick<ConsoleVoice, 'controller'>,
  onContinue: () => void,
): void {
  voice.controller.reload();
  onContinue();
}

export function PetApp({ bridge }: PetAppProps = {}): React.JSX.Element {
  const view = usePetBridge({
    bridge: bridge === undefined ? readBridge() : readBridge({ pet: bridge }),
    missingNotice: PET_COPY.bridgeMissing,
    failureNotice: PET_COPY.bridgeError,
    quitFailureNotice: PET_COPY.quitFailed,
  });
  const { setInteraction, beginDrag, endDrag, quit } = view;
  // 服务的状态与本地呈现各一个所有者：桌宠窗口只读它们，不自己连、不自己存。
  const companion = useCompanion();
  const voice = useConsoleVoice(companion);
  const presentation = useLocalPresentation();
  const [chatOpen, setChatOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // 语音补配：首用跳过后仍能从气泡回到同一份语音配置。
  const [voiceSetupOpen, setVoiceSetupOpen] = useState(false);
  const { bridge: pluginBridge, sections: pluginSections } = usePluginSettings();
  const qqSection = pluginSections?.find(
    (section) => section.bubble && section.view === 'qq-setup',
  );
  const qqKey = qqSection ? pluginSectionKey(qqSection) : null;
  const qq = useQQSetup(qqKey);
  const bubbleSections =
    pluginSections?.filter(
      (section) =>
        section.bubble && (section.view === 'schema' || (section === qqSection && qq.available)),
    ) ?? [];
  const [pluginPanel, setPluginPanel] = useState<PetPluginPanel | null>(null);
  const pluginFocusPending = useRef(false);
  const openPluginPanel = (panel: PetPluginPanel): void => {
    pluginFocusPending.current = true;
    setMenuOpen(false);
    setPluginPanel(panel);
  };
  const closePluginPanel = (): void => {
    pluginFocusPending.current = true;
    setPluginPanel(null);
  };
  const invitation = usePluginInvitation(bubbleSections, openPluginPanel);
  const panelAvailable =
    pluginPanel === 'list'
      ? bubbleSections.length > 0
      : bubbleSections.some((section) => pluginSectionKey(section) === pluginPanel);
  const visiblePluginPanel = !menuOpen && panelAvailable ? pluginPanel : null;
  const showFirstRun = visiblePluginPanel === null && !menuOpen;
  const [inviteAfterFirstRun, setInviteAfterFirstRun] = useState(false);
  const deployment = useDeploymentChoice();
  const firstRun = useFirstRun({
    companion,
    deployment,
    visible: showFirstRun,
    onContinue: () => continueFirstRun(voice, () => setInviteAfterFirstRun(true)),
  });
  const shownPrompt = showFirstRun ? firstRun : null;
  const pluginRef = useRef<HTMLElement>(null);
  const [menuNotice, setMenuNotice] = useState<string | null>(null);
  const [hovered, setHovered] = useState(false);
  const hoverExitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (hoverExitTimer.current !== null) clearTimeout(hoverExitTimer.current);
    },
    [],
  );
  const [focused, setFocused] = useState(false);
  const [sending, setSending] = useState(false);
  const [stoppingForeground, setStoppingForeground] = useState(false);
  const sendBusy = useRef(false);
  const stopBusy = useRef(false);
  /** 结果未知的那一次：内容不变的重试复用同一个 commandId，避免重复提交。 */
  const uncertainSend = useRef<{ text: string; commandId: string } | null>(null);
  const menuCommandBusy = useRef(false);
  const settings = usePetSettings();
  const speech = usePetSpeechStatus();
  const [stoppingSpeech, setStoppingSpeech] = useState(false);
  const speechStopBusy = useRef(false);

  // 同一份本机记录描述的就是桌面上这一只；没读到就沿用窗口原型自带的形态。
  const profile = presentation.snapshot?.preferences ?? null;
  const figure: PetFigure = profile?.figure ?? 'minimal';
  const palette = profile?.palette ?? 'morning';
  const size = profile?.size ?? 'normal';
  const reducedMotion = useReducedMotion(profile?.reducedMotion ?? false);
  const chatPresence = useBubblePresence(chatOpen, reducedMotion);
  const draggable = profile?.draggable ?? true;
  const serviceState = companion.state;
  const agentName = serviceState?.snapshot?.agent.name ?? null;
  const petName = agentName;
  const toolsVisible = hovered || focused || chatOpen || menuOpen;
  const connection = serviceState === null ? null : connectionView(serviceState);
  const state = serviceState === null ? view.state : petStateOf(serviceState);
  const reply = lastAssistant(serviceState?.snapshot?.messages ?? []);
  const notice =
    menuNotice ??
    companion.readError ??
    // 部署方式没读到时要让人看见，而不是让插件邀请顶上首用问题。
    (deployment.mode === null ? deployment.error : null) ??
    presentation.error ??
    (serviceState !== null && serviceState.error !== null
      ? `连接问题：${connection?.label ?? ''}`
      : null) ??
    view.notice;
  const saidBubble = profile?.saidBubble ?? PET_PREFERENCE_DEFAULTS.saidBubble;
  const [closedBubble, setClosedBubble] = useState<string | null>(null);
  const message = notice ?? (saidBubble && reply !== null ? clipBubbleText(reply.text) : null);
  const messageKey =
    message === null ? null : notice !== null ? `error:${notice}` : `reply:${reply?.id}:${message}`;
  const showMessage = messageKey !== null && messageKey !== closedBubble;
  const visibleInvitation = invitationAllowed({
    firstRun: showFirstRun && shownPrompt === null,
    // 部署方式还没答（或没读到）时，插件邀请不能顶替首次引导的问题。
    deploymentReady:
      !deployment.loading &&
      deployment.saving === null &&
      !deployment.pendingLocalModel &&
      !deployment.pendingLocalVoice &&
      (deployment.mode === 'local' || deployment.mode === 'remote'),
    afterFirstRun: inviteAfterFirstRun,
    saidBubble,
    showMessage,
    chatting: chatPresence.present,
    speaking: speech.stoppable,
    state,
  })
    ? invitation
    : null;
  const bubbleText = visibleInvitation?.text ?? (showMessage ? message : null);
  // 附件只挂在**这一条回复**的气泡上：出错提示、插件邀请都不带附件，也不从正文猜文件名。
  // key 用回复 id + 连接代次：换一条回复或换一个连接就整块重挂，上一份的「已保存/失败」不会落到新回复上。
  const replyKey = `${reply?.id ?? ''}:${serviceState?.connectionId ?? ''}`;
  // showMessage 一起参与判断：气泡收起后 text 变 null，附件若还挂着就会把气泡顶回来。
  const replyDocument =
    showMessage && notice === null && reply?.content?.kind === 'text-document'
      ? reply.content.material
      : null;
  const replyMaterials = showMessage && notice === null ? (reply?.materials ?? []) : [];
  const replyAttachable = replyDocument !== null || replyMaterials.length > 0;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const toolsRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const avatarRef = useRef<SVGSVGElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const nextInvitationKey = inviteAfterFirstRun ? visibleInvitation?.key : undefined;
  useLayoutEffect(() => {
    if (nextInvitationKey !== undefined && document.hasFocus()) {
      bubbleRef.current?.querySelector<HTMLButtonElement>('.pet-bubble__action')?.focus();
    }
  }, [nextInvitationKey]);
  const pressRef = useRef<PressRecord | null>(null);
  const unmounting = useRef(false);
  const [dragging, setDragging] = useState(false);
  // 短时表情与 window 状态正交：状态说它在做什么，表情说刚刚真的发生了什么。
  const [expression, setExpression] = useState<PetExpression>('neutral');
  const expressionTimeline = useRef<ExpressionTimeline | null>(null);

  /** 收集当前窗口内真实可交互的形状：角色绘制面 + 提示矩形 + 面板矩形。 */
  const composing = chatOpen;
  const collectHitShapes = useCallback((): HitShape[] => {
    const shapes: HitShape[] = [];
    const avatar = avatarRef.current;
    if (avatar !== null) {
      const rect = avatar.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) shapes.push(...avatarHitShapes(rect, figure));
    }
    const panel = popoverHitShape(
      panelRef.current?.querySelector<HTMLElement>('.pet-menu') ?? null,
    );
    if (panel) shapes.push(panel);
    const composer = popoverHitShape(
      composerRef.current?.querySelector<HTMLElement>('.pet-composer') ?? null,
    );
    if (composer !== null) shapes.push(composer);
    // Circular tools use their painted circles; their labels and transparent gaps stay click-through.
    toolsRef.current?.querySelectorAll('[data-pet-circle]').forEach((button) => {
      const rect = button.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0)
        shapes.push({
          kind: 'ellipse',
          cx: rect.left + rect.width / 2,
          cy: rect.top + rect.height / 2,
          rx: rect.width / 2,
          ry: rect.height / 2,
        });
    });
    const bubble = popoverHitShape(bubbleRef.current);
    if (bubble) shapes.push(bubble);
    const pluginPanel = popoverHitShape(pluginRef.current);
    if (pluginPanel) shapes.push(pluginPanel);
    return shapes;
  }, [figure]);

  // 桥方法每帧都可能变化，用 ref 固定，避免拖拽控制器被反复重建。
  const bridgeMethods = useRef({ beginDrag, endDrag });
  bridgeMethods.current = { beginDrag, endDrag };

  /**
   * 会话工厂：每次调用都得到一套全新的控制器 + hover 缓存。
   *
   * 不能放进 useMemo —— StrictMode 下 cleanup 会 dispose，而复用同一个
   * 已 dispose 的控制器会让后续拖拽永久失灵。
   */
  const createSession = useCallback(
    (): PetInteractionSession =>
      createPetInteractionSession({
        beginDrag: () => bridgeMethods.current.beginDrag(),
        endDrag: () => bridgeMethods.current.endDrag(),
        collectHitShapes,
        setInteraction,
        onDraggingChange: setDragging,
        isUnmounting: () => unmounting.current,
      }),
    [collectHitShapes, setInteraction],
  );

  const sessionRef = useRef<PetInteractionSession | null>(null);
  const resyncHitShapes = useCallback((): void => {
    const session = sessionRef.current;
    if (session && !session.isActive() && session.tracker.resync(collectHitShapes()))
      setInteraction(session.tracker.interactive);
  }, [collectHitShapes, setInteraction]);

  useEffect(() => {
    if (menuOpen)
      panelRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [menuOpen]);

  /**
   * 会话的创建/销毁与 effect 生命周期严格绑定。
   *
   * - setup 里新建：StrictMode 的第二次 setup 拿到的是全新会话，拖拽照常可用；
   * - cleanup 里先置 unmounting 再 dispose：dispose 会同步回调 active=false，
   *   那一步不能再申请交互或 setState（React 会警告/泄漏）；
   * - dispose 之后立刻清空引用：残留事件读不到会话就空转，不会半开一次拖拽。
   */
  useEffect(() => {
    // StrictMode 会 setup → cleanup → setup：第二次 setup 必须复位这个标记，
    // 否则第一次 cleanup 把它永久置 true，后续所有回调都被当成“已卸载”。
    unmounting.current = false;
    const session = createSession();
    sessionRef.current = session;
    return () => {
      unmounting.current = true;
      if (sessionRef.current === session) sessionRef.current = null;
      session.dispose();
      // 卸载前那次没判定完的按压不再补记：窗口都没了，事件也无从核实。
      pressRef.current = null;
    };
  }, [createSession]);

  /**
   * 短时表情的时序：戳一下之后脸红，两帧之后才向宿主回报一次。
   *
   * 只建一份，StrictMode 的 cleanup 会整份作废；第二次 setup 拿到新的。
   * 拆成独立对象是为了让“只回报一次、隐藏窗口不回报、旧计时不得收回新表情”
   * 这三条能在没有浏览器的环境里直接测（见 expression.test.ts）。
   */
  useEffect(() => {
    const timeline = new ExpressionTimeline({
      onApply: setExpression,
      // 物理反应留在本地：它不改服务里的任何记录，也不写本机历史。
      onVisible: () => undefined,
      isVisible: () => typeof document !== 'undefined' && document.visibilityState === 'visible',
    });
    expressionTimeline.current = timeline;
    return () => {
      expressionTimeline.current = null;
      timeline.dispose();
    };
  }, []);

  /**
   * 与主进程的权威快照对账，避免“没有事件就永久挡/透”。
   *
   * 主进程会在失焦、隐藏、看门狗、渲染故障时单方面释放交互；若渲染器继续
   * 认为“可交互”，它的移动去重会永远跳过上报，窗口就再也点不动。
   * 反过来，主进程仍挡着而指针已不在命中区时，也要主动释放，不能一直挡住下层。
   */
  useEffect(() => {
    const session = sessionRef.current;
    if (session === null) return;
    const tracker = session.tracker;
    // 第三个参数是“按最后真实位置推导的命中”，不是去重缓存：缓存 false
    // 可能只是刚被 forget 清掉，拿它当“指针在外面”会发出相反的 release。
    const action = reconcileHover(view.snapshot, tracker.interactive, tracker.hit);
    if (action === 'forget') {
      tracker.forget();
    } else if (action === 'release') {
      tracker.forget();
      setInteraction(false);
    }
  }, [view.snapshot, setInteraction]);

  /**
   * 触碰只有本地表情：共享组合里没有本地互动记录，也不往服务里发一条假消息。
   * 判定依据仍是真实证据（位移与按住时长），只是结论不再写成一条记录。
   */
  const recordGesture = useCallback((gesture: PetGesture | null): void => {
    if (gesture === 'poke') expressionTimeline.current?.blush();
  }, []);

  /**
   * 拖拽路径的判定入口：等主进程的权威快照。
   *
   * beginDrag 的回执里 dragging=true，endDrag 的回执里才是最终 bounds；
   * 中间可能先到一条“还没开始拖”的快照，所以必须见过 dragging=true 才判定，
   * 否则一次快速点击会被误记成“没拖动”，真的拖动却一条都不记。
   */
  useEffect(() => {
    const press = pressRef.current;
    const snapshot = view.snapshot;
    if (press === null || !press.startedDrag || snapshot === null) return;
    const outcome = gestureAfterDrag(press, snapshot, Date.now());
    pressRef.current = outcome.next;
    if (outcome.gesture === null) return;
    // 被 Esc / 失焦 / 超时打断的拖拽不是“完成的一次拖动”，不记。
    if (sessionRef.current?.endReason() !== 'pointerup') return;
    recordGesture(outcome.gesture);
  }, [view.snapshot, recordGesture]);

  /**
   * 命中几何变了就重述一次意图：提示出现/消失、换形态或换尺寸时，
   * 指针可能一动不动，但它的命中结果已经不一样了。
   */
  const geometry =
    geometryKey(figure, size) +
    `:${composing}:${chatPresence.present}:${toolsVisible}:${menuOpen}:${visiblePluginPanel ?? ''}:${bubbleText ?? ''}:${visibleInvitation?.key ?? ''}` +
    `:${shownPrompt?.key ?? ''}:${shownPrompt?.form != null}:${shownPrompt?.model?.connectionId ?? ''}` +
    // 连接状态与待确认条目也会改变面板高度：它们变了必须重算命中区。
    `:${serviceState?.phase ?? 'none'}:${serviceState?.pending.length ?? 0}:` +
    (serviceState?.snapshot?.tasks.map((task) => task.id + ':' + task.status).join(',') ?? '');
  useEffect(resyncHitShapes, [geometry, resyncHitShapes]);

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(resyncHitShapes);
    if (avatarRef.current) observer.observe(avatarRef.current);
    window.addEventListener('scroll', resyncHitShapes, true);
    rootRef.current
      ?.querySelectorAll('[data-pet-surface]')
      .forEach((element) => observer.observe(element));
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', resyncHitShapes, true);
    };
  }, [geometry, resyncHitShapes]);

  /** 指针在窗口内移动时上报命中状态；离开窗口一律恢复穿透。 */
  useEffect(() => {
    // 窗口在穿透态下仍会转发鼠标消息（forward: true），
    // 因此 pointermove 与 mousemove 都可能到达，重复上报由状态比对吸收。
    const handleMove = (event: { clientX: number; clientY: number }): void => {
      // 会话可能已经 dispose（StrictMode 的 cleanup 或卸载）：读不到就空转，
      // 绝不能在失效的控制器上重新开始一次拖拽。
      const session = sessionRef.current;
      if (session === null) return;
      const point = { x: event.clientX, y: event.clientY };
      const tracker = session.tracker;
      // 拖拽中只记录位置：此时不能切换穿透（会丢输入），松手后要用它重算意图。
      if (session.isActive()) {
        tracker.track(point);
        return;
      }
      const shapes = collectHitShapes();
      if (isPointInHitShapes(point, shapes)) {
        if (hoverExitTimer.current !== null) clearTimeout(hoverExitTimer.current);
        hoverExitTimer.current = null;
        setHovered(true);
      } else if (hoverExitTimer.current === null) {
        // Keep side tools visible while crossing the transparent gap, without claiming a hit there.
        hoverExitTimer.current = setTimeout(() => {
          setHovered(false);
          hoverExitTimer.current = null;
        }, 180);
      }
      if (tracker.move(point, shapes)) {
        setInteraction(tracker.interactive);
      }
    };

    const handleLeave = (): void => {
      if (hoverExitTimer.current !== null) clearTimeout(hoverExitTimer.current);
      hoverExitTimer.current = null;
      setHovered(false);
      const session = sessionRef.current;
      if (session === null) return;
      if (session.tracker.leave()) setInteraction(false);
    };

    const finishPress = (completed: boolean): void => {
      const press = pressRef.current;
      if (press === null) return;
      // 没发起拖拽的按压（不允许拖动，或 beginDrag 失败）：松手就是全部证据。
      if (!press.startedDrag) {
        pressRef.current = null;
        if (completed)
          recordGesture(
            classifyGesture({
              startedDrag: false,
              before: null,
              after: null,
              heldMs: Date.now() - press.at,
            }),
          );
        return;
      }
      // 发起过拖拽的交给权威快照判定；被打断时整条证据作废。
      if (!completed) pressRef.current = null;
    };

    const handlePointerUp = (): void => {
      const session = sessionRef.current;
      if (session === null) return;
      if (session.isActive()) {
        session.end('pointerup');
        return;
      }
      finishPress(true);
    };
    const handlePointerCancel = (): void => {
      sessionRef.current?.cancel('pointercancel');
      finishPress(false);
    };
    const handleLostCapture = (): void => {
      sessionRef.current?.cancel('lostpointercapture');
      finishPress(false);
    };
    const handleBlur = (): void => {
      // 先清 hover 意图再结束拖拽：失焦时主进程已经释放交互，若反过来先
      // cancel（会按指针位置重述 true），窗口会被短暂重新锁回非穿透态。
      handleLeave();
      setFocused(false);
      setMenuOpen(false);
      // 窗口失焦必须同时结束渲染器侧拖拽状态，否则松手后仍在拖拽态。
      sessionRef.current?.cancel('blur');
      finishPress(false);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('pointerleave', handleLeave);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerCancel);
    window.addEventListener('lostpointercapture', handleLostCapture);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('pointerleave', handleLeave);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerCancel);
      window.removeEventListener('lostpointercapture', handleLostCapture);
      window.removeEventListener('blur', handleBlur);
    };
  }, [collectHitShapes, setInteraction, recordGesture]);

  /** 焦点不在提示里时，Esc 取消拖拽或退出交互，不拦截其他应用的按键。 */
  useEffect(() => {
    const handleKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      const session = sessionRef.current;
      if (session === null) return;
      if (session.isActive()) {
        session.cancel('escape');
        pressRef.current = null;
        return;
      }
      // Esc 落在提示的控件里时不退出交互：那会把用户正在用的按钮和输入框
      // 放回穿透态，等于用一个没有取消语义的键把这次操作打断。
      const active = typeof document === 'undefined' ? null : document.activeElement;
      setChatOpen(false);
      setMenuOpen(false);
      setPluginPanel(null);
      setFocused(false);
      setHovered(false);
      (active as HTMLElement | null)?.blur?.();
      if (!session.tracker.interactive) return;
      session.tracker.forget();
      setInteraction(false);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [setInteraction]);

  const handleAvatarPointerDown = useCallback(
    (event: React.PointerEvent<SVGSVGElement>): void => {
      if (event.button !== 0) return;
      const session = sessionRef.current;
      // 会话已 dispose（StrictMode 的 cleanup 或卸载）时不再接受新的拖拽。
      if (session === null) return;
      // 只在实际画出来的角色形状上开始拖拽，透明角不吞事件。
      const point = { x: event.clientX, y: event.clientY };
      const shapes = collectHitShapes();
      if (!isPointInHitShapes(point, shapes)) return;
      // 确认命中后才阻止默认行为，避免误伤透明区域的下层交互。
      const target = event.currentTarget;
      // 按下前先把真实 hover 意图重述给主进程：若上一次权威快照已经释放交互
      // （失焦/隐藏/故障），这里必须先重新关闭穿透，否则 beginDrag 之后
      // 指针事件仍然到不了渲染器，拖拽会半途失效。setInteraction(true) 是幂等的。
      session.tracker.track(point);
      session.tracker.resync(shapes);
      setInteraction(session.tracker.interactive);
      pressRef.current = {
        at: Date.now(),
        before: view.snapshot?.bounds ?? null,
        startedDrag: false,
        sawDragging: false,
      };
      if (!draggable) return;
      event.preventDefault();
      const started = session.begin(
        { button: event.button, pointerId: event.pointerId },
        typeof target.setPointerCapture === 'function' ? target : null,
      );
      if (started && pressRef.current !== null)
        pressRef.current = { ...pressRef.current, startedDrag: true };
    },
    [collectHitShapes, setInteraction, draggable, view.snapshot],
  );

  /** 元素级兜底：即使 window 上收不到，系统抢走捕获时也结束拖拽。 */
  const handleLostPointerCapture = useCallback((): void => {
    sessionRef.current?.cancel('lostpointercapture');
  }, []);

  /** 菜单里的开关只写本机呈现：失败要说原因，不静默留在旧值上。 */
  const runMenuCommand = (run: () => Promise<boolean>): void => {
    if (menuCommandBusy.current) return;
    menuCommandBusy.current = true;
    setMenuNotice(null);
    void run()
      .then((ok) => {
        if (!unmounting.current && !ok) setMenuNotice('操作未完成，本机设置没有写入。');
      })
      .catch(() => {
        if (!unmounting.current) setMenuNotice('操作未完成，请稍后重试。');
      })
      .finally(() => {
        menuCommandBusy.current = false;
      });
  };

  const openChat = (): void => {
    if (chatOpen) pluginFocusPending.current = true;
    setPluginPanel(null);
    setMenuOpen(false);
    setChatOpen(true);
  };
  const restoreAvatarFocus = (): void => {
    avatarRef.current?.focus();
  };
  const restorePluginFocus = useCallback((): void => {
    if (chatOpen) composerRef.current?.querySelector('textarea')?.focus();
    else avatarRef.current?.focus();
  }, [chatOpen]);
  useLayoutEffect(() => {
    if (!pluginFocusPending.current) return;
    pluginFocusPending.current = false;
    if (visiblePluginPanel === null) restorePluginFocus();
    else if (!pluginRef.current?.contains(document.activeElement)) pluginRef.current?.focus();
  }, [visiblePluginPanel, menuOpen, restorePluginFocus]);
  useEffect(() => {
    if (pluginPanel === null || panelAvailable) return;
    setPluginPanel(null);
    if (!menuOpen && document.activeElement === document.body) restorePluginFocus();
  }, [pluginPanel, panelAvailable, menuOpen, restorePluginFocus]);
  const closeChat = (): void => {
    setChatOpen(false);
    restoreAvatarFocus();
  };
  const handleQuit = useCallback((): void => {
    quit();
  }, [quit]);

  /** 发送一句话：只有服务受理才清草稿；未知/被拒都留原文，重试复用同一 commandId。 */
  const send = useCallback(
    async (text: string): Promise<boolean> => {
      if (sendBusy.current || text.trim() === '') return false;
      sendBusy.current = true;
      setSending(true);
      try {
        const previous = uncertainSend.current;
        const commandId =
          previous !== null && previous.text === text ? previous.commandId : newCommandId();
        const result = await companion.send(commandId, text.trim());
        if (result.outcome === 'accepted') {
          uncertainSend.current = null;
        } else if (result.outcome === 'uncertain') {
          uncertainSend.current = { text, commandId };
        } else if (result.outcome === 'failed' && result.error !== null) {
          setMenuNotice(PET_COPY.sendFailed + result.error);
        }
        return result.outcome === 'accepted';
      } finally {
        sendBusy.current = false;
        setSending(false);
      }
    },
    [companion],
  );

  /** 停止这次回应：只打断当前前台生成，不发任务停止，也不取消后台工作。 */
  const stopForeground = useCallback(async (): Promise<void> => {
    if (stopBusy.current) return;
    stopBusy.current = true;
    setStoppingForeground(true);
    try {
      const result = await companion.stopForeground();
      if (result.outcome === 'failed' && result.error !== null)
        setMenuNotice(PET_COPY.stopFailed + result.error);
    } finally {
      stopBusy.current = false;
      setStoppingForeground(false);
    }
  }, [companion]);

  const blockedReason =
    serviceState === null ? '正在读取连接状态…' : sendBlockedReason(serviceState);
  const disconnected =
    serviceState !== null && serviceState.phase !== 'live' && serviceState.phase !== 'connecting';
  const canCompose =
    companion.available &&
    serviceState !== null &&
    serviceState.phase === 'live' &&
    blockedReason === null;
  const canStopForeground =
    serviceState !== null &&
    serviceState.phase === 'live' &&
    serviceState.snapshot?.agent.status === 'busy';

  const canRetryRead = companion.available && companion.readError !== null;

  return (
    <div
      ref={rootRef}
      className="pet-root"
      style={petPresentationStyle(
        settings.theme,
        profile?.bubbleFontSize ?? PET_PREFERENCE_DEFAULTS.bubbleFontSize,
        profile?.glow ?? PET_PREFERENCE_DEFAULTS.glow,
      )}
      data-appearance={settings.theme?.appearance ?? 'light'}
      onPointerDownCapture={(event) => {
        if (menuOpen && !panelRef.current?.contains(event.target as Node)) setMenuOpen(false);
      }}
      onFocusCapture={() => {
        setFocused(true);
        setInteraction(true);
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
      onAnimationEnd={resyncHitShapes}
      onTransitionEnd={resyncHitShapes}
      data-testid="pet-stage"
      data-dragging={dragging ? 'true' : 'false'}
      data-state={state}
      data-figure={figure}
      data-palette={palette}
      data-size={size}
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
      data-connection={serviceState?.phase ?? 'none'}
    >
      <SharedSpeechPlaybackMount />
      <div className="pet-root__avatar">
        <PetAvatar
          state={state}
          expression={expression}
          figure={figure}
          name={petName}
          svgRef={avatarRef}
          onPointerDown={handleAvatarPointerDown}
          onLostPointerCapture={handleLostPointerCapture}
          onDoubleClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            if (
              (profile?.doubleClickTyping ?? PET_PREFERENCE_DEFAULTS.doubleClickTyping) &&
              isPointInHitShapes(
                { x: event.clientX, y: event.clientY },
                avatarHitShapes(rect, figure),
              )
            )
              openChat();
          }}
          onContextMenu={(event) => {
            if (
              !isPointInHitShapes(
                { x: event.clientX, y: event.clientY },
                avatarHitShapes(event.currentTarget.getBoundingClientRect(), figure),
              )
            )
              return;
            event.preventDefault();
            setMenuOpen(true);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              openChat();
            }
            if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
              event.preventDefault();
              setMenuOpen(true);
            }
          }}
        />
        {toolsVisible ? (
          <PetTools
            register={toolsRef}
            hover={profile?.hover ?? PET_PREFERENCE_DEFAULTS.hover}
            chatOpen={chatOpen}
            canChat={companion.available}
            onChat={() => {
              if (chatOpen) closeChat();
              else openChat();
            }}
          />
        ) : null}
      </div>
      <div className="pet-root__content" id="pet-chat-surface">
        <PetPluginSettings
          panel={visiblePluginPanel}
          sections={bubbleSections}
          bridge={pluginBridge ?? null}
          qq={qq}
          qqKey={qqKey}
          register={pluginRef}
          onOpen={openPluginPanel}
          onClose={closePluginPanel}
        />
        {shownPrompt !== null ? (
          <PetBubble
            key={shownPrompt.key}
            state={shownPrompt.tone === 'error' ? 'error' : 'idle'}
            text={shownPrompt.text}
            lifetimeMs={null}
            reducedMotion={reducedMotion}
            choices={shownPrompt.choices}
            choicesError={shownPrompt.error}
            closable={shownPrompt.dismissible}
            composer={
              shownPrompt.form !== null ? (
                <FirstRunForm form={shownPrompt.form} onGeometryChange={resyncHitShapes} />
              ) : shownPrompt.voice !== null ? (
                <VoiceSetupStep
                  key={`voice-setup-${shownPrompt.key}`}
                  companion={companion}
                  onContinue={shownPrompt.voice.onContinue}
                  onSkip={shownPrompt.voice.onSkip}
                />
              ) : shownPrompt.model !== null ? (
                <MagpieModelPicker
                  key={shownPrompt.model.connectionId}
                  companion={companion}
                  onContinue={shownPrompt.model.complete}
                  onSwitchRemote={shownPrompt.model.switchRemote}
                />
              ) : null
            }
            onGeometryChange={resyncHitShapes}
            onDismiss={() => {
              shownPrompt.dismiss();
              restorePluginFocus();
            }}
            register={(element) => {
              bubbleRef.current = element;
            }}
          />
        ) : visiblePluginPanel === null && bubbleText !== null ? (
          <PetBubble
            key={visibleInvitation?.key ?? messageKey}
            state={visibleInvitation !== null ? 'idle' : notice !== null ? 'error' : state}
            text={bubbleText}
            reveal={visibleInvitation === null && notice === null}
            speed={profile?.bubbleSpeed ?? PET_PREFERENCE_DEFAULTS.bubbleSpeed}
            reducedMotion={reducedMotion}
            onGeometryChange={resyncHitShapes}
            composer={
              visibleInvitation === null && replyAttachable ? (
                <ReplyMaterials
                  key={replyKey}
                  materials={replyMaterials}
                  document={replyDocument}
                  save={companion.saveMaterial}
                  onGeometryChange={resyncHitShapes}
                />
              ) : null
            }
            onDismiss={() => {
              if (visibleInvitation !== null) {
                visibleInvitation.dismiss();
                setInviteAfterFirstRun(false);
              }
              restorePluginFocus();
            }}
            {...(visibleInvitation === null
              ? {
                  // 有附件时不自动收起：保存按钮得留到用户自己关掉。
                  lifetimeMs: replyAttachable
                    ? null
                    : bubbleLifetime(
                        bubbleText,
                        profile?.bubbleSpeed ?? PET_PREFERENCE_DEFAULTS.bubbleSpeed,
                      ),
                  onExit: () => setClosedBubble(messageKey),
                }
              : {
                  lifetimeMs: null,
                  action: {
                    label: visibleInvitation.actionLabel,
                    opening: false,
                    error: null,
                    onActivate: () => {
                      visibleInvitation.open();
                      setInviteAfterFirstRun(false);
                    },
                  },
                })}
            register={(element) => {
              bubbleRef.current = element;
            }}
          />
        ) : null}
        {chatPresence.present ? (
          <div
            className="pet-root__compose"
            ref={composerRef}
            hidden={visiblePluginPanel !== null}
            data-closing={chatPresence.closing}
            inert={chatPresence.closing}
            aria-hidden={chatPresence.closing}
            data-pet-surface
          >
            <div hidden={voiceSetupOpen}>
              <PetComposer
                canSend={canCompose}
                sending={sending}
                blockedReason={blockedReason}
                disconnected={disconnected}
                onSend={send}
                onClose={closeChat}
                voice={
                  voice.available && voice.controller.view?.feature.source === 'ready'
                    ? voice.controller
                    : null
                }
                {...(voice.available && voice.connectionId !== null
                  ? { onSetupVoice: () => setVoiceSetupOpen(true) }
                  : {})}
              />
            </div>
            {voiceSetupOpen ? (
              <VoiceSetupPanel
                companion={companion}
                onDone={() => {
                  setVoiceSetupOpen(false);
                  voice.controller.reload();
                }}
              />
            ) : null}
          </div>
        ) : null}
      </div>

      {menuOpen ? (
        <div className="pet-root__panel" ref={panelRef} data-pet-surface>
          <PetMenu
            name={petName}
            connectionLabel={connection?.label ?? null}
            chatOpen={chatOpen}
            chatDisabled={!companion.available}
            {...(bubbleSections.length > 0
              ? { onPluginSettings: () => openPluginPanel('list') }
              : {})}
            onChat={openChat}
            {...(profile === null || settings.theme === null
              ? {}
              : {
                  appearance: settings.theme.appearance,
                  onToggleAppearance: () =>
                    runMenuCommand(async () => {
                      const result = await window.petPresentation!.setAppearance({
                        appearance: settings.theme!.appearance === 'dark' ? 'light' : 'dark',
                      });
                      return result.ok;
                    }),
                  soundEnabled: profile.soundEnabled,
                  onToggleSound: () =>
                    runMenuCommand(() =>
                      presentation.save({ soundEnabled: !profile.soundEnabled }),
                    ),
                })}
            soundPending={presentation.saving}
            canStop={canStopForeground}
            stopping={stoppingForeground}
            onStop={() => void stopForeground()}
            canStopSpeech={speech.stoppable}
            stoppingSpeech={stoppingSpeech}
            onStopSpeech={() => {
              if (speechStopBusy.current) return;
              speechStopBusy.current = true;
              setStoppingSpeech(true);
              void speech.stop().finally(() => {
                speechStopBusy.current = false;
                if (!unmounting.current) setStoppingSpeech(false);
              });
            }}
            quitDisabled={!view.available}
            onQuit={handleQuit}
            onClose={() => {
              setMenuOpen(false);
              restoreAvatarFocus();
            }}
          />

          {canRetryRead ? (
            <button
              type="button"
              className="pet-menu__button pet-root__retry"
              data-testid="pet-reload"
              onClick={companion.refresh}
              disabled={companion.loading}
              title="再向主进程读一次连接状态"
            >
              {companion.loading ? PET_COPY.app.reloading : PET_COPY.app.reload}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
