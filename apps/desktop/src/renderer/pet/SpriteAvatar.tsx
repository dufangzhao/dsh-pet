/**
 * 雪碧图形象：一个裁切窗口 + 一张横向排列的帧图。
 *
 * 为什么不用 Canvas：窗口本身就是透明的，<img> 交给合成器就能拿到
 * GPU 平移，既不用自己管 devicePixelRatio，也不会因为重绘整窗而闪。
 * 帧推进与姿态都写在同一个 rAF 里，但直接改元素样式，不走 setState：
 * 60fps 的 React 重渲染会把整个桌宠窗口（气泡、菜单）一起拖着走。
 *
 * 物理与动作全部来自 avatar-physics.ts 的纯函数；这里只负责把结果写进
 * transform。`reducedMotion` 时不启动 rAF，停在首帧与静止姿态。
 */
import type {
  AvatarClipSpec,
  AvatarPackDescriptor,
  PetPreferences,
  PetSnapshot,
  PetState,
} from '@pet/contracts';
import { useLayoutEffect, useRef } from 'react';

// 裁剪/帧条/镜像规则跟着组件走：桌面窗口与设置台预览都要这一份。
import './sprite-avatar.css';

import {
  DIZZY_MIN_VELOCITY,
  HOVER_POP_MS,
  LAND_SQUASH_MS,
  REST_POSE,
  REST_SWING,
  actionProgress,
  avatarFrameGap,
  avatarMotionPose,
  composePose,
  hoverBounce,
  landSquash,
  nextAvatarFrame,
  proceduralPose,
  smoothMotionPose,
  stepSwing,
  updateLanding,
  type ActiveAction,
  type AvatarPose,
  type LandingState,
  type SwingState,
} from './avatar-physics.js';
import type { PetExpression } from './expression.js';

/** 选片依据：全部来自同一帧的快照与本地互动状态。 */
export interface ClipChoice {
  /** 正在播放的动作 clip（程序化动作为 null）。 */
  readonly actionClip: AvatarClipSpec | null;
  readonly dragging: boolean;
  readonly locomotion: PetSnapshot['locomotion'];
  readonly expression: PetExpression;
  readonly state: PetState;
  readonly facing: 'left' | 'right';
}

export interface ClipSelection {
  readonly clip: AvatarClipSpec;
  /** 用 assetUrls 取图；缺失时调用方退回 SVG。 */
  readonly src: string | null;
  /** 这一帧要水平镜像（夹在 defaultFacing 与当前朝向之间）。 */
  readonly mirrored: boolean;
  /** 命中的优先级层，测试与排查都靠它。 */
  readonly layer: 'action' | 'grab' | 'walk' | 'expression' | 'state' | 'idle';
}

function mirrorOf(clip: AvatarClipSpec, facing: 'left' | 'right'): boolean {
  return clip.defaultFacing !== undefined && clip.defaultFacing !== facing;
}

/**
 * 选片优先级（从上到下，先命中先用）：
 * 当前动作 clip → 晕（dizzy）→ 拎起或下落（states.grab）→ 走动（states.walk）
 * → 其它非 neutral 表情 → 当前桌宠状态（states[petState]）→ 待机（states.idle）。
 *
 * dizzy 排在 grab 前面：被拎着左右晃到晕，画面上必须马上晕，
 * 不能因为"还拎在手里"就继续显示 grab 帧。
 */
export function selectAvatarClip(
  pack: Pick<AvatarPackDescriptor, 'manifest' | 'assetUrls'>,
  choice: ClipChoice,
): ClipSelection | null {
  const { manifest, assetUrls } = pack;
  const pick = (
    clip: AvatarClipSpec | undefined,
    layer: ClipSelection['layer'],
  ): ClipSelection | null =>
    clip === undefined
      ? null
      : {
          clip,
          src: assetUrls[clip.src] ?? null,
          mirrored: mirrorOf(clip, choice.facing),
          layer,
        };

  const candidates: readonly (ClipSelection | null)[] = [
    pick(choice.actionClip ?? undefined, 'action'),
    choice.expression === 'dizzy' ? pick(manifest.expressions.dizzy, 'expression') : null,
    choice.dragging || choice.locomotion === 'falling' ? pick(manifest.states.grab, 'grab') : null,
    choice.locomotion === 'walking' ? pick(manifest.states.walk, 'walk') : null,
    choice.expression === 'neutral'
      ? null
      : pick(manifest.expressions[choice.expression], 'expression'),
    pick(manifest.states[choice.state], 'state'),
    pick(manifest.states.idle, 'idle'),
  ];
  return candidates.find((candidate) => candidate !== null) ?? null;
}

/**
 * 当前这一帧是不是水平镜像。
 *
 * App 拿它把命中区一起翻过来：画面上鱼朝右、命中区还留在朝左的位置，
 * 摸头和戳身体就会落到角色的另一半身上。非雪碧图包永远不镜像。
 */
export function avatarMirrored(
  pack: Pick<AvatarPackDescriptor, 'manifest' | 'assetUrls'> | null,
  choice: ClipChoice,
): boolean {
  if (pack === null || pack.manifest.renderer !== 'sprite') return false;
  return selectAvatarClip(pack, choice)?.mirrored ?? false;
}

export interface SpriteAvatarProps {
  pack: AvatarPackDescriptor;
  state: PetState;
  expression: PetExpression;
  snapshot: PetSnapshot | null;
  dragging: boolean;
  reducedMotion: boolean;
  frameRate?: PetPreferences['frameRate'];
  lockFps?: boolean;
  hovered?: boolean;
  onLand?: (impactSpeed: number) => void;
  /** 当前动作；程序化动作也会在这里，用来叠姿态。 */
  action: ActiveAction | null;
  name?: string | null;
  /** 供 App 量命中区；元素随渲染器不同而不同。 */
  register?: (element: HTMLDivElement | null) => void;
  /**
   * 桌面桌宠是键盘可达的按钮；设置台预览外面已经有一层真按钮，
   * 传 false 就不再声明角色语义，避免按钮套按钮与多余的 Tab 停靠点。
   */
  interactive?: boolean;
  onPointerDown?: (event: React.PointerEvent<HTMLDivElement>) => void;
  onLostPointerCapture?: (event: React.PointerEvent<HTMLDivElement>) => void;
  onDoubleClick?: (event: React.MouseEvent<HTMLDivElement>) => void;
  onContextMenu?: (event: React.MouseEvent<HTMLDivElement>) => void;
  onKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  /** 拖拽中速度方向反转了一次，带上这一帧的速度；要不要算"晕"由 App 判定。 */
  onShake?: (velocityX: number) => void;
}

/** 把姿态写进元素：只用 transform，不触发重排。 */
function applyPose(element: HTMLElement, pose: AvatarPose): void {
  element.style.transform =
    `translate3d(${pose.offsetX.toFixed(2)}px, ${pose.offsetY.toFixed(2)}px, 0) ` +
    `rotate(${pose.tiltDeg.toFixed(2)}deg) ` +
    `scale(${pose.scaleX.toFixed(4)}, ${pose.scaleY.toFixed(4)}) ` +
    `rotate(${pose.spinDeg.toFixed(2)}deg)`;
}

/**
 * 当前动作在这一刻的程序化姿态；没有动作或已过期就是 null。
 *
 * `nowMs` 必须与 `ActiveAction.startedAtMs` 同一个时钟——App 用 Date.now()
 * 记的开始时刻，所以这里也只能收 Date.now() 域的时间。收成参数是为了能
 * 在测试里直接验证"同一个 Date.now() 域里进度是有效的"。
 */
export function spriteActionPose(
  action: ActiveAction | null,
  sizePx: number,
  nowMs: number,
): AvatarPose | null {
  if (action === null) return null;
  const progress = actionProgress(action, nowMs);
  const preset = action.spec.procedural;
  if (progress === null || preset === undefined) return null;
  return proceduralPose(preset, progress, sizePx);
}

export function SpriteAvatar({
  pack,
  state,
  expression,
  snapshot,
  dragging,
  reducedMotion,
  frameRate = '60',
  lockFps = false,
  hovered = false,
  onLand,
  action,
  name = null,
  register,
  interactive = true,
  onPointerDown,
  onLostPointerCapture,
  onDoubleClick,
  onContextMenu,
  onKeyDown,
  onShake,
}: SpriteAvatarProps): React.JSX.Element | null {
  const poseRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLImageElement | null>(null);
  const locomotion = snapshot?.locomotion ?? 'still';
  const facing = snapshot?.facing ?? 'left';
  const selection = selectAvatarClip(pack, {
    actionClip: action?.spec.clip ?? null,
    dragging,
    locomotion,
    expression,
    state,
    facing,
  });
  const clip = selection?.clip ?? null;
  const mirrored = selection?.mirrored ?? false;
  const physics = pack.manifest.physics;
  const velocityX = snapshot?.velocityX ?? 0;
  const velocityY = snapshot?.velocityY ?? 0;
  const hasSheet = selection?.src != null;

  const currentFrame = {
    dragging,
    locomotion,
    facing,
    state,
    expression,
    action,
    velocityX,
    velocityY,
    clip,
    onShake,
    physics,
    frameRate,
    lockFps,
    hovered,
    reducedMotion,
  };
  const latest = useRef(currentFrame);
  const landing = useRef<LandingState>({
    dragging,
    locomotion,
    peakFallSpeed: 0,
    rebound: null,
  });
  const hoverAt = useRef(-Infinity);
  const wasHovered = useRef(false);

  // 快照可以比绘制频繁。在提交时记录速度峰值和边沿，即使关闭动效也能换触地帧。
  useLayoutEffect(() => {
    const next = updateLanding(landing.current, {
      locomotion,
      dragging,
      velocityY,
      reducedMotion,
      now: performance.now(),
      amp: physics.landSquashAmp,
    });
    landing.current = next;
    if (next.impactSpeed !== null) onLand?.(next.impactSpeed);
  }, [dragging, locomotion, velocityY, reducedMotion, physics.landSquashAmp, onLand]);

  useLayoutEffect(() => {
    if (reducedMotion) hoverAt.current = -Infinity;
    else if (hovered && !wasHovered.current) hoverAt.current = performance.now();
    wasHovered.current = hovered;
  }, [hovered, reducedMotion]);

  useLayoutEffect(() => {
    latest.current = currentFrame;
  });

  useLayoutEffect(() => {
    const sheet = sheetRef.current;
    if (sheet !== null) sheet.style.transform = 'translate3d(0, 0, 0)';
  }, [clip, hasSheet]);

  useLayoutEffect(() => {
    const poseElement = poseRef.current;
    const sheet = sheetRef.current;
    if (poseElement === null || sheet === null) return;
    let size = poseElement.clientWidth || 320;

    if (reducedMotion) {
      applyPose(poseElement, REST_POSE);
      sheet.style.transform = 'translate3d(0, 0, 0)';
      return;
    }

    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            size = poseElement.clientWidth || size;
          });
    observer?.observe(poseElement);

    let frameId = 0;
    let last = performance.now();
    const started = last;
    let dueAt = last;
    let lastGap: number | null = null;
    let frame = -1;
    let clipStartedAt = last;
    let playing: AvatarClipSpec | null = null;
    let swing: SwingState = REST_SWING;
    let motion = REST_POSE;
    let shakeSign = 0;

    const step = (now: number): void => {
      const current = latest.current;
      const rebound = landing.current.rebound;
      const landingAge = rebound === null ? Infinity : now - rebound.at;
      const hoverAge = now - hoverAt.current;
      const gap = avatarFrameGap({
        ...current,
        squash: rebound !== null && landingAge < LAND_SQUASH_MS ? rebound.amp : 0,
        hoverPop: hoverAge < HOVER_POP_MS ? 1 : 0,
      });
      if (gap === null) return;
      frameId = requestAnimationFrame(step);
      if (gap !== lastGap) {
        dueAt = now;
        lastGap = gap;
      }
      const next = nextAvatarFrame(now, dueAt, gap);
      if (next === null) return;
      dueAt = next;
      const delta = Math.max(0, now - last);
      last = now;
      const activeClip = current.clip;

      if (activeClip !== playing) {
        playing = activeClip;
        frame = -1;
        clipStartedAt = now;
      }

      if (activeClip !== null) {
        const elapsedFrames = Math.floor(((now - clipStartedAt) * activeClip.fps) / 1000);
        const index = activeClip.loop
          ? elapsedFrames % activeClip.frames
          : Math.min(elapsedFrames, activeClip.frames - 1);
        if (index !== frame) {
          frame = index;
          sheet.style.transform = `translate3d(${(-frame * 100) / activeClip.frames}%, 0, 0)`;
        }
      }

      // 晃动检测：只读主进程上报的速度，渲染器不自己猜光标轨迹。
      if (current.dragging) {
        const sign =
          Math.abs(current.velocityX) < DIZZY_MIN_VELOCITY ? 0 : current.velocityX < 0 ? -1 : 1;
        if (sign !== 0 && shakeSign !== 0 && sign !== shakeSign)
          current.onShake?.(current.velocityX);
        if (sign !== 0) shakeSign = sign;
      } else {
        shakeSign = 0;
      }

      swing = stepSwing(
        swing,
        {
          velocityX: current.velocityX,
          dragging: current.dragging,
          dtMs: delta,
          reducedMotion: false,
        },
        current.physics,
      );

      // 动作进度用 Date.now()：ActiveAction.startedAtMs 是 Date.now() 记的
      // （App 与测试都这么写），这里用 performance.now() 会算出负的已过时间，
      // 程序化动作永远拿不到进度，看起来就是"点了没反应"。
      // 真触地的压缩由速度决定，land 动作只叠加姿态图。
      const procedural =
        rebound?.impact && landingAge < LAND_SQUASH_MS && current.action?.id === 'land'
          ? null
          : spriteActionPose(current.action, size, Date.now());
      motion = smoothMotionPose(
        motion,
        avatarMotionPose({ ...current, elapsedMs: now - started }, current.physics, size),
        delta,
      );
      const pop = hoverBounce(hoverAge);
      const pose = composePose({
        motion,
        swing,
        squash: rebound === null ? 0 : landSquash(landingAge, rebound.amp),
        procedural,
      });
      const popScale = 1 - 0.055 * pop;
      applyPose(poseElement, {
        ...pose,
        offsetY: pose.offsetY + size * 0.025 * pop,
        scaleX: pose.scaleX / popScale,
        scaleY: pose.scaleY * popScale,
      });
    };

    frameId = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frameId);
      observer?.disconnect();
    };
    // 只在换包或切换减少动画时重建循环；拖拽/动作/朝向都通过 latest 读取。
  }, [pack, hasSheet, reducedMotion]);

  if (clip === null || selection?.src == null) return null;

  const canvas = pack.manifest.canvas;
  return (
    <div
      ref={register}
      className="pet-sprite"
      {...(interactive
        ? {
            role: 'button' as const,
            tabIndex: 0,
            'aria-keyshortcuts': 'Enter Shift+F10',
            'aria-label': name === null || name === '' ? '桌宠角色' : `桌宠 ${name}`,
          }
        : { 'aria-hidden': true as const })}
      data-testid="pet-avatar"
      data-renderer="sprite"
      data-state={state}
      data-expression={expression}
      data-figure={pack.manifest.id}
      data-layer={selection.layer}
      data-mirrored={mirrored ? 'true' : 'false'}
      style={{
        aspectRatio: `${canvas.width} / ${canvas.height}`,
        ['--pet-sprite-frames' as string]: String(Math.max(1, clip.frames)),
        // 旋转支点用包自己声明的脚底线：绕画布底边转会多出那一条空白边。
        ['--pet-sprite-foot' as string]: `${(pack.manifest.anchors.footBaselineY * 100).toFixed(2)}%`,
      }}
      onPointerDown={onPointerDown}
      onLostPointerCapture={onLostPointerCapture}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
    >
      <div className="pet-sprite__pose" ref={poseRef}>
        <div className="pet-sprite__clip">
          <img
            ref={sheetRef}
            className="pet-sprite__sheet"
            src={selection.src}
            alt=""
            draggable={false}
            decoding="async"
          />
        </div>
      </div>
    </div>
  );
}
