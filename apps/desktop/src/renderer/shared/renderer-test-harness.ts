import type * as ReactModule from 'react';

/** 用 React 元素驱动 renderer 控件，保留 hook、key 与 effect 的生命周期。 */
const harness = {
  instances: new Map<string, { slots: Slot[]; visited: boolean }>(),
  current: null as { slots: Slot[] } | null,
  cursor: 0,
  dirty: false,
  effects: [] as Slot[],
};

interface Slot {
  state?: unknown;
  ref?: { current: unknown };
  memo?: unknown;
  memoDeps?: readonly unknown[];
  effect?: () => void | (() => void);
  effectDeps?: readonly unknown[];
  cleanup?: () => void;
}

export function mockRendererReact(actual: typeof ReactModule) {
  const slot = (): Slot => {
    const instance = harness.current;
    if (instance === null) throw new Error('hook 只能在渲染中调用');
    const index = harness.cursor;
    harness.cursor += 1;
    return (instance.slots[index] ??= {});
  };
  const sameDeps = (left: readonly unknown[] | undefined, right: readonly unknown[] | undefined) =>
    left !== undefined &&
    right !== undefined &&
    left.length === right.length &&
    left.every((item, index) => Object.is(item, right[index]));
  const useEffect = (effect: () => void | (() => void), deps?: readonly unknown[]): void => {
    if (harness.current === null) {
      actual.useEffect(effect, deps);
      return;
    }
    const entry = slot();
    if (sameDeps(entry.effectDeps, deps)) return;
    if (deps !== undefined) entry.effectDeps = [...deps];
    entry.effect = effect;
    harness.effects.push(entry);
  };
  return {
    ...actual,
    useId: (): string => (harness.current === null ? actual.useId() : 'test-id'),
    useState: <T>(initial: T): readonly [T, (next: unknown) => void] => {
      if (harness.current === null)
        return actual.useState(initial) as unknown as readonly [T, (next: unknown) => void];
      const entry = slot();
      if (!('state' in entry))
        entry.state = typeof initial === 'function' ? (initial as () => T)() : initial;
      const setter = (next: unknown): void => {
        const value =
          typeof next === 'function' ? (next as (previous: T) => T)(entry.state as T) : next;
        if (Object.is(value, entry.state)) return;
        entry.state = value;
        harness.dirty = true;
      };
      return [entry.state as T, setter] as const;
    },
    useRef: <T>(initial: T): { current: T } => {
      if (harness.current === null) return actual.useRef(initial);
      const entry = slot();
      entry.ref ??= { current: initial };
      return entry.ref as { current: T };
    },
    useMemo: <T>(make: () => T, deps: readonly unknown[]): T => {
      if (harness.current === null) return actual.useMemo(make, deps);
      const entry = slot();
      if (entry.memo === undefined || !sameDeps(entry.memoDeps, deps)) {
        entry.memo = make();
        entry.memoDeps = [...deps];
      }
      return entry.memo as T;
    },
    useCallback: <T>(callback: T, deps: readonly unknown[]): T => {
      if (harness.current === null) return actual.useCallback(callback as never, deps) as T;
      const entry = slot();
      if (entry.memo === undefined || !sameDeps(entry.memoDeps, deps)) {
        entry.memo = callback;
        entry.memoDeps = [...deps];
      }
      return entry.memo as T;
    },
    useSyncExternalStore: <T>(subscribe: unknown, read: () => T): T => {
      if (harness.current !== null) return read();
      return actual.useSyncExternalStore(subscribe as never, read, read);
    },
    useEffect,
    useLayoutEffect: useEffect,
  };
}

/* ------------------------------------------------------------ 最小渲染器 */

export interface VNode {
  tag: string;
  props: Record<string, unknown>;
  children: VNode[];
}

export let root: VNode[] = [];
let rootElement: { type: unknown; props: Record<string, unknown> } | null = null;

function instanceAt(key: string): { slots: Slot[] } {
  const existing = harness.instances.get(key);
  if (existing !== undefined) {
    existing.visited = true;
    return existing;
  }
  const created = { slots: [] as Slot[], visited: true };
  harness.instances.set(key, created);
  return created;
}

function renderNode(node: unknown, key: string): VNode[] {
  if (node === null || node === undefined || typeof node === 'boolean') return [];
  if (typeof node === 'string' || typeof node === 'number')
    return [{ tag: '#text', props: { value: String(node) }, children: [] }];
  if (Array.isArray(node))
    return node.flatMap((child, index) => renderNode(child, `${key}.${index}`));
  const element = node as { type: unknown; key?: unknown; props: Record<string, unknown> };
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
    // React 的 key 决定组件身份：换了 key 就是一个全新的实例，旧槽位必须丢掉。
    const identity = element.key === null || element.key === undefined ? '' : `#${element.key}`;
    const instance = instanceAt(`${key}${identity}`);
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
  const queue = harness.effects.splice(0);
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
  for (const instance of harness.instances.values()) instance.visited = false;
  root = renderNode(rootElement, 'root');
  for (const [key, instance] of harness.instances) {
    if (instance.visited) continue;
    for (const slot of instance.slots) slot.cleanup?.();
    harness.instances.delete(key);
  }
  runEffects();
}

export function findAll(nodes: readonly VNode[], predicate: (node: VNode) => boolean): VNode[] {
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

export function textOf(nodes: readonly VNode[]): string {
  return nodes
    .map((node) => (node.tag === '#text' ? String(node.props['value']) : textOf(node.children)))
    .join('');
}

export async function flush(): Promise<void> {
  for (let round = 0; round < 32; round += 1) {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (!harness.dirty) return;
    harness.dirty = false;
    renderTree();
  }
  throw new Error('渲染没有收敛：状态在反复变化');
}

export function mount(element: { type: unknown; props: Record<string, unknown> }): void {
  for (const { slots } of harness.instances.values()) for (const slot of slots) slot.cleanup?.();
  harness.instances.clear();
  harness.effects.length = 0;
  harness.current = null;
  harness.cursor = 0;
  harness.dirty = false;
  rootElement = element;
  renderTree();
}

/** 换 props 再渲染：等价于外壳拿到一份新的 CompanionView。 */
export function rerender(props: Record<string, unknown>, firstFrame?: () => void): void {
  if (rootElement === null) throw new Error('还没挂载');
  rootElement = { ...rootElement, props: { ...rootElement.props, ...props } };
  harness.dirty = false;
  renderTree();
  firstFrame?.();
  for (let round = 0; round < 12 && harness.dirty; round += 1) {
    harness.dirty = false;
    renderTree();
  }
}

export function byTestId(id: string): VNode {
  const found = findAll(root, (node) => node.props['data-testid'] === id);
  if (found.length !== 1)
    throw new Error(`期望唯一匹配 data-testid=${id}，实际 ${found.length} 个`);
  return found[0]!;
}

export function maybeTestId(id: string): VNode | null {
  const found = findAll(root, (node) => node.props['data-testid'] === id);
  return found.length === 1 ? found[0]! : null;
}

export function fire(node: VNode, handler: string, event: unknown = {}): void {
  const fn = node.props[handler];
  if (typeof fn !== 'function') throw new Error(`节点 ${node.tag} 没有 ${handler}`);
  (fn as (input: unknown) => void)(event);
}

export function click(node: VNode): void {
  fire(node, 'onClick', {
    preventDefault: () => undefined,
    stopPropagation: () => undefined,
  });
}

export function hasPendingRender(): boolean {
  return harness.dirty;
}
