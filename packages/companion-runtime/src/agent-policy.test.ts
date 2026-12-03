import { mkdtempDisposable, mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  AGENT_NETWORK_POLICIES,
  AGENT_TOOL_RISK_TIERS,
  makeError,
  type AgentPermissionPolicyUpdateCommand,
  type AgentPermissionPolicyView,
} from '@pet/contracts';
import { describe, expect, it, vi } from 'vitest';
import {
  AgentPermissionPolicyManager,
  evaluateAgentAction,
  resolveWorkspacePath,
  type AgentPermissionPolicyStore,
} from './agent-policy.js';

describe('evaluateAgentAction', () => {
  const localRisks = AGENT_TOOL_RISK_TIERS.filter((tier) => tier !== 'network');
  const onlyWorkspaceReads = ['allow', 'deny', 'deny', 'deny', 'deny', 'deny', 'deny'];
  const workspaceAsk = ['allow', 'deny', 'ask', 'deny', 'ask', 'deny', 'ask'];
  const workspaceAuto = ['allow', 'deny', 'allow', 'deny', 'ask', 'deny', 'allow'];
  const workspaceNever = ['allow', 'deny', 'allow', 'deny', 'allow', 'deny', 'allow'];
  const fullAsk = ['allow', 'ask', 'ask', 'ask', 'ask', 'ask', 'ask'];
  const fullAuto = ['allow', 'ask', 'allow', 'ask', 'allow', 'ask', 'allow'];

  it.each([
    ['read-only', 'ask', onlyWorkspaceReads, onlyWorkspaceReads],
    ['read-only', 'auto-workspace', onlyWorkspaceReads, onlyWorkspaceReads],
    ['read-only', 'never', onlyWorkspaceReads, onlyWorkspaceReads],
    ['workspace-write', 'ask', workspaceAsk, workspaceAsk],
    ['workspace-write', 'auto-workspace', workspaceAuto, workspaceAsk],
    ['workspace-write', 'never', workspaceNever, workspaceNever],
    ['full-access', 'ask', fullAsk, fullAsk],
    ['full-access', 'auto-workspace', fullAuto, fullAsk],
    ['full-access', 'never', localRisks.map(() => 'allow'), localRisks.map(() => 'allow')],
  ] as const)('applies %s with %s to every risk tier', (scope, approval, safe, destructive) => {
    for (const networkPolicy of AGENT_NETWORK_POLICIES) {
      const policy = { scope, approval, networkPolicy };
      expect(localRisks.map((tier) => evaluateAgentAction(policy, tier))).toEqual(safe);
      expect(
        localRisks.map((tier) => evaluateAgentAction(policy, tier, { destructive: true })),
      ).toEqual(destructive);
      expect(evaluateAgentAction(policy, 'network')).toBe(networkPolicy);
      expect(evaluateAgentAction(policy, 'network', { destructive: true })).toBe(networkPolicy);
    }
  });

  it('requires isolation and a non-destructive classification for automatic workspace execution', () => {
    const policy = {
      scope: 'workspace-write',
      approval: 'auto-workspace',
      networkPolicy: 'ask',
    } as const;
    expect(evaluateAgentAction(policy, 'exec-workspace', { processIsolated: false })).toBe('ask');
    expect(evaluateAgentAction(policy, 'exec-workspace', { processIsolated: true })).toBe('allow');
    expect(
      evaluateAgentAction(policy, 'exec-workspace', { processIsolated: true, destructive: true }),
    ).toBe('ask');
  });
});

const command: AgentPermissionPolicyUpdateCommand = {
  workspaceRoot: null,
  scope: 'workspace-write',
  approval: 'ask',
  networkPolicy: 'ask',
  expectedRevision: 1,
};

describe('AgentPermissionPolicyManager', () => {
  it('requires explicit full-access confirmation and advances both counters only for changes', async () => {
    const policy = new AgentPermissionPolicyManager();
    const listener = vi.fn();
    const unsubscribe = policy.subscribe(listener);
    expect(policy.view()).toEqual({
      workspaceRoot: null,
      scope: 'workspace-write',
      approval: 'ask',
      networkPolicy: 'ask',
      preset: 'workspace-ask',
      policyEpoch: 1,
      revision: 1,
    });
    expect(
      await policy.update({ ...command, scope: 'full-access', confirmFullAccess: false }),
    ).toMatchObject({ ok: false, error: { code: 'permission-denied' } });
    expect(await policy.update(command)).toEqual({ ok: true, value: policy.view() });
    expect(listener).not.toHaveBeenCalled();

    const workspaceRoot = path.resolve('workspace');
    expect(await policy.update({ ...command, workspaceRoot })).toMatchObject({
      ok: true,
      value: { workspaceRoot, policyEpoch: 2, revision: 2 },
    });
    expect(
      await policy.update({
        ...command,
        workspaceRoot,
        approval: 'auto-workspace',
        expectedRevision: 2,
      }),
    ).toMatchObject({ ok: true, value: { preset: 'workspace-auto', policyEpoch: 3, revision: 3 } });
    expect(
      await policy.update({
        ...command,
        workspaceRoot,
        approval: 'auto-workspace',
        networkPolicy: 'deny',
        expectedRevision: 3,
      }),
    ).toMatchObject({ ok: true, value: { policyEpoch: 4, revision: 4 } });
    expect(
      await policy.update({
        ...command,
        workspaceRoot,
        approval: 'auto-workspace',
        networkPolicy: 'deny',
        scope: 'full-access',
        confirmFullAccess: true,
        expectedRevision: 4,
      }),
    ).toMatchObject({ ok: true, value: { preset: 'custom', policyEpoch: 5, revision: 5 } });
    expect(listener.mock.calls.map(([view]) => view.policyEpoch)).toEqual([2, 3, 4, 5]);
    expect(Object.isFrozen(policy.view())).toBe(true);

    unsubscribe();
    await policy.update({ ...command, expectedRevision: 5 });
    expect(listener).toHaveBeenCalledTimes(4);
  });

  it.each(['workspace-write', 'full-access'] as const)(
    'requires confirmation to turn off approvals in %s',
    async (scope) => {
      const policy = new AgentPermissionPolicyManager();
      expect((await policy.update({ ...command, scope, confirmFullAccess: true })).ok).toBe(true);
      const before = policy.view();
      const change = {
        ...command,
        scope,
        approval: 'never' as const,
        expectedRevision: before.revision,
      };
      const listener = vi.fn();
      policy.subscribe(listener);

      expect(await policy.update(change)).toMatchObject({
        ok: false,
        error: { code: 'permission-denied' },
      });
      expect(policy.view()).toBe(before);
      expect(listener).not.toHaveBeenCalled();
      expect(await policy.update({ ...change, confirmFullAccess: true })).toMatchObject({
        ok: true,
        value: {
          approval: 'never',
          revision: before.revision + 1,
          policyEpoch: before.policyEpoch + 1,
        },
      });
      expect(listener).toHaveBeenCalledExactlyOnceWith(policy.view());
    },
  );

  it('serializes CAS writes, publishes after persistence and restores the saved policy', async () => {
    let stored: AgentPermissionPolicyView | null = null;
    let release!: () => void;
    const persist = new Promise<void>((resolve) => {
      release = resolve;
    });
    const store: AgentPermissionPolicyStore = {
      read: async () => ({ ok: true, value: stored }),
      write: vi.fn<AgentPermissionPolicyStore['write']>(async (view) => {
        await persist;
        stored = view;
        return { ok: true, value: null };
      }),
    };
    const policy = await AgentPermissionPolicyManager.open(store);
    const observed = vi.fn();
    policy.subscribe(observed);
    const first = policy.update({ ...command, networkPolicy: 'deny' });
    const conflicting = policy.update({ ...command, approval: 'auto-workspace' });
    await Promise.resolve();
    expect(policy.view().revision).toBe(1);
    expect(observed).not.toHaveBeenCalled();
    release();
    expect(await first).toMatchObject({ ok: true, value: { revision: 2, networkPolicy: 'deny' } });
    expect(await conflicting).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(store.write).toHaveBeenCalledExactlyOnceWith(policy.view(), 1);
    expect(observed).toHaveBeenCalledExactlyOnceWith(policy.view());
    expect((await AgentPermissionPolicyManager.open(store)).view()).toEqual(policy.view());
  });

  it('preserves authority when persistence declines a write', async () => {
    const policy = await AgentPermissionPolicyManager.open({
      read: async () => ({ ok: true, value: null }),
      write: async () => ({ ok: false, error: makeError('unavailable') }),
    });
    const observed = vi.fn();
    policy.subscribe(observed);
    expect(await policy.update({ ...command, networkPolicy: 'allow' })).toMatchObject({
      ok: false,
      error: { code: 'unavailable' },
    });
    expect(policy.view()).toMatchObject({ networkPolicy: 'ask', policyEpoch: 1, revision: 1 });
    expect(observed).not.toHaveBeenCalled();
  });
});

describe('resolveWorkspacePath', () => {
  const linkDirectory = (target: string, link: string) =>
    symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');
  const denied = { error: { code: 'permission-denied' } };

  it('checks physical containment and resolves the nearest existing ancestor for new entries', async () => {
    await using fixture = await mkdtempDisposable(
      path.join(await realpath(tmpdir()), 'agent-path-'),
    );
    const workspace = path.join(fixture.path, 'Workspace');
    const outside = path.join(fixture.path, 'Workspace-sibling');
    await Promise.all([mkdir(workspace), mkdir(outside)]);
    const target = path.join(workspace, 'File.txt');
    await writeFile(target, 'fixture');
    await expect(resolveWorkspacePath(workspace, '.')).resolves.toBe(workspace);
    await expect(resolveWorkspacePath(workspace, target)).resolves.toBe(target);
    if (process.platform === 'win32') {
      await expect(resolveWorkspacePath(workspace, target.toLowerCase())).resolves.toBe(target);
    }
    const future = path.join('new', 'nested', 'file.txt');
    await expect(resolveWorkspacePath(workspace, future, { allowMissingLeaf: true })).resolves.toBe(
      path.join(workspace, future),
    );
    await expect(resolveWorkspacePath(workspace, future)).rejects.toMatchObject({
      error: { code: 'invalid-input' },
    });
    await expect(
      resolveWorkspacePath(workspace, path.join(target, 'child'), { allowMissingLeaf: true }),
    ).rejects.toMatchObject({ error: { code: 'invalid-input' } });
    await expect(
      resolveWorkspacePath(workspace, path.join('..', 'outside'), { allowMissingLeaf: true }),
    ).rejects.toMatchObject(denied);
    await expect(
      resolveWorkspacePath(workspace, path.join(outside, 'outside.txt'), {
        allowMissingLeaf: true,
      }),
    ).rejects.toMatchObject(denied);
  });

  it('accepts an internal link and refuses links leaving the workspace, including links back in', async () => {
    await using fixture = await mkdtempDisposable(
      path.join(await realpath(tmpdir()), 'agent-links-'),
    );
    const workspace = path.join(fixture.path, 'work');
    const inside = path.join(workspace, 'real');
    const outside = path.join(fixture.path, 'other');
    await Promise.all([mkdir(inside, { recursive: true }), mkdir(outside)]);
    await writeFile(path.join(inside, 'file.txt'), 'fixture');
    await linkDirectory(inside, path.join(workspace, 'safe'));
    await linkDirectory(outside, path.join(workspace, 'escape'));
    await linkDirectory(inside, path.join(outside, 'back'));
    await linkDirectory(path.join(outside, 'back'), path.join(workspace, 'indirect'));

    await expect(resolveWorkspacePath(workspace, path.join('safe', 'file.txt'))).resolves.toBe(
      path.join(inside, 'file.txt'),
    );
    await expect(
      resolveWorkspacePath(workspace, path.join('safe', 'new', 'file.txt'), {
        allowMissingLeaf: true,
      }),
    ).resolves.toBe(path.join(inside, 'new', 'file.txt'));
    await expect(
      resolveWorkspacePath(workspace, path.join('escape', 'new'), { allowMissingLeaf: true }),
    ).rejects.toMatchObject(denied);
    await expect(
      resolveWorkspacePath(workspace, path.join('escape', 'back', 'file.txt')),
    ).rejects.toMatchObject(denied);
    await expect(
      resolveWorkspacePath(workspace, path.join('indirect', 'file.txt')),
    ).rejects.toMatchObject(denied);
    await expect(resolveWorkspacePath(path.join(workspace, 'escape'), '.')).rejects.toMatchObject(
      denied,
    );
  });

  it.runIf(process.platform === 'win32')(
    'refuses other drives, drive-relative input and special paths',
    async () => {
      const workspace = await realpath(tmpdir());
      const otherDrive = path.parse(workspace).root.toUpperCase().startsWith('Z:') ? 'Y:' : 'Z:';
      await expect(
        resolveWorkspacePath(workspace, `${otherDrive}\\file.txt`, { allowMissingLeaf: true }),
      ).rejects.toMatchObject(denied);
      for (const target of [`${otherDrive}file.txt`, 'NUL.txt', 'file.txt:stream', 'new. ']) {
        await expect(
          resolveWorkspacePath(workspace, target, { allowMissingLeaf: true }),
        ).rejects.toMatchObject({ error: { code: 'invalid-input' } });
      }
    },
  );
});
