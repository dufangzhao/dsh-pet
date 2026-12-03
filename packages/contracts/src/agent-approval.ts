import type { AgentToolRiskTier } from './agent-policy.js';
import type { KernelErrorCode } from './errors.js';

export interface AgentApprovalPrompt {
  readonly approvalId: string;
  readonly taskId: string;
  readonly inputId: string;
  readonly toolName: string;
  readonly riskTier: AgentToolRiskTier;
  readonly summary: string;
  readonly target: string;
  readonly detail: string;
  /** SHA-256 binding issued by the Agent. */
  readonly actionDigest: string;
  readonly policyEpoch: number;
  readonly createdAt: number;
  readonly expiresAt: number;
}

export interface AgentApprovalDecisionCommand {
  readonly approvalId: string;
  readonly approved: boolean;
  readonly reason?: string;
  readonly actionDigest: string;
  readonly policyEpoch: number;
}

export interface AgentInteractivePrompt {
  readonly promptId: string;
  readonly kind: 'ask-user' | 'workspace-pick';
  readonly taskId: string;
  readonly inputId: string;
  readonly question: string;
  readonly options?: readonly string[];
  readonly allowFreeText?: boolean;
  readonly suggestedPath?: string;
  readonly createdAt: number;
  readonly expiresAt: number;
}

/** A submission carries one answer, one host-confirmed path, or a cancellation. */
export interface AgentPromptAnswerCommand {
  readonly promptId: string;
  readonly answer?: string;
  readonly selectedOption?: string;
  readonly workspacePath?: string;
  readonly cancelled?: boolean;
}

export const AGENT_TOOL_ACTIVITY_STATUSES = [
  'running',
  'waiting-approval',
  'waiting-user',
  'completed',
  'failed',
  'cancelled',
] as const;

export interface AgentToolActivityView {
  readonly callId: string;
  readonly taskId: string;
  readonly toolName: string;
  readonly label: string;
  readonly status: (typeof AGENT_TOOL_ACTIVITY_STATUSES)[number];
  readonly startedAt: number;
  readonly updatedAt: number;
}

export const AGENT_AUDIT_EVENTS = [
  'requested',
  'approved',
  'denied',
  'expired',
  'cancelled',
  'started',
  'completed',
  'failed',
] as const;

export interface AgentAuditEntry {
  readonly id: string;
  readonly at: number;
  readonly taskId: string;
  readonly inputId: string;
  readonly toolName: string;
  readonly riskTier: AgentToolRiskTier;
  readonly event: (typeof AGENT_AUDIT_EVENTS)[number];
  readonly policyEpoch: number;
  readonly callId?: string;
  readonly approvalId?: string;
  readonly targetHash?: string;
  readonly errorCode?: KernelErrorCode;
}

export interface AgentAuditPage {
  readonly entries: readonly AgentAuditEntry[];
  /** Opaque service cursor for the next page. */
  readonly next: string | null;
}
