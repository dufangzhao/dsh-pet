import { describe, expect, it } from 'vitest';
import {
  validateAgentApprovalDecisionCommand,
  validateAgentApprovalPrompt,
  validateAgentAuditEntry,
  validateAgentAuditPage,
  validateAgentInteractivePrompt,
  validateAgentPromptAnswerCommand,
  validateAgentToolActivityView,
  validateDesktopAgentPromptAnswerCommand,
} from './validation/index.js';

const binding = { approvalId: 'approval-1', actionDigest: 'a'.repeat(64), policyEpoch: 2 };
const context = { taskId: 'task-1', inputId: 'input-1' };
const lifetime = { createdAt: 100, expiresAt: 200 };

describe('Agent approvals and prompts', () => {
  it('checks the approval binding and lifetime on the wire', () => {
    const prompt = {
      ...binding,
      ...context,
      ...lifetime,
      toolName: 'fs_write',
      riskTier: 'write-workspace',
      summary: 'Write a file',
      target: 'notes.txt',
      detail: 'Replace the current contents.',
    };
    expect(validateAgentApprovalPrompt(prompt)).toEqual({ ok: true, value: prompt });
    expect(validateAgentApprovalPrompt({ ...prompt, expiresAt: 99 }).ok).toBe(false);
    expect(validateAgentApprovalPrompt({ ...prompt, riskTier: 'low' }).ok).toBe(false);
    expect(
      validateAgentApprovalDecisionCommand({ ...binding, approved: false, reason: 'Keep it.' }).ok,
    ).toBe(true);
    expect(validateAgentApprovalDecisionCommand({ ...binding, approved: true }).ok).toBe(true);
    for (const change of [{ actionDigest: 'invalid' }, { policyEpoch: -1 }, { taskId: 'extra' }]) {
      expect(
        validateAgentApprovalDecisionCommand({ ...binding, approved: true, ...change }),
      ).toEqual({
        ok: false,
        error: { code: 'invalid-input', messageKey: 'errors.invalid-input', retryable: false },
      });
    }
  });

  it('separates user questions and native workspace prompts', () => {
    const prompt = { ...context, ...lifetime, promptId: 'prompt-1', question: 'Which folder?' };
    const ask = { ...prompt, kind: 'ask-user', options: ['First', 'Second'], allowFreeText: false };
    const pick = { ...prompt, kind: 'workspace-pick', suggestedPath: '/work' };
    expect(validateAgentInteractivePrompt(ask).ok).toBe(true);
    expect(validateAgentInteractivePrompt(pick).ok).toBe(true);
    expect(validateAgentInteractivePrompt({ ...ask, suggestedPath: '/work' }).ok).toBe(false);
    expect(validateAgentInteractivePrompt({ ...pick, options: ['First'] }).ok).toBe(false);
    expect(validateAgentInteractivePrompt({ ...ask, options: ['First', 'First'] }).ok).toBe(false);
  });

  it('accepts exactly one outcome and excludes workspace paths from renderer answers', () => {
    const promptId = 'prompt-1';
    for (const answer of [{ answer: 'Text' }, { selectedOption: 'First' }, { cancelled: true }]) {
      expect(validateAgentPromptAnswerCommand({ promptId, ...answer }).ok).toBe(true);
      expect(validateDesktopAgentPromptAnswerCommand({ promptId, ...answer }).ok).toBe(true);
    }
    expect(validateAgentPromptAnswerCommand({ promptId }).ok).toBe(false);
    expect(validateAgentPromptAnswerCommand({ promptId, cancelled: false }).ok).toBe(false);
    expect(validateAgentPromptAnswerCommand({ promptId, answer: 'Text', cancelled: true }).ok).toBe(
      false,
    );
    expect(
      validateAgentPromptAnswerCommand({ promptId, answer: 'Text', selectedOption: 'First' }).ok,
    ).toBe(false);
    const confirmed = { promptId, workspacePath: '/work' };
    expect(validateAgentPromptAnswerCommand(confirmed).ok).toBe(true);
    expect(validateDesktopAgentPromptAnswerCommand(confirmed).ok).toBe(false);
  });
});

it('validates tool progress and audit pages without exposing tool arguments', () => {
  const activity = {
    callId: 'call-1',
    taskId: context.taskId,
    toolName: 'fs_read',
    label: 'Read notes',
    status: 'waiting-approval',
    startedAt: 10,
    updatedAt: 20,
  };
  expect(validateAgentToolActivityView(activity).ok).toBe(true);
  expect(validateAgentToolActivityView({ ...activity, updatedAt: 9 }).ok).toBe(false);
  const entry = {
    ...context,
    id: 'audit-1',
    at: 90,
    approvalId: binding.approvalId,
    policyEpoch: binding.policyEpoch,
    toolName: 'fs_read',
    riskTier: 'read-outside',
    event: 'denied',
    targetHash: 'b'.repeat(64),
  };
  const page = { entries: [entry], next: null };
  expect(validateAgentAuditEntry(entry).ok).toBe(true);
  expect(validateAgentAuditPage(page)).toEqual({ ok: true, value: page });
  expect(validateAgentAuditPage({ ...page, entries: [{ ...entry, args: {} }] }).ok).toBe(false);
});
