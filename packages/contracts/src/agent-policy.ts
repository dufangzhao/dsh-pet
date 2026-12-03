/** Effective Agent policy, independent of host plugin permissions. */
export const AGENT_EXECUTION_SCOPES = ['read-only', 'workspace-write', 'full-access'] as const;
export const AGENT_APPROVAL_POLICIES = ['ask', 'auto-workspace', 'never'] as const;
export const AGENT_NETWORK_POLICIES = ['deny', 'ask', 'allow'] as const;
export const AGENT_PERMISSION_PRESETS = [
  'safe-readonly',
  'workspace-ask',
  'workspace-auto',
  'full-access',
] as const;
export const AGENT_TOOL_RISK_TIERS = [
  'read-workspace',
  'read-outside',
  'write-workspace',
  'write-outside',
  'exec-workspace',
  'exec-outside',
  'network',
  'host-effect',
] as const;

export type AgentExecutionScope = (typeof AGENT_EXECUTION_SCOPES)[number];
export type AgentApprovalPolicy = (typeof AGENT_APPROVAL_POLICIES)[number];
export type AgentNetworkPolicy = (typeof AGENT_NETWORK_POLICIES)[number];
export type AgentPermissionPreset = (typeof AGENT_PERMISSION_PRESETS)[number];
export type AgentPermissionPresetOrCustom = AgentPermissionPreset | 'custom';
export type AgentToolRiskTier = (typeof AGENT_TOOL_RISK_TIERS)[number];

export interface AgentPermissionDials {
  readonly scope: AgentExecutionScope;
  readonly approval: AgentApprovalPolicy;
}

const presetDials: Readonly<Record<AgentPermissionPreset, AgentPermissionDials>> = {
  'safe-readonly': { scope: 'read-only', approval: 'ask' },
  'workspace-ask': { scope: 'workspace-write', approval: 'ask' },
  'workspace-auto': { scope: 'workspace-write', approval: 'auto-workspace' },
  'full-access': { scope: 'full-access', approval: 'ask' },
};

export function deriveAgentPermissionPreset(
  scope: AgentExecutionScope,
  approval: AgentApprovalPolicy,
): AgentPermissionPresetOrCustom {
  if (scope === 'full-access' && approval === 'never') return 'full-access';
  return (
    AGENT_PERMISSION_PRESETS.find(
      (preset) => presetDials[preset].scope === scope && presetDials[preset].approval === approval,
    ) ?? 'custom'
  );
}

/** Selecting full access keeps one-shot approvals enabled by default. */
export function agentPresetToDials(preset: AgentPermissionPreset): AgentPermissionDials {
  return { ...presetDials[preset] };
}

export interface AgentPermissionPolicyView extends AgentPermissionDials {
  readonly workspaceRoot: string | null;
  readonly preset: AgentPermissionPresetOrCustom;
  readonly networkPolicy: AgentNetworkPolicy;
  readonly policyEpoch: number;
  readonly revision: number;
}

export interface AgentPermissionPolicyUpdateCommand extends AgentPermissionDials {
  readonly workspaceRoot: string | null;
  readonly networkPolicy: AgentNetworkPolicy;
  readonly expectedRevision: number;
  readonly confirmFullAccess?: boolean;
}
