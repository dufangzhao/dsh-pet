import { describe, expect, it } from 'vitest';

import { needsDeploymentChoice, readDeploymentMode } from './use-deployment-choice.js';

function stored(mode: unknown): unknown {
  return { ok: true, value: { mode, timestamp: 1 } };
}

describe('readDeploymentMode', () => {
  it('reads the mode out of the agreed Result<DeploymentChoice>', () => {
    expect(readDeploymentMode(stored('unset'))).toBe('unset');
    expect(readDeploymentMode(stored('local'))).toBe('local');
    expect(readDeploymentMode(stored('remote'))).toBe('remote');
  });

  it('treats failures, bare values and unknown modes as unreadable', () => {
    expect(readDeploymentMode({ ok: false, error: { code: 'unavailable' } })).toBeNull();
    expect(readDeploymentMode({ mode: 'local', timestamp: 1 })).toBeNull();
    expect(readDeploymentMode('remote')).toBeNull();
    expect(readDeploymentMode(stored('cloud'))).toBeNull();
    expect(readDeploymentMode(undefined)).toBeNull();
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
