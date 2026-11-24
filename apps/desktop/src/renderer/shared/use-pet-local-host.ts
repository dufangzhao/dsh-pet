/**
 * 本地 Agent 服务状态订阅。
 * 
 * 读取 petLocalHost 桥的状态,监听变化,提供start()方法。
 */
import { useEffect, useState } from 'react';
import type { DesktopLocalHostBridge, DesktopLocalHostState } from '@pet/contracts';

export interface PetLocalHostView {
  /** 桥存在时为 true;false 就是这台机器没有本地 Agent 服务。 */
  available: boolean;
  /** 最近一次成功读取的状态;读取失败时保留上一份。 */
  state: DesktopLocalHostState | null;
  loading: boolean;
  /** 读取失败的一句话。 */
  readError: string | null;
  /** 启动本地 Agent 服务。 */
  start(): Promise<void>;
  /** 停止本地 Agent 服务。 */
  stop(): Promise<void>;
  /** 手动刷新状态。 */
  refresh(): void;
}

function readBridge(): DesktopLocalHostBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.petLocalHost;
  return bridge !== undefined && bridge.version === 1 ? bridge : null;
}

export function usePetLocalHost(): PetLocalHostView {
  const [state, setState] = useState<DesktopLocalHostState | null>(null);
  const [loading, setLoading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const bridge = readBridge();
  const available = bridge !== null;

  const refresh = (): void => {
    if (!bridge) return;
    setLoading(true);
    void bridge
      .getState()
      .then((result) => {
        if (result.ok) {
          setState(result.value);
          setReadError(null);
        } else {
          setReadError(result.error.messageKey);
        }
      })
      .catch((error: unknown) => {
        setReadError(error instanceof Error ? error.message : '读取失败');
      })
      .finally(() => {
        setLoading(false);
      });
  };

  const start = async (): Promise<void> => {
    if (!bridge) return;
    const result = await bridge.start();
    if (result.ok) {
      setState(result.value);
      setReadError(null);
    } else {
      setReadError(result.error.messageKey);
      throw new Error(result.error.messageKey);
    }
  };

  const stop = async (): Promise<void> => {
    if (!bridge || !state) return;
    // stop需要target参数,这里暂时不实现
    setReadError('stop未实现');
  };

  // 初始读取
  useEffect(() => {
    refresh();
  }, [bridge?.version]);

  // 监听状态变化
  useEffect(() => {
    if (!bridge) return;
    return bridge.onChanged(() => {
      refresh();
    });
  }, [bridge?.version]);

  return {
    available,
    state,
    loading,
    readError,
    start,
    stop,
    refresh,
  };
}
