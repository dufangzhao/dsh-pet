/**
 * 设置台「桌宠」预览舞台的纯交互与物理状态机。
 *
 * 与桌面窗口共用同一套概念（摸头/戳身命中区、拎起/晃晕/重力下落/落地缓冲、
 * 左右巡步走动），但所有位移与状态都局限在预览舞台内部，不改动真实桌面窗的位置与会话。
 */
import type { AvatarFacing, AvatarPackDescriptor, PetSnapshot, PetState } from '@pet/contracts';

import type { PetExpression } from '../../pet/expression.js';
import type { IconName } from '../minimal-ui/icons.js';

export const PREVIEW_POSES: readonly {
  readonly pose: PetState;
  readonly icon: IconName;
  readonly label: string;
  readonly text: string;
}[] = [
  { pose: 'idle', icon: 'pose-idle', label: '预览待机', text: '待机' },
  { pose: 'listening', icon: 'pose-listening', label: '预览聆听', text: '聆听' },
  { pose: 'thinking', icon: 'pose-thinking', label: '预览思考', text: '思考' },
  { pose: 'replying', icon: 'pose-replying', label: '预览回应', text: '回应' },
  { pose: 'error', icon: 'pose-error', label: '预览出错', text: '出错' },
] as const;

export const PREVIEW_EXPRESSIONS: readonly {
  readonly id: PetExpression;
  readonly text: string;
}[] = [
  { id: 'neutral', text: '默认' },
  { id: 'happy', text: '开心' },
  { id: 'blush', text: '脸红' },
  { id: 'surprised', text: '惊讶' },
  { id: 'thinking', text: '思考' },
  { id: 'sad', text: '难过' },
  { id: 'sleepy', text: '困倦' },
  { id: 'dizzy', text: '眩晕' },
  { id: 'wink', text: '眨眼' },
  { id: 'pat', text: '摸头' },
] as const;

const ACTION_LABELS: Readonly<Record<string, string>> = {
  wave: '挥手',
  nod: '点头',
  shake: '摇头',
  jump: '跳一下',
  bounce: '蹦跶',
  spin: '转圈',
  pat: '摸头',
};

/** 预览舞台可试播的动作按钮列表：按形象包清单实际声明的动作生成，跳过内置落地/走动位移项。 */
export function previewActionsForPack(
  pack: AvatarPackDescriptor | null,
): readonly { readonly id: string; readonly text: string; readonly durationMs: number }[] {
  if (pack === null) return [];
  const actions = pack.manifest.actions;
  const preferredOrder = ['wave', 'nod', 'shake', 'jump', 'bounce', 'spin', 'pat'];
  const items: { id: string; text: string; durationMs: number }[] = [];
  for (const id of preferredOrder) {
    const spec = actions[id];
    if (spec === undefined) continue;
    const text = ACTION_LABELS[id] ?? id;
    items.push({ id, text, durationMs: spec.durationMs });
  }
  return items;
}

export interface PreviewMotion {
  /** 相对舞台中心的水平偏移（px，向右为正）。 */
  readonly x: number;
  /** 相对舞台地面的垂直偏移（px，向上为负，0 为地面）。 */
  readonly y: number;
  readonly velocityX: number;
  readonly velocityY: number;
  readonly locomotion: PetSnapshot['locomotion'];
  readonly facing: AvatarFacing;
}

export const REST_PREVIEW_MOTION: PreviewMotion = {
  x: 0,
  y: 0,
  velocityX: 0,
  velocityY: 0,
  locomotion: 'still',
  facing: 'left',
};

/** 预览舞台最高可抬离地面的距离（px），配合舞台顶部留白保证大号形象也不被裁切。 */
export const PREVIEW_MAX_LIFT_PX = 48;
/** 预览角色半宽留白（px），避免走到或拖出圆角边框。 */
const PREVIEW_MARGIN_X = 86;
/** 预览自由落体重力加速度（px/s²），与桌面窗口手感接近。 */
const PREVIEW_GRAVITY = 2200;
const PREVIEW_MAX_FALL_SPEED = 1400;
/** 进入拖拽态的最小指针位移（px）；小于该值按摸头/戳身点击处理。 */
export const PREVIEW_DRAG_THRESHOLD_PX = 5;

export function previewHorizontalLimit(stageWidth: number): number {
  return Math.max(0, Math.floor(stageWidth / 2 - PREVIEW_MARGIN_X));
}

export function clampPreviewPosition(
  x: number,
  y: number,
  stageWidth: number,
  maxLift = PREVIEW_MAX_LIFT_PX,
): { readonly x: number; readonly y: number } {
  const limit = previewHorizontalLimit(stageWidth);
  return {
    x: Math.max(-limit, Math.min(limit, x)),
    y: Math.max(-maxLift, Math.min(0, y)),
  };
}

/** 松手后进入下落或直接贴地。 */
export function releasePreviewDrag(motion: PreviewMotion, reducedMotion: boolean): PreviewMotion {
  if (reducedMotion || motion.y >= -2) {
    return {
      ...motion,
      y: 0,
      velocityX: 0,
      velocityY: 0,
      locomotion: 'still',
    };
  }
  return {
    ...motion,
    velocityX: Math.max(-420, Math.min(420, motion.velocityX * 0.35)),
    velocityY: Math.max(-220, Math.min(420, motion.velocityY * 0.25)),
    locomotion: 'falling',
  };
}

/** 推进一步舞台自由落体；触底时返回 landed=true 以便渲染器触发落地缓冲。 */
export function stepPreviewFall(
  motion: PreviewMotion,
  dtSec: number,
  stageWidth: number,
): { readonly motion: PreviewMotion; readonly landed: boolean } {
  if (motion.locomotion !== 'falling') return { motion, landed: false };
  const dt = Math.min(0.05, Math.max(0, dtSec));
  const limit = previewHorizontalLimit(stageWidth);
  let vx = motion.velocityX * Math.exp(-3 * dt);
  let x = motion.x + vx * dt;
  if (x < -limit || x > limit) {
    x = Math.max(-limit, Math.min(limit, x));
    vx *= -0.35;
  }
  const vy = Math.min(PREVIEW_MAX_FALL_SPEED, motion.velocityY + PREVIEW_GRAVITY * dt);
  const y = motion.y + vy * dt;
  const facing: AvatarFacing = Math.abs(vx) > 30 ? (vx < 0 ? 'left' : 'right') : motion.facing;
  if (y >= 0) {
    return {
      motion: {
        x,
        y: 0,
        velocityX: 0,
        velocityY: 0,
        locomotion: 'still',
        facing,
      },
      landed: true,
    };
  }
  return {
    motion: {
      x,
      y,
      velocityX: vx,
      velocityY: vy,
      locomotion: 'falling',
      facing,
    },
    landed: false,
  };
}

export interface PreviewWalkPlan {
  /** 巡步阶段：先向左走到底，再向右走到底，最后走回中心停下。 */
  readonly leg: 'left' | 'right' | 'center';
  readonly speed: number;
}

/** 推进一步舞台巡步：走完「左 → 右 → 回中」一圈后自动停步回正。 */
export function stepPreviewWalk(
  motion: PreviewMotion,
  plan: PreviewWalkPlan,
  dtSec: number,
  stageWidth: number,
): { readonly motion: PreviewMotion; readonly plan: PreviewWalkPlan | null } {
  const limit = Math.min(180, previewHorizontalLimit(stageWidth));
  if (limit < 24) {
    return {
      motion: { ...motion, x: 0, y: 0, velocityX: 0, velocityY: 0, locomotion: 'still' },
      plan: null,
    };
  }
  const dt = Math.min(0.05, Math.max(0, dtSec));
  const target = plan.leg === 'left' ? -limit : plan.leg === 'right' ? limit : 0;
  const delta = target - motion.x;
  const step = Math.max(40, plan.speed) * dt;
  if (Math.abs(delta) <= step) {
    const nextLeg = plan.leg === 'left' ? 'right' : plan.leg === 'right' ? 'center' : null;
    if (nextLeg === null) {
      return {
        motion: {
          x: 0,
          y: 0,
          velocityX: 0,
          velocityY: 0,
          locomotion: 'still',
          facing: motion.facing,
        },
        plan: null,
      };
    }
    const nextFacing: AvatarFacing = nextLeg === 'right' ? 'right' : 'left';
    return {
      motion: {
        x: target,
        y: 0,
        velocityX: nextFacing === 'right' ? plan.speed : -plan.speed,
        velocityY: 0,
        locomotion: 'walking',
        facing: nextFacing,
      },
      plan: { ...plan, leg: nextLeg },
    };
  }
  const dir = Math.sign(delta);
  const facing: AvatarFacing = dir < 0 ? 'left' : 'right';
  return {
    motion: {
      x: motion.x + dir * step,
      y: 0,
      velocityX: dir * plan.speed,
      velocityY: 0,
      locomotion: 'walking',
      facing,
    },
    plan,
  };
}

/** 构造传给 AvatarStage 的轻量快照：只用于预览渲染，不涉及真实 Electron 窗口坐标。 */
export function previewSnapshotOf(
  state: PetState,
  motion: PreviewMotion,
  dragging: boolean,
): PetSnapshot {
  return {
    state,
    bounds: { x: Math.round(motion.x), y: Math.round(motion.y), width: 152, height: 152 },
    displayId: 0,
    displayCount: 1,
    scaleFactor: 1,
    clickThrough: false,
    dragging,
    velocityX: Math.round(motion.velocityX),
    velocityY: Math.round(motion.velocityY),
    locomotion: dragging ? 'still' : motion.locomotion,
    facing: motion.facing,
  };
}
