/**
 * 滑杆的受控回归（WP8-R1 Must-Fix #7）：只提交真实改动、失败退回权威值。
 *
 * 仓库里没有 jsdom/testing-library，这里沿用 voice-setup.test.ts / reply-materials.test.ts
 * 的做法：用最小 React 替身驱动**真实**的 RangeRow（hook 槽按调用顺序、setter 真重渲染、
 * effect 按依赖重跑），元素手工构造，不经过 JSX。
 *
 * 三条断言都对应真实发生的错误：
 * 1. Tab / Shift+Tab 只是经过滑杆，松手不该写盘；
 * 2. 同一次按压的 pointerup / keyup / blur 只能写一次；
 * 3. 写失败后草稿必须退回权威值，滑杆数字不能替一次没发生的保存作证。
 */
import { describe, expect, it, vi } from 'vitest';

import { RangeRow } from './pet.js';

const harness = vi.hoisted(() => ({
  instances: new Map<string, { slots: unknown[] }>(),
  current: null as { slots: unknown[] } | null,
  cursor: 0,
  dirty: false,
  effects: [] as unknown[],
}));

vi.mock('react', () => {
  interface Slot {
    state?: unknown;
    ref?: { current: unknown };
    effect?: () => void | (() => void);
    effectDeps?: readonly unknown[];
    cleanup?: () => void;
  }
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
    useId: (): string => 'test-range-id',
    useState: <T>(initial: T): readonly [T, (next: unknown) => void] => {
      const entry = slot();
      if (!('state' in entry)) entry.state = initial;
      const setter = (next: unknown): void => {
        entry.state =
          typeof next === 'function' ? (next as (previous: T) => T)(entry.state as T) : next;
        harness.dirty = true;
      };
      return [entry.state as T, setter] as const;
    },
    useRef: <T>(initial: T): { current: T } => {
      const entry = slot();
      entry.ref ??= { current: initial };
      return entry.ref as { current: T };
    },
    useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]): void => {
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

interface Slot {
  effect?: () => void | (() => void);
  cleanup?: () => void;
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
  const queue = harness.effects.splice(0) as Slot[];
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

function fire(node: VNode, name: string): void {
  const handler = node.props[name];
  if (typeof handler !== 'function') throw new Error(`该元素没有 ${name}`);
  (handler as () => void)();
}

/** 模拟用户把滑杆拖到某个值但尚未松手。 */
function dragTo(id: string, next: number): void {
  const input = byTestId(id);
  const onChange = input.props['onChange'];
  if (typeof onChange !== 'function') throw new Error('滑杆没有 onChange');
  (onChange as (event: { target: { value: string } }) => void)({
    target: { value: String(next) },
  });
  renderTree();
}

/** 模拟用户把滑杆拖到某个值：触发原生 change，再按给定顺序松手。 */
function slide(id: string, next: number, release: readonly string[] = ['onPointerUp']): void {
  dragTo(id, next);
  for (const name of release) fire(byTestId(id), name);
}

type Commit = (next: number, expectedRevision?: number) => Promise<boolean> | boolean;

function mount(props: {
  value: number;
  onCommit: Commit;
  onDraft?: (next: number) => void;
  revision?: number;
  disabled?: boolean;
}): void {
  harness.instances.clear();
  harness.effects.length = 0;
  harness.current = null;
  harness.cursor = 0;
  rootElement = {
    type: RangeRow,
    props: {
      label: '角色外发光',
      min: 0,
      max: 16,
      unit: '',
      value: props.value,
      disabled: props.disabled ?? false,
      testId: 'pref-glow',
      onCommit: props.onCommit,
      ...(props.revision === undefined ? {} : { revision: props.revision }),
      ...(props.onDraft === undefined ? {} : { onDraft: props.onDraft }),
    },
  };
  harness.dirty = false;
  renderTree();
}

/**
 * 外部权威值刷新：换 props 再渲染一次，等价于父级拿到一份新的记录。
 * 草稿在 `useEffect([value])` 里跟随，所以这里要把 effect 跑完并收敛。
 */
function rerender(props: { value: number; revision?: number }): void {
  const element = rootElement as { props: Record<string, unknown> };
  element.props = {
    ...element.props,
    value: props.value,
    ...(props.revision === undefined ? {} : { revision: props.revision }),
  };
  harness.dirty = false;
  renderTree();
  for (let round = 0; round < 8 && harness.dirty; round += 1) {
    harness.dirty = false;
    renderTree();
  }
}

describe('滑杆：只提交真实改动', () => {
  it('没改动时松手（Tab / Shift+Tab 经过滑杆）绝不调用 save', () => {
    const onCommit = vi.fn<Commit>(() => true);
    mount({ value: 4, onCommit });
    // 只是聚焦再松开：pointerup / keyup / blur 各来一次。
    fire(byTestId('pref-glow'), 'onPointerUp');
    fire(byTestId('pref-glow'), 'onKeyUp');
    fire(byTestId('pref-glow'), 'onBlur');
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('拖到新值才提交，且同一次按压只写一次盘', () => {
    const onCommit = vi.fn<Commit>(() => Promise.resolve(true));
    mount({ value: 4, onCommit });
    slide('pref-glow', 9, ['onPointerUp', 'onKeyUp', 'onBlur']);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(9, undefined);
    // 再松一次也不会重复提交同一个值。
    fire(byTestId('pref-glow'), 'onKeyUp');
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('连续拖动到两个不同值：两次都提交', () => {
    const onCommit = vi.fn<Commit>(() => true);
    mount({ value: 0, onCommit });
    slide('pref-glow', 3);
    slide('pref-glow', 7);
    expect(onCommit.mock.calls).toEqual([
      [3, undefined],
      [7, undefined],
    ]);
  });
});

describe('滑杆：保存失败后回退权威值', () => {
  it('save 返回 false 时草稿退回权威值，滑杆不再显示未保存的数字', async () => {
    mount({ value: 4, onCommit: () => Promise.resolve(false) });
    slide('pref-glow', 12);
    // 提交是异步的：失败回来之后才回退。
    expect(byTestId('pref-glow').props['value']).toBe(12);
    await flush();
    expect(byTestId('pref-glow').props['value']).toBe(4);
  });

  it('失败回退后重试同一个数值仍会真的再提交一次', async () => {
    const onCommit = vi.fn<Commit>(() => Promise.resolve(false));
    mount({ value: 4, onCommit });
    slide('pref-glow', 12);
    await flush();
    expect(onCommit).toHaveBeenCalledTimes(1);
    // 回退清掉了提交记录：用户再拖到 12 是新的意图，不能被当成重复提交吞掉。
    slide('pref-glow', 12);
    expect(onCommit).toHaveBeenCalledTimes(2);
  });

  it('同步返回 false 也立刻回退，不等一个 Promise', () => {
    mount({ value: 2, onCommit: () => false });
    slide('pref-glow', 11);
    // 同步结论在提交那一刻就落地：重渲染一次即可看到回退，不需要等微任务。
    renderTree();
    expect(byTestId('pref-glow').props['value']).toBe(2);
  });

  it('保存成功时保留草稿，并跟随权威值一起前进', async () => {
    mount({ value: 4, onCommit: () => Promise.resolve(true) });
    slide('pref-glow', 10);
    await flush();
    expect(byTestId('pref-glow').props['value']).toBe(10);
  });
});

/**
 * 回归（WP8-R2 Must-Fix #7）：失败回退必须同时回到**最新**权威值，且只回退一次。
 *
 * 三条都对应真实发生过的错误：
 * 1. 字号 100% 拖到 160% 保存失败后，示例区（`onDraft`）仍停在 20.8px；
 * 2. 保存期间权威值刷新到 115%，旧回调把滑杆与示例倒写回 100%；
 * 3. 冲突（CAS 过期）时要按用户动手时的 revision 提交，而不是最新那条。
 */
describe('滑杆：失败回退与 CAS 基线', () => {
  it('保存失败时草稿与 onDraft 一起退回权威值', async () => {
    const drafts: number[] = [];
    mount({
      value: 100,
      onDraft: (next) => drafts.push(next),
      onCommit: () => Promise.resolve(false),
    });
    slide('pref-glow', 160);
    expect(byTestId('pref-glow').props['value']).toBe(160);
    expect(drafts).toEqual([160]);
    await flush();
    // 滑杆与外部示例一起回到权威值：不留 160（20.8px）这种没写进去的数字。
    expect(byTestId('pref-glow').props['value']).toBe(100);
    expect(drafts).toEqual([160, 100]);
  });

  it('保存期间权威值更新到 115 后再返回 false：停在 115，不被旧回调倒写回 100', async () => {
    let settle: (ok: boolean) => void = () => undefined;
    const drafts: number[] = [];
    mount({
      value: 100,
      onDraft: (next) => drafts.push(next),
      onCommit: () => new Promise<boolean>((resolve) => (settle = resolve)),
    });
    slide('pref-glow', 160);
    expect(drafts).toEqual([160]);

    // 保存还没回来，别处把记录改成 115：草稿跟随权威值。
    rerender({ value: 115 });
    expect(byTestId('pref-glow').props['value']).toBe(115);

    // 旧那次提交这时才失败：它已经过期，不得把显示倒写回 100。
    settle(false);
    await flush();
    expect(byTestId('pref-glow').props['value']).toBe(115);
    expect(drafts).toEqual([160, 115]);
  });

  it('编辑起始时捕获 revision，提交前外部刷新到更高 revision 仍按起始基线提交', async () => {
    const onCommit = vi.fn<Commit>(() => Promise.resolve(true));
    mount({ value: 100, revision: 1, onCommit });
    slide('pref-glow', 160);
    expect(onCommit).toHaveBeenCalledWith(160, 1);

    // 外部刷新到 revision=2 之后再改一次：新的一次编辑用新的基线。
    rerender({ value: 115, revision: 2 });
    slide('pref-glow', 130);
    expect(onCommit).toHaveBeenLastCalledWith(130, 2);
  });

  it('松手前外部刷新同字段后继续拖动，仍按起始 revision 1 提交，冲突回退后 blur 绝不二次覆写', async () => {
    const drafts: number[] = [];
    const onCommit = vi.fn<Commit>(() => Promise.resolve(false));
    mount({
      value: 100,
      revision: 1,
      onDraft: (next) => drafts.push(next),
      onCommit,
    });
    // 从 revision=1 开始拖动，尚未松手。
    dragTo('pref-glow', 140);
    // 松手前同字段在外部刷新到 115 / revision=2：拖动中的滑杆和预览都保持 140，不撕裂。
    rerender({ value: 115, revision: 2 });
    expect(byTestId('pref-glow').props['value']).toBe(140);
    expect(drafts).toEqual([140]);
    // 用户继续拖动并松手：仍必须按起始基线 revision=1 提交，让宿主发现 CAS 冲突。
    dragTo('pref-glow', 150);
    fire(byTestId('pref-glow'), 'onPointerUp');
    expect(onCommit).toHaveBeenCalledWith(150, 1);

    // 冲突回退后即使在重渲染前紧随 blur，也绝不能用 revision 2 二次提交 150 覆盖 115。
    await Promise.resolve();
    fire(byTestId('pref-glow'), 'onBlur');
    await flush();
    fire(byTestId('pref-glow'), 'onBlur');
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(byTestId('pref-glow').props['value']).toBe(115);
    expect(drafts.at(-1)).toBe(115);
  });

  it('拖离原值再拖回原值后松手，清掉旧基线；后续新编辑按最新 revision 提交', () => {
    const onCommit = vi.fn<Commit>(() => true);
    mount({ value: 100, revision: 1, onCommit });
    // 拖到 140 再拖回 100 并松手：没有实质改动，不提交，且本轮基线必须清掉。
    dragTo('pref-glow', 140);
    dragTo('pref-glow', 100);
    fire(byTestId('pref-glow'), 'onPointerUp');
    expect(onCommit).not.toHaveBeenCalled();

    // 外部把其它字段改到 revision=2（本字段仍是 100），再发起新编辑：必须按 revision=2 提交。
    rerender({ value: 100, revision: 2 });
    slide('pref-glow', 130);
    expect(onCommit).toHaveBeenCalledWith(130, 2);
  });

  it('保存 130 成功后外部立即改回原值 100（仅 revision 前进），滑杆与 onDraft 仍回到 100', async () => {
    const drafts: number[] = [];
    let settle: (ok: boolean) => void = () => undefined;
    mount({
      value: 100,
      revision: 1,
      onDraft: (next) => drafts.push(next),
      onCommit: () => new Promise<boolean>((resolve) => (settle = resolve)),
    });
    slide('pref-glow', 130);
    expect(byTestId('pref-glow').props['value']).toBe(130);

    // 顺序 A：保存先成功返回，随后 React 合并渲染只收到 revision=3 且 value 仍是 100。
    settle(true);
    await flush();
    rerender({ value: 100, revision: 3 });
    expect(byTestId('pref-glow').props['value']).toBe(100);
    expect(drafts.at(-1)).toBe(100);

    // 顺序 B：revision=5 / value=100 先到，随后保存成功回调才回来，同样回到 100。
    slide('pref-glow', 130);
    rerender({ value: 100, revision: 5 });
    settle(true);
    await flush();
    expect(byTestId('pref-glow').props['value']).toBe(100);
    expect(drafts.at(-1)).toBe(100);
  });

  it('没有 revision 时按 undefined 提交，不编一个基线', async () => {
    const onCommit = vi.fn<Commit>(() => true);
    mount({ value: 4, onCommit });
    slide('pref-glow', 9);
    expect(onCommit).toHaveBeenCalledWith(9, undefined);
  });
});
