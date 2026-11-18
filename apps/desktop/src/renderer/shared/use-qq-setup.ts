import {
  errorMessage,
  type QQClientChoice,
  type QQSetupBridge,
  type QQSetupState,
  type Result,
} from '@pet/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';

export function useQQSetup() {
  const bridge = typeof window === 'undefined' ? undefined : window.petQQSetup;
  const [state, setState] = useState<QQSetupState | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const latest = useRef<QQSetupState | null>(null);
  const readNumber = useRef(0);
  const mounted = useRef(false);

  const refresh = useCallback(async (): Promise<QQSetupState | null> => {
    if (!bridge) return null;
    const id = ++readNumber.current;
    try {
      const result = await bridge.getState();
      if (!mounted.current) return null;
      if (!result.ok) {
        if (id === readNumber.current) setReadError(errorMessage(result.error));
        return null;
      }
      if (id === readNumber.current) setReadError(null);
      if (!latest.current || result.value.revision >= latest.current.revision) {
        latest.current = result.value;
        setState(result.value);
      }
      return latest.current;
    } catch {
      if (mounted.current && id === readNumber.current) setReadError('无法读取本机 QQ 接入进度。');
      return null;
    }
  }, [bridge]);

  useEffect(() => {
    mounted.current = true;
    const off = bridge?.onChanged(() => void refresh());
    void refresh();
    return () => {
      mounted.current = false;
      off?.();
    };
  }, [bridge, refresh]);

  async function run(action: (api: QQSetupBridge) => Promise<Result<null>>) {
    if (!bridge || writing.current) return null;
    writing.current = true;
    setBusy(true);
    setActionError(null);
    try {
      const result = await action(bridge);
      if (!mounted.current) return null;
      if (!result.ok) setActionError(errorMessage(result.error));
      const actual = await refresh();
      return result.ok ? actual : null;
    } catch {
      if (mounted.current) {
        setActionError('操作结果无法确认，请核对本机配置。');
        await refresh();
      }
      return null;
    } finally {
      writing.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function progress(selection: QQClientChoice | null, deferred = false) {
    if (!state) return Promise.resolve(null);
    return run((api) =>
      api.updateProgress({ selection, deferred, expectedRevision: state.progressRevision }),
    );
  }
  return {
    available: !!bridge,
    state,
    busy,
    error: readError ?? actionError,
    readError,
    refresh,
    run,
    progress,
  };
}

export type QQSetupView = ReturnType<typeof useQQSetup>;
