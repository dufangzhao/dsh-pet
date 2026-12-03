import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type JSX } from 'react';
import {
  COMPANION_MAGPIE_CONNECTOR_ID,
  type CompanionMagpieCatalog,
  type CompanionMagpieSelection,
  type CompanionModelSaveCommand,
} from '@pet/contracts';
import { newCommandId } from './commands.js';
import { companionTargetKey, errorText } from './companion-state.js';
import { CustomSelect, type CustomSelectOption } from './CustomSelect.js';
import {
  appliedMagpieBinding,
  magpieConnector,
  magpieSource,
  sameModelBinding,
  verifiesMagpieModel,
  type MagpieModelProof,
} from './magpie-model.js';
import { isUnknownOutcome, type CompanionView } from './use-companion.js';

/** 目录与保存只认本机 Magpie：桌宠不再提供第二条模型来源。 */
const SOURCE = 'local-gateway' as const;

/** 正在保存的那一次选择；写入结束后它就不再代表现状。 */
interface Pending {
  readonly selection: CompanionMagpieSelection & { readonly source: typeof SOURCE };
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

interface MagpieModelPickerProps {
  companion: CompanionView;
  onContinue?: (proof: MagpieModelProof) => Promise<boolean>;
  onSwitchRemote?: () => void;
  onGeometryChange?: (() => void) | undefined;
}

export function MagpieModelPicker(props: MagpieModelPickerProps): JSX.Element {
  const { state } = props.companion;
  const targetKey = companionTargetKey(state) ?? state?.connectionId ?? null;
  return <MagpieModelPickerForTarget key={targetKey ?? 'none'} {...props} />;
}

function MagpieModelPickerForTarget({
  companion,
  onContinue,
  onSwitchRemote,
  onGeometryChange,
}: MagpieModelPickerProps): JSX.Element {
  const [catalog, setCatalog] = useState<CatalogRead>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [savedRevisions, setSavedRevisions] = useState<Pick<
    Pending,
    'profileRevision' | 'configRevision'
  > | null>(null);
  const [attempt, setAttempt] = useState<TestAttempt | null>(null);
  const [operation, setOperation] = useState<Operation | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const mounted = useRef(false);
  const inFlight = useRef(false);
  const catalogRequest = useRef<AbortController | null>(null);
  /**
   * 结果未知的那一次保存：同一个模型再选一次时复用它，服务端据此认出是同一笔写入。
   * 换模型或换目录之后它不再成立。
   */
  const unconfirmedSave = useRef<CompanionModelSaveCommand | null>(null);
  const modelSelect = useRef<HTMLButtonElement>(null);
  const selectId = useId();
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
  const unavailable = activeModel !== null && connector?.magpie?.available === false;
  const savedOnLocal = savedSource === SOURCE && activeModel !== null && !unavailable;
  const savedModel = savedOnLocal ? activeModel : null;
  /** 写入已提交、快照还没追上新版本：这段时间里再选一次就会撞上同一条 CAS。 */
  const waitingForSave =
    savedRevisions !== null &&
    view !== undefined &&
    connector !== undefined &&
    (view.profileRevision < savedRevisions.profileRevision ||
      connector.configRevision < savedRevisions.configRevision);
  const saving = operation === 'save' || waitingForSave;
  // 保存期间显示刚选的模型，保存一结束就回到服务里真正生效的那一个。
  const savingModel = saving && pending !== null ? pending.selection.modelId : null;
  const chosen = savingModel ?? savedModel ?? '';
  const saved = !saving && savedOnLocal && chosen === activeModel;
  const busy = operation ?? (catalog === 'loading' ? 'read' : null);
  const currentCatalog = catalog !== null && typeof catalog !== 'string' ? catalog : null;
  const choices =
    currentCatalog?.status === 'ready' && currentCatalog.revision !== null ? currentCatalog : null;
  const listed = choices?.models.some(({ id }) => id === chosen) === true;
  const binding = saved && listed ? appliedMagpieBinding(view, chosen) : null;
  const canSelect = busy === null && choices !== null && connector !== undefined && !saving;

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
    if (!saving) setPending(null);
    if (savedRevisions !== null && !waitingForSave) setSavedRevisions(null);
  }, [savedRevisions, saving, waitingForSave]);

  const readCatalog = useCallback(async () => {
    catalogRequest.current?.abort();
    const request = new AbortController();
    catalogRequest.current = request;
    setFailure(null);
    // 刷新期间旧目录不再授权任何写入。
    setCatalog('loading');
    try {
      const result = await readFromOwner(SOURCE);
      if (!request.signal.aborted)
        setCatalog(result.ok && acceptsSource(result.value) ? result.value : 'failed');
    } finally {
      if (!request.signal.aborted) catalogRequest.current = null;
    }
  }, [readFromOwner]);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      catalogRequest.current?.abort();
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
    if (onboarding && busy === null && typeof document !== 'undefined' && document.hasFocus())
      if (document.activeElement === document.body) modelSelect.current?.focus();
  }, [busy, onboarding]);

  async function run(kind: Operation, action: () => Promise<void>): Promise<void> {
    if (inFlight.current || catalogRequest.current) return;
    inFlight.current = true;
    setOperation(kind);
    setFailure(null);
    try {
      await action();
    } finally {
      inFlight.current = false;
      if (mounted.current) setOperation(null);
    }
  }

  /**
   * 选模型就是保存：没有第二次确认的按钮。
   *
   * 版本在**点击这一帧**捕获，之后的快照推进不会把这次意图改写成别的模型或别的目录。
   */
  function choose(modelId: string): void {
    if (
      !canSelect ||
      modelId === '' ||
      (savedOnLocal && modelId === activeModel) ||
      !view ||
      !connector ||
      !choices?.revision
    )
      return;
    const selection = { source: SOURCE, modelId, catalogRevision: choices.revision };
    const profileRevision = view.profileRevision;
    const configRevision = connector.configRevision;
    setAttempt(null);
    setSavedRevisions(null);
    void run('save', async () => {
      setPending({ selection, profileRevision, configRevision });
      const input = reusableSave(
        unconfirmedSave.current,
        selection,
        profileRevision,
        configRevision,
      ) ?? {
        commandId: newCommandId(),
        expectedProfileRevision: profileRevision,
        connectorId: COMPANION_MAGPIE_CONNECTOR_ID,
        expectedConfigRevision: configRevision,
        mode: 'model' as const,
        magpie: selection,
      };
      unconfirmedSave.current = input;
      const result = await companion.saveModel(input);
      if (!mounted.current) return;
      if (result.ok) {
        unconfirmedSave.current = null;
        // 等快照所有者看到新版本之后再放下这次选择，避免下拉框先跳回旧模型。
        const savedConnector = magpieConnector(result.value);
        if (savedConnector)
          setSavedRevisions({
            profileRevision: result.value.profileRevision,
            configRevision: savedConnector.configRevision,
          });
        return;
      }
      const uncertain = isUnknownOutcome(result.error.code);
      if (!uncertain) unconfirmedSave.current = null;
      if (result.error.code === 'conflict') setCatalog(null);
      setFailure(describeFailure(uncertain ? '保存结果待确认' : '模型选择保存失败', result.error));
    });
  }

  function testConnection(): void {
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

  function next(): void {
    if (busy !== null || !verified || proof === null || !onContinue) return;
    void run('continue', async () => {
      if (!(await onContinue(proof)) && mounted.current)
        setFailure('没能完成 Agent 设置。请确认连接后再试。');
    });
  }

  let catalogMessage: string | undefined;
  if (busy === 'read') catalogMessage = '正在读取 Magpie 模型目录…';
  else if (catalog === 'failed') catalogMessage = '读取 Magpie 模型目录失败，请重新获取。';
  else if (currentCatalog?.status === 'unlinked')
    catalogMessage = '请启动本机 Magpie，然后重新获取模型。';
  else if (currentCatalog?.status === 'empty')
    catalogMessage = 'Magpie 模型目录为空。添加模型后请重新获取。';
  else if (currentCatalog && choices === null)
    catalogMessage = 'Magpie 模型目录无效。更新目录后请重新获取。';
  else if (currentCatalog === null) catalogMessage = '请重新获取 Magpie 模型目录。';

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
    saved && listed && binding === null && view?.error && view.error.code !== 'not-ready'
      ? describeFailure('Agent 未能应用模型', view.error)
      : null;
  const error = failure ?? validationFailure ?? applyFailure;
  const selectionMessage =
    choices && !connector
      ? 'Agent 暂未提供 Magpie 模型连接。'
      : missing
        ? `${chosen} 已不在当前目录中，请重新选择。`
        : unavailable
          ? `${activeModel} 当前不可用。请重新获取模型后再选一次。`
          : undefined;
  const savingMessage =
    operation === 'save'
      ? '正在保存并应用…'
      : waitingForSave
        ? '已提交保存，正在等待 Agent 确认。'
        : undefined;
  const appliedMessage =
    saved && listed && applyFailure === null
      ? binding
        ? 'Agent 已应用模型。'
        : '已保存，正在等待 Agent 应用模型。'
      : undefined;
  const bubbleMessage =
    catalogMessage ?? selectionMessage ?? savingMessage ?? validationMessage ?? appliedMessage;
  const waiting = busy !== null || awaitingTest;
  const needsAttention =
    (catalogMessage && busy !== 'read') ||
    selectionMessage ||
    visibleCheck?.evidence === 'synthetic';
  const tone =
    error || catalog === 'failed' ? 'error' : verified ? 'ok' : needsAttention ? 'warn' : 'muted';
  const options = catalogOptions(choices?.models ?? []);
  const chosenLabel = options.find((option) => option.value === chosen)?.label;
  const showModelId =
    listed &&
    (onboarding ||
      options.some((option) => option.value !== chosen && option.label === chosenLabel));
  const buttonClass = 'btn btn--small';

  useLayoutEffect(() => {
    onGeometryChange?.();
  }, [onGeometryChange, catalog, chosen, busy, bubbleMessage, error, tone]);

  return (
    <section
      className={onboarding ? 'pet-onboard__magpie' : 'magpie-model'}
      aria-label="Magpie 模型"
      data-testid="magpie-model-picker"
    >
      <div className={onboarding ? 'pet-onboard__model-field' : 'magpie-model__field'}>
        <label
          id={selectId + '-label'}
          htmlFor={selectId}
          className={onboarding ? 'pet-bubble__field-label' : 'field__label'}
        >
          文本模型
        </label>
        <div className={onboarding ? 'pet-onboard__select-row' : undefined}>
          <CustomSelect
            id={selectId}
            labelId={selectId + '-label'}
            surface={onboarding ? 'bubble' : 'console'}
            searchable
            searchPlaceholder="搜索模型名称或 ID…"
            value={listed ? chosen : ''}
            options={options}
            placeholder="请选择"
            disabled={!canSelect}
            triggerRef={modelSelect}
            onChange={choose}
            onOpenChange={onGeometryChange}
          />
          {onboarding && (
            <button
              type="button"
              className="pet-btn pet-btn--icon"
              aria-label="重新获取模型"
              title="重新获取模型"
              onClick={() => void readCatalog()}
              disabled={busy !== null}
            >
              <svg
                aria-hidden="true"
                focusable="false"
                data-spinning={busy === 'read' ? 'true' : 'false'}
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
            </button>
          )}
        </div>
        {showModelId && (
          <p
            className={onboarding ? 'pet-onboard__model-id' : 'magpie-model__model-id'}
            title={chosen}
          >
            {chosen}
          </p>
        )}
      </div>
      {onboarding ? (
        (bubbleMessage || error) && (
          <div className="pet-status-strip" role="status" data-tone={tone}>
            {waiting && !error && <span className="pet-status-strip__spinner" aria-hidden="true" />}
            {verified && !waiting && !error && (
              <svg
                className="pet-status-strip__check"
                aria-hidden="true"
                focusable="false"
                viewBox="0 0 16 16"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m3 8 3 3 7-7" />
              </svg>
            )}
            {error ? (
              <p role="alert">{[error, catalogMessage].filter(Boolean).join(' ')}</p>
            ) : (
              <p>{bubbleMessage}</p>
            )}
          </div>
        )
      ) : (
        <>
          <div role="status" className="magpie-model__status">
            {catalogMessage && <p>{catalogMessage}</p>}
            {selectionMessage && <p>{selectionMessage}</p>}
            {savingMessage && <p>{savingMessage}</p>}
            {appliedMessage && <p>{appliedMessage}</p>}
            {validationMessage && <p>{validationMessage}</p>}
          </div>
          {error && (
            <p role="alert" className="magpie-model__error">
              {error}
            </p>
          )}
        </>
      )}
      <div className={onboarding ? 'pet-onboard__action-row' : 'magpie-model__actions'}>
        {!onboarding && (
          <button
            type="button"
            className={buttonClass}
            onClick={() => void readCatalog()}
            disabled={busy !== null}
          >
            刷新模型
          </button>
        )}
        <button
          type="button"
          className={
            onboarding
              ? verified
                ? 'pet-btn pet-btn--secondary'
                : 'pet-btn pet-btn--primary'
              : buttonClass
          }
          onClick={testConnection}
          aria-busy={busy === 'test'}
          disabled={!canTest}
        >
          {onboarding && (
            <svg
              aria-hidden="true"
              focusable="false"
              viewBox="0 0 16 16"
              width="13"
              height="13"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinejoin="round"
            >
              <path d="M9 1.5 3.5 9h4L7 14.5l5.5-7.5h-4L9 1.5Z" />
            </svg>
          )}
          {onboarding ? '测试' : busy === 'test' ? '正在提交测试…' : '测试连接'}
        </button>
        {onContinue && (
          <button
            type="button"
            className={verified ? 'pet-btn pet-btn--primary' : 'pet-btn pet-btn--secondary'}
            onClick={next}
            aria-busy={busy === 'continue'}
            disabled={busy !== null || !verified}
          >
            继续
            <svg
              aria-hidden="true"
              focusable="false"
              viewBox="0 0 16 16"
              width="13"
              height="13"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M3 8h10m-4-4 4 4-4 4" />
            </svg>
          </button>
        )}
      </div>
      {onSwitchRemote && (
        <button
          type="button"
          className={onboarding ? 'pet-btn pet-btn--ghost' : buttonClass}
          onClick={onSwitchRemote}
          disabled={busy !== null}
        >
          改用远端
        </button>
      )}
    </section>
  );
}

function catalogOptions(models: CompanionMagpieCatalog['models']): CustomSelectOption[] {
  const labels = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const { id, label } of models) {
    if (labels.has(id)) continue;
    const displayLabel = label || id;
    labels.set(id, displayLabel);
    counts.set(displayLabel, (counts.get(displayLabel) ?? 0) + 1);
  }
  return Array.from(labels, ([value, label]) => ({
    value,
    label,
    ...(value !== label || counts.get(label)! > 1 ? { subtitle: value } : {}),
  }));
}

/** 目录必须真的是本机 Magpie 的那一份；老服务不带来源时按本机处理。 */
function acceptsSource(catalog: CompanionMagpieCatalog): boolean {
  return catalog.source === undefined || catalog.source === SOURCE;
}

/**
 * 结果未知的那次保存可以复用，但只在「同一个模型、同一份目录、同一组版本」时。
 * 任何一样变了都是另一次写入，必须换新的 commandId。
 */
function reusableSave(
  previous: CompanionModelSaveCommand | null,
  selection: Pending['selection'],
  profileRevision: number,
  configRevision: number,
): CompanionModelSaveCommand | null {
  return previous !== null &&
    previous.magpie?.modelId === selection.modelId &&
    previous.magpie?.catalogRevision === selection.catalogRevision &&
    previous.expectedProfileRevision === profileRevision &&
    previous.expectedConfigRevision === configRevision
    ? previous
    : null;
}

function describeFailure(message: string, error: Parameters<typeof errorText>[0]): string {
  const detail = errorText(error);
  return detail ? `${message}：${detail}。` : `${message}。`;
}
