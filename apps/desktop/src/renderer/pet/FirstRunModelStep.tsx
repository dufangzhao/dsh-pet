import { useEffect, useState } from 'react';

import { activeModelView } from '../shared/agent-labels.js';
import { companionTargetKey } from '../shared/companion-state.js';
import { verifiedModelProof, type ModelSetupProof } from '../shared/magpie-model.js';
import type { CompanionView } from '../shared/use-companion.js';
import { MagpieModelPicker } from '../shared/MagpieModelPicker.js';
import { OnboardingIcon } from './OnboardingIcon.js';
import { PetSpeechLine } from './PetSpeechLine.js';
import { PET_COPY } from './copy.js';
import { modelWaitView } from './first-run.js';
import { openPetSettings } from './open-settings.js';

type Route = 'choose' | 'magpie' | 'manual';

export interface FirstRunModelStepProps {
  readonly companion: CompanionView;
  readonly mode: 'local' | 'remote';
  /** 真正收口 Step 2 的提交；本地必须带通过验证的证明。 */
  readonly complete: (proof?: ModelSetupProof) => Promise<boolean>;
  readonly switchRemote: () => void;
  readonly onGeometryChange?: () => void;
  /** 逐字揭示：与气泡正文同一套时钟，默认关闭以便同步单测。 */
  readonly reveal?: boolean;
  readonly speed?: number;
  readonly reducedMotion?: boolean;
}

/**
 * Step 2 模型网关：Magpie 与手动供应商双路线。
 *
 * 只显示快照里真实存在的状态：目录没读到就说没读到，测试没通过就不点亮下一步。
 */
export function FirstRunModelStep({
  companion,
  mode,
  complete,
  switchRemote,
  onGeometryChange,
  reveal = false,
  speed = 100,
  reducedMotion = false,
}: FirstRunModelStepProps): React.JSX.Element {
  const view = companion.state?.snapshot?.model;
  const verified = verifiedModelProof(view);
  const active = activeModelView(view);
  const [route, setRoute] = useState<Route>('choose');
  const [busy, setBusy] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const wait = modelWaitView(view);

  useEffect(() => {
    onGeometryChange?.();
  }, [route, wait.text, openError, onGeometryChange]);

  const finish = (proof?: ModelSetupProof): void => {
    if (busy) return;
    setBusy(true);
    void complete(proof).finally(() => setBusy(false));
  };

  const openConsole = (): void => {
    setOpenError(null);
    void openPetSettings({ section: 'model' }).then((opened) => {
      if (opened) setRoute('manual');
      else setOpenError(PET_COPY.firstRunModelSettingsFailed);
    });
  };

  const readyText =
    verified !== null && active !== null
      ? `已检测到可用模型：${active.label}（${active.sourceLabel}）。`
      : null;

  const speech = (text: string): React.JSX.Element => (
    <PetSpeechLine
      text={text}
      reveal={reveal && !reducedMotion}
      speed={speed}
      waiting={route === 'manual' && !wait.ready}
      tone={wait.tone === 'error' ? 'error' : 'info'}
    />
  );

  const errorNode =
    openError !== null ? (
      <p className="pet-status-strip" role="alert" data-tone="error">
        {openError}
      </p>
    ) : null;

  const footer = (items: React.JSX.Element): React.JSX.Element => (
    <div className="pet-onboard__footer">{items}</div>
  );

  const backButton = (): React.JSX.Element => (
    <button
      type="button"
      className="pet-btn pet-btn--ghost-icon"
      data-testid="first-run-model-back"
      aria-label={PET_COPY.firstRunModelBack}
      title={PET_COPY.firstRunModelBack}
      onClick={() => setRoute('choose')}
    >
      <OnboardingIcon name="back" />
    </button>
  );

  const manualButton = (): React.JSX.Element => (
    <button
      type="button"
      className="pet-btn pet-btn--ghost"
      data-testid="first-run-model-manual"
      onClick={openConsole}
    >
      <OnboardingIcon name="settings" size={14} />
      {PET_COPY.firstRunModelManual}
    </button>
  );

  if (route === 'magpie' && mode === 'local') {
    return (
      <section
        className="pet-first-run-model"
        data-testid="first-run-model"
        aria-label="模型网关"
        data-route={route}
        data-pet-surface
      >
        {speech(PET_COPY.firstRunModelMagpiePrompt)}
        <MagpieModelPicker
          key={companionTargetKey(companion.state) ?? companion.state?.connectionId ?? 'none'}
          companion={companion}
          onContinue={complete}
          {...(onGeometryChange === undefined ? {} : { onGeometryChange })}
        />
        {errorNode}
        {footer(
          <>
            {backButton()}
            {manualButton()}
          </>,
        )}
      </section>
    );
  }

  if (route === 'manual') {
    return (
      <section
        className="pet-first-run-model"
        data-testid="first-run-model"
        aria-label="模型网关"
        data-route={route}
        data-pet-surface
      >
        {speech(PET_COPY.firstRunModelWaitTitle)}
        <div
          className="pet-status-strip"
          data-testid="first-run-model-manual-wait"
          role="status"
          data-tone={wait.tone}
        >
          {wait.tone === 'ok' ? (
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
          ) : wait.tone === 'warn' ? (
            <span className="pet-status-strip__spinner" aria-hidden="true" />
          ) : null}
          <p>{wait.text}</p>
        </div>
        {errorNode}
        <div className="pet-onboard__action-row">
          <button
            type="button"
            className="pet-btn pet-btn--primary pet-onboard__submit"
            data-testid="first-run-model-manual-continue"
            aria-busy={busy}
            disabled={busy || !wait.ready}
            onClick={() => finish(verified ?? undefined)}
          >
            {PET_COPY.firstRunModelNext}
          </button>
        </div>
        {footer(
          <>
            {backButton()}
            <button
              type="button"
              className="pet-btn pet-btn--ghost"
              data-testid="first-run-model-reopen-console"
              onClick={openConsole}
            >
              <OnboardingIcon name="settings" size={14} />
              {PET_COPY.firstRunModelReopen}
            </button>
          </>,
        )}
      </section>
    );
  }

  return (
    <section
      className="pet-first-run-model"
      data-testid="first-run-model"
      aria-label="模型网关"
      data-route={route}
      data-pet-surface
    >
      {speech(PET_COPY.firstRunModelIntro)}
      {readyText !== null ? (
        <div className="pet-status-strip" role="status" data-tone="ok">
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
          <p>{readyText}</p>
        </div>
      ) : mode === 'remote' ? (
        <div className="pet-status-strip" role="status" data-tone="muted">
          <p>{PET_COPY.firstRunModelRemoteTitle}</p>
        </div>
      ) : null}
      <div className="pet-onboard__cards">
        {mode === 'local' && verified === null ? (
          <button
            type="button"
            className="pet-bubble__choice pet-choice-card"
            data-testid="first-run-model-magpie"
            aria-label={PET_COPY.firstRunModelMagpie}
            aria-describedby="pet-choice-magpie-hint"
            onClick={() => setRoute('magpie')}
          >
            <OnboardingIcon name="gateway" />
            <span className="pet-choice-card__text">
              <span className="pet-choice-card__title">
                {PET_COPY.firstRunModelMagpie}
                <span className="pet-choice-card__badge" aria-hidden="true">
                  {PET_COPY.firstRunRecommended}
                </span>
              </span>
              <span className="pet-choice-card__hint" id="pet-choice-magpie-hint">
                {PET_COPY.firstRunModelMagpieHint}
              </span>
            </span>
            <svg
              className="pet-choice-card__chevron"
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
              <path d="m6 4 4 4-4 4" />
            </svg>
          </button>
        ) : null}
        {mode === 'local' && verified === null ? (
          <button
            type="button"
            className="pet-bubble__choice pet-choice-card"
            data-testid="first-run-model-manual"
            aria-label={PET_COPY.firstRunModelManual}
            aria-describedby="pet-choice-manual-hint"
            onClick={openConsole}
          >
            <OnboardingIcon name="settings" />
            <span className="pet-choice-card__text">
              <span className="pet-choice-card__title">{PET_COPY.firstRunModelManual}</span>
              <span className="pet-choice-card__hint" id="pet-choice-manual-hint">
                {PET_COPY.firstRunModelManualHint}
              </span>
            </span>
            <svg
              className="pet-choice-card__chevron"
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
              <path d="m6 4 4 4-4 4" />
            </svg>
          </button>
        ) : null}
      </div>
      {errorNode}
      {verified !== null ? (
        <div className="pet-onboard__action-row">
          {mode === 'local' ? (
            <button
              type="button"
              className="pet-btn pet-btn--secondary"
              onClick={() => setRoute('magpie')}
            >
              更换模型
            </button>
          ) : null}
          <button
            type="button"
            className="pet-btn pet-btn--primary pet-onboard__submit"
            data-testid="first-run-model-continue"
            aria-busy={busy}
            disabled={busy}
            onClick={() => finish(verified)}
          >
            {PET_COPY.firstRunContinue}
          </button>
        </div>
      ) : mode === 'remote' ? (
        <div className="pet-onboard__action-row">
          <button
            type="button"
            className="pet-btn pet-btn--secondary"
            data-testid="first-run-model-manual"
            onClick={openConsole}
          >
            {PET_COPY.firstRunModelManual}
          </button>
          <button
            type="button"
            className="pet-btn pet-btn--primary pet-onboard__submit"
            data-testid="first-run-model-keep-remote"
            aria-busy={busy}
            disabled={busy}
            onClick={() => finish(undefined)}
          >
            {PET_COPY.firstRunModelKeepRemote}
          </button>
        </div>
      ) : null}
      {mode === 'local'
        ? footer(
            <button type="button" className="pet-btn pet-btn--ghost" onClick={switchRemote}>
              {PET_COPY.firstRunSwitchRemote}
            </button>,
          )
        : null}
    </section>
  );
}
