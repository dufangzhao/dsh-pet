/**
 * 桌宠窗口的 React 根组件。
 *
 * 数据来源各自职责不重叠，也不互相冒充：
 * - window.pet（PetPrototypeBridge）：窗口本身的状态、穿透与拖拽。
 * - window.petCompanion：Agent 连接与对话快照；window.petVoice 与
 *   window.petSharedSpeech 是同一套语音读写与播放通道。
 * - window.petPresentation：桌宠明暗与配色的唯一来源。
 * 没读到快照时沿用窗口原型自己的状态，不伪造真实内容。
 *
 * 交互约束：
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
import {
  agentPresetToDials,
  extractAvatarPromptVocab,
  stripAvatarScriptTags,
  PET_PREFERENCE_DEFAULTS,
  type AgentPermissionPreset,
  type AgentPermissionPolicyUpdateCommand,
  type AgentPermissionPolicyView,
  type PetBounds,
  type PetGazeVector,
  type PetSnapshot,
} from '@pet/contracts';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { AvatarStage, isPuppetRenderable, type AvatarElement } from './AvatarStage.js';
import { PetActivityStrip, activeBackgroundTask, activeToolActivity } from './PetActivityStrip.js';
import { PetApprovalCard } from './PetApprovalCard.js';
import { FirstRunModelStep } from './FirstRunModelStep.js';
import { FirstRunWorkspaceStep } from './FirstRunWorkspaceStep.js';
import { PetPromptCard } from './PetPromptCard.js';
import { PetBubble } from './PetBubble.js';
import { PetComposer } from './PetComposer.js';
import { PetMenu, type PetMenuProps, type PetMenuWorkspace } from './PetMenu.js';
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
import { basenameOf } from './first-run.js';
import { openPetSettings } from './open-settings.js';
import { useNow } from './use-now.js';
import {
  PetDragController,
  type DragEndReason,
  type PointerCaptureTarget,
} from './drag-controller.js';
import {
  avatarHitZones,
  hitZoneOf,
  isPointInHitShapes,
  toHitRect,
  type HitShape,
  type PetFigure,
  type PointLike,
} from './hit-regions.js';
import { EXPRESSION_VISIBLE_MS, ExpressionTimeline, type PetExpression } from './expression.js';
import { classifyGesture, type PetGesture } from './pet-gesture.js';
import { PetInteractionReporter } from './pet-interaction.js';
import { readBridge, usePetBridge, type PetBridgeView } from './use-pet-bridge.js';
import { useAvatars } from '../shared/use-avatars.js';
import {
  actionActive,
  resetDizzyGesture,
  stepDizzy,
  REST_DIZZY,
  type ActiveAction,
} from './avatar-physics.js';
import {
  consumeAction,
  parsePlayback,
  runPlayback,
  shouldPlay,
  type ScriptPlaybackController,
} from './avatar-script-player.js';
import { avatarMirrored } from './SpriteAvatar.js';
import {
  RoamController,
  effectiveRoamState,
  restingState,
  roamDecision,
  type RoamContext,
  type RoamMode,
} from './roam-controller.js';
import { newCommandId } from '../shared/commands.js';
import {
  activeModelLabel,
  activeModelSupportsImages,
  agentPolicyIsRisky,
} from '../shared/agent-labels.js';
import { useAttachments } from '../shared/use-attachments.js';
import { useCompanion } from '../shared/use-companion.js';
import { useDeploymentChoice } from '../shared/use-deployment-choice.js';
import { useQQSetup } from '../shared/use-qq-setup.js';
import { pluginSectionKey, usePluginSettings } from '../shared/use-plugin-settings.js';
import { PetPluginSettings, type PetPluginPanel } from './PetPluginSettings.js';
import { usePluginInvitation } from './use-plugin-invitation.js';
import { FirstRunForm } from './FirstRunForm.js';
import { VoiceSetupStep } from './VoiceSetupStep.js';
import { useFirstRun } from './use-first-run.js';
import { useLocalPresentation } from '../shared/use-local-presentation.js';
import {
  agentAttention,
  clipBubbleText,
  connectionView,
  errorText,
  companionTargetKey,
  lastAssistant,
  petStateOf,
  sameMessageAttempt,
  type UncertainMessageAttempt,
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
  /** 每次拖拽开始或结束都会递增，用来让拖拽前暂存的光标轮询采样失效。 */
  dragEpoch(): number;
  /** 最近一次结束原因；用于只在真正松手（pointerup）时记录触碰。 */
  endReason(): DragEndReason | null;
  begin(event: { button: number; pointerId: number }, target: PointerCaptureTarget | null): boolean;
  end(reason?: DragEndReason): void;
  cancel(reason: DragEndReason): void;
  /** 主进程已经结束这次拖拽：本地同步收尾，但不回发 endDrag。 */
  endByHost(): void;
  /** 结束拖拽并让本会话永久失效；重复调用安全。 */
  dispose(): void;
}

/**
 * 原生鼠标事件之后多久内不再采信主进程的光标轮询。
 *
 * 轮询是兜底通道（窗口穿透时也能拿到光标位置），但它天然比原生事件晚一拍。
 * 120ms 覆盖一两个轮询周期的排队延迟，又短到不会让兜底失效。
 */
export const NATIVE_POINTER_GRACE_MS = 120;

export interface CursorHoverOptions {
  onCursor: PetBridgeView['onCursor'];
  readSession: () => PetInteractionSession | null;
  move: (point: PointLike) => void;
  leave: () => void;
  /** 原生鼠标管线还剩多少宽限期；<= 0 表示轮询重新是权威通道。 */
  nativeRemainingMs: () => number;
  /** 最近一次原生鼠标事件的时刻，用来判断宽限期内有没有更新的原生意图。 */
  lastNativeAt: () => number;
}

/**
 * 全屏光标回退与 DOM 共用命中路径；拖拽捕获期间由 DOM 独占指针。
 *
 * 宽限期内轮询采样已经过期：直接采信会把刚命中的角色用上一拍的 null 或旧坐标
 * 打回穿透态。但宽限期里的采样也不能一律丢掉——全屏应用吞掉原生事件后，用户
 * 把光标移上角色并停住，主进程只会发来**一次**有效命中，丢掉它角色就永远点不动。
 * 所以非空坐标先暂存，等原生管线沉寂（宽限期到点且期间没有更新的原生事件）后补送；
 * `null` 则只在宽限期外才当作离开。
 */
export function subscribeCursorHover(options: CursorHoverOptions): () => void {
  const { onCursor, readSession, move, leave, nativeRemainingMs, lastNativeAt } = options;
  /** 宽限期内收到、还没到点补送的那一次命中。 */
  let pending: { point: PointLike; at: number; dragEpoch: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearPending = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    pending = null;
  };

  const flush = (): void => {
    timer = null;
    const sample = pending;
    pending = null;
    if (sample === null) return;
    const session = readSession();
    // 拖拽捕获期间 DOM 独占指针，轮询采样一律不采信。
    if (session === null || session.isActive()) return;
    // 暂存之后如果发起并结束过一次拖拽，拖拽前的旧坐标已经过时，绝不补送。
    if (session.dragEpoch() !== sample.dragEpoch) return;
    // 宽限期内又来了原生事件：原生管线自己接管了，这条旧采样作废。
    if (lastNativeAt() > sample.at) return;
    // 原生事件已经沉寂：这条轮询是唯一最新的信号，补送它。
    move(sample.point);
  };

  const unsubscribe = onCursor((point) => {
    const session = readSession();
    const capturing = session === null || session.isActive();
    if (point === null) {
      clearPending();
      // 宽限期内的 null 是上一拍的事实，不能覆盖刚命中的原生位置。
      if (capturing || nativeRemainingMs() > 0) return;
      leave();
      return;
    }
    if (session === null || session.isActive()) return;
    const remaining = nativeRemainingMs();
    if (remaining <= 0) {
      clearPending();
      move(point);
      return;
    }
    // 收到新采样就替换并重排：只保留最新那一次，不攒一串过期坐标。
    clearPending();
    pending = { point, at: performance.now(), dragEpoch: session.dragEpoch() };
    timer = setTimeout(flush, remaining);
  });

  return () => {
    clearPending();
    unsubscribe();
  };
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
  let epoch = 0;
  /** 正在走“主进程已收尾”这条路径：此时不能再替主进程重述交互意图。 */
  let hostEnding = false;
  const controller = new PetDragController({
    bridge: {
      beginDrag: () => options.beginDrag(),
      endDrag: () => options.endDrag(),
    },
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    onActiveChange: (active) => {
      epoch += 1;
      // dispose 也会走 active=false。卸载路径上不能再向主进程申请交互，
      // 否则窗口会在渲染器已经消失后仍被锁在非穿透态。
      if (!active && !options.isUnmounting() && !hostEnding) {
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
    dragEpoch: () => epoch,
    endReason: () => controller.endReason(),
    begin: (event, target) => (disposed ? false : controller.begin(event, target)),
    end: (reason) => {
      if (!disposed) controller.end(reason);
    },
    cancel: (reason) => {
      if (!disposed) controller.cancel(reason);
    },
    endByHost: () => {
      if (disposed || !controller.isActive()) return;
      hostEnding = true;
      try {
        controller.endByHost();
      } finally {
        hostEnding = false;
      }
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
  releasedAt?: number;
  before: PetBounds | null;
  startedDrag: boolean;
  /** 松手前最后一条权威位置，排除松手后由重力改变的位置。 */
  dragBounds: PetBounds | null;
  /**
   * 松手那一刻的权威边界。
   *
   * 主进程 `endDrag()` 会先补采最终光标位移，再同步发出 `dragging: false` 的释放快照，
   * 所以首次释放快照里的 bounds 就是精确松手坐标。它必须被钉住：后续下落帧的
   * snapshot.bounds 还会继续变，拿它去分类就会把最后一段位移当成没发生。
   */
  releaseBounds?: PetBounds | null;
  /** 按下时落在哪个分区：摸头还是戳身体。没有分区信息时为 null。 */
  zone?: 'head' | 'body' | null;
}

/**
 * 决定这次按压要不要向宿主记一条触碰事件（纯函数，便于单测）。
 *
 * 只在“主进程确认过这次真的在拖，且现在结束了”之后判定；
 * 没确认过就继续等，被 Esc/失焦打断则整条证据作废——那不是用户做完的一次拖动。
 *
 * 松手分类用的是**松手快照**的边界，不是前一条 `dragging: true` 的节流快照：
 * 主进程在 `endDrag()` 里补采的那 10 DIP 也属于这次拖动。
 */
export function gestureAfterDrag(
  press: PressRecord,
  snapshot: Pick<PetSnapshot, 'dragging' | 'bounds' | 'locomotion'>,
  now: number,
): { next: PressRecord | null; gesture: PetGesture | null; zone: 'head' | 'body' | null } {
  const zone = press.zone ?? null;
  if (snapshot.dragging)
    return { next: { ...press, dragBounds: snapshot.bounds }, gesture: null, zone };
  if (press.dragBounds === null) return { next: press, gesture: null, zone };
  // 首次释放快照的 bounds 就是主进程补采后的精确松手坐标，后续帧不再覆写。
  const finalBounds = press.releaseBounds ?? snapshot.bounds;
  const gesture = classifyGesture({
    startedDrag: true,
    before: press.before,
    after: finalBounds,
    heldMs: (press.releasedAt ?? now) - press.at,
  });
  // 原地松手若刚好触发短暂回落，等触地帧提交后再显示这次点击的表情。
  // 这段等待期间 snapshot.bounds 会继续下移，所以松手坐标必须先钉住。
  if (snapshot.locomotion === 'falling' && gesture !== 'drag')
    return { next: { ...press, releaseBounds: finalBounds }, gesture: null, zone };
  return { next: null, gesture, zone };
}

export interface DragSnapshotContext {
  readPress(): PressRecord | null;
  writePress(next: PressRecord | null): void;
  readSession(): PetInteractionSession | null;
  recordGesture(gesture: PetGesture, zone: 'head' | 'body' | null): void;
  /** 拖动完成：松手坐标，以及松手时是否还在空中下落。 */
  recordDrag?(input: { readonly x: number; readonly y: number; readonly falling: boolean }): void;
  now?: () => number;
}

/**
 * 同步逐帧处理主进程权威快照的拖拽收尾与手势判定。
 *
 * 必须挂在 `bridge.onSnapshot` 的同步订阅上，而不是 React `useEffect([view.snapshot])`：
 * 主进程 `stopDrag()` 在松手且需要贴地校正时会连续发送两帧（松手位置 + 贴地位置），
 * React 19 自动批处理会把两帧合并成一次渲染，导致 `useEffect` 跳过松手帧、吞掉最后
 * 一段拖拽位移。同步逐帧推进保证松手帧先被判定，贴地帧不会覆写它。
 */
export function processDragSnapshot(
  snapshot: Pick<PetSnapshot, 'dragging' | 'bounds' | 'locomotion'>,
  ctx: DragSnapshotContext,
): void {
  const press = ctx.readPress();
  if (press === null || !press.startedDrag) return;
  const session = ctx.readSession();
  if (session !== null && session.isActive()) {
    if (snapshot.dragging) {
      ctx.writePress({ ...press, dragBounds: snapshot.bounds });
      return;
    }
    // 只有主进程确认过 dragging=true 之后的 false 才是“主进程替我们结束了拖拽”。
    if (press.dragBounds !== null) {
      session.endByHost();
      ctx.writePress(null);
    }
    return;
  }
  const outcome = gestureAfterDrag(press, snapshot, (ctx.now ?? Date.now)());
  ctx.writePress(outcome.next);
  if (outcome.gesture === null) return;
  // 被 Esc / 失焦 / 超时打断的拖拽不是“完成的一次拖动”，不记。
  if (session?.endReason() !== 'pointerup') return;
  if (outcome.gesture === 'drag') {
    // 松手坐标就是这次拖动结束的位置；还在空中下落时由调用方等落地再报。
    const finalBounds = press.releaseBounds ?? snapshot.bounds;
    ctx.recordDrag?.({
      x: finalBounds.x,
      y: finalBounds.y,
      falling: snapshot.locomotion === 'falling',
    });
    return;
  }
  ctx.recordGesture(outcome.gesture, outcome.zone);
}

export interface PetAppProps {
  /** 测试注入；正常运行时从 window.pet 读取。 */
  bridge?: unknown;
}

export interface WorkspaceMenuFacts {
  readonly remote: boolean;
  /** 连接可用：只有这时远端工作区设置才打得到。 */
  readonly live: boolean;
  readonly hasPolicy: boolean;
  readonly workspaceRoot: string | null;
  readonly changing: boolean;
}

/**
 * 菜单里的工作区行。
 *
 * 远端目录由服务端管理，换不了本机目录，但「查看远端工作区设置」仍要能点；
 * 只有断线或还没读到策略才在这里禁用；切换中由菜单按 changing 禁用。
 */
export function workspaceMenu(facts: WorkspaceMenuFacts): PetMenuWorkspace {
  const { remote, live, hasPolicy, workspaceRoot, changing } = facts;
  const base = {
    name: workspaceRoot === null ? (remote ? '远端工作区' : null) : basenameOf(workspaceRoot),
    path: workspaceRoot,
    changing,
  };
  if (!remote) return live ? base : { ...base, disabledReason: '连接断开时不能更换工作区' };
  if (!live) return { ...base, disabledReason: '连接断开时不能查看远端工作区设置。' };
  if (!hasPolicy) return { ...base, disabledReason: '还没读到远端工作区状态。' };
  return { ...base, actionLabel: '查看远端工作区设置' };
}

/**
 * 菜单里选一档权限时提交的命令。
 *
 * 网络策略不属于三档预设：换执行范围与审批强度时保持用户原来的选择；
 * `expectedRevision` 用读到策略那一刻的版本，不在提交前再猜一个。
 */
export function presetPolicyCommand(
  policy: Pick<AgentPermissionPolicyView, 'revision' | 'networkPolicy'>,
  preset: AgentPermissionPreset,
  confirmFullAccess = false,
): Omit<AgentPermissionPolicyUpdateCommand, 'workspaceRoot'> {
  return {
    ...agentPresetToDials(preset),
    networkPolicy: policy.networkPolicy,
    expectedRevision: policy.revision,
    ...(confirmFullAccess ? { confirmFullAccess: true } : {}),
  };
}

/**
 * 输入框该不该收起。
 *
 * 点输入框外面或窗口失焦都收起；但聊天入口按钮那一下自己会切换输入框，
 * 系统文件选择框造成的短暂失焦也不是「用户点了别处」。
 */
export function composerDismisses(input: {
  readonly source: 'press' | 'blur';
  readonly insideComposer?: boolean;
  readonly chatEntry?: boolean;
  readonly filePickerOpen?: boolean;
}): boolean {
  if (input.source === 'blur') return input.filePickerOpen !== true;
  return input.insideComposer !== true && input.chatEntry !== true;
}

/** 聊天入口按钮：先关再开只会闪一下，这一下不算「点别处」。 */
function isChatEntry(target: Element | null): boolean {
  if (target === null || typeof target.closest !== 'function') return false;
  return target.closest('[data-testid="pet-chat"], [data-testid="pet-tool-chat"]') !== null;
}

/** 提示的存在会改变矩形集合，尺寸/形态也一样。 */
function geometryKey(figure: PetFigure, size: string): string {
  return figure + ':' + size;
}

/**
 * 角色上的键盘快捷键。
 *
 * 这两条只取决于按了什么键，与悬停快捷按钮选了几颗无关：
 * 用户把 6 颗按钮全部取消后，Shift+F10 / 菜单键仍然必须能打开菜单，
 * 否则角色就变成一块既点不出菜单、也进不去设置的死图。
 */
export function avatarKeyAction(event: {
  key: string;
  shiftKey?: boolean;
}): 'chat' | 'menu' | null {
  if (event.key === 'ContextMenu') return 'menu';
  if (event.key === 'F10' && event.shiftKey === true) return 'menu';
  if (event.key === 'Enter') return 'chat';
  return null;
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
  const {
    setInteraction,
    onCursor,
    onGaze,
    onSnapshot,
    beginDrag,
    endDrag,
    walkTo,
    stopWalk,
    quit,
  } = view;
  const gazeRef = useRef<PetGazeVector | null>(null);
  useEffect(
    () =>
      onGaze((gaze) => {
        gazeRef.current = gaze;
      }),
    [onGaze],
  );
  // 服务的状态与本地呈现各一个所有者：桌宠窗口只读它们，不自己连、不自己存。
  const companion = useCompanion();
  const voice = useConsoleVoice(companion);
  const presentation = useLocalPresentation();
  const avatars = useAvatars();
  const [chatOpen, setChatOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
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
  // 待审批/待答复属于 P2/P3：插件面板（P4）必须让位，不能和卡片抢同一个槽。
  const agentSlotBusy =
    (companion.state?.snapshot?.pendingApprovals?.length ?? 0) > 0 ||
    (companion.state?.snapshot?.pendingPrompts?.length ?? 0) > 0;
  const [inviteAfterFirstRun, setInviteAfterFirstRun] = useState(false);
  const deployment = useDeploymentChoice();
  const firstRun = useFirstRun({
    companion,
    deployment,
    visible: !menuOpen,
    onContinue: () => continueFirstRun(voice, () => setInviteAfterFirstRun(true)),
  });
  // P1 首次引导优先于 P4 插件面板：插件面板只能在没有未完成引导时占槽。
  const firstRunPrompt = firstRun.prompt;
  const firstRunActive = firstRunPrompt !== null;
  const visiblePluginPanel =
    !menuOpen && !firstRunActive && panelAvailable && !agentSlotBusy ? pluginPanel : null;
  const shownPrompt = !menuOpen && visiblePluginPanel === null ? firstRunPrompt : null;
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
  const uncertainSend = useRef<UncertainMessageAttempt | null>(null);
  const menuCommandBusy = useRef(false);
  const [policyBusy, setPolicyBusy] = useState(false);
  const policyInFlight = useRef(false);
  const settings = usePetSettings();
  const speech = usePetSpeechStatus();
  const [stoppingSpeech, setStoppingSpeech] = useState(false);
  const speechStopBusy = useRef(false);

  // 同一份本机记录描述的就是桌面上这一只；没读到就沿用窗口原型自带的形态。
  const profile = presentation.snapshot?.preferences ?? null;
  const figure: PetFigure = profile?.figure ?? 'minimal';
  // 形象包是形态的唯一来源：自定义包被删掉时 resolve 会退回内置包，桌面不会空掉。
  const activePack = avatars.resolve(figure);
  const palette = profile?.palette ?? 'morning';
  const size = profile?.size ?? 'normal';
  const reducedMotion = useReducedMotion(profile?.reducedMotion ?? false);
  const roamMode: RoamMode = profile?.roam ?? PET_PREFERENCE_DEFAULTS.roam;
  const quickActions = profile?.hover ?? PET_PREFERENCE_DEFAULTS.hover;
  const chatPresence = useBubblePresence(chatOpen, reducedMotion);
  const draggable = profile?.draggable ?? true;
  const serviceState = companion.state;
  // --- Agent 原语与输入框增强的投影：全部只读快照/桥，不在界面里造状态 ---
  const snapshot = serviceState?.snapshot ?? null;
  const pendingApprovals = snapshot?.pendingApprovals ?? [];
  const pendingPrompts = snapshot?.pendingPrompts ?? [];
  const activeActivity = activeToolActivity(snapshot?.toolActivity);
  const backgroundTask = activeBackgroundTask(snapshot?.tasks);
  const agentPolicy = snapshot?.agentPolicy ?? null;
  const modelView = snapshot?.model;
  const remoteAgent = serviceState?.mode === 'remote';
  const agentLive = serviceState?.phase === 'live';
  const connectionId = serviceState?.connectionId ?? null;
  const targetKey = companionTargetKey(serviceState);
  const policyTarget = useRef({ connectionId, targetKey, agentLive, agentPolicy });
  useLayoutEffect(() => {
    policyTarget.current = { connectionId, targetKey, agentLive, agentPolicy };
  }, [connectionId, targetKey, agentLive, agentPolicy]);
  const attention = agentAttention(serviceState);
  /**
   * 物理互动上报：只连上 Agent 时才发。
   *
   * 每次手势都是独立 commandId；同类 600ms 内只报一条，避免连续摸头刷屏。
   * 上报走旁路，失败不改变本机表情与动作。
   */
  const interactionSend = useRef(companion.recordPetInteraction);
  const interactionReport = useRef<PetInteractionReporter | null>(null);
  if (interactionReport.current === null) {
    interactionReport.current = new PetInteractionReporter({
      sink: {
        send: (command) => interactionSend.current(command),
      },
    });
  }
  useLayoutEffect(() => {
    interactionSend.current = companion.recordPetInteraction;
    interactionReport.current?.syncConnection(connectionId, agentLive);
  }, [companion.recordPetInteraction, connectionId, agentLive]);
  const latestSnapshot = useRef<PetSnapshot | null>(null);
  /** 系统文件选择框是否开着：那段时间窗口会失焦，输入框不能被误关。 */
  const filePickerOpen = useRef(false);
  const onFilePickerStateChange = useCallback((open: boolean): void => {
    filePickerOpen.current = open;
  }, []);
  const [skillHint, setSkillHint] = useState<string | null>(null);
  const [deciding, setDeciding] = useState(false);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [agentNote, setAgentNote] = useState<string | null>(null);
  const [stoppingActivity, setStoppingActivity] = useState(false);
  const [changingWorkspace, setChangingWorkspace] = useState(false);
  const now = useNow(
    pendingApprovals.length > 0 ||
      pendingPrompts.length > 0 ||
      activeActivity !== null ||
      backgroundTask !== null,
  );
  const attachments = useAttachments(companion, {
    connectionId,
    supportsImages: activeModelSupportsImages(modelView),
    modelLabel: activeModelLabel(modelView),
  });
  const agentHeadId = pendingApprovals[0]?.approvalId ?? pendingPrompts[0]?.promptId ?? null;
  useEffect(() => {
    // 换了一条连接：上一条连接选中的技能不再成立。
    setSkillHint(null);
    setAgentError(null);
    setAgentNote(null);
  }, [connectionId]);
  useEffect(() => {
    // 队首换了：上一条的失败/取消提示不能落到下一条上。
    setAgentError(null);
    setAgentNote(null);
  }, [agentHeadId]);
  const agentName = serviceState?.snapshot?.agent.name ?? null;
  const petName = agentName;
  const toolsVisible = hovered || focused || chatOpen || menuOpen;
  const connection = serviceState === null ? null : connectionView(serviceState);
  const state = serviceState === null ? view.state : petStateOf(serviceState);
  const lastReply = lastAssistant(snapshot?.messages ?? []);
  const [previousBaseline, setReplyBaseline] = useState<{
    connectionId: string;
    targetKey: string;
    replyId: string | null;
  } | null>(null);
  let baseline = previousBaseline;
  if (baseline !== null && baseline.connectionId !== connectionId) baseline = null;
  // 首份快照是历史记录。渲染时就立下基线，避免气泡先闪一帧再收起。
  if (connectionId !== null && targetKey !== null && baseline?.targetKey !== targetKey) {
    baseline = { connectionId, targetKey, replyId: lastReply?.id ?? null };
  }
  if (baseline !== previousBaseline) setReplyBaseline(baseline);
  const reply = baseline === null || baseline.replyId === lastReply?.id ? null : lastReply;
  const replyKey = reply === null ? null : `${targetKey}:${reply.id}`;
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
  /** 剧本还在演（动作/走动没走完）：闲逛不能插队，形象也还归剧本。 */
  const [scriptPlaying, setScriptPlaying] = useState(false);
  // 气泡只说正文：动作/表情标记由剧本播放器消费，裸标签不显示。
  const replyPlain =
    reply === null ? null : stripAvatarScriptTags(reply.text, activePack?.manifest.vocab);
  // 首尾空白不显示，但锚点 offset 是按未裁剪的正文算的：记下被去掉的前缀长度，
  // 揭示进度换算回同一域，表情才不会整体提前几个字。
  const revealShift = replyPlain === null ? 0 : replyPlain.length - replyPlain.trimStart().length;
  const replyText = replyPlain === null ? null : replyPlain.trim() || null;
  const message = notice ?? (saidBubble && replyText !== null ? clipBubbleText(replyText) : null);
  const messageKey =
    message === null ? null : notice !== null ? `error:${notice}` : `reply:${replyKey}:${message}`;
  const showMessage = messageKey !== null && messageKey !== closedBubble;
  const visibleInvitation = invitationAllowed({
    firstRun: !firstRunActive && !menuOpen,
    // 部署方式还没答（或没读到）时，插件邀请不能顶替首次引导的问题。
    deploymentReady:
      !deployment.loading &&
      deployment.saving === null &&
      !deployment.pendingLocalModel &&
      !deployment.pendingLocalWorkspace &&
      !deployment.pendingLocalVoice &&
      !deployment.pendingRemoteModel &&
      !deployment.pendingRemoteWorkspace &&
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
  // 气泡里真的显示着这条回复（不是邀请、不是错误提示，也没被用户收起）。
  const bubbleVisible = showMessage && notice === null && visibleInvitation === null;
  const speaking = speech.stoppable;
  // 回复结束之后（气泡收起、朗读停下）状态回到 idle：服务里那条历史助手消息
  // 还在，但"正在回复"已经不是现在的事。桌宠要能重新闲逛，形象也要回到待机帧。
  const roamState = effectiveRoamState({ state, bubbleVisible, speaking, scriptPlaying });
  const avatarState = restingState(state, bubbleVisible, speaking);
  // 气泡真的在逐字揭示这条回复时才等它：邀请/错误提示不走打字机，也没有剧本锚点。
  // 长回复被 clipBubbleText 截断也照等——可见范围内的锚点仍按真实揭示进度触发，
  // 省略号之后的尾部锚点由 revealLimit 在揭示到末尾时统一收口，一个都不丢。
  const revealDrivesScript = bubbleVisible && !reducedMotion;
  // 气泡最多揭示到 message 的长度（截断时末尾是省略号，trim 掉的尾部也不再出现）。
  // 换成锚点域（补回 trim 掉的前缀）后，这就是"整段已显示完"的那一点。
  const revealLimit = revealDrivesScript && message !== null ? revealShift + message.length : null;
  // 开播那一刻的取值；之后气泡收起不重跑整套拍，只把剩下的锚点放行。
  const revealRef = useRef(revealDrivesScript);
  revealRef.current = revealDrivesScript;
  const revealLimitRef = useRef(revealLimit);
  revealLimitRef.current = revealLimit;
  // 附件只挂在**这一条回复**的气泡上：出错提示、插件邀请都不带附件，也不从正文猜文件名。
  // key 用回复 id + 连接代次：换一条回复或换一个连接就整块重挂，上一份的「已保存/失败」不会落到新回复上。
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
  const avatarRef = useRef<AvatarElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const activityRef = useRef<HTMLDivElement | null>(null);
  const nextInvitationKey = inviteAfterFirstRun ? visibleInvitation?.key : undefined;
  useLayoutEffect(() => {
    if (nextInvitationKey !== undefined && document.hasFocus()) {
      bubbleRef.current?.querySelector<HTMLButtonElement>('.pet-bubble__action')?.focus();
    }
  }, [nextInvitationKey]);
  const pressRef = useRef<PressRecord | null>(null);
  const unmounting = useRef(false);
  /**
   * 最近一次真实 DOM 鼠标事件（pointermove / mousemove / pointerleave）的时刻。
   *
   * 主进程的光标轮询是兜底通道：窗口穿透时仍能拿到光标，但它天然晚一拍。
   * 原生事件刚更新过时，轮询采样可能还停在上一个位置甚至是 null，
   * 采信它会把刚刚命中角色的窗口用旧值打回穿透态。
   */
  const lastNativePointerAtRef = useRef(-Infinity);
  const [dragging, setDragging] = useState(false);
  // 短时表情与 window 状态正交：状态说它在做什么，表情说刚刚真的发生了什么。
  const [expression, setExpression] = useState<PetExpression>('neutral');
  const expressionTimeline = useRef<ExpressionTimeline | null>(null);
  // 正在播的动作：程序化动作叠在姿态上，带 clip 的动作还会改写选片。
  const [action, setAction] = useState<ActiveAction | null>(null);
  const dizzy = useRef(REST_DIZZY);
  // 剧本播放的取消/揭示句柄与"这条回复已经播过"的键。
  const playback = useRef<ScriptPlaybackController | null>(null);
  const playedReply = useRef<string | null>(null);
  const roamRef = useRef<RoamController | null>(null);
  // 区分“自主闲逛发起的走动”与“剧本/外部命令发起的走动”，避免 mode=off 或 replying 误杀【向左走】。
  const roamOwned = useRef(false);
  // 走动/悬停/菜单这些交互状态给闲逛控制器读；用 ref 免得每次重建控制器。
  const roamContext = useRef<RoamContext>({
    mode: roamMode,
    state: null,
    dragging: false,
    hovered: false,
    menuOpen: false,
    composing: false,
    firstRun: false,
    reducedMotion: false,
    attention: false,
    walking: false,
  });

  /**
   * 按形象包里的完整声明演一个动作；包没有这个动作就什么都不做。
   *
   * 表情、位移、片走同一个消费者：走动拍也可能声明表情或片，
   * 先按 id 分流再 return 会把它们一起丢掉。
   */
  const playAction = useCallback(
    (id: string) => {
      consumeAction(
        id,
        activePack,
        {
          expression: (name, durationMs) => expressionTimeline.current?.show(name, durationMs),
          walk: (direction, speed) => {
            roamOwned.current = false;
            walkTo(direction, speed);
          },
          render: (actionId, spec) => setAction({ id: actionId, spec, startedAtMs: Date.now() }),
        },
        reducedMotion,
      );
    },
    [activePack, reducedMotion, walkTo],
  );
  const handleLand = useCallback(() => {
    // The rig already consumes the physical landing edge.
    if (!isPuppetRenderable(activePack)) playAction('land');
  }, [activePack, playAction]);

  /** 收集当前窗口内真实可交互的形状：角色绘制面 + 提示矩形 + 面板矩形。 */
  const composing = chatOpen;
  const locomotion = view.snapshot?.locomotion ?? 'still';
  const avatarDragging = dragging || view.snapshot?.dragging === true;
  // 这一帧选中的片会不会被水平镜像：画面上鱼朝右，命中区也要跟着翻，
  // 否则摸头和戳身体会落到角色的另一半身上。用的必须是形象真正画出来的那个状态。
  const mirrored = avatarMirrored(activePack, {
    actionClip: action?.spec.clip ?? null,
    dragging: avatarDragging,
    locomotion,
    expression,
    state: avatarState,
    facing: view.snapshot?.facing ?? 'left',
  });
  const collectHitShapes = useCallback((): HitShape[] => {
    const shapes: HitShape[] = [];
    const avatar = avatarRef.current;
    if (avatar !== null) {
      const rect = avatar.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0)
        shapes.push(...avatarHitZones(rect, activePack, figure, mirrored).all);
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
    const activity = popoverHitShape(activityRef.current);
    if (activity) shapes.push(activity);
    const pluginPanel = popoverHitShape(pluginRef.current);
    if (pluginPanel) shapes.push(pluginPanel);
    return shapes;
  }, [activePack, figure, mirrored]);

  // 桥方法每帧都可能变化，用 ref 固定，避免拖拽控制器被反复重建。
  const bridgeMethods = useRef({ beginDrag, endDrag });
  bridgeMethods.current = { beginDrag, endDrag };
  // 命中区同理：形象包、镜像态、目录刷新都会让它变化，但会话不该跟着重建
  // （重建会 dispose 掉正在进行的拖拽，把 grab 表情卡在画面上）。
  const collectHitShapesRef = useRef(collectHitShapes);
  collectHitShapesRef.current = collectHitShapes;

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
        collectHitShapes: () => collectHitShapesRef.current(),
        setInteraction,
        onDraggingChange: setDragging,
        isUnmounting: () => unmounting.current,
      }),
    [setInteraction],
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
    // 新会话从"没在拖"开始（PetDragController 也是这么起步的）。
    // 上一次会话若在拖拽中被作废（换形象、目录刷新让工厂重建），主进程那边
    // 已经收尾，本地这个 false 才不会让画面永远停在 grab 帧。
    setDragging(false);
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
    const decision = reconcileHover(view.snapshot, tracker.interactive, tracker.hit);
    if (decision === 'forget') {
      tracker.forget();
    } else if (decision === 'release') {
      tracker.forget();
      setInteraction(false);
    }
  }, [view.snapshot, setInteraction]);

  /**
   * 触碰：本地表情/动作 + 一条物理互动记录。
   *
   * 判定依据仍是真实证据（位移与按住时长）。头部命中区按摸头处理（pat 动作 + pat 表情），
   * 身体命中区按戳一戳处理（blush 表情）；没有分区信息时沿用旧判定：
   * 短按是戳、长按是摸。记录本身走 recordPetInteraction 旁路，失败不影响手势。
   */
  const recordGesture = useCallback(
    (gesture: PetGesture | null, zone: 'head' | 'body' | null = null): void => {
      if (gesture === null) return;
      if (gesture === 'drag') return;
      const patting = zone === 'head' || (zone === null && gesture === 'pat');
      interactionReport.current?.reportGesture(patting ? 'pat' : 'poke');
      if (patting) {
        expressionTimeline.current?.show('pat');
        playAction('pat');
        return;
      }
      setAction((current) => (current?.id === 'land' || current?.id === 'pat' ? null : current));
      expressionTimeline.current?.blush();
    },
    [playAction],
  );

  /** 动作到时自己退场：不清掉的话选片会永远停在最后一帧。 */
  useEffect(() => {
    if (action === null) return;
    if (actionActive(action, Date.now())) {
      const timer = setTimeout(
        () => setAction((current) => (current === action ? null : current)),
        action.spec.durationMs,
      );
      return () => clearTimeout(timer);
    }
    setAction(null);
    return;
  }, [action]);

  /**
   * 被拎着快速左右晃：够了就晕一下。
   *
   * 判定在渲染器里做（主进程只报速度，不知道"晕"是什么），
   * 但用的仍是同一份权威速度，不自己猜光标轨迹。
   */
  const handleShake = useCallback(
    (velocity: number) => {
      if (latestSnapshot.current?.dragging !== true) return;
      const stepped = stepDizzy(dizzy.current, velocity, Date.now());
      dizzy.current = stepped.state;
      if (!stepped.dizzy) return;
      if (pressRef.current?.startedDrag) interactionReport.current?.reportGesture('dizzy');
      expressionTimeline.current?.show('dizzy', 2000);
      playAction('dizzy');
    },
    [playAction],
  );

  /**
   * 自主闲逛：偏好、交互状态与快照任一变化都重新排一次。
   *
   * 控制器只建一份：StrictMode 的 cleanup 会 dispose，第二次 setup 拿到新的。
   * 交互到来时先看是不是真的在走：只有 walking 才值得发一条 stopWalk()，
   * 否则只取消还没到点的那一次（pause），不向主进程发 IPC。
   */
  useEffect(() => {
    const controller = new RoamController({
      context: () => roamContext.current,
      walkTo: (target, speed) => {
        roamOwned.current = true;
        walkTo(target, speed);
      },
      stopWalk,
      schedule: (run, delayMs) => {
        const timer = setTimeout(run, delayMs);
        return () => clearTimeout(timer);
      },
    });
    roamRef.current = controller;
    controller.restart();
    return () => {
      roamOwned.current = false;
      roamRef.current = null;
      controller.dispose();
    };
  }, [walkTo, stopWalk]);

  // 上下文变了：先同步进 ref，再决定是继续排还是立刻停。
  useEffect(() => {
    const walking = locomotion === 'walking';
    if (!walking) roamOwned.current = false;
    const context = {
      mode: roamMode,
      // 回复已经结束（气泡收起、朗读停下、剧本演完）时按 idle 判断：
      // 服务里那条历史助手消息不该让桌宠永远不再闲逛。
      state: roamState,
      dragging,
      hovered,
      menuOpen,
      composing: chatPresence.present || visiblePluginPanel !== null,
      firstRun: firstRunActive,
      reducedMotion,
      attention,
      walking,
      falling: locomotion === 'falling',
      walkSpeedPxPerSec: activePack?.manifest.physics.walkSpeedPxPerSec ?? 60,
    };
    roamContext.current = context;
    const controller = roamRef.current;
    if (controller === null) return;
    const decision = roamDecision(context);
    if (decision === 'interrupt') {
      if (roamOwned.current || dragging || hovered || reducedMotion) {
        roamOwned.current = false;
        controller.interrupt();
      } else {
        controller.pause();
      }
    } else if (decision === 'restart') controller.restart();
    else controller.pause();
  }, [
    roamMode,
    roamState,
    locomotion,
    activePack?.manifest.physics.walkSpeedPxPerSec,
    dragging,
    hovered,
    menuOpen,
    chatPresence.present,
    visiblePluginPanel,
    firstRunActive,
    reducedMotion,
    attention,
  ]);

  /**
   * 剧本播放：新到的一条助手回复里的【动作】/<表情>。
   *
   * 同一条回复只播一次；气泡正文用的是剥离标记后的文本（见 bubbleText 的来源）。
   * 内联表情不再自己排计时器猜时刻：气泡每揭示一段就把已显示长度报回来，
   * 到了锚点才亮。气泡不揭示正文（关掉 saidBubble、只显示附件）时，
   * 整段视作已显示，表情立刻出现，一个都不丢。
   *
   * `revealsWithBubble` 只在开播这一刻取一次：气泡稍后收起不该重跑整套拍，
   * 那会把还没演完的动作一起取消。收起时的收尾走下面的 revealAll。
   */
  useEffect(() => {
    const text = reply?.text ?? null;
    if (text === null || !shouldPlay(replyKey, playedReply.current)) return;
    playedReply.current = replyKey;
    playback.current?.cancel();
    const parsed = parsePlayback(text, activePack?.manifest.vocab);
    setScriptPlaying(parsed.steps.some((step) => step.kind === 'action'));
    playback.current = runPlayback(parsed, activePack, {
      onAction: playAction,
      onExpression: (name) => expressionTimeline.current?.show(name, EXPRESSION_VISIBLE_MS),
      revealsWithBubble: revealRef.current,
      revealLimit: revealLimitRef.current,
      reducedMotion,
      onEnd: () => setScriptPlaying(false),
    });
    return () => {
      playback.current?.cancel();
      playback.current = null;
      // 回复没了（断开/清空）也要放开闲逛：不能因为上一轮没等到 onEnd 就永久停住。
      setScriptPlaying(false);
    };
  }, [replyKey, reply?.text, activePack, playAction, reducedMotion]);

  /** 气泡收起：剩下的表情锚点一次放行，不因为没人再报进度就把它们吞掉。 */
  useEffect(() => {
    if (!bubbleVisible) playback.current?.revealAll();
  }, [bubbleVisible]);

  const recordGestureRef = useRef(recordGesture);
  recordGestureRef.current = recordGesture;

  /**
   * 拖拽路径的同步判定与主进程取消收尾入口。
   *
   * 挂在 `view.onSnapshot` 的同步广播上而不是 `useEffect([view.snapshot])`：
   * 主进程松手后连续发出的“松手帧 + 贴地帧”在 React 19 会被合并成一次渲染，
   * 同步逐帧处理才能确保先按松手帧分类，再让贴地帧落位，不吞掉末帧位移。
   */
  useEffect(
    () =>
      onSnapshot((snapshot) => {
        if ((latestSnapshot.current?.dragging ?? false) !== snapshot.dragging) {
          dizzy.current = resetDizzyGesture(dizzy.current);
        }
        latestSnapshot.current = snapshot;
        processDragSnapshot(snapshot, {
          readPress: () => pressRef.current,
          writePress: (next) => {
            pressRef.current = next;
          },
          readSession: () => sessionRef.current,
          recordGesture: (gesture, zone) => recordGestureRef.current(gesture, zone),
          recordDrag: (input) => {
            interactionReport.current?.dragEnded(input.x, input.y, input.falling);
          },
        });
        interactionReport.current?.onSnapshot(snapshot, pressRef.current?.startedDrag === true);
      }),
    [onSnapshot],
  );

  /**
   * 命中几何变了就重述一次意图：提示出现/消失、换形态或换尺寸时，
   * 指针可能一动不动，但它的命中结果已经不一样了。
   */
  // 活动条排在主卡片下方、输入框上方：避开首用引导、插件面板以及 P2/P3 审批/问答卡，
  // 避免待确认卡片出现时下面再叠一条重复的「等待你确认」活动条。
  const showActivity =
    (activeActivity !== null || backgroundTask !== null) &&
    shownPrompt === null &&
    visiblePluginPanel === null &&
    !agentSlotBusy;
  const workspaceRoot = agentPolicy?.workspaceRoot ?? null;
  const menuPreset =
    agentPolicy === null || snapshot === null || targetKey === null
      ? null
      : {
          preset: agentPolicy.preset,
          risky: agentPolicyIsRisky(agentPolicy),
          connectionId,
          agentId: snapshot.agent.id,
          epoch: snapshot.epoch,
          targetKey,
          revision: agentPolicy.revision,
          networkPolicy: agentPolicy.networkPolicy,
          disabledReason: agentLive ? null : '连接断开时不能修改权限',
          busy: policyBusy,
        };
  const menuWorkspace = workspaceMenu({
    remote: remoteAgent,
    live: agentLive,
    hasPolicy: agentPolicy !== null,
    workspaceRoot,
    changing: changingWorkspace,
  });

  const geometry =
    geometryKey(figure, size) +
    `:${quickActions.join(',')}:${profile !== null}:${settings.theme !== null}` +
    `:${composing}:${chatPresence.present}:${toolsVisible}:${menuOpen}:${visiblePluginPanel ?? ''}:${bubbleText ?? ''}:${visibleInvitation?.key ?? ''}` +
    `:${shownPrompt?.key ?? ''}:${shownPrompt?.form != null}:${shownPrompt?.model?.mode ?? ''}:${shownPrompt?.workspace?.mode ?? ''}` +
    // Agent 原语与输入框增强都会改变面板高度：它们变了必须重算命中区。
    `:${pendingApprovals.length}:${pendingPrompts.length}:${activeActivity?.callId ?? ''}:${activeActivity?.status ?? ''}:${backgroundTask?.id ?? ''}` +
    `:${attachments.items.map((item) => item.id + ':' + item.status).join(',')}:${skillHint ?? ''}:${agentError ?? ''}:${agentNote ?? ''}` +
    `:${menuPreset?.preset ?? ''}:${workspaceRoot ?? ''}` +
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
    const updateHover = (point: PointLike): void => {
      // 会话可能已经 dispose（StrictMode 的 cleanup 或卸载）：读不到就空转，
      // 绝不能在失效的控制器上重新开始一次拖拽。
      const session = sessionRef.current;
      if (session === null) return;
      const tracker = session.tracker;
      // 拖拽中只记录位置：此时不能切换穿透（会丢输入），松手后要用它重算意图。
      if (session.isActive()) {
        tracker.track(point);
        return;
      }
      const shapes = collectHitShapes();
      const changed = tracker.move(point, shapes);
      if (tracker.hit) {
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
      if (changed) {
        setInteraction(tracker.interactive);
      }
    };
    const handleMove = (event: MouseEvent): void => {
      lastNativePointerAtRef.current = performance.now();
      updateHover({ x: event.clientX, y: event.clientY });
    };

    const handleLeave = (): void => {
      lastNativePointerAtRef.current = performance.now();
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
            press.zone ?? null,
          );
        return;
      }
      // 发起过拖拽的交给权威快照判定；被打断时整条证据作废。
      if (!completed) pressRef.current = null;
    };

    const handlePointerUp = (): void => {
      lastNativePointerAtRef.current = performance.now();
      const session = sessionRef.current;
      if (session === null) return;
      if (session.isActive()) {
        if (pressRef.current !== null) pressRef.current.releasedAt = Date.now();
        session.end('pointerup');
        return;
      }
      finishPress(true);
    };
    const handlePointerCancel = (): void => {
      lastNativePointerAtRef.current = performance.now();
      sessionRef.current?.cancel('pointercancel');
      finishPress(false);
    };
    const handleLostCapture = (): void => {
      lastNativePointerAtRef.current = performance.now();
      // 正常 pointerup 释放捕获后浏览器按规范紧接着派发 lostpointercapture；
      // 拖拽已正常结束时不能作废待权威快照确认的按压证据。
      if (!sessionRef.current?.isActive()) return;
      sessionRef.current.cancel('lostpointercapture');
      finishPress(false);
    };
    const handleBlur = (): void => {
      // 先清 hover 意图再结束拖拽：失焦时主进程已经释放交互，若反过来先
      // cancel（会按指针位置重述 true），窗口会被短暂重新锁回非穿透态。
      handleLeave();
      setFocused(false);
      setMenuOpen(false);
      // 点桌面其他窗口时输入框一起收起；系统文件框造成的短暂失焦不算。
      if (composerDismisses({ source: 'blur', filePickerOpen: filePickerOpen.current }))
        setChatOpen(false);
      // 窗口失焦必须同时结束渲染器侧拖拽状态，否则松手后仍在拖拽态。
      sessionRef.current?.cancel('blur');
      finishPress(false);
    };

    const unsubscribeCursor = subscribeCursorHover({
      onCursor,
      readSession: () => sessionRef.current,
      move: updateHover,
      leave: handleLeave,
      // 原生鼠标管线刚刚更新过时，轮询采样是上一拍的事实：先暂存，
      // 等原生管线沉寂后再补送，既不覆盖新命中也绝不丢掉唯一一次有效命中。
      nativeRemainingMs: () =>
        NATIVE_POINTER_GRACE_MS - (performance.now() - lastNativePointerAtRef.current),
      lastNativeAt: () => lastNativePointerAtRef.current,
    });
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('pointerleave', handleLeave);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerCancel);
    window.addEventListener('lostpointercapture', handleLostCapture);
    window.addEventListener('blur', handleBlur);
    return () => {
      unsubscribeCursor();
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('pointerleave', handleLeave);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerCancel);
      window.removeEventListener('lostpointercapture', handleLostCapture);
      window.removeEventListener('blur', handleBlur);
    };
  }, [collectHitShapes, onCursor, setInteraction, recordGesture]);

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
    (event: React.PointerEvent<AvatarElement>): void => {
      if (event.button !== 0) return;
      const session = sessionRef.current;
      // 会话已 dispose（StrictMode 的 cleanup 或卸载）时不再接受新的拖拽。
      if (session === null) return;
      // 只在实际画出来的角色形状上开始拖拽，透明角不吞事件。
      const point = { x: event.clientX, y: event.clientY };
      const shapes = collectHitShapes();
      if (!isPointInHitShapes(point, shapes)) return;
      // 命中角色的原生 pointerdown（无论是否开启拖动）都必须刷新原生时间戳，
      // 避免宽限期内暂存的旧轮询坐标在按住期间把窗口打回穿透态。
      lastNativePointerAtRef.current = performance.now();
      // 命中之后先看落在哪个分区：摸头还是戳身体，等松手时按这条证据判定。
      const avatar = avatarRef.current;
      const zone =
        avatar === null
          ? null
          : hitZoneOf(
              point,
              avatarHitZones(avatar.getBoundingClientRect(), activePack, figure, mirrored),
            );
      // 确认命中后才阻止默认行为，避免误伤透明区域的下层交互。
      const target = event.currentTarget;
      // 按下前先把真实 hover 意图重述给主进程：若上一次权威快照已经释放交互
      // （失焦/隐藏/故障），这里必须先重新关闭穿透，否则 beginDrag 之后
      // 指针事件仍然到不了渲染器，拖拽会半途失效。setInteraction(true) 是幂等的。
      session.tracker.track(point);
      session.tracker.resync(shapes);
      setInteraction(session.tracker.interactive);
      interactionReport.current?.beginPress();
      pressRef.current = {
        at: Date.now(),
        before: view.snapshot?.bounds ?? null,
        startedDrag: false,
        dragBounds: null,
        zone,
      };
      // 任何按压都立刻停步：正在走的时候被抓住，不能继续朝目标挪。
      // 这里明确要求停：手已经按在角色上了，即使这一帧的快照还没翻成 walking。
      if (locomotion === 'falling') roamRef.current?.pause();
      else roamRef.current?.interrupt(true);
      if (!draggable) return;
      event.preventDefault();
      if (pressRef.current !== null) pressRef.current = { ...pressRef.current, startedDrag: true };
      const started = session.begin(
        { button: event.button, pointerId: event.pointerId },
        typeof target.setPointerCapture === 'function'
          ? (target as unknown as PointerCaptureTarget)
          : null,
      );
      if (!started && pressRef.current !== null)
        pressRef.current = { ...pressRef.current, startedDrag: false };
    },
    [
      activePack,
      collectHitShapes,
      setInteraction,
      draggable,
      view.snapshot,
      figure,
      mirrored,
      locomotion,
    ],
  );

  /** 元素级兜底：即使 window 上收不到，系统抢走捕获时也结束拖拽。 */
  const handleLostPointerCapture = useCallback((): void => {
    sessionRef.current?.cancel('lostpointercapture');
  }, []);

  /** 菜单里的开关只写本机呈现：失败要说原因，不静默留在旧值上。 */
  const runMenuCommand = (
    run: () => Promise<boolean>,
    failure = '操作未完成，本机设置没有写入。',
  ): void => {
    if (menuCommandBusy.current) return;
    menuCommandBusy.current = true;
    setMenuNotice(null);
    void run()
      .then((ok) => {
        if (!unmounting.current && !ok) setMenuNotice(failure);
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
    async (
      text: string,
      context?: { materialIds?: readonly string[]; skillHint?: string },
    ): Promise<boolean> => {
      if (sendBusy.current || text.trim() === '') return false;
      sendBusy.current = true;
      setSending(true);
      try {
        const attempt = {
          text: text.trim(),
          materialIds: context?.materialIds ?? [],
          skillHint: context?.skillHint ?? null,
          connectionId,
        };
        const previous = uncertainSend.current;
        const commandId =
          previous !== null && sameMessageAttempt(previous, attempt)
            ? previous.commandId
            : newCommandId();
        // 词表只描述当前这只形象能演什么：换了形象，下一次发送就带新的那一份。
        const avatarVocab =
          activePack === null ? undefined : extractAvatarPromptVocab(activePack.manifest.vocab);
        const result = await companion.send(commandId, attempt.text, avatarVocab, context);
        if (result.outcome === 'accepted') {
          uncertainSend.current = null;
        } else if (result.outcome === 'uncertain') {
          uncertainSend.current = { ...attempt, commandId };
        } else if (result.outcome === 'failed' && result.error !== null) {
          setMenuNotice(PET_COPY.sendFailed + result.error);
        }
        return result.outcome === 'accepted';
      } finally {
        sendBusy.current = false;
        setSending(false);
      }
    },
    [companion, activePack, connectionId],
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

  /** 审批决定：只有真正受理才由快照推进队列；stale/conflict 如实说已被处理。 */
  const decideApproval = useCallback(
    (input: { approved: boolean; reason?: string }): void => {
      const approval = pendingApprovals[0];
      if (approval === undefined || deciding) return;
      setDeciding(true);
      setAgentError(null);
      void companion
        .decideAgentApproval({
          approvalId: approval.approvalId,
          approved: input.approved,
          ...(input.reason === undefined || input.reason === '' ? {} : { reason: input.reason }),
          actionDigest: approval.actionDigest,
          policyEpoch: approval.policyEpoch,
        })
        .then((result) => {
          if (result.ok) return;
          setAgentError(
            result.error.code === 'stale-owner' || result.error.code === 'conflict'
              ? '该审批已失效或已在其他位置处理。'
              : (errorText(result.error) ?? '这次决定没有送达。'),
          );
          companion.refresh();
        })
        .finally(() => setDeciding(false));
    },
    [companion, deciding, pendingApprovals],
  );

  const answerPrompt = useCallback(
    (input: { answer?: string; selectedOption?: string; cancelled?: boolean }): void => {
      const prompt = pendingPrompts[0];
      if (prompt === undefined || deciding) return;
      setDeciding(true);
      setAgentError(null);
      setAgentNote(null);
      void companion
        .answerAgentPrompt({
          promptId: prompt.promptId,
          ...(input.answer === undefined ? {} : { answer: input.answer }),
          ...(input.selectedOption === undefined ? {} : { selectedOption: input.selectedOption }),
          ...(input.cancelled === true ? { cancelled: true } : {}),
        })
        .then((result) => {
          if (result.ok) return;
          setAgentError(
            result.error.code === 'stale-owner' || result.error.code === 'conflict'
              ? '这条询问已失效或已在其他位置处理。'
              : (errorText(result.error) ?? '这次答复没有送达。'),
          );
          companion.refresh();
        })
        .finally(() => setDeciding(false));
    },
    [companion, deciding, pendingPrompts],
  );

  /** 换工作区卡片的 [选择文件夹]：Main 原子保存后同时回传 promptId 的确认路径。 */
  const pickPromptWorkspace = useCallback((): void => {
    const prompt = pendingPrompts[0];
    if (prompt === undefined || deciding) return;
    if (agentPolicy === null) {
      setAgentError('还没读到工作区状态，稍后再试。');
      return;
    }
    setDeciding(true);
    setAgentError(null);
    setAgentNote(null);
    void companion
      .pickWorkspaceDirectory({
        expectedRevision: agentPolicy.revision,
        promptId: prompt.promptId,
      })
      .then((result) => {
        if (!result.ok) {
          setAgentError(errorText(result.error) ?? '更换工作区失败。');
          return;
        }
        if (result.value === null) {
          setAgentNote('未选择文件夹，可重试或点击取消。');
          return;
        }
        setAgentNote(`已切换工作区至 ${basenameOf(result.value.workspaceRoot ?? '') || '新目录'}`);
      })
      .finally(() => setDeciding(false));
  }, [agentPolicy, companion, deciding, pendingPrompts]);

  /** 活动条的 [停止]：前台工具停当前调用，后台任务按 taskId 停那一条。 */
  const stopActivity = useCallback((): void => {
    if (stoppingActivity) return;
    setStoppingActivity(true);
    const request =
      activeActivity !== null
        ? companion.stopForeground()
        : backgroundTask !== null
          ? companion.stopTask(newCommandId(), backgroundTask.id)
          : null;
    if (request === null) {
      setStoppingActivity(false);
      return;
    }
    void request
      .then((result) => {
        if (result.outcome === 'failed' && result.error !== null)
          setMenuNotice(PET_COPY.stopFailed + result.error);
      })
      .finally(() => setStoppingActivity(false));
  }, [activeActivity, backgroundTask, companion, stoppingActivity]);

  /** 远端工作区由服务端管理，打开设置查看状态。 */
  const changeWorkspace = useCallback((): void => {
    if (!agentLive) return;
    if (remoteAgent) {
      void openPetSettings({ view: 'start' });
      return;
    }
    if (agentPolicy === null) {
      setMenuNotice('还没读到工作区状态，稍后再试。');
      return;
    }
    if (changingWorkspace) return;
    setChangingWorkspace(true);
    setMenuNotice(null);
    void companion
      .pickWorkspaceDirectory({ expectedRevision: agentPolicy.revision })
      .then((result) => {
        if (!result.ok) setMenuNotice(errorText(result.error) ?? '更换工作区失败。');
      })
      .finally(() => setChangingWorkspace(false));
  }, [agentLive, agentPolicy, changingWorkspace, companion, remoteAgent]);

  /**
   * 右键菜单里换权限：网络策略与版本都取当前快照的那一份。
   *
   * 完整权限只能由菜单的二次确认带 `confirmFullAccess` 进来；这里不替用户默许。
   */
  const selectPreset = useCallback<NonNullable<PetMenuProps['onSelectPreset']>>(
    async (
      preset,
      {
        expectedConnectionId,
        expectedAgentId,
        expectedEpoch,
        expectedRevision,
        targetKey,
        policy,
        confirmFullAccess,
      },
    ) => {
      const target = policyTarget.current;
      if (!target.agentLive || target.connectionId === null) {
        return { ok: false, error: '连接断开时不能修改权限' };
      }
      if (
        target.connectionId !== expectedConnectionId ||
        target.targetKey !== targetKey ||
        target.agentPolicy?.revision !== expectedRevision
      ) {
        return { ok: false, error: '连接或权限设置已变化，请重新操作。' };
      }
      if (policyInFlight.current) return { ok: false, error: '正在保存权限设置。' };
      policyInFlight.current = true;
      setPolicyBusy(true);
      try {
        const result = await companion.updateAgentPolicy(
          presetPolicyCommand(policy, preset, confirmFullAccess),
          { expectedAgentId, expectedEpoch },
        );
        return result.ok
          ? { ok: true }
          : { ok: false, error: errorText(result.error) ?? '权限保存失败，请重试。' };
      } catch {
        return { ok: false, error: '权限保存失败，请重试。' };
      } finally {
        policyInFlight.current = false;
        setPolicyBusy(false);
      }
    },
    [companion],
  );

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

  const appearance = settings.theme?.appearance;
  const themeBridge = typeof window === 'undefined' ? undefined : window.petPresentation;
  const settingsLauncher = typeof window === 'undefined' ? undefined : window.petSettings;
  const quickControls = {
    chatOpen,
    roamMode,
    soundPending: presentation.saving,
    roamPending: presentation.saving,
    ...(appearance === undefined || themeBridge === undefined
      ? {}
      : {
          appearance,
          onToggleAppearance: () =>
            runMenuCommand(async () => {
              const result = await themeBridge.setAppearance({
                appearance: appearance === 'dark' ? 'light' : 'dark',
              });
              return result.ok;
            }),
        }),
    ...(profile === null
      ? {}
      : {
          soundEnabled: profile.soundEnabled,
          onToggleSound: () =>
            runMenuCommand(() => presentation.save({ soundEnabled: !profile.soundEnabled })),
          onToggleRoam: () =>
            runMenuCommand(() => presentation.save({ roam: roamMode === 'off' ? 'calm' : 'off' })),
          onHide: () =>
            runMenuCommand(async () => {
              const saved = await presentation.save({ visible: false });
              if (saved && !unmounting.current) setMenuOpen(false);
              return saved;
            }),
        }),
    ...(settingsLauncher === undefined
      ? {}
      : {
          onOpenPetSettings: () =>
            runMenuCommand(async () => {
              const opened = await settingsLauncher.open({ view: 'pet' });
              if (opened.ok && !unmounting.current) setMenuOpen(false);
              return opened.ok;
            }, PET_COPY.settingsFailed),
        }),
  };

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
        const target = event.target as Element | null;
        if (menuOpen && !panelRef.current?.contains(target as Node)) setMenuOpen(false);
        if (
          chatOpen &&
          composerDismisses({
            source: 'press',
            insideComposer: composerRef.current?.contains(target as Node) === true,
            chatEntry: isChatEntry(target),
          })
        )
          setChatOpen(false);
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
      data-state={avatarState}
      data-figure={figure}
      data-palette={palette}
      data-size={size}
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
      data-connection={serviceState?.phase ?? 'none'}
    >
      <SharedSpeechPlaybackMount />
      <div className="pet-root__avatar">
        <AvatarStage
          state={avatarState}
          expression={expression}
          figure={figure}
          pack={activePack}
          name={petName}
          dragging={avatarDragging}
          reducedMotion={reducedMotion}
          frameRate={profile?.frameRate ?? PET_PREFERENCE_DEFAULTS.frameRate}
          lockFps={profile?.lockFps ?? PET_PREFERENCE_DEFAULTS.lockFps}
          hovered={hovered}
          onLand={handleLand}
          action={action}
          snapshot={view.snapshot}
          gazeRef={gazeRef}
          register={(element) => {
            avatarRef.current = element;
          }}
          onPointerDown={handleAvatarPointerDown}
          onLostPointerCapture={handleLostPointerCapture}
          onShake={handleShake}
          onDoubleClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            if (
              (profile?.doubleClickTyping ?? PET_PREFERENCE_DEFAULTS.doubleClickTyping) &&
              isPointInHitShapes(
                { x: event.clientX, y: event.clientY },
                avatarHitZones(rect, activePack, figure, mirrored).all,
              )
            )
              openChat();
          }}
          onContextMenu={(event) => {
            if (
              !isPointInHitShapes(
                { x: event.clientX, y: event.clientY },
                avatarHitZones(
                  event.currentTarget.getBoundingClientRect(),
                  activePack,
                  figure,
                  mirrored,
                ).all,
              )
            )
              return;
            event.preventDefault();
            setMenuOpen(true);
          }}
          onKeyDown={(event) => {
            const action = avatarKeyAction(event);
            if (action === null) return;
            event.preventDefault();
            if (action === 'chat') openChat();
            else setMenuOpen(true);
          }}
        />
        {toolsVisible ? (
          <PetTools
            {...quickControls}
            register={toolsRef}
            hover={quickActions}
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
            label={<span data-testid="first-run-step-label">{shownPrompt.label}</span>}
            text={shownPrompt.text}
            lifetimeMs={null}
            onboarding
            stepIndex={shownPrompt.stepIndex}
            stepTotal={4}
            stageKey={`${shownPrompt.stage}:${shownPrompt.key}`}
            waiting={
              shownPrompt.choices.length === 0 &&
              shownPrompt.form === null &&
              shownPrompt.model === null &&
              shownPrompt.workspace === null &&
              shownPrompt.voice === null
            }
            reveal={!reducedMotion}
            speed={profile?.bubbleSpeed ?? PET_PREFERENCE_DEFAULTS.bubbleSpeed}
            reducedMotion={reducedMotion}
            choices={shownPrompt.choices}
            choicesError={shownPrompt.error}
            closable={shownPrompt.dismissible}
            composer={
              shownPrompt.form !== null ? (
                <FirstRunForm form={shownPrompt.form} onGeometryChange={resyncHitShapes} />
              ) : shownPrompt.model !== null ? (
                <FirstRunModelStep
                  key={`first-run-model-${connectionId ?? 'none'}`}
                  companion={companion}
                  mode={shownPrompt.model.mode}
                  complete={shownPrompt.model.complete}
                  switchRemote={shownPrompt.model.switchRemote}
                  reveal={!reducedMotion}
                  speed={profile?.bubbleSpeed ?? PET_PREFERENCE_DEFAULTS.bubbleSpeed}
                  reducedMotion={reducedMotion}
                  onGeometryChange={resyncHitShapes}
                />
              ) : shownPrompt.workspace !== null ? (
                <FirstRunWorkspaceStep
                  key={`first-run-workspace-${connectionId ?? 'none'}`}
                  companion={companion}
                  mode={shownPrompt.workspace.mode}
                  policy={agentPolicy}
                  defaultWorkspacePath={serviceState?.defaultWorkspacePath ?? null}
                  complete={shownPrompt.workspace.complete}
                  reveal={!reducedMotion}
                  speed={profile?.bubbleSpeed ?? PET_PREFERENCE_DEFAULTS.bubbleSpeed}
                  reducedMotion={reducedMotion}
                  onGeometryChange={resyncHitShapes}
                />
              ) : shownPrompt.voice !== null ? (
                <VoiceSetupStep
                  key={`voice-setup-${shownPrompt.key}`}
                  companion={companion}
                  onContinue={shownPrompt.voice.onContinue}
                  onSkip={shownPrompt.voice.onSkip}
                  onGeometryChange={resyncHitShapes}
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
        ) : pendingApprovals.length > 0 ? (
          <PetApprovalCard
            key={pendingApprovals[0]?.approvalId ?? 'approval'}
            approval={pendingApprovals[0]!}
            queueLength={pendingApprovals.length}
            now={now}
            live={agentLive}
            submitting={deciding}
            error={agentError}
            onDecide={decideApproval}
            onGeometryChange={resyncHitShapes}
            register={(element) => {
              bubbleRef.current = element;
            }}
          />
        ) : pendingPrompts.length > 0 ? (
          <PetPromptCard
            key={pendingPrompts[0]?.promptId ?? 'prompt'}
            prompt={pendingPrompts[0]!}
            now={now}
            live={agentLive}
            submitting={deciding}
            error={agentError}
            note={agentNote}
            remote={remoteAgent}
            currentWorkspace={agentPolicy?.workspaceRoot ?? null}
            onAnswer={answerPrompt}
            onPickWorkspace={pickPromptWorkspace}
            onGeometryChange={resyncHitShapes}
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
            onRevealProgress={(revealed) => playback.current?.advanceReveal(revealed + revealShift)}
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
        {showActivity ? (
          <PetActivityStrip
            activity={activeActivity}
            task={activeActivity === null ? backgroundTask : null}
            now={now}
            live={agentLive}
            stopping={stoppingActivity}
            reducedMotion={reducedMotion}
            onStop={stopActivity}
            onOpenConversation={() => {
              void openPetSettings({ view: 'conversation' });
            }}
            onGeometryChange={resyncHitShapes}
            register={(element) => {
              activityRef.current = element;
            }}
          />
        ) : null}
        {chatPresence.present && shownPrompt === null ? (
          <div
            className="pet-root__compose"
            ref={composerRef}
            hidden={visiblePluginPanel !== null || agentSlotBusy}
            data-closing={chatPresence.closing}
            inert={chatPresence.closing || visiblePluginPanel !== null || agentSlotBusy}
            aria-hidden={chatPresence.closing || visiblePluginPanel !== null || agentSlotBusy}
            data-pet-surface
          >
            <PetComposer
              canSend={canCompose}
              sending={sending}
              blockedReason={blockedReason}
              disconnected={disconnected}
              onSend={send}
              onFilePickerStateChange={onFilePickerStateChange}
              skills={snapshot?.skills}
              attachments={attachments}
              skillHint={skillHint}
              onSkillChange={setSkillHint}
              voice={
                voice.available && voice.controller.view?.feature.source === 'ready'
                  ? voice.controller
                  : null
              }
            />
          </div>
        ) : null}
      </div>

      {menuOpen ? (
        <div className="pet-root__panel" ref={panelRef} data-pet-surface>
          <PetMenu
            {...quickControls}
            quickActions={quickActions}
            name={petName}
            connectionLabel={connection?.label ?? null}
            chatDisabled={!companion.available}
            workspace={menuWorkspace}
            onChangeWorkspace={changeWorkspace}
            preset={menuPreset}
            onSelectPreset={selectPreset}
            {...(firstRun.resumable
              ? {
                  onResumeFirstRun: () => {
                    setMenuOpen(false);
                    firstRun.reopen();
                  },
                }
              : {})}
            onChat={openChat}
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
