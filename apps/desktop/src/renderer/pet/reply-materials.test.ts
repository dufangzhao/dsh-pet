/**
 * 回复附件的受控回归：只认消息里真实存在的材料，保存结果如实显示。
 *
 * 仓库里没有 jsdom/testing-library，这里沿用 voice-setup.test.ts 的做法：
 * 用最小 React 替身驱动**真实**的 ReplyMaterials（hook 槽按调用顺序、setter 真重渲染、
 * effect 按依赖重跑），元素手工构造，不经过 JSX。
 */
import { describe, expect, it, vi } from 'vitest';
import {
  errorMessage,
  makeError,
  type CompanionMaterialRef,
  type DesktopArtifactSave,
  type Result,
} from '@pet/contracts';

import { PET_COPY } from './copy.js';
import { ReplyMaterials } from './ReplyMaterials.js';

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
    useState: <T,>(initial: T): readonly [T, (next: unknown) => void] => {
      const entry = slot();
      if (!('state' in entry)) entry.state = initial;
      const setter = (next: unknown): void => {
        entry.state =
          typeof next === 'function' ? (next as (previous: T) => T)(entry.state as T) : next;
        harness.dirty = true;
      };
      return [entry.state as T, setter] as const;
    },
    useRef: <T,>(initial: T): { current: T } => {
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

function textOf(node: VNode): string {
  if (node.tag === '#text') return String(node.props['value']);
  return node.children.map(textOf).join('');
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

function notes(): VNode[] {
  return findAll(root, (node) => node.props['className'] === 'pet-bubble__material-note');
}

function saveButton(id: string): VNode {
  return only(
    findAll(byTestId(id).children, (node) => node.tag === 'button'),
    `${id} 的保存按钮`,
  );
}

function click(node: VNode): void {
  const handler = node.props['onClick'];
  if (typeof handler !== 'function') throw new Error('该元素没有 onClick');
  (handler as () => void)();
}

// -------------------------------------------------------------- 材料与挂载

const attachment: CompanionMaterialRef = {
  id: 'reply-artifact-1',
  kind: 'file',
  name: '验收清单.md',
  mediaType: 'text/markdown',
  sizeBytes: 6,
  sha256: 'a'.repeat(64),
  durationMs: null,
  audience: { kind: 'owner-private' },
  originInputIds: ['input-1'],
};

const document: CompanionMaterialRef = {
  ...attachment,
  id: 'reply-material-2',
  kind: 'text',
  name: '长回复.md',
  mediaType: 'text/plain',
};

type Save = (materialId: string) => Promise<Result<DesktopArtifactSave>>;

const saved: Result<DesktopArtifactSave> = {
  ok: true,
  value: { status: 'saved', name: '验收清单.md', sizeBytes: 6 },
};

function mount(props: {
  materials: readonly CompanionMaterialRef[];
  document?: CompanionMaterialRef | null;
  save: Save;
}): void {
  // 每个用例从干净的 hook 槽开始，否则上一个用例的「已保存/失败」会留在同一份 state 里。
  harness.instances.clear();
  harness.effects.length = 0;
  harness.current = null;
  harness.cursor = 0;
  rootElement = {
    type: ReplyMaterials,
    props: {
      materials: props.materials,
      document: props.document ?? null,
      save: props.save,
      onGeometryChange: () => {},
    },
  };
  harness.dirty = false;
  renderTree();
}

/** 卸载：只跑清理函数，槽位留在原处，用来观察卸载之后才回来的结果。 */
function unmount(): void {
  for (const instance of harness.instances.values()) {
    for (const slot of instance.slots as Slot[]) {
      slot.cleanup?.();
      delete slot.cleanup;
    }
  }
  harness.dirty = false;
}

describe('回复附件', () => {
  it('每个附件按回复里的真文件名和大小各占一行', () => {
    mount({ materials: [attachment], save: async () => saved });
    expect(byTestId('pet-reply-materials').tag).toBe('ul');
    const row = byTestId('pet-material-reply-artifact-1');
    expect(textOf(row)).toContain('验收清单.md');
    expect(textOf(row)).toContain('6 B');
    const button = saveButton('pet-material-reply-artifact-1');
    expect(button.props['data-pet-hit']).toBe(true);
    expect(button.props['title']).toBe(PET_COPY.replyMaterialSaveTitle('验收清单.md'));
  });

  it('长回复的文本材料排在最后，且不会重复出现', () => {
    mount({ materials: [attachment, document], document, save: async () => saved });
    const rows = findAll(root, (node) =>
      String(node.props['data-testid'] ?? '').startsWith('pet-material-'),
    );
    expect(rows.map((row) => row.props['data-testid'])).toEqual([
      'pet-material-reply-artifact-1',
      'pet-material-reply-material-2',
    ]);
  });

  it('没有附件时不占气泡空间', () => {
    mount({ materials: [], save: async () => saved });
    expect(root).toEqual([]);
  });

  it('点一下按材料 id 保存，并显示真实落盘的文件名与大小', async () => {
    const save = vi.fn<Save>(async () => saved);
    mount({ materials: [attachment], save });
    click(saveButton('pet-material-reply-artifact-1'));
    await flush();
    expect(save).toHaveBeenCalledWith('reply-artifact-1');
    const note = only(notes(), '保存结果');
    expect(textOf(note)).toBe(PET_COPY.replyMaterialSaved('验收清单.md', '6 B'));
    expect(note.props['role']).toBe('status');
  });

  it('取消保存时如实说没有写文件，不伪装成功', async () => {
    mount({
      materials: [attachment],
      save: async () => ({
        ok: true,
        value: { status: 'cancelled', name: '验收清单.md', sizeBytes: 0 },
      }),
    });
    click(saveButton('pet-material-reply-artifact-1'));
    await flush();
    const note = only(notes(), '取消提示');
    expect(textOf(note)).toBe(PET_COPY.replyMaterialCancelled);
    expect(note.props['role']).toBe('status');
  });

  it('保存失败按错误码说清楚，不假装成功', async () => {
    mount({
      materials: [attachment],
      save: async () => ({ ok: false, error: makeError('unavailable', true) }),
    });
    click(saveButton('pet-material-reply-artifact-1'));
    await flush();
    const note = only(notes(), '失败提示');
    expect(textOf(note)).toBe(
      PET_COPY.replyMaterialSaveFailed(errorMessage(makeError('unavailable', true))),
    );
    expect(note.props['role']).toBe('alert');
    expect(note.props['data-failed']).toBe(true);
  });

  it('卸载之后才回来的保存结果不写回界面', async () => {
    let settle: ((value: Result<DesktopArtifactSave>) => void) | null = null;
    const save = vi.fn<Save>(
      () =>
        new Promise<Result<DesktopArtifactSave>>((resolve) => {
          settle = resolve;
        }),
    );
    mount({ materials: [attachment], save });
    click(saveButton('pet-material-reply-artifact-1'));
    unmount();
    (settle as ((value: Result<DesktopArtifactSave>) => void) | null)?.(saved);
    await flush();
    expect(notes()).toHaveLength(0);
  });
});
