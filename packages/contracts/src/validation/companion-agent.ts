import {
  AGENT_APPROVAL_POLICIES,
  AGENT_EXECUTION_SCOPES,
  AGENT_NETWORK_POLICIES,
  AGENT_PERMISSION_PRESETS,
  AGENT_TOOL_RISK_TIERS,
  deriveAgentPermissionPreset,
  type AgentPermissionPolicyUpdateCommand,
  type AgentPermissionPolicyView,
} from '../agent-policy.js';
import {
  AGENT_AUDIT_EVENTS,
  AGENT_TOOL_ACTIVITY_STATUSES,
  type AgentApprovalDecisionCommand,
  type AgentApprovalPrompt,
  type AgentAuditEntry,
  type AgentAuditPage,
  type AgentInteractivePrompt,
  type AgentPromptAnswerCommand,
  type AgentToolActivityView,
} from '../agent-approval.js';
import {
  SKILL_NAME_PATTERN,
  SKILL_SOURCE_TIERS,
  type AgentSkillCatalogEntry,
  type AgentSkillCatalogView,
  type AgentSkillToggleCommand,
} from '../agent-skill.js';
import {
  COMPANION_MAX_TEXT,
  type CompanionMessageCommand,
  type CompanionPetInteractionCommand,
  type CompanionPetInteractionKind,
} from '../companion.js';
import { COMPANION_INPUT_MATERIAL_MAX, COMPANION_RECORD_ID_SCHEMA } from '../companion-origin.js';
import type { DesktopMaterialUpload, DesktopWorkspacePickRequest } from '../desktop-companion.js';
import { KERNEL_ERROR_CODES } from '../errors.js';
import type { JsonSchema } from '../json.js';
import { SHA256_HEX_SCHEMA } from '../shared-schemas.js';
import {
  NONNEGATIVE_INTEGER_SCHEMA,
  WORKSPACE_PATH_SCHEMA,
  boundedString,
  closedObject,
  nullable,
  schemaValidator,
} from './contract-schema.js';

const boolean = { type: 'boolean' };
const policyDials = {
  scope: { enum: [...AGENT_EXECUTION_SCOPES] },
  approval: { enum: [...AGENT_APPROVAL_POLICIES] },
  networkPolicy: { enum: [...AGENT_NETWORK_POLICIES] },
};
const workspaceRoot = nullable(WORKSPACE_PATH_SCHEMA);
const policyUpdate = {
  ...policyDials,
  expectedRevision: NONNEGATIVE_INTEGER_SCHEMA,
  confirmFullAccess: boolean,
};
export const AGENT_PERMISSION_POLICY_VIEW_SCHEMA = closedObject({
  ...policyDials,
  workspaceRoot,
  preset: { enum: [...AGENT_PERMISSION_PRESETS, 'custom'] },
  policyEpoch: NONNEGATIVE_INTEGER_SCHEMA,
  revision: NONNEGATIVE_INTEGER_SCHEMA,
});
export const AGENT_PERMISSION_POLICY_UPDATE_COMMAND_SCHEMA = closedObject(
  { ...policyUpdate, workspaceRoot },
  ['confirmFullAccess'],
);
export const DESKTOP_AGENT_POLICY_UPDATE_COMMAND_SCHEMA = closedObject(policyUpdate, [
  'confirmFullAccess',
]);
export const validateAgentPermissionPolicyView = schemaValidator<AgentPermissionPolicyView>(
  AGENT_PERMISSION_POLICY_VIEW_SCHEMA,
  ({ scope, approval, preset }) => preset === deriveAgentPermissionPreset(scope, approval),
);
export const validateAgentPermissionPolicyUpdateCommand =
  schemaValidator<AgentPermissionPolicyUpdateCommand>(
    AGENT_PERMISSION_POLICY_UPDATE_COMMAND_SCHEMA,
  );
export const validateDesktopAgentPolicyUpdateCommand = schemaValidator<
  Omit<AgentPermissionPolicyUpdateCommand, 'workspaceRoot'>
>(DESKTOP_AGENT_POLICY_UPDATE_COMMAND_SCHEMA);

const agentContext = {
  taskId: COMPANION_RECORD_ID_SCHEMA,
  inputId: COMPANION_RECORD_ID_SCHEMA,
};
const toolName = boundedString(64);
const riskTier = { enum: [...AGENT_TOOL_RISK_TIERS] };
const promptLifetime = {
  createdAt: NONNEGATIVE_INTEGER_SCHEMA,
  expiresAt: NONNEGATIVE_INTEGER_SCHEMA,
};
const approvalBinding = {
  approvalId: COMPANION_RECORD_ID_SCHEMA,
  actionDigest: SHA256_HEX_SCHEMA,
  policyEpoch: NONNEGATIVE_INTEGER_SCHEMA,
};
export const AGENT_APPROVAL_PROMPT_SCHEMA = closedObject({
  ...approvalBinding,
  ...agentContext,
  toolName,
  riskTier,
  summary: boundedString(512),
  target: boundedString(16_000, 0),
  detail: boundedString(16_000, 0),
  ...promptLifetime,
});
export const AGENT_APPROVAL_DECISION_COMMAND_SCHEMA = closedObject(
  {
    ...approvalBinding,
    approved: boolean,
    reason: boundedString(2048),
  },
  ['reason'],
);

const promptId = COMPANION_RECORD_ID_SCHEMA;
const promptProperties = {
  promptId,
  ...agentContext,
  question: boundedString(2048),
  ...promptLifetime,
};
export const AGENT_INTERACTIVE_PROMPT_SCHEMA: JsonSchema = {
  oneOf: [
    closedObject(
      {
        ...promptProperties,
        kind: { const: 'ask-user' },
        options: {
          type: 'array',
          minItems: 1,
          maxItems: 12,
          uniqueItems: true,
          items: boundedString(256),
        },
        allowFreeText: boolean,
      },
      ['options', 'allowFreeText'],
    ),
    closedObject(
      {
        ...promptProperties,
        kind: { const: 'workspace-pick' },
        suggestedPath: WORKSPACE_PATH_SCHEMA,
      },
      ['suggestedPath'],
    ),
  ],
};

const promptAnswer = {
  promptId,
  answer: boundedString(COMPANION_MAX_TEXT),
  selectedOption: boundedString(256),
  cancelled: boolean,
};
const promptAnswerChoices = [
  { required: ['answer'], properties: { answer: {} } },
  { required: ['selectedOption'], properties: { selectedOption: {} } },
  { required: ['cancelled'], properties: { cancelled: { const: true } } },
];
export const AGENT_PROMPT_ANSWER_COMMAND_SCHEMA: JsonSchema = {
  ...closedObject({ ...promptAnswer, workspacePath: WORKSPACE_PATH_SCHEMA }, [
    'answer',
    'selectedOption',
    'cancelled',
    'workspacePath',
  ]),
  oneOf: [
    ...promptAnswerChoices,
    { required: ['workspacePath'], properties: { workspacePath: {} } },
  ],
};
export const DESKTOP_AGENT_PROMPT_ANSWER_COMMAND_SCHEMA: JsonSchema = {
  ...closedObject(promptAnswer, ['answer', 'selectedOption', 'cancelled']),
  oneOf: promptAnswerChoices,
};
export const AGENT_TOOL_ACTIVITY_VIEW_SCHEMA = closedObject({
  callId: COMPANION_RECORD_ID_SCHEMA,
  taskId: COMPANION_RECORD_ID_SCHEMA,
  toolName,
  label: boundedString(512),
  status: { enum: [...AGENT_TOOL_ACTIVITY_STATUSES] },
  startedAt: NONNEGATIVE_INTEGER_SCHEMA,
  updatedAt: NONNEGATIVE_INTEGER_SCHEMA,
});
export const AGENT_AUDIT_ENTRY_SCHEMA = closedObject(
  {
    ...agentContext,
    id: COMPANION_RECORD_ID_SCHEMA,
    at: NONNEGATIVE_INTEGER_SCHEMA,
    toolName,
    riskTier,
    event: { enum: [...AGENT_AUDIT_EVENTS] },
    policyEpoch: NONNEGATIVE_INTEGER_SCHEMA,
    callId: COMPANION_RECORD_ID_SCHEMA,
    approvalId: COMPANION_RECORD_ID_SCHEMA,
    targetHash: SHA256_HEX_SCHEMA,
    errorCode: { enum: [...KERNEL_ERROR_CODES] },
  },
  ['callId', 'approvalId', 'targetHash', 'errorCode'],
);
export const AGENT_AUDIT_PAGE_SCHEMA = closedObject({
  entries: { type: 'array', maxItems: 100, items: AGENT_AUDIT_ENTRY_SCHEMA },
  next: nullable(boundedString(256)),
});

export const validateAgentApprovalPrompt = schemaValidator<AgentApprovalPrompt>(
  AGENT_APPROVAL_PROMPT_SCHEMA,
  ({ createdAt, expiresAt }) => createdAt < expiresAt,
);
export const validateAgentApprovalDecisionCommand = schemaValidator<AgentApprovalDecisionCommand>(
  AGENT_APPROVAL_DECISION_COMMAND_SCHEMA,
);
export const validateAgentInteractivePrompt = schemaValidator<AgentInteractivePrompt>(
  AGENT_INTERACTIVE_PROMPT_SCHEMA,
  ({ createdAt, expiresAt, allowFreeText, options }) =>
    createdAt < expiresAt && (allowFreeText !== false || options !== undefined),
);
export const validateAgentPromptAnswerCommand = schemaValidator<AgentPromptAnswerCommand>(
  AGENT_PROMPT_ANSWER_COMMAND_SCHEMA,
);
export const validateDesktopAgentPromptAnswerCommand = schemaValidator<
  Omit<AgentPromptAnswerCommand, 'workspacePath'>
>(DESKTOP_AGENT_PROMPT_ANSWER_COMMAND_SCHEMA);
export const validateAgentToolActivityView = schemaValidator<AgentToolActivityView>(
  AGENT_TOOL_ACTIVITY_VIEW_SCHEMA,
  ({ startedAt, updatedAt }) => startedAt <= updatedAt,
);
export const validateAgentAuditEntry = schemaValidator<AgentAuditEntry>(AGENT_AUDIT_ENTRY_SCHEMA);
export const validateAgentAuditPage = schemaValidator<AgentAuditPage>(AGENT_AUDIT_PAGE_SCHEMA);

const skillName = { type: 'string', pattern: SKILL_NAME_PATTERN.source };
export const AGENT_SKILL_CATALOG_ENTRY_SCHEMA = closedObject(
  {
    name: skillName,
    description: { ...boundedString(1024, 0), pattern: '^[^<>]*$' },
    sourceTier: { enum: [...SKILL_SOURCE_TIERS] },
    enabled: boolean,
    valid: boolean,
    license: boundedString(256),
    compatibility: boundedString(500),
    error: boundedString(1024),
  },
  ['license', 'compatibility', 'error'],
);
export const AGENT_SKILL_CATALOG_VIEW_SCHEMA = closedObject({
  skills: { type: 'array', maxItems: 128, items: AGENT_SKILL_CATALOG_ENTRY_SCHEMA },
  revision: NONNEGATIVE_INTEGER_SCHEMA,
});
export const AGENT_SKILL_TOGGLE_COMMAND_SCHEMA = closedObject({
  name: skillName,
  enabled: boolean,
  expectedRevision: NONNEGATIVE_INTEGER_SCHEMA,
});
export const validateAgentSkillCatalogEntry = schemaValidator<AgentSkillCatalogEntry>(
  AGENT_SKILL_CATALOG_ENTRY_SCHEMA,
  ({ valid, description }) => !valid || description.trim().length > 0,
);
export const validateAgentSkillCatalogView = schemaValidator<AgentSkillCatalogView>(
  AGENT_SKILL_CATALOG_VIEW_SCHEMA,
  ({ skills }) =>
    skills.every(({ valid, description }) => !valid || description.trim().length > 0) &&
    new Set(skills.map(({ name, sourceTier }) => `${sourceTier}:${name}`)).size === skills.length,
);
export const validateAgentSkillToggleCommand = schemaValidator<AgentSkillToggleCommand>(
  AGENT_SKILL_TOGGLE_COMMAND_SCHEMA,
);

export const COMPANION_MESSAGE_COMMAND_SCHEMA = closedObject(
  {
    commandId: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$' },
    text: { ...boundedString(COMPANION_MAX_TEXT), pattern: '\\S' },
    materialIds: {
      type: 'array',
      maxItems: COMPANION_INPUT_MATERIAL_MAX,
      uniqueItems: true,
      items: COMPANION_RECORD_ID_SCHEMA,
    },
    skillHint: skillName,
  },
  ['materialIds', 'skillHint'],
);
export const validateCompanionMessageCommand = schemaValidator<CompanionMessageCommand>(
  COMPANION_MESSAGE_COMMAND_SCHEMA,
  ({ text }) => text.length <= COMPANION_MAX_TEXT,
);

const petInteractionCommandId: JsonSchema = {
  type: 'string',
  pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$',
  // Leave room for the durable message ID's interaction- prefix.
  maxLength: 128 - 'interaction-'.length,
};
const screenCoordinate: JsonSchema = { type: 'number', minimum: -100000, maximum: 100000 };
type PositionedPetInteraction = 'move' | 'throw';
type ValidatedPetInteraction = CompanionPetInteractionCommand &
  (
    | { readonly kind: PositionedPetInteraction; readonly x: number; readonly y: number }
    | { readonly kind: Exclude<CompanionPetInteractionKind, PositionedPetInteraction> }
  );

export const validateCompanionPetInteractionCommand = schemaValidator<ValidatedPetInteraction>({
  oneOf: [
    closedObject({
      commandId: petInteractionCommandId,
      kind: { enum: ['poke', 'pat', 'grab', 'dizzy'] },
    }),
    closedObject({
      commandId: petInteractionCommandId,
      kind: { enum: ['move', 'throw'] },
      x: screenCoordinate,
      y: screenCoordinate,
    }),
  ],
});

export const DESKTOP_WORKSPACE_PICK_REQUEST_SCHEMA = closedObject(
  {
    connectionId: COMPANION_RECORD_ID_SCHEMA,
    expectedRevision: NONNEGATIVE_INTEGER_SCHEMA,
    promptId,
  },
  ['promptId'],
);
export const validateDesktopWorkspacePickRequest = schemaValidator<DesktopWorkspacePickRequest>(
  DESKTOP_WORKSPACE_PICK_REQUEST_SCHEMA,
);

/** The binary upload payload has a separate byte limit and content verification. */
export const DESKTOP_MATERIAL_UPLOAD_METADATA_SCHEMA = closedObject({
  connectionId: COMPANION_RECORD_ID_SCHEMA,
  name: { ...boundedString(240), pattern: '^[^\\u0000-\\u001f\\u007f]+$' },
  mediaType: {
    ...boundedString(128, 3),
    pattern: '^[a-z0-9][a-z0-9!#$&^_.+-]*/[a-z0-9][a-z0-9!#$&^_.+-]*$',
  },
});
export const validateDesktopMaterialUploadMetadata = schemaValidator<
  Omit<DesktopMaterialUpload, 'bytes'>
>(DESKTOP_MATERIAL_UPLOAD_METADATA_SCHEMA);
