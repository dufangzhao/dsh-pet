/**
 * 形象包目录：两个窗口共用的一份只读视图。
 *
 * 唯一来源是冻结的 `window.petAvatars`。它缺失（浏览器里单独打开页面、旧版本
 * preload）时不是错误，只是"这台窗口看不到形象包"：目录留空、resolve 返回 null，
 * 调用方据此退回内置 SVG。读取失败才写进 error，界面照旧能用。
 *
 * 选中项被删掉时不能凭空消失：`resolve()` 会退到内置 SVG 形象，桌面与预览都
 * 还有东西可画；设置台再用 `fallback` 把 figure 写回同一个内置值。
 */
import {
  BUILTIN_SVG_FIGURES,
  type AvatarPackDescriptor,
  type DesktopAvatarBridge,
  type DesktopAvatarCatalog,
  type Result,
} from '@pet/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';

import { errorText } from './companion-state.js';

/** 自定义包不可用时的落脚点：内置 SVG 形象不依赖任何磁盘文件。 */
export const FALLBACK_FIGURE = 'minimal';

export function readAvatarBridge(): DesktopAvatarBridge | null {
  if (typeof window === 'undefined') return null;
  const candidate = (window as { petAvatars?: DesktopAvatarBridge }).petAvatars;
  return typeof candidate === 'object' && candidate !== null && candidate.version === 1
    ? candidate
    : null;
}

/** 内置优先、且优先 FALLBACK_FIGURE：回退不能又落到一个同样可能被删的包上。 */
export function fallbackPack(packs: readonly AvatarPackDescriptor[]): AvatarPackDescriptor | null {
  return (
    packs.find((pack) => pack.origin === 'builtin' && pack.manifest.id === FALLBACK_FIGURE) ??
    packs.find((pack) => pack.origin === 'builtin') ??
    packs[0] ??
    null
  );
}

export function isBuiltinSvgFigure(id: string): boolean {
  return BUILTIN_SVG_FIGURES.some((figure) => figure === id);
}

export interface AvatarView {
  /** 桥存在才是"这台窗口有形象包通道"；缺失不是目录为空。 */
  available: boolean;
  catalog: DesktopAvatarCatalog | null;
  packs: readonly AvatarPackDescriptor[];
  loading: boolean;
  /** 导入/删除/打开目录这类会改变磁盘的动作正在进行。 */
  busy: boolean;
  error: string | null;
  /** 当前 figure 对应的包；缺失时退到内置包，仍然没有就是 null。 */
  resolve(figureId: string): AvatarPackDescriptor | null;
  importFolder(): Promise<boolean>;
  importZip(): Promise<boolean>;
  remove(id: string): Promise<boolean>;
  openFolder(): Promise<boolean>;
  refresh(): void;
}

function failure(reply: Result<unknown>, action: string): string {
  return `${action}没有完成：${reply.ok ? '未知原因' : (errorText(reply.error) ?? '未知原因')}`;
}

export function useAvatars(): AvatarView {
  const bridgeRef = useRef<DesktopAvatarBridge | null>(readAvatarBridge());
  const [catalog, setCatalog] = useState<DesktopAvatarCatalog | null>(null);
  const [loading, setLoading] = useState(bridgeRef.current !== null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);

  const accept = useCallback((next: DesktopAvatarCatalog): void => {
    setCatalog(next);
    setError(null);
  }, []);

  const read = useCallback(
    async (visible: boolean): Promise<void> => {
      const bridge = bridgeRef.current;
      if (bridge === null) return;
      if (visible) setLoading(true);
      try {
        const result = await bridge.list();
        if (!alive.current) return;
        if (result.ok) accept(result.value);
        else setError(failure(result, '读取形象包'));
      } catch {
        if (alive.current) setError('读取形象包失败。');
      } finally {
        if (alive.current && visible) setLoading(false);
      }
    },
    [accept],
  );

  useEffect(() => {
    alive.current = true;
    const bridge = bridgeRef.current;
    if (bridge === null) {
      setLoading(false);
      return;
    }
    const off = bridge.onChanged(() => void read(false));
    void read(true);
    return () => {
      alive.current = false;
      off();
    };
  }, [read]);

  /** 会改磁盘的动作走同一条路径：忙碌、采纳返回的新目录、失败说原因。 */
  const mutate = useCallback(
    async (run: (bridge: DesktopAvatarBridge) => Promise<Result<DesktopAvatarCatalog>>) => {
      const bridge = bridgeRef.current;
      if (bridge === null) {
        setError('这台窗口没有形象包通道。');
        return false;
      }
      setBusy(true);
      setError(null);
      try {
        const result = await run(bridge);
        if (!alive.current) return false;
        if (result.ok) {
          accept(result.value);
          return true;
        }
        setError(failure(result, '形象包操作'));
        return false;
      } catch {
        if (alive.current) setError('形象包操作没有返回结果。');
        return false;
      } finally {
        if (alive.current) setBusy(false);
      }
    },
    [accept],
  );

  const resolve = useCallback(
    (figureId: string): AvatarPackDescriptor | null => {
      const packs = catalog?.packs ?? [];
      return packs.find((pack) => pack.manifest.id === figureId) ?? fallbackPack(packs) ?? null;
    },
    [catalog],
  );

  const refresh = useCallback((): void => {
    const bridge = bridgeRef.current;
    if (bridge === null) return;
    void (async () => {
      setBusy(true);
      setError(null);
      try {
        const result = await bridge.refresh();
        if (!alive.current) return;
        if (result.ok) accept(result.value);
        else setError(failure(result, '刷新形象包'));
      } catch {
        if (alive.current) setError('刷新形象包没有返回结果。');
      } finally {
        if (alive.current) setBusy(false);
      }
    })();
  }, [accept]);

  return {
    available: bridgeRef.current !== null,
    catalog,
    packs: catalog?.packs ?? [],
    loading,
    busy,
    error,
    resolve,
    importFolder: () => mutate((bridge) => bridge.importFolder()),
    importZip: () => mutate((bridge) => bridge.importZip()),
    remove: (id) => mutate((bridge) => bridge.remove(id)),
    openFolder: async () => {
      const bridge = bridgeRef.current;
      if (bridge === null) {
        setError('这台窗口没有形象包通道。');
        return false;
      }
      try {
        const result = await bridge.openFolder();
        if (result.ok) return true;
        if (alive.current) setError(failure(result, '打开形象目录'));
        return false;
      } catch {
        if (alive.current) setError('打开形象目录没有返回结果。');
        return false;
      }
    },
    refresh,
  };
}
