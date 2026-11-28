import { describe, expect, it } from 'vitest';

import { needsDeploymentChoice, readDeploymentChoice } from './use-deployment-choice.js';

function stored(mode: unknown, pending: { model?: unknown; voice?: unknown } = {}): unknown {
  const value: Record<string, unknown> = { mode, timestamp: 1 };
  if ('model' in pending) value['pendingLocalModel'] = pending.model;
  if ('voice' in pending) value['pendingLocalVoice'] = pending.voice;
  return { ok: true, value };
}

describe('readDeploymentChoice', () => {
  it('recognizes pending work only for explicitly marked local profiles', () => {
    expect(readDeploymentChoice(stored('local', { model: true }))).toEqual({
      mode: 'local',
      pendingLocalModel: true,
      pendingLocalVoice: false,
    });
    expect(readDeploymentChoice(stored('local', { model: true, voice: true }))).toEqual({
      mode: 'local',
      pendingLocalModel: true,
      pendingLocalVoice: true,
    });
    expect(readDeploymentChoice(stored('local'))).toEqual({
      mode: 'local',
      pendingLocalModel: false,
      pendingLocalVoice: false,
    });
    expect(readDeploymentChoice(stored('local', { model: 'true' }))?.pendingLocalModel).toBe(false);
    expect(readDeploymentChoice(stored('remote', { model: true, voice: true }))).toEqual({
      mode: 'remote',
      pendingLocalModel: false,
      pendingLocalVoice: false,
    });
    expect(readDeploymentChoice(stored('unset', { model: true, voice: true }))).toEqual({
      mode: 'unset',
      pendingLocalModel: false,
      pendingLocalVoice: false,
    });
  });

  it('keeps the voice step pending after the model is proven', () => {
    // A restart reads the same profile: the model marker is gone, voice is still owed.
    expect(readDeploymentChoice(stored('local', { voice: true }))).toEqual({
      mode: 'local',
      pendingLocalModel: false,
      pendingLocalVoice: true,
    });
    expect(readDeploymentChoice(stored('local', { voice: 'true' }))?.pendingLocalVoice).toBe(false);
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
