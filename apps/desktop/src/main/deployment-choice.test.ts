import { makeError } from '@pet/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FileConfigStore } from '@pet/host-kernel';
import { DeploymentChoiceController } from './deployment-choice.js';
import { handleDeploymentRequest } from './deployment-request.js';
import { pointsToLocalAgent } from './local-endpoint.js';

const roots: string[] = [];
afterEach(async () => {
  for (const dir of roots.splice(0)) {
    if (path.dirname(dir) !== tmpdir() || !path.basename(dir).startsWith('pet-deployment-'))
      throw new Error('Unsafe cleanup');
    await rm(dir, { recursive: true, force: true });
  }
});

async function profile(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'pet-deployment-'));
  roots.push(dir);
  return dir;
}

function hooks() {
  return { apply: vi.fn<(mode: 'local' | 'remote') => void>(), changed: vi.fn<() => void>() };
}

const trusted = {
  role: 'console' as const,
  senderId: 7,
  expectedId: 7,
  mainFrame: true,
  frameUrl: 'file:///console/index.html',
  expectedUrl: 'file:///console/index.html',
};

describe('pointsToLocalAgent', () => {
  it('accepts loopback endpoints only', () => {
    expect(pointsToLocalAgent('http://127.0.0.1:4317')).toBe(true);
    expect(pointsToLocalAgent('http://localhost:4317/')).toBe(true);
    expect(pointsToLocalAgent('https://localhost')).toBe(true);
    expect(pointsToLocalAgent('https://agent.example.com')).toBe(false);
    expect(pointsToLocalAgent('http://localhost.example.com')).toBe(false);
    expect(pointsToLocalAgent('http://127.0.0.1.example.com:4317')).toBe(false);
  });
});

describe('DeploymentChoiceController', () => {
  it('asks on a fresh profile, starts nothing, and keeps the answer across restarts', async () => {
    const dir = await profile();
    const first = hooks();
    const choice = await DeploymentChoiceController.create(dir, '', first);
    expect(choice.get()).toEqual({ ok: true, value: { mode: 'unset', timestamp: 0 } });
    expect(first.apply).not.toHaveBeenCalled();

    const saved = await choice.set('local');
    expect(saved.ok ? saved.value.mode : null).toBe('local');
    expect(first.apply).toHaveBeenCalledExactlyOnceWith('local');
    expect(first.changed).toHaveBeenCalledOnce();

    // The saved answer wins over whatever endpoint the next launch finds.
    const restarted = await DeploymentChoiceController.create(
      dir,
      'https://agent.example.com',
      hooks(),
    );
    expect(restarted.read()).toBe('local');
  });

  it('takes an endpoint saved before the question existed as the answer', async () => {
    const local = await DeploymentChoiceController.create(
      await profile(),
      'http://127.0.0.1:4317',
      hooks(),
    );
    const remote = await DeploymentChoiceController.create(
      await profile(),
      'https://agent.example.com',
      hooks(),
    );
    expect(local.get()).toEqual({
      ok: true,
      value: { mode: 'local', timestamp: expect.any(Number) },
    });
    expect(remote.get()).toEqual({
      ok: true,
      value: { mode: 'remote', timestamp: expect.any(Number) },
    });
  });

  it('reads an existing local record without opening another first-run step', async () => {
    const dir = await profile();
    const initial = await DeploymentChoiceController.create(dir, 'http://127.0.0.1:4317', hooks());
    const options = hooks();
    const reopened = await DeploymentChoiceController.create(dir, '', options);
    const complete = { ok: true, value: { mode: 'local', timestamp: expect.any(Number) } };
    expect(reopened.get()).toEqual(complete);
    expect(reopened.get()).toEqual(initial.get());
    expect(
      await reopened.completeLocalVoiceSetup(async () => ({
        ok: true,
        value: new AbortController().signal,
      })),
    ).toEqual(complete);
    expect(options.changed).not.toHaveBeenCalled();
  });

  it('maps pending local workspace to remote model setup across restart', async () => {
    const dir = await profile();
    const reopen = () => DeploymentChoiceController.create(dir, '', hooks());
    const choice = await reopen();
    await choice.set('local');
    expect(
      await choice.complete({ connectionId: 'local-session' }, async () => ({
        ok: true,
        value: null,
      })),
    ).toMatchObject({ value: { pendingLocalWorkspace: true } });
    const remote = await choice.set('remote');
    expect(remote).toEqual({
      ok: true,
      value: { mode: 'remote', timestamp: expect.any(Number), pendingRemoteModel: true },
    });
    expect((await reopen()).get()).toEqual(remote);
  });

  it('maps pending local voice to remote model setup and rejects an out-of-date CAS', async () => {
    const dir = await profile();
    const options = hooks();
    const choice = await DeploymentChoiceController.create(dir, '', options);
    const completeAgent = () =>
      choice.complete({ connectionId: 'active' }, async () => ({ ok: true, value: null }));
    const current = async (): Promise<{ ok: true; value: AbortSignal }> => ({
      ok: true,
      value: new AbortController().signal,
    });
    await choice.set('local');
    expect(await completeAgent()).toMatchObject({ value: { pendingLocalWorkspace: true } });
    expect(await choice.completeLocalVoiceSetup(current)).toMatchObject({
      ok: false,
      error: { code: 'not-ready' },
    });
    expect(await choice.completeLocalWorkspaceSetup(current)).toMatchObject({
      value: { pendingLocalVoice: true },
    });
    const stale = await DeploymentChoiceController.create(dir, '', hooks());

    const remote = await choice.set('remote');
    expect(remote).toEqual({
      ok: true,
      value: { mode: 'remote', timestamp: expect.any(Number), pendingRemoteModel: true },
    });
    expect((await DeploymentChoiceController.create(dir, '', hooks())).get()).toEqual(remote);
    expect(
      await choice.completeLocalVoiceSetup(async () => ({
        ok: true,
        value: new AbortController().signal,
      })),
    ).toMatchObject({ ok: false, error: { code: 'stale-owner' } });
    expect(await completeAgent()).toEqual({
      ok: true,
      value: { mode: 'remote', timestamp: expect.any(Number), pendingRemoteWorkspace: true },
    });
    expect(
      await stale.completeLocalVoiceSetup(async () => ({
        ok: true,
        value: new AbortController().signal,
      })),
    ).toMatchObject({ ok: false, error: { code: 'conflict' } });
    const reopened = await DeploymentChoiceController.create(dir, '', hooks());
    expect(reopened.get()).toEqual(choice.get());
    expect(await reopened.set('local')).toEqual({
      ok: true,
      value: { mode: 'local', timestamp: expect.any(Number), pendingLocalModel: true },
    });
  });

  it('resumes remote onboarding before connection and after model completion', async () => {
    const dir = await profile();
    const reopen = () => DeploymentChoiceController.create(dir, '', hooks());
    const target = { connectionId: 'remote-session' };
    const verify = vi.fn(async () => ({ ok: true, value: null }) as const);
    let choice = await reopen();
    const selected = await choice.set('remote');
    expect(selected).toMatchObject({ value: { mode: 'remote', pendingRemoteModel: true } });
    choice = await reopen();
    expect(choice.get()).toEqual(selected);
    expect(
      await choice.complete(target, async () => ({
        ok: false,
        error: makeError('not-ready', false),
      })),
    ).toMatchObject({ ok: false, error: { code: 'not-ready' } });
    expect((await reopen()).get()).toEqual(selected);
    const workspace = await choice.complete(target, verify);
    expect(workspace).toMatchObject({ value: { pendingRemoteWorkspace: true } });
    choice = await reopen();
    expect(choice.get()).toEqual(workspace);
    const reselected = await choice.set('remote');
    expect(reselected).toMatchObject({ value: { pendingRemoteWorkspace: true } });
    const complete = await choice.complete(target, verify);
    expect(complete).toEqual({
      ok: true,
      value: { mode: 'remote', timestamp: expect.any(Number) },
    });
    choice = await reopen();
    expect(await choice.complete(target, verify)).toEqual(complete);
    expect(await choice.set('local')).toEqual({
      ok: true,
      value: { mode: 'local', timestamp: expect.any(Number) },
    });
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it('projects legacy remote model progress and restores local model setup when switching back', async () => {
    const dir = await profile();
    const reopen = () => DeploymentChoiceController.create(dir, '', hooks());
    await reopen();
    const store = new FileConfigStore(path.join(dir, 'host-settings'));
    const owner = { pluginId: 'host.deployment-choice', instanceId: 'default' };
    expect(
      await store.compareAndSet(owner, 1, {
        ...owner,
        format: 1,
        schemaVersion: 1,
        revision: 2,
        data: { mode: 'remote', timestamp: 42, pendingLocalModel: true },
      }),
    ).toBe(true);
    const choice = await reopen();
    expect(choice.get()).toEqual({
      ok: true,
      value: { mode: 'remote', timestamp: 42, pendingRemoteModel: true },
    });
    expect(await choice.set('local')).toMatchObject({
      value: { mode: 'local', pendingLocalModel: true },
    });
    expect(await choice.set('remote')).toMatchObject({
      value: { mode: 'remote', pendingRemoteModel: true },
    });
    await choice.complete({ connectionId: 'remote-session' }, async () => ({
      ok: true,
      value: null,
    }));
    expect(await (await reopen()).set('local')).toMatchObject({
      value: { mode: 'local', pendingLocalModel: true },
    });
  });

  it('saves quick successive answers in order without a conflict', async () => {
    const options = hooks();
    const choice = await DeploymentChoiceController.create(await profile(), '', options);
    const [first, second] = await Promise.all([choice.set('remote'), choice.set('local')]);
    expect(first.ok && second.ok).toBe(true);
    expect(choice.read()).toBe('local');
    expect(options.apply.mock.calls).toEqual([['remote'], ['local']]);
    expect(options.changed).toHaveBeenCalledTimes(2);
  });
});

describe('handleDeploymentRequest', () => {
  it('lets the trusted windows read and save, and checks every argument', async () => {
    const options = hooks();
    const choice = await DeploymentChoiceController.create(await profile(), '', options);
    expect(await handleDeploymentRequest(trusted, 'getDeploymentChoice', [], choice)).toEqual({
      ok: true,
      value: { mode: 'unset', timestamp: 0 },
    });
    const invalid = [
      await handleDeploymentRequest(trusted, 'getDeploymentChoice', ['extra'], choice),
      await handleDeploymentRequest(trusted, 'setDeploymentChoice', [], choice),
      await handleDeploymentRequest(trusted, 'setDeploymentChoice', ['unset'], choice),
      await handleDeploymentRequest(trusted, 'setDeploymentChoice', ['cloud'], choice),
      await handleDeploymentRequest(trusted, 'setDeploymentChoice', ['local', 'extra'], choice),
    ];
    for (const result of invalid)
      expect(result.ok ? null : result.error.code).toBe('invalid-input');
    expect(options.apply).not.toHaveBeenCalled();

    const saved = await handleDeploymentRequest(trusted, 'setDeploymentChoice', ['remote'], choice);
    expect(saved.ok).toBe(true);
    expect(choice.read()).toBe('remote');
    expect(options.apply).toHaveBeenCalledExactlyOnceWith('remote');
  });

  it('accepts only the original trusted frame and exact target for voice completion', async () => {
    const choice = await DeploymentChoiceController.create(await profile(), '', hooks());
    await choice.set('local');
    const companion = {
      verifyAgentSetup: vi.fn(),
      verifyLocalWorkspaceSetup: vi.fn(),
      verifyLocalVoiceSetup: vi.fn(),
    };
    const target = { connectionId: 'active' };
    const submit = (source: typeof trusted, args: unknown[]) =>
      handleDeploymentRequest(source, 'completeLocalVoiceSetup', args, choice, companion);
    for (const args of [[], [target, 'extra'], [{ ...target, commandId: 'test' }]])
      expect(await submit(trusted, args)).toMatchObject({
        ok: false,
        error: { code: 'invalid-input' },
      });
    expect(await submit({ ...trusted, mainFrame: false }, [target])).toMatchObject({
      ok: false,
      error: { code: 'permission-denied' },
    });
    expect(companion.verifyLocalVoiceSetup).not.toHaveBeenCalled();
  });

  it('refuses any other frame', async () => {
    const choice = await DeploymentChoiceController.create(await profile(), '', hooks());
    const result = await handleDeploymentRequest(
      { ...trusted, frameUrl: 'https://evil.example/' },
      'setDeploymentChoice',
      ['local'],
      choice,
    );
    expect(result.ok ? null : result.error.code).toBe('permission-denied');
    expect(choice.read()).toBe('unset');
  });
});
