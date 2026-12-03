/** Versioned, browser-safe text-service contract. Execution Sessions stay internal. */
import type { KernelError } from './errors.js';
import type {
  AgentApprovalPrompt,
  AgentInteractivePrompt,
  AgentToolActivityView,
} from './agent-approval.js';
import type { AgentPermissionPolicyView } from './agent-policy.js';
import type { AgentSkillCatalogEntry } from './agent-skill.js';
import type { CompanionImageCatalog, CompanionModelView } from './companion-model.js';
import type { JsonObject } from './json.js';
import type { QQStatus } from './companion-qq.js';
import type {
  CompanionAudience,
  CompanionConversationAudience,
  CompanionInputOrigin,
  CompanionTaskOrigin,
} from './companion-origin.js';
import type { CompanionMaterialRef, CompanionMessageContent } from './companion-material.js';
import type {
  CompanionApplication,
  CompanionFactOrigin,
  CompanionMemoryStatus,
} from './companion-memory.js';

export const COMPANION_PROTOCOL_VERSION = 1 as const;
export const COMPANION_DEFAULT_NAME = '同伴';
export const COMPANION_DEFAULT_PERSONA =
  'You are a consistent, helpful personal assistant. Distinguish accepted work from completed work and use recorded facts accurately.';
export const COMPANION_MAX_TEXT = 8_000;
export const COMPANION_MAX_CODE = 16_000;
export const COMPANION_EVENT_PAGE_SIZE = 200;

export type CompanionTaskStatus =
  | 'accepted'
  | 'running'
  | 'cancel-requested'
  | 'completed'
  | 'cancelled'
  | 'failed'
  | 'interrupted'
  | 'unknown';

export interface CompanionArtifact {
  readonly id: string;
  readonly taskId: string;
  readonly name: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
}

export interface CompanionTask {
  /** Absent only on legacy records; only the trusted host/migration can resolve legacy ownership. */
  readonly origin?: CompanionTaskOrigin;
  readonly id: string;
  readonly executionId: string;
  readonly title: string;
  readonly status: CompanionTaskStatus;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly logsTruncated: boolean;
  readonly artifacts: readonly CompanionArtifact[];
  readonly error: KernelError | null;
}

export interface CompanionMessage {
  /** Optional for legacy decoding, never an owner grant for an external payload. */
  readonly audience?: CompanionConversationAudience;
  readonly origins?: readonly CompanionInputOrigin[];
  readonly materials?: readonly CompanionMaterialRef[];
  readonly content?: CompanionMessageContent;
  readonly id: string;
  readonly role: 'user' | 'assistant' | 'notice';
  readonly text: string;
  readonly createdAt: number;
  readonly inputId: string | null;
  readonly taskId: string | null;
}

export interface CompanionFact {
  readonly audience?: CompanionAudience;
  readonly origin?: CompanionFactOrigin;
  readonly key: string;
  readonly value: string;
  readonly revision: number;
  readonly updatedAt: number;
}

export interface CompanionAgentView {
  readonly id: string;
  readonly name: string;
  readonly profileRevision: number;
  readonly profileApplication?: CompanionApplication;
  readonly harness: string;
  readonly mode: 'scripted' | 'model';
  readonly status: 'ready' | 'busy' | 'unavailable';
  readonly error: KernelError | null;
}

export interface CompanionPluginView {
  readonly id: string;
  readonly name: string;
  readonly state: string;
  readonly desiredActive: boolean;
  readonly protected: boolean;
}

export interface CompanionSnapshot {
  readonly protocolVersion: typeof COMPANION_PROTOCOL_VERSION;
  readonly epoch: string;
  readonly cursor: number;
  readonly now: number;
  readonly agent: CompanionAgentView;
  readonly messages: readonly CompanionMessage[];
  readonly tasks: readonly CompanionTask[];
  readonly facts: readonly CompanionFact[];
  readonly memory?: CompanionMemoryStatus;
  readonly plugins: readonly CompanionPluginView[];
  /** Bounded read-only QQ status; contains no management settings or credentials. */
  readonly qq?: QQStatus;
  /** Absent only for a service predating explicit model connection management. */
  readonly model?: CompanionModelView;
  readonly agentPolicy?: AgentPermissionPolicyView;
  readonly pendingApprovals?: readonly AgentApprovalPrompt[];
  readonly pendingPrompts?: readonly AgentInteractivePrompt[];
  readonly toolActivity?: readonly AgentToolActivityView[];
  readonly skills?: readonly AgentSkillCatalogEntry[];
  readonly imageModels?: CompanionImageCatalog;
  readonly projection?: {
    readonly hasMoreMessages: boolean;
    readonly hasMoreTasks: boolean;
    readonly taskDetailsTruncated: boolean;
  };
}

/** Durable notifications; clients can refetch the bounded snapshot after a batch. */
export interface CompanionEvent {
  readonly id: string;
  readonly epoch: string;
  readonly sequence: number;
  readonly time: number;
  readonly kind:
    | 'message'
    | 'task'
    | 'fact'
    | 'profile'
    | 'runtime'
    | 'approval'
    | 'prompt'
    | 'tool'
    | 'policy'
    | 'skill';
  readonly data: JsonObject;
}

export interface CompanionEventPage {
  readonly epoch: string;
  readonly cursor: number;
  readonly events: readonly CompanionEvent[];
  readonly hasMore: boolean;
}

export interface CompanionCommandReceipt {
  readonly commandId: string;
  readonly status: 'accepted' | 'duplicate';
  readonly messageId: string | null;
  readonly taskId: string | null;
}

export interface CompanionMessageCommand {
  readonly commandId: string;
  readonly text: string;
  readonly materialIds?: readonly string[];
  readonly skillHint?: string;
}

export type CompanionPetInteractionKind = 'poke' | 'pat' | 'grab' | 'move' | 'throw' | 'dizzy';

export interface CompanionPetInteractionCommand {
  readonly commandId: string;
  readonly kind: CompanionPetInteractionKind;
  readonly x?: number;
  readonly y?: number;
}

export interface CompanionTaskCommand {
  readonly commandId: string;
  readonly title: string;
  readonly code: string;
  readonly files?: readonly { readonly path: string; readonly content: string }[];
  readonly outputs?: readonly { readonly path: string; readonly mediaType?: string }[];
  readonly timeoutMs?: number;
}

export interface CompanionStopCommand {
  readonly commandId: string;
}

export interface CompanionFactCommand {
  readonly commandId: string;
  readonly key: string;
  readonly value: string;
}

export interface CompanionPluginCommand {
  readonly commandId: string;
  readonly enabled: boolean;
}

export interface CompanionHarnessCommand {
  readonly commandId: string;
  readonly harness: string;
}
