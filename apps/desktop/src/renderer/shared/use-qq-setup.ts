import {
  errorMessage,
  type QQClientChoice,
  type QQSetupBridge,
  type QQSetupState,
  type Result,
} from '@pet/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { parseWebAddress } from '../../web-address.js';

export const QQ_CLIENT_LABELS = {
  napcat: 'NapCat',
  snowluma: 'SnowLuma',
  existing: '已有 OneBot 客户端',
} satisfies Record<QQClientChoice, string>;

export const QQ_CLIENT_CHOICES = Object.keys(QQ_CLIENT_LABELS) as QQClientChoice[];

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

  async function run(action: (api: QQSetupBridge) => Promise<Result<null>>, failure?: string) {
    if (!bridge || writing.current) return null;
    writing.current = true;
    setBusy(true);
    setActionError(null);
    try {
      const result = await action(bridge);
      if (!mounted.current) return null;
      if (!result.ok) {
        const detail = errorMessage(result.error);
        setActionError(failure ? `${failure} ${detail}` : detail);
      }
      const actual = await refresh();
      return result.ok ? actual : null;
    } catch {
      if (mounted.current) {
        const detail = '操作结果无法确认，请核对本机配置。';
        setActionError(failure ? `${failure} ${detail}` : detail);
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
    refresh: () => {
      setActionError(null);
      return refresh();
    },
    run,
    progress,
  };
}

export type QQSetupView = ReturnType<typeof useQQSetup>;

export const QQ_CLIENT_HINT = {
  napcat: 'NapCat 自动部署尚缺经核验的发行包。可接入已安装的实例。',
  snowluma: 'SnowLuma 自动部署尚缺第三方部署授权。可接入已安装的实例。',
  existing: '可填写已有客户端的管理页地址。',
} satisfies Record<QQClientChoice, string>;

interface AddressDraft {
  revision: number;
  value: string;
}

export function useQQManagementAddress(setup: QQSetupView) {
  const selection = setup.state?.selection;
  const revision = setup.state?.progressRevision;
  const saved = setup.state?.managementUrl ?? '';
  const [drafts, setDrafts] = useState<Partial<Record<QQClientChoice, AddressDraft | null>>>({});
  const draft = selection && drafts[selection];
  const value = draft?.value ?? saved;
  const trimmed = value.trim();
  const url = trimmed ? (parseWebAddress(trimmed)?.href ?? null) : null;
  const invalid = trimmed !== '' && url === null;
  const stale = !!draft && draft.revision !== revision;
  const blocked = setup.busy || !!setup.readError;

  function edit(next: string) {
    if (!selection || revision === undefined) return;
    setDrafts((current) => ({
      ...current,
      [selection]:
        next === saved ? null : { revision: current[selection]?.revision ?? revision, value: next },
    }));
  }
  async function save() {
    if (!selection || !draft || stale || invalid || blocked) return false;
    const actual = await setup.run(
      (api) => api.saveManagementUrl({ expectedRevision: draft.revision, url }),
      '未能保存管理页地址。',
    );
    if (actual?.selection !== selection || actual.managementUrl !== url) return false;
    setDrafts((current) =>
      current[selection] === draft ? { ...current, [selection]: null } : current,
    );
    return true;
  }
  function open() {
    if (revision === undefined || !saved || draft || blocked) return;
    return setup.run(
      (api) => api.openManagement({ expectedRevision: revision }),
      '未能打开服务设置。',
    );
  }
  return { value, dirty: !!draft, invalid, stale, edit, reset: () => edit(saved), save, open };
}
