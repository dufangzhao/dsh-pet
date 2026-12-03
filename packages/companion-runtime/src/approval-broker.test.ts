import { appendFile, mkdtempDisposable, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  makeError,
  type AgentApprovalDecisionCommand,
  type AgentApprovalPrompt,
} from '@pet/contracts';
import { SecretRedactor } from '@pet/host-kernel';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentPermissionPolicyManager } from './agent-policy.js';
import {
  AgentApprovalBroker,
  AgentAuditLog,
  type AgentApprovalRequest,
} from './approval-broker.js';
import { AgentToolRegistry } from './tool-registry.js';

const request: AgentApprovalRequest = {
  taskId: 'task-1',
  inputId: 'input-1',
  toolName: 'fs_write',
  riskTier: 'write-workspace',
  target: 'work/file.txt',
  summary: 'Update file',
  detail: 'Replace file contents',
  actionDigest: 'a'.repeat(64),
  policyEpoch: 1,
};
const workspaceRequest = {
  kind: 'workspace-pick',
  taskId: request.taskId,
  inputId: request.inputId,
  policyEpoch: request.policyEpoch,
  question: 'Choose a folder',
} as const;

function decision(prompt: AgentApprovalPrompt): AgentApprovalDecisionCommand {
  const { actionDigest, approvalId, policyEpoch } = prompt;
  return { actionDigest, approvalId, policyEpoch, approved: true };
}

const denied = (code: string) => ({ ok: false, error: { code } });

function setup(online = true, audit = new AgentAuditLog()) {
  const policy = new AgentPermissionPolicyManager();
  const broker = new AgentApprovalBroker({
    policy,
    audit,
    hasOwnerClient: () => online,
    timeoutMs: 100,
  });
  return {
    broker,
    policy,
    audit,
    setOnline: (value: boolean) => {
      online = value;
      broker.ownerClientsChanged();
    },
  };
}

afterEach(() => vi.useRealTimers());

describe('AgentApprovalBroker', () => {
  it('fails closed without an owner and audits requests and denials', async () => {
    const { broker, audit } = setup(false);
    await expect(broker.requestApproval(request)).resolves.toMatchObject(denied('unavailable'));
    await expect(
      broker.requestPrompt({
        kind: 'ask-user',
        taskId: 'task-1',
        inputId: 'input-1',
        policyEpoch: 1,
        question: 'Continue?',
      }),
    ).resolves.toMatchObject(denied('unavailable'));
    expect(broker.listApprovals()).toEqual([]);
    expect(broker.listPrompts()).toEqual([]);
    expect(audit.page().entries.map(({ event, errorCode }) => [event, errorCode])).toEqual([
      ['denied', 'unavailable'],
      ['requested', undefined],
      ['denied', 'unavailable'],
      ['requested', undefined],
    ]);
  });

  it('binds each decision to the approval ID, digest and epoch and consumes it once', async () => {
    const { broker, audit } = setup();
    const result = broker.requestApproval(request);
    const [prompt] = broker.listApprovals();
    const approve = decision(prompt!);
    expect(broker.decideApproval({ ...approve, approvalId: 'missing' })).toMatchObject(
      denied('permission-denied'),
    );
    expect(broker.decideApproval({ ...approve, actionDigest: 'b'.repeat(64) })).toMatchObject(
      denied('permission-denied'),
    );
    expect(broker.decideApproval({ ...approve, policyEpoch: 2 })).toMatchObject(
      denied('permission-denied'),
    );
    expect(broker.listApprovals()).toEqual([prompt]);
    expect(audit.page().entries.map(({ event }) => event)).toEqual(['requested']);
    expect(broker.decideApproval(approve)).toEqual({ ok: true, value: null });
    await expect(result).resolves.toEqual({ ok: true, value: null });
    expect(broker.decideApproval(approve)).toMatchObject(denied('permission-denied'));
    expect(broker.listApprovals()).toEqual([]);
    expect(audit.page().entries.map(({ event }) => event)).toEqual(['approved', 'requested']);
  });

  it('delivers a denial reason to the caller and excludes it from audit', async () => {
    const { broker, audit } = setup();
    const result = broker.requestApproval(request);
    const [prompt] = broker.listApprovals();
    const reason = 'Keep the current version.';
    expect(broker.decideApproval({ ...decision(prompt!), approved: false, reason }).ok).toBe(true);
    await expect(result).resolves.toMatchObject({ ...denied('permission-denied'), reason });
    expect(JSON.stringify(audit.page())).not.toContain(reason);
  });

  it('refuses expired decisions before the timer runs and records the timeout once', async () => {
    vi.useFakeTimers();
    const { broker, audit } = setup();
    const result = broker.requestApproval(request);
    const [prompt] = broker.listApprovals();
    vi.setSystemTime(prompt!.expiresAt);
    expect(broker.decideApproval(decision(prompt!))).toMatchObject(denied('timeout'));
    expect(audit.page().entries.map(({ event }) => event)).toEqual(['requested']);
    await vi.advanceTimersByTimeAsync(100);
    await expect(result).resolves.toMatchObject(denied('timeout'));
    expect(broker.listApprovals()).toEqual([]);
    expect(audit.page().entries.map(({ event }) => event)).toEqual(['expired', 'requested']);
  });

  it('cancels on task stop, abort signal, policy changes, and owner disconnect', async () => {
    const { broker, policy, setOnline } = setup();
    const { taskId, inputId, policyEpoch } = request;
    const question = {
      kind: 'ask-user',
      taskId,
      inputId,
      policyEpoch,
      question: 'Continue?',
    } as const;
    const approval = broker.requestApproval(request);
    const prompt = broker.requestPrompt(question);
    const otherTask = broker.requestApproval({ ...request, taskId: 'task-2' });
    const oldDecision = decision(broker.listApprovals()[0]!);
    broker.cancelTask(taskId);
    await expect(approval).resolves.toMatchObject(denied('cancelled'));
    await expect(prompt).resolves.toMatchObject(denied('cancelled'));
    expect(broker.decideApproval(oldDecision)).toMatchObject(denied('permission-denied'));
    expect(broker.listApprovals()).toHaveLength(1);

    const controller = new AbortController();
    const signalled = broker.requestApproval(request, controller.signal);
    controller.abort();
    await expect(signalled).resolves.toMatchObject(denied('cancelled'));

    const withdrawnPrompt = broker.requestPrompt(question);
    const { workspaceRoot, scope, approval: approvalPolicy, revision } = policy.view();
    expect(
      (
        await policy.update({
          workspaceRoot,
          scope,
          approval: approvalPolicy,
          networkPolicy: 'deny',
          expectedRevision: revision,
        })
      ).ok,
    ).toBe(true);
    await expect(otherTask).resolves.toMatchObject(denied('cancelled'));
    await expect(withdrawnPrompt).resolves.toMatchObject(denied('cancelled'));
    expect(broker.listPrompts()).toEqual([]);
    expect(broker.listApprovals()).toEqual([]);

    const disconnected = broker.requestApproval({ ...request, policyEpoch: 2 });
    const disconnectDecision = decision(broker.listApprovals()[0]!);
    setOnline(false);
    setOnline(true);
    await expect(disconnected).resolves.toMatchObject(denied('unavailable'));
    expect(broker.decideApproval(disconnectDecision)).toMatchObject(denied('permission-denied'));
  });

  it('matches interactive answers to their kind and offered choices', async () => {
    const { broker } = setup();
    const { taskId, inputId, policyEpoch } = request;
    const answer = broker.requestPrompt({
      kind: 'ask-user',
      taskId,
      inputId,
      policyEpoch,
      question: 'Pick a label',
      options: ['One', 'Two'],
      allowFreeText: false,
    });
    const { promptId } = broker.listPrompts()[0]!;
    for (const response of [
      { answer: 'One' },
      { selectedOption: 'Three' },
      { workspacePath: '/other' },
    ]) {
      expect(broker.answerPrompt({ promptId, ...response })).toMatchObject(denied('invalid-input'));
    }
    expect(broker.answerPrompt({ promptId, selectedOption: 'Two' }).ok).toBe(true);
    await expect(answer).resolves.toEqual({ ok: true, value: { selectedOption: 'Two' } });
    const workspacePath = path.resolve('selected-workspace');
    const workspace = broker.requestPrompt({
      kind: 'workspace-pick',
      taskId,
      inputId,
      policyEpoch,
      question: 'Choose a folder',
      suggestedPath: '/suggestion',
    });
    const workspaceId = broker.listPrompts()[0]!.promptId;
    expect(broker.answerPrompt({ promptId: workspaceId, answer: workspacePath })).toMatchObject(
      denied('invalid-input'),
    );
    expect(broker.answerPrompt({ promptId: workspaceId, workspacePath }).ok).toBe(true);
    await expect(workspace).resolves.toEqual({ ok: true, value: { workspacePath } });
  });

  it('commits the picked workspace, returns its receipt, and clears unrelated old requests together', async () => {
    const { broker, policy } = setup();
    const { scope, workspaceRoot, networkPolicy, revision } = policy.view();
    expect(
      await policy.update({
        scope,
        workspaceRoot,
        networkPolicy,
        approval: 'auto-workspace',
        expectedRevision: revision,
      }),
    ).toMatchObject({ ok: true });
    const { policyEpoch, revision: expectedRevision } = policy.view();
    const registry = new AgentToolRegistry({ approvals: broker });
    const observedAbort = vi.fn();
    registry.register({
      name: 'workspace_request_change',
      description: 'Select a workspace',
      inputSchema: { type: 'object', additionalProperties: false },
      interruptible: true,
      classify: () => ({
        riskTier: 'host-effect',
        target: 'workspace',
        summary: 'Choose a folder',
        detail: '',
      }),
      async execute(_args, { signal }) {
        signal.addEventListener('abort', observedAbort, { once: true });
        const response = await broker.requestPrompt({ ...workspaceRequest, policyEpoch }, signal);
        return response.ok ? { ok: true, value: { ...response.value } } : response;
      },
    });
    const { taskId, inputId } = workspaceRequest;
    const picked = registry.invoke(
      'workspace_request_change',
      {},
      {
        taskId,
        inputId,
        signal: new AbortController().signal,
      },
    );
    await vi.waitFor(() => expect(broker.listPrompts()).toHaveLength(1));
    const { promptId } = broker.listPrompts()[0]!;
    const otherApproval = broker.requestApproval({ ...request, policyEpoch, taskId: 'other-task' });
    const otherPrompt = broker.requestPrompt({
      ...workspaceRequest,
      policyEpoch,
      kind: 'ask-user',
    });
    const changed = vi.fn(() => [broker.listPrompts().length, broker.listApprovals().length]);
    broker.subscribe(changed);

    const workspacePath = path.resolve('selected-workspace');
    await expect(
      broker.completeWorkspacePick({
        promptId,
        workspacePath,
        expectedRevision,
        policyManager: policy,
        networkPolicy: 'deny',
      }),
    ).resolves.toMatchObject({
      ok: true,
      value: {
        workspaceRoot: workspacePath,
        policyEpoch: policyEpoch + 1,
        revision: expectedRevision + 1,
        networkPolicy: 'deny',
      },
    });
    expect(policy.view().workspaceRoot).toBe(workspacePath);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed).toHaveReturnedWith([0, 0]);
    expect(observedAbort).toHaveBeenCalledTimes(1);
    await expect(picked).resolves.toEqual({ ok: true, value: { workspacePath } });
    await expect(otherApproval).resolves.toMatchObject(denied('cancelled'));
    await expect(otherPrompt).resolves.toMatchObject(denied('cancelled'));
  });

  it('rejects a workspace selection without a current, live workspace prompt', async () => {
    vi.useFakeTimers();
    const { broker, policy } = setup();
    const before = policy.view();
    const command = {
      workspacePath: path.resolve('selected-workspace'),
      expectedRevision: before.revision,
      policyManager: policy,
    };
    const question = broker.requestPrompt({ ...workspaceRequest, kind: 'ask-user' });
    const { promptId: questionId } = broker.listPrompts()[0]!;
    await expect(
      broker.completeWorkspacePick({ ...command, promptId: questionId }),
    ).resolves.toMatchObject(denied('permission-denied'));
    broker.answerPrompt({ promptId: questionId, cancelled: true });
    await question;

    const cancelled = broker.requestPrompt(workspaceRequest);
    const { promptId: cancelledId } = broker.listPrompts()[0]!;
    broker.answerPrompt({ promptId: cancelledId, cancelled: true });
    await expect(cancelled).resolves.toMatchObject(denied('cancelled'));
    await expect(
      broker.completeWorkspacePick({ ...command, promptId: cancelledId }),
    ).resolves.toMatchObject(denied('permission-denied'));

    const expired = broker.requestPrompt(workspaceRequest);
    const { promptId, expiresAt } = broker.listPrompts()[0]!;
    vi.setSystemTime(expiresAt);
    await expect(broker.completeWorkspacePick({ ...command, promptId })).resolves.toMatchObject(
      denied('timeout'),
    );
    await vi.advanceTimersByTimeAsync(100);
    await expect(expired).resolves.toMatchObject(denied('timeout'));
    expect(policy.view()).toBe(before);
  });

  it('settles a selected prompt with the persistence failure and keeps the old epoch live', async () => {
    const policy = await AgentPermissionPolicyManager.open({
      read: async () => ({ ok: true, value: null }),
      write: async () => ({ ok: false, error: makeError('unavailable') }),
    });
    const broker = new AgentApprovalBroker({
      policy,
      audit: new AgentAuditLog(),
      hasOwnerClient: () => true,
    });
    const previous = policy.view();
    const picked = broker.requestPrompt(workspaceRequest);
    const other = broker.requestApproval(request);
    const { promptId } = broker.listPrompts()[0]!;
    const workspacePath = path.resolve('selected-workspace');
    await expect(
      broker.completeWorkspacePick({
        promptId,
        workspacePath,
        expectedRevision: previous.revision,
        policyManager: policy,
      }),
    ).resolves.toMatchObject(denied('unavailable'));
    await expect(picked).resolves.toMatchObject(denied('unavailable'));
    expect(policy.view()).toBe(previous);
    expect(broker.listPrompts()).toEqual([]);
    expect(broker.decideApproval(decision(broker.listApprovals()[0]!)).ok).toBe(true);
    await expect(other).resolves.toEqual({ ok: true, value: null });
  });

  it('preserves only the named prompt during explicit epoch invalidation', async () => {
    const { broker } = setup();
    const preserved = broker.requestPrompt(workspaceRequest);
    const other = broker.requestPrompt({ ...workspaceRequest, kind: 'ask-user' });
    const [picked] = broker.listPrompts();
    broker.invalidateEpoch(workspaceRequest.policyEpoch + 1, {
      preservePromptId: picked!.promptId,
    });
    expect(broker.listPrompts()).toEqual([picked]);
    await expect(other).resolves.toMatchObject(denied('cancelled'));
    broker.close();
    await expect(preserved).resolves.toMatchObject(denied('unavailable'));
  });

  it('keeps known credentials out of prompts and denial feedback', async () => {
    const redactor = new SecretRedactor();
    const secret = 'owner-credential-2007';
    redactor.add(secret);
    const { broker, audit } = setup(true, new AgentAuditLog({ redactor }));
    await expect(broker.requestApproval({ ...request, target: secret })).resolves.toMatchObject(
      denied('permission-denied'),
    );
    expect(broker.listApprovals()).toEqual([]);
    const refused = broker.requestApproval(request);
    expect(
      broker.decideApproval({
        ...decision(broker.listApprovals()[0]!),
        approved: false,
        reason: secret,
      }).ok,
    ).toBe(true);
    const refusal = await refused;
    expect(refusal).toMatchObject(denied('permission-denied'));
    expect(JSON.stringify(refusal)).not.toContain(secret);
    expect(JSON.stringify(audit.page())).not.toContain(secret);
  });
});

describe('AgentAuditLog', () => {
  it('appends redacted JSONL and paginates the bounded ring without shifting past new events', async () => {
    await using fixture = await mkdtempDisposable(path.join(tmpdir(), 'agent-audit-'));
    const jsonlPath = path.join(fixture.path, 'audit.jsonl');
    const redactor = new SecretRedactor();
    const target = '/private/api-key-2007';
    redactor.add('api-key-2007');
    const audit = new AgentAuditLog({ capacity: 3, jsonlPath, redactor });
    const { taskId, inputId, toolName, riskTier, policyEpoch } = request;
    const subject = { taskId, inputId, toolName, riskTier, policyEpoch, target };
    expect(audit.append({ ...subject, event: 'requested' }).ok).toBe(true);
    expect(audit.append({ ...subject, event: 'started' }).ok).toBe(true);
    const first = audit.page(null, 1);
    expect(first.entries.map(({ event }) => event)).toEqual(['started']);
    expect(first.next).toBeTruthy();
    expect(audit.append({ ...subject, event: 'completed' }).ok).toBe(true);
    expect(audit.page(first.next, 1).entries.map(({ event }) => event)).toEqual(['requested']);
    expect(audit.append({ ...subject, event: 'requested' }).ok).toBe(true);
    expect(audit.page().entries.map(({ event }) => event)).toEqual([
      'requested',
      'completed',
      'started',
    ]);
    expect(() => audit.page('unknown')).toThrow('errors.conflict');
    expect(audit.append({ ...subject, toolName: 'api-key-2007', event: 'failed' })).toMatchObject(
      denied('permission-denied'),
    );
    const jsonl = await readFile(jsonlPath, 'utf8');
    expect(jsonl).not.toContain(target);
    expect(jsonl).not.toContain('api-key-2007');
    const rows = jsonl
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(rows.map(({ event }) => event)).toEqual([
      'requested',
      'started',
      'completed',
      'requested',
    ]);
    expect(new Set(rows.map(({ targetHash }) => targetHash)).size).toBe(1);
    expect(rows[0].targetHash).toMatch(/^[0-9a-f]{64}$/u);
  });

  it('refuses a request when configured audit storage cannot append', async () => {
    await using fixture = await mkdtempDisposable(path.join(tmpdir(), 'agent-audit-error-'));
    const audit = new AgentAuditLog({
      jsonlPath: path.join(fixture.path, 'absent', 'audit.jsonl'),
    });
    const { broker } = setup(true, audit);
    await expect(broker.requestApproval(request)).resolves.toMatchObject(denied('unavailable'));
    expect(broker.listApprovals()).toEqual([]);
    expect(audit.page()).toEqual({ entries: [], next: null });
  });

  it('recovers the most recent valid records across blocks and starts a new line after a crash', async () => {
    await using fixture = await mkdtempDisposable(path.join(tmpdir(), 'agent-audit-restart-'));
    const jsonlPath = path.join(fixture.path, 'audit.jsonl');
    const { taskId, inputId, toolName, riskTier, policyEpoch } = request;
    const subject = { taskId, inputId, toolName, riskTier, policyEpoch };
    const audit = new AgentAuditLog({ jsonlPath });
    for (const event of ['requested', 'started', 'completed'] as const)
      expect(audit.append({ ...subject, event }).ok).toBe(true);
    await appendFile(jsonlPath, '\n' + 'x'.repeat(40_000) + '\n{}\n{"id":"cut');
    const reopened = new AgentAuditLog({ jsonlPath, capacity: 2 });
    expect(reopened.persistenceFailures).toBe(0);
    expect(reopened.page().entries.map(({ event }) => event)).toEqual(['completed', 'started']);
    expect(reopened.append({ ...subject, event: 'requested' }).ok).toBe(true);
    const after = new AgentAuditLog({ jsonlPath, capacity: 2 }).page(null, 1);
    expect(after.entries[0]?.event).toBe('requested');
    expect(after.next).toBeTruthy();
    expect(
      new AgentAuditLog({ jsonlPath, capacity: 2 }).page().entries.map(({ event }) => event),
    ).toEqual(['requested', 'completed']);
  });
});
