import { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import {
  COMPANION_MAGPIE_CONNECTOR_ID,
  isCompanionMagpieSource,
  type CompanionMagpieCatalog,
  type CompanionMagpieSelection,
  type CompanionMagpieSource,
  type CompanionModelSaveCommand,
} from '@pet/contracts';
import { newCommandId } from './commands.js';
import { errorText } from './companion-state.js';
import {
  appliedMagpieBinding,
  magpieConnector,
  magpieSource,
  sameModelBinding,
  verifiesMagpieModel,
  type MagpieModelProof,
} from './magpie-model.js';
import { isUnknownOutcome, type CompanionView } from './use-companion.js';

interface Draft {
  readonly selection: CompanionMagpieSelection & { readonly source: CompanionMagpieSource };
  readonly profileRevision: number;
  readonly configRevision: number;
}

interface TestAttempt {
  readonly proof: MagpieModelProof;
  readonly previousCommandId: string | null;
  readonly accepted: boolean;
}

type Operation = 'save' | 'test' | 'continue';
type CatalogRead = CompanionMagpieCatalog | 'loading' | 'failed' | null;

const sourceLabels = {
  'local-gateway': '本机 Magpie',
  handoff: 'Pet Agent 专属目录',
} satisfies Record<CompanionMagpieSource, string>;

export function MagpieModelPicker({
  companion,
  onContinue,
  onSwitchRemote,
}: {
  companion: CompanionView;
  onContinue?: (proof: MagpieModelProof) => Promise<boolean>;
  onSwitchRemote?: () => void;
}): JSX.Element {
  const [selectedSource, setSelectedSource] = useState<CompanionMagpieSource | null>(null);
  const [catalog, setCatalog] = useState<CatalogRead>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [savedRevisions, setSavedRevisions] = useState<Pick<
    Draft,
    'profileRevision' | 'configRevision'
  > | null>(null);
  const [attempt, setAttempt] = useState<TestAttempt | null>(null);
  const [operation, setOperation] = useState<Operation | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const mounted = useRef(false);
  const inFlight = useRef(false);
  const catalogRequest = useRef<AbortController | null>(null);
  const unconfirmedSave = useRef<CompanionModelSaveCommand | null>(null);
  const sourceSelect = useRef<HTMLSelectElement>(null);
  const modelSelect = useRef<HTMLSelectElement>(null);
  const readFromOwner = companion.readMagpieCatalog;
  const onboarding = onContinue !== undefined;
  const view = companion.state?.snapshot?.model;
  const connector = magpieConnector(view);
  const activeModel =
    connector?.magpie &&
    view?.desired.mode === 'model' &&
    view.desired.connectorId === COMPANION_MAGPIE_CONNECTOR_ID
      ? connector.model
      : null;
  const savedSource = connector?.magpie ? magpieSource(connector.magpie) : null;
  const source = draft?.selection.source ?? selectedSource ?? savedSource;
  const savedModel = source !== null && source === savedSource ? activeModel : null;
  const chosen = draft?.selection.modelId ?? savedModel ?? '';
  const saved = chosen !== '' && chosen === savedModel;
  const busy = operation ?? (source !== null && catalog === 'loading' ? 'read' : null);
  // A returned directory only authorizes actions for its own source.
  const currentCatalog =
    catalog !== null && typeof catalog !== 'string' && magpieSource(catalog) === source
      ? catalog
      : null;
  const choices =
    currentCatalog?.status === 'ready' && currentCatalog.revision !== null ? currentCatalog : null;
  const listed = choices?.models.some(({ id }) => id === chosen) === true;
  const unavailable = saved && connector?.magpie?.available === false;
  const needsSave = !saved || unavailable;
  const binding = saved && listed ? appliedMagpieBinding(view, chosen) : null;
  const waitingForSave =
    savedRevisions !== null &&
    view !== undefined &&
    connector !== undefined &&
    (view.profileRevision < savedRevisions.profileRevision ||
      connector.configRevision < savedRevisions.configRevision);
  const canRebase =
    needsSave &&
    draft !== null &&
    listed &&
    !waitingForSave &&
    (draft.selection.catalogRevision !== choices?.revision ||
      draft.profileRevision !== view?.profileRevision ||
      draft.configRevision !== connector?.configRevision);
  const canSave =
    busy === null && draft !== null && listed && needsSave && !waitingForSave && !canRebase;

  const check = view?.check;
  const matchingCheck = check && sameModelBinding(check.binding, binding) ? check : null;
  const proof =
    attempt?.proof.modelId === chosen && sameModelBinding(attempt.proof.binding, binding)
      ? attempt.proof
      : null;
  const ownCheck = proof && matchingCheck?.commandId === proof.commandId ? matchingCheck : null;
  const awaitingTest =
    matchingCheck?.state === 'validating' ||
    (proof !== null &&
      attempt?.accepted === true &&
      ownCheck === null &&
      check?.commandId === attempt.previousCommandId);
  const canTest = busy === null && binding !== null && !awaitingTest;
  const verified = proof !== null && verifiesMagpieModel(view, proof);

  useEffect(() => {
    if (draft !== null && !needsSave) {
      unconfirmedSave.current = null;
      setDraft(null);
    }
    if (selectedSource !== null && selectedSource === savedSource) setSelectedSource(null);
    if (savedRevisions !== null && !waitingForSave) setSavedRevisions(null);
  }, [draft, needsSave, savedRevisions, waitingForSave, selectedSource, savedSource]);

  const readCatalog = useCallback(async () => {
    if (source === null) return;
    catalogRequest.current?.abort();
    const request = new AbortController();
    catalogRequest.current = request;
    setFailure(null);
    // A refresh must not authorize a save from the previous directory.
    setCatalog('loading');
    try {
      const result = await readFromOwner(source);
      if (!request.signal.aborted)
        setCatalog(result.ok && magpieSource(result.value) === source ? result.value : 'failed');
    } finally {
      if (!request.signal.aborted) catalogRequest.current = null;
    }
  }, [readFromOwner, source]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    void readCatalog();
    return () => {
      catalogRequest.current?.abort();
      catalogRequest.current = null;
    };
  }, [readCatalog]);

  useEffect(() => {
    if (
      onboarding &&
      busy === null &&
      document.hasFocus() &&
      document.activeElement === document.body
    )
      (choices ? modelSelect : sourceSelect).current?.focus();
  }, [busy, choices, onboarding]);

  function chooseSource(value: string) {
    if (!isCompanionMagpieSource(value) || value === source || inFlight.current || waitingForSave)
      return;
    // A source change invalidates even a pending read for the same model ID.
    catalogRequest.current?.abort();
    setSelectedSource(value === savedSource ? null : value);
    setCatalog('loading');
    setDraft(null);
    unconfirmedSave.current = null;
    setSavedRevisions(null);
    setAttempt(null);
    setFailure(null);
  }

  function choose(modelId: string) {
    if (
      source === null ||
      inFlight.current ||
      catalogRequest.current ||
      !view ||
      !connector ||
      !choices?.revision
    )
      return;
    setDraft({
      selection: { source, modelId, catalogRevision: choices.revision },
      profileRevision: view.profileRevision,
      configRevision: connector.configRevision,
    });
    unconfirmedSave.current = null;
    setSavedRevisions(null);
    setAttempt(null);
    setFailure(null);
  }

  async function run(operation: Operation, action: () => Promise<void>) {
    if (inFlight.current || catalogRequest.current) return;
    inFlight.current = true;
    setOperation(operation);
    setFailure(null);
    try {
      await action();
    } finally {
      inFlight.current = false;
      if (mounted.current) setOperation(null);
    }
  }

  function save() {
    if (!canSave || draft === null) return;
    void run('save', async () => {
      const input = unconfirmedSave.current ?? {
        commandId: newCommandId(),
        expectedProfileRevision: draft.profileRevision,
        connectorId: COMPANION_MAGPIE_CONNECTOR_ID,
        expectedConfigRevision: draft.configRevision,
        mode: 'model',
        magpie: draft.selection,
      };
      unconfirmedSave.current = input;
      setAttempt(null);
      const result = await companion.saveModel(input);
      if (!mounted.current) return;
      if (result.ok) {
        unconfirmedSave.current = null;
        // Wait for the snapshot owner to observe the written revision before dropping the draft.
        const savedConnector = magpieConnector(result.value);
        if (savedConnector)
          setSavedRevisions({
            profileRevision: result.value.profileRevision,
            configRevision: savedConnector.configRevision,
          });
      } else {
        const uncertain = isUnknownOutcome(result.error.code);
        if (!uncertain) unconfirmedSave.current = null;
        if (result.error.code === 'conflict') setCatalog(null);
        setFailure(
          describeFailure(uncertain ? '保存结果待确认' : '模型选择保存失败', result.error),
        );
      }
    });
  }

  function testConnection() {
    if (!canTest || binding === null) return;
    void run('test', async () => {
      const requested =
        proof && !attempt?.accepted && ownCheck === null
          ? proof
          : { modelId: chosen, binding, commandId: newCommandId() };
      const testing = {
        proof: requested,
        previousCommandId: check?.commandId ?? null,
        accepted: false,
      };
      setAttempt(testing);
      const result = await companion.testModel(
        {
          commandId: requested.commandId,
          connectorId: binding.connectorId,
          expectedConfigRevision: binding.configRevision,
          expectedCredentialVersion: binding.credentialVersion,
        },
        requested,
      );
      if (!mounted.current) return;
      if (result.ok) {
        setAttempt({ ...testing, accepted: true });
      } else {
        const uncertain = isUnknownOutcome(result.error.code);
        if (!uncertain) setAttempt(null);
        setFailure(
          describeFailure(uncertain ? '连接测试请求待确认' : '连接测试未能开始', result.error),
        );
      }
    });
  }

  function next() {
    if (busy !== null || !verified || proof === null || !onContinue) return;
    void run('continue', async () => {
      if (!(await onContinue(proof)) && mounted.current)
        setFailure('没能完成 Agent 设置。请确认连接后再试。');
    });
  }

  let catalogMessage: string | undefined;
  if (busy === 'read') catalogMessage = '正在读取 Magpie 模型目录…';
  else if (source !== null && catalog === 'failed')
    catalogMessage = '读取 Magpie 模型目录失败，请刷新重试。';
  else if (currentCatalog?.status === 'unlinked')
    catalogMessage =
      source === 'local-gateway'
        ? '请启动本机 Magpie，然后刷新目录。'
        : '请在 Magpie 中连接桌宠 Agent，然后刷新目录。';
  else if (currentCatalog?.status === 'empty')
    catalogMessage = 'Magpie 模型目录为空。添加模型后请刷新。';
  else if (currentCatalog && choices === null)
    catalogMessage = 'Magpie 模型目录无效。更新目录后请刷新。';
  else if (source !== null && currentCatalog === null) catalogMessage = '请刷新 Magpie 模型目录。';

  const missing = chosen !== '' && choices !== null && !listed;
  const visibleCheck = onboarding ? ownCheck : matchingCheck;
  let validationMessage: string | undefined;
  if (awaitingTest) validationMessage = '正在测试连接…';
  else if (visibleCheck?.state === 'verified')
    validationMessage =
      visibleCheck.evidence === 'network' ? '连接测试通过。' : '模拟测试通过，仍需验证网络连接。';
  const validationFailure =
    visibleCheck?.state === 'failed' ? describeFailure('连接测试失败', visibleCheck.error) : null;
  const applyFailure =
    saved &&
    listed &&
    !unavailable &&
    binding === null &&
    view?.error &&
    view.error.code !== 'not-ready'
      ? describeFailure('Agent 未能应用模型', view.error)
      : null;
  const error = failure ?? validationFailure ?? applyFailure;
  const statusClass = onboarding ? 'pet-bubble__magpie-status' : 'magpie-model__status';
  const buttonClass = onboarding ? 'pet-bubble__submit' : 'pk-button pk-button--small';
  const errorClass = onboarding ? 'pet-bubble__action-error' : 'magpie-model__error';
  const fieldClass = onboarding ? 'pet-bubble__field' : 'magpie-model__field';
  const labelClass = onboarding ? 'pet-bubble__field-label' : 'field__label';
  const selectClass = onboarding ? 'pet-bubble__input' : 'magpie-model__select';
  const selectStyle = onboarding ? { paddingInline: 4 } : undefined;

  return (
    <section
      className={onboarding ? 'pet-bubble__form pet-bubble__magpie' : 'magpie-model'}
      aria-label="Magpie 模型"
      data-testid="magpie-model-picker"
    >
      <div
        className={onboarding ? undefined : 'magpie-model'}
        style={
          onboarding
            ? { display: 'grid', gridTemplateColumns: 'max-content minmax(0, 1fr)', gap: 8 }
            : undefined
        }
      >
        <label className={fieldClass}>
          <span className={labelClass}>Magpie 模型来源</span>
          <select
            ref={sourceSelect}
            className={selectClass}
            style={selectStyle}
            value={source ?? ''}
            disabled={operation !== null || waitingForSave}
            onChange={(event) => chooseSource(event.target.value)}
          >
            <option value="" disabled>
              请选择来源
            </option>
            <option value="local-gateway">{sourceLabels['local-gateway']}</option>
            <option value="handoff">{sourceLabels.handoff}</option>
          </select>
        </label>
        <label className={fieldClass}>
          <span className={labelClass}>文本模型</span>
          <select
            ref={modelSelect}
            className={selectClass}
            style={selectStyle}
            value={listed && (!unavailable || draft !== null) ? chosen : ''}
            disabled={!choices || busy !== null || !connector || waitingForSave}
            onChange={(event) => choose(event.target.value)}
          >
            <option value="" disabled>
              请选择
            </option>
            {choices?.models.map(({ id, label }) => (
              <option key={id} value={id}>
                {label || id}
              </option>
            ))}
          </select>
        </label>
      </div>
      {listed && (onboarding || !saved) && <p className={statusClass}>{chosen}</p>}
      {!onboarding && savedSource !== null && connector?.model && (
        <p className={statusClass}>
          已保存模型：{connector.model}（{sourceLabels[savedSource]}）
        </p>
      )}
      <div role="status" className={statusClass}>
        {catalogMessage && <p>{catalogMessage}</p>}
        {choices && !connector && <p>Agent 暂未提供 Magpie 模型连接。</p>}
        {missing && <p>{chosen} 已不在当前目录中，请重新选择。</p>}
        {unavailable && !missing && (
          <p>
            {chosen} 当前不可用。{listed && '请重新选择并保存。'}
          </p>
        )}
        {canRebase && <p>目录或模型设置已更新，请确认当前选择。</p>}
        {waitingForSave && <p>已提交保存，正在等待 Agent 确认。</p>}
        {saved && listed && !unavailable && applyFailure === null && (
          <p>{binding ? 'Agent 已应用模型。' : '已保存，正在等待 Agent 应用模型。'}</p>
        )}
        {validationMessage && <p>{validationMessage}</p>}
      </div>
      {error && (
        <p role="alert" className={errorClass}>
          {error}
        </p>
      )}
      <div className="magpie-model__actions">
        <button
          type="button"
          className={buttonClass}
          onClick={() => void readCatalog()}
          disabled={busy !== null || source === null}
        >
          刷新目录
        </button>
        {canRebase && (
          <button
            type="button"
            className={buttonClass}
            onClick={() => choose(chosen)}
            disabled={busy !== null}
          >
            确认选择
          </button>
        )}
        <button type="button" className={buttonClass} onClick={save} disabled={!canSave}>
          {busy === 'save' ? '正在保存…' : '保存选择'}
        </button>
        <button type="button" className={buttonClass} onClick={testConnection} disabled={!canTest}>
          {busy === 'test' ? '正在提交测试…' : '测试连接'}
        </button>
        {onContinue && (
          <button
            type="button"
            className={buttonClass}
            onClick={next}
            disabled={busy !== null || !verified}
          >
            {busy === 'continue' ? '正在继续…' : '继续'}
          </button>
        )}
        {onSwitchRemote && (
          <button
            type="button"
            className={buttonClass}
            onClick={onSwitchRemote}
            disabled={busy !== null}
          >
            改用远端 Agent
          </button>
        )}
      </div>
    </section>
  );
}

function describeFailure(message: string, error: Parameters<typeof errorText>[0]): string {
  const detail = errorText(error);
  return detail ? `${message}：${detail}。` : `${message}。`;
}
