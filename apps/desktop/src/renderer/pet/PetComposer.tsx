import { errorMessage, type AgentSkillCatalogEntry } from '@pet/contracts';
import { useCallback, useEffect, useId, useRef, useState } from 'react';

import type { VoiceController, VoicePhase } from '@pet/text-client/voice-input-ui';

import { sizeLabel } from '../shared/companion-state.js';
import {
  filterSkills,
  skillPickerKeyAction,
  skillPrefixQuery,
  skillSendPlan,
} from '../shared/skill-filter.js';
import type { AttachmentsView } from '../shared/use-attachments.js';
import {
  canSubmitDraft,
  composerKeyPriority,
  draftAfterSubmit,
  isSubmitEnter,
} from './compose-rules.js';
import { PET_COPY } from './copy.js';
import { PetSkillPicker, skillOptionId } from './PetSkillPicker.js';

export interface PetComposerProps {
  canSend: boolean;
  sending: boolean;
  /** 受理才清草稿；`context` 只在真的有附件/技能时出现。 */
  onSend(
    text: string,
    context?: { materialIds?: readonly string[]; skillHint?: string },
  ): Promise<boolean>;
  blockedReason?: string | null;
  disconnected?: boolean;
  /**
   * 系统文件选择框的开合。
   *
   * 文件框会让桌宠窗口短暂失焦：父级据此区分「用户点了别处」与「只是在选文件」，
   * 前者要收起输入框，后者不能。
   */
  onFilePickerStateChange?(open: boolean): void;
  voice?: VoiceController | null;
  skills?: readonly AgentSkillCatalogEntry[] | undefined;
  attachments?: AttachmentsView | null;
  /** 已选技能 chip；由父级持有，输入 `/name` 或浮层选中时写回。 */
  skillHint?: string | null;
  onSkillChange?(name: string | null): void;
  /** 初始草稿：只在挂载时使用，之后由用户输入接管（也便于直接渲染带 `/` 的状态）。 */
  initialDraft?: string;
}

/** 只需要这两个方法：测试里不必造一个真的 `<input type="file">`。 */
export interface FilePickerElement {
  addEventListener(type: 'cancel', listener: () => void): void;
  removeEventListener(type: 'cancel', listener: () => void): void;
}

/** 用户在系统文件框里按取消：什么都没有选，但「文件框已关」这件事必须释放。 */
export function watchFilePickerCancel(element: FilePickerElement, release: () => void): () => void {
  element.addEventListener('cancel', release);
  return () => element.removeEventListener('cancel', release);
}

/** 录音开关的图形：待机是麦克风，录音中是停止方块。 */
function VoiceGlyph({ recording }: { recording: boolean }): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {recording ? (
        <rect x="6" y="6" width="12" height="12" rx="2" />
      ) : (
        <>
          <rect x="9" y="2.5" width="6" height="11" rx="3" />
          <path d="M5.5 11a6.5 6.5 0 0 0 13 0" />
          <path d="M12 17.5V21" />
        </>
      )}
    </svg>
  );
}

function VoiceActionGlyph({
  name,
}: {
  name: 'x' | 'stop' | 'refresh' | 'send';
}): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {name === 'x' ? <path d="m6 6 12 12M18 6 6 18" /> : null}
      {name === 'stop' ? <rect x="6" y="6" width="12" height="12" rx="2" /> : null}
      {name === 'refresh' ? (
        <>
          <path d="M3 12a9 9 0 0 1 15.5-6.3" />
          <path d="M21 3v6h-6" />
          <path d="M21 12a9 9 0 0 1-15.5 6.3" />
          <path d="M3 21v-6h6" />
        </>
      ) : null}
      {name === 'send' ? (
        <>
          <path d="M19 5v6a4 4 0 0 1-4 4H5" />
          <path d="m9 11-4 4 4 4" />
        </>
      ) : null}
    </svg>
  );
}

/** 忙碌阶段的短句：只说真实发生的事，不再补提示或原因小字。 */
function voicePhaseText(phase: VoicePhase): string {
  switch (phase) {
    case 'arming':
      return '正在准备麦克风…';
    case 'recording':
      return '正在录音';
    case 'finishing':
      return '正在结束录音…';
    case 'transcribing':
      return '正在转写…';
    case 'submitting':
      return '正在发送…';
    case 'retiring':
      return '正在释放麦克风…';
    default:
      return '';
  }
}

/** 录音中按这次采集的模式精确标注结束动作：录完直接发送还是先预览。 */
function voiceFinishLabel(mode: VoiceController['mode']): string {
  return mode === 'send' ? '结束并发送' : '结束并预览';
}

/**
 * 空闲态的麦克风说明：模式与 20 秒上限必须在点击前就能读到。
 *
 * 直接发送模式下「结束或到 20 秒就自动发送」是用户要承担的后果，
 * 不能只写「语音输入」；不可用时则如实给出 rules.reason。
 */
function voiceToggleLabel(voice: VoiceController): string {
  if (!voice.rules.ok) return voice.rules.reason ?? '语音输入不可用';
  const detail = voice.hint.trim();
  const mode = voice.mode === 'send' ? '录完直接发送' : '录完先预览';
  return detail === '' ? `语音输入（${mode}）` : `语音输入（${mode}，${detail}）`;
}

/**
 * 输入行上方的活动语音条：只在采集真的存在时出现。
 *
 * 动作全部是自明性图标按钮，名称由 aria-label/title 承担；空闲时整块不渲染，
 * 输入行只多一颗麦克风，不留任何小字。
 */
function PetVoiceBar({
  voice,
  dismissedError,
  onDismissError,
}: {
  voice: VoiceController;
  dismissedError: VoiceController['state'] | null;
  onDismissError: (state: VoiceController['state']) => void;
}): React.JSX.Element | null {
  const { state, level } = voice;
  if (state.phase === 'idle') return null;

  const cancel = (
    <button
      type="button"
      className="pet-composer__voice-action"
      data-testid="pet-voice-cancel"
      aria-label="取消这次语音输入"
      title="取消这次语音输入"
      onClick={voice.cancel}
    >
      <VoiceActionGlyph name="x" />
    </button>
  );

  if (state.phase === 'review') {
    return (
      <div
        className="pet-composer__voice-bar"
        data-testid="pet-composer-voice-bar"
        data-phase="review"
      >
        <textarea
          className="pet-composer__voice-preview"
          rows={2}
          maxLength={8000}
          value={state.preview ?? ''}
          aria-label="识别结果"
          placeholder="识别结果可以直接改，改完再发送"
          data-testid="pet-voice-preview"
          onChange={(event) => voice.edit(event.target.value)}
        />
        {state.notice === null ? null : (
          <p className="pet-composer__voice-note" role="status">
            {state.notice}
          </p>
        )}
        <div className="pet-composer__voice-row">
          <button
            type="button"
            className="pet-composer__voice-action"
            data-primary="true"
            data-testid="pet-voice-send"
            aria-label={state.submitting === null ? '发送识别结果' : '重试发送'}
            title={state.submitting === null ? '发送识别结果' : '重试发送'}
            onClick={voice.send}
          >
            <VoiceActionGlyph name="send" />
          </button>
          <button
            type="button"
            className="pet-composer__voice-action"
            data-testid="pet-voice-discard"
            aria-label="放弃识别结果"
            title="放弃识别结果"
            onClick={voice.cancel}
          >
            <VoiceActionGlyph name="x" />
          </button>
        </div>
      </div>
    );
  }

  if (state.phase === 'error') {
    // 释放没有确认是安全阻断：这条提示就是唯一的原因，收掉它只剩一个按不动的麦克风。
    const dismissible = state.release !== 'failed';
    if (dismissible && dismissedError === state) return null;
    return (
      <div
        className="pet-composer__voice-bar"
        data-testid="pet-composer-voice-bar"
        data-phase="error"
      >
        <div className="pet-composer__voice-row">
          <p className="pet-composer__voice-error" role="alert" data-testid="pet-voice-error">
            {state.notice ??
              (state.error === null ? '语音输入出错了。' : errorMessage(state.error))}
          </p>
          {dismissible ? (
            // 只收起提示，绝不调用 voice.cancel：那会把释放状态重置成已结算。
            <button
              type="button"
              className="pet-composer__voice-action"
              data-testid="pet-voice-cancel"
              aria-label="关闭语音提示"
              title="关闭语音提示"
              onClick={() => onDismissError(state)}
            >
              <VoiceActionGlyph name="x" />
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  const recording = state.phase === 'recording';
  const cancellable =
    state.phase === 'arming' ||
    state.phase === 'recording' ||
    state.phase === 'finishing' ||
    state.phase === 'transcribing';
  const finishLabel = voiceFinishLabel(voice.mode);

  return (
    <div
      className="pet-composer__voice-bar"
      data-testid="pet-composer-voice-bar"
      data-phase={state.phase}
    >
      <div className="pet-composer__voice-row">
        <span className="pet-composer__voice-state" data-testid="pet-voice-state" role="status">
          {recording ? voicePhaseText('recording') : (state.notice ?? voicePhaseText(state.phase))}
        </span>
        {recording ? (
          <button
            type="button"
            className="pet-composer__voice-action"
            data-primary="true"
            data-testid="pet-voice-finish"
            aria-label={finishLabel}
            title={finishLabel}
            onClick={voice.finish}
          >
            <VoiceActionGlyph name="stop" />
          </button>
        ) : null}
        {cancellable ? cancel : null}
        {state.phase === 'transcribing' && state.notice !== null ? (
          <button
            type="button"
            className="pet-composer__voice-action"
            data-testid="pet-voice-recover"
            aria-label="重新读取转写结果"
            title="重新读取转写结果"
            onClick={voice.recover}
          >
            <VoiceActionGlyph name="refresh" />
          </button>
        ) : null}
      </div>
      {recording ? (
        <div
          className="pet-composer__voice-level"
          role="progressbar"
          aria-label="输入音量"
          aria-valuenow={Math.round(Math.min(1, level) * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
          data-testid="pet-voice-level"
        >
          <i style={{ width: `${Math.round(Math.min(1, level) * 100)}%` }} />
        </div>
      ) : null}
    </div>
  );
}

export function PetComposer({
  canSend,
  sending,
  onSend,
  blockedReason = null,
  disconnected = false,
  onFilePickerStateChange,
  voice = null,
  skills,
  attachments = null,
  skillHint = null,
  onSkillChange,
  initialDraft = '',
}: PetComposerProps): React.JSX.Element {
  const [text, setText] = useState(initialDraft);
  const [activeSkill, setActiveSkill] = useState(0);
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);
  const [dismissedError, setDismissedError] = useState<VoiceController['state'] | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const inputId = useId();
  const listId = `${inputId}-skills`;
  const fileId = `${inputId}-files`;
  const reason = canSend ? null : blockedReason;
  const reasonId = `${inputId}-reason`;
  const input = useRef<HTMLTextAreaElement | null>(null);
  const files = useRef<HTMLInputElement | null>(null);
  const inFlight = useRef(false);
  const composing = useRef(false);
  /** 点击 `+` 之后到文件框关闭之前为 true；父级据此不把这次失焦当「点了别处」。 */
  const filePickerOpen = useRef(false);
  const filePickerNotice = useRef(onFilePickerStateChange);
  filePickerNotice.current = onFilePickerStateChange;
  const notifyFilePicker = useCallback((open: boolean): void => {
    if (filePickerOpen.current === open) return;
    filePickerOpen.current = open;
    filePickerNotice.current?.(open);
  }, []);

  const prefix = skillPrefixQuery(text);
  const candidates = prefix !== null && skills !== undefined ? filterSkills(skills, prefix) : [];
  const pickerOpen = prefix !== null && skills !== undefined && dismissedFor !== text;
  const activeIndex = candidates.length === 0 ? 0 : Math.min(activeSkill, candidates.length - 1);
  const ready = attachments?.items.filter((item) => item.status === 'ready') ?? [];
  const attachmentBlocked = attachments?.blocked === true;
  // 服务的消息正文必须含非空白字符：附件只能随一句话一起发，不能单独发。
  const canSubmit = canSubmitDraft(text, { canSend, sending }) && !attachmentBlocked;

  useEffect(() => {
    input.current?.focus();
  }, []);

  /**
   * 文件框的兜底释放：`change`/`cancel` 是直接信号，窗口重新拿到焦点是旁证。
   *
   * 关闭顺序各平台不同，焦点回来时等一拍，让真正的文件先交付完再复位标记。
   */
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const release = (): void => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        notifyFilePicker(false);
      }, 120);
    };
    const element = files.current;
    // 用户按取消时 `change` 不会来：原生 cancel 是这条路径的唯一直接信号。
    const stopCancel =
      element === null ? null : watchFilePickerCancel(element, () => notifyFilePicker(false));
    window.addEventListener('focus', release);
    return () => {
      window.removeEventListener('focus', release);
      if (timer !== null) clearTimeout(timer);
      stopCancel?.();
    };
  }, [notifyFilePicker]);

  useEffect(() => {
    setActiveSkill(0);
  }, [prefix]);

  const addFiles = (picked: readonly File[]): void => {
    if (attachments === null || picked.length === 0) return;
    attachments.add(picked);
  };

  const chooseSkill = (name: string): void => {
    onSkillChange?.(name);
    setText('');
    setDismissedFor(null);
    input.current?.focus();
  };

  const submit = async (): Promise<void> => {
    if (!canSubmit || inFlight.current) return;
    inFlight.current = true;
    try {
      const plan = skillSendPlan(text, skills ?? []);
      const hint = skillHint ?? plan.skillHint;
      const materialIds = ready
        .map((item) => item.materialId)
        .filter((id): id is string => id !== null);
      const context = {
        ...(materialIds.length === 0 ? {} : { materialIds }),
        ...(hint === null || hint === undefined ? {} : { skillHint: hint }),
      };
      const accepted = await onSend(
        plan.text,
        Object.keys(context).length === 0 ? undefined : context,
      );
      if (accepted) {
        setText('');
        attachments?.clear();
        onSkillChange?.(null);
      } else {
        setText((draft) => draftAfterSubmit(draft, false));
      }
    } finally {
      inFlight.current = false;
      input.current?.focus();
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    // 输入法组词与 Shift+Enter 换行都比技能浮层优先：这两下从来不是「选中技能」。
    const { isComposing, keyCode, shiftKey } = event.nativeEvent;
    if (
      composerKeyPriority({ isComposing: composing.current || isComposing, keyCode, shiftKey }) !==
      'other'
    )
      return;
    if (pickerOpen) {
      const action = skillPickerKeyAction(event, candidates.length, activeIndex);
      if (action !== null) {
        // 浮层只收自己的键：Escape 绝不能顺带把输入框关掉。
        event.nativeEvent.stopPropagation();
        if (action.type === 'dismiss') {
          event.preventDefault();
          setDismissedFor(text);
          return;
        }
        event.preventDefault();
        if (action.type === 'move') {
          setActiveSkill(action.index);
          return;
        }
        const chosen = candidates[action.index];
        if (chosen !== undefined) chooseSkill(chosen.name);
        return;
      }
    }
    if (!isSubmitEnter(event.nativeEvent)) return;
    event.preventDefault();
    void submit();
  };

  const items = attachments?.items ?? [];
  const voicePhase = voice?.state.phase ?? 'idle';
  const voiceRecording = voicePhase === 'recording';
  const voiceBusy =
    voicePhase === 'arming' ||
    voicePhase === 'finishing' ||
    voicePhase === 'transcribing' ||
    voicePhase === 'submitting' ||
    voicePhase === 'retiring';
  // 纯图标按钮没有可见文字：模式与后果只能靠 aria-label/title 在点击前说清。
  const voiceToggleText =
    voice === null
      ? ''
      : voiceRecording
        ? voiceFinishLabel(voice.mode)
        : voiceBusy
          ? voicePhaseText(voicePhase)
          : voiceToggleLabel(voice);

  return (
    <section
      className="pet-composer"
      data-testid="pet-composer"
      data-pet-surface
      data-drop-active={dropActive ? 'true' : 'false'}
      onDragOver={(event) => {
        if (attachments === null) return;
        event.preventDefault();
        setDropActive(true);
      }}
      onDragLeave={() => setDropActive(false)}
      onDrop={(event) => {
        if (attachments === null) return;
        event.preventDefault();
        setDropActive(false);
        addFiles(Array.from(event.dataTransfer.files));
      }}
    >
      {reason !== null ? (
        <div className="pet-composer__tooltip" id={reasonId} role="tooltip">
          {reason}
        </div>
      ) : null}
      {dropActive ? <p className="pet-composer__drop">松手添加附件</p> : null}
      {attachments?.warning != null ? (
        <p
          className="pet-composer__warning"
          data-testid="pet-composer-image-unsupported"
          role="status"
        >
          {attachments.warning}
        </p>
      ) : null}
      {attachments?.alerts != null ? (
        <p className="pet-composer__alert" data-testid="pet-attachment-alert" role="alert">
          {attachments.alerts}
        </p>
      ) : null}
      {pickerOpen ? (
        <PetSkillPicker
          id={listId}
          skills={candidates}
          activeIndex={activeIndex}
          onSelect={chooseSkill}
          onActiveChange={setActiveSkill}
        />
      ) : null}
      {items.length > 0 || skillHint !== null ? (
        <div className="pet-composer__chips">
          {skillHint !== null ? (
            <span className="pet-composer__chip" data-testid="pet-composer-skill-chip">
              <code className="pet-composer__chip-name">{`/${skillHint}`}</code>
              <button
                type="button"
                className="pet-composer__chip-remove"
                aria-label={`移除技能 ${skillHint}`}
                title={`移除技能 ${skillHint}`}
                onClick={() => onSkillChange?.(null)}
              >
                ×
              </button>
            </span>
          ) : null}
          {items.map((item) => (
            <span
              key={item.id}
              className="pet-composer__chip"
              data-status={item.status}
              data-testid={`pet-attachment-chip-${item.id}`}
              title={item.error ?? item.name}
            >
              {item.previewUrl !== null ? (
                <img className="pet-composer__thumb" src={item.previewUrl} alt="" />
              ) : (
                <span className="pet-composer__file-icon" aria-hidden="true">
                  ▤
                </span>
              )}
              <span className="pet-composer__chip-text">
                <span className="pet-composer__chip-name">{item.name}</span>
                <span className="pet-composer__chip-meta">
                  {item.status === 'uploading'
                    ? '上传中…'
                    : item.status === 'failed'
                      ? '上传失败'
                      : sizeLabel(item.sizeBytes)}
                </span>
              </span>
              {item.status === 'failed' ? (
                <button
                  type="button"
                  className="pet-composer__chip-action"
                  data-testid={`pet-attachment-retry-${item.id}`}
                  aria-label="重试上传"
                  title="重试上传"
                  onClick={() => attachments?.retry(item.id)}
                >
                  <VoiceActionGlyph name="refresh" />
                </button>
              ) : null}
              <button
                type="button"
                className="pet-composer__chip-remove"
                data-testid={`pet-attachment-remove-${item.id}`}
                aria-label={`移除 ${item.name}`}
                title={`移除 ${item.name}`}
                onClick={() => attachments?.remove(item.id)}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      ) : null}
      {voice === null ? null : (
        <PetVoiceBar
          voice={voice}
          dismissedError={dismissedError}
          onDismissError={setDismissedError}
        />
      )}
      <div className="pet-bubble__compose">
        <button
          type="button"
          className="pet-composer__attach"
          data-testid="pet-composer-attach"
          aria-label="添加图片或文件"
          title="添加图片或文件（也可直接拖入或粘贴图片）"
          disabled={attachments === null || sending}
          onClick={() => {
            notifyFilePicker(true);
            files.current?.click();
          }}
        >
          <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
            <path d="M10 4v12M4 10h12" />
          </svg>
        </button>
        <input
          ref={files}
          id={fileId}
          className="pet-composer__files"
          type="file"
          multiple
          hidden
          onChange={(event) => {
            addFiles(Array.from(event.target.files ?? []));
            event.target.value = '';
            notifyFilePicker(false);
          }}
        />
        <label className="pet-composer__field" htmlFor={inputId}>
          <span className="pet-composer__label">{PET_COPY.sendLabel}</span>
          <textarea
            ref={input}
            id={inputId}
            className="pet-composer__input"
            rows={1}
            value={text}
            placeholder={PET_COPY.sendPlaceholder}
            readOnly={sending}
            autoComplete="off"
            spellCheck={false}
            data-testid="pet-composer-input"
            aria-description="Enter 发送，Shift + Enter 换行"
            aria-controls={pickerOpen ? listId : undefined}
            aria-activedescendant={
              pickerOpen && candidates[activeIndex] !== undefined
                ? skillOptionId(listId, candidates[activeIndex].name)
                : undefined
            }
            onChange={(event) => {
              setText(event.target.value);
            }}
            onPaste={(event) => {
              const images = Array.from(event.clipboardData.files).filter((file) =>
                file.type.startsWith('image/'),
              );
              if (images.length === 0) return;
              event.preventDefault();
              addFiles(images);
            }}
            onKeyDown={handleKeyDown}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
          />
        </label>
        {reason !== null ? (
          <span
            className="pet-composer__reason"
            data-testid="pet-composer-reason"
            role="img"
            aria-label={reason}
            tabIndex={0}
          >
            {disconnected ? (
              <svg viewBox="0 0 24 24" data-icon="link-off" aria-hidden="true" focusable="false">
                <path d="m18.8 12.3 1.8-1.8a5 5 0 0 0-7.1-7.1l-1.8 1.8m-6.5 6.5-1.8 1.8a5 5 0 0 0 7.1 7.1l1.8-1.8M6 6l12 12" />
              </svg>
            ) : (
              <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <circle cx="8" cy="8" r="6" />
                <path d="M8 5v3.5m0 2.5h.01" />
              </svg>
            )}
          </span>
        ) : null}
        {voice === null ? null : (
          <button
            type="button"
            className="pet-composer__voice-toggle"
            data-testid="pet-composer-voice"
            data-recording={voiceRecording ? 'true' : undefined}
            aria-label={voiceToggleText}
            title={voiceToggleText}
            aria-busy={voiceBusy ? true : undefined}
            disabled={voiceBusy || (voicePhase !== 'recording' && !voice.rules.ok)}
            onClick={() => {
              if (voiceRecording) voice.finish();
              else if (!voiceBusy) {
                setDismissedError(null);
                voice.start();
              }
            }}
          >
            <VoiceGlyph recording={voiceRecording} />
          </button>
        )}
        <button
          type="button"
          className="pet-composer__send"
          data-testid="pet-composer-send"
          disabled={!canSubmit}
          aria-busy={sending}
          aria-label={sending ? PET_COPY.sending : PET_COPY.send}
          aria-describedby={reason === null ? undefined : reasonId}
          data-sending={sending ? 'true' : 'false'}
          title={
            sending
              ? PET_COPY.sending
              : canSend
                ? PET_COPY.send
                : reason === null
                  ? PET_COPY.sendBlocked
                  : undefined
          }
          onClick={() => void submit()}
        >
          <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
            <path d="M16 3v6a3 3 0 0 1-3 3H4m4-3-3 3 3 3" />
          </svg>
        </button>
      </div>
    </section>
  );
}
