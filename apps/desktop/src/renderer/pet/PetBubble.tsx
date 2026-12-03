import type { PetState } from '@pet/contracts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { PetSpeechLine } from './PetSpeechLine.js';
import { OnboardingIcon } from './OnboardingIcon.js';
import { PET_COPY } from './copy.js';
import { useBubblePresence, useRevealedText } from './use-bubble-motion.js';

export interface PetBubbleChoice {
  readonly key: string;
  readonly label: string;
  /** 一行静默副说明：只有选择卡（`.pet-choice-card`）会显示它。 */
  readonly hint?: string;
  /** 浅蓝「推荐」微标；同一屏最多一处。 */
  readonly recommended?: boolean;
  /** This option is being carried out right now. */
  readonly busy?: boolean;
  readonly disabled?: boolean;
  onActivate(): void;
}

export interface PetBubbleProps {
  state: PetState;
  variant?: 'message' | 'transcript';
  /** 步骤/来源提示：独立一行，不参与正文揭示。 */
  label?: React.ReactNode;
  text?: string | null;
  composer?: React.ReactNode;
  action?: {
    label: string;
    opening: boolean;
    error: string | null;
    onActivate(): void;
  };
  /** Equal options under the line, such as the first-run deployment question. */
  choices?: readonly PetBubbleChoice[];
  /** Shown under `choices` when the last pick failed. */
  choicesError?: string | null;
  lifetimeMs?: number | null;
  reveal?: boolean;
  streaming?: boolean;
  speed?: number;
  reducedMotion?: boolean;
  register?: (element: HTMLDivElement | null) => void;
  /**
   * 每揭示一段就报一次已显示正文的 UTF-16 长度。
   *
   * 用 `.length` 而不是"第几个字"：剧本里的表情锚点就是按 UTF-16 偏移算的，
   * 两边同域，遇到 emoji 代理对也不会错位。
   */
  onRevealProgress?: (revealedUtf16Length: number) => void;
  onGeometryChange?(): void;
  onDismiss?(): void;
  /** False for a required prompt: no close control, and Escape does not hide it. */
  closable?: boolean;
  onExit?(): void;
  /** 首次引导态：集成头部 + 4 段进度轨 + 无缩进的说话行。 */
  onboarding?: boolean;
  /** 当前第几步（1 起）；缺省时按 1 处理。 */
  stepIndex?: number;
  stepTotal?: number;
  /** 正在等异步结果：声点继续呼吸，避免像卡住。 */
  waiting?: boolean;
  /** 阶段/子路由标识：变化时重放一次 `.pet-onboard__body` 的轻落入。 */
  stageKey?: string;
}

/** Content only comes from a host event; an idle pet has no fallback sentence. */
export function PetBubble({
  state,
  variant = 'message',
  label,
  text,
  composer,
  action,
  choices,
  choicesError = null,
  lifetimeMs = 7000,
  reveal = false,
  streaming = false,
  speed = 100,
  reducedMotion = false,
  register,
  onRevealProgress,
  onGeometryChange,
  onDismiss,
  closable = true,
  onExit,
  onboarding = false,
  stepIndex = 1,
  stepTotal = 4,
  waiting = false,
  stageKey,
}: PetBubbleProps): React.JSX.Element | null {
  const [dismissed, setDismissed] = useState(false);
  const lineRef = useRef<HTMLParagraphElement | null>(null);
  const followTail = useRef(true);
  useLayoutEffect(() => {
    if (variant === 'transcript' && followTail.current && lineRef.current)
      lineRef.current.scrollTop = lineRef.current.scrollHeight;
  }, [text, variant]);
  const [expired, setExpired] = useState(false);
  const shown = useRevealedText(
    text ?? '',
    reveal && !reducedMotion,
    speed,
    !dismissed && !expired,
  );
  const typing = shown !== (text ?? '');
  const { present, closing } = useBubblePresence(
    !dismissed && !expired && Boolean(text || composer),
    reducedMotion,
  );

  useEffect(() => {
    setExpired(false);
    if (typing || streaming || lifetimeMs === null) return;
    const timer = setTimeout(() => setExpired(true), lifetimeMs);
    return () => clearTimeout(timer);
  }, [text, lifetimeMs, typing, streaming]);
  useEffect(() => onGeometryChange?.(), [closing, present, onGeometryChange, choicesError]);
  useEffect(() => {
    onRevealProgress?.(shown.length);
  }, [shown, onRevealProgress]);
  useEffect(() => {
    if (!present && (dismissed || expired)) onExit?.();
  }, [dismissed, expired, onExit, present]);

  const dismiss = (): void => {
    setDismissed(true);
    onDismiss?.();
  };

  const choiceList: readonly PetBubbleChoice[] = choices ?? [];
  const closeButton = closable ? (
    <button
      type="button"
      className="pet-popover__close"
      data-pet-hit
      aria-label="收起气泡"
      title="收起气泡"
      data-testid={variant === 'transcript' ? 'pet-transcript-dismiss' : 'pet-bubble-dismiss'}
      onClick={dismiss}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path d="m5 5 6 6m0-6-6 6" />
      </svg>
    </button>
  ) : null;

  /**
   * 引导态的选择控件：带副说明的是整行选择卡，否则按主/次按钮分层。
   * 一律保留 `pet-bubble__choice` 类名与可访问名称，既有选择器与自动化不变。
   */
  const choiceButton = (choice: PetBubbleChoice, index: number): React.JSX.Element => {
    const card = choice.hint !== undefined;
    const classes = ['pet-bubble__choice'];
    if (card) classes.push('pet-choice-card');
    else
      classes.push(
        'pet-btn',
        choiceList.length === 1 || index === 0 ? 'pet-btn--primary' : 'pet-btn--secondary',
      );
    const hintId = card ? `pet-choice-${choice.key}-hint` : undefined;
    return (
      <button
        key={choice.key}
        type="button"
        className={classes.join(' ')}
        aria-label={onboarding ? choice.label : undefined}
        aria-describedby={hintId}
        aria-busy={choice.busy === true}
        aria-disabled={choice.disabled === true}
        data-recommended={choice.recommended === true ? 'true' : undefined}
        data-pet-hit
        onClick={() => {
          if (choice.disabled !== true) choice.onActivate();
        }}
      >
        {card ? (
          <>
            {choice.key === 'local' || choice.key === 'remote' ? (
              <OnboardingIcon name={choice.key} />
            ) : null}
            <span className="pet-choice-card__text">
              <span className="pet-choice-card__title">
                {choice.label}
                {choice.recommended === true ? (
                  <span className="pet-choice-card__badge" aria-hidden="true">
                    {PET_COPY.firstRunRecommended}
                  </span>
                ) : null}
              </span>
              <span className="pet-choice-card__hint" id={hintId}>
                {choice.hint}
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
          </>
        ) : (
          choice.label
        )}
      </button>
    );
  };

  const choicesErrorNode =
    choicesError !== null && choicesError !== '' ? (
      <p className="pet-bubble__action-error" role="alert">
        {choicesError}
      </p>
    ) : null;

  if (!present) return null;

  if (onboarding) {
    const total = Math.max(1, stepTotal);
    const current = Math.min(Math.max(stepIndex, 1), total);
    // 表单与选择同时存在（远端表单 + 改用本地）：表单在前，退路收进发丝页脚。
    const footerChoices = Boolean(composer) && choiceList.length > 0;
    const segments = Array.from({ length: total }, (_, index) => {
      const position = index + 1;
      return position < current ? 'done' : position === current ? 'current' : 'todo';
    });
    return (
      <div
        className="pet-bubble-wrap"
        data-closing={closing}
        data-onboarding="true"
        inert={closing}
        aria-hidden={closing}
      >
        <div
          ref={register}
          className={`pet-bubble pet-bubble--${state} pet-popover`}
          data-compose={composer ? 'true' : 'false'}
          data-testid={variant === 'transcript' ? 'pet-transcript' : 'pet-bubble'}
          data-variant={variant}
          data-onboarding="true"
          data-pet-surface
          onKeyDown={
            action !== undefined || choiceList.length > 0 || Boolean(composer)
              ? (event) => {
                  if (event.key !== 'Escape' || !closable) return;
                  event.stopPropagation();
                  dismiss();
                }
              : undefined
          }
        >
          <div className="pet-onboard__head">
            <div className="pet-onboard__header">
              <p className="pet-onboard__step-label">{label}</p>
              {closeButton}
            </div>
            <div className="pet-onboard__rail" aria-hidden="true">
              {segments.map((stateOf, index) => (
                <span key={index} className="pet-onboard__rail-seg" data-state={stateOf} />
              ))}
            </div>
          </div>
          {text ? (
            <PetSpeechLine
              text={text}
              reveal={reveal && !reducedMotion}
              speed={speed}
              waiting={waiting}
              tone={state === 'error' ? 'error' : 'info'}
              {...(onRevealProgress === undefined ? {} : { onRevealProgress })}
            />
          ) : null}
          <div className="pet-onboard__body" key={stageKey ?? 'stage'}>
            {footerChoices ? null : choiceList.length > 0 ? (
              <div
                className={
                  choiceList.some((c) => c.hint !== undefined)
                    ? 'pet-onboard__cards'
                    : 'pet-onboard__action-row'
                }
              >
                {choiceList.map(choiceButton)}
              </div>
            ) : null}
            {choicesErrorNode}
            {composer}
          </div>
          {footerChoices ? (
            <div className="pet-onboard__footer">
              {choiceList.map((choice) => (
                <button
                  key={choice.key}
                  type="button"
                  className="pet-bubble__choice pet-btn pet-btn--ghost"
                  aria-busy={choice.busy === true}
                  aria-disabled={choice.disabled === true}
                  data-pet-hit
                  onClick={() => {
                    if (choice.disabled !== true) choice.onActivate();
                  }}
                >
                  {choice.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="pet-bubble-wrap" data-closing={closing} inert={closing} aria-hidden={closing}>
      <div
        ref={register}
        className={`pet-bubble pet-bubble--${state} pet-popover`}
        data-compose={composer ? 'true' : 'false'}
        data-testid={variant === 'transcript' ? 'pet-transcript' : 'pet-bubble'}
        data-variant={variant}
        data-pet-surface
        onKeyDown={
          action !== undefined || choiceList.length > 0 || Boolean(composer)
            ? (event) => {
                if (event.key !== 'Escape' || !closable) return;
                event.stopPropagation();
                dismiss();
              }
            : undefined
        }
      >
        {label !== undefined && label !== null ? (
          <p className="pet-transcript__label">{label}</p>
        ) : null}
        {text ? (
          <div className="pet-bubble__header">
            <p
              ref={lineRef}
              onScroll={() => {
                const line = lineRef.current;
                if (line && variant === 'transcript')
                  followTail.current = line.scrollHeight - line.scrollTop - line.clientHeight < 12;
              }}
              className="pet-bubble__line"
            >
              <span className="pet-bubble__dot" aria-hidden="true" />
              <span className="pet-bubble__text">
                <span
                  role="status"
                  aria-live="polite"
                  aria-atomic="true"
                  aria-busy={typing || streaming}
                  aria-label={text}
                >
                  <span aria-hidden="true">
                    {shown}
                    {typing ? <span className="pet-bubble__caret" /> : null}
                  </span>
                </span>
                {action ? (
                  <>
                    {' '}
                    <button
                      type="button"
                      className="pet-bubble__action"
                      aria-busy={action.opening}
                      aria-disabled={action.opening}
                      data-pet-hit
                      onClick={action.onActivate}
                    >
                      {action.label}
                    </button>
                  </>
                ) : null}
              </span>
            </p>
            {action?.error ? (
              <p className="pet-bubble__action-error" role="alert">
                {action.error}
              </p>
            ) : null}
            {closeButton}
          </div>
        ) : (
          closeButton
        )}
        {choiceList.length > 0 ? (
          <div className="pet-bubble__choices">
            {choiceList.map((choice) => (
              <button
                key={choice.key}
                type="button"
                className="pet-bubble__choice"
                aria-busy={choice.busy === true}
                aria-disabled={choice.disabled === true}
                data-pet-hit
                onClick={() => {
                  if (choice.disabled !== true) choice.onActivate();
                }}
              >
                {choice.label}
              </button>
            ))}
          </div>
        ) : null}
        {choicesErrorNode}
        {composer}
      </div>
    </div>
  );
}
