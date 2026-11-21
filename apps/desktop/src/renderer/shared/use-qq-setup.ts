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
  official: '官方 QQ 机器人',
  napcat: 'NapCat',
  snowluma: 'SnowLuma',
  existing: '已有 OneBot 客户端',
} satisfies Record<QQClientChoice, string>;

export const QQ_CLIENT_CHOICES = Object.keys(QQ_CLIENT_LABELS) as QQClientChoice[];

interface SetupSession {
  bridge: QQSetupBridge;
  key: string | null | undefined;
  latest: QQSetupState | null;
  readNumber: number;
  writing: boolean;
}

export function useQQSetup(contributionKey?: string | null) {
  const bridge =
    typeof window === 'undefined' || contributionKey === null ? undefined : window.petQQSetup;
  const sessionRef = useRef<SetupSession | null>(null);
  const [state, setState] = useState<QQSetupState | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async (session: SetupSession): Promise<QQSetupState | null> => {
    const id = ++session.readNumber;
    try {
      const result = await session.bridge.getState();
      if (sessionRef.current !== session) return null;
      if (!result.ok) {
        if (id === session.readNumber) setReadError(errorMessage(result.error));
        return null;
      }
      if (id === session.readNumber) setReadError(null);
      if (
        !session.latest ||
        result.value.revision > session.latest.revision ||
        (result.value.revision === session.latest.revision && id === session.readNumber)
      ) {
        session.latest = result.value;
        setState(result.value);
      }
      return session.latest;
    } catch {
      if (sessionRef.current === session && id === session.readNumber) {
        setReadError('无法读取本机 QQ 接入进度。');
      }
      return null;
    }
  }, []);

  useEffect(() => {
    setState(null);
    setReadError(null);
    setActionError(null);
    setBusy(false);
    if (!bridge) return;
    const session: SetupSession = {
      bridge,
      key: contributionKey,
      latest: null,
      readNumber: 0,
      writing: false,
    };
    sessionRef.current = session;
    const off = bridge.onChanged(() => void refresh(session));
    void refresh(session);
    return () => {
      sessionRef.current = null;
      off();
    };
  }, [bridge, contributionKey, refresh]);

  const session = sessionRef.current;
  const current = session?.bridge === bridge && session?.key === contributionKey ? session : null;

  async function run(action: (api: QQSetupBridge) => Promise<Result<null>>, failure?: string) {
    if (!current || sessionRef.current !== current || current.writing) return null;
    current.writing = true;
    setBusy(true);
    setActionError(null);
    try {
      const result = await action(current.bridge);
      if (sessionRef.current !== current) return null;
      if (!result.ok) {
        const detail = errorMessage(result.error);
        setActionError(failure ? `${failure} ${detail}` : detail);
      }
      const actual = await refresh(current);
      return result.ok ? actual : null;
    } catch {
      if (sessionRef.current === current) {
        const detail = '操作结果无法确认，请核对本机配置。';
        setActionError(failure ? `${failure} ${detail}` : detail);
        await refresh(current);
      }
      return null;
    } finally {
      current.writing = false;
      if (sessionRef.current === current) setBusy(false);
    }
  }

  function progress(selection: QQClientChoice | null, deferred = false) {
    if (!current || !state) return Promise.resolve(null);
    return run((api) =>
      api.updateProgress({ selection, deferred, expectedRevision: state.progressRevision }),
    );
  }
  return {
    available: !!bridge,
    state: current ? state : null,
    busy: !!current && busy,
    error: current ? (readError ?? actionError) : null,
    readError: current ? readError : null,
    refresh: () => {
      if (!current || sessionRef.current !== current) return Promise.resolve(null);
      setActionError(null);
      return refresh(current);
    },
    run,
    progress,
  };
}

export type QQSetupView = ReturnType<typeof useQQSetup>;

export const QQ_CLIENT_HINT = {
  official: '官方 QQ 机器人由 Agent 插件直接启动，无需另外安装客户端。',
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
