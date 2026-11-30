import type {
  AvatarClipSpec,
  AvatarPackDescriptor,
  AvatarPackManifest,
  PetSnapshot,
} from '@pet/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { AvatarStage, isSpriteRenderable } from './AvatarStage.js';
import { PetAvatar } from './PetAvatar.js';
import {
  avatarMirrored,
  selectAvatarClip,
  spriteActionPose,
  SpriteAvatar,
} from './SpriteAvatar.js';
import type { ClipChoice } from './SpriteAvatar.js';
import { REST_POSE } from './avatar-physics.js';

const clip = (id: string): AvatarClipSpec => ({
  src: `assets/${id}.webp`,
  frameWidth: 320,
  frameHeight: 320,
  frames: 15,
  fps: 10,
  loop: true,
});

const manifest: AvatarPackManifest = {
  schemaVersion: 1,
  id: 'sprite-fixture',
  name: '大肥鱼',
  version: '1.0.0',
  author: 'test',
  license: 'MIT',
  description: 'Sprite renderer fixture',
  renderer: 'sprite',
  preview: 'preview.webp',
  canvas: { width: 320, height: 320 },
  anchors: { footBaselineY: 0.94 },
  hitRegions: { head: [], body: [] },
  physics: {
    idleBreathAmp: 0.02,
    idleBreathPeriodMs: 2800,
    grabSwingStiffness: 0.14,
    grabSwingDamping: 0.84,
    grabMaxTiltDeg: 14,
    landSquashAmp: 0.22,
    walkSpeedPxPerSec: 78,
  },
  states: {
    idle: clip('idle'),
    grab: clip('grab'),
    walk: { ...clip('walk'), defaultFacing: 'left' },
    thinking: clip('thinking'),
    replying: clip('replying'),
  },
  expressions: {
    happy: clip('expressions/happy'),
    blush: clip('expressions/blush'),
    dizzy: clip('expressions/dizzy'),
  },
  actions: {
    jump: { procedural: 'jump', durationMs: 550 },
    wave: { procedural: 'wave', clip: clip('actions/wave'), durationMs: 800 },
    nod: { procedural: 'nod', durationMs: 500 },
    pat: { procedural: 'pat', durationMs: 900 },
    land: { procedural: 'land', clip: clip('actions/land'), durationMs: 420 },
    walk_left: { locomotion: 'left', durationMs: 2200 },
  },
  vocab: { actions: {}, expressions: {} },
};

/** 只给 URL、不读真实文件：静态渲染只关心 src 与属性，不关心字节。 */
const assetUrls: Record<string, string> = {};
for (const clip of [
  ...Object.values(manifest.states),
  ...Object.values(manifest.expressions),
  ...Object.values(manifest.actions).flatMap((action) => (action.clip ? [action.clip] : [])),
]) {
  assetUrls[clip.src] = `pet-avatar://pack/${manifest.id}/${clip.src}`;
}

const pack: AvatarPackDescriptor = {
  origin: 'builtin',
  manifest,
  assetUrls,
  previewUrl: 'pet-avatar://pack/sprite-fixture/preview.webp',
};

const snapshot = (over: Partial<PetSnapshot> = {}): PetSnapshot => ({
  state: 'idle',
  bounds: { x: 100, y: 100, width: 380, height: 420 },
  displayId: 1,
  displayCount: 1,
  scaleFactor: 1,
  clickThrough: false,
  dragging: false,
  velocityX: 0,
  velocityY: 0,
  locomotion: 'still',
  facing: 'left',
  ...over,
});

const choice = (over: Partial<ClipChoice> = {}): ClipChoice => ({
  actionClip: null,
  dragging: false,
  locomotion: 'still',
  expression: 'neutral',
  state: 'idle',
  facing: 'left',
  ...over,
});

describe('选片优先级', () => {
  it('默认落在当前状态；状态就是 idle 时用的也是 idle 帧', () => {
    const selection = selectAvatarClip(pack, choice());
    expect(selection?.layer).toBe('state');
    expect(selection?.clip.src).toBe('assets/idle.webp');
    expect(selection?.src).toBe('pet-avatar://pack/sprite-fixture/assets/idle.webp');
  });

  it('状态没有对应帧时退到最后一级 idle', () => {
    const thin = {
      ...pack,
      manifest: { ...manifest, states: { idle: manifest.states.idle! } },
    };
    const selection = selectAvatarClip(thin, choice({ state: 'error' }));
    expect(selection?.layer).toBe('idle');
    expect(selection?.clip.src).toBe('assets/idle.webp');
  });

  it('当前动作 clip 压过一切', () => {
    const selection = selectAvatarClip(
      pack,
      choice({
        actionClip: manifest.actions['wave']?.clip ?? null,
        dragging: true,
        locomotion: 'walking',
        expression: 'happy',
        state: 'thinking',
      }),
    );
    expect(selection?.layer).toBe('action');
  });

  it('拎起压过走动与表情', () => {
    const selection = selectAvatarClip(
      pack,
      choice({ dragging: true, locomotion: 'walking', expression: 'happy', state: 'replying' }),
    );
    expect(selection?.layer).toBe('grab');
    expect(selection?.clip.src).toBe('assets/grab.webp');
  });

  it('下落使用悬空帧，动作与眩晕保持更高优先级', () => {
    const fall = choice({ locomotion: 'falling', expression: 'happy', state: 'replying' });
    expect(selectAvatarClip(pack, fall)?.clip.src).toBe('assets/grab.webp');
    expect(selectAvatarClip(pack, { ...fall, expression: 'dizzy' })?.layer).toBe('expression');
    expect(
      selectAvatarClip(pack, { ...fall, actionClip: manifest.actions['land']?.clip ?? null })
        ?.layer,
    ).toBe('action');
  });

  it('走动压过表情与状态', () => {
    const selection = selectAvatarClip(
      pack,
      choice({ locomotion: 'walking', expression: 'happy', state: 'thinking' }),
    );
    expect(selection?.layer).toBe('walk');
    expect(selection?.clip.src).toBe('assets/walk.webp');
  });

  it('非 neutral 表情压过状态，neutral 则让位', () => {
    const blush = selectAvatarClip(pack, choice({ expression: 'blush', state: 'thinking' }));
    expect(blush?.layer).toBe('expression');
    expect(blush?.clip.src).toBe('assets/expressions/blush.webp');
    const neutral = selectAvatarClip(pack, choice({ expression: 'neutral', state: 'thinking' }));
    expect(neutral?.layer).toBe('state');
    expect(neutral?.clip.src).toBe('assets/thinking.webp');
  });

  it('没有对应状态的包退回 idle', () => {
    const thin = {
      ...pack,
      manifest: { ...manifest, states: { idle: manifest.states.idle! } },
    };
    const selection = selectAvatarClip(thin, choice({ state: 'error' }));
    expect(selection?.layer).toBe('idle');
  });

  it('被拎着晃晕时立刻显示 dizzy，不等松手', () => {
    const selection = selectAvatarClip(
      pack,
      choice({ dragging: true, expression: 'dizzy', state: 'idle' }),
    );
    // grab 在列表里也存在，但 dizzy 排在它前面：晕了就得先晕给用户看。
    expect(selection?.layer).toBe('expression');
    expect(selection?.clip.src).toBe('assets/expressions/dizzy.webp');
  });

  it('其它表情仍然让位给 grab：只有 dizzy 有这条特权', () => {
    const selection = selectAvatarClip(
      pack,
      choice({ dragging: true, expression: 'happy', state: 'idle' }),
    );
    expect(selection?.layer).toBe('grab');
  });

  it('一个能用的 clip 都没有时返回 null，交给调用方退回 SVG', () => {
    const empty = { ...pack, manifest: { ...manifest, states: {}, expressions: {} } };
    expect(selectAvatarClip(empty, choice())).toBeNull();
  });

  /**
   * 回归：气泡收起之后，`petStateOf()` 仍然会报 replying（历史里那条助手消息还在）。
   * 若照它选片，形象会永远停在张嘴说话的帧上，用户看到的是一只卡住的桌宠。
   */
  it('回复气泡收起后回到 idle 帧，而不是一直张嘴', () => {
    const idle = selectAvatarClip(pack, choice({ state: 'idle' }));
    expect(idle?.layer).toBe('state');
    expect(idle?.clip.src).toBe('assets/idle.webp');
    // 对照：真的还在回复时用的是 replying 帧。
    const replying = selectAvatarClip(pack, choice({ state: 'replying' }));
    expect(replying?.clip.src).toBe('assets/replying.webp');
  });
});

describe('朝向镜像', () => {
  it('walk 的 defaultFacing=left：向右走时镜像', () => {
    expect(
      selectAvatarClip(pack, choice({ locomotion: 'walking', facing: 'left' }))?.mirrored,
    ).toBe(false);
    expect(
      selectAvatarClip(pack, choice({ locomotion: 'walking', facing: 'right' }))?.mirrored,
    ).toBe(true);
  });

  it('没有 defaultFacing 的 clip 永远不镜像', () => {
    expect(selectAvatarClip(pack, choice({ facing: 'right' }))?.mirrored).toBe(false);
  });

  it('avatarMirrored 与选片结果一致，供命中区一起翻转', () => {
    expect(avatarMirrored(pack, choice({ locomotion: 'walking', facing: 'right' }))).toBe(true);
    expect(avatarMirrored(pack, choice({ locomotion: 'walking', facing: 'left' }))).toBe(false);
    expect(avatarMirrored(pack, choice({ facing: 'right' }))).toBe(false);
  });

  it('SVG、骨骼与空包不镜像命中区', () => {
    const svgPack = { ...pack, manifest: { ...manifest, renderer: 'svg' as const } };
    const puppetPack = { ...pack, manifest: { ...manifest, renderer: 'puppet' as const } };
    expect(avatarMirrored(svgPack, choice({ locomotion: 'walking', facing: 'right' }))).toBe(false);
    expect(avatarMirrored(puppetPack, choice({ locomotion: 'walking', facing: 'right' }))).toBe(
      false,
    );
    expect(avatarMirrored(null, choice({ locomotion: 'walking', facing: 'right' }))).toBe(false);
  });
});

describe('动作进度用同一个 Date.now 时钟', () => {
  /** 动作的 startedAtMs 与 App 一样由 Date.now() 记；这里就照抄那个域。 */
  const startedAtMs = Date.now();
  const actionAt = (id: string) => ({
    id,
    spec: manifest.actions[id]!,
    startedAtMs,
  });
  const elapsed = (ms: number) => startedAtMs + ms;

  it('jump / pat / nod / wave 在 Date.now 域里都有非零变换', () => {
    for (const id of ['jump', 'pat', 'nod', 'wave'] as const) {
      const spec = manifest.actions[id]!;
      // 取动作中段：起止两端本来就会回到静止姿态。
      const pose = spriteActionPose(actionAt(id), 320, elapsed(spec.durationMs / 2));
      expect(pose, id).not.toBeNull();
      const moved =
        pose!.offsetX !== REST_POSE.offsetX ||
        pose!.offsetY !== REST_POSE.offsetY ||
        pose!.tiltDeg !== REST_POSE.tiltDeg ||
        pose!.scaleX !== REST_POSE.scaleX ||
        pose!.scaleY !== REST_POSE.scaleY ||
        pose!.spinDeg !== REST_POSE.spinDeg;
      expect(moved, `${id} 在 Date.now 域里没有产生任何位移/缩放`).toBe(true);
    }
  });

  it('用 Date.now 记的开始时刻能算出进度；负数或过期的时刻则是 null', () => {
    const jump = manifest.actions['jump']!;
    expect(spriteActionPose(actionAt('jump'), 320, elapsed(jump.durationMs / 2))).not.toBeNull();
    // 时钟错位（拿 performance.now() 去减 Date.now()）会得到负进度。
    expect(spriteActionPose(actionAt('jump'), 320, startedAtMs - 100)).toBeNull();
    expect(spriteActionPose(actionAt('jump'), 320, elapsed(jump.durationMs + 1))).toBeNull();
  });

  it('程序化动作为空或没有动作时不叠姿态', () => {
    expect(spriteActionPose(null, 320, elapsed(100))).toBeNull();
    const walk = manifest.actions['walk_left']!;
    // 走动动作没有 procedural：位移由主进程负责，渲染器不叠。
    expect(spriteActionPose({ id: 'walk_left', spec: walk, startedAtMs }, 320, elapsed(100))).toBe(
      null,
    );
  });
});

describe('能不能用雪碧图画出来', () => {
  it('sprite 且至少一张帧图有 URL 才行', () => {
    expect(isSpriteRenderable(pack)).toBe(true);
  });

  it('SVG 包、空包、缺 URL 的包都不走雪碧图', () => {
    expect(isSpriteRenderable(null)).toBe(false);
    expect(isSpriteRenderable({ ...pack, manifest: { ...manifest, renderer: 'svg' } })).toBe(false);
    expect(isSpriteRenderable({ ...pack, assetUrls: {} })).toBe(false);
  });
});

describe('SpriteAvatar 静态输出', () => {
  it('渲染真实帧图、保留既有 testid 与按钮语义', () => {
    const html = renderToStaticMarkup(
      <SpriteAvatar
        pack={pack}
        state="idle"
        expression="neutral"
        snapshot={snapshot()}
        dragging={false}
        reducedMotion
        action={null}
        name="大肥鱼"
      />,
    );
    expect(html).toContain('data-testid="pet-avatar"');
    expect(html).toContain('role="button"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('aria-label="桌宠 大肥鱼"');
    expect(html).toContain('data-renderer="sprite"');
    expect(html).toContain('data-layer="state"');
    expect(html).toContain('src="pet-avatar://pack/sprite-fixture/assets/idle.webp"');
    // 帧数写进 CSS 变量：平移按 frames 算，不依赖真实像素宽。
    expect(html).toContain('--pet-sprite-frames:15');
    // 旋转支点用包声明的脚底线，而不是画布底边。
    expect(html).toContain('--pet-sprite-foot:94.00%');
  });

  it('拎起时选 grab 帧，并把速度/朝向交给 CSS', () => {
    const html = renderToStaticMarkup(
      <SpriteAvatar
        pack={pack}
        state="idle"
        expression="neutral"
        snapshot={snapshot({ dragging: true, velocityX: 420, facing: 'right' })}
        dragging
        reducedMotion
        action={null}
      />,
    );
    expect(html).toContain('data-layer="grab"');
    expect(html).toContain('assets/grab.webp');
    expect(html).toContain('data-mirrored="false"');
  });

  it('走动时按朝向镜像帧图', () => {
    const html = renderToStaticMarkup(
      <SpriteAvatar
        pack={pack}
        state="idle"
        expression="neutral"
        snapshot={snapshot({ locomotion: 'walking', facing: 'right', velocityX: 46 })}
        dragging={false}
        reducedMotion
        action={null}
      />,
    );
    expect(html).toContain('data-layer="walk"');
    expect(html).toContain('data-mirrored="true"');
  });

  it('帧图缺失时返回空：调用方会退回 SVG，而不是画一张破图', () => {
    const html = renderToStaticMarkup(
      <SpriteAvatar
        pack={{ ...pack, assetUrls: {} }}
        state="idle"
        expression="neutral"
        snapshot={snapshot()}
        dragging={false}
        reducedMotion
        action={null}
      />,
    );
    expect(html).toBe('');
  });
});

describe('AvatarStage：渲染器分叉只有一处', () => {
  it('sprite 包走雪碧图', () => {
    const html = renderToStaticMarkup(
      <AvatarStage
        state="idle"
        expression="neutral"
        figure="dafeiyu"
        pack={pack}
        reducedMotion
        snapshot={snapshot()}
      />,
    );
    expect(html).toContain('data-renderer="sprite"');
    expect(html).not.toContain('<svg');
  });

  it('没有包时退回原来的 SVG 角色，形状与 testid 完全不变', () => {
    const html = renderToStaticMarkup(
      <AvatarStage state="idle" expression="neutral" figure="minimal" pack={null} />,
    );
    expect(html).toContain('<svg');
    expect(html).toContain('data-testid="pet-avatar"');
    expect(html).toContain('pet-avatar--minimal');
    expect(html).toContain('pet-avatar--idle');
    expect(html).not.toContain('data-renderer="sprite"');
  });

  it('round 形态也仍然画 SVG', () => {
    const html = renderToStaticMarkup(
      <AvatarStage state="replying" expression="blush" figure="round" pack={null} />,
    );
    expect(html).toContain('pet-avatar--round');
    expect(html).toContain('pet-avatar--replying');
    // blush 两帧可见回执的视觉语义保留：腮红确实画出来了。
    expect(html).toContain('pet-avatar__blush');
  });

  it('SVG 渲染器的包即便有 URL 也走 SVG', () => {
    const svgPack = { ...pack, manifest: { ...manifest, renderer: 'svg' as const } };
    const html = renderToStaticMarkup(
      <AvatarStage state="idle" expression="neutral" figure="minimal" pack={svgPack} />,
    );
    expect(html).toContain('<svg');
    expect(html).not.toContain('data-renderer="sprite"');
  });
});

/**
 * 回归（WP8-R1 Must-Fix #8）：设置台预览不能再声明一次按钮语义。
 *
 * 预览外面已经有一层真按钮。角色自己再带 role="button" + tabIndex=0 就是
 * 按钮套按钮：读屏会念两个同名控件，Tab 也会在同一个位置停两次。
 */
describe('Must-Fix #8：interactive=false 时角色不再是第二个按钮', () => {
  it('缺省仍然完全可交互、可聚焦', () => {
    const svg = renderToStaticMarkup(
      <AvatarStage state="idle" expression="neutral" figure="minimal" pack={null} />,
    );
    expect(svg).toContain('role="button"');
    expect(svg).toContain('tabindex="0"');
    expect(svg).toContain('aria-keyshortcuts="Enter Shift+F10"');

    const sprite = renderToStaticMarkup(
      <AvatarStage
        state="idle"
        expression="neutral"
        figure="dafeiyu"
        pack={pack}
        reducedMotion
        snapshot={snapshot()}
      />,
    );
    expect(sprite).toContain('role="button"');
    expect(sprite).toContain('tabindex="0"');
  });

  it('SVG 角色传 false：去掉按钮语义，改为 aria-hidden', () => {
    const html = renderToStaticMarkup(<PetAvatar state="idle" interactive={false} name="大肥鱼" />);
    expect(html).toContain('data-testid="pet-avatar"');
    expect(html).not.toContain('role="button"');
    expect(html).not.toContain('tabindex');
    expect(html).not.toContain('aria-keyshortcuts');
    expect(html).not.toContain('aria-label');
    expect(html).toContain('aria-hidden="true"');
  });

  it('雪碧图角色传 false：同样去掉按钮语义', () => {
    const html = renderToStaticMarkup(
      <SpriteAvatar
        pack={pack}
        state="idle"
        expression="neutral"
        snapshot={snapshot()}
        dragging={false}
        reducedMotion
        action={null}
        name="大肥鱼"
        interactive={false}
      />,
    );
    expect(html).toContain('data-testid="pet-avatar"');
    expect(html).not.toContain('role="button"');
    expect(html).not.toContain('tabindex');
    expect(html).not.toContain('aria-keyshortcuts');
    expect(html).not.toContain('aria-label');
    expect(html).toContain('aria-hidden="true"');
  });

  it('AvatarStage 把 interactive 透传给两个渲染器', () => {
    for (const stage of [
      <AvatarStage
        key="sprite"
        state="idle"
        expression="neutral"
        figure="dafeiyu"
        pack={pack}
        reducedMotion
        snapshot={snapshot()}
        interactive={false}
      />,
      <AvatarStage
        key="svg"
        state="idle"
        expression="neutral"
        figure="minimal"
        pack={null}
        interactive={false}
      />,
    ]) {
      const html = renderToStaticMarkup(stage);
      expect(html).not.toContain('role="button"');
      expect(html).toContain('aria-hidden="true"');
    }
  });
});
