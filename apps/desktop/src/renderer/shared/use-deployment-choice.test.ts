import { describe, expect, it } from 'vitest';

import { needsDeploymentChoice, readDeploymentChoice } from './use-deployment-choice.js';

function stored(mode: unknown, pendingLocalModel?: unknown): unknown {
  return { ok: true, value: { mode, timestamp: 1, pendingLocalModel } };
}

describe('readDeploymentChoice', () => {
  it('recognizes a pending model only for explicitly marked local profiles', () => {
    expect(readDeploymentChoice(stored('local', true))).toEqual({
      mode: 'local',
      pendingLocalModel: true,
    });
    expect(readDeploymentChoice(stored('local'))).toEqual({
      mode: 'local',
      pendingLocalModel: false,
    });
    expect(readDeploymentChoice(stored('local', 'true'))?.pendingLocalModel).toBe(false);
    expect(readDeploymentChoice(stored('remote', true))).toEqual({
      mode: 'remote',
      pendingLocalModel: false,
    });
    expect(readDeploymentChoice(stored('unset', true))).toEqual({
      mode: 'unset',
      pendingLocalModel: false,
    });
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
