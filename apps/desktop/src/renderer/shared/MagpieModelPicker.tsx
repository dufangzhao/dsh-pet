import { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import {
  COMPANION_MAGPIE_CONNECTOR_ID,
  type CompanionMagpieCatalog,
  type CompanionModelSaveCommand,
} from '@pet/contracts';
import { newCommandId } from './commands.js';
import { errorText } from './companion-state.js';
import {
  appliedMagpieBinding,
  magpieConnector,
  sameModelBinding,
  verifiesMagpieModel,
  type MagpieModelProof,
} from './magpie-model.js';
import { isUnknownOutcome, type CompanionView } from './use-companion.js';

interface Draft {
  readonly modelId: string;
  readonly catalogRevision: string;
  readonly profileRevision: number;
  readonly configRevision: number;
}

interface TestAttempt {
  readonly proof: MagpieModelProof;
  readonly previousCommandId: string | null;
  readonly accepted: boolean;
}

type Operation = 'read' | 'save' | 'test' | 'continue';

export function MagpieModelPicker({
  companion,
  onContinue,
  onSwitchRemote,
}: {
  companion: CompanionView;
  onContinue?: (proof: MagpieModelProof) => Promise<boolean>;
  onSwitchRemote?: () => void;
}): JSX.Element {
  const [catalog, setCatalog] = useState<CompanionMagpieCatalog | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [savedRevisions, setSavedRevisions] = useState<Pick<
    Draft,
    'profileRevision' | 'configRevision'
  > | null>(null);
  const [attempt, setAttempt] = useState<TestAttempt | null>(null);
  const [busy, setBusy] = useState<Operation | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const mounted = useRef(false);
  const inFlight = useRef(false);
  const unconfirmedSave = useRef<CompanionModelSaveCommand | null>(null);
  const select = useRef<HTMLSelectElement>(null);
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
  const chosen = draft?.modelId ?? activeModel ?? '';
  const saved = chosen !== '' && activeModel === chosen;
  const choices = catalog?.status === 'ready' && catalog.revision !== null ? catalog : null;
  const listed = choices?.models.some(({ id }) => id === chosen) === true;
  const unavailable = saved && connector?.magpie?.available === false;
  const needsSave = !saved || unavailable;
  const binding = listed ? appliedMagpieBinding(view, chosen) : null;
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
    (draft.catalogRevision !== choices?.revision ||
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
    if (savedRevisions !== null && !waitingForSave) setSavedRevisions(null);
  }, [draft, needsSave, savedRevisions, waitingForSave]);

  const readCatalog = useCallback(
    async (signal?: AbortSignal) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setBusy('read');
      setReadFailed(false);
      setFailure(null);
      // A refresh must not authorize a save from the previous directory.
      setCatalog(null);
      try {
        const result = await readFromOwner();
        if (mounted.current && !signal?.aborted) {
          if (result.ok) setCatalog(result.value);
          else setReadFailed(true);
        }
      } finally {
        if (!signal?.aborted) inFlight.current = false;
        if (mounted.current && !signal?.aborted) setBusy(null);
      }
    },
    [readFromOwner],
  );

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void readCatalog(controller.signal);
    return () => {
      controller.abort();
      mounted.current = false;
      inFlight.current = false;
    };
  }, [readCatalog]);

  useEffect(() => {
    if (
      onboarding &&
      document.hasFocus() &&
      choices &&
      !inFlight.current &&
      document.activeElement === document.body
    )
      select.current?.focus();
  }, [choices, onboarding]);

  function choose(modelId: string) {
    if (inFlight.current || !view || !connector || !choices?.revision) return;
    setDraft({
      modelId,
      catalogRevision: choices.revision,
      profileRevision: view.profileRevision,
      configRevision: connector.configRevision,
    });
    unconfirmedSave.current = null;
    setSavedRevisions(null);
    setAttempt(null);
    setFailure(null);
  }

  async function run(operation: Operation, action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(operation);
    setFailure(null);
    try {
      await action();
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(null);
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
        magpie: { catalogRevision: draft.catalogRevision, modelId: draft.modelId },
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
  else if (readFailed) catalogMessage = '读取 Magpie 模型目录失败，请刷新重试。';
  else if (catalog?.status === 'unlinked')
    catalogMessage = '请在 Magpie 中连接桌宠 Agent，然后刷新目录。';
  else if (catalog?.status === 'empty') catalogMessage = 'Magpie 模型目录为空。添加模型后请刷新。';
  else if (catalog && choices === null) catalogMessage = 'Magpie 模型目录无效。更新目录后请刷新。';
  else if (catalog === null) catalogMessage = '请刷新 Magpie 模型目录。';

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

  return (
    <section
      className={onboarding ? 'pet-bubble__form pet-bubble__magpie' : 'magpie-model'}
      aria-label="Magpie 模型"
      data-testid="magpie-model-picker"
    >
      <label className={onboarding ? 'pet-bubble__field' : 'magpie-model__field'}>
        <span className={onboarding ? 'pet-bubble__field-label' : 'field__label'}>
          选择 Magpie 模型
        </span>
        <select
          ref={select}
          className={onboarding ? 'pet-bubble__input' : 'magpie-model__select'}
          value={listed && (!unavailable || draft !== null) ? chosen : ''}
          disabled={!choices || busy !== null || !connector || waitingForSave}
          onChange={(event) => choose(event.target.value)}
        >
          <option value="" disabled>
            请选择模型
          </option>
          {choices?.models.map(({ id, label }) => (
            <option key={id} value={id}>
              {label || id}
            </option>
          ))}
        </select>
      </label>
      {listed && (onboarding || connector?.model !== chosen) && (
        <p className={statusClass}>{chosen}</p>
      )}
      {!onboarding && connector?.magpie && connector.model && (
        <p className={statusClass}>已保存模型：{connector.model}</p>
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
          disabled={busy !== null}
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
