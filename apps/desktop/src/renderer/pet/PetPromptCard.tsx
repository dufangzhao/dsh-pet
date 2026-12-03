import type { AgentInteractivePrompt } from '@pet/contracts';
import { useEffect, useRef, useState } from 'react';

import { isSubmitEnter } from './compose-rules.js';
import { secondsLeft } from './countdown.js';
import { basenameOf } from './first-run.js';

export interface PetPromptCardProps {
  readonly prompt: AgentInteractivePrompt;
  readonly now: number;
  readonly live: boolean;
  readonly submitting: boolean;
  readonly error: string | null;
  /** 柔和提示：例如系统对话框被取消，不是错误。 */
  readonly note?: string | null;
  /** 远端 Agent 的工作区在服务端，本机目录选择器没有意义。 */
  readonly remote: boolean;
  /** 当前工作区路径，仅用于「当前：<目录名>」对照。 */
  readonly currentWorkspace?: string | null;
  readonly onAnswer: (input: {
    answer?: string;
    selectedOption?: string;
    cancelled?: boolean;
  }) => void;
  readonly onPickWorkspace: () => void;
  readonly onGeometryChange?: () => void;
  readonly register?: (element: HTMLDivElement | null) => void;
}

/** 目录名：只用最后一段，不把整条 Windows 路径挤进窄卡片。 */
export { basenameOf };

/**
 * 单步澄清 / 换工作区卡片：`closable` 恒为 false，必须答复或显式取消。
 */
export function PetPromptCard({
  prompt,
  now,
  live,
  submitting,
  error,
  note = null,
  remote,
  currentWorkspace = null,
  onAnswer,
  onPickWorkspace,
  onGeometryChange,
  register,
}: PetPromptCardProps): React.JSX.Element {
  const card = useRef<HTMLDivElement | null>(null);
  const [answer, setAnswer] = useState('');
  const [expanded, setExpanded] = useState(false);
  const options = prompt.kind === 'ask-user' ? (prompt.options ?? []) : [];
  const visibleOptions = expanded ? options : options.slice(0, 4);
  const showInput =
    prompt.kind === 'ask-user' && (prompt.allowFreeText !== false || options.length === 0);
  const remaining = secondsLeft(prompt.expiresAt, now);
  // 倒计时归零就当场收手：服务端迟早会判超时，界面不该还让人点一个必然失败的答复。
  // 时间只认传进来的那一拍（App 的 useNow），卡片自己不读系统时钟，静态渲染才不会漂。
  const expired = remaining <= 0 || now >= prompt.expiresAt;
  const blocked = !live || submitting || expired;

  useEffect(() => {
    if (document.hasFocus()) card.current?.focus();
  }, []);

  useEffect(() => {
    onGeometryChange?.();
  }, [answer, error, expired, expanded, onGeometryChange]);

  const submitAnswer = (): void => {
    if (blocked || answer.trim() === '') return;
    onAnswer({ answer: answer.trim() });
  };

  return (
    <div
      ref={(element) => {
        card.current = element;
        register?.(element);
      }}
      className="pet-prompt pet-popover"
      data-testid="pet-prompt-card"
      data-kind={prompt.kind}
      data-pet-surface
      data-pet-hit
      role="region"
      aria-label={prompt.kind === 'workspace-pick' ? '更换工作区' : '需要确认'}
      tabIndex={-1}
      onKeyDown={(event) => {
        // 卡片不能靠 Escape 消失：这一步必须由用户给出答复或显式取消。
        if (event.key === 'Escape') event.stopPropagation();
      }}
    >
      <div className="pet-prompt__head">
        <span className="pet-prompt__label">
          {prompt.kind === 'workspace-pick' ? '更换工作区' : '需要确认'}
        </span>
        <span className="pet-prompt__countdown" aria-label={`剩余 ${remaining} 秒`}>
          {remaining}s
        </span>
      </div>
      <p className="pet-prompt__question">{prompt.question}</p>
      {prompt.kind === 'workspace-pick' ? (
        <>
          <p className="pet-prompt__path">
            {`当前：${currentWorkspace === null ? '尚未选择工作区' : basenameOf(currentWorkspace)}`}
          </p>
          {prompt.suggestedPath ? (
            <p
              className="pet-prompt__path pet-prompt__path--suggested"
              title={prompt.suggestedPath}
            >
              {`建议参考：${prompt.suggestedPath}`}
            </p>
          ) : null}
          {remote ? (
            <p className="pet-prompt__note" role="status">
              远端模式不支持绑定本机目录，工作区由服务端管理。
            </p>
          ) : null}
          <div className="pet-prompt__actions">
            <button
              type="button"
              className="pet-prompt__primary"
              data-testid="pet-prompt-workspace-pick"
              disabled={blocked || remote}
              title={remote ? '远端模式不支持绑定本机目录' : '打开系统目录选择器'}
              onClick={onPickWorkspace}
            >
              选择文件夹
            </button>
            <button
              type="button"
              className="pet-prompt__button"
              data-testid="pet-prompt-workspace-cancel"
              disabled={blocked}
              onClick={() => onAnswer({ cancelled: true })}
            >
              {remote ? '知道了' : '取消'}
            </button>
          </div>
        </>
      ) : (
        <>
          {options.length > 0 ? (
            <div className="pet-prompt__choices">
              {visibleOptions.map((option, index) => (
                <button
                  key={option}
                  type="button"
                  className="pet-prompt__choice"
                  data-testid={`pet-prompt-option-${index}`}
                  disabled={blocked}
                  onClick={() => onAnswer({ selectedOption: option })}
                >
                  {option}
                </button>
              ))}
              {options.length > 4 ? (
                <button
                  type="button"
                  className="pet-prompt__button"
                  disabled={blocked}
                  aria-expanded={expanded}
                  data-testid="pet-prompt-options-expand"
                  onClick={() => setExpanded(!expanded)}
                >
                  {expanded ? '收起选项' : `展开其余 ${options.length - 4} 个选项`}
                </button>
              ) : null}
            </div>
          ) : null}
          {showInput ? (
            <div className="pet-prompt__form">
              <input
                className="pet-prompt__input"
                data-testid="pet-prompt-input"
                type="text"
                maxLength={500}
                value={answer}
                placeholder="输入简短答复…"
                aria-label="答复"
                disabled={blocked}
                onChange={(event) => setAnswer(event.target.value)}
                onKeyDown={(event) => {
                  if (!isSubmitEnter(event.nativeEvent)) return;
                  event.preventDefault();
                  submitAnswer();
                }}
              />
              <button
                type="button"
                className="pet-prompt__primary"
                data-testid="pet-prompt-submit"
                disabled={blocked || answer.trim() === ''}
                onClick={submitAnswer}
              >
                提交
              </button>
            </div>
          ) : null}
          <div className="pet-prompt__actions">
            <button
              type="button"
              className="pet-prompt__button"
              data-testid="pet-prompt-cancel"
              disabled={blocked}
              onClick={() => onAnswer({ cancelled: true })}
            >
              跳过 / 取消
            </button>
          </div>
        </>
      )}
      {expired ? (
        <p className="pet-prompt__note" role="status" data-testid="pet-prompt-expired">
          已超时，等待服务确认。
        </p>
      ) : null}
      {note !== null ? (
        <p className="pet-prompt__note" role="status">
          {note}
        </p>
      ) : null}
      {error !== null ? (
        <p className="pet-prompt__error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
