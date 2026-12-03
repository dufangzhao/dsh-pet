/**
 * 首次引导里的语音配置：ASR 与 TTS 各自开关、各自选模型、各自测试。
 *
 * 测试通过的唯一依据是 connectionCheck 与这次请求的身份完全一致；
 * 模型或绑定一变，旧的通过记录立即作废。这里不调用任何麦克风或播放器。
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type {
  Result,
  SpeechCandidate,
  SpeechCatalog,
  SpeechProviderView,
  SpeechTtsSettings,
  SpeechView,
  VoiceAsrSettings,
  VoiceCandidate,
  VoiceCatalog,
  VoiceConnectionCheck,
  VoiceConnectionTest,
  VoiceProviderView,
  VoiceView,
} from '@pet/contracts';

import { errorText } from '../shared/companion-state.js';
import type { CompanionView } from '../shared/use-companion.js';
import { PET_COPY } from './copy.js';

type ChannelKind = 'asr' | 'tts';
/** 服务端测试超时是 45 秒，这里留出回执与刷新的余量。 */
const VOICE_TEST_DEADLINE_MS = 60_000;
type ChannelView = VoiceView | SpeechView;
type ChannelProvider = VoiceProviderView | SpeechProviderView;
type ChannelCatalog = VoiceCatalog | SpeechCatalog;
type ChannelCandidate = VoiceCandidate | SpeechCandidate;
type ConnectionProof = Pick<VoiceConnectionCheck, 'providerRef' | 'bindingId' | 'featureRevision'>;

interface ChannelState {
  view: ChannelView | null;
  provider: ChannelProvider | null;
  enabled: boolean;
  model: string;
  status: 'idle' | 'testing' | 'passed' | 'failed';
  error: string | null;
  proof: ConnectionProof | null;
  catalog: ChannelCatalog | null;
  catalogLoading: boolean;
  catalogError: string | null;
  busy: boolean;
  loading: boolean;
}

export interface ChannelGate {
  ready: boolean;
  enabled: boolean;
  verified: boolean;
}

interface VoiceChannelHandle {
  /** 保存前按当前连接重读：绑定或修订变了，就撤销这次通过记录。 */
  verify(): Promise<boolean>;
}

const EMPTY_CHANNEL: ChannelState = {
  view: null,
  provider: null,
  enabled: false,
  model: '',
  status: 'idle',
  error: null,
  proof: null,
  catalog: null,
  catalogLoading: false,
  catalogError: null,
  busy: false,
  loading: true,
};

function channelProvider(view: ChannelView): ChannelProvider | null {
  const providers: readonly ChannelProvider[] = view.providers;
  return providers.find((provider) => provider.providerRef === view.feature.providerRef) ?? null;
}

function channelCandidates(catalog: ChannelCatalog | null, kind: ChannelKind): ChannelCandidate[] {
  if (catalog === null) return [];
  const candidates: readonly ChannelCandidate[] = catalog.candidates;
  return candidates.filter((candidate) => candidate.role === kind && candidate.selectable);
}

/**
 * 模型字段：目录候选只是建议，真正的值是完整模型 ID。
 *
 * 真实 Magpie 常常没有可列出的语音模型（目录为空），此时必须能手填；
 * 日常语音设置本来就是手填，首用不该比它更窄。候选走气泡内联抽屉，
 * 绝不再弹 Windows 原生灰白建议条。
 *
 * 只用 useState/useEffect/useRef：voice-setup.test.ts 的 React 替身只认这些。
 */
const MODEL_REF_MAX = 128;

const MODEL_CHEVRON = (
  <svg
    aria-hidden="true"
    focusable="false"
    viewBox="0 0 16 16"
    width="16"
    height="16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="m4 6 4 4 4-4" />
  </svg>
);

interface VoiceModelFieldProps {
  kind: ChannelKind;
  value: string;
  disabled: boolean;
  candidates: readonly ChannelCandidate[];
  savedModel: string;
  onChange: (modelRef: string) => void;
  onGeometryChange?: (() => void) | undefined;
}

export function VoiceModelField({
  kind,
  value,
  disabled,
  candidates,
  savedModel,
  onChange,
  onGeometryChange,
}: VoiceModelFieldProps): React.JSX.Element {
  const listId = `pet-voice-models-${kind}`;
  const known = candidates.map((candidate) => candidate.modelRef);
  const options = savedModel === '' || known.includes(savedModel) ? known : [savedModel, ...known];
  const [open, setOpen] = useState(false);
  const [filtering, setFiltering] = useState(false);
  const [activeValue, setActiveValue] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const term = value.trim().toLowerCase();
  const visible = filtering ? options.filter((ref) => ref.toLowerCase().includes(term)) : options;
  const active =
    visible.find((ref) => ref === activeValue) ??
    visible.find((ref) => ref === value) ??
    visible[0];
  const activeIndex = active === undefined ? -1 : visible.indexOf(active);
  const activeId = open && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined;

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
      setFiltering(false);
      setActiveValue(null);
    }
  }, [disabled, open]);

  useEffect(() => {
    onGeometryChange?.();
  }, [open, visible.length, onGeometryChange]);

  useEffect(() => {
    if (activeId !== undefined) {
      input.current?.ownerDocument.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
    }
  }, [activeId, active]);

  const close = (): void => {
    setOpen(false);
    setFiltering(false);
    setActiveValue(null);
    input.current?.focus({ preventScroll: true });
  };

  const choose = (modelRef: string): void => {
    close();
    onChange(modelRef);
  };

  return (
    <div className="pet-onboard__field">
      <div
        className="cs-combo"
        data-open={open ? 'true' : 'false'}
        onKeyDown={(event) => {
          const { key } = event;
          if (open && key === 'Escape') {
            event.stopPropagation();
            event.preventDefault();
            close();
            return;
          }
          if (disabled || event.nativeEvent.isComposing) return;
          if (!open) {
            if (key === 'ArrowDown' && options.length > 0) {
              event.preventDefault();
              setFiltering(false);
              setOpen(true);
              input.current?.focus({ preventScroll: true });
            }
            return;
          }
          if (active === undefined) return;
          if (key === 'Enter') {
            event.preventDefault();
            choose(active);
            return;
          }
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return;
          event.preventDefault();
          const lastIndex = visible.length - 1;
          const nextIndex =
            key === 'Home'
              ? 0
              : key === 'End'
                ? lastIndex
                : key === 'ArrowUp'
                  ? Math.max(0, activeIndex - 1)
                  : Math.min(lastIndex, activeIndex + 1);
          setActiveValue(visible[nextIndex] ?? null);
          input.current?.focus({ preventScroll: true });
        }}
      >
        <input
          ref={input}
          className="cs-combo__input"
          type="text"
          value={value}
          maxLength={MODEL_REF_MAX}
          autoComplete="off"
          spellCheck={false}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={activeId}
          aria-label={PET_COPY.firstRunVoiceModel}
          disabled={disabled}
          placeholder={PET_COPY.firstRunVoiceModelPlaceholder}
          data-testid={`voice-model-${kind}`}
          onChange={(event) => {
            setActiveValue(null);
            setFiltering(true);
            if (options.length > 0) setOpen(true);
            onChange(event.target.value);
          }}
        />
        {options.length > 0 ? (
          <button
            type="button"
            className="cs-combo__toggle"
            aria-label="展开候选模型"
            title="展开候选模型"
            aria-expanded={open}
            aria-controls={listId}
            disabled={disabled}
            onClick={() => {
              if (open) close();
              else {
                setFiltering(false);
                setOpen(true);
                input.current?.focus({ preventScroll: true });
              }
            }}
          >
            {MODEL_CHEVRON}
          </button>
        ) : null}
      </div>
      {open ? (
        <div className="cs-drawer cs-drawer--combo" id={listId} role="listbox">
          {visible.map((modelRef, index) => (
            <div
              key={modelRef}
              id={`${listId}-${index}`}
              className="cs-option"
              role="option"
              aria-selected={modelRef === value}
              data-value={modelRef}
              data-active={modelRef === active ? 'true' : undefined}
              onPointerEnter={() => setActiveValue(modelRef)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(modelRef)}
            >
              <span className="cs-option__text">
                <span className="cs-label">{modelRef}</span>
              </span>
              {modelRef === value ? <span className="cs-check">{PASSED_CHECK}</span> : null}
            </div>
          ))}
          {visible.length === 0 ? (
            <p className="cs-empty" role="status">
              {PET_COPY.firstRunVoiceNoMatch}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function channelIdentity(view: ChannelView): string | null {
  const provider = channelProvider(view);
  return provider === null || provider.bindingId === null
    ? null
    : `${provider.providerRef}:${provider.bindingId}:${view.feature.configRevision}`;
}

const CHANNEL_ICON: Readonly<Record<ChannelKind, React.JSX.Element>> = {
  asr: (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="6" y="2" width="4" height="7" rx="2" />
      <path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2" />
    </svg>
  ),
  tts: (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 6h2l3-2.5v9L5 10H3Z" />
      <path d="M10.5 5.5a3.5 3.5 0 0 1 0 5" />
    </svg>
  ),
};

const REFRESH_ICON = (spinning: boolean): React.JSX.Element => (
  <svg
    aria-hidden="true"
    focusable="false"
    data-spinning={spinning ? 'true' : 'false'}
    viewBox="0 0 16 16"
    width="15"
    height="15"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M13 3.5v3h-3M13 6.5a5 5 0 1 0 .04 3" />
  </svg>
);

const PASSED_CHECK = (
  <svg
    aria-hidden="true"
    focusable="false"
    viewBox="0 0 16 16"
    width="12"
    height="12"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="m3 8 3 3 7-7" />
  </svg>
);

export interface VoiceSetupStepProps {
  companion: CompanionView;
  onContinue: () => Promise<boolean>;
  onSkip?: () => Promise<boolean>;
  /** 展开/收起卡片、抽屉与状态变化后同步透明命中区。 */
  onGeometryChange?: () => void;
}

export function VoiceSetupStep({
  companion,
  onContinue,
  onSkip,
  onGeometryChange,
}: VoiceSetupStepProps): React.JSX.Element {
  const connectionId = companion.state?.connectionId ?? null;
  const asrRef = useRef<VoiceChannelHandle>(null);
  const ttsRef = useRef<VoiceChannelHandle>(null);
  const [gates, setGates] = useState<Record<ChannelKind, ChannelGate>>({
    asr: { ready: false, enabled: false, verified: false },
    tts: { ready: false, enabled: false, verified: false },
  });
  const [saving, setSaving] = useState(false);
  const [completionError, setCompletionError] = useState<string | null>(null);

  const reportGate = useCallback((kind: ChannelKind, gate: ChannelGate) => {
    setGates((prev) => {
      const current = prev[kind];
      return current.ready === gate.ready &&
        current.enabled === gate.enabled &&
        current.verified === gate.verified
        ? prev
        : { ...prev, [kind]: gate };
    });
  }, []);

  const verifiedAll =
    (!gates.asr.enabled || gates.asr.verified) && (!gates.tts.enabled || gates.tts.verified);
  const canSave =
    connectionId !== null && !saving && gates.asr.ready && gates.tts.ready && verifiedAll;

  useEffect(() => {
    onGeometryChange?.();
  }, [
    gates.asr.enabled,
    gates.asr.verified,
    gates.tts.enabled,
    gates.tts.verified,
    saving,
    completionError,
    onGeometryChange,
  ]);

  // 保存与跳过都要把语音这一步从本地 Agent 上收尾，否则下次启动还会停在这里。
  const finish = async (run: () => Promise<boolean>): Promise<void> => {
    setSaving(true);
    setCompletionError(null);
    const done = await run();
    setSaving(false);
    if (!done) setCompletionError(PET_COPY.firstRunVoiceCompletionFailed);
  };

  const save = async (): Promise<void> => {
    if (!canSave) return;
    setSaving(true);
    setCompletionError(null);
    const checks = await Promise.all([
      gates.asr.enabled
        ? (asrRef.current?.verify() ?? Promise.resolve(false))
        : Promise.resolve(true),
      gates.tts.enabled
        ? (ttsRef.current?.verify() ?? Promise.resolve(false))
        : Promise.resolve(true),
    ]);
    if (!checks.every(Boolean)) {
      setSaving(false);
      return;
    }
    await finish(onContinue);
  };

  const skip = async (): Promise<void> => {
    if (saving || onSkip === undefined) return;
    await finish(onSkip);
  };

  return (
    <div className="pet-voice">
      <VoiceChannel
        ref={asrRef}
        kind="asr"
        label={PET_COPY.firstRunVoiceAsrEnable}
        companion={companion}
        connectionId={connectionId}
        disabled={saving}
        onGate={reportGate}
        onGeometryChange={onGeometryChange}
      />
      <VoiceChannel
        ref={ttsRef}
        kind="tts"
        label={PET_COPY.firstRunVoiceTtsEnable}
        companion={companion}
        connectionId={connectionId}
        disabled={saving}
        onGate={reportGate}
        onGeometryChange={onGeometryChange}
      />
      {verifiedAll ? null : (
        <p className="pet-onboard__note">{PET_COPY.firstRunVoiceTestRequired}</p>
      )}
      {completionError === null ? null : (
        <p className="pet-status-strip" role="alert" data-tone="error">
          {completionError}
        </p>
      )}
      <div className="pet-onboard__action-row">
        {onSkip !== undefined ? (
          <button
            type="button"
            className="pet-btn pet-btn--secondary"
            disabled={saving}
            onClick={() => void skip()}
          >
            {PET_COPY.firstRunVoiceSkip}
          </button>
        ) : null}
        <button
          type="button"
          className="pet-btn pet-btn--primary"
          aria-busy={saving}
          disabled={!canSave}
          onClick={() => void save()}
        >
          {saving ? PET_COPY.firstRunVoiceSaving : PET_COPY.firstRunVoiceSave}
        </button>
      </div>
    </div>
  );
}

interface VoiceChannelProps {
  kind: ChannelKind;
  label: string;
  companion: CompanionView;
  connectionId: string | null;
  disabled: boolean;
  onGate: (kind: ChannelKind, gate: ChannelGate) => void;
  onGeometryChange?: (() => void) | undefined;
}

const VoiceChannel = forwardRef<VoiceChannelHandle, VoiceChannelProps>(function VoiceChannel(
  { kind, label, companion, connectionId, disabled, onGate, onGeometryChange },
  ref,
): React.JSX.Element {
  const [state, setState] = useState<ChannelState>(EMPTY_CHANNEL);
  const mounted = useRef(false);
  const readSeq = useRef(0);
  const attemptSeq = useRef(0);
  const catalogSeq = useRef(0);
  const catalogKey = useRef<string | null>(null);
  const observed = useRef<string | null>(null);

  const {
    readVoice,
    readSpeech,
    setVoiceEnabled,
    setSpeechEnabled,
    readAsrCatalog,
    readTtsCatalog,
    saveAsrProvider,
    saveTtsProvider,
    saveVoiceSettings,
    testAsrConnection,
    testTtsConnection,
    onVoiceChanged,
    onSpeechChanged,
  } = companion;

  const readChannel = useCallback(async (): Promise<Result<ChannelView>> => {
    return kind === 'asr' ? readVoice() : readSpeech();
  }, [kind, readSpeech, readVoice]);

  const readCatalog = useCallback(
    (providerRef: string, bindingId: string): Promise<Result<ChannelCatalog>> =>
      kind === 'asr'
        ? readAsrCatalog({ providerRef, bindingId })
        : readTtsCatalog({ providerRef, bindingId }),
    [kind, readAsrCatalog, readTtsCatalog],
  );

  const saveProvider = useCallback(
    (provider: ChannelProvider, modelRef: string): Promise<Result<ChannelView>> => {
      if (kind === 'asr') {
        return saveAsrProvider({
          providerRef: provider.providerRef,
          expectedRevision: provider.configRevision,
          settings: { ...(provider.settings as VoiceAsrSettings), modelRef },
        });
      }
      return saveTtsProvider({
        providerRef: provider.providerRef,
        expectedRevision: provider.configRevision,
        settings: { ...(provider.settings as SpeechTtsSettings), modelRef },
      });
    },
    [kind, saveAsrProvider, saveTtsProvider],
  );

  const test = useCallback(
    (request: VoiceConnectionTest): Promise<Result<ChannelView>> =>
      kind === 'asr' ? testAsrConnection(request) : testTtsConnection(request),
    [kind, testAsrConnection, testTtsConnection],
  );

  const loadCatalog = useCallback(
    async (providerRef: string, bindingId: string): Promise<void> => {
      const key = `${providerRef}:${bindingId}`;
      if (catalogKey.current === key) return;
      catalogKey.current = key;
      const seq = ++catalogSeq.current;
      setState((prev) => ({ ...prev, catalogLoading: true, catalog: null, catalogError: null }));
      const result = await readCatalog(providerRef, bindingId);
      if (!mounted.current || seq !== catalogSeq.current) return;
      if (result.ok)
        setState((prev) => ({ ...prev, catalog: result.value, catalogLoading: false }));
      else
        setState((prev) => ({
          ...prev,
          catalog: null,
          catalogLoading: false,
          catalogError: errorText(result.error) ?? PET_COPY.firstRunVoiceCatalogFailed,
        }));
    },
    [readCatalog],
  );

  const applyView = useCallback(
    (view: ChannelView, playbackReady: boolean) => {
      const provider = channelProvider(view);
      const enabled = view.feature.source === 'ready' && playbackReady;
      const identity = enabled ? channelIdentity(view) : null;
      if (observed.current !== null && identity === null) attemptSeq.current += 1;
      observed.current = identity;
      setState((prev) => {
        const sameBinding =
          prev.provider !== null &&
          provider !== null &&
          prev.provider.providerRef === provider.providerRef &&
          prev.provider.bindingId === provider.bindingId;
        const model = sameBinding ? prev.model : (provider?.settings.modelRef ?? '');
        const invalidated = prev.status === 'testing' && identity === null;
        const proof =
          identity !== null &&
          prev.proof !== null &&
          provider !== null &&
          prev.proof.providerRef === provider.providerRef &&
          prev.proof.bindingId === provider.bindingId &&
          prev.proof.featureRevision === view.feature.configRevision &&
          provider.settings.modelRef === model
            ? prev.proof
            : null;
        return {
          ...prev,
          view,
          provider,
          enabled,
          model,
          proof,
          status: invalidated
            ? 'failed'
            : prev.status === 'testing'
              ? 'testing'
              : proof !== null
                ? 'passed'
                : sameBinding && prev.status === 'failed'
                  ? 'failed'
                  : 'idle',
          error: invalidated ? PET_COPY.firstRunVoiceTestStale : null,
          busy: false,
          loading: false,
        };
      });
      if (view.feature.source === 'ready' && provider !== null && provider.bindingId !== null)
        void loadCatalog(provider.providerRef, provider.bindingId);
    },
    [loadCatalog],
  );

  const playbackReady = useCallback(async (): Promise<boolean> => {
    if (kind === 'asr') return true;
    const bridge = window.petSharedSpeech;
    if (bridge === undefined) return false;
    const state = await bridge.getState();
    return state.ok && state.value.source === 'ready';
  }, [kind]);

  // 挂载 effect 只跟随连接和通道；回调走 latest ref，避免一次重渲染
  // （例如连接状态推送）重置这一路、丢掉正在等的测试结果。
  const latest = useRef({ readChannel, applyView, playbackReady, onVoiceChanged, onSpeechChanged });
  useEffect(() => {
    latest.current = { readChannel, applyView, playbackReady, onVoiceChanged, onSpeechChanged };
  });

  useEffect(() => {
    mounted.current = true;
    setState({ ...EMPTY_CHANNEL });
    catalogKey.current = null;
    catalogSeq.current += 1;
    if (connectionId === null) {
      setState((prev) => ({
        ...prev,
        loading: false,
        error: PET_COPY.firstRunVoiceReadFailed,
      }));
      return () => {
        mounted.current = false;
      };
    }
    const refresh = async (): Promise<void> => {
      const seq = ++readSeq.current;
      const result = await latest.current.readChannel();
      if (!mounted.current || seq !== readSeq.current) return;
      if (result.ok) {
        const playback = await latest.current.playbackReady();
        if (!mounted.current || seq !== readSeq.current) return;
        latest.current.applyView(result.value, playback);
      } else
        setState((prev) => ({
          ...prev,
          loading: false,
          error: errorText(result.error) ?? PET_COPY.firstRunVoiceReadFailed,
        }));
    };
    void refresh();
    const subscribe =
      kind === 'asr' ? latest.current.onVoiceChanged : latest.current.onSpeechChanged;
    const off = subscribe(() => void refresh());
    return () => {
      mounted.current = false;
      readSeq.current += 1;
      attemptSeq.current += 1;
      off();
    };
  }, [connectionId, kind]);

  const verified =
    state.status === 'passed' &&
    state.proof !== null &&
    state.provider !== null &&
    state.view !== null &&
    state.proof.providerRef === state.provider.providerRef &&
    state.proof.bindingId === state.provider.bindingId &&
    state.proof.featureRevision === state.view.feature.configRevision;

  useEffect(() => {
    onGate(kind, { ready: state.view !== null, enabled: state.enabled, verified });
  }, [kind, onGate, state.enabled, state.view, verified]);

  const toggle = async (next: boolean): Promise<void> => {
    if (state.busy || connectionId === null) return;
    const seq = ++attemptSeq.current;
    setState((prev) => ({
      ...prev,
      enabled: next,
      busy: true,
      status: 'idle',
      error: null,
      proof: null,
    }));
    try {
      const result = kind === 'asr' ? await setVoiceEnabled(next) : await setSpeechEnabled(next);
      if (!mounted.current || seq !== attemptSeq.current) return;
      if (!result.ok) {
        setState((prev) => ({
          ...prev,
          enabled: !next,
          busy: false,
          error: errorText(result.error) ?? PET_COPY.firstRunVoiceEnableFailed,
        }));
        return;
      }
      const playback = await playbackReady();
      if (!mounted.current || seq !== attemptSeq.current) return;
      applyView(result.value, playback);
    } catch {
      if (mounted.current && seq === attemptSeq.current)
        setState((prev) => ({
          ...prev,
          enabled: !next,
          busy: false,
          error: PET_COPY.firstRunVoiceEnableFailed,
        }));
    }
  };

  const selectModel = (modelRef: string): void => {
    setState((prev) => ({ ...prev, model: modelRef, status: 'idle', error: null, proof: null }));
  };

  const testConnection = async (): Promise<void> => {
    const current = state;
    const provider = current.provider;
    if (
      connectionId === null ||
      !current.enabled ||
      provider === null ||
      provider.bindingId === null ||
      current.model === ''
    )
      return;
    const seq = ++attemptSeq.current;
    setState((prev) => ({ ...prev, status: 'testing', error: null, proof: null }));
    try {
      let view: ChannelView;
      if (current.model !== provider.settings.modelRef) {
        const saved = await saveProvider(provider, current.model);
        if (!mounted.current || seq !== attemptSeq.current) return;
        if (!saved.ok) {
          setState((prev) => ({
            ...prev,
            status: 'failed',
            error: errorText(saved.error) ?? PET_COPY.firstRunVoiceSaveFailed,
          }));
          return;
        }
        view = saved.value;
        observed.current = channelIdentity(view);
      } else {
        if (current.view === null) return;
        view = current.view;
      }
      const savedProvider = channelProvider(view);
      if (
        savedProvider === null ||
        savedProvider.bindingId === null ||
        view.feature.source !== 'ready'
      ) {
        setState((prev) => ({
          ...prev,
          status: 'failed',
          error: PET_COPY.firstRunVoiceProviderUnavailable,
        }));
        return;
      }
      // 桌宠日常气泡的语音必须先预览再发送；首用测试通过时顺便把模式固定下来，
      // 让这次验证的修订号与之后真正使用的配置一致。
      let testedProvider = savedProvider;
      let testedView = view;
      if (kind === 'asr' && (view as VoiceView).feature.finishMode !== 'review') {
        const savedMode = await saveVoiceSettings({
          providerRef: (view as VoiceView).feature.providerRef,
          finishMode: 'review',
          expectedRevision: view.feature.configRevision,
        });
        if (!mounted.current || seq !== attemptSeq.current) return;
        if (!savedMode.ok) {
          setState((prev) => ({
            ...prev,
            status: 'failed',
            error: errorText(savedMode.error) ?? PET_COPY.firstRunVoiceSaveFailed,
          }));
          return;
        }
        testedView = savedMode.value;
        const modeProvider = channelProvider(testedView);
        if (
          modeProvider === null ||
          modeProvider.bindingId === null ||
          testedView.feature.source !== 'ready'
        ) {
          setState((prev) => ({
            ...prev,
            status: 'failed',
            error: PET_COPY.firstRunVoiceProviderUnavailable,
          }));
          return;
        }
        testedProvider = modeProvider;
        observed.current = channelIdentity(testedView);
      }
      const testedBindingId = testedProvider.bindingId;
      if (testedBindingId === null) {
        setState((prev) => ({
          ...prev,
          status: 'failed',
          error: PET_COPY.firstRunVoiceProviderUnavailable,
        }));
        return;
      }
      const request: VoiceConnectionTest = {
        providerRef: testedProvider.providerRef,
        bindingId: testedBindingId,
        expectedFeatureRevision: testedView.feature.configRevision,
      };
      // 服务端 45 秒会超时；再留一段余量，保证界面不会无限停在「测试中」。
      const deadline = setTimeout(() => {
        if (!mounted.current || seq !== attemptSeq.current) return;
        attemptSeq.current += 1;
        setState((prev) => ({
          ...prev,
          status: 'failed',
          busy: false,
          error: PET_COPY.firstRunVoiceTestTimeout,
        }));
      }, VOICE_TEST_DEADLINE_MS);
      let result: Awaited<ReturnType<typeof test>>;
      try {
        result = await test(request);
      } finally {
        clearTimeout(deadline);
      }
      if (!mounted.current || seq !== attemptSeq.current) return;
      // 测试期间若已读到更新的绑定，旧绑定的回执不能覆盖新的 view。
      const requestIdentity = `${request.providerRef}:${request.bindingId}:${request.expectedFeatureRevision}`;
      if (observed.current !== requestIdentity) {
        setState((prev) => ({
          ...prev,
          status: 'failed',
          busy: false,
          proof: null,
          error: PET_COPY.firstRunVoiceTestStale,
        }));
        return;
      }
      if (!result.ok) {
        setState((prev) => ({
          ...prev,
          status: 'failed',
          error: errorText(result.error) ?? PET_COPY.firstRunVoiceTestFailed,
        }));
        return;
      }
      const returned = channelProvider(result.value);
      const check = result.value.connectionCheck;
      const passed =
        result.value.feature.source === 'ready' &&
        returned !== null &&
        returned.bindingId === request.bindingId &&
        returned.readiness === 'configured' &&
        check?.status === 'passed' &&
        check.providerRef === request.providerRef &&
        check.bindingId === request.bindingId &&
        check.featureRevision === request.expectedFeatureRevision;
      if (passed) {
        observed.current = channelIdentity(result.value);
        setState((prev) => ({
          ...prev,
          view: result.value,
          provider: returned,
          model: returned?.settings.modelRef ?? prev.model,
          status: 'passed',
          proof: {
            providerRef: request.providerRef,
            bindingId: request.bindingId,
            featureRevision: request.expectedFeatureRevision,
          },
          error: null,
          busy: false,
        }));
        return;
      }
      observed.current = channelIdentity(result.value);
      setState((prev) => ({
        ...prev,
        view: result.value,
        provider: returned,
        status: 'failed',
        error:
          (check?.status === 'failed' ? errorText(check.error) : null) ??
          PET_COPY.firstRunVoiceTestFailed,
        busy: false,
      }));
    } catch {
      if (mounted.current && seq === attemptSeq.current)
        setState((prev) => ({
          ...prev,
          status: 'failed',
          error: PET_COPY.firstRunVoiceTestFailed,
        }));
    }
  };

  const verify = useCallback(async (): Promise<boolean> => {
    if (!state.enabled) return true;
    const proof = state.proof;
    if (proof === null) {
      setState((prev) => ({
        ...prev,
        status: 'idle',
        error: PET_COPY.firstRunVoiceReverifyFailed,
      }));
      return false;
    }
    const seq = ++attemptSeq.current;
    try {
      const result = await readChannel();
      if (!mounted.current || seq !== attemptSeq.current) return false;
      if (!result.ok) {
        setState((prev) => ({
          ...prev,
          proof: null,
          status: 'idle',
          busy: false,
          error: errorText(result.error) ?? PET_COPY.firstRunVoiceReadFailed,
        }));
        return false;
      }
      const provider = channelProvider(result.value);
      const playback = await playbackReady();
      if (!mounted.current || seq !== attemptSeq.current) return false;
      const same =
        provider !== null &&
        provider.bindingId !== null &&
        result.value.feature.source === 'ready' &&
        provider.providerRef === proof.providerRef &&
        provider.bindingId === proof.bindingId &&
        result.value.feature.configRevision === proof.featureRevision &&
        playback;
      applyView(result.value, playback);
      if (same) return true;
      setState((prev) => ({
        ...prev,
        proof: null,
        status: 'idle',
        error: PET_COPY.firstRunVoiceReverifyFailed,
      }));
      return false;
    } catch {
      if (mounted.current && seq === attemptSeq.current)
        setState((prev) => ({
          ...prev,
          proof: null,
          status: 'idle',
          busy: false,
          error: PET_COPY.firstRunVoiceReadFailed,
        }));
      return false;
    }
  }, [applyView, playbackReady, readChannel, state.enabled, state.proof]);

  useImperativeHandle(ref, () => ({ verify }), [verify]);

  const candidates = channelCandidates(state.catalog, kind);
  const savedModel = state.provider?.settings.modelRef ?? '';
  const controlsDisabled = disabled || state.busy || state.status === 'testing';
  const toggleDisabled = disabled || state.busy || connectionId === null;

  return (
    <section className="pet-voice-card" data-expanded={state.enabled ? 'true' : 'false'}>
      <label className="pet-voice-card__head">
        <span className="pet-voice-card__icon">{CHANNEL_ICON[kind]}</span>
        <span className="pet-voice-card__label">{label}</span>
        {verified ? (
          <span className="pet-voice-card__pill" data-tone="ok">
            {PASSED_CHECK}
            {PET_COPY.firstRunVoiceTestPassed}
          </span>
        ) : null}
        <input
          type="checkbox"
          role="switch"
          className="pet-voice-card__switch"
          checked={state.enabled}
          disabled={toggleDisabled}
          onChange={(event) => void toggle(event.target.checked)}
        />
      </label>
      {state.loading ? <p className="pet-onboard__note">{PET_COPY.firstRunVoiceLoading}</p> : null}
      {state.error !== null ? (
        <p className="pet-status-strip" role="alert" data-tone="error">
          {state.error}
        </p>
      ) : null}
      {state.enabled ? (
        <div className="pet-voice-card__body">
          {state.provider === null || state.provider.bindingId === null ? (
            <p className="pet-onboard__note">{PET_COPY.firstRunVoiceProviderUnavailable}</p>
          ) : (
            <>
              <div className="pet-voice-card__controls">
                <VoiceModelField
                  kind={kind}
                  value={state.model}
                  disabled={controlsDisabled}
                  candidates={candidates}
                  savedModel={savedModel}
                  onChange={selectModel}
                  onGeometryChange={onGeometryChange}
                />
                <button
                  type="button"
                  className="pet-btn pet-btn--icon"
                  aria-label={PET_COPY.firstRunVoiceRefresh}
                  title={PET_COPY.firstRunVoiceRefresh}
                  disabled={state.catalogLoading}
                  onClick={() => {
                    catalogKey.current = null;
                    if (state.provider !== null && state.provider.bindingId !== null)
                      void loadCatalog(state.provider.providerRef, state.provider.bindingId);
                  }}
                >
                  {REFRESH_ICON(state.catalogLoading)}
                </button>
                <button
                  type="button"
                  className="pet-btn pet-btn--secondary"
                  aria-busy={state.status === 'testing'}
                  disabled={controlsDisabled || state.model === '' || state.catalogLoading}
                  onClick={() => void testConnection()}
                >
                  {state.status === 'testing'
                    ? PET_COPY.firstRunVoiceTesting
                    : PET_COPY.firstRunVoiceTestConnection}
                </button>
              </div>
              {state.catalogLoading ? (
                <p className="pet-onboard__note">{PET_COPY.firstRunVoiceLoading}</p>
              ) : state.catalogError !== null ? (
                <p className="pet-onboard__note">{state.catalogError}</p>
              ) : candidates.length === 0 ? (
                <p className="pet-onboard__note">{PET_COPY.firstRunVoiceCatalogEmpty}</p>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </section>
  );
});
