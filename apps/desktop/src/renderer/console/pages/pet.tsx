/**
 * 桌宠页：桌宠本体、形象、桌面交互与动画性能，都收在这一栏。
 *
 * 形象不再写死两个：目录里有多少个形象包就画多少张卡片。内置包来自应用自身，
 * 用户包来自 `<userData>/avatars`；导入目录/ZIP 都由主进程弹原生文件框，
 * 渲染器只发动作、不传任何磁盘路径。
 *
 * 每一项都直接保存一次（带 expectedRevision 的 CAS）；失败时说明原因并保留宿主那一份，
 * 界面不保存"将要生效的值"。预览读的是同一份偏好，所以改完桌面那只就跟着变。
 */
import type {
  AvatarPackDescriptor,
  ApplicationPreferences,
  DesktopPresentationPreferences,
  PetGazeVector,
  PetState,
} from '@pet/contracts';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
} from 'react';

import { AvatarStage } from '../../pet/AvatarStage.js';
import { REST_DIZZY, stepDizzy, type ActiveAction } from '../../pet/avatar-physics.js';
import { EXPRESSION_VISIBLE_MS, type PetExpression } from '../../pet/expression.js';
import { avatarHitZones, hitZoneOf } from '../../pet/hit-regions.js';
import { petStateOf } from '../../shared/companion-state.js';
import type { AvatarView } from '../../shared/use-avatars.js';
import type { CompanionView } from '../../shared/use-companion.js';
import type { LocalPresentationView } from '../../shared/use-local-presentation.js';
import { avatarName, paletteLabel, sizeLabel } from '../labels.js';
import { Button, Card, Status } from '../minimal-ui/controls.js';
import { Icon } from '../minimal-ui/icons.js';
import { PET_PALETTES } from '../palettes.js';
import {
  PREVIEW_DRAG_THRESHOLD_PX,
  PREVIEW_EXPRESSIONS,
  PREVIEW_MAX_LIFT_PX,
  PREVIEW_POSES,
  REST_PREVIEW_MOTION,
  clampPreviewPosition,
  previewActionsForPack,
  previewSnapshotOf,
  releasePreviewDrag,
  stepPreviewFall,
  stepPreviewWalk,
  type PreviewMotion,
  type PreviewWalkPlan,
} from './pet-preview-stage.js';

export interface PetPageProps {
  companion: CompanionView;
  presentation: LocalPresentationView;
  notify: (message: string, tone: 'ok' | 'danger') => void;
  /** 形象包目录；缺省时只画内置 SVG 的两个形态。 */
  avatars?: AvatarView;
}

type Preferences = Readonly<DesktopPresentationPreferences>;
type Save = (
  patch: Partial<DesktopPresentationPreferences>,
  label: string,
  expectedRevision?: number,
) => Promise<boolean>;

const PALETTES: readonly ApplicationPreferences['palette'][] = [
  'morning',
  'lavender',
  'pine',
  'orange',
];
const SIZES = ['small', 'normal', 'large'] as const;
const ROAM: readonly { value: ApplicationPreferences['roam']; text: string }[] = [
  { value: 'calm', text: '安静走动' },
  { value: 'free', text: '自由走动' },
  { value: 'off', text: '原地待着' },
];
/** 帧率档位只列真跑得起来的几挡；`unlimited` 交给渲染器自己顶到显示器刷新率。 */
const FRAME_RATES: readonly { value: ApplicationPreferences['frameRate']; text: string }[] = [
  { value: '60', text: '60 FPS' },
  { value: '120', text: '120 FPS' },
  { value: '144', text: '144 FPS' },
  { value: 'unlimited', text: '不限' },
];

/** 内置 SVG 形象在目录里也要有卡片：它们不依赖任何磁盘文件。 */
const BUILTIN_FIGURES: readonly { id: string; name: string; description: string }[] = [
  { id: 'minimal', name: '简约', description: '最轻的矢量角色，带两只耳朵。' },
  { id: 'round', name: '圆头', description: '正圆的矢量角色，安静克制。' },
];

interface FigureCardView {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly origin: 'builtin' | 'user';
  readonly previewUrl: string | null;
}

/**
 * 卡片来源：目录里的每个包一张，再补上目录没覆盖到的内置 SVG。
 *
 * 顺序固定成"当前选中的最前，其余内置在前、自定义在后"，
 * 换一次形象不会让卡片跳位置。
 */
export function figureCards(
  packs: readonly AvatarPackDescriptor[],
  selected: string,
): readonly FigureCardView[] {
  const cards: FigureCardView[] = packs.map((pack) => ({
    id: pack.manifest.id,
    name: pack.manifest.name,
    // 内置 SVG 包的 description 是空的（它们不是磁盘上的素材包）：
    // 这时用卡片自带的说明，免得网格里出现一行空注释。
    description:
      pack.manifest.description ||
      (BUILTIN_FIGURES.find((figure) => figure.id === pack.manifest.id)?.description ?? ''),
    origin: pack.origin,
    previewUrl: pack.previewUrl,
  }));
  for (const figure of BUILTIN_FIGURES) {
    if (!cards.some((card) => card.id === figure.id))
      cards.push({ ...figure, origin: 'builtin', previewUrl: null });
  }
  return cards.sort((a, b) => {
    if (a.id === selected) return -1;
    if (b.id === selected) return 1;
    if (a.origin !== b.origin) return a.origin === 'builtin' ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-Hans-CN');
  });
}

/** 选中的包是不是 SVG：只有 SVG 才吃配色色块，骨骼与雪碧图的颜色已经画在素材里。 */
export function paletteApplies(pack: AvatarPackDescriptor | null, figure: string): boolean {
  if (pack === null) return figure !== 'dafeiyu';
  return pack.manifest.renderer === 'svg';
}

/**
 * 预览区的指针位置换算成归一化视线：中心是 (0, 0)，向右、向上为正。
 * 指针移出预览区时夹在 [-1, 1]，零尺寸不产出 NaN。
 */
export function gazeFromPointer(
  bounds: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  },
  point: { readonly x: number; readonly y: number },
): PetGazeVector {
  const offset = (value: number, size: number): number =>
    size > 0 ? Math.max(-1, Math.min(1, (value / size) * 2 - 1)) : 0;
  const x = offset(point.x - bounds.left, bounds.width);
  const vertical = offset(point.y - bounds.top, bounds.height);
  return { x, y: vertical === 0 ? 0 : -vertical };
}

/**
 * 删掉当前选中的自定义包，并把形态写回内置形象。
 *
 * 顺序是硬的：先删、再存、最后才报结果。反过来先报"已切回"而保存失败，
 * 用户看到的就是一句假话——记录里仍然指向一个已经不存在的 id。
 */
export async function removeSelectedPack(
  remove: () => Promise<boolean>,
  saveFigure: (figure: string) => Promise<boolean>,
  notify: (message: string, tone: 'ok' | 'danger') => void,
): Promise<void> {
  if (!(await remove())) return;
  const saved = await saveFigure('minimal');
  notify(
    saved ? '已删除并切回默认形象' : '已删除该形象包，但未能保存默认形象切换',
    saved ? 'ok' : 'danger',
  );
}

const PREVIEW_EXPRESSION_MS = 3500;

interface PreviewDragSession {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  startOffsetX: number;
  startOffsetY: number;
  lastClientX: number;
  lastClientY: number;
  lastTime: number;
  moved: boolean;
}

export function PetPage({ companion, presentation, notify, avatars }: PetPageProps): JSX.Element {
  const preferences = presentation.snapshot?.preferences ?? null;
  const disabled = presentation.saving || !presentation.available;

  const save: Save = async (patch, label, expectedRevision) => {
    const ok = await presentation.save(patch, expectedRevision);
    if (!ok) notify(`这个选择没有写进去：${label}`, 'danger');
    return ok;
  };

  if (preferences === null) {
    return (
      <Card title="桌宠">
        <p className="row__value" role="status">
          {presentation.loading ? '正在读取外观记录…' : '这台机器没有可用的外观记录。'}
        </p>
        {presentation.error === null ? null : (
          <p className="field__error" role="alert">
            {presentation.error}
          </p>
        )}
      </Card>
    );
  }

  return (
    <>
      <PreviewCard
        companion={companion}
        presentation={presentation}
        preferences={preferences}
        save={save}
        {...(avatars === undefined ? {} : { avatars })}
      />
      <FigureSettingsCard
        preferences={preferences}
        disabled={disabled}
        save={save}
        notify={notify}
        presentation={presentation}
        {...(avatars === undefined ? {} : { avatars })}
      />
      <BehaviorCard preferences={preferences} disabled={disabled} save={save} />
      {presentation.notice === null ? null : (
        <p className="field__error" role="alert">
          {presentation.notice}
        </p>
      )}
      {presentation.error === null ? null : (
        <p className="field__error" role="alert">
          {presentation.error}
        </p>
      )}
    </>
  );
}

/** 卡一：预览就是桌面那一只，明暗、姿态、摸头/拎起/晃晕/走动与表情动作都可就地实试。 */
function PreviewCard({
  companion,
  presentation,
  preferences,
  save,
  avatars,
}: {
  companion: CompanionView;
  presentation: LocalPresentationView;
  preferences: Preferences;
  save: Save;
  avatars?: AvatarView;
}): JSX.Element {
  const palette = preferences.palette;
  const colors = PET_PALETTES[palette];
  const figure = preferences.figure;
  // 预览与桌面用同一份目录：预览里换形象，桌面上那一只也跟着换。
  const activePack = avatars?.resolve(figure) ?? null;
  const state = companion.state;
  const live = state === null ? 'idle' : petStateOf(state);
  const [pose, setPose] = useState<PetState | null>(null);
  const [night, setNight] = useState(false);
  const [expression, setExpression] = useState<PetExpression>('neutral');
  const [action, setAction] = useState<ActiveAction | null>(null);
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [walking, setWalking] = useState(false);
  const [motion, setMotion] = useState<PreviewMotion>(REST_PREVIEW_MOTION);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const petButtonRef = useRef<HTMLButtonElement | null>(null);
  // 视线只写 ref：鼠标划过预览不该让整页重渲染。
  const gazeRef = useRef<PetGazeVector | null>(null);
  const motionRef = useRef<PreviewMotion>(REST_PREVIEW_MOTION);
  const dragRef = useRef<PreviewDragSession | null>(null);
  const suppressClickRef = useRef(false);
  const walkPlanRef = useRef<PreviewWalkPlan | null>(null);
  const dizzyRef = useRef(REST_DIZZY);
  const exprTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const actionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const previewActions = useMemo(() => previewActionsForPack(activePack), [activePack]);
  const puppetReduced = preferences.reducedMotion && activePack?.manifest.renderer === 'puppet';
  const effectivePose = puppetReduced ? null : pose;
  const effectiveExpression: PetExpression = puppetReduced ? 'neutral' : expression;
  const effectiveAction = preferences.reducedMotion ? null : action;
  const effectiveWalking = preferences.reducedMotion ? false : walking;
  const desktop = presentation.snapshot?.desktop ?? null;
  const activeState = effectivePose ?? live;
  const snapshot = useMemo(
    () => previewSnapshotOf(activeState, motion, dragging),
    [activeState, motion, dragging],
  );

  const updateMotion = useCallback((next: PreviewMotion) => {
    motionRef.current = next;
    setMotion(next);
  }, []);

  const showExpression = useCallback((next: PetExpression, durationMs = PREVIEW_EXPRESSION_MS) => {
    if (exprTimerRef.current !== null) {
      clearTimeout(exprTimerRef.current);
      exprTimerRef.current = null;
    }
    setExpression(next);
    if (next === 'neutral') return;
    exprTimerRef.current = setTimeout(() => {
      exprTimerRef.current = null;
      setExpression('neutral');
    }, durationMs);
  }, []);

  const triggerAction = useCallback(
    (id: string) => {
      const spec = activePack?.manifest.actions[id];
      if (spec === undefined) return;
      if (actionTimerRef.current !== null) {
        clearTimeout(actionTimerRef.current);
        actionTimerRef.current = null;
      }
      const startedAtMs = Date.now();
      setAction({ id, spec, startedAtMs });
      if (spec.expression !== undefined) {
        showExpression(spec.expression, Math.max(spec.durationMs + 400, EXPRESSION_VISIBLE_MS));
      }
      actionTimerRef.current = setTimeout(() => {
        actionTimerRef.current = null;
        setAction((current) => (current?.startedAtMs === startedAtMs ? null : current));
      }, spec.durationMs);
    },
    [activePack, showExpression],
  );

  const stopWalk = useCallback(() => {
    walkPlanRef.current = null;
    setWalking(false);
    if (motionRef.current.locomotion === 'walking') {
      updateMotion({ ...motionRef.current, velocityX: 0, velocityY: 0, locomotion: 'still' });
    }
  }, [updateMotion]);

  const toggleWalk = useCallback(() => {
    if (preferences.reducedMotion) return;
    if (walkPlanRef.current !== null) {
      stopWalk();
      return;
    }
    dragRef.current = null;
    setDragging(false);
    setPose(null);
    const speed = activePack?.manifest.physics.walkSpeedPxPerSec ?? 90;
    walkPlanRef.current = { leg: 'left', speed };
    setWalking(true);
    updateMotion({
      ...motionRef.current,
      y: 0,
      velocityX: -speed,
      velocityY: 0,
      locomotion: 'walking',
      facing: 'left',
    });
  }, [activePack, preferences.reducedMotion, stopWalk, updateMotion]);

  const handleShake = useCallback(
    (velocityX: number) => {
      const next = stepDizzy(dizzyRef.current, velocityX, performance.now());
      dizzyRef.current = next.state;
      if (next.dizzy) showExpression('dizzy', 3000);
    },
    [showExpression],
  );

  const handleZoneTap = useCallback(
    (point: { readonly x: number; readonly y: number } | null) => {
      stopWalk();
      if (puppetReduced) return;
      const button = petButtonRef.current;
      const zone =
        point !== null && button !== null
          ? hitZoneOf(point, avatarHitZones(button.getBoundingClientRect(), activePack, figure))
          : null;
      if (zone === 'head') {
        showExpression('pat', EXPRESSION_VISIBLE_MS);
        if (activePack?.manifest.actions['pat'] !== undefined) triggerAction('pat');
        return;
      }
      showExpression('blush', EXPRESSION_VISIBLE_MS);
    },
    [activePack, figure, puppetReduced, showExpression, stopWalk, triggerAction],
  );

  // 舞台内的重力下落与左右巡步循环；仅在 locomotion 为 falling 或 walking 时运行。
  useEffect(() => {
    if (dragging || preferences.reducedMotion) return;
    if (motion.locomotion !== 'falling' && motion.locomotion !== 'walking') return;
    let frameId = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      const stageWidth = stageRef.current?.clientWidth ?? 480;
      const current = motionRef.current;
      if (current.locomotion === 'falling') {
        const { motion: next, landed } = stepPreviewFall(current, dt, stageWidth);
        updateMotion(next);
        if (!landed) frameId = requestAnimationFrame(tick);
        return;
      }
      if (current.locomotion === 'walking' && walkPlanRef.current !== null) {
        const { motion: next, plan } = stepPreviewWalk(
          current,
          walkPlanRef.current,
          dt,
          stageWidth,
        );
        walkPlanRef.current = plan;
        updateMotion(next);
        if (plan === null) {
          setWalking(false);
          return;
        }
        frameId = requestAnimationFrame(tick);
      }
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [dragging, motion.locomotion, preferences.reducedMotion, updateMotion]);

  // 切形象或开启减少动画时，清掉旧表情/动作计时器并把舞台复位到中心静止态。
  useEffect(() => {
    dragRef.current = null;
    walkPlanRef.current = null;
    dizzyRef.current = REST_DIZZY;
    suppressClickRef.current = false;
    if (actionTimerRef.current !== null) {
      clearTimeout(actionTimerRef.current);
      actionTimerRef.current = null;
    }
    setDragging(false);
    setWalking(false);
    setAction(null);
    if (preferences.reducedMotion) setPose(null);
    showExpression('neutral');
    updateMotion(REST_PREVIEW_MOTION);
  }, [figure, preferences.reducedMotion, showExpression, updateMotion]);

  // 卸载清理预览计时器。
  useEffect(() => {
    return () => {
      if (exprTimerRef.current !== null) clearTimeout(exprTimerRef.current);
      if (actionTimerRef.current !== null) clearTimeout(actionTimerRef.current);
    };
  }, []);

  const finishDrag = (event: React.PointerEvent<HTMLButtonElement>, cancelled: boolean) => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // 忽略已释放的指针捕获。
    }
    dizzyRef.current = REST_DIZZY;
    if (drag.moved) {
      // 只有正常 pointerup 后浏览器才会派发 click；cancel/lostcapture 不留抑制标记，免得吞掉后续键盘激活。
      if (!cancelled) suppressClickRef.current = true;
      setDragging(false);
      updateMotion(releasePreviewDrag(motionRef.current, preferences.reducedMotion || cancelled));
      return;
    }
    if (!cancelled) {
      suppressClickRef.current = true;
      handleZoneTap({ x: event.clientX, y: event.clientY });
    }
  };

  const liftRatio = Math.min(1, Math.max(0, -motion.y / PREVIEW_MAX_LIFT_PX));
  const groundStyle: CSSProperties = {
    transform: `translateX(${motion.x}px) scale(${(1 - liftRatio * 0.32).toFixed(3)})`,
    opacity: Number((1 - liftRatio * 0.55).toFixed(3)),
  };
  const petTransformStyle: CSSProperties | undefined =
    motion.x === 0 && motion.y === 0
      ? undefined
      : { transform: `translate3d(${motion.x}px, ${motion.y}px, 0)` };

  return (
    <Card title="实时预览与桌面显示" id="start-pet-card" testId="start-pet-card">
      {presentation.available ? null : (
        <p role="alert">
          <Status tone="warn">这台机器没有本地外观通道，下面的开关不会生效。</Status>
        </p>
      )}
      <div
        ref={stageRef}
        className="stage stage--wide"
        role="region"
        aria-label="桌宠预览"
        data-palette={palette}
        data-scene-dark={night ? 'true' : 'false'}
        data-dragging={dragging ? 'true' : 'false'}
        {...(effectivePose === null ? {} : { 'data-preview-pose': effectivePose })}
        data-testid="start-pet"
        onPointerMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          // 视线原点跟随角色当前在舞台内的位移，走动或拖到左右侧时眼神仍对准光标。
          gazeRef.current = gazeFromPointer(
            {
              left: rect.left + motionRef.current.x,
              top: rect.top + motionRef.current.y,
              width: rect.width,
              height: rect.height,
            },
            { x: event.clientX, y: event.clientY },
          );
        }}
        onPointerLeave={() => {
          gazeRef.current = null;
        }}
        style={
          {
            '--pet-body-top': colors.top,
            '--pet-body-bottom': colors.bottom,
            '--pet-face': colors.face,
            '--halo': colors.halo,
            '--pet-glow': `${preferences.glow * 0.18}px`,
          } as CSSProperties
        }
      >
        <button
          type="button"
          className="stage-theme"
          aria-label="切换预览场景明暗"
          aria-pressed={night}
          onClick={() => setNight((now) => !now)}
        >
          <Icon name={night ? 'moon' : 'sun'} size={16} />
        </button>
        <span className="stage-hint" aria-hidden="true">
          摸头 · 戳身 · 拎起晃晕 · 松手下落
        </span>
        <button
          ref={petButtonRef}
          type="button"
          className="stage__pet"
          data-size={preferences.size}
          data-figure={figure}
          data-dragging={dragging ? 'true' : 'false'}
          aria-label="互动预览：点击摸头或戳身，按住可拎起晃动并松手下落"
          data-testid="pet-poke"
          style={petTransformStyle}
          onPointerEnter={() => setHovered(true)}
          onPointerLeave={() => setHovered(false)}
          onPointerDown={(event) => {
            if (event.button !== 0 || dragRef.current !== null) return;
            suppressClickRef.current = false;
            dragRef.current = {
              pointerId: event.pointerId,
              startClientX: event.clientX,
              startClientY: event.clientY,
              startOffsetX: motionRef.current.x,
              startOffsetY: motionRef.current.y,
              lastClientX: event.clientX,
              lastClientY: event.clientY,
              lastTime: performance.now(),
              moved: false,
            };
            if (!preferences.reducedMotion) {
              try {
                event.currentTarget.setPointerCapture?.(event.pointerId);
              } catch {
                // 某些合成指针事件不支持 capture，仍可继续按普通移动处理。
              }
            }
          }}
          onPointerMove={(event) => {
            const drag = dragRef.current;
            if (drag === null || drag.pointerId !== event.pointerId) return;
            const dx = event.clientX - drag.startClientX;
            const dy = event.clientY - drag.startClientY;
            if (!drag.moved) {
              if (preferences.reducedMotion || Math.hypot(dx, dy) < PREVIEW_DRAG_THRESHOLD_PX) {
                return;
              }
              drag.moved = true;
              walkPlanRef.current = null;
              setWalking(false);
              setDragging(true);
            }
            const now = performance.now();
            const dtSec = Math.max(0.008, (now - drag.lastTime) / 1000);
            const rawVx = (event.clientX - drag.lastClientX) / dtSec;
            const rawVy = (event.clientY - drag.lastClientY) / dtSec;
            drag.lastClientX = event.clientX;
            drag.lastClientY = event.clientY;
            drag.lastTime = now;
            const stageWidth = stageRef.current?.clientWidth ?? 480;
            const clamped = clampPreviewPosition(
              drag.startOffsetX + dx,
              drag.startOffsetY + dy,
              stageWidth,
            );
            const prev = motionRef.current;
            const smoothVx = prev.velocityX + (rawVx - prev.velocityX) * 0.45;
            const smoothVy = prev.velocityY + (rawVy - prev.velocityY) * 0.45;
            updateMotion({
              x: clamped.x,
              y: clamped.y,
              velocityX: smoothVx,
              velocityY: smoothVy,
              locomotion: 'still',
              facing: Math.abs(smoothVx) > 20 ? (smoothVx < 0 ? 'left' : 'right') : prev.facing,
            });
          }}
          onPointerUp={(event) => finishDrag(event, false)}
          onPointerCancel={(event) => finishDrag(event, true)}
          onLostPointerCapture={(event) => finishDrag(event, true)}
          onClick={(event) => {
            // 键盘 Enter / Space 触发的 click 始终 detail === 0，不被指针拖拽标记吞掉。
            if (event.detail !== 0 && suppressClickRef.current) {
              suppressClickRef.current = false;
              return;
            }
            suppressClickRef.current = false;
            handleZoneTap(null);
          }}
        >
          <AvatarStage
            state={activeState}
            expression={effectiveExpression}
            figure={figure}
            pack={activePack}
            name={state?.snapshot?.agent.name ?? null}
            snapshot={snapshot}
            dragging={dragging}
            hovered={hovered}
            action={effectiveAction}
            onShake={handleShake}
            // 外面这层已经是真按钮：里面不再声明按钮语义，避免嵌套与多余 Tab 停靠点。
            interactive={false}
            // 预览与桌面同一份偏好：帧率、锁定与减少动画都保持一致。
            reducedMotion={preferences.reducedMotion}
            frameRate={preferences.frameRate}
            lockFps={preferences.lockFps}
            // 设置台预览用自己的指针位置跟踪视线，和桌面那只读主进程的全屏视线互不影响。
            gazeRef={gazeRef}
          />
        </button>
        <span className="stage__ground" style={groundStyle} aria-hidden="true" />
        <div className="stage-toolbar" role="group" aria-label="预览状态">
          {PREVIEW_POSES.map((option) => (
            <button
              key={option.pose}
              type="button"
              className="stage-tool"
              aria-label={option.label}
              aria-pressed={effectivePose === option.pose}
              disabled={puppetReduced && option.pose !== 'idle'}
              title={
                puppetReduced && option.pose !== 'idle'
                  ? '开启减少动画时骨骼形象保持静止待机'
                  : option.label
              }
              onClick={() => {
                stopWalk();
                showExpression('neutral');
                setPose((now) => (now === option.pose ? null : option.pose));
              }}
            >
              <Icon name={option.icon} size={14} className="stage-tool__icon" />
              <span>{option.text}</span>
            </button>
          ))}
          <span className="stage-toolbar__sep" aria-hidden="true" />
          <button
            type="button"
            className="stage-tool"
            aria-label="预览走动"
            aria-pressed={effectiveWalking}
            disabled={preferences.reducedMotion}
            data-testid="preview-walk"
            title={
              preferences.reducedMotion ? '开启减少动画时暂停走动预览' : '在预览舞台中左右走动'
            }
            onClick={toggleWalk}
          >
            <Icon name="pose-walk" size={14} className="stage-tool__icon" />
            <span>走动</span>
          </button>
        </div>
      </div>

      <div className="preview-showcase" aria-label="预览表情与动作">
        <div
          className="preview-showcase__row"
          role="group"
          aria-label="试看表情"
          data-testid="preview-expressions"
        >
          <span className="preview-showcase__label">表情</span>
          <div className="preview-showcase__chips">
            {PREVIEW_EXPRESSIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                className="preview-chip"
                data-testid={`preview-expr-${item.id}`}
                aria-pressed={effectiveExpression === item.id}
                disabled={puppetReduced && item.id !== 'neutral'}
                title={
                  puppetReduced && item.id !== 'neutral'
                    ? '开启减少动画时骨骼形象保持默认静止表情'
                    : undefined
                }
                onClick={() => {
                  stopWalk();
                  showExpression(item.id);
                }}
              >
                {item.text}
              </button>
            ))}
          </div>
        </div>
        {previewActions.length === 0 ? null : (
          <div
            className="preview-showcase__row"
            role="group"
            aria-label="试播动作"
            data-testid="preview-actions"
          >
            <span className="preview-showcase__label">动作</span>
            <div className="preview-showcase__chips">
              {previewActions.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="preview-chip"
                  data-testid={`preview-action-${item.id}`}
                  aria-pressed={effectiveAction?.id === item.id}
                  disabled={preferences.reducedMotion}
                  onClick={() => {
                    stopWalk();
                    triggerAction(item.id);
                  }}
                >
                  {item.text}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="preview-window-actions">
        <Button
          variant="ghost"
          busy={presentation.saving}
          disabled={!presentation.available || desktop?.shown === false}
          icon={<Icon name="eye-off" />}
          data-testid="pet-hide"
          onClick={() => void save({ visible: false }, '在桌面隐藏')}
        >
          在桌面隐藏
        </Button>
        <Button
          variant="ghost"
          busy={presentation.saving}
          disabled={!presentation.available || desktop?.shown === true}
          icon={<Icon name="eye" />}
          data-testid="pet-show"
          onClick={() => void save({ visible: true }, '在桌面显示')}
        >
          在桌面显示
        </Button>
        <span className="row__value" role="status">
          {desktop === null ? '桌面状态未读取' : desktop.shown ? '正在桌面显示' : '当前隐藏'}
        </span>
      </div>
      <p className="row__value" data-testid="pet-figure-name">
        当前形象：{avatarName(figure, avatars?.packs ?? [])}
      </p>
    </Card>
  );
}

/** 卡二：换形象、导入/删除形象包、配色、大小与发光。 */
function FigureSettingsCard({
  preferences,
  disabled,
  save,
  avatars,
  notify,
  presentation,
}: {
  preferences: Preferences;
  disabled: boolean;
  save: Save;
  avatars?: AvatarView;
  notify: PetPageProps['notify'];
  presentation: LocalPresentationView;
}): JSX.Element {
  const packs = avatars?.packs ?? [];
  const selectedPack = avatars?.resolve(preferences.figure) ?? null;
  const cards = figureCards(packs, preferences.figure);
  const busy = avatars?.busy ?? false;
  const issues = avatars?.catalog?.issues ?? [];
  // 选中自定义包被删掉时，figure 会落到一个已经不存在的 id 上：这里主动写回内置值，
  // 让下一次读到的记录与屏幕上画的保持一致，而不是靠 resolve 每次兜底。
  const selectedMissing =
    avatars !== undefined &&
    avatars.available &&
    !avatars.loading &&
    packs.length > 0 &&
    !packs.some((pack) => pack.manifest.id === preferences.figure) &&
    !BUILTIN_FIGURES.some((figure) => figure.id === preferences.figure);

  return (
    <Card
      title="形象与外观"
      action={<Status>{presentation.saving ? '保存中…' : '本机呈现'}</Status>}
    >
      <fieldset className="field" disabled={disabled}>
        <legend className="field__label">形象</legend>
        <div className="figure-grid" data-testid="pref-figure">
          {cards.map((card) => (
            <label
              className="figure-card"
              key={card.id}
              data-selected={card.id === preferences.figure}
            >
              <input
                type="radio"
                name="figure"
                value={card.id}
                checked={card.id === preferences.figure}
                disabled={disabled}
                data-testid={`pref-figure-${card.id}`}
                onChange={() => void save({ figure: card.id }, '形象')}
              />
              <span className="figure-card__art" aria-hidden="true">
                {card.previewUrl === null ? (
                  <span className={`figure-card__glyph figure-card__glyph--${card.id}`} />
                ) : (
                  <img src={card.previewUrl} alt="" loading="lazy" decoding="async" />
                )}
              </span>
              <span className="figure-card__body">
                <span className="figure-card__name">
                  {card.name}
                  <span className="figure-card__badge">
                    {card.origin === 'builtin' ? '内置' : '自定义'}
                  </span>
                </span>
                <span className="figure-card__note">{card.description}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {avatars === undefined ? null : (
        <div className="figure-actions">
          <Button
            size="small"
            disabled={!avatars.available || busy}
            data-testid="avatar-import-folder"
            onClick={() => {
              void avatars.importFolder().then((ok) => {
                notify(ok ? '形象包已导入。' : '形象包没有导入。', ok ? 'ok' : 'danger');
              });
            }}
          >
            导入目录
          </Button>
          <Button
            size="small"
            disabled={!avatars.available || busy}
            data-testid="avatar-import-zip"
            onClick={() => {
              void avatars.importZip().then((ok) => {
                notify(ok ? '形象包已导入。' : '形象包没有导入。', ok ? 'ok' : 'danger');
              });
            }}
          >
            导入 ZIP
          </Button>
          <Button
            size="small"
            variant="ghost"
            disabled={!avatars.available}
            data-testid="avatar-open-folder"
            onClick={() => void avatars.openFolder()}
          >
            打开目录
          </Button>
          <Button
            size="small"
            variant="ghost"
            disabled={!avatars.available || busy}
            data-testid="avatar-refresh"
            onClick={() => avatars.refresh()}
          >
            刷新
          </Button>
        </div>
      )}

      {selectedPack?.origin === 'user' ? (
        <Button
          size="small"
          variant="danger"
          disabled={busy}
          data-testid="avatar-remove"
          onClick={() => {
            void removeSelectedPack(
              () => avatars?.remove(selectedPack.manifest.id) ?? Promise.resolve(false),
              (figure) => presentation.save({ figure }),
              notify,
            );
          }}
        >
          删除「{selectedPack.manifest.name}」
        </Button>
      ) : null}

      {avatars?.error == null ? null : (
        <p className="field__error" role="alert">
          {avatars.error}
        </p>
      )}
      {issues.length === 0 ? null : (
        <p className="field__note" role="status" data-testid="avatar-issues">
          {issues.length} 个形象包没能加载：
          {issues.map((issue) => `${issue.id}（${issue.reason}）`).join('、')}
        </p>
      )}
      {selectedMissing ? (
        <p className="field__note" role="status">
          当前选中的形象已不可用，已改用内置形象。
        </p>
      ) : null}

      {paletteApplies(selectedPack, preferences.figure) ? (
        <Segmented
          label="配色"
          name="palette"
          value={preferences.palette}
          options={PALETTES.map((value) => ({ value, text: paletteLabel(value) }))}
          disabled={disabled}
          testId="pref-palette"
          styleFor={(value) => ({
            background: PET_PALETTES[value].bottom,
            color: PET_PALETTES[value].face,
          })}
          onSelect={(value) => void save({ palette: value }, '配色')}
        />
      ) : null}
      <Segmented
        label="大小"
        name="size"
        value={preferences.size}
        options={SIZES.map((value) => ({ value, text: sizeLabel(value) }))}
        disabled={disabled}
        testId="pref-size"
        onSelect={(value) => void save({ size: value }, '大小')}
      />
      <RangeRow
        label="角色外发光"
        note="0 为不发光，数值越大边缘越亮。"
        min={0}
        max={16}
        unit=""
        value={preferences.glow}
        revision={presentation.snapshot?.revision}
        disabled={disabled}
        testId="pref-glow"
        onCommit={(next, expectedRevision) => save({ glow: next }, '角色外发光', expectedRevision)}
      />
    </Card>
  );
}

/** 卡三：桌面上的交互、重力与动画性能。 */
function BehaviorCard({
  preferences,
  disabled,
  save,
}: {
  preferences: Preferences;
  disabled: boolean;
  save: Save;
}): JSX.Element {
  return (
    <Card title="交互、重力与动画帧率">
      <div className="rows">
        <ToggleRow
          label="在桌面显示桌宠"
          checked={preferences.visible}
          disabled={disabled}
          testId="pref-visible"
          onChange={(next) => void save({ visible: next }, '在桌面显示')}
        />
        <ToggleRow
          label="保持置顶"
          note="关闭后，其他窗口会盖住桌宠。"
          checked={preferences.alwaysOnTop}
          disabled={disabled}
          testId="pref-always-on-top"
          onChange={(next) => void save({ alwaysOnTop: next }, '保持置顶')}
        />
        <ToggleRow
          label="全屏应用时允许点击桌宠"
          note={
            preferences.alwaysOnTop
              ? '开启后，其他应用全屏时桌宠仍保持在最上层并可点击；关闭后全屏应用优先，避免看视频或游戏时误触。'
              : '需先开启「保持置顶」。'
          }
          checked={!preferences.hideInFullscreen}
          disabled={disabled || !preferences.alwaysOnTop}
          testId="pref-fullscreen-clickable"
          onChange={(next) => void save({ hideInFullscreen: !next }, '全屏应用时允许点击桌宠')}
        />
        <ToggleRow
          label="允许拖动"
          note="拎起松开后会受重力下落并稳稳站回屏幕任务栏上。"
          checked={preferences.draggable}
          disabled={disabled}
          testId="pref-draggable"
          onChange={(next) => void save({ draggable: next }, '允许拖动')}
        />
      </div>

      <Segmented
        label="自主走动"
        name="roam"
        value={preferences.roam}
        options={ROAM}
        disabled={disabled}
        testId="pref-roam"
        onSelect={(value) => void save({ roam: value }, '自主走动')}
      />

      <Segmented
        label="目标动画帧率"
        note="走动、拎起、重力下落与互动时的目标渲染帧率。适用于骨骼与雪碧图形象（如大肥鱼）；简约/圆头等矢量形象不受此项影响。"
        name="frameRate"
        value={preferences.frameRate}
        options={FRAME_RATES}
        disabled={disabled}
        testId="pref-frame-rate"
        onSelect={(value) => void save({ frameRate: value }, '目标动画帧率')}
      />

      <div className="rows">
        <ToggleRow
          label="待机保持高帧率"
          note="关闭时静止待机自动降到 30 FPS 省电；开启后全程按目标帧率运行。仅适用于骨骼与雪碧图形象，矢量形象不受此项影响。"
          checked={preferences.lockFps}
          disabled={disabled}
          testId="pref-lock-fps"
          onChange={(next) => void save({ lockFps: next }, '待机保持高帧率')}
        />
        <ToggleRow
          label="减少动画"
          note="收起呼吸、弹跳与过渡，预览与桌面一起变安静。"
          checked={preferences.reducedMotion}
          disabled={disabled}
          testId="pref-reduced-motion"
          onChange={(next) => void save({ reducedMotion: next }, '减少动画')}
        />
      </div>
    </Card>
  );
}

/**
 * 开关行：名称、说明与开关在同一行，说明用 id 挂到控件上，
 * 读屏读到开关时能一起听到"为什么现在按不动"。
 *
 * 习惯页也用它——一份实现，两个页面同一套语义。
 */
export function ToggleRow({
  label,
  note,
  checked,
  disabled,
  testId,
  onChange,
}: {
  label: string;
  note?: string;
  checked: boolean;
  disabled: boolean;
  testId: string;
  onChange: (next: boolean) => void;
}): JSX.Element {
  const id = useId();
  const noteId = id + '-note';
  return (
    <label className="row">
      <span className="row__text">
        <span className="row__label">{label}</span>
        {note === undefined ? null : (
          <span className="row__desc" id={noteId}>
            {note}
          </span>
        )}
      </span>
      <span className="switch">
        <input
          type="checkbox"
          role="switch"
          data-testid={testId}
          checked={checked}
          disabled={disabled}
          {...(note === undefined ? {} : { 'aria-describedby': noteId })}
          onChange={(event) => onChange(event.target.checked)}
        />
        <i aria-hidden="true" />
      </span>
    </label>
  );
}

/**
 * 拖动时只改本地显示，松手才写；写的是这一份记录的 revision。
 *
 * `onDraft` 让调用方把"正在拖"的中间值拿去同步别的显示（气泡示例就是这样
 * 跟着字号立刻变的）；不给时草稿只活在滑杆自己这一格里。
 *
 * `onCommit` 返回是否真的写进去了：返回 false（冲突或失败）时草稿退回**最新的**
 * 权威值（`latestValueRef`，不是这次渲染闭包里那份旧的 `value`），滑杆与示例
 * 一起回到宿主真正持有的数字上。`commitSeqRef` 保证只有"最后一次改动"的回调
 * 有权回退：保存期间权威值刷新过一次，旧回调不能把新值倒写回旧值。
 *
 * `revision` 是编辑起始时的 CAS 基线：本次拖动/按键第一次改值时捕获，
 * 之后即使外部把记录改到更高 revision，也仍按用户动手时的基线提交。
 *
 * 只有 `draft !== value` 才提交：Tab/Shift+Tab 只是经过滑杆时松手，
 * 那一次既没改动也没必要写盘；提交过的值记下来，重复的 keyup/blur 不再重复发。
 */
export function RangeRow({
  label,
  note,
  min,
  max,
  unit,
  value,
  revision,
  disabled,
  testId,
  onDraft,
  onCommit,
}: {
  label: string;
  note?: string;
  min: number;
  max: number;
  unit: string;
  value: number;
  /** 权威记录的 CAS 修订号；编辑起始时捕获，提交时原样带上。 */
  revision?: number | undefined;
  disabled: boolean;
  testId: string;
  onDraft?: (next: number) => void;
  onCommit: (next: number, expectedRevision?: number) => Promise<boolean> | boolean | void;
}): JSX.Element {
  const id = useId();
  const noteId = id + '-note';
  const [draft, setDraft] = useState(value);
  /** 同步草稿值：松手/回退后即使在 React 提交重渲染前紧跟 blur，也绝不读到旧闭包里的数字。 */
  const draftRef = useRef(value);
  /** 上一次已同步到本控件与外部预览的权威值。 */
  const syncedValueRef = useRef(value);
  /** 最近一次的权威值：失败回退要回到宿主此刻真正持有的数字。 */
  const latestValueRef = useRef(value);
  latestValueRef.current = value;
  const latestRevisionRef = useRef(revision);
  latestRevisionRef.current = revision;
  const onDraftRef = useRef(onDraft);
  onDraftRef.current = onDraft;
  /** 每次权威值更新或用户开始新改动就自增；旧回调据此判断自己是否已过期。 */
  const commitSeqRef = useRef(0);
  /** 当前正在进行的保存序号；null 表示没有在途保存。 */
  const inFlightSeqRef = useRef<number | null>(null);
  /** 本次编辑的 CAS 基线；null 表示这次还没有改过值。 */
  const editRevisionRef = useRef<number | null>(null);
  /** 用户是否正按住/持续修改中：只有存在未提交的真实编辑时 commit 才允许写盘。 */
  const editingRef = useRef(false);
  useEffect(() => {
    if (editingRef.current) return;
    // 保存还在途中时，只有本字段的权威值本身变了才立刻同步；
    // 保存结束后只要 revision 前进，即使值绕了一圈回到原值也要把草稿拉回权威值。
    if (inFlightSeqRef.current !== null && syncedValueRef.current === value) return;
    if (syncedValueRef.current === value && draftRef.current === value) return;
    syncedValueRef.current = value;
    draftRef.current = value;
    setDraft(value);
    onDraftRef.current?.(value);
    // 权威值变了，还在路上的旧回调不再有资格决定这一格显示什么。
    commitSeqRef.current += 1;
    inFlightSeqRef.current = null;
    editRevisionRef.current = null;
  }, [value, revision]);

  const edit = (next: number): void => {
    // 用户开始一次新改动：本轮的 CAS 基线定在这里，松手前即使外部刷新也不覆盖它。
    if (!editingRef.current) {
      editingRef.current = true;
      editRevisionRef.current = revision ?? null;
    }
    commitSeqRef.current += 1;
    draftRef.current = next;
    setDraft(next);
    onDraftRef.current?.(next);
  };

  const commit = (): void => {
    // 没有未提交的真实编辑（Tab 经过、同一次按压的重复 keyup/blur，或冲突回退后的 blur）：绝不写盘。
    if (!editingRef.current) return;
    editingRef.current = false;
    const next = draftRef.current;
    const current = latestValueRef.current;
    const expectedRevision = editRevisionRef.current ?? undefined;
    editRevisionRef.current = null;
    if (next === current) {
      syncedValueRef.current = current;
      return;
    }
    const seq = commitSeqRef.current;
    const startRevision = latestRevisionRef.current;
    inFlightSeqRef.current = seq;
    const syncToLatest = (): void => {
      editRevisionRef.current = null;
      inFlightSeqRef.current = null;
      commitSeqRef.current += 1;
      const fallback = latestValueRef.current;
      syncedValueRef.current = fallback;
      draftRef.current = fallback;
      setDraft(fallback);
      onDraftRef.current?.(fallback);
    };
    const settle = (ok: boolean | void): void => {
      // 这次改动已经被更新的权威值或新的用户输入取代：旧结论不再有权回退显示。
      if (commitSeqRef.current !== seq) return;
      inFlightSeqRef.current = null;
      if (ok === false) {
        // 没写进去：草稿退回**最新**权威值，滑杆与外部示例一起回退，不为一次失败的保存作证。
        syncToLatest();
        return;
      }
      // 保存成功返回时，若期间外部已将记录改到更高 revision 且权威值已不再等于本次写入值
      // （例如保存 130 后立刻被改回 100，合并渲染两次都见到 value=100），立即拉回权威值。
      if (latestRevisionRef.current !== startRevision && latestValueRef.current !== next) {
        syncToLatest();
      }
    };
    const outcome = onCommit(next, expectedRevision);
    if (outcome instanceof Promise) void outcome.then(settle);
    else settle(outcome);
  };

  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      {note === undefined ? null : (
        <p className="field__hint" id={noteId}>
          {note}
        </p>
      )}
      <div className="row__value">
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={1}
          value={draft}
          disabled={disabled}
          data-testid={testId}
          aria-valuetext={`${draft}${unit}`}
          {...(note === undefined ? {} : { 'aria-describedby': noteId })}
          onChange={(event) => edit(Number(event.target.value))}
          onPointerUp={commit}
          onKeyUp={commit}
          onBlur={commit}
        />
        <span>
          {draft}
          {unit}
        </span>
      </div>
    </div>
  );
}

interface SegmentedProps<T extends string> {
  label: string;
  note?: string;
  name: string;
  value: T;
  options: readonly { value: T; text: string }[];
  disabled: boolean;
  testId: string;
  /** 每格自己的配色：只有角色配色那一组用，其余走同一套白底。 */
  styleFor?: (value: T) => CSSProperties;
  onSelect: (value: T) => void;
}

/** 一组互斥选择：原生 radio 保留方向键与读屏，选中态不只靠颜色。 */
export function Segmented<T extends string>({
  label,
  note,
  name,
  value,
  options,
  disabled,
  testId,
  styleFor,
  onSelect,
}: SegmentedProps<T>): JSX.Element {
  const noteId = useId();
  return (
    <fieldset className="field" disabled={disabled}>
      <legend className="field__label">{label}</legend>
      {note === undefined ? null : (
        <p className="field__hint" id={noteId}>
          {note}
        </p>
      )}
      <div className="segmented">
        {options.map((option) => (
          <label className="segment" key={option.value}>
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              disabled={disabled}
              data-testid={`${testId}-${option.value}`}
              {...(note === undefined ? {} : { 'aria-describedby': noteId })}
              onChange={() => onSelect(option.value)}
            />
            <span className="segment__text" style={styleFor?.(option.value)}>
              {option.text}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
