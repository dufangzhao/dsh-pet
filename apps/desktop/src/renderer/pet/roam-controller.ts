/**
 * 自主闲逛：只在"什么都不在发生"时，让桌宠沿屏幕底边挪一小段。
 *
 * 三条硬约束：
 * - 只在 idle、没有拖拽/悬停/菜单/输入框/首用引导、且没开减少动画时才调度；
 * - 交互出现只取消"还没到点的那一次"，只有真的在走（walking）才发 stopWalk()；
 * - 间隔按偏好来（calm 18–35s、free 8–18s、off 关闭），目标只在三个水平锚点里挑。
 *
 * 为什么把"该不该停"和"能不能走"拆成两个判断：走动的过程本身会让 state 变成
 * walking，若把它也算进"该停"，每次快照同步都会判成要停，于是每帧一条 stopWalk()。
 * walking 只表示"这一轮已经在走了"，它禁止再叠一次 walkTo，但不该触发停步。
 *
 * 为什么是锚点而不是"当前位置 ± 一小段"：渲染器拿不到显示器工作区宽度
 * （快照里只有窗口 bounds），算不出自己站在屏宽的百分之几。三个锚点由主进程
 * 按它自己那台显示器换算，渲染器不猜屏幕尺寸。
 *
 * 计时器与随机数都从外面注入：这样"什么时候走、走多远"可以被确定性地测到。
 */
import type { PetSnapshot, PetWalkTarget } from '@pet/contracts';

export type RoamMode = 'calm' | 'free' | 'off';

/** 两种节奏的间隔区间（毫秒）。 */
export const ROAM_INTERVALS: Readonly<Record<Exclude<RoamMode, 'off'>, readonly [number, number]>> =
  {
    calm: [18_000, 35_000],
    free: [8_000, 18_000],
  };

/** 闲逛的目标：三个锚点，由主进程换算成它自己工作区里的位置。 */
export const ROAM_TARGETS: readonly PetWalkTarget[] = ['left', 'center', 'right'];

/**
 * 服务事实里还挂着"在回复"，但这件事其实已经结束了。
 *
 * `petStateOf()` 只看服务：Agent 已 ready、历史里还留着一条助手消息时，它照旧
 * 返回 replying。气泡收起、朗读结束之后，replying 就只是历史——不能让它把
 * 桌宠钉在原地，否则聊过一次天之后，自主闲逛永远不会再发生。
 */
export function restingState<State extends PetSnapshot['state'] | null>(
  state: State,
  bubbleVisible: boolean,
  speaking: boolean,
): State | 'idle' {
  return state === 'replying' && !bubbleVisible && !speaking ? 'idle' : state;
}

export interface EffectiveRoamStateInput {
  readonly state: PetSnapshot['state'] | null;
  /** 有一条回复气泡真的在显示。 */
  readonly bubbleVisible: boolean;
  /** 正在朗读这条回复。 */
  readonly speaking: boolean;
  /** 剧本（动作/走动）还在播：它自己占着形象，闲逛不能插队。 */
  readonly scriptPlaying: boolean;
}

/**
 * 闲逛该按哪个状态判断：回复结束之后回到 idle。
 *
 * 单独成函数是为了让"什么时候算真的闲下来了"只有一处定义，
 * 并且能在没有 React、没有计时器的环境里直接测到。
 */
export function effectiveRoamState(input: EffectiveRoamStateInput): PetSnapshot['state'] | null {
  if (input.scriptPlaying) return input.state;
  return restingState(input.state, input.bubbleVisible, input.speaking);
}

export interface RoamContext {
  readonly mode: RoamMode;
  readonly state: PetSnapshot['state'] | null;
  readonly dragging: boolean;
  readonly hovered: boolean;
  readonly menuOpen: boolean;
  readonly composing: boolean;
  readonly firstRun: boolean;
  readonly reducedMotion: boolean;
  /** 有待审批/待答复或正在跑的工具：按钮必须停住，不能被角色带着漂走。 */
  readonly attention?: boolean;
  /** 主进程正在走动：不要再叠一次 walkTo。 */
  readonly walking: boolean;
  readonly falling?: boolean;
  readonly walkSpeedPxPerSec?: number;
}

/**
 * 现在必须停步吗：真交互或状态不对。
 *
 * 刻意不含 walking——走动中再收到一次同样的快照，不是"要停"的信号。
 */
export function roamShouldStop(context: RoamContext): boolean {
  return (
    context.mode === 'off' ||
    context.state !== 'idle' ||
    context.dragging ||
    context.hovered ||
    context.menuOpen ||
    context.composing ||
    context.firstRun ||
    context.attention === true ||
    context.reducedMotion
  );
}

/** 现在能不能自主走：先没有该停的理由，再没有"已经在走"。 */
export function roamAllowed(context: RoamContext): boolean {
  return !context.falling && !roamShouldStop(context) && !context.walking;
}

/**
 * 上下文变了该对控制器做什么。
 *
 * 只有"该停 + 真的在走"才发 stopWalk()。走动中收到的快照本身不是停步信号：
 * 每帧都判成停步，就是真机上那条 272 次/秒的 stopWalk() 风暴。
 */
export type RoamDecision = 'restart' | 'pause' | 'interrupt';

export function roamDecision(context: RoamContext): RoamDecision {
  if (context.falling) return 'pause';
  if (roamShouldStop(context)) return context.walking ? 'interrupt' : 'pause';
  return roamAllowed(context) ? 'restart' : 'pause';
}

/** 下一次该等多久；off 返回 null（永不调度）。 */
export function nextRoamDelay(mode: RoamMode, random: () => number): number | null {
  if (mode === 'off') return null;
  const [low, high] = ROAM_INTERVALS[mode];
  const ratio = Math.min(0.999_999, Math.max(0, random()));
  return Math.round(low + (high - low) * ratio);
}

/**
 * 挑一个和上次不同的锚点。
 *
 * `last` 是上一次的目标：连着两次走同一个方向看起来像卡住，
 * 所以两个以上候选时一定换一个。
 */
export function pickRoamTarget(last: PetWalkTarget | null, random: () => number): PetWalkTarget {
  const candidates = ROAM_TARGETS.filter((target) => target !== last);
  const pool = candidates.length > 0 ? candidates : ROAM_TARGETS;
  const index = Math.min(pool.length - 1, Math.floor(random() * pool.length));
  return pool[Math.max(0, index)] ?? 'center';
}

export interface RoamControllerOptions {
  /** 读当前上下文；每次调度前重新读一遍，避免用过期状态决定要不要走。 */
  context(): RoamContext;
  walkTo(target: PetWalkTarget, speedPxPerSec: number): void;
  stopWalk(): void;
  schedule(run: () => void, delayMs: number): () => void;
  random?: () => number;
}

export class RoamController {
  private cancelPending: (() => void) | null = null;
  private disposed = false;
  private last: PetWalkTarget | null = null;
  private readonly random: () => number;

  constructor(private readonly options: RoamControllerOptions) {
    this.random = options.random ?? Math.random;
  }

  /** 重新排一次：偏好变化、交互结束、窗口重新可见时都调它。 */
  restart(): void {
    if (this.disposed) return;
    this.cancel();
    const delay = nextRoamDelay(this.options.context().mode, this.random);
    if (delay === null) return;
    this.cancelPending = this.options.schedule(() => {
      this.cancelPending = null;
      this.fire();
    }, delay);
  }

  /**
   * 只取消还没到点的那一次，不发 stopWalk()。
   *
   * 交互出现但根本没在走时（绝大多数情况）用它：主进程那边没有走动的
   * 进程可停，发 IPC 只会变成每帧一条的噪音。
   */
  pause(): void {
    this.cancel();
  }

  /**
   * 立刻停步，并且取消还没到点的下一次。
   *
   * 只有真的在走时才发 stopWalk()：重复调用是幂等的，但不该成为常态。
   * `force` 用于"确认在走"的调用点（例如用户按住角色）。
   */
  interrupt(force = false): void {
    this.cancel();
    if (!force && !this.options.context().walking) return;
    this.options.stopWalk();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancel();
    this.options.stopWalk();
  }

  private fire(): void {
    if (this.disposed) return;
    const context = this.options.context();
    if (!roamAllowed(context)) {
      // 这一轮不满足条件：不补一次，等下一次真实交互或 restart 重新排。
      return;
    }
    const target = pickRoamTarget(this.last, this.random);
    this.last = target;
    this.options.walkTo(target, context.walkSpeedPxPerSec ?? 60);
    this.restart();
  }

  private cancel(): void {
    this.cancelPending?.();
    this.cancelPending = null;
  }
}
