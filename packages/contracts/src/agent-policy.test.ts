import { describe, expect, it } from 'vitest';
import {
  AGENT_APPROVAL_POLICIES,
  AGENT_EXECUTION_SCOPES,
  AGENT_PERMISSION_PRESETS,
  agentPresetToDials,
  deriveAgentPermissionPreset,
} from './index.js';
import {
  validateAgentPermissionPolicyUpdateCommand,
  validateAgentPermissionPolicyView,
  validateDesktopAgentPolicyUpdateCommand,
} from './validation/index.js';

describe('Agent permission presets', () => {
  it('derives the preset for each combination of scope and approval', () => {
    expect(
      AGENT_EXECUTION_SCOPES.map((scope) =>
        AGENT_APPROVAL_POLICIES.map((approval) => deriveAgentPermissionPreset(scope, approval)),
      ),
    ).toEqual([
      ['safe-readonly', 'custom', 'custom'],
      ['workspace-ask', 'workspace-auto', 'custom'],
      ['full-access', 'custom', 'full-access'],
    ]);
  });

  it('round-trips every named preset and retains approvals when selecting full access', () => {
    for (const preset of AGENT_PERMISSION_PRESETS) {
      const { scope, approval } = agentPresetToDials(preset);
      expect(deriveAgentPermissionPreset(scope, approval)).toBe(preset);
    }
    expect(agentPresetToDials('full-access')).toEqual({ scope: 'full-access', approval: 'ask' });
  });
});

describe('Agent permission DTOs', () => {
  const dials = {
    scope: 'workspace-write',
    approval: 'auto-workspace',
    networkPolicy: 'ask',
  };
  const view = {
    ...dials,
    workspaceRoot: null,
    preset: 'workspace-auto',
    policyEpoch: 1,
    revision: 0,
  };
  const command = { ...dials, workspaceRoot: 'C:\\项目', expectedRevision: 0 };

  it('accepts a consistent policy and rejects a forged preset or unsafe counter', () => {
    expect(validateAgentPermissionPolicyView(view)).toEqual({ ok: true, value: view });
    expect(validateAgentPermissionPolicyView({ ...view, preset: 'full-access' }).ok).toBe(false);
    expect(validateAgentPermissionPolicyView({ ...view, policyEpoch: 2 ** 53 }).ok).toBe(false);
  });

  it('requires CAS, closes the shape and leaves confirmation to the policy owner', () => {
    expect(validateAgentPermissionPolicyUpdateCommand(command).ok).toBe(true);
    expect(
      validateAgentPermissionPolicyUpdateCommand({
        ...command,
        scope: 'full-access',
        confirmFullAccess: true,
      }).ok,
    ).toBe(true);
    expect(validateAgentPermissionPolicyUpdateCommand({ ...dials, workspaceRoot: null }).ok).toBe(
      false,
    );
    expect(
      validateAgentPermissionPolicyUpdateCommand({ ...command, preset: 'workspace-auto' }).ok,
    ).toBe(false);
  });

  it('keeps renderer policy updates separate from the native folder picker', () => {
    expect(validateDesktopAgentPolicyUpdateCommand({ ...dials, expectedRevision: 0 }).ok).toBe(
      true,
    );
    expect(validateDesktopAgentPolicyUpdateCommand(command).ok).toBe(false);
  });
});
