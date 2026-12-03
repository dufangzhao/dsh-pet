/**
 * 形象包的微动与物理：纯函数 + 可测的小状态机，不碰 DOM。
 *
 * 三个来源叠成同一副姿态，谁都不越权：
 * - 拎起时的二阶弹簧摆动只读主进程上报的 `velocityX`（渲染器拿不到光标轨迹）；
 * - 落地回弹与待机呼吸是本地时间驱动的确定性衰减，不依赖事件到达的准时程度；
 * - 程序化动作（跳跃/挥手/点头…）只负责它那一段时长内的偏移，结束后归零。
 *
 * `reducedMotion` 一开就全部退化为静止首帧：弹性与呼吸一律不叠加，
 * 只保留动作本身的目标姿态，避免"减少动画"反而抖得更厉害。
 */
import type {
  AvatarActionSpec,
  AvatarPhysicsSpec,
  AvatarProceduralPreset,
  PetPreferences,
  PetSnapshot,
  PetState,
} from '@pet/contracts';

import type { PetExpression } from './expression.js';

/** 一帧内叠加到角色上的全部变换；全部以脚底为原点。 */
export interface AvatarPose {
  /** 绕脚底的倾斜角，正值向右倒。 */
  readonly tiltDeg: number;
  /** 像素偏移，正值向右/向下。 */
  readonly offsetX: number;
  readonly offsetY: number;
  readonly scaleX: number;
  readonly scaleY: number;
  /** 绕中心的额外旋转，只给转圈这类动作。 */
  readonly spinDeg: number;
}

export const REST_POSE: AvatarPose = {
  tiltDeg: 0,
  offsetX: 0,
  offsetY: 0,
  scaleX: 1,
  scaleY: 1,
  spinDeg: 0,
};

/** 包的弹簧参数以 60Hz 为基准，更小的子步隔离显示器刷新率对积分的影响。 */
const REFERENCE_FRAME_MS = 1000 / 60;
const SWING_STEP_MS = 1000 / 720;

export function avatarFrameGap({
  frameRate,
  lockFps,
  reducedMotion,
  dragging,
  locomotion,
  squash,
  hoverPop,
  action,
  hovered,
  expression,
  state,
}: {
  frameRate: PetPreferences['frameRate'];
  lockFps: boolean;
  reducedMotion: boolean;
  dragging: boolean;
  locomotion: PetSnapshot['locomotion'];
  squash: number;
  hoverPop: number;
  action: ActiveAction | null;
  hovered: boolean;
  expression: PetExpression;
  state: PetState;
}): number | null {
  if (reducedMotion) return null;
  const active =
    lockFps ||
    dragging ||
    locomotion !== 'still' ||
    squash > 0 ||
    hoverPop > 0 ||
    action !== null ||
    hovered ||
    expression !== 'neutral' ||
    state !== 'idle';
  if (!active) return 1000 / 30;
  return frameRate === 'unlimited' ? 0 : 1000 / Number(frameRate);
}

/** 保留原定节拍，避免每次用 now 排下一帧造成高刷屏上的累计偏移。 */
export function nextAvatarFrame(now: number, dueAt: number, gap: number): number | null {
  if (gap === 0) return now;
  // 消除累加小数间隔时在容差边界产生的浮点误差。
  const lateness = now - dueAt + gap * 0.25 + 0.000001;
  if (lateness < 0) return null;
  return dueAt + (Math.floor(lateness / gap) + 1) * gap;
}

/** 拎起时水平速度换算成目标倾角的比例：DIP/s → 度。 */
const TILT_PER_VELOCITY = 0.02;

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

export interface SwingState {
  /** 当前倾角（度）。 */
  readonly angleDeg: number;
  /** 角速度（度/帧）。 */
  readonly velocity: number;
}

export const REST_SWING: SwingState = { angleDeg: 0, velocity: 0 };

export interface SwingInput {
  /** 主进程上报的水平速度 DIP/s；拖拽与走动都会填。 */
  readonly velocityX: number;
  /** 是否被拎起：只有拎起时速度才驱动倾角。 */
  readonly dragging: boolean;
  readonly dtMs: number;
  readonly reducedMotion: boolean;
}

export type SwingPhysics = Pick<
  AvatarPhysicsSpec,
  'grabSwingStiffness' | 'grabSwingDamping' | 'grabMaxTiltDeg'
>;

/**
 * 拎起的二阶弹簧：目标倾角由水平速度给出，阻尼按帧衰减。
 *
 * 松手后目标回到 0，同一套参数自然把残余摆动收回去，不需要第二份"回正"逻辑。
 */
export function stepSwing(state: SwingState, input: SwingInput, physics: SwingPhysics): SwingState {
  if (input.reducedMotion) return REST_SWING;
  const dtMs = finite(input.dtMs);
  if (dtMs <= 0) return state;
  const steps = Math.ceil(dtMs / SWING_STEP_MS);
  const stepSize = dtMs / steps / REFERENCE_FRAME_MS;
  const maxTilt = Math.max(0, finite(physics.grabMaxTiltDeg));
  const stiffness = clamp(finite(physics.grabSwingStiffness), 0, 1);
  const damping = clamp(finite(physics.grabSwingDamping), 0, 1);
  const target = input.dragging
    ? clamp(-finite(input.velocityX) * TILT_PER_VELOCITY, -maxTilt, maxTilt)
    : 0;

  let angle = finite(state.angleDeg);
  let velocity = finite(state.velocity);
  // 刚度与阻尼都为 0 的包（内置 SVG）不该被这里拖着动。
  if (stiffness === 0 && damping === 0) return REST_SWING;
  const stepDamping = damping ** stepSize;
  for (let step = 0; step < steps; step += 1) {
    velocity += (target - angle) * stiffness * stepSize;
    velocity *= stepDamping;
    angle += velocity * stepSize;
    if (angle > maxTilt) {
      angle = maxTilt;
      velocity = Math.min(velocity, 0);
    } else if (angle < -maxTilt) {
      angle = -maxTilt;
      velocity = Math.max(velocity, 0);
    }
  }
  // 已经停在目标上且没有余速：直接归零，避免无限小数的尾巴让 rAF 永远重绘。
  if (target === 0 && Math.abs(angle) < 0.05 && Math.abs(velocity) < 0.05) return REST_SWING;
  return { angleDeg: angle, velocity };
}

/** 落地挤压持续多久；超过这段时间就是完全站好。 */
export const LAND_SQUASH_MS = 420;

/**
 * 落地回弹：先压扁再回弹，用一条衰减余弦给出，不需要再跑一次积分。
 *
 * 正值压缩，负值是较轻的拉伸回弹。
 */
export function landSquash(progressMs: number, amp: number): number {
  const duration = LAND_SQUASH_MS;
  if (progressMs < 0 || progressMs >= duration) return 0;
  const amount = Math.max(0, finite(amp));
  const phase = progressMs / duration;
  const bounce = Math.cos(phase * Math.PI * 3);
  return amount * (1 - phase) ** 2 * (bounce < 0 ? 0.45 * bounce : bounce);
}

export function impactSquashAmplitude(peakFallSpeed: number, amp: number): number {
  return amp * clamp(peakFallSpeed / 1200, 0.4, 1.15);
}

interface LandingSample {
  locomotion: PetSnapshot['locomotion'];
  dragging: boolean;
  velocityY: number;
  reducedMotion: boolean;
  now: number;
  amp: number;
}

export interface LandingState {
  locomotion: PetSnapshot['locomotion'];
  dragging: boolean;
  peakFallSpeed: number;
  rebound: { at: number; amp: number; impact: boolean } | null;
}

export function updateLanding(previous: LandingState, sample: LandingSample) {
  const { locomotion, dragging, velocityY, reducedMotion, now, amp } = sample;
  const grounded = locomotion === 'still' && !dragging;
  const impactSpeed = previous.locomotion === 'falling' && grounded ? previous.peakFallSpeed : null;
  let rebound = previous.rebound;
  if (!grounded || reducedMotion) rebound = null;
  else if (impactSpeed !== null)
    rebound = { at: now, amp: impactSquashAmplitude(impactSpeed, amp), impact: true };
  else if (previous.dragging) rebound = { at: now, amp: amp * 0.35, impact: false };
  return {
    locomotion,
    dragging,
    peakFallSpeed: locomotion === 'falling' ? Math.max(previous.peakFallSpeed, velocityY) : 0,
    rebound,
    impactSpeed,
  };
}

/** 双谐波让呼吸的起伏更自然。 */
export function idleBreath(elapsedMs: number, periodMs: number): number {
  const period = Math.max(1, finite(periodMs, 1));
  const phase = (finite(elapsedMs) * 2 * Math.PI) / period;
  return (1 - Math.cos(phase)) / 2 + 0.07 * (1 - Math.cos(phase * 2));
}

export const HOVER_POP_MS = 280;

export function hoverBounce(elapsedMs: number): number {
  const progress = elapsedMs / HOVER_POP_MS;
  if (progress < 0 || progress >= 1) return 0;
  return Math.sin(2 * Math.PI * progress) * (1 - progress);
}

interface AvatarMotionInput {
  dragging: boolean;
  locomotion: PetSnapshot['locomotion'];
  facing: PetSnapshot['facing'];
  velocityX: number;
  velocityY: number;
  state: PetState;
  expression: PetExpression;
  elapsedMs: number;
}

export function avatarMotionPose(
  input: AvatarMotionInput,
  physics: Pick<AvatarPhysicsSpec, 'idleBreathAmp' | 'idleBreathPeriodMs'>,
  sizePx: number,
): AvatarPose {
  const seconds = input.elapsedMs / 1000;
  const beat = (hz: number): number => Math.sin(2 * Math.PI * hz * seconds);
  const hop = (hz: number): number => Math.abs(beat(hz));
  let tiltDeg = 0;
  let offsetY = 0;
  let stretch: number;

  if (input.dragging) {
    stretch = 0.045 + 0.012 * beat(4.5);
    offsetY = 0.003 * beat(4.5);
  } else if (input.locomotion === 'falling') {
    stretch = 0.13 * clamp(input.velocityY / 1200, 0, 1);
    tiltDeg = clamp(-input.velocityX / 150, -4, 4);
  } else if (input.locomotion === 'walking') {
    const step = hop(2.5);
    offsetY = -0.025 * step - 0.004 * hop(5);
    stretch = -0.025 * (1 - step) ** 4;
    tiltDeg = (input.facing === 'left' ? -1 : 1) * (2.5 + beat(5));
  } else {
    stretch = physics.idleBreathAmp * idleBreath(input.elapsedMs, physics.idleBreathPeriodMs);
    offsetY = -0.4 * stretch;
    tiltDeg = 1.1 * beat(0.22);
    switch (input.state) {
      case 'listening':
        tiltDeg += 2 + 0.5 * beat(0.7);
        offsetY += 0.008 * hop(0.9);
        break;
      case 'thinking':
        tiltDeg += 2 * beat(0.4);
        break;
      case 'replying':
        offsetY -= 0.025 * hop(2);
        stretch += 0.012 * beat(4);
        break;
      case 'error':
        tiltDeg += 2 * beat(9) * Math.max(0, beat(0.55)) ** 8;
        break;
    }
  }

  // 晕眩可以叠在悬空姿态上，其余表情的重心变化留给地面。
  if (input.expression === 'dizzy') tiltDeg += 4 * beat(2);
  if (!input.dragging && input.locomotion === 'still') {
    switch (input.expression) {
      case 'happy':
        offsetY -= 0.04 * hop(1.6);
        break;
      case 'blush':
        tiltDeg += 2.5 * beat(1.05);
        break;
      case 'surprised':
        offsetY -= 0.034 * hop(2.2) ** 2;
        stretch += 0.02 * hop(2.2);
        break;
      case 'sleepy':
        stretch += 0.025 * beat(0.3) - 0.015;
        offsetY += 0.009 * hop(0.25);
        break;
      case 'pat':
        stretch -= 0.025 * hop(0.9);
        tiltDeg += 1.8 * beat(0.9);
        break;
    }
  }
  const scaleY = 1 + stretch;
  return { ...REST_POSE, tiltDeg, offsetY: offsetY * sizePx, scaleX: 1 / scaleY, scaleY };
}

/** 状态切换用实际时间缓和姿态跳变。 */
export function smoothMotionPose(
  previous: AvatarPose,
  target: AvatarPose,
  dtMs: number,
): AvatarPose {
  const weight = 1 - Math.exp((-28 * dtMs) / 1000);
  const scaleY = previous.scaleY + (target.scaleY - previous.scaleY) * weight;
  return {
    ...target,
    tiltDeg: previous.tiltDeg + (target.tiltDeg - previous.tiltDeg) * weight,
    offsetY: previous.offsetY + (target.offsetY - previous.offsetY) * weight,
    scaleX: 1 / scaleY,
    scaleY,
  };
}

/** 程序化动作在某个进度下的姿态；`progress` 是 0..1，越界会被夹住。 */
export function proceduralPose(
  preset: AvatarProceduralPreset,
  progress: number,
  sizePx = 320,
): AvatarPose {
  const t = clamp(finite(progress), 0, 1);
  const unit = Math.max(1, finite(sizePx, 320));
  switch (preset) {
    case 'jump': {
      // 起跳与落地各占两端，中间在空中；位移按角色尺寸缩放。
      const height = Math.sin(t * Math.PI);
      return { ...REST_POSE, offsetY: -unit * 0.12 * height };
    }
    case 'wave': {
      const swing = Math.sin(t * Math.PI * 4) * (1 - t);
      return { ...REST_POSE, tiltDeg: 8 * swing, offsetX: unit * 0.01 * swing };
    }
    case 'nod': {
      const dip = Math.sin(t * Math.PI * 2) * (1 - t);
      return { ...REST_POSE, offsetY: unit * 0.03 * dip };
    }
    case 'shake': {
      const wobble = Math.sin(t * Math.PI * 6) * (1 - t);
      return { ...REST_POSE, offsetX: unit * 0.035 * wobble };
    }
    case 'spin': {
      // 一圈完整的自转，末帧正好回到正面。
      return { ...REST_POSE, spinDeg: 360 * t };
    }
    case 'bounce': {
      const hop = Math.abs(Math.sin(t * Math.PI * 3)) * (1 - t * 0.5);
      return { ...REST_POSE, offsetY: -unit * 0.07 * hop, scaleY: 1 + 0.04 * hop };
    }
    case 'pat': {
      // 摸头：轻微下沉再抬起，像被按了一下。
      const press = Math.sin(t * Math.PI) * (1 - t * 0.3);
      return { ...REST_POSE, offsetY: unit * 0.02 * press, scaleY: 1 - 0.03 * press };
    }
    case 'land': {
      const squash = landSquash(t * LAND_SQUASH_MS, 0.18);
      return { ...REST_POSE, scaleX: 1 + squash, scaleY: 1 - squash };
    }
  }
}

/** 保留动作的位移，将连续微动、弹簧与触地变形叠在同一帧。 */
export function composePose(parts: {
  readonly motion?: AvatarPose;
  readonly swing?: SwingState;
  readonly squash?: number;
  readonly procedural?: AvatarPose | null;
}): AvatarPose {
  const motion = parts.motion ?? REST_POSE;
  const swing = parts.swing ?? REST_SWING;
  const squash = clamp(finite(parts.squash ?? 0), -0.12, 0.5);
  const action = parts.procedural ?? REST_POSE;
  const compression = 1 - squash;
  return {
    tiltDeg: swing.angleDeg + motion.tiltDeg + action.tiltDeg,
    offsetX: action.offsetX,
    offsetY: action.offsetY + motion.offsetY,
    scaleX: (motion.scaleX * action.scaleX) / compression,
    scaleY: motion.scaleY * action.scaleY * compression,
    spinDeg: action.spinDeg,
  };
}

/**
 * 快速左右晃动 → 眩晕。
 *
 * 判定只用速度的符号翻转：一次真正的来回拖动至少翻转两次，幅度不够或
 * 时间跨度太长都不算。命中后进入冷却，避免一次拖拽反复触发。
 */
export interface DizzyState {
  /** 上一次非零速度的方向。 */
  readonly direction: -1 | 0 | 1;
  /** 最近一次翻转的时刻。 */
  readonly flippedAtMs: number;
  /** 窗口内累计的翻转次数。 */
  readonly flips: number;
  /** 冷却结束的时刻；早于它就完全不判定。 */
  readonly cooldownUntilMs: number;
}

export const REST_DIZZY: DizzyState = {
  direction: 0,
  flippedAtMs: 0,
  flips: 0,
  cooldownUntilMs: 0,
};

export function resetDizzyGesture(state: DizzyState): DizzyState {
  return { ...REST_DIZZY, cooldownUntilMs: state.cooldownUntilMs };
}

/** 低于这个速度不算一次有意的晃动（DIP/s）。 */
export const DIZZY_MIN_VELOCITY = 320;
/** 两次翻转超过这个间隔就重新计数。 */
export const DIZZY_WINDOW_MS = 900;
/** 窗口内翻转这么多次算眩晕。 */
export const DIZZY_FLIPS = 4;
/** 触发后多久不再判定。 */
export const DIZZY_COOLDOWN_MS = 2600;

export interface DizzyStep {
  readonly state: DizzyState;
  /** 这一帧刚刚凑够翻转次数。 */
  readonly dizzy: boolean;
}

export function stepDizzy(state: DizzyState, velocityX: number, nowMs: number): DizzyStep {
  if (nowMs < state.cooldownUntilMs) return { state, dizzy: false };
  const velocity = finite(velocityX);
  if (Math.abs(velocity) < DIZZY_MIN_VELOCITY) return { state, dizzy: false };
  const direction = velocity < 0 ? -1 : 1;
  // 第一次看到方向就是第一次摆动，从它开始计数。
  if (state.direction === 0)
    return { state: { ...state, direction, flippedAtMs: nowMs, flips: 1 }, dizzy: false };
  if (state.direction === direction) return { state, dizzy: false };
  const expired = nowMs - state.flippedAtMs > DIZZY_WINDOW_MS;
  const flips = expired ? 1 : state.flips + 1;
  if (flips < DIZZY_FLIPS)
    return { state: { ...state, direction, flippedAtMs: nowMs, flips }, dizzy: false };
  return {
    state: {
      direction,
      flippedAtMs: nowMs,
      flips: 0,
      cooldownUntilMs: nowMs + DIZZY_COOLDOWN_MS,
    },
    dizzy: true,
  };
}

/** 选片优先级里的"当前动作"：动作结束前一直占位。 */
export interface ActiveAction {
  /** 动作键（形象包 actions 的 key），只用于排查与去重。 */
  readonly id: string;
  readonly spec: AvatarActionSpec;
  readonly startedAtMs: number;
}

export function actionProgress(action: ActiveAction, nowMs: number): number | null {
  const elapsed = nowMs - action.startedAtMs;
  if (elapsed < 0 || elapsed > action.spec.durationMs) return null;
  return action.spec.durationMs <= 0 ? 1 : elapsed / action.spec.durationMs;
}

/** 动作是否还在它的时长内；过期就该换回日常姿态。 */
export function actionActive(action: ActiveAction, nowMs: number): boolean {
  return actionProgress(action, nowMs) !== null;
}
