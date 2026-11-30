import type {
  AvatarPackDescriptor,
  AvatarPackManifest,
  DesktopPresentationPreferences,
} from '@pet/contracts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { LocalPresentationView } from '../../shared/use-local-presentation.js';
import type { AvatarView } from '../../shared/use-avatars.js';
import type { CompanionView } from '../../shared/use-companion.js';
import { initialDesktopCompanionState } from '../test-state.js';
import {
  figureCards,
  gazeFromPointer,
  paletteApplies,
  PetPage,
  removeSelectedPack,
} from './pet.js';

const noop = (): void => undefined;

const manifest = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../../../assets/avatars/dafeiyu/avatar.json', import.meta.url)),
    'utf8',
  ),
) as AvatarPackManifest;

const dafeiyu: AvatarPackDescriptor = {
  origin: 'builtin',
  manifest,
  assetUrls: {},
  previewUrl: 'pet-avatar://pack/dafeiyu/preview.webp',
};

/**
 * 内联雪碧图夹具：内置大肥鱼已换成骨骼包，雪碧图渲染路径仍要有真实覆盖。
 * 只留一张待机帧，其余沿用同一份清单里的物理与词表。
 */
const spriteDafeiyu: AvatarPackDescriptor = {
  origin: 'builtin',
  manifest: {
    schemaVersion: 1,
    id: 'dafeiyu',
    name: '大肥鱼',
    version: '1.0.0',
    author: 'dsh-pet',
    license: 'MIT',
    description: '雪碧图夹具',
    renderer: 'sprite',
    preview: 'preview.webp',
    canvas: { width: 640, height: 640 },
    anchors: { footBaselineY: 0.9437 },
    hitRegions: manifest.hitRegions,
    physics: manifest.physics,
    states: {
      idle: {
        src: 'assets/idle.webp',
        frameWidth: 640,
        frameHeight: 640,
        frames: 1,
        fps: 1,
        loop: true,
      },
    },
    expressions: {},
    actions: {},
    vocab: manifest.vocab,
  },
  assetUrls: { 'assets/idle.webp': 'pet-avatar://pack/dafeiyu/assets/idle.webp' },
  previewUrl: 'pet-avatar://pack/dafeiyu/preview.webp',
};

const minimal: AvatarPackDescriptor = {
  origin: 'builtin',
  manifest: {
    ...manifest,
    id: 'minimal',
    name: '简约',
    description: '',
    renderer: 'svg',
    preview: null,
  },
  assetUrls: {},
  previewUrl: null,
};

const round: AvatarPackDescriptor = {
  ...minimal,
  manifest: { ...minimal.manifest, id: 'round', name: '圆头' },
};

const userPack: AvatarPackDescriptor = {
  ...dafeiyu,
  origin: 'user',
  manifest: { ...manifest, id: 'my-fish', name: '我的鱼' },
  previewUrl: 'pet-avatar://pack/my-fish/preview.webp',
};

function preferences(
  over: Partial<DesktopPresentationPreferences> = {},
): DesktopPresentationPreferences {
  return {
    figure: 'minimal',
    roam: 'calm',
    palette: 'morning',
    size: 'normal',
    visible: true,
    alwaysOnTop: true,
    draggable: true,
    reducedMotion: false,
    bubbleFontSize: 100,
    bubbleSpeed: 100,
    glow: 0,
    saidBubble: true,
    doubleClickTyping: true,
    hover: ['chat', 'voice'],
    frameRate: '60',
    statusBubble: true,
    hideInFullscreen: false,
    rememberPosition: true,
    lockFps: false,
    soundEnabled: true,
    ...over,
  } as unknown as DesktopPresentationPreferences;
}

function presentation(
  over: Partial<LocalPresentationView> = {},
  prefs: Partial<DesktopPresentationPreferences> = {},
): LocalPresentationView {
  return {
    available: true,
    snapshot: {
      version: 1,
      revision: 3,
      preferences: preferences(prefs),
      desktop: { available: true, shown: true },
      error: null,
    },
    loading: false,
    error: null,
    notice: null,
    saving: false,
    save: async () => true,
    refresh: noop,
    ...over,
  };
}

function avatars(over: Partial<AvatarView> = {}): AvatarView {
  const packs = [minimal, round, dafeiyu, userPack];
  return {
    available: true,
    catalog: { version: 1, packs, userDirectory: 'C:/users/me/avatars', issues: [] },
    packs,
    loading: false,
    busy: false,
    error: null,
    resolve: (id) => packs.find((pack) => pack.manifest.id === id) ?? null,
    importFolder: async () => true,
    importZip: async () => true,
    remove: async () => true,
    openFolder: async () => true,
    refresh: noop,
    ...over,
  };
}

function companion(over: Partial<CompanionView> = {}): CompanionView {
  return {
    available: true,
    state: { ...initialDesktopCompanionState(), source: 'ready' },
    loading: false,
    readError: null,
    notice: null,
    refresh: noop,
    clearNotice: noop,
    ...over,
  } as unknown as CompanionView;
}

describe('形象卡片列表', () => {
  it('每个包一张卡片，选中项排最前并带内置/自定义徽章', () => {
    const cards = figureCards([minimal, round, dafeiyu, userPack], 'dafeiyu');
    expect(cards.map((card) => card.id)).toEqual(['dafeiyu', 'minimal', 'round', 'my-fish']);
    expect(cards.find((card) => card.id === 'dafeiyu')?.origin).toBe('builtin');
    expect(cards.find((card) => card.id === 'my-fish')?.origin).toBe('user');
  });

  it('目录里没有内置 SVG 时补上，旧资料仍有卡片可选', () => {
    expect(figureCards([dafeiyu], 'dafeiyu').map((card) => card.id)).toEqual([
      'dafeiyu',
      'minimal',
      'round',
    ]);
  });

  it('目录为空也至少有两个内置形态', () => {
    expect(figureCards([], 'minimal').map((card) => card.id)).toEqual(['minimal', 'round']);
  });

  it('只有 SVG 形象吃配色；骨骼与雪碧图的颜色已经画在素材里', () => {
    expect(paletteApplies(minimal, 'minimal')).toBe(true);
    expect(paletteApplies(round, 'round')).toBe(true);
    expect(paletteApplies(dafeiyu, 'dafeiyu')).toBe(false);
    expect(paletteApplies(spriteDafeiyu, 'dafeiyu')).toBe(false);
    // 目录还没读到时：dafeiyu 不是 SVG，其余按 SVG 处理。
    expect(paletteApplies(null, 'minimal')).toBe(true);
    expect(paletteApplies(null, 'dafeiyu')).toBe(false);
  });
});

describe('桌宠页：预览与形象', () => {
  it('预览舞台、戳一下与隐藏/显示按钮都在', () => {
    const html = renderToStaticMarkup(
      <PetPage companion={companion()} presentation={presentation()} notify={noop} />,
    );
    expect(html).toContain('data-testid="start-pet-card"');
    expect(html).toContain('data-testid="start-pet"');
    expect(html).toContain('data-testid="pet-poke"');
    expect(html).toContain('data-testid="pet-hide"');
    expect(html).toContain('data-testid="pet-show"');
    expect(html).toContain('data-testid="pet-figure-name"');
  });

  it('内置大肥鱼按骨骼渲染器画预览，不展示配色色块，并提供状态、走动、表情与动作试看入口', () => {
    const html = renderToStaticMarkup(
      <PetPage
        companion={companion()}
        presentation={presentation({}, { figure: 'dafeiyu' })}
        notify={noop}
        avatars={avatars()}
      />,
    );
    expect(html).toContain('data-renderer="puppet"');
    expect(html).toContain('data-figure="dafeiyu"');
    expect(html).not.toContain('data-testid="pref-palette-morning"');
    for (const label of ['预览待机', '预览聆听', '预览思考', '预览回应', '预览出错', '预览走动']) {
      expect(html).toContain(`aria-label="${label}"`);
    }
    expect(html.match(/class="stage-tool__icon"/g)?.length).toBe(6);
    expect(html).toContain('data-testid="preview-walk"');
    // 走动按钮的可见文案固定为「走动」，运行态只由 aria-pressed 表达。
    const walkButton =
      /<button[^>]*data-testid="preview-walk"[\s\S]*?<\/button>/.exec(html)?.[0] ?? '';
    expect(walkButton).toContain('aria-pressed="false"');
    expect(walkButton).toContain('<span>走动</span>');
    expect(walkButton).not.toContain('停步');
    expect(html).toContain('data-testid="preview-expressions"');
    expect(html).toContain('data-testid="preview-expr-happy"');
    expect(html).toContain('data-testid="preview-expr-dizzy"');
    expect(html).toContain('data-testid="preview-actions"');
    expect(html).toContain('data-testid="preview-action-wave"');
    expect(html).toContain('data-testid="preview-action-spin"');

    // 开启减少动画时，骨骼形象的非默认表情与非待机态按钮应禁用，不展示“已选中但画面不变”的假反馈。
    const reducedHtml = renderToStaticMarkup(
      <PetPage
        companion={companion()}
        presentation={presentation({}, { figure: 'dafeiyu', reducedMotion: true })}
        notify={noop}
        avatars={avatars()}
      />,
    );
    const happyChip =
      /<button[^>]*data-testid="preview-expr-happy"[^>]*>/.exec(reducedHtml)?.[0] ?? '';
    expect(happyChip).toContain('disabled');
    const walkBtn = /<button[^>]*data-testid="preview-walk"[^>]*>/.exec(reducedHtml)?.[0] ?? '';
    expect(walkBtn).toContain('disabled');
  });

  it('形象卡片网格保留 pref-figure-<id> 契约，内置与自定义徽章都在', () => {
    const html = renderToStaticMarkup(
      <PetPage
        companion={companion()}
        presentation={presentation()}
        notify={noop}
        avatars={avatars()}
      />,
    );
    expect(html).toContain('data-testid="pref-figure"');
    for (const id of ['minimal', 'round', 'dafeiyu', 'my-fish']) {
      expect(html).toContain(`data-testid="pref-figure-${id}"`);
    }
    expect(html).toContain('大肥鱼');
    expect(html).toContain('我的鱼');
    expect(html).toContain('内置');
    expect(html).toContain('自定义');
    // 有预览图的用缩略图，没有的用本地几何图形。
    expect(html).toContain('pet-avatar://pack/dafeiyu/preview.webp');
    expect(html).toContain('figure-card__glyph');
  });

  it('导入、打开目录、刷新四个入口都在', () => {
    const html = renderToStaticMarkup(
      <PetPage
        companion={companion()}
        presentation={presentation()}
        notify={noop}
        avatars={avatars()}
      />,
    );
    for (const id of [
      'avatar-import-folder',
      'avatar-import-zip',
      'avatar-open-folder',
      'avatar-refresh',
    ]) {
      expect(html).toContain(`data-testid="${id}"`);
    }
  });

  it('选中自定义包时才给删除按钮', () => {
    const builtin = renderToStaticMarkup(
      <PetPage
        companion={companion()}
        presentation={presentation()}
        notify={noop}
        avatars={avatars()}
      />,
    );
    expect(builtin).not.toContain('data-testid="avatar-remove"');

    const html = renderToStaticMarkup(
      <PetPage
        companion={companion()}
        presentation={presentation({}, { figure: 'my-fish' })}
        notify={noop}
        avatars={avatars()}
      />,
    );
    expect(html).toContain('data-testid="avatar-remove"');
    expect(html).toContain('删除「我的鱼」');
  });

  it('catalog.issues 变成一句可见告警，不静默吞掉', () => {
    const html = renderToStaticMarkup(
      <PetPage
        companion={companion()}
        presentation={presentation()}
        notify={noop}
        avatars={avatars({
          catalog: {
            version: 1,
            packs: [minimal, round],
            userDirectory: 'C:/users/me/avatars',
            issues: [{ id: 'broken', reason: '缺少 avatar.json' }],
          },
        })}
      />,
    );
    expect(html).toContain('data-testid="avatar-issues"');
    expect(html).toContain('broken');
    expect(html).toContain('缺少 avatar.json');
  });

  it('选中 SVG 形象时展示配色，选中骨骼形象时不展示', () => {
    const svg = renderToStaticMarkup(
      <PetPage
        companion={companion()}
        presentation={presentation()}
        notify={noop}
        avatars={avatars()}
      />,
    );
    expect(svg).toContain('data-testid="pref-palette-morning"');

    const sprite = renderToStaticMarkup(
      <PetPage
        companion={companion()}
        presentation={presentation({}, { figure: 'dafeiyu' })}
        notify={noop}
        avatars={avatars()}
      />,
    );
    expect(sprite).not.toContain('data-testid="pref-palette-morning"');
    // 大小仍然可选：骨骼形象也要跟着 small/large 变。
    expect(sprite).toContain('data-testid="pref-size-normal"');
  });

  it('选中的自定义包被删掉时提示已改用内置形象', () => {
    const html = renderToStaticMarkup(
      <PetPage
        companion={companion()}
        presentation={presentation({}, { figure: 'my-fish' })}
        notify={noop}
        // 目录里已经没有 my-fish：只剩内置包。
        avatars={avatars({
          catalog: { version: 1, packs: [minimal, round], userDirectory: 'C:/u', issues: [] },
          packs: [minimal, round],
        })}
      />,
    );
    expect(html).toContain('当前选中的形象已不可用，已改用内置形象。');
  });

  it('角色外发光从人格页搬到这里，仍是 0–16 的滑杆', () => {
    const html = renderToStaticMarkup(
      <PetPage companion={companion()} presentation={presentation()} notify={noop} />,
    );
    expect(html).toContain('data-testid="pref-glow"');
    expect(html).toContain('角色外发光');
    expect(html).toContain('max="16"');
  });

  it('没有本机记录：只说这件事，不画能点的卡片', () => {
    const html = renderToStaticMarkup(
      <PetPage
        companion={companion()}
        presentation={presentation({ snapshot: null })}
        notify={noop}
      />,
    );
    expect(html).toContain('没有可用的外观记录');
    expect(html).not.toContain('data-testid="pref-figure-minimal"');
  });
});

/**
 * 回归（WP8-R1 Must-Fix #8）：预览外面已经是真按钮，里面不能再声明一次按钮语义。
 *
 * 原来的预览是 <button data-testid="pet-poke"><svg role="button" tabIndex={0}>：
 * 按钮套按钮，读屏会念出两个同名控件，Tab 也会在同一个位置上停两次。
 */
describe('桌宠页：预览不嵌套按钮语义', () => {
  function pokeButton(html: string): string {
    const match = /<button[^>]*data-testid="pet-poke"[^>]*>[\s\S]*?<\/button>/.exec(html);
    expect(match, '找不到 pet-poke 按钮').not.toBeNull();
    return match?.[0] ?? '';
  }

  it('SVG 形象的预览按钮里没有 role="button" 与 tabindex="0"', () => {
    const inner = pokeButton(
      renderToStaticMarkup(
        <PetPage companion={companion()} presentation={presentation()} notify={noop} />,
      ),
    );
    expect(inner).toContain('data-testid="pet-avatar"');
    expect(inner).not.toContain('role="button"');
    expect(inner).not.toContain('tabindex="0"');
    expect(inner).not.toContain('aria-keyshortcuts');
    // 隐藏语义也要给到：读屏不再把它当成第二个可操作控件。
    expect(inner).toContain('aria-hidden="true"');
  });

  it('雪碧图形象的预览按钮里同样没有嵌套的按钮语义', () => {
    const inner = pokeButton(
      renderToStaticMarkup(
        <PetPage
          companion={companion()}
          presentation={presentation({}, { figure: 'dafeiyu' })}
          notify={noop}
          avatars={avatars({
            packs: [minimal, round, spriteDafeiyu, userPack],
            resolve: (id) =>
              [minimal, round, spriteDafeiyu, userPack].find((pack) => pack.manifest.id === id) ??
              null,
          })}
        />,
      ),
    );
    expect(inner).toContain('data-renderer="sprite"');
    expect(inner).not.toContain('role="button"');
    expect(inner).not.toContain('tabindex="0"');
    expect(inner).toContain('aria-hidden="true"');
  });

  it('骨骼形象的预览按钮里同样没有嵌套的按钮语义', () => {
    const inner = pokeButton(
      renderToStaticMarkup(
        <PetPage
          companion={companion()}
          presentation={presentation({}, { figure: 'dafeiyu' })}
          notify={noop}
          avatars={avatars()}
        />,
      ),
    );
    expect(inner).toContain('data-renderer="puppet"');
    expect(inner).not.toContain('role="button"');
    expect(inner).not.toContain('tabindex="0"');
    expect(inner).not.toContain('aria-keyshortcuts');
    expect(inner).toContain('aria-hidden="true"');
  });
});

describe('桌宠页：交互、重力与帧率', () => {
  it('四个开关都在，全屏可点击绑定的是 hideInFullscreen 的反面', () => {
    const html = renderToStaticMarkup(
      <PetPage companion={companion()} presentation={presentation()} notify={noop} />,
    );
    for (const id of [
      'pref-visible',
      'pref-always-on-top',
      'pref-fullscreen-clickable',
      'pref-draggable',
    ]) {
      expect(html).toContain(`data-testid="${id}"`);
    }
    // 默认 hideInFullscreen=false：允许点击。标签与说明都要在。
    expect(html).toContain('全屏应用时允许点击桌宠');
    expect(html).toContain('开启后，其他应用全屏时桌宠仍保持在最上层并可点击');
    expect(html).toContain('拎起松开后会受重力下落并稳稳站回屏幕任务栏上。');
  });

  it('没有保持置顶时全屏点击这一项按不动，并说清要先开哪一项', () => {
    const html = renderToStaticMarkup(
      <PetPage
        companion={companion()}
        presentation={presentation({}, { alwaysOnTop: false })}
        notify={noop}
      />,
    );
    const tag = /<input[^>]*data-testid="pref-fullscreen-clickable"[^>]*>/.exec(html)?.[0] ?? '';
    expect(tag).toContain('disabled');
    expect(html).toContain('需先开启「保持置顶」。');
  });

  it('帧率四挡、锁定高帧率与减少动画都在，说明写清省电逻辑', () => {
    const html = renderToStaticMarkup(
      <PetPage companion={companion()} presentation={presentation()} notify={noop} />,
    );
    for (const value of ['60', '120', '144', 'unlimited']) {
      expect(html).toContain(`data-testid="pref-frame-rate-${value}"`);
    }
    expect(html).toContain('不限');
    expect(html).toContain('走动、拎起、重力下落与互动时的目标渲染帧率。');
    expect(html).toContain('data-testid="pref-lock-fps"');
    expect(html).toContain('关闭时静止待机自动降到 30 FPS 省电');
    // 帧率只影响骨骼与雪碧图形象：这句必须在锁定高帧率这一项上说清，不能只写在档位里。
    expect(html).toContain('适用于骨骼与雪碧图形象');
    expect(html).toContain('仅适用于骨骼与雪碧图形象，矢量形象不受此项影响。');
    expect(html).toContain('data-testid="pref-reduced-motion"');
  });

  it('预览视线以中心为零点，向右、向上为正，超出预览区就夹住', () => {
    const bounds = { left: 100, top: 50, width: 200, height: 100 };
    expect(gazeFromPointer(bounds, { x: 200, y: 100 })).toEqual({ x: 0, y: 0 });
    expect(gazeFromPointer(bounds, { x: 300, y: 50 })).toEqual({ x: 1, y: 1 });
    expect(gazeFromPointer(bounds, { x: 0, y: 500 })).toEqual({ x: -1, y: -1 });
    // 预览区还没量出尺寸时不动眼球，而不是算出 NaN。
    expect(gazeFromPointer({ left: 0, top: 0, width: 0, height: 0 }, { x: 1, y: 1 })).toEqual({
      x: 0,
      y: 0,
    });
  });

  it('自主走动仍是三选一，保留 pref-roam 契约', () => {
    const html = renderToStaticMarkup(
      <PetPage companion={companion()} presentation={presentation()} notify={noop} />,
    );
    for (const mode of ['calm', 'free', 'off']) {
      expect(html).toContain(`data-testid="pref-roam-${mode}"`);
    }
    expect(html).toContain('安静走动');
    expect(html).toContain('自由走动');
    expect(html).toContain('原地待着');
  });
});

describe('删除自定义形象', () => {
  const notes: { message: string; tone: 'ok' | 'danger' }[] = [];
  const notify = (message: string, tone: 'ok' | 'danger'): void => {
    notes.push({ message, tone });
  };
  const clear = (): void => {
    notes.length = 0;
  };

  it('先删包、再写回默认形象，两步都成功才说"已删除并切回默认形象"', async () => {
    clear();
    const order: string[] = [];
    await removeSelectedPack(
      () => {
        order.push('remove');
        return Promise.resolve(true);
      },
      (figure) => {
        order.push(`save:${figure}`);
        return Promise.resolve(true);
      },
      notify,
    );
    expect(order).toEqual(['remove', 'save:minimal']);
    expect(notes).toEqual([{ message: '已删除并切回默认形象', tone: 'ok' }]);
  });

  it('包删了但默认形象没写进去：说清是哪一步失败，不谎报成功', async () => {
    clear();
    await removeSelectedPack(
      () => Promise.resolve(true),
      () => Promise.resolve(false),
      notify,
    );
    expect(notes).toEqual([{ message: '已删除该形象包，但未能保存默认形象切换', tone: 'danger' }]);
  });

  it('删除本身失败就什么都不说：没有发生的事不报告', async () => {
    clear();
    let saved = 0;
    await removeSelectedPack(
      () => Promise.resolve(false),
      () => {
        saved += 1;
        return Promise.resolve(true);
      },
      notify,
    );
    expect(notes).toEqual([]);
    // 包还在，切回默认形象会把用户的选择也一起弄丢。
    expect(saved).toBe(0);
  });
});
