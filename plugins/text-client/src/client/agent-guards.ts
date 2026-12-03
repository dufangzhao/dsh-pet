import {
  AGENT_APPROVAL_POLICIES,
  AGENT_AUDIT_EVENTS,
  AGENT_EXECUTION_SCOPES,
  AGENT_NETWORK_POLICIES,
  AGENT_TOOL_ACTIVITY_STATUSES,
  AGENT_TOOL_RISK_TIERS,
  SKILL_SOURCE_TIERS,
  deriveAgentPermissionPreset,
  isCompanionRecordId,
  isKernelErrorCode,
  isSkillName,
  type AgentApprovalPrompt,
  type AgentAuditEntry,
  type AgentAuditPage,
  type AgentInteractivePrompt,
  type AgentPermissionPolicyView,
  type AgentSkillCatalogEntry,
  type AgentSkillCatalogView,
  type AgentToolActivityView,
  type CompanionSnapshot,
} from '@pet/contracts';
import {
  boundedText,
  hasControl,
  isCount,
  isFlag,
  isOneOf,
  isRecord,
  isText,
  parseUniqueList,
  type Fields,
} from './guard-values.js';
import { parseImageCatalog } from './model-guards.js';

export const AGENT_CHANGES = ['approval', 'prompt', 'tool', 'policy', 'skill'] as const;
export type AgentChange = (typeof AGENT_CHANGES)[number];
// Fits all 128 schema-bounded entries, including UTF-8 and JSON escapes.
export const SKILL_CATALOG_MAX_RESPONSE_BYTES = 3 * 1024 * 1024;

const isDigest = (value: unknown): value is string =>
  isText(value) && /^[a-f0-9]{64}$/u.test(value);
const isTime = (value: unknown): value is number => isCount(value) && value <= 8.64e15;
const isPathText = (value: unknown): value is string =>
  boundedText(value, 4096) && !hasControl(value);

export function parseAgentPolicy(value: unknown): AgentPermissionPolicyView | null {
  if (!isRecord(value)) return null;
  const { workspaceRoot, scope, approval, networkPolicy, preset, policyEpoch, revision } = value;
  if (
    (workspaceRoot !== null && !isPathText(workspaceRoot)) ||
    !isOneOf(AGENT_EXECUTION_SCOPES, scope) ||
    !isOneOf(AGENT_APPROVAL_POLICIES, approval) ||
    !isOneOf(AGENT_NETWORK_POLICIES, networkPolicy) ||
    !isCount(policyEpoch) ||
    !isCount(revision)
  )
    return null;
  const derived = deriveAgentPermissionPreset(scope, approval);
  return preset === derived
    ? { workspaceRoot, scope, approval, networkPolicy, preset: derived, policyEpoch, revision }
    : null;
}

function parseApproval(value: unknown): AgentApprovalPrompt | null {
  if (!isRecord(value)) return null;
  const {
    approvalId,
    taskId,
    inputId,
    toolName,
    riskTier,
    summary,
    target,
    detail,
    actionDigest,
    policyEpoch,
    createdAt,
    expiresAt,
  } = value;
  if (
    !isCompanionRecordId(approvalId) ||
    !isCompanionRecordId(taskId) ||
    !isCompanionRecordId(inputId) ||
    !boundedText(toolName, 64) ||
    !isOneOf(AGENT_TOOL_RISK_TIERS, riskTier) ||
    !boundedText(summary, 512) ||
    !boundedText(target, 16000, 0) ||
    !boundedText(detail, 16000, 0) ||
    !isDigest(actionDigest) ||
    !isCount(policyEpoch) ||
    !isTime(createdAt) ||
    !isTime(expiresAt) ||
    createdAt >= expiresAt
  )
    return null;
  return {
    approvalId,
    taskId,
    inputId,
    toolName,
    riskTier,
    summary,
    target,
    detail,
    actionDigest,
    policyEpoch,
    createdAt,
    expiresAt,
  };
}

function parsePrompt(value: unknown): AgentInteractivePrompt | null {
  if (!isRecord(value)) return null;
  const {
    promptId,
    kind,
    taskId,
    inputId,
    question,
    options,
    allowFreeText,
    suggestedPath,
    createdAt,
    expiresAt,
  } = value;
  if (
    !isCompanionRecordId(promptId) ||
    !isCompanionRecordId(taskId) ||
    !isCompanionRecordId(inputId) ||
    !boundedText(question, 2048) ||
    !isTime(createdAt) ||
    !isTime(expiresAt) ||
    createdAt >= expiresAt
  )
    return null;
  const common = { promptId, taskId, inputId, question, createdAt, expiresAt };
  if (kind === 'workspace-pick') {
    if (
      options !== undefined ||
      allowFreeText !== undefined ||
      (suggestedPath !== undefined && !isPathText(suggestedPath))
    )
      return null;
    return { ...common, kind, ...(suggestedPath === undefined ? {} : { suggestedPath }) };
  }
  if (
    kind !== 'ask-user' ||
    suggestedPath !== undefined ||
    (allowFreeText !== undefined && !isFlag(allowFreeText))
  )
    return null;
  const choices =
    options === undefined
      ? undefined
      : parseUniqueList(
          options,
          (item) => (boundedText(item, 256) ? item : null),
          (item) => item,
          12,
        );
  if (
    choices === null ||
    (choices !== undefined && !choices.length) ||
    (allowFreeText === false && choices === undefined)
  )
    return null;
  return {
    ...common,
    kind,
    ...(choices === undefined ? {} : { options: choices }),
    ...(allowFreeText === undefined ? {} : { allowFreeText }),
  };
}

function parseActivity(value: unknown): AgentToolActivityView | null {
  if (!isRecord(value)) return null;
  const { callId, taskId, toolName, label, status, startedAt, updatedAt } = value;
  if (
    !isCompanionRecordId(callId) ||
    !isCompanionRecordId(taskId) ||
    !boundedText(toolName, 64) ||
    !boundedText(label, 512) ||
    !isOneOf(AGENT_TOOL_ACTIVITY_STATUSES, status) ||
    !isTime(startedAt) ||
    !isTime(updatedAt) ||
    startedAt > updatedAt
  )
    return null;
  return { callId, taskId, toolName, label, status, startedAt, updatedAt };
}

function parseAuditEntry(value: unknown): AgentAuditEntry | null {
  if (!isRecord(value)) return null;
  const {
    id,
    at,
    taskId,
    inputId,
    toolName,
    riskTier,
    event,
    policyEpoch,
    callId,
    approvalId,
    targetHash,
    errorCode,
  } = value;
  if (
    !isCompanionRecordId(id) ||
    !isTime(at) ||
    !isCompanionRecordId(taskId) ||
    !isCompanionRecordId(inputId) ||
    !boundedText(toolName, 64) ||
    !isOneOf(AGENT_TOOL_RISK_TIERS, riskTier) ||
    !isOneOf(AGENT_AUDIT_EVENTS, event) ||
    !isCount(policyEpoch) ||
    (callId !== undefined && !isCompanionRecordId(callId)) ||
    (approvalId !== undefined && !isCompanionRecordId(approvalId)) ||
    (targetHash !== undefined && !isDigest(targetHash)) ||
    (errorCode !== undefined && !isKernelErrorCode(errorCode))
  )
    return null;
  return {
    id,
    at,
    taskId,
    inputId,
    toolName,
    riskTier,
    event,
    policyEpoch,
    ...(callId === undefined ? {} : { callId }),
    ...(approvalId === undefined ? {} : { approvalId }),
    ...(targetHash === undefined ? {} : { targetHash }),
    ...(errorCode === undefined ? {} : { errorCode }),
  };
}

export function parseAgentAudit(value: unknown): AgentAuditPage | null {
  if (!isRecord(value)) return null;
  const { entries, next } = value;
  const parsed = parseUniqueList(entries, parseAuditEntry, ({ id }) => id, 100);
  return parsed && (next === null || boundedText(next, 256)) ? { entries: parsed, next } : null;
}

function parseSkill(value: unknown): AgentSkillCatalogEntry | null {
  if (!isRecord(value)) return null;
  const { name, description, sourceTier, enabled, valid, license, compatibility, error } = value;
  if (
    !isSkillName(name) ||
    !boundedText(description, 1024, 0) ||
    /[<>]/u.test(description) ||
    !isOneOf(SKILL_SOURCE_TIERS, sourceTier) ||
    !isFlag(enabled) ||
    !isFlag(valid) ||
    (valid && !description.trim()) ||
    (license !== undefined && !boundedText(license, 256)) ||
    (compatibility !== undefined && !boundedText(compatibility, 500)) ||
    (error !== undefined && !boundedText(error, 1024))
  )
    return null;
  return {
    name,
    description,
    sourceTier,
    enabled,
    valid,
    ...(license === undefined ? {} : { license }),
    ...(compatibility === undefined ? {} : { compatibility }),
    ...(error === undefined ? {} : { error }),
  };
}

const readSkillList = (value: unknown): AgentSkillCatalogEntry[] | null =>
  parseUniqueList(value, parseSkill, ({ name, sourceTier }) => `${sourceTier}:${name}`, 128);

export function parseSkills(value: unknown): AgentSkillCatalogView | null {
  if (!isRecord(value) || !isCount(value['revision'])) return null;
  const skills = readSkillList(value['skills']);
  return skills ? { skills, revision: value['revision'] } : null;
}

const readApprovals = (value: unknown) =>
  parseUniqueList(value, parseApproval, ({ approvalId }) => approvalId);
const readPrompts = (value: unknown) =>
  parseUniqueList(value, parsePrompt, ({ promptId }) => promptId);

export interface PendingAgentInteractions {
  readonly pendingApprovals: readonly AgentApprovalPrompt[];
  readonly pendingPrompts: readonly AgentInteractivePrompt[];
}

export function parseAgentApprovals(value: unknown): PendingAgentInteractions | null {
  if (!isRecord(value)) return null;
  const pendingApprovals = readApprovals(value['pendingApprovals']);
  const pendingPrompts = readPrompts(value['pendingPrompts']);
  return pendingApprovals && pendingPrompts ? { pendingApprovals, pendingPrompts } : null;
}

function optional<T>(value: unknown, parse: (value: unknown) => T | null): T | null | undefined {
  return value === undefined ? undefined : parse(value);
}

export function parseAgentProjection(
  value: Fields,
): Pick<
  CompanionSnapshot,
  'agentPolicy' | 'pendingApprovals' | 'pendingPrompts' | 'toolActivity' | 'skills' | 'imageModels'
> | null {
  const agentPolicy = optional(value['agentPolicy'], parseAgentPolicy);
  const pendingApprovals = optional(value['pendingApprovals'], readApprovals);
  const pendingPrompts = optional(value['pendingPrompts'], readPrompts);
  const toolActivity = optional(value['toolActivity'], (value) =>
    parseUniqueList(value, parseActivity, ({ callId }) => callId),
  );
  const skills = optional(value['skills'], readSkillList);
  const imageModels = optional(value['imageModels'], parseImageCatalog);
  if (
    agentPolicy === null ||
    pendingApprovals === null ||
    pendingPrompts === null ||
    toolActivity === null ||
    skills === null ||
    imageModels === null
  )
    return null;
  return {
    ...(agentPolicy === undefined ? {} : { agentPolicy }),
    ...(pendingApprovals === undefined ? {} : { pendingApprovals }),
    ...(pendingPrompts === undefined ? {} : { pendingPrompts }),
    ...(toolActivity === undefined ? {} : { toolActivity }),
    ...(skills === undefined ? {} : { skills }),
    ...(imageModels === undefined ? {} : { imageModels }),
  };
}
