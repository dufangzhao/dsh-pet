import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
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

  it('retains pending local voice through remote completion and an out-of-date CAS', async () => {
    const dir = await profile();
    const options = hooks();
    const choice = await DeploymentChoiceController.create(dir, '', options);
    const completeAgent = () =>
      choice.complete({ connectionId: 'active' }, async () => ({ ok: true, value: null }));
    await choice.set('local');
    expect(await completeAgent()).toMatchObject({ value: { pendingLocalVoice: true } });
    const stale = await DeploymentChoiceController.create(dir, '', hooks());

    await choice.set('remote');
    expect(
      await choice.completeLocalVoiceSetup(async () => ({
        ok: true,
        value: new AbortController().signal,
      })),
    ).toMatchObject({ ok: false, error: { code: 'stale-owner' } });
    expect(await completeAgent()).toEqual({
      ok: true,
      value: { mode: 'remote', timestamp: expect.any(Number) },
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
      value: { mode: 'local', timestamp: expect.any(Number), pendingLocalVoice: true },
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
    const companion = { verifyAgentSetup: vi.fn(), verifyLocalVoiceSetup: vi.fn() };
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
