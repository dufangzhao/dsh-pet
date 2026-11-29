/**
 * 统一舞台：同一处决定"这一只形象用哪种渲染器画"。
 *
 * - `renderer === 'sprite'` 且有可用帧图 → SpriteAvatar（雪碧图 + 物理）；
 * - 其余（内置 SVG、未加载、资源缺失）→ 原来的 PetAvatar。
 *
 * 这个分叉只有一处：桌面窗与设置台预览都走这里，所以 minimal/round 的
 * 既有视觉、testid 与可访问性契约不会因为新增形象包而分家。
 */
import type { AvatarPackDescriptor, PetState } from '@pet/contracts';

import { PetAvatar } from './PetAvatar.js';
import { SpriteAvatar } from './SpriteAvatar.js';
import type { ActiveAction } from './avatar-physics.js';
import type { PetExpression } from './expression.js';
import type { PetFigure } from './hit-regions.js';

/** 舞台元素：SVG 与雪碧图容器都是可聚焦的按钮语义元素。 */
export type AvatarElement = SVGSVGElement | HTMLDivElement;

/**
 * 舞台上的指针/键盘回调。
 *
 * 两个渲染器要的元素类型不同（SVG 与 div）。这里按联合类型收口：
 * 处理函数接受更宽的元素类型，交给任一渲染器都成立，调用方不必关心
 * 自己拿到的是 SVG 还是 div。
 */
type StagePointerHandler = (event: React.PointerEvent<AvatarElement>) => void;
type StageMouseHandler = (event: React.MouseEvent<AvatarElement>) => void;
type StageKeyHandler = (event: React.KeyboardEvent<AvatarElement>) => void;

export interface AvatarStageProps {
  state: PetState;
  expression: PetExpression;
  /** 当前选中的形象 ID；没有包时退回内置 SVG。 */
  figure: PetFigure;
  /** 已加载的形象包；null 表示目录还没到或这一项不存在。 */
  pack: AvatarPackDescriptor | null;
  name?: string | null;
  dragging?: boolean;
  reducedMotion?: boolean;
  frameRate?: Parameters<typeof SpriteAvatar>[0]['frameRate'];
  lockFps?: boolean;
  hovered?: boolean;
  onLand?: (impactSpeed: number) => void;
  action?: ActiveAction | null;
  /** 主进程上报的窗口快照：速度、走动与朝向都从这里来。 */
  snapshot?: Parameters<typeof SpriteAvatar>[0]['snapshot'];
  register?: ((element: AvatarElement | null) => void) | undefined;
  /**
   * 缺省 true：桌面桌宠要能被 Tab 聚焦、被键盘操作。
   * 设置台预览传 false —— 它外面已经有一层真按钮，里面再声明一次
   * role="button" 就成了按钮套按钮，还会多一个 Tab 停靠点。
   */
  interactive?: boolean;
  onPointerDown?: StagePointerHandler | undefined;
  onLostPointerCapture?: StagePointerHandler | undefined;
  onDoubleClick?: StageMouseHandler | undefined;
  onContextMenu?: StageMouseHandler | undefined;
  onKeyDown?: StageKeyHandler | undefined;
  onShake?: ((velocityX: number) => void) | undefined;
}

/** 这个包能不能真的用雪碧图画出来：渲染器对，且至少一张帧图有 URL。 */
export function isSpriteRenderable(
  pack: AvatarPackDescriptor | null,
): pack is AvatarPackDescriptor {
  if (pack === null || pack.manifest.renderer !== 'sprite') return false;
  const manifest = pack.manifest;
  const clips = [
    ...Object.values(manifest.states),
    ...Object.values(manifest.expressions),
    ...Object.values(manifest.actions).map((action) => action.clip),
  ];
  return clips.some((clip) => clip !== undefined && pack.assetUrls[clip.src] !== undefined);
}

export function AvatarStage({
  state,
  expression,
  figure,
  pack,
  name = null,
  dragging = false,
  reducedMotion = false,
  frameRate = '60',
  lockFps = false,
  hovered = false,
  onLand,
  action = null,
  snapshot = null,
  register,
  interactive = true,
  onPointerDown,
  onLostPointerCapture,
  onDoubleClick,
  onContextMenu,
  onKeyDown,
  onShake,
}: AvatarStageProps): React.JSX.Element {
  // 没给的回调不写成 undefined：渲染器把它们当可选属性，显式 undefined
  // 在 exactOptionalPropertyTypes 下是另一种类型。
  const handlers = {
    ...(onPointerDown === undefined ? {} : { onPointerDown }),
    ...(onLostPointerCapture === undefined ? {} : { onLostPointerCapture }),
    ...(onDoubleClick === undefined ? {} : { onDoubleClick }),
    ...(onContextMenu === undefined ? {} : { onContextMenu }),
    ...(onKeyDown === undefined ? {} : { onKeyDown }),
  };

  if (isSpriteRenderable(pack)) {
    return (
      <SpriteAvatar
        pack={pack}
        state={state}
        expression={expression}
        snapshot={snapshot}
        dragging={dragging}
        reducedMotion={reducedMotion}
        frameRate={frameRate}
        lockFps={lockFps}
        hovered={hovered}
        {...(onLand === undefined ? {} : { onLand })}
        action={action}
        name={name}
        interactive={interactive}
        {...(register === undefined
          ? {}
          : { register: register as (element: HTMLDivElement | null) => void })}
        {...handlers}
        {...(onShake === undefined ? {} : { onShake })}
      />
    );
  }
  return (
    <PetAvatar
      state={state}
      expression={expression}
      figure={figure}
      name={name}
      interactive={interactive}
      {...(register === undefined ? {} : { svgRef: register as React.Ref<SVGSVGElement> })}
      {...handlers}
    />
  );
}
