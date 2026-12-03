import { makeError, type AgentToolActivityView } from '@pet/contracts';
import { SecretRedactor } from '@pet/host-kernel';
import { describe, expect, it, vi } from 'vitest';
import { AgentPermissionPolicyManager } from './agent-policy.js';
import { AgentApprovalBroker, AgentAuditLog } from './approval-broker.js';
import {
  AgentToolRegistry,
  PostTurnControlQueue,
  type AgentToolAssessment,
  type AgentToolDefinition,
  type AgentToolExecutionContext,
  type AgentToolResult,
} from './tool-registry.js';

interface ToolArgs {
  path: string;
  content: string;
}

const input = { path: '/work/a.txt', content: 'new title' };
const outside = { ...input, path: '/other/a.txt' };

function definition(
  overrides?: Partial<AgentToolDefinition<ToolArgs>>,
): AgentToolDefinition<ToolArgs> {
  return {
    name: 'write_file',
    description: 'Write a file.',
    interruptible: true,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['path', 'content'],
      properties: { path: { type: 'string' }, content: { type: 'string' } },
    },
    classify: ({ path }): AgentToolAssessment => ({
      riskTier: path.startsWith('/work/') ? 'write-workspace' : 'write-outside',
      target: path,
      summary: 'Write file',
      detail: 'Replace file contents',
    }),
    execute: ({ content }) => ({ ok: true, value: { written: content.length } }),
    ...overrides,
  };
}

const outcome = (code: string) => ({ ok: false, error: { code } });

function setup() {
  const policy = new AgentPermissionPolicyManager();
  const redactor = new SecretRedactor();
  const audit = new AgentAuditLog({ redactor });
  const approvals = new AgentApprovalBroker({ policy, audit, hasOwnerClient: () => true });
  const activities: AgentToolActivityView[] = [];
  const registry = new AgentToolRegistry({
    approvals,
    onActivity: (activity) => activities.push(activity),
  });
  const controller = new AbortController();
  const ctx = { taskId: 'task-1', inputId: 'input-1', signal: controller.signal };
  const makeAuto = async () => {
    const { workspaceRoot, scope, networkPolicy, revision } = policy.view();
    const result = await policy.update({
      workspaceRoot,
      scope,
      networkPolicy,
      approval: 'auto-workspace',
      expectedRevision: revision,
    });
    expect(result.ok).toBe(true);
  };
  return { policy, redactor, audit, approvals, activities, registry, controller, ctx, makeAuto };
}

describe('AgentToolRegistry', () => {
  it('compiles strict schemas, rejects unsafe input before classification and withdraws unregistered tools', async () => {
    const { registry, ctx, makeAuto } = setup();
    await makeAuto();
    const classify = vi.fn(definition().classify);
    const execute = vi.fn(definition().execute);
    const tool = definition({ classify, execute });
    expect(() =>
      registry.register(definition({ inputSchema: { type: 'object', unrecognized: true } })),
    ).toThrow('errors.invalid-input');
    expect(() =>
      registry.register(definition({ inputSchema: { type: 'object', $async: true } })),
    ).toThrow('errors.invalid-input');
    const unregister = registry.register(tool);
    expect(() => registry.register(tool)).toThrow('errors.conflict');
    const [descriptor] = registry.listTools();
    expect(descriptor).toEqual({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      interruptible: true,
    });
    descriptor!.inputSchema['additionalProperties'] = true;
    const getter = vi.fn(() => input.path);
    for (const args of [
      { ...input, content: 42 },
      { ...input, extra: true },
      {
        get path() {
          return getter();
        },
        content: input.content,
      },
    ]) {
      await expect(registry.invoke(tool.name, args, ctx)).resolves.toMatchObject(
        outcome('invalid-input'),
      );
    }
    expect(getter).not.toHaveBeenCalled();
    expect(classify).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();

    await expect(registry.invoke(tool.name, input, ctx)).resolves.toEqual({
      ok: true,
      value: { written: input.content.length },
    });
    expect(execute).toHaveBeenCalledTimes(1);
    unregister();
    expect(registry.listTools()).toEqual([]);
    await expect(registry.invoke(tool.name, input, ctx)).resolves.toMatchObject(
      outcome('not-ready'),
    );
    registry.register(tool);
    unregister();
    expect(registry.listTools()).toHaveLength(1);
  });

  it.each([
    [{}, true],
    [{ processIsolated: false }, true],
    [{ processIsolated: true, destructive: true }, true],
    [{ processIsolated: true }, false],
  ] as const)('gates workspace execution with assessment %j', async (flags, needsApproval) => {
    const { registry, approvals, activities, ctx, makeAuto } = setup();
    await makeAuto();
    const execute = vi.fn(definition().execute);
    registry.register(
      definition({
        name: 'exec_fixture',
        classify: ({ path }) => ({
          riskTier: 'exec-workspace',
          target: path,
          summary: 'Run workspace command',
          detail: 'Execute fixture',
          ...flags,
        }),
        execute,
      }),
    );

    const result = registry.invoke('exec_fixture', input, ctx);
    await vi.waitFor(() => expect(activities.length).toBeGreaterThan(0));
    if (needsApproval) {
      expect(execute).not.toHaveBeenCalled();
      expect(approvals.listApprovals()).toHaveLength(1);
      const { approvalId, actionDigest, policyEpoch } = approvals.listApprovals()[0]!;
      expect(
        approvals.decideApproval({ approvalId, actionDigest, policyEpoch, approved: true }).ok,
      ).toBe(true);
    } else {
      expect(approvals.listApprovals()).toEqual([]);
    }
    await expect(result).resolves.toMatchObject({ ok: true });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('executes the exact approved arguments and emits ordered activity and audit', async () => {
    const { registry, approvals, activities, audit, ctx } = setup();
    const classify = vi.fn(definition().classify);
    const execute = vi.fn(definition().execute);
    registry.register(definition({ classify, execute }));
    const args = { ...input };
    const result = registry.invoke('write_file', args, ctx);
    args.content = 'unapproved replacement';
    await vi.waitFor(() => expect(approvals.listApprovals()).toHaveLength(1));
    const { approvalId, actionDigest, policyEpoch, target } = approvals.listApprovals()[0]!;
    expect(target).toBe(input.path);
    expect(actionDigest).toMatch(/^[0-9a-f]{64}$/u);
    expect(activities.map(({ status }) => status)).toEqual(['waiting-approval']);
    expect(execute).not.toHaveBeenCalled();
    expect(
      approvals.decideApproval({ approvalId, actionDigest, policyEpoch, approved: true }).ok,
    ).toBe(true);
    await expect(result).resolves.toEqual({ ok: true, value: { written: input.content.length } });
    expect(classify.mock.calls).toHaveLength(2);
    expect(execute.mock.calls[0]?.[0]).toEqual(input);
    expect(execute.mock.calls[0]?.[2]).toMatchObject({ target: input.path });
    expect(activities.map(({ status }) => status)).toEqual([
      'waiting-approval',
      'running',
      'completed',
    ]);
    const entries = [...audit.page().entries].reverse();
    expect(entries.map(({ event }) => event)).toEqual([
      'requested',
      'approved',
      'started',
      'completed',
    ]);
    expect(entries.map(({ callId }) => callId)).toEqual(Array(4).fill(activities[0]?.callId));
    expect(JSON.stringify(entries)).not.toContain(input.path);
  });

  it('stops a changed classification and forwards safe reasons from owner denial', async () => {
    const { registry, approvals, ctx } = setup();
    let realTarget = input.path;
    const execute = vi.fn(definition().execute);
    registry.register(
      definition({
        classify: () => ({
          riskTier: 'write-workspace',
          target: realTarget,
          summary: 'Write file',
          detail: 'Replace file contents',
        }),
        execute,
      }),
    );
    const result = registry.invoke('write_file', input, ctx);
    await vi.waitFor(() => expect(approvals.listApprovals()).toHaveLength(1));
    const { approvalId, actionDigest, policyEpoch } = approvals.listApprovals()[0]!;
    realTarget = '/work/different.txt';
    expect(
      approvals.decideApproval({ approvalId, actionDigest, policyEpoch, approved: true }).ok,
    ).toBe(true);
    await expect(result).resolves.toMatchObject(outcome('conflict'));
    expect(execute).not.toHaveBeenCalled();

    const refused = registry.invoke('write_file', input, ctx);
    await vi.waitFor(() => expect(approvals.listApprovals()).toHaveLength(1));
    const next = approvals.listApprovals()[0]!;
    expect(next.actionDigest).not.toBe(actionDigest);
    const reason = 'Please leave this file alone.';
    expect(
      approvals.decideApproval({
        approvalId: next.approvalId,
        actionDigest: next.actionDigest,
        policyEpoch: next.policyEpoch,
        approved: false,
        reason,
      }).ok,
    ).toBe(true);
    await expect(refused).resolves.toMatchObject({ ...outcome('permission-denied'), reason });
    expect(execute).not.toHaveBeenCalled();
  });

  it('denies outside writes and cancels pending work when the tool is unregistered', async () => {
    const { registry, approvals, ctx, activities, audit } = setup();
    const execute = vi.fn(definition().execute);
    const unregister = registry.register(definition({ execute }));
    await expect(registry.invoke('write_file', outside, ctx)).resolves.toMatchObject(
      outcome('permission-denied'),
    );
    expect(approvals.listApprovals()).toEqual([]);
    expect(audit.page().entries.map(({ event }) => event)).toEqual(['denied', 'requested']);
    const cancelled = registry.invoke('write_file', input, ctx);
    await vi.waitFor(() => expect(approvals.listApprovals()).toHaveLength(1));
    unregister();
    await expect(cancelled).resolves.toMatchObject(outcome('cancelled'));
    expect(approvals.listApprovals()).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
    expect(activities.map(({ status }) => status)).toEqual([
      'failed',
      'waiting-approval',
      'cancelled',
    ]);
  });

  it('lets interruptible work observe cancellation and report its settlement', async () => {
    const { registry, controller, ctx, activities, makeAuto } = setup();
    await makeAuto();
    registry.register(
      definition({
        execute: (_args, { signal }) =>
          new Promise<AgentToolResult>((resolve) => {
            signal.addEventListener(
              'abort',
              () => resolve({ ok: false, error: makeError('cancelled') }),
              { once: true },
            );
          }),
      }),
    );
    const result = registry.invoke('write_file', input, ctx);
    await vi.waitFor(() => expect(activities.at(-1)?.status).toBe('running'));
    controller.abort();
    await expect(result).resolves.toMatchObject(outcome('cancelled'));
    expect(activities.map(({ status }) => status)).toEqual(['running', 'cancelled']);
  });

  it('aborts foreground and promoted work during the policy commit and exposes its stale epoch', async () => {
    const { registry, policy, ctx, activities, makeAuto } = setup();
    await makeAuto();
    let execution!: AgentToolExecutionContext;
    const observeAbort = vi.fn();
    registry.register(
      definition({
        execute: (_args, context) => {
          execution = context;
          return new Promise<AgentToolResult>((resolve) => {
            context.signal.addEventListener(
              'abort',
              () => {
                observeAbort(context.isPolicyCurrent?.());
                resolve({ ok: false, error: makeError('cancelled') });
              },
              { once: true },
            );
          });
        },
      }),
    );
    const result = registry.invoke('write_file', input, ctx);
    await vi.waitFor(() => expect(execution).toBeDefined());
    expect(execution.isPolicyCurrent?.()).toBe(true);

    const observeBackgroundAbort = vi.fn();
    registry.register(
      definition({
        name: 'background_fixture',
        execute: (_args, { signal }) => {
          signal.addEventListener('abort', observeBackgroundAbort, { once: true });
          return { ok: true, value: { status: 'running' } };
        },
      }),
    );
    await expect(registry.invoke('background_fixture', input, ctx)).resolves.toEqual({
      ok: true,
      value: { status: 'running' },
    });

    const { workspaceRoot, scope, approval, networkPolicy, revision } = policy.view();
    const command = { workspaceRoot, scope, approval, networkPolicy, expectedRevision: revision };
    expect((await policy.update(command)).ok).toBe(true);
    expect(execution.signal.aborted).toBe(false);
    const observed = vi.fn(() => execution.signal.aborted);
    policy.subscribe(observed);
    expect((await policy.update({ ...command, networkPolicy: 'deny' })).ok).toBe(true);
    expect(observed).toHaveReturnedWith(true);
    expect(observeAbort).toHaveBeenCalledExactlyOnceWith(false);
    expect(observeBackgroundAbort).toHaveBeenCalledTimes(1);
    expect(ctx.signal.aborted).toBe(false);
    await expect(result).resolves.toMatchObject(outcome('cancelled'));
    expect(
      activities.filter(({ toolName }) => toolName === 'write_file').map(({ status }) => status),
    ).toEqual(['running', 'cancelled']);
  });

  it('blocks registered secrets in result keys, encoded text, reason and image bytes', async () => {
    const { registry, redactor, ctx, makeAuto, activities, audit } = setup();
    await makeAuto();
    const secret = 'known/agent:key+238';
    redactor.add(secret);
    const outputs: AgentToolResult[] = [
      { ok: true, value: { [secret]: true } },
      { ok: true, value: { body: encodeURIComponent(secret) } },
      { ok: false, error: makeError('unavailable'), reason: secret },
      {
        ok: true,
        value: null,
        images: [{ mediaType: 'image/png', bytes: Buffer.from(`fixture ${secret}`) }],
      },
      {
        ok: true,
        value: 'safe',
        images: [{ mediaType: 'image/png', bytes: Uint8Array.of(1, 2, 3) }],
      },
    ];
    registry.register(definition({ execute: () => outputs.shift()! }));
    for (let i = 0; i < 4; i++)
      await expect(registry.invoke('write_file', input, ctx)).resolves.toMatchObject(
        outcome('permission-denied'),
      );
    await expect(registry.invoke('write_file', input, ctx)).resolves.toEqual({
      ok: true,
      value: 'safe',
      images: [{ mediaType: 'image/png', bytes: Uint8Array.of(1, 2, 3) }],
    });
    expect(activities.filter(({ status }) => status === 'failed')).toHaveLength(4);
    expect(audit.page().entries.filter(({ event }) => event === 'failed')).toEqual(
      Array(4).fill(expect.objectContaining({ errorCode: 'permission-denied' })),
    );
    expect(JSON.stringify({ activities, audit: audit.page() })).not.toContain(secret);
  });

  it('reports a terminal audit failure without marking a settled effect retryable', async () => {
    const { registry, ctx, audit, makeAuto } = setup();
    await makeAuto();
    const append = audit.append.bind(audit);
    vi.spyOn(audit, 'append').mockImplementation((record) =>
      record.event === 'completed'
        ? { ok: false, error: makeError('unavailable') }
        : append(record),
    );
    const execute = vi.fn(definition().execute);
    registry.register(definition({ execute }));
    await expect(registry.invoke('write_file', input, ctx)).resolves.toMatchObject({
      ok: false,
      error: { code: 'unavailable', retryable: false },
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

describe('PostTurnControlQueue', () => {
  it('executes deferred actions only on drain, in order and once per input', async () => {
    const queue = new PostTurnControlQueue();
    const actions: string[] = [];
    let resume!: () => void;
    const waiting = new Promise<void>((resolve) => {
      resume = resolve;
    });
    queue.enqueue('input-1', async () => {
      actions.push('first');
      await waiting;
      actions.push('settled');
    });
    queue.enqueue('input-1', () => {
      actions.push('second');
    });
    queue.enqueue('input-2', () => {
      actions.push('discarded');
    });
    expect(actions).toEqual([]);

    const first = queue.drain('input-1');
    expect(queue.drain('input-1')).toBe(first);
    await Promise.resolve();
    expect(actions).toEqual(['first']);
    queue.clear('input-2');
    await queue.drain('input-2');
    resume();
    await first;
    await queue.drain('input-1');
    expect(actions).toEqual(['first', 'settled', 'second']);
  });

  it('propagates action failure without replaying dependent controls', async () => {
    const queue = new PostTurnControlQueue();
    const next = vi.fn();
    queue.enqueue('input', () => {
      throw new Error('control failed');
    });
    queue.enqueue('input', next);
    await expect(queue.drain('input')).rejects.toThrow('control failed');
    await expect(queue.drain('input')).resolves.toBeUndefined();
    expect(next).not.toHaveBeenCalled();
  });

  it('checks each deferred model switch against its captured epoch before execution', async () => {
    const queue = new PostTurnControlQueue();
    const { policy, makeAuto } = setup();
    const expectedEpoch = policy.view().policyEpoch;
    const switchModel = vi.fn();
    const binding = { expectedEpoch, currentEpoch: () => policy.view().policyEpoch };
    queue.enqueue('stale-before-drain', switchModel, binding);
    queue.enqueue('changes-during-drain', makeAuto, binding);
    queue.enqueue(
      'changes-during-drain',
      switchModel,
      () => binding.currentEpoch() === expectedEpoch,
    );

    await expect(queue.drain('changes-during-drain')).rejects.toMatchObject({
      error: { code: 'cancelled' },
    });
    await expect(queue.drain('stale-before-drain')).rejects.toMatchObject({
      error: { code: 'cancelled' },
    });
    expect(switchModel).not.toHaveBeenCalled();
    await expect(queue.drain('changes-during-drain')).resolves.toBeUndefined();
  });
});
