import type { PetState } from '@pet/contracts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { useBubblePresence, useRevealedText } from './use-bubble-motion.js';

export interface PetBubbleChoice {
  readonly key: string;
  readonly label: string;
  /** This option is being carried out right now. */
  readonly busy?: boolean;
  readonly disabled?: boolean;
  onActivate(): void;
}

export interface PetBubbleProps {
  state: PetState;
  variant?: 'message' | 'transcript';
  label?: string;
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

  if (!present) return null;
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
                    {label ? <span className="pet-transcript__label">{label}</span> : null}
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
            {closable ? (
              <button
                type="button"
                className="pet-popover__close"
                data-pet-hit
                aria-label="收起气泡"
                data-testid={
                  variant === 'transcript' ? 'pet-transcript-dismiss' : 'pet-bubble-dismiss'
                }
                onClick={dismiss}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                  <path d="m5 5 6 6m0-6-6 6" />
                </svg>
              </button>
            ) : null}
          </div>
        ) : null}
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
        {choicesError ? (
          <p className="pet-bubble__action-error" role="alert">
            {choicesError}
          </p>
        ) : null}
        {composer}
      </div>
    </div>
  );
}
