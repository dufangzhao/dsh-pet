import { describe, expect, it } from 'vitest';

import { needsDeploymentChoice, readDeploymentChoice } from './use-deployment-choice.js';

function stored(
  mode: unknown,
  pending: {
    model?: unknown;
    workspace?: unknown;
    voice?: unknown;
    remoteModel?: unknown;
    remoteWorkspace?: unknown;
  } = {},
): unknown {
  const value: Record<string, unknown> = { mode, timestamp: 1 };
  if ('model' in pending) value['pendingLocalModel'] = pending.model;
  if ('workspace' in pending) value['pendingLocalWorkspace'] = pending.workspace;
  if ('voice' in pending) value['pendingLocalVoice'] = pending.voice;
  if ('remoteModel' in pending) value['pendingRemoteModel'] = pending.remoteModel;
  if ('remoteWorkspace' in pending) value['pendingRemoteWorkspace'] = pending.remoteWorkspace;
  return { ok: true, value };
}

const none = { pendingRemoteModel: false, pendingRemoteWorkspace: false };

describe('readDeploymentChoice', () => {
  it('recognizes pending work only for explicitly marked local profiles', () => {
    expect(readDeploymentChoice(stored('local', { model: true }))).toEqual({
      mode: 'local',
      pendingLocalModel: true,
      pendingLocalWorkspace: false,
      pendingLocalVoice: false,
      ...none,
    });
    expect(readDeploymentChoice(stored('local', { model: true, voice: true }))).toEqual({
      mode: 'local',
      pendingLocalModel: true,
      pendingLocalWorkspace: false,
      pendingLocalVoice: true,
      ...none,
    });
    expect(readDeploymentChoice(stored('local'))).toEqual({
      mode: 'local',
      pendingLocalModel: false,
      pendingLocalWorkspace: false,
      pendingLocalVoice: false,
      ...none,
    });
    expect(readDeploymentChoice(stored('local', { model: 'true' }))?.pendingLocalModel).toBe(false);
    expect(
      readDeploymentChoice(stored('remote', { model: true, workspace: true, voice: true })),
    ).toEqual({
      mode: 'remote',
      pendingLocalModel: false,
      pendingLocalWorkspace: false,
      pendingLocalVoice: false,
      ...none,
    });
    expect(
      readDeploymentChoice(stored('unset', { model: true, workspace: true, voice: true })),
    ).toEqual({
      mode: 'unset',
      pendingLocalModel: false,
      pendingLocalWorkspace: false,
      pendingLocalVoice: false,
      ...none,
    });
  });

  it('keeps the workspace step pending after the model is proven', () => {
    // Step 2 已收口、工作区还没选：重启后直接回到 Step 3。
    expect(readDeploymentChoice(stored('local', { workspace: true }))).toEqual({
      mode: 'local',
      pendingLocalModel: false,
      pendingLocalWorkspace: true,
      pendingLocalVoice: false,
      ...none,
    });
    expect(
      readDeploymentChoice(stored('local', { workspace: 'true' }))?.pendingLocalWorkspace,
    ).toBe(false);
  });

  it('keeps the voice step pending after the workspace is bound', () => {
    // A restart reads the same profile: the model marker is gone, voice is still owed.
    expect(readDeploymentChoice(stored('local', { voice: true }))).toEqual({
      mode: 'local',
      pendingLocalModel: false,
      pendingLocalWorkspace: false,
      pendingLocalVoice: true,
      ...none,
    });
    expect(readDeploymentChoice(stored('local', { voice: 'true' }))?.pendingLocalVoice).toBe(false);
  });

  it('远端待补标记只认 remote，且与本地标记互不冒充', () => {
    expect(readDeploymentChoice(stored('remote', { remoteModel: true }))).toMatchObject({
      mode: 'remote',
      pendingRemoteModel: true,
      pendingRemoteWorkspace: false,
      pendingLocalModel: false,
    });
    expect(
      readDeploymentChoice(stored('remote', { remoteModel: true, remoteWorkspace: true })),
    ).toMatchObject({ pendingRemoteModel: true, pendingRemoteWorkspace: true });
    expect(readDeploymentChoice(stored('remote', { remoteWorkspace: 'true' }))).toMatchObject({
      pendingRemoteWorkspace: false,
    });
    // 本地档案里残留的远端标记不算数：模式对不上就不该把远端引导翻出来。
    expect(readDeploymentChoice(stored('local', { remoteModel: true }))).toMatchObject({
      pendingRemoteModel: false,
      pendingRemoteWorkspace: false,
    });
    // 已完成的远端档案：两个标记都不在，重启后不该再弹引导。
    expect(readDeploymentChoice(stored('remote'))).toMatchObject(none);
  });

  it('treats failures, bare values and unknown modes as unreadable', () => {
    expect(readDeploymentChoice({ ok: false, error: { code: 'unavailable' } })).toBeNull();
    expect(readDeploymentChoice({ mode: 'local', timestamp: 1 })).toBeNull();
    expect(readDeploymentChoice('remote')).toBeNull();
    expect(readDeploymentChoice(stored('cloud'))).toBeNull();
    expect(readDeploymentChoice(undefined)).toBeNull();
  });
});

describe('needsDeploymentChoice', () => {
  it('asks only once Main has answered unset', () => {
    expect(needsDeploymentChoice({ available: true, loading: false, mode: 'unset' })).toBe(true);
    expect(needsDeploymentChoice({ available: true, loading: true, mode: 'unset' })).toBe(false);
    expect(needsDeploymentChoice({ available: true, loading: false, mode: null })).toBe(false);
    expect(needsDeploymentChoice({ available: true, loading: false, mode: 'local' })).toBe(false);
    expect(needsDeploymentChoice({ available: true, loading: false, mode: 'remote' })).toBe(false);
  });

  it('never asks without the companion bridge', () => {
    expect(needsDeploymentChoice({ available: false, loading: false, mode: 'unset' })).toBe(false);
  });
});
