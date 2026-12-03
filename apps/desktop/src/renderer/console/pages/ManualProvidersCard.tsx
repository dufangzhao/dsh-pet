/**
 * 手动自定义供应商：DSH 风格的一串细边分组块，不在卡片里再套卡片。
 *
 * 四条硬约束（见 spec/frontend/model-settings.md）：
 * - 明文 Key 只活在这一份草稿里；派发保存、改 baseUrl 或改鉴权方式时立即清空，
 *   空输入**绝不**等于删除，删除只有显式的 `[清除秘钥]`。
 * - 保存按草稿读入时的 profile/config 版本走 CAS；外部改动只换基线，不动用户输入。
 * - 凭据写入必须用保存后**新**版本，所以先 saveModel，再拿回执里的版本写 Key。
 * - 「保存配置」只持久化，绝不替用户切换正在使用的连接器；切换只有显式的「设为当前」。
 */
import type {
  CompanionModelBindingView,
  CompanionModelCheckView,
  CompanionModelConnectorView,
  CompanionModelCredentialView,
  CompanionModelFetchResult,
  CompanionModelSaveCommand,
  CompanionModelView,
  JsonObject,
  ManualProviderModelEntry,
  ManualProviderProfile,
} from '@pet/contracts';
import { COMPANION_MANUAL_CONNECTOR_ID } from '@pet/contracts';
import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type JSX,
  type ReactNode,
} from 'react';

import { Dialog } from '@pet/ui-kit';

import { newCommandId } from '../../shared/commands.js';
import { errorText } from '../../shared/companion-state.js';
import { sameModelBinding } from '../../shared/magpie-model.js';
import type { CompanionView } from '../../shared/use-companion.js';
import { Button, Card, Field, IconButton, Status } from '../minimal-ui/controls.js';
import { Icon } from '../minimal-ui/icons.js';

/** 新模型的默认元数据：常见取值，用户可再改。 */
const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_OUTPUT = 8_192;
const MAX_PROVIDERS = 16;
/** 服务端 `/models` 最多回 256 条，而一份供应商配置只收 64 个模型。 */
export const MAX_MODELS_PER_PROVIDER = 64;

export interface ManualProviderDraft {
  readonly id: string;
  readonly label: string;
  readonly baseUrl: string;
  readonly authMode: ManualProviderProfile['authMode'];
  readonly models: readonly ManualProviderModelEntry[];
  /** 这个供应商要用的模型；null 表示不改动当前的激活模型。 */
  readonly activeModelId: string | null;
  /** 只在这里存在；提交、改 baseUrl 或改鉴权方式时清空。 */
  readonly apiKey: string;
}

/** 读入草稿时捕获的两份 CAS 基线：它们只前进，不被「最新视图」悄悄替换。 */
interface Baseline {
  /** 基线属于哪条连接：换了连接这份基线就作废，绝不用到新连接上。 */
  readonly connectionId: string | null;
  readonly profileRevision: number;
  readonly configRevision: number;
}

/** 远端目录拉回来之后、导入之前的那一份待选清单。 */
interface FetchedCatalog {
  readonly connectionId: string | null;
  readonly providerId: string;
  readonly models: CompanionModelFetchResult['models'];
}

export type CheckState =
  | { readonly kind: 'untested' }
  | { readonly kind: 'stale' }
  | { readonly kind: 'testing' }
  | { readonly kind: 'passed'; readonly elapsedMs: number | null }
  | { readonly kind: 'failed'; readonly message: string };

/** 回环地址：http 只在自家机器上才算安全。 */
const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\]|::1)$/iu;

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK.test(host);
}

/**
 * Base URL 的真实约束：HTTPS，或指向本机的回环 HTTP。
 *
 * 返回一句中文原因；null 表示通过。不猜用户想连哪里，也不替他补协议。
 */
export function manualBaseUrlProblem(baseUrl: string): string | null {
  const value = baseUrl.trim();
  if (value === '') return '请填写 Base URL。';
  if (value !== baseUrl) return 'Base URL 首尾不能有空白。';
  if (/[\s\\?#]/u.test(value)) return 'Base URL 不能包含空白、反斜杠、问号或井号。';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'Base URL 不是有效的地址。';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return '只支持 HTTP 或 HTTPS 地址。';
  if (url.protocol === 'https:') return null;
  return isLoopbackHost(url.hostname) ? null : '非本机地址必须使用 HTTPS。';
}

/** 模型 ID 与服务端同一条规则：去空白后非空、无控制字符、不超过 256。 */
export function manualModelIdProblem(id: string): string | null {
  const value = id.trim();
  if (value === '') return '模型 ID 不能为空。';
  if (value !== id) return '模型 ID 首尾不能有空白。';
  if (value.length > 256) return '模型 ID 不能超过 256 个字符。';
  if (hasControlChar(value)) return '模型 ID 不能包含控制字符。';
  return null;
}

/** 控制字符（含 DEL 与 C1）：与服务端拒绝的是同一批。 */
function hasControlChar(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/** 整份 manual 配置：保存命令要的就是这一个对象。 */
export function manualConfigOf(
  providers: readonly ManualProviderProfile[],
  activeProviderId: string | null,
  activeModelId: string | null,
): JsonObject {
  return {
    providers: providers.map((provider) => provider as unknown as JsonObject),
    activeProviderId,
    activeModelId,
  };
}

/** 远端目录合并进当前模型列表：已有的保留自定义元数据，新的用默认值补上。 */
export function mergeFetchedModels(
  current: readonly ManualProviderModelEntry[],
  fetched: CompanionModelFetchResult['models'],
): readonly ManualProviderModelEntry[] {
  const known = new Set(current.map((model) => model.id));
  const added = fetched
    .filter((model) => !known.has(model.id))
    .map((model) => ({
      id: model.id,
      label: model.label || model.id,
      contextWindow: model.capabilities?.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
      maxOutputTokens: model.capabilities?.maxOutputTokens ?? DEFAULT_MAX_OUTPUT,
      supportsImages: model.capabilities?.supportsImages === true,
    }));
  return [...current, ...added];
}

/**
 * 只导入用户勾选的那几条，并且严格守住 64 条上限。
 *
 * `/models` 最多回 256 条，而一份供应商配置最多 64 个模型；无脑全并会让整次保存
 * 在校验阶段失败，所以选择权在用户手里，上限由这里兜住。
 */
export function importSelectedModels(
  current: readonly ManualProviderModelEntry[],
  fetched: CompanionModelFetchResult['models'],
  selected: ReadonlySet<string>,
): readonly ManualProviderModelEntry[] {
  const known = new Set(current.map((model) => model.id));
  const picked = fetched.filter((model) => selected.has(model.id) && !known.has(model.id));
  return mergeFetchedModels(current, picked).slice(0, MAX_MODELS_PER_PROVIDER);
}

/**
 * 「获取模型」的前提：地址、鉴权与待写 Key 都必须先落盘。
 *
 * 拿已保存的地址去拉目录、却让用户以为用的是刚改的地址，是最容易骗到人的一种错。
 */
export function fetchBlockedReason(
  draft: ManualProviderDraft,
  saved: ManualProviderProfile | null,
): string | null {
  if (draft.apiKey !== '') return '请先保存 API Key 再获取模型：远端目录用的是已保存的凭据。';
  if (saved === null) return '请先保存供应商地址与鉴权方式再获取模型。';
  if (saved.baseUrl !== draft.baseUrl) return '地址有未保存的改动：请先保存再获取模型。';
  if (saved.authMode !== draft.authMode) return '鉴权方式有未保存的改动：请先保存再获取模型。';
  return null;
}

/** 生成一个符合记录 ID 约定的供应商 ID。 */
export function newProviderId(taken: readonly string[]): string {
  const base = `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return taken.includes(base) ? `${base}-${taken.length}` : base;
}

function manualConnector(view: CompanionModelView | undefined) {
  return view?.connectors.find((entry) => entry.id === COMPANION_MANUAL_CONNECTOR_ID);
}

/** 结论须匹配供应商、模型以及这版配置和凭据。 */
function manualCheckState(input: {
  readonly checks: readonly (CompanionModelCheckView | null | undefined)[];
  readonly connector: CompanionModelConnectorView;
  readonly providerId: string;
  readonly modelId: string | null;
  readonly credential: CompanionModelCredentialView | null;
  readonly dirty: boolean;
  readonly local: CheckState;
}): CheckState {
  const { checks, connector, providerId, modelId, credential, dirty, local } = input;
  // 草稿改过就是另一个连接目标：上一次的结论不再代表现在。
  if (dirty) return local.kind === 'testing' ? local : { kind: 'stale' };
  if (modelId === null || credential === null) return local;
  const target: CompanionModelBindingView = {
    connectorId: COMPANION_MANUAL_CONNECTOR_ID,
    providerId,
    modelId,
    configRevision: connector.configRevision,
    credentialVersion: credential.version,
  };
  const check = checks.find((entry) => entry && sameModelBinding(entry.binding, target));
  if (check?.state === 'validating') return { kind: 'testing' };
  if (check?.state === 'verified') {
    return check.evidence === 'network'
      ? { kind: 'passed', elapsedMs: check.elapsedMs }
      : { kind: 'failed', message: '只有模拟测试通过，仍需真实网络连接。' };
  }
  if (check?.state === 'failed')
    return { kind: 'failed', message: errorText(check.error) ?? '连接测试失败。' };
  return local;
}

export interface ManualProvidersCardProps {
  companion: CompanionView;
  notify: (message: string, tone: 'ok' | 'danger') => void;
}

export function ManualProvidersCard({ companion, notify }: ManualProvidersCardProps): JSX.Element {
  const view = companion.state?.snapshot?.model;
  const connectionId = companion.state?.connectionId ?? null;
  const remote = companion.state?.mode === 'remote';
  const connector = manualConnector(view);
  const saved = connector?.manual ?? null;
  const live = companion.state?.phase === 'live';
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<ManualProviderDraft | null>(null);
  const [baseline, setBaseline] = useState<Baseline | null>(null);
  /** 草稿里影响连接的部分改过没有：改过的话，上一次测试结论不再代表现在。 */
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<'save' | 'key' | 'fetch' | 'test' | 'active' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<ManualProviderProfile | null>(null);
  const [localCheck, setLocalCheck] = useState<{
    providerId: string;
    modelId: string | null;
    state: CheckState;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [fetched, setFetched] = useState<FetchedCatalog | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());

  const providers = saved?.providers ?? [];
  const activeProviderId = saved?.activeProviderId ?? null;
  const activeModelId = saved?.activeModelId ?? null;
  const saving = busy !== null;
  const editingProvider = providers.find((entry) => entry.id === editing) ?? null;
  const isNewDraft = editing !== null && editingProvider === null;
  const targetCredential =
    editing === null ? null : (connector?.providerCredentials?.[editing] ?? null);

  /**
   * 只读判定。
   *
   * 远端 Agent 的配置全在服务端，本机只能看；本机模式下只要**有需要密钥的槽**
   * 说自己不可写，就说明写入会被服务端拒绝（远端入口就是这样投影的），
   * 于是整块提前只读，绝不先发配置写、再让写 Key 失败留下半成品。
   *
   * 只看 `required && !writable`：免 Key 的供应商 `required` 本来就是 false，
   * 它的 `writable: false` 说的是「不需要凭据」，不是「不许改配置」。
   */
  const slots = connector?.providerCredentials ?? {};
  const credentialReadOnly = Object.values(slots).some(
    (slot) => slot.required && slot.writable === false,
  );
  const configReadOnly = remote || credentialReadOnly;
  const readOnly = configReadOnly || !live || saving;

  const externalMoved =
    baseline !== null &&
    baseline.connectionId === connectionId &&
    view !== undefined &&
    connector !== undefined &&
    (view.profileRevision !== baseline.profileRevision ||
      connector.configRevision !== baseline.configRevision);

  /** 列表动作的 CAS 基线：永远取此刻最新的模型视图，不依赖编辑器。 */
  const latestCas = useCallback((): { profileRevision: number; configRevision: number } | null => {
    if (view === undefined || connector === undefined) return null;
    return { profileRevision: view.profileRevision, configRevision: connector.configRevision };
  }, [connector, view]);

  const connectionIdRef = useRef(connectionId);
  const actionTicketRef = useRef(0);
  useLayoutEffect(() => {
    connectionIdRef.current = connectionId;
    return () => {
      actionTicketRef.current += 1;
    };
  }, [connectionId]);

  const beginAction = useCallback(() => {
    const capturedConn = connectionId;
    const ticket = (actionTicketRef.current += 1);
    return () => connectionIdRef.current === capturedConn && actionTicketRef.current === ticket;
  }, [connectionId]);

  const startEdit = useCallback(
    (provider: ManualProviderProfile | null) => {
      if (view === undefined || connector === undefined) return;
      const next: ManualProviderDraft =
        provider === null
          ? {
              id: newProviderId(providers.map((entry) => entry.id)),
              label: '',
              baseUrl: '',
              authMode: 'api-key',
              models: [],
              activeModelId: null,
              apiKey: '',
            }
          : {
              id: provider.id,
              label: provider.label,
              baseUrl: provider.baseUrl,
              authMode: provider.authMode,
              models: provider.models,
              activeModelId: activeProviderId === provider.id ? activeModelId : null,
              apiKey: '',
            };
      actionTicketRef.current += 1;
      setBusy(null);
      setEditing(next.id);
      setDraft(next);
      setDirty(false);
      setBaseline({
        connectionId,
        profileRevision: view.profileRevision,
        configRevision: connector.configRevision,
      });
      setLocalCheck(null);
      setFetched(null);
      setSelected(new Set());
      setError(null);
      setNote(null);
    },
    [activeModelId, activeProviderId, connector, connectionId, providers, view],
  );

  const closeEdit = useCallback(() => {
    actionTicketRef.current += 1;
    setBusy(null);
    setEditing(null);
    setDraft(null);
    setDirty(false);
    setBaseline(null);
    setError(null);
    setNote(null);
    setFetched(null);
    setSelected(new Set());
    setLocalCheck(null);
  }, []);

  const patch = useCallback((next: Partial<ManualProviderDraft>) => {
    setDraft((current) => (current === null ? current : { ...current, ...next }));
    setDirty(true);
    setError(null);
    setNote(null);
  }, []);

  /** 外部改动只换基线：用户已经写下的字一个都不动。 */
  const rebase = useCallback(() => {
    if (view === undefined || connector === undefined) return;
    setBaseline({
      connectionId,
      profileRevision: view.profileRevision,
      configRevision: connector.configRevision,
    });
    setError(null);
  }, [connector, connectionId, view]);

  const applySaved = useCallback(
    (next: CompanionModelView) => {
      const nextConnector = manualConnector(next);
      setDirty(false);
      setBaseline({
        connectionId,
        profileRevision: next.profileRevision,
        configRevision: nextConnector?.configRevision ?? 0,
      });
    },
    [connectionId],
  );

  /** 草稿 → 供应商记录；校验不通过时给一句真实原因。 */
  const profileOfDraft = useCallback(
    (current: ManualProviderDraft): ManualProviderProfile | null => {
      const labelProblem =
        current.label.trim() === ''
          ? '请填写供应商名称。'
          : current.label !== current.label.trim()
            ? '供应商名称首尾不能有空白。'
            : current.label.length > 160
              ? '供应商名称不能超过 160 个字符。'
              : null;
      if (labelProblem !== null) {
        setError(labelProblem);
        return null;
      }
      const urlProblem = manualBaseUrlProblem(current.baseUrl);
      if (urlProblem !== null) {
        setError(urlProblem);
        return null;
      }
      for (const model of current.models) {
        const modelProblem = manualModelIdProblem(model.id);
        if (modelProblem !== null) {
          setError(modelProblem);
          return null;
        }
      }
      if (new Set(current.models.map((model) => model.id)).size !== current.models.length) {
        setError('模型 ID 不能重复。');
        return null;
      }
      return {
        id: current.id,
        label: current.label,
        baseUrl: current.baseUrl,
        authMode: current.authMode,
        models: current.models,
      };
    },
    [],
  );

  /**
   * 保存草稿。`activate` 为 false 时只持久化配置：
   * 正在用的 Magpie（或另一个手动供应商）绝不被顺手切走。
   */
  const save = useCallback(
    async (activate: boolean): Promise<void> => {
      if (draft === null || baseline === null || connector === undefined) return;
      if (configReadOnly) {
        setError('远端 Agent 的手动供应商配置为只读，请在远端主机管理。');
        return;
      }
      if (!live) {
        setError('Agent 当前未连接，暂不可保存。');
        return;
      }
      // 基线属于另一条连接时绝不提交：那会把 A 的版本号用到 B 上。
      if (baseline.connectionId !== connectionId) {
        setError('连接已经变化，请重新打开编辑器再保存。');
        return;
      }
      const profile = profileOfDraft(draft);
      if (profile === null) return;
      const exists = providers.some((entry) => entry.id === draft.id);
      const nextProviders = exists
        ? providers.map((entry) => (entry.id === draft.id ? profile : entry))
        : [...providers, profile];
      if (activate && draft.activeModelId === null) {
        setError('请先在模型列表里选一个模型，再设为当前。');
        return;
      }
      const key = draft.apiKey;
      if (activate && profile.authMode === 'api-key' && key === '') {
        const baseUrl = new URL(profile.baseUrl).href.replace(/\/+$/u, '');
        if (
          editingProvider?.authMode !== 'api-key' ||
          editingProvider.baseUrl !== baseUrl ||
          !targetCredential?.available
        ) {
          setError('请先填写 API Key，再设为当前供应商。');
          return;
        }
      }
      const activateOnSave = activate && key === '';
      // 只保存配置时不碰别人的激活模型；保存并设为当前才明确接管。
      const ownsActive = activeProviderId === draft.id;
      const nextActiveProvider = activateOnSave ? draft.id : activeProviderId;
      const nextActiveModel = activateOnSave
        ? draft.activeModelId
        : ownsActive
          ? draft.activeModelId
          : activeModelId;
      const command: CompanionModelSaveCommand = {
        commandId: newCommandId(),
        expectedProfileRevision: baseline.profileRevision,
        connectorId: COMPANION_MANUAL_CONNECTOR_ID,
        expectedConfigRevision: baseline.configRevision,
        mode: 'model',
        config: manualConfigOf(nextProviders, nextActiveProvider, nextActiveModel),
        activate: activateOnSave,
      };
      const current = beginAction();
      setBusy('save');
      setError(null);
      setNote(null);
      try {
        const result = await companion.saveModel(command);
        if (!current()) return;
        if (!result.ok) {
          setError(
            result.error.code === 'conflict'
              ? '配置已在别处更新，保存被拒绝；你的输入都还在，可先同步最新基线再保存。'
              : (errorText(result.error) ?? '保存没有送达。'),
          );
          return;
        }
        let savedView = result.value;
        applySaved(savedView);
        setLocalCheck(null);
        if (key !== '') {
          const write = companion.writeModelCredential;
          const savedConnector = manualConnector(savedView);
          const slot = savedConnector?.providerCredentials?.[draft.id];
          if (write === undefined || savedConnector === undefined || slot === undefined) {
            setError('供应商已保存，但当前没有写入密钥的通道；请稍后重试。');
            return;
          }
          // 密钥这就派发了：明文立刻从草稿里消失，后面任何分支都不会再用到它。
          setDraft((current) => (current === null ? current : { ...current, apiKey: '' }));
          // 写凭据用的是保存后**新**的 config 版本，不是提交前那一份。
          const written = await write({
            connectorId: COMPANION_MANUAL_CONNECTOR_ID,
            providerId: draft.id,
            expectedConfigRevision: savedConnector.configRevision,
            expectedCredentialVersion: slot.version,
            apiKey: key,
          });
          if (!current()) return;
          if (!written.ok) {
            setError(
              written.error.code === 'conflict'
                ? '配置刚被更新，密钥没有写入；请重新填写后保存。'
                : (errorText(written.error) ?? '密钥没有写入。'),
            );
            return;
          }
          savedView = written.value;
          applySaved(savedView);
        }
        if (!activate) {
          notify(key === '' ? '已保存供应商配置。' : '已保存供应商与密钥。', 'ok');
          return;
        }
        if (!activateOnSave) {
          const savedConnector = manualConnector(savedView);
          if (savedConnector === undefined) {
            setError('配置已保存，但无法读取手动供应商的最新版本。');
            return;
          }
          const activated = await companion.saveModel({
            ...command,
            commandId: newCommandId(),
            expectedProfileRevision: savedView.profileRevision,
            expectedConfigRevision: savedConnector.configRevision,
            config: manualConfigOf(nextProviders, draft.id, draft.activeModelId),
            activate: true,
          });
          if (!current()) return;
          if (!activated.ok) {
            setError(errorText(activated.error) ?? '供应商与密钥已保存，切换失败。');
            return;
          }
          savedView = activated.value;
          applySaved(savedView);
        }
        if (
          savedView.applied?.connectorId !== COMPANION_MANUAL_CONNECTOR_ID ||
          savedView.applied.providerId !== draft.id ||
          savedView.applied.modelId !== draft.activeModelId
        ) {
          setError('供应商已保存，但尚未生效。');
          return;
        }
        notify(key === '' ? '已保存供应商并设为当前。' : '已保存供应商、密钥并设为当前。', 'ok');
      } finally {
        if (current()) setBusy(null);
      }
    },
    [
      activeModelId,
      activeProviderId,
      applySaved,
      baseline,
      beginAction,
      companion,
      configReadOnly,
      connectionId,
      connector,
      draft,
      editingProvider,
      live,
      notify,
      profileOfDraft,
      providers,
      targetCredential,
    ],
  );

  const clearKey = useCallback(async (): Promise<void> => {
    if (draft === null || connector === undefined) return;
    if (configReadOnly) {
      setError('远端 Agent 的手动供应商配置为只读，请在远端主机管理。');
      return;
    }
    const write = companion.writeModelCredential;
    const slot = connector.providerCredentials?.[draft.id];
    if (write === undefined || slot === undefined) {
      setError('请先保存供应商，再清除密钥。');
      return;
    }
    const current = beginAction();
    setBusy('key');
    setError(null);
    try {
      const result = await write({
        connectorId: COMPANION_MANUAL_CONNECTOR_ID,
        providerId: draft.id,
        expectedConfigRevision: connector.configRevision,
        expectedCredentialVersion: slot.version,
        apiKey: null,
      });
      if (!current()) return;
      if (!result.ok) {
        setError(
          result.error.code === 'conflict'
            ? '配置刚被更新，密钥没有清除；请重新读取后再试。'
            : (errorText(result.error) ?? '密钥没有清除。'),
        );
        return;
      }
      applySaved(result.value);
      setLocalCheck(null);
      notify('已清除这个供应商保存的密钥。', 'ok');
    } finally {
      if (current()) setBusy(null);
    }
  }, [applySaved, beginAction, companion, configReadOnly, connector, draft, notify]);

  const fetchModels = useCallback(async (): Promise<void> => {
    if (draft === null || connector === undefined) return;
    if (configReadOnly) {
      setError('远端 Agent 的手动供应商配置为只读，请在远端主机管理。');
      return;
    }
    const blocked = fetchBlockedReason(draft, editingProvider);
    if (blocked !== null) {
      setError(blocked);
      return;
    }
    const call = companion.fetchModels;
    const slot = connector.providerCredentials?.[draft.id];
    if (call === undefined || slot === undefined) {
      setError('请先保存供应商配置再获取模型。');
      return;
    }
    const current = beginAction();
    setBusy('fetch');
    setError(null);
    setNote(null);
    try {
      const result = await call({
        providerId: draft.id,
        expectedConfigRevision: connector.configRevision,
        expectedCredentialVersion: slot.version,
      });
      if (!current()) return;
      if (!result.ok) {
        setError(
          result.error.code === 'conflict'
            ? '配置刚被更新，模型目录没有读取；请重新读取后再试。'
            : (errorText(result.error) ?? '获取模型失败。'),
        );
        return;
      }
      const known = new Set(draft.models.map((model) => model.id));
      const fresh = result.value.models.filter((model) => !known.has(model.id));
      setFetched({ connectionId, providerId: draft.id, models: result.value.models });
      setSelected(new Set());
      setNote(
        fresh.length === 0
          ? `已获取 ${result.value.models.length} 个模型，没有新的条目。`
          : `已获取 ${result.value.models.length} 个模型，其中 ${fresh.length} 个可导入；勾选后再导入。`,
      );
    } finally {
      if (current()) setBusy(null);
    }
  }, [beginAction, companion, configReadOnly, connector, connectionId, draft, editingProvider]);

  /** 导入勾选的模型：只并已选，且不超过 64 条上限。 */
  const importModels = useCallback((): void => {
    if (draft === null || fetched === null) return;
    if (fetched.connectionId !== connectionId || fetched.providerId !== draft.id) return;
    const before = draft.models.length;
    const merged = importSelectedModels(draft.models, fetched.models, selected);
    patch({ models: merged });
    setFetched(null);
    setSelected(new Set());
    setNote(
      merged.length === before
        ? '没有导入新模型。'
        : `已导入 ${merged.length - before} 个模型，共 ${merged.length} / ${MAX_MODELS_PER_PROVIDER}。`,
    );
  }, [connectionId, draft, fetched, patch, selected]);

  const test = useCallback(async (): Promise<void> => {
    if (draft === null || connector === undefined) return;
    if (configReadOnly) {
      setError('远端 Agent 的手动供应商配置为只读，请在远端主机管理。');
      return;
    }
    if (editingProvider === null) {
      setError('先保存这个供应商，再测试连接。');
      return;
    }
    const modelId = draft.activeModelId ?? draft.models[0]?.id ?? null;
    const slot = connector.providerCredentials?.[editingProvider.id];
    if (modelId === null) {
      setError('先给这个供应商加一个模型，再测试连接。');
      return;
    }
    if (slot === undefined) {
      setError('先保存供应商配置，再测试连接。');
      return;
    }
    const current = beginAction();
    setBusy('test');
    setError(null);
    const target = { providerId: editingProvider.id, modelId };
    setLocalCheck({ ...target, state: { kind: 'testing' } });
    try {
      // 目标就是编辑器里这一家与这一条模型；凭据版本取它自己的槽，绝不借别人的。
      const result = await companion.testModel({
        commandId: newCommandId(),
        connectorId: COMPANION_MANUAL_CONNECTOR_ID,
        ...target,
        expectedConfigRevision: connector.configRevision,
        expectedCredentialVersion: slot.version,
      });
      if (!current()) return;
      if (!result.ok) {
        setLocalCheck({
          ...target,
          state: { kind: 'failed', message: errorText(result.error) ?? '测试没有送达。' },
        });
      }
    } finally {
      if (current()) setBusy(null);
    }
  }, [beginAction, companion, configReadOnly, connector, draft, editingProvider]);

  const remove = useCallback(async (): Promise<void> => {
    const target = confirmDelete;
    setConfirmDelete(null);
    if (target === null) return;
    if (configReadOnly) {
      notify('远端 Agent 的手动供应商配置为只读，请在远端主机管理。', 'danger');
      return;
    }
    const cas = latestCas();
    if (cas === null) return;
    const remaining = providers.filter((entry) => entry.id !== target.id);
    const wasActive = activeProviderId === target.id;
    const current = beginAction();
    setBusy('active');
    setError(null);
    try {
      const result = await companion.saveModel({
        commandId: newCommandId(),
        expectedProfileRevision: cas.profileRevision,
        connectorId: COMPANION_MANUAL_CONNECTOR_ID,
        expectedConfigRevision: cas.configRevision,
        mode: 'model',
        config: manualConfigOf(
          remaining,
          wasActive ? null : activeProviderId,
          wasActive ? null : activeModelId,
        ),
        // 删除是配置动作，不顺手切换正在使用的连接器。
        activate: false,
      });
      if (!current()) return;
      if (!result.ok) {
        notify(
          result.error.code === 'conflict'
            ? '配置已在别处更新，删除被拒绝；请重新读取后再试。'
            : (errorText(result.error) ?? '删除没有送达。'),
          'danger',
        );
        return;
      }
      applySaved(result.value);
      if (editing === target.id) closeEdit();
      notify(`已删除供应商 ${target.label}。`, 'ok');
    } finally {
      if (current()) setBusy(null);
    }
  }, [
    activeModelId,
    activeProviderId,
    applySaved,
    beginAction,
    closeEdit,
    companion,
    configReadOnly,
    confirmDelete,
    editing,
    latestCas,
    notify,
    providers,
  ]);

  /** 「设为当前」：明确启用这一家与它的模型，基线取此刻最新的视图。 */
  const setActive = useCallback(
    async (provider: ManualProviderProfile, modelId: string | null): Promise<void> => {
      if (configReadOnly) {
        notify('远端 Agent 的手动供应商配置为只读，请在远端主机管理。', 'danger');
        return;
      }
      if (
        provider.authMode === 'api-key' &&
        !connector?.providerCredentials?.[provider.id]?.available
      ) {
        notify('该供应商尚未配置 API Key，请先编辑并填写密钥后再设为当前。', 'danger');
        return;
      }
      const cas = latestCas();
      if (cas === null) return;
      const targetModel = modelId ?? provider.models[0]?.id ?? null;
      if (targetModel === null) {
        notify('这个供应商还没有模型，先加一个再设为当前。', 'danger');
        return;
      }
      const current = beginAction();
      setBusy('active');
      setError(null);
      try {
        const result = await companion.saveModel({
          commandId: newCommandId(),
          expectedProfileRevision: cas.profileRevision,
          connectorId: COMPANION_MANUAL_CONNECTOR_ID,
          expectedConfigRevision: cas.configRevision,
          mode: 'model',
          config: manualConfigOf(providers, provider.id, targetModel),
          activate: true,
        });
        if (!current()) return;
        if (!result.ok) {
          notify(
            result.error.code === 'conflict'
              ? '配置已在别处更新，切换被拒绝；请重新读取后再试。'
              : (errorText(result.error) ?? '切换没有送达。'),
            'danger',
          );
          return;
        }
        applySaved(result.value);
        if (
          result.value.applied?.connectorId !== COMPANION_MANUAL_CONNECTOR_ID ||
          result.value.applied.providerId !== provider.id ||
          result.value.applied.modelId !== targetModel
        ) {
          notify('切换未生效，请检查供应商配置。', 'danger');
          return;
        }
        notify(`已把 ${provider.label} 设为当前供应商。`, 'ok');
      } finally {
        if (current()) setBusy(null);
      }
    },
    [applySaved, beginAction, companion, configReadOnly, connector, latestCas, notify, providers],
  );

  /** 列表取服务端的绑定结论，编辑器还可以显示该目标的本地请求状态。 */
  const checkFor = useCallback(
    (providerId: string | null, modelId: string | null, editor = false): CheckState => {
      if (view === undefined || connector === undefined || providerId === null)
        return { kind: 'untested' };
      return manualCheckState({
        checks: [view.check, view.diagnosticCheck],
        connector,
        providerId,
        modelId,
        credential: connector.providerCredentials?.[providerId] ?? null,
        dirty: editor && dirty,
        local:
          editor && localCheck?.providerId === providerId && localCheck.modelId === modelId
            ? localCheck.state
            : { kind: 'untested' },
      });
    },
    [connector, dirty, localCheck, view],
  );

  const editingModelId = draft?.activeModelId ?? draft?.models[0]?.id ?? null;
  const editorCheck = checkFor(editing, editingModelId, true);
  /**
   * 能测的前提是「要测的那一条已经落盘」：供应商已保存、这条模型在已保存的列表里、
   * 地址与鉴权没有未保存改动、也没有待写的新 Key。否则测的是旧目标，结论会骗人。
   */
  const canTest =
    !configReadOnly &&
    !saving &&
    !dirty &&
    editingProvider !== null &&
    targetCredential !== null &&
    editingModelId !== null &&
    editingProvider.models.some((model) => model.id === editingModelId);

  const fetchedForEditor =
    fetched !== null && fetched.connectionId === connectionId && fetched.providerId === editing
      ? fetched
      : null;

  return (
    <>
      <Card
        title="手动自定义供应商"
        testId="model-manual-card"
        action={
          <Button
            variant="primary"
            size="small"
            icon={<Icon name="plus" />}
            data-testid="manual-provider-add"
            disabled={!live || saving || readOnly || providers.length >= MAX_PROVIDERS}
            title={
              configReadOnly
                ? '远端 Agent 的手动供应商配置为只读，请在远端主机管理'
                : providers.length >= MAX_PROVIDERS
                  ? `最多 ${MAX_PROVIDERS} 个自定义供应商`
                  : '添加一个 OpenAI 兼容接口'
            }
            onClick={() => startEdit(null)}
          >
            新增供应商
          </Button>
        }
      >
        {view === undefined ? (
          <p className="row__value" role="status">
            {companion.state === null
              ? '连接 Agent 后可读取模型网关配置。'
              : 'Agent 尚未提供模型网关配置。'}
          </p>
        ) : connector === undefined ? (
          <p className="row__value" role="status">
            Agent 尚未提供手动供应商连接。
          </p>
        ) : (
          <>
            <p className="card__note">
              添加任意 OpenAI 兼容接口。API Key 仅写入本机凭据代理，保存后不回显明文。
            </p>
            {configReadOnly ? (
              <p className="row__desc" role="status" data-testid="manual-provider-read-only">
                远端 Agent 的手动供应商配置为只读，请在远端主机管理。
              </p>
            ) : null}
            {externalMoved ? (
              <div className="config-banner config-banner--warn" role="alert">
                <p className="config-banner__text">
                  配置已在别处更新。你的输入都还在；同步基线后可以继续保存。
                </p>
                <Button size="small" data-testid="manual-provider-rebase" onClick={rebase}>
                  同步最新基线
                </Button>
              </div>
            ) : null}
            {providers.length === 0 && draft === null ? (
              <div className="plugin-empty">
                <p>尚未配置自定义供应商。</p>
                <Button
                  variant="primary"
                  size="small"
                  icon={<Icon name="plus" />}
                  data-testid="manual-provider-add-empty"
                  disabled={!live || saving || configReadOnly}
                  onClick={() => startEdit(null)}
                >
                  新增供应商
                </Button>
              </div>
            ) : null}
            {providers.map((provider) => {
              const credential = connector.providerCredentials?.[provider.id] ?? null;
              const applied = view?.applied;
              const isCurrent =
                applied?.connectorId === COMPANION_MANUAL_CONNECTOR_ID &&
                applied.providerId === provider.id;
              const firstModelId = provider.models[0]?.id ?? null;
              const diagnostic = view?.diagnosticCheck?.binding;
              const checkedModelId = isCurrent
                ? (applied.modelId ?? null)
                : diagnostic?.providerId === provider.id &&
                    provider.models.some((entry) => entry.id === diagnostic.modelId)
                  ? (diagnostic.modelId ?? null)
                  : firstModelId;
              return (
                <ProviderBlock
                  key={provider.id}
                  id={provider.id}
                  label={provider.label}
                  baseUrl={provider.baseUrl}
                  authMode={provider.authMode}
                  active={isCurrent}
                  credential={credential}
                  check={checkFor(provider.id, checkedModelId)}
                  editing={editing === provider.id}
                  disabled={readOnly}
                  onToggle={() => (editing === provider.id ? closeEdit() : startEdit(provider))}
                  onDelete={() => setConfirmDelete(provider)}
                  onSetActive={
                    isCurrent && applied.modelId === firstModelId
                      ? null
                      : () => void setActive(provider, firstModelId)
                  }
                >
                  {editing === provider.id && draft !== null ? (
                    <EditorBody
                      draft={draft}
                      credential={targetCredential}
                      readOnly={readOnly}
                      readOnlyReason={
                        configReadOnly
                          ? '远端 Agent 的手动供应商配置为只读，请在远端主机管理。'
                          : null
                      }
                      saving={saving}
                      testing={busy === 'test'}
                      check={editorCheck}
                      error={error}
                      note={note}
                      canTest={canTest}
                      canActivate={
                        !configReadOnly &&
                        draft.activeModelId !== null &&
                        !(isCurrent && applied.modelId === draft.activeModelId)
                      }
                      saved={editingProvider}
                      fetched={fetchedForEditor}
                      selected={selected}
                      fetchBlocked={fetchBlockedReason(draft, editingProvider)}
                      onPatch={patch}
                      onSave={() => void save(false)}
                      onSaveAndActivate={() => void save(true)}
                      onClearKey={() => void clearKey()}
                      onFetch={() => void fetchModels()}
                      onImport={importModels}
                      onToggleSelected={(id) =>
                        setSelected((current) => {
                          const next = new Set(current);
                          if (next.has(id)) next.delete(id);
                          else next.add(id);
                          return next;
                        })
                      }
                      onSelectAll={() =>
                        setSelected((current) => {
                          const known = new Set(draft.models.map((model) => model.id));
                          const room =
                            MAX_MODELS_PER_PROVIDER -
                            draft.models.length -
                            [...current].filter((id) => !known.has(id)).length;
                          if (room <= 0) return current;
                          const next = new Set(current);
                          for (const model of fetchedForEditor?.models ?? []) {
                            if (next.size >= room) break;
                            if (!known.has(model.id)) next.add(model.id);
                          }
                          return next;
                        })
                      }
                      onCancelFetch={() => {
                        setFetched(null);
                        setSelected(new Set());
                      }}
                      onTest={() => void test()}
                    />
                  ) : null}
                </ProviderBlock>
              );
            })}
            {isNewDraft && draft !== null ? (
              <ProviderBlock
                id={draft.id}
                label={draft.label.trim() === '' ? '新供应商' : draft.label}
                baseUrl={draft.baseUrl}
                authMode={draft.authMode}
                active={false}
                credential={null}
                check={{ kind: 'untested' }}
                editing
                disabled={readOnly}
                onToggle={closeEdit}
                onDelete={null}
                onSetActive={null}
              >
                <EditorBody
                  draft={draft}
                  credential={null}
                  readOnly={readOnly}
                  readOnlyReason={
                    configReadOnly ? '远端 Agent 的手动供应商配置为只读，请在远端主机管理。' : null
                  }
                  saving={saving}
                  testing={busy === 'test'}
                  check={editorCheck}
                  error={error}
                  note={note}
                  canTest={false}
                  canActivate={!configReadOnly && draft.activeModelId !== null}
                  saved={null}
                  fetched={fetchedForEditor}
                  selected={selected}
                  fetchBlocked={fetchBlockedReason(draft, null)}
                  onPatch={patch}
                  onSave={() => void save(false)}
                  onSaveAndActivate={() => void save(true)}
                  onClearKey={() => void clearKey()}
                  onFetch={() => void fetchModels()}
                  onImport={importModels}
                  onToggleSelected={(id) =>
                    setSelected((current) => {
                      const next = new Set(current);
                      if (next.has(id)) next.delete(id);
                      else next.add(id);
                      return next;
                    })
                  }
                  onSelectAll={() =>
                    setSelected((current) => {
                      const known = new Set(draft.models.map((model) => model.id));
                      const room =
                        MAX_MODELS_PER_PROVIDER -
                        draft.models.length -
                        [...current].filter((id) => !known.has(id)).length;
                      if (room <= 0) return current;
                      const next = new Set(current);
                      for (const model of fetchedForEditor?.models ?? []) {
                        if (next.size >= room) break;
                        if (!known.has(model.id)) next.add(model.id);
                      }
                      return next;
                    })
                  }
                  onCancelFetch={() => {
                    setFetched(null);
                    setSelected(new Set());
                  }}
                  onTest={() => void test()}
                />
              </ProviderBlock>
            ) : null}
          </>
        )}
      </Card>

      <Dialog
        open={confirmDelete !== null}
        title={confirmDelete === null ? '' : `删除供应商 ${confirmDelete.label}？`}
        onClose={() => setConfirmDelete(null)}
        footer={
          <>
            <Button data-autofocus onClick={() => setConfirmDelete(null)}>
              取消
            </Button>
            <Button
              variant="danger"
              data-testid="manual-provider-delete-confirm"
              disabled={configReadOnly || saving}
              onClick={() => void remove()}
            >
              确认删除
            </Button>
          </>
        }
      >
        <p>删除后这个供应商的地址与模型列表都不再保存；已保存的密钥随配置一起失效。</p>
      </Dialog>
    </>
  );
}

/* ------------------------------------------------------------ 折叠态块 */

interface ProviderBlockProps {
  id: string;
  label: string;
  baseUrl: string;
  authMode: ManualProviderProfile['authMode'];
  active: boolean;
  credential: CompanionModelCredentialView | null;
  /** 这一行自己的测试结论；不属于它的时候只说未测试。 */
  check: CheckState;
  editing: boolean;
  disabled: boolean;
  onToggle: () => void;
  onDelete: (() => void) | null;
  onSetActive: (() => void) | null;
  children: ReactNode;
}

function ProviderBlock({
  id,
  label,
  baseUrl,
  authMode,
  active,
  credential,
  check,
  editing,
  disabled,
  onToggle,
  onDelete,
  onSetActive,
  children,
}: ProviderBlockProps): JSX.Element {
  const missingKey = authMode === 'api-key' && !credential?.available;
  const keyState =
    authMode === 'none'
      ? '免 Key'
      : credential?.available === true
        ? credential.source === 'stored'
          ? '已加密保存'
          : '已保存 Key'
        : '未设 Key';
  return (
    <section
      className="manual-provider"
      data-testid={`manual-provider-${id}`}
      data-editing={editing ? 'true' : 'false'}
    >
      <div className="manual-provider__head">
        <span className="manual-provider__title">
          <span className="manual-provider__name">{label}</span>
          <code className="manual-provider__url" title={baseUrl}>
            {baseUrl === '' ? '尚未填写地址' : baseUrl}
          </code>
          <span className="manual-provider__key">{keyState}</span>
          {active ? <Status tone="ok">当前使用</Status> : null}
          {check.kind === 'passed' || check.kind === 'failed' || check.kind === 'testing' ? (
            <span data-testid={`manual-provider-check-${id}`}>
              <Status tone={checkTone(check)}>{checkText(check)}</Status>
            </span>
          ) : null}
        </span>
        <span className="manual-provider__actions">
          <Button size="small" variant="ghost" aria-expanded={editing} onClick={onToggle}>
            {editing ? '收起' : '编辑'}
          </Button>
          {onSetActive === null ? null : (
            <Button
              size="small"
              variant="ghost"
              disabled={disabled || missingKey}
              title={missingKey ? '请先编辑供应商并填写 API Key' : undefined}
              aria-label={missingKey ? '设为当前（请先配置 API Key）' : undefined}
              data-testid={`manual-provider-activate-${id}`}
              onClick={onSetActive}
            >
              设为当前
            </Button>
          )}
          {onDelete === null ? null : (
            <IconButton
              label={`删除供应商 ${label}`}
              variant="danger"
              size="small"
              disabled={disabled}
              data-testid={`manual-provider-delete-${id}`}
              onClick={onDelete}
            >
              <Icon name="trash" />
            </IconButton>
          )}
        </span>
      </div>
      {children}
    </section>
  );
}

/* ------------------------------------------------------------ 展开态表单 */

interface EditorBodyProps {
  draft: ManualProviderDraft;
  credential: CompanionModelCredentialView | null;
  readOnly: boolean;
  readOnlyReason: string | null;
  saving: boolean;
  testing: boolean;
  check: CheckState;
  error: string | null;
  note: string | null;
  canTest: boolean;
  canActivate: boolean;
  /** 已保存的那一份（新供应商为 null）：用于判断地址/鉴权有没有未保存改动。 */
  saved: ManualProviderProfile | null;
  fetched: FetchedCatalog | null;
  selected: ReadonlySet<string>;
  /** 非 null 就是「获取模型」此刻被拦下的真实原因。 */
  fetchBlocked: string | null;
  onPatch: (next: Partial<ManualProviderDraft>) => void;
  onSave: () => void;
  onSaveAndActivate: () => void;
  onClearKey: () => void;
  onFetch: () => void;
  onImport: () => void;
  onToggleSelected: (id: string) => void;
  onSelectAll: () => void;
  onCancelFetch: () => void;
  onTest: () => void;
}

function EditorBody({
  draft,
  credential,
  readOnly,
  readOnlyReason,
  saving,
  testing,
  check,
  error,
  note,
  canTest,
  canActivate,
  saved,
  fetched,
  selected,
  fetchBlocked,
  onPatch,
  onSave,
  onSaveAndActivate,
  onClearKey,
  onFetch,
  onImport,
  onToggleSelected,
  onSelectAll,
  onCancelFetch,
  onTest,
}: EditorBodyProps): JSX.Element {
  const [showKey, setShowKey] = useState(false);
  const [manualModelId, setManualModelId] = useState('');
  const groupId = useId();

  const addModel = (): void => {
    if (readOnly) return;
    if (manualModelIdProblem(manualModelId) !== null) return;
    if (draft.models.some((model) => model.id === manualModelId)) {
      setManualModelId('');
      return;
    }
    if (draft.models.length >= MAX_MODELS_PER_PROVIDER) return;
    onPatch({
      models: [
        ...draft.models,
        {
          id: manualModelId,
          label: manualModelId,
          contextWindow: DEFAULT_CONTEXT_WINDOW,
          maxOutputTokens: DEFAULT_MAX_OUTPUT,
          supportsImages: false,
        },
      ],
    });
    setManualModelId('');
  };

  const patchModel = (id: string, next: Partial<ManualProviderModelEntry>): void => {
    if (readOnly) return;
    onPatch({
      models: draft.models.map((model) => (model.id === id ? { ...model, ...next } : model)),
    });
  };

  const known = new Set(draft.models.map((model) => model.id));
  const importable = (fetched?.models ?? []).filter((model) => !known.has(model.id));
  const totalAfter = draft.models.length + importable.filter((m) => selected.has(m.id)).length;
  const atCap = totalAfter >= MAX_MODELS_PER_PROVIDER;

  return (
    <div className="manual-editor" data-testid="manual-provider-editor" data-read-only={readOnly}>
      {readOnlyReason === null ? null : (
        <p className="row__desc" role="status" data-testid="manual-provider-editor-read-only">
          {readOnlyReason}
        </p>
      )}
      <Field label="名称" hint="给它一个能认出来的名字，例如 DeepSeek 官方 / 自建网关。">
        {({ inputId, describedBy, invalid }) => (
          <input
            id={inputId}
            className="input"
            type="text"
            maxLength={160}
            autoComplete="off"
            spellCheck={false}
            placeholder="如 DeepSeek 官方 / 自建网关"
            value={draft.label}
            disabled={readOnly}
            aria-describedby={describedBy}
            aria-invalid={invalid}
            data-testid="manual-provider-name"
            onChange={(event) => onPatch({ label: event.target.value })}
          />
        )}
      </Field>

      <Field label="Base URL" hint="填写 OpenAI 兼容接口地址，仅支持 HTTPS 或本机回环地址。">
        {({ inputId, describedBy, invalid }) => (
          <input
            id={inputId}
            className="input"
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://api.deepseek.com/v1"
            value={draft.baseUrl}
            disabled={readOnly}
            aria-describedby={describedBy}
            aria-invalid={invalid}
            data-testid="manual-provider-base-url"
            onChange={(event) => {
              // 换地址就是换凭据目标：待写的那份明文立刻丢掉。
              onPatch({ baseUrl: event.target.value, apiKey: '' });
            }}
          />
        )}
      </Field>

      <div className="field">
        <span className="field__label">鉴权</span>
        <div className="segmented" role="radiogroup" aria-label="鉴权方式">
          {(
            [
              { value: 'api-key', label: '需要 API Key' },
              { value: 'none', label: '免 Key（本机）' },
            ] as const
          ).map((option) => (
            <label className="segment" key={option.value}>
              <input
                type="radio"
                name="manual-auth-mode"
                value={option.value}
                checked={draft.authMode === option.value}
                disabled={readOnly}
                data-testid={`manual-provider-auth-${option.value}`}
                onChange={() => onPatch({ authMode: option.value, apiKey: '' })}
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
      </div>

      {draft.authMode === 'none' ? null : (
        <Field label="API Key" hint="仅用于写入凭据代理，不会回显明文；留空表示保持现有密钥不变。">
          {({ inputId, describedBy, invalid }) => (
            <div className="model-inline">
              <div className="inputForm">
                <input
                  id={inputId}
                  className="input"
                  type={showKey ? 'text' : 'password'}
                  autoComplete="off"
                  spellCheck={false}
                  value={draft.apiKey}
                  disabled={readOnly}
                  placeholder={
                    credential?.available === true
                      ? credential.source === 'stored'
                        ? '已加密保存，留空则不改变'
                        : '已保存，留空则不改变'
                      : '粘贴 API Key'
                  }
                  aria-describedby={describedBy}
                  aria-invalid={invalid}
                  data-testid="manual-provider-api-key"
                  onChange={(event) => onPatch({ apiKey: event.target.value })}
                />
                <IconButton
                  label={showKey ? '隐藏本次输入' : '显示本次输入'}
                  size="small"
                  disabled={readOnly}
                  onClick={() => setShowKey((value) => !value)}
                >
                  <Icon name={showKey ? 'eye-off' : 'eye'} />
                </IconButton>
              </div>
              {credential?.available === true && credential.writable ? (
                <Button
                  size="small"
                  disabled={readOnly}
                  data-testid="manual-provider-clear-key"
                  onClick={onClearKey}
                >
                  清除已存 Key
                </Button>
              ) : null}
            </div>
          )}
        </Field>
      )}

      {credential?.source === 'stored' ? (
        <p className="row__desc" role="status" data-testid="manual-provider-key-stored">
          已加密保存：明文不回显，留空保存不会改变它。
        </p>
      ) : null}

      <div className="field">
        <span className="field__label" id={groupId}>
          模型列表
        </span>
        <div className="manual-models__tools">
          <Button
            size="small"
            disabled={readOnly || fetchBlocked !== null || saving}
            title={fetchBlocked ?? '用已保存的地址与密钥读取远端 /models'}
            data-testid="manual-provider-fetch-models"
            onClick={onFetch}
          >
            获取模型
          </Button>
          <div className="model-inline manual-models__add">
            <div className="inputForm">
              <input
                className="input"
                type="text"
                maxLength={256}
                autoComplete="off"
                spellCheck={false}
                value={manualModelId}
                placeholder="手动填写模型 ID"
                aria-label="手动添加模型 ID"
                disabled={readOnly || draft.models.length >= MAX_MODELS_PER_PROVIDER}
                data-testid="manual-model-add-input"
                onChange={(event) => setManualModelId(event.target.value)}
              />
            </div>
            <Button
              size="small"
              variant="ghost"
              disabled={
                readOnly ||
                manualModelId.trim() === '' ||
                draft.models.length >= MAX_MODELS_PER_PROVIDER
              }
              data-testid="manual-model-add"
              onClick={addModel}
            >
              添加模型
            </Button>
          </div>
        </div>
        {fetchBlocked === null ? null : (
          <p className="row__desc" role="status" data-testid="manual-provider-fetch-blocked">
            {fetchBlocked}
          </p>
        )}
        {note === null ? null : (
          <p className="row__desc" role="status">
            {note}
          </p>
        )}
        {fetched === null ? null : (
          <div className="manual-import" data-testid="manual-provider-import">
            <p className="row__desc" role="status">
              {`已选 ${totalAfter} / ${MAX_MODELS_PER_PROVIDER}`}
              {atCap ? ' · 已达到 64 条上限，取消一些再继续勾选' : ''}
            </p>
            <div className="manual-import__actions">
              <Button
                size="small"
                variant="ghost"
                disabled={readOnly || atCap || importable.length === 0}
                data-testid="manual-provider-import-all"
                onClick={onSelectAll}
              >
                全选可导入项
              </Button>
              <Button
                size="small"
                variant="primary"
                disabled={readOnly || selected.size === 0}
                data-testid="manual-provider-import"
                onClick={onImport}
              >
                {`导入已选（${selected.size}）`}
              </Button>
              <Button
                size="small"
                variant="ghost"
                data-testid="manual-provider-import-cancel"
                onClick={onCancelFetch}
              >
                取消
              </Button>
            </div>
            <div className="manual-import__list" role="group" aria-label="可导入的远端模型">
              {importable.length === 0 ? (
                <p className="row__desc">远端目录里没有新模型。</p>
              ) : (
                importable.map((model) => {
                  const checked = selected.has(model.id);
                  return (
                    <label className="manual-import__row" key={model.id}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={readOnly || (!checked && atCap)}
                        data-testid={`manual-import-${model.id}`}
                        onChange={() => onToggleSelected(model.id)}
                      />
                      <code>{model.id}</code>
                    </label>
                  );
                })
              )}
            </div>
          </div>
        )}
        {draft.models.length === 0 ? (
          <p className="row__desc">还没有模型：从远端获取，或手动填一个模型 ID。</p>
        ) : (
          <div className="manual-models" role="radiogroup" aria-labelledby={groupId}>
            {draft.models.map((model) => (
              <div
                className="manual-model-row"
                key={model.id}
                data-testid={`manual-model-row-${model.id}`}
              >
                <label className="manual-model-row__pick">
                  <input
                    type="radio"
                    name="manual-active-model"
                    value={model.id}
                    checked={draft.activeModelId === model.id}
                    disabled={readOnly}
                    aria-label={`把 ${model.id} 设为当前模型`}
                    onChange={() => onPatch({ activeModelId: model.id })}
                  />
                  <code className="manual-model-row__id">{model.id}</code>
                </label>
                <div className="manual-model-row__meta">
                  <label className="manual-model-row__field">
                    <span>上下文长度</span>
                    <input
                      className="input"
                      type="number"
                      min={1024}
                      max={2_000_000}
                      step={1024}
                      value={model.contextWindow}
                      disabled={readOnly}
                      data-testid={`manual-model-ctx-${model.id}`}
                      onChange={(event) =>
                        patchModel(model.id, { contextWindow: Number(event.target.value) })
                      }
                    />
                  </label>
                  <label className="manual-model-row__field">
                    <span>最大输出 Token</span>
                    <input
                      className="input"
                      type="number"
                      min={256}
                      max={256_000}
                      step={256}
                      value={model.maxOutputTokens}
                      disabled={readOnly}
                      data-testid={`manual-model-max-out-${model.id}`}
                      onChange={(event) =>
                        patchModel(model.id, { maxOutputTokens: Number(event.target.value) })
                      }
                    />
                  </label>
                  <label className="manual-model-row__switch">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={model.supportsImages}
                      disabled={readOnly}
                      data-testid={`manual-model-images-${model.id}`}
                      onChange={(event) =>
                        patchModel(model.id, { supportsImages: event.target.checked })
                      }
                    />
                    <span>支持图片</span>
                  </label>
                </div>
                <IconButton
                  label={`移除模型 ${model.id}`}
                  variant="ghost"
                  size="small"
                  disabled={readOnly}
                  data-testid={`manual-model-remove-${model.id}`}
                  onClick={() =>
                    onPatch({
                      models: draft.models.filter((entry) => entry.id !== model.id),
                      activeModelId: draft.activeModelId === model.id ? null : draft.activeModelId,
                    })
                  }
                >
                  <Icon name="x" />
                </IconButton>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card__foot">
        <Button
          variant="primary"
          size="small"
          disabled={readOnly}
          data-testid="manual-provider-save"
          onClick={onSave}
        >
          {saving ? '正在保存…' : '保存配置'}
        </Button>
        {canActivate ? (
          <Button
            size="small"
            disabled={readOnly}
            data-testid="manual-provider-save-activate"
            onClick={onSaveAndActivate}
          >
            保存并设为当前
          </Button>
        ) : null}
        <Button
          size="small"
          disabled={readOnly || testing || !canTest}
          title={
            canTest
              ? '发一次真实网络探针，目标就是这一家与这一条模型'
              : saved === null
                ? '先保存供应商再测试'
                : '先保存地址与凭据，并选一条模型'
          }
          data-testid="manual-provider-test"
          onClick={onTest}
        >
          {testing ? '正在测试…' : '测试模型'}
        </Button>
        <span
          className="status"
          role="status"
          data-tone={checkTone(check)}
          data-testid="manual-provider-check-status"
        >
          {checkText(check)}
        </span>
      </div>
      {error === null ? null : (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function checkTone(check: CheckState): 'ok' | 'danger' | 'warn' | 'muted' {
  switch (check.kind) {
    case 'passed':
      return 'ok';
    case 'failed':
      return 'danger';
    case 'testing':
    case 'stale':
      return 'warn';
    case 'untested':
      return 'muted';
  }
}

function checkText(check: CheckState): string {
  switch (check.kind) {
    case 'untested':
      return '未测试';
    case 'stale':
      return '配置已修改，请先保存再测试';
    case 'testing':
      return '正在测试连接…';
    case 'passed':
      return check.elapsedMs === null ? '连接测试通过' : `连接测试通过 · ${check.elapsedMs}ms`;
    case 'failed':
      return `连接测试失败：${check.message}`;
  }
}
