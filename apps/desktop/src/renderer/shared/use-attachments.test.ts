/**
 * 附件跨连接换代栅栏的回归。
 *
 * 这里用最小 React 替身驱动真实 hook：只按调用顺序提供 hook 槽，
 * 测到的是 hook 自己的判定，而不是测试另写的一份逻辑。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { makeError, type CompanionMaterialRef, type Result } from '@pet/contracts';

const harness = vi.hoisted(() => ({
  hooks: [] as {
    state?: unknown;
    ref?: { current: unknown };
    deps?: readonly unknown[];
    fn?: unknown;
    effectDeps?: readonly unknown[] | undefined;
    cleanup?: (() => void) | void;
  }[],
  cursor: 0,
  pending: [] as { slot: number; effect: () => (() => void) | void }[],
}));

function sameDeps(left: readonly unknown[] | undefined, right: readonly unknown[]): boolean {
  return (
    left !== undefined &&
    left.length === right.length &&
    left.every((item, index) => Object.is(item, right[index]))
  );
}

vi.mock('react', () => ({
  useState: <T>(initial: T) => {
    const slot = (harness.cursor += 1) - 1;
    const entry = (harness.hooks[slot] ??= {});
    if (!('state' in entry)) entry.state = initial;
    const setter = (next: T) => {
      entry.state =
        typeof next === 'function' ? (next as (previous: T) => T)(entry.state as T) : next;
    };
    return [entry.state as T, setter] as const;
  },
  useLayoutEffect: (effect: () => (() => void) | void, deps?: readonly unknown[]) => {
    const slot = (harness.cursor += 1) - 1;
    const entry = (harness.hooks[slot] ??= {});
    if (deps !== undefined && sameDeps(entry.effectDeps, deps)) return;
    entry.effectDeps = deps === undefined ? undefined : [...deps];
    harness.pending.push({ slot, effect });
  },
  useRef: <T>(initial: T) => {
    const slot = (harness.cursor += 1) - 1;
    const entry = (harness.hooks[slot] ??= {});
    entry.ref ??= { current: initial };
    return entry.ref as { current: T };
  },
  useCallback: <T>(fn: T, deps: readonly unknown[]) => {
    const slot = (harness.cursor += 1) - 1;
    const entry = (harness.hooks[slot] ??= {});
    if (entry.fn !== undefined && sameDeps(entry.deps, deps)) return entry.fn as T;
    entry.deps = [...deps];
    entry.fn = fn;
    return fn;
  },
}));

import type { CompanionAgentView } from './use-companion.js';
import { useAttachments, type AttachmentsView } from './use-attachments.js';

type Companion = Pick<CompanionAgentView, 'uploadMaterial'> & {
  readonly state?: { readonly connectionId: string | null } | null;
};

let companion: Companion;
let view: AttachmentsView;

/** 一次「提交」：重跑组件函数体，然后跑这次新登记或失效的 effect。 */
function render(commit = true): void {
  harness.cursor = 0;
  view = useAttachments(companion, {
    connectionId: companion.state?.connectionId ?? null,
    supportsImages: true,
    modelLabel: 'gpt-4o',
  });
  if (!commit) return;
  commitEffects();
}

function commitEffects(): void {
  for (const { slot, effect } of harness.pending.splice(0)) {
    const entry = (harness.hooks[slot] ??= {});
    entry.cleanup?.();
    entry.cleanup = effect();
  }
}

/** effect 里的 setState 也要再过一次渲染才看得到：连跑两帧再读 view。 */
function settle(): void {
  render();
  render();
}

function unmount(): void {
  for (const entry of harness.hooks) {
    entry.cleanup?.();
    entry.cleanup = undefined;
  }
}

const flush = async (): Promise<void> => {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
};

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** 真实 File 的 arrayBuffer 立刻完成；这里要的是「还没读完」的那一段。 */
function pendingFile(name: string, bytes: Promise<ArrayBuffer>): File {
  return {
    name,
    type: 'image/png',
    size: 8,
    arrayBuffer: () => bytes,
  } as unknown as File;
}

const ref = (id: string): CompanionMaterialRef => ({
  id,
  kind: 'image',
  name: id,
  mediaType: 'image/png',
  sizeBytes: 8,
  sha256: 'a'.repeat(64),
  durationMs: null,
  audience: { kind: 'owner-private' },
  originInputIds: [],
});

/** 桥返回 `Result<CompanionMaterialRef>`：上传替身只关心 id，其余字段照契约补齐。 */
const uploaded = (id: string): Result<CompanionMaterialRef> => ({ ok: true, value: ref(id) });

let created: number;
let revoke: ReturnType<typeof vi.fn>;

beforeEach(() => {
  harness.hooks.length = 0;
  harness.cursor = 0;
  harness.pending.length = 0;
  created = 0;
  revoke = vi.fn();
  vi.stubGlobal('URL', {
    createObjectURL: () => `blob:preview-${(created += 1)}`,
    revokeObjectURL: revoke,
  });
});

afterEach(() => {
  unmount();
  vi.unstubAllGlobals();
});

describe('附件只属于添加它的那条连接', () => {
  it('B 的首帧隐藏 A 的预览、材料 ID 和错误，跨连接重试也不会发出', async () => {
    const uploadA = vi.fn(async () => uploaded('material-a'));
    const uploadB = vi.fn(async () => uploaded('material-b'));
    companion = { state: { connectionId: 'a' }, uploadMaterial: uploadA };
    settle();
    view.add([
      pendingFile('a.png', Promise.resolve(new ArrayBuffer(8))),
      new File([''], 'empty.png', { type: 'image/png' }),
    ]);
    await flush();
    settle();
    const oldId = view.items[0]!.id;
    const retryA = view.retry;
    expect(view.items[0]?.previewUrl).toBe('blob:preview-1');
    expect(view.readyIds).toEqual(['material-a']);
    expect(view.alerts).not.toBeNull();

    companion = { state: { connectionId: 'b' }, uploadMaterial: uploadB };
    render(false);
    expect(view).toMatchObject({ items: [], readyIds: [], alerts: null });
    view.retry(oldId);
    commitEffects();
    retryA(oldId);
    view.retry(oldId);
    await flush();

    expect(uploadA).toHaveBeenCalledTimes(1);
    expect(uploadB).not.toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:preview-1');
  });

  it('arrayBuffer 挂起期间切换连接：绝不上传到新连接，旧材料与预览当场清空', async () => {
    const bytes = deferred<ArrayBuffer>();
    const uploadA = vi.fn(async () => uploaded('material-a'));
    const uploadB = vi.fn(async () => uploaded('material-b'));
    companion = { state: { connectionId: 'A' }, uploadMaterial: uploadA };
    render();
    view.add([pendingFile('a.png', bytes.promise)]);
    render();
    expect(view.items).toHaveLength(1);
    expect(view.items[0]).toMatchObject({ status: 'uploading', previewUrl: 'blob:preview-1' });

    // 切到连接 B：代次前进，旧列表与预览立刻作废。
    companion = { state: { connectionId: 'B' }, uploadMaterial: uploadB };
    settle();
    expect(view.items).toHaveLength(0);
    expect(view.alerts).toBeNull();
    expect(revoke).toHaveBeenCalledWith('blob:preview-1');

    // 文件读完：既不发给 A 的桥，更不发给已经漂移成 B 的那一个。
    bytes.resolve(new ArrayBuffer(8));
    await flush();
    settle();
    expect(uploadA).not.toHaveBeenCalled();
    expect(uploadB).not.toHaveBeenCalled();
    expect(view.readyIds).toEqual([]);
  });

  it('上传回执晚于换代时被丢弃：绕回同一连接也不会把旧材料塞进新列表', async () => {
    const receipt = deferred<ReturnType<typeof uploaded>>();
    const uploadA = vi.fn(() => receipt.promise);
    companion = { state: { connectionId: 'A' }, uploadMaterial: uploadA };
    render();
    view.add([pendingFile('a.png', Promise.resolve(new ArrayBuffer(8)))]);
    render();
    await flush();
    expect(uploadA).toHaveBeenCalledTimes(1);

    companion = { state: { connectionId: 'B' }, uploadMaterial: uploadA };
    settle();
    companion = { state: { connectionId: 'A' }, uploadMaterial: uploadA };
    settle();
    receipt.resolve(uploaded('material-a'));
    await flush();
    settle();
    expect(view.items).toEqual([]);
    expect(view.readyIds).toEqual([]);
  });

  it('同一条连接内正常上传：拿到材料 ID 才算 ready，clear() 让在途上传失效', async () => {
    const upload = vi.fn(async () => uploaded('material-1'));
    companion = { state: { connectionId: 'A' }, uploadMaterial: upload };
    render();
    view.add([pendingFile('a.png', Promise.resolve(new ArrayBuffer(8)))]);
    render();
    await flush();
    settle();
    expect(view.items[0]).toMatchObject({ status: 'ready', materialId: 'material-1' });
    expect(view.readyIds).toEqual(['material-1']);
    expect(view.blocked).toBe(false);

    const late = deferred<ArrayBuffer>();
    view.add([pendingFile('b.png', late.promise)]);
    render();
    view.clear();
    settle();
    expect(view.items).toEqual([]);
    late.resolve(new ArrayBuffer(8));
    await flush();
    settle();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(view.items).toEqual([]);
  });

  it('上传失败如实标成 failed 并保留可重试的文件', async () => {
    const upload = vi.fn(async (): Promise<Result<CompanionMaterialRef>> => ({
      ok: false,
      error: makeError('network'),
    }));
    companion = { state: { connectionId: 'A' }, uploadMaterial: upload };
    render();
    view.add([pendingFile('a.png', Promise.resolve(new ArrayBuffer(8)))]);
    render();
    await flush();
    settle();
    expect(view.items[0]?.status).toBe('failed');
    expect(view.items[0]?.materialId).toBeNull();
    expect(view.items[0]?.error).toBeTruthy();
    expect(view.blocked).toBe(true);
    expect(view.readyIds).toEqual([]);
  });
});
