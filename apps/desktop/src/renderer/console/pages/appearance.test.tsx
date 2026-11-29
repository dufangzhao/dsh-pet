import type { DesktopPresentationPreferences } from '@pet/contracts';

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type * as ReactModule from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type { LocalPresentationView } from '../../shared/use-local-presentation.js';
import { AppearancePage, HOVER_ACTIONS, hoverSelection } from './appearance.js';

const noop = (): void => undefined;

/**
 * 交互回归用的最小 React 替身（仓库里没有 jsdom/testing-library）。
 *
 * 同一个文件里还有一批 `renderToStaticMarkup` 的静态断言：它们走**真的** React。
 * 所以这里的 hook 是双模的——只有自定义渲染器把 `harness.current` 指到某个实例时
 * 才用槽位；其余情况（真 React 的渲染）原样转交给真 hook。
 */
const harness = vi.hoisted(() => ({
  instances: new Map<string, { slots: unknown[] }>(),
  current: null as { slots: unknown[] } | null,
  cursor: 0,
  dirty: false,
  effects: [] as unknown[],
}));

vi.mock('react', async (importOriginal) => {
  interface Slot {
    state?: unknown;
    ref?: { current: unknown };
    memo?: unknown;
    memoDeps?: readonly unknown[];
    effect?: () => void | (() => void);
    effectDeps?: readonly unknown[];
    cleanup?: () => void;
  }
  const actual = await importOriginal<typeof ReactModule>();
  const slot = (): Slot => {
    const instance = harness.current;
    if (instance === null) throw new Error('hook 只能在渲染中调用');
    const index = harness.cursor;
    harness.cursor += 1;
    const slots = instance.slots as Slot[];
    return (slots[index] ??= {});
  };
  const sameDeps = (left: readonly unknown[] | undefined, right: readonly unknown[] | undefined) =>
    left !== undefined &&
    right !== undefined &&
    left.length === right.length &&
    left.every((item, index) => Object.is(item, right[index]));
  return {
    ...actual,
    useId: (): string => (harness.current === null ? actual.useId() : 'test-range-id'),
    useState: <T,>(initial: T): readonly [T, (next: unknown) => void] => {
      if (harness.current === null)
        return actual.useState(initial) as unknown as readonly [T, (next: unknown) => void];
      const entry = slot();
      // 与 React 一致：初值是函数时按惰性初始化调用一次，之后不再调用。
      if (!('state' in entry))
        entry.state = typeof initial === 'function' ? (initial as () => T)() : initial;
      const setter = (next: unknown): void => {
        entry.state =
          typeof next === 'function' ? (next as (previous: T) => T)(entry.state as T) : next;
        harness.dirty = true;
      };
      return [entry.state as T, setter] as const;
    },
    useRef: <T,>(initial: T): { current: T } => {
      if (harness.current === null) return actual.useRef(initial);
      const entry = slot();
      entry.ref ??= { current: initial };
      return entry.ref as { current: T };
    },
    useMemo: <T,>(make: () => T, deps: readonly unknown[]): T => {
      if (harness.current === null) return actual.useMemo(make, deps);
      const entry = slot();
      if (entry.memo === undefined || !sameDeps(entry.memoDeps, deps)) {
        entry.memo = make();
        entry.memoDeps = [...deps];
      }
      return entry.memo as T;
    },
    useSyncExternalStore: <T,>(subscribe: unknown, read: () => T): T => {
      if (harness.current !== null) return read();
      return actual.useSyncExternalStore(subscribe as never, read, read);
    },
    useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]): void => {
      if (harness.current === null) {
        actual.useEffect(effect, deps);
        return;
      }
      const entry = slot();
      if (sameDeps(entry.effectDeps, deps)) return;
      if (deps !== undefined) entry.effectDeps = [...deps];
      entry.effect = effect;
      harness.effects.push(entry);
    },
  };
});

// ------------------------------------------------------------ 最小渲染器

interface VNode {
  tag: string;
  props: Record<string, unknown>;
  children: VNode[];
}

let root: VNode[] = [];
let rootElement: unknown = null;

function instanceAt(key: string): { slots: unknown[] } {
  const existing = harness.instances.get(key);
  if (existing !== undefined) return existing;
  const created = { slots: [] as unknown[] };
  harness.instances.set(key, created);
  return created;
}

function renderNode(node: unknown, key: string): VNode[] {
  if (node === null || node === undefined || typeof node === 'boolean') return [];
  if (typeof node === 'string' || typeof node === 'number')
    return [{ tag: '#text', props: { value: String(node) }, children: [] }];
  if (Array.isArray(node))
    return node.flatMap((child, index) => renderNode(child, `${key}.${index}`));
  const element = node as { type: unknown; props: Record<string, unknown> };
  // Fragment（页面根节点就是一段 `<>…</>`）：不产标签，只把子节点摊平。
  if (typeof element.type === 'symbol') return renderNode(element.props['children'], key);
  if (typeof element.type === 'string')
    return [
      {
        tag: element.type,
        props: element.props,
        children: renderNode(element.props['children'], `${key}>`),
      },
    ];
  if (typeof element.type === 'function') {
    const instance = instanceAt(key);
    const previousCurrent = harness.current;
    const previousCursor = harness.cursor;
    harness.current = instance;
    harness.cursor = 0;
    let output: unknown;
    try {
      output = (element.type as (input: Record<string, unknown>) => unknown)(element.props);
    } finally {
      harness.current = previousCurrent;
      harness.cursor = previousCursor;
    }
    return renderNode(output, `${key}>`);
  }
  return [];
}

function runEffects(): void {
  const queue = harness.effects.splice(0) as {
    effect?: () => void | (() => void);
    cleanup?: () => void;
  }[];
  for (const entry of queue) {
    entry.cleanup?.();
    const off = entry.effect?.();
    if (typeof off === 'function') entry.cleanup = off;
    else delete entry.cleanup;
  }
}

function renderTree(): void {
  harness.effects.length = 0;
  if (rootElement === null) return;
  root = renderNode(rootElement, 'root');
  runEffects();
}

async function flush(): Promise<void> {
  for (let round = 0; round < 24; round += 1) {
    for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (!harness.dirty) return;
    harness.dirty = false;
    renderTree();
  }
  throw new Error('渲染没有收敛：状态在反复变化');
}

function findAll(nodes: readonly VNode[], predicate: (node: VNode) => boolean): VNode[] {
  const found: VNode[] = [];
  const visit = (list: readonly VNode[]): void => {
    for (const node of list) {
      if (predicate(node)) found.push(node);
      visit(node.children);
    }
  };
  visit(nodes);
  return found;
}

function only(nodes: readonly VNode[], what: string): VNode {
  const [first, second] = nodes;
  if (first === undefined || second !== undefined)
    throw new Error(`期望唯一匹配「${what}」，实际 ${nodes.length} 个`);
  return first;
}

function byTestId(id: string): VNode {
  return only(
    findAll(root, (node) => node.props['data-testid'] === id),
    id,
  );
}

/** 示例气泡此刻的行内字号，例如 `13px`；它和滑杆必须同时进退。 */
function previewFontSize(): string {
  const bubble = only(
    findAll(byTestId('bubble-preview').children, (node) => node.tag === 'p'),
    'bubble-preview 的正文',
  );
  const style = bubble.props['style'] as { fontSize?: number } | undefined;
  return `${style?.fontSize}px`;
}

function mount(over: Partial<LocalPresentationView> = {}, prefs = {}): void {
  harness.instances.clear();
  harness.effects.length = 0;
  harness.current = null;
  harness.cursor = 0;
  rootElement = {
    type: AppearancePage,
    props: { presentation: presentation(over, prefs), notify: noop },
  };
  harness.dirty = false;
  renderTree();
}

/** 外部记录刷新：换 props 再渲染，等价于父级拿到一份新的快照。 */
function rerender(over: Partial<LocalPresentationView>, prefs = {}, revision?: number): void {
  const element = rootElement as { props: Record<string, unknown> };
  const previous = element.props['presentation'] as LocalPresentationView;
  const next = presentation({ save: previous.save, ...over }, prefs);
  element.props = {
    ...element.props,
    presentation:
      revision === undefined || next.snapshot === null
        ? next
        : { ...next, snapshot: { ...next.snapshot, revision } },
  };
  harness.dirty = false;
  renderTree();
  for (let round = 0; round < 8 && harness.dirty; round += 1) {
    harness.dirty = false;
    renderTree();
  }
}

function dragTo(id: string, next: number): void {
  const input = byTestId(id);
  const onChange = input.props['onChange'];
  if (typeof onChange !== 'function') throw new Error('滑杆没有 onChange');
  (onChange as (event: { target: { value: string } }) => void)({
    target: { value: String(next) },
  });
  renderTree();
}

function release(id: string): void {
  const onPointerUp = byTestId(id).props['onPointerUp'];
  if (typeof onPointerUp !== 'function') throw new Error('滑杆没有 onPointerUp');
  (onPointerUp as () => void)();
}

function slide(id: string, next: number): void {
  dragTo(id, next);
  release(id);
}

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

describe('习惯页：结构', () => {
  it('四张卡片各就各位：配色、气泡、快捷按键、常规与更新', () => {
    const html = renderToStaticMarkup(
      <AppearancePage presentation={presentation()} notify={noop} appVersion="1.2.3" />,
    );
    for (const title of [
      '界面配色',
      '气泡大小与速度示例',
      '右键与悬停快捷按键',
      '常规习惯与更新',
    ]) {
      expect(html).toContain(title);
    }
    expect(html).toContain('data-testid="theme-studio"');
  });

  it('没有本机记录：只说这件事，不画能点的开关', () => {
    const html = renderToStaticMarkup(
      <AppearancePage presentation={presentation({ snapshot: null })} notify={noop} />,
    );
    expect(html).toContain('没有可用的外观记录');
    expect(html).not.toContain('data-testid="pref-bubbleFontSize"');
  });
});

describe('习惯页：气泡示例', () => {
  it('示例区把当前字号按 13px 基准换算成行内字号', () => {
    const html = renderToStaticMarkup(
      <AppearancePage presentation={presentation({}, { bubbleFontSize: 120 })} notify={noop} />,
    );
    expect(html).toContain('data-testid="bubble-preview"');
    expect(html).toContain('data-testid="bubble-preview-replay"');
    // (13 * 120) / 100 = 15.6px，与 petPresentationStyle 同一条公式。
    expect(html).toContain('font-size:15.6px');
    expect(html).toContain('你好呀！这是当前字号和出现速度的气泡示例');
  });

  it('两根滑杆与三个气泡开关都在，范围与契约一致', () => {
    const html = renderToStaticMarkup(
      <AppearancePage presentation={presentation()} notify={noop} />,
    );
    for (const id of [
      'pref-bubbleFontSize',
      'pref-bubbleSpeed',
      'pref-saidBubble',
      'pref-statusBubble',
      'pref-doubleClickTyping',
    ]) {
      expect(html).toContain(`data-testid="${id}"`);
    }
    expect(html).toContain('min="80"');
    expect(html).toContain('max="160"');
    expect(html).toContain('min="50"');
    expect(html).toContain('max="200"');
  });

  /**
   * 回归（Must-Fix #7）：滑杆以权威值为准，草稿只是显示。
   *
   * 记录里的字号是 120 时，滑杆必须从 120 开始；草稿只活在拖动过程中。
   */
  it('滑杆从权威值起步，不把上一份草稿当成已保存的值', () => {
    const html = renderToStaticMarkup(
      <AppearancePage presentation={presentation({}, { bubbleFontSize: 120 })} notify={noop} />,
    );
    const slider = /<input[^>]*data-testid="pref-bubbleFontSize"[^>]*>/.exec(html)?.[0] ?? '';
    expect(slider).toContain('value="120"');
    expect(slider).toContain('aria-valuetext="120%"');
  });

  it('示例重播按钮存在，初始显示完整示例文案', () => {
    const html = renderToStaticMarkup(
      <AppearancePage presentation={presentation()} notify={noop} />,
    );
    expect(html).toContain('重播示例');
    // 还没点重播：示例直接给全文，不自己开演。
    expect(html).toContain('调整下方滑杆会立刻变化');
  });

  /**
   * 回归（Must-Fix #7）：示例的逐字节奏必须接在 speedDraft 上。
   *
   * 断言组件真的把草稿速度传进了桌宠同款揭示器（useRevealedText 的 speed 参数），
   * 而不是像旧实现那样只在按下“重播”那一刻取一次快照。
   */
  it('示例的揭示器读的是实时速度草稿，不是重播那一刻的快照', () => {
    const source = readFileSync(
      fileURLToPath(new URL('./appearance.tsx', import.meta.url)),
      'utf8',
    );
    // 示例那一遍把 speed 直接交给揭示器（没有中间快照对象）。
    expect(source).toContain('useRevealedText(BUBBLE_SAMPLE, !reducedMotion, speed)');
    // 两根滑杆都接上实时草稿。
    expect(source).toContain('onDraft={setSpeedDraft}');
    expect(source).toContain('onDraft={setFontSizeDraft}');
    // 提交走保存的真实结论：失败要能退回权威值。
    expect(source).toContain('return ok;');
  });
});

describe('习惯页：快捷按键', () => {
  it('6 个真接线的动作逐个列出，每个都是原生 checkbox', () => {
    const html = renderToStaticMarkup(
      <AppearancePage presentation={presentation()} notify={noop} />,
    );
    expect(html).toContain('data-testid="pref-hover-actions"');
    for (const action of HOVER_ACTIONS) {
      expect(html).toContain(`data-testid="pref-hover-${action.id}"`);
      expect(html).toContain(action.text);
    }
    expect(HOVER_ACTIONS).toHaveLength(6);
    // 旧资料里的 voice 已经下线，不再出现在可勾选项里。
    expect(html).not.toContain('data-testid="pref-hover-voice"');
  });

  it('旧值里的 voice 被过滤掉，其余按固定顺序保留', () => {
    expect(hoverSelection(['voice', 'hide', 'chat'])).toEqual(['chat', 'hide']);
    expect(hoverSelection([])).toEqual([]);
    // 未知键一律丢弃：菜单里不出现按了没反应的一格。
    expect(hoverSelection(['nope', 'dress'])).toEqual(['dress']);
  });

  it('勾选状态跟着记录走，且不因 voice 而错位', () => {
    const html = renderToStaticMarkup(
      <AppearancePage
        presentation={presentation({}, { hover: ['voice', 'chat', 'hide'] })}
        notify={noop}
      />,
    );
    const chat = /<input[^>]*data-testid="pref-hover-chat"[^>]*>/.exec(html)?.[0] ?? '';
    const hide = /<input[^>]*data-testid="pref-hover-hide"[^>]*>/.exec(html)?.[0] ?? '';
    const roam = /<input[^>]*data-testid="pref-hover-roam"[^>]*>/.exec(html)?.[0] ?? '';
    expect(chat).toContain('checked');
    expect(hide).toContain('checked');
    expect(roam).not.toContain('checked');
  });
});

describe('习惯页：常规与更新', () => {
  it('音效与位置记忆两个开关都在，位置那句说明写清是任务栏上的横向位置', () => {
    const html = renderToStaticMarkup(
      <AppearancePage presentation={presentation()} notify={noop} />,
    );
    expect(html).toContain('data-testid="pref-soundEnabled"');
    expect(html).toContain('data-testid="pref-rememberPosition"');
    expect(html).toContain('下次启动时恢复上次停靠在任务栏上的横向位置。');
  });

  it('版本如实呈现，更新说明不伪造一个能开的自动更新开关', () => {
    const html = renderToStaticMarkup(
      <AppearancePage presentation={presentation()} notify={noop} appVersion="1.2.3" />,
    );
    expect(html).toContain('data-testid="habits-update-info"');
    expect(html).toContain('1.2.3');
    expect(html).toContain('自动更新暂未接入更新服务器；当前版本支持从发布包手动更新。');
    // 没接服务器就不放自动更新开关。
    expect(html).not.toContain('自动更新</span>');
    expect(html).not.toContain('data-testid="pref-auto-update"');
  });

  it('读不到版本时说本地构建，不编一个版本号', () => {
    const html = renderToStaticMarkup(
      <AppearancePage presentation={presentation()} notify={noop} appVersion={null} />,
    );
    expect(html).toContain('本地构建');
    expect(html).not.toContain('0.0.0');
  });
});

/**
 * 回归（WP8-R2 Must-Fix #7）：失败回退要连示例一起退，且不被旧回调倒写。
 *
 * 用户看到的是滑杆数字与示例字号两块：只退一块，另一块就替一次没发生的保存作证。
 * 示例的字号是 (13 × 百分比) / 100，所以 100% = 13px、160% = 20.8px、115% = 14.95px。
 */
describe('习惯页：字号滑杆失败回退与 CAS 基线', () => {
  it('100% 拖到 160% 保存失败后，滑杆与示例字号一起回到 13px', async () => {
    mount({ save: async () => false }, { bubbleFontSize: 100 });
    expect(previewFontSize()).toBe('13px');

    slide('pref-bubbleFontSize', 160);
    // 拖动过程中示例立刻跟着变：这是滑杆自己的实时预览。
    expect(previewFontSize()).toBe('20.8px');

    await flush();
    // 保存没成功：滑杆与示例一起退回权威值，绝不残留 20.8px。
    expect(byTestId('pref-bubbleFontSize').props['value']).toBe(100);
    expect(previewFontSize()).toBe('13px');
  });

  it('保存期间权威字号刷新到 115% 后返回 false：滑杆与示例停在 115%，不被倒写回 100%', async () => {
    let settle: (ok: boolean) => void = () => undefined;
    mount(
      { save: () => new Promise<boolean>((resolve) => (settle = resolve)) },
      { bubbleFontSize: 100 },
    );
    slide('pref-bubbleFontSize', 160);
    expect(previewFontSize()).toBe('20.8px');

    // 保存还没回来，记录在别处被改成 115%：滑杆与示例都跟随权威值。
    rerender({}, { bubbleFontSize: 115 });
    expect(byTestId('pref-bubbleFontSize').props['value']).toBe(115);
    expect(previewFontSize()).toBe('14.95px');

    // 旧那次提交这时才失败：它已经过期，不能把显示倒写回 100%。
    settle(false);
    await flush();
    expect(byTestId('pref-bubbleFontSize').props['value']).toBe(115);
    expect(previewFontSize()).toBe('14.95px');
  });

  it('按编辑起始时的 revision 提交：编辑中途外部刷新到更高 revision 仍用起始基线', () => {
    const save = vi.fn<LocalPresentationView['save']>(async () => true);
    mount({ save }, { bubbleFontSize: 100 });
    // 拖动改值 -> 松手提交：这次编辑的基线是当前快照的 revision（3）。
    slide('pref-bubbleFontSize', 160);
    expect(save).toHaveBeenCalledWith({ bubbleFontSize: 160 }, 3);

    // 外部刷新到 revision=4 之后再改一次：新的一次编辑用新的基线。
    rerender({}, { bubbleFontSize: 115 }, 4);
    expect(byTestId('pref-bubbleFontSize').props['value']).toBe(115);
    slide('pref-bubbleFontSize', 130);
    expect(byTestId('pref-bubbleFontSize').props['value']).toBe(130);
    expect(save.mock.calls).toHaveLength(2);
    expect(save).toHaveBeenLastCalledWith({ bubbleFontSize: 130 }, 4);
  });

  it('松手前同字段外部刷新后继续拖动：滑杆与预览保持一致，按起始 revision 3 提交，冲突后 blur 不覆写', async () => {
    const save = vi.fn<LocalPresentationView['save']>(async () => false);
    mount({ save }, { bubbleFontSize: 100 });
    dragTo('pref-bubbleFontSize', 140);
    // 松手前同字段在外部刷新到 115% / revision=4：拖动中滑杆和预览保持 140%（18.2px）不分裂。
    rerender({}, { bubbleFontSize: 115 }, 4);
    expect(byTestId('pref-bubbleFontSize').props['value']).toBe(140);
    expect(previewFontSize()).toBe('18.2px');

    dragTo('pref-bubbleFontSize', 150);
    release('pref-bubbleFontSize');
    expect(save).toHaveBeenCalledWith({ bubbleFontSize: 150 }, 3);

    // 冲突返回后紧跟 blur（重渲染前和重渲染后）：绝不按 revision 4 二次提交 150% 覆盖 115%。
    await Promise.resolve();
    const blurBefore = byTestId('pref-bubbleFontSize').props['onBlur'] as () => void;
    blurBefore();
    await flush();
    const blurAfter = byTestId('pref-bubbleFontSize').props['onBlur'] as () => void;
    blurAfter();
    expect(save).toHaveBeenCalledTimes(1);
    expect(byTestId('pref-bubbleFontSize').props['value']).toBe(115);
    expect(previewFontSize()).toBe('14.95px');
  });

  it('拖离原值再拖回原值后松手：清掉旧基线，下一次编辑按最新 revision 4 提交', () => {
    const save = vi.fn<LocalPresentationView['save']>(async () => true);
    mount({ save }, { bubbleFontSize: 100 });
    dragTo('pref-bubbleFontSize', 140);
    dragTo('pref-bubbleFontSize', 100);
    release('pref-bubbleFontSize');
    expect(save).not.toHaveBeenCalled();

    rerender({}, { bubbleFontSize: 100 }, 4);
    slide('pref-bubbleFontSize', 130);
    expect(save).toHaveBeenCalledWith({ bubbleFontSize: 130 }, 4);
  });

  it('保存 130% 成功后外部立即改回 100%（两次渲染 value 均为 100、revision 前进）：滑杆与预览同步回到 100% / 13px', async () => {
    let settle: (ok: boolean) => void = () => undefined;
    const save = vi.fn<LocalPresentationView['save']>(
      () => new Promise<boolean>((resolve) => (settle = resolve)),
    );
    mount({ save }, { bubbleFontSize: 100 });
    slide('pref-bubbleFontSize', 130);
    expect(byTestId('pref-bubbleFontSize').props['value']).toBe(130);
    expect(previewFontSize()).toBe('16.9px');

    settle(true);
    await flush();
    // React 合并跳过中间的 130% 帧，只看到 revision 从 3 跳到 5、value 仍为 100%。
    rerender({}, { bubbleFontSize: 100 }, 5);
    expect(byTestId('pref-bubbleFontSize').props['value']).toBe(100);
    expect(previewFontSize()).toBe('13px');
  });
});
