import type { AgentApprovalPrompt } from '@pet/contracts';
import { useEffect, useRef, useState } from 'react';

import { agentRiskView, agentToolLabel } from '../shared/agent-labels.js';
import { isSubmitEnter } from './compose-rules.js';
import { secondsLeft } from './countdown.js';

/** 防误确认窗：卡片刚出现时，用户在输入框连按的回车不能替他把高危操作批了。 */
export const APPROVAL_ALLOW_GUARD_MS = 300;

export interface ApprovalCardView {
  readonly secondsLeft: number;
  readonly expired: boolean;
  /** 提交前/超时/断线时所有动作都不可用。 */
  readonly disabled: boolean;
  readonly allowDisabled: boolean;
  /** 底部状态行的一句真话；没有特殊情况时为 null。 */
  readonly status: string | null;
}

export function approvalView(input: {
  readonly now: number;
  readonly expiresAt: number;
  readonly live: boolean;
  readonly submitting: boolean;
  readonly armed: boolean;
}): ApprovalCardView {
  const expired = input.expiresAt <= input.now;
  const disabled = input.submitting || expired || !input.live;
  return {
    secondsLeft: secondsLeft(input.expiresAt, input.now),
    expired,
    disabled,
    allowDisabled: disabled || !input.armed,
    status: input.submitting
      ? '正在提交决定…'
      : expired
        ? '已超时，等待服务确认（默认拒绝）'
        : !input.live
          ? // 本窗口断线不等于远端已经拒绝：别的在线端可能还在应答，只能如实说连接断了。
            '连接已断开，重连后确认处置结果。'
          : null,
  };
}

/** 目标预览是否需要「展开详情」：长路径、长命令或带补充说明时都要。 */
export function approvalNeedsDetail(target: string, detail: string): boolean {
  return target.length > 72 || detail !== '';
}

export interface PetApprovalCardProps {
  readonly approval: AgentApprovalPrompt;
  /** 队列里还有几条：>1 时显示 `1 / N`。 */
  readonly queueLength: number;
  readonly now: number;
  readonly live: boolean;
  readonly submitting: boolean;
  readonly error: string | null;
  readonly onDecide: (input: { approved: boolean; reason?: string }) => void;
  readonly onGeometryChange?: () => void;
  readonly register?: (element: HTMLDivElement | null) => void;
}

/**
 * 一次性审批卡：只展示队首一条，`closable` 恒为 false。
 *
 * 初始焦点只落在卡片容器上（窗口已聚焦时），绝不先落在 [仅本次允许]；
 * Tab 顺序按 DOM 顺序：展开详情 → 拒绝 → 拒绝并说明 → 仅本次允许。
 */
export function PetApprovalCard({
  approval,
  queueLength,
  now,
  live,
  submitting,
  error,
  onDecide,
  onGeometryChange,
  register,
}: PetApprovalCardProps): React.JSX.Element {
  const card = useRef<HTMLDivElement | null>(null);
  const reasonInput = useRef<HTMLInputElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [reasonOpen, setReasonOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), APPROVAL_ALLOW_GUARD_MS);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    // 窗口没聚焦时不抢别的应用的焦点：只在用户本来就在桌宠里时把焦点放到卡片。
    if (document.hasFocus()) card.current?.focus();
  }, []);

  useEffect(() => {
    onGeometryChange?.();
  }, [expanded, reasonOpen, error, onGeometryChange]);

  useEffect(() => {
    if (reasonOpen) reasonInput.current?.focus();
  }, [reasonOpen]);

  const view = approvalView({ now, expiresAt: approval.expiresAt, live, submitting, armed });
  const risk = agentRiskView(approval.riskTier);
  const needsDetail = approvalNeedsDetail(approval.target, approval.detail);
  const expandedText = expanded && approval.detail !== '';

  const decide = (approved: boolean, note?: string): void => {
    if (!live || submitting) return;
    if (approved && view.allowDisabled) return;
    onDecide(note === undefined ? { approved } : { approved, reason: note });
  };

  return (
    <div
      ref={(element) => {
        card.current = element;
        register?.(element);
      }}
      className="pet-approval pet-popover"
      data-testid="pet-approval-card"
      data-pet-surface
      data-risk={risk.level}
      role="region"
      aria-label={`待审批：${agentToolLabel(approval.toolName)}`}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        // 卡片本身不关闭；已展开的拒绝原因只收起自己并交还焦点。
        event.stopPropagation();
        if (!reasonOpen) return;
        event.preventDefault();
        setReasonOpen(false);
        card.current?.focus();
      }}
    >
      <div className="pet-approval__head">
        <span className="pet-approval__tool">{agentToolLabel(approval.toolName)}</span>
        <span
          className="pet-approval__risk"
          data-testid="pet-approval-risk"
          data-level={risk.level}
        >
          <span className="pet-approval__risk-dot" aria-hidden="true" />
          {risk.label}
        </span>
        {queueLength > 1 ? (
          <span className="pet-approval__queue">{`待审批 1 / ${queueLength}`}</span>
        ) : null}
        <span
          className="pet-approval__countdown"
          aria-label={`剩余 ${view.secondsLeft} 秒`}
          data-expired={view.expired ? 'true' : 'false'}
        >
          {view.secondsLeft}s
        </span>
      </div>
      <div className="pet-approval__body">
        <p className="pet-approval__summary">{approval.summary}</p>
        <div className="pet-approval__target-box">
          <code
            className="pet-approval__target"
            data-testid="pet-approval-target"
            data-expanded={expanded ? 'true' : 'false'}
            title={approval.target}
          >
            {approval.target}
          </code>
          {expandedText ? <p className="pet-approval__detail">{approval.detail}</p> : null}
          {needsDetail ? (
            <button
              type="button"
              className="pet-approval__expand"
              data-testid="pet-approval-expand"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? '收起' : '展开详情'}
            </button>
          ) : null}
        </div>
      </div>
      <div className="pet-approval__actions" aria-busy={submitting}>
        <button
          type="button"
          className="pet-approval__button"
          data-testid="pet-approval-deny"
          disabled={view.disabled}
          onClick={() => decide(false)}
        >
          拒绝
        </button>
        <button
          type="button"
          className="pet-approval__button"
          data-testid="pet-approval-deny-reason-toggle"
          aria-expanded={reasonOpen}
          aria-controls="pet-approval-reason"
          disabled={view.disabled}
          onClick={() => setReasonOpen((value) => !value)}
        >
          拒绝并说明
        </button>
        <button
          type="button"
          className="pet-approval__button pet-approval__allow"
          data-testid="pet-approval-allow"
          disabled={view.allowDisabled}
          onClick={() => decide(true)}
        >
          仅本次允许
        </button>
      </div>
      {reasonOpen ? (
        <div className="pet-approval__reason-form" id="pet-approval-reason">
          <input
            ref={reasonInput}
            className="pet-approval__reason-input"
            data-testid="pet-approval-deny-reason-input"
            type="text"
            maxLength={300}
            value={reason}
            placeholder="写下原因或替代要求…"
            aria-label="拒绝原因"
            onChange={(event) => setReason(event.target.value)}
            onKeyDown={(event) => {
              if (!isSubmitEnter(event.nativeEvent)) return;
              event.preventDefault();
              decide(false, reason.trim());
            }}
          />
          <button
            type="button"
            className="pet-approval__button"
            data-testid="pet-approval-deny-reason-submit"
            disabled={view.disabled}
            onClick={() => decide(false, reason.trim())}
          >
            提交拒绝
          </button>
        </div>
      ) : null}
      {view.status !== null ? (
        <p className="pet-approval__status" role="status">
          {view.status}
        </p>
      ) : null}
      {error !== null ? (
        <p className="pet-approval__error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
