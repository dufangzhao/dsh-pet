/** Browser-safe desktop projections. Service state and local presentation have distinct owners. */
import type { ApplicationPreferences } from './application.js';
import type {
  AgentApprovalDecisionCommand,
  AgentAuditPage,
  AgentPromptAnswerCommand,
} from './agent-approval.js';
import type {
  AgentPermissionPolicyUpdateCommand,
  AgentPermissionPolicyView,
} from './agent-policy.js';
import type { AgentSkillCatalogView, AgentSkillToggleCommand } from './agent-skill.js';
import type { AvatarPromptVocab } from './avatar-pack.js';
import type {
  CompanionSnapshot,
  CompanionMessageCommand,
  CompanionPetInteractionCommand,
  CompanionCommandReceipt,
  CompanionStopCommand,
  CompanionTask,
} from './companion.js';
import type {
  CompanionImageCatalog,
  CompanionMagpieCatalog,
  CompanionMagpieSource,
  CompanionModelCredentialCommand,
  CompanionModelFetchCommand,
  CompanionModelFetchResult,
  CompanionModelSaveCommand,
  CompanionModelTestCommand,
  CompanionModelView,
} from './companion-model.js';
import type { CompanionMaterialRef } from './companion-material.js';
import type { CompanionProfileSaveCommand, CompanionProfileView } from './companion-profile.js';
import type {
  CompanionMemoryView,
  CompanionMemoryUpsertCommand,
  CompanionMemoryForgetCommand,
  CompanionMemoryMutationResult,
} from './companion-memory.js';
import type { KernelError, Result } from './errors.js';

export const DESKTOP_COMPANION_PLUGIN_ID = 'pet.companion-client';
export const DESKTOP_COMPANION_MAX_STATE_BYTES = 80 * 1024;
export const DESKTOP_COMPANION_MAX_PENDING = 16;
export interface DesktopCompanionPending {
  readonly commandId: string;
  readonly kind: 'message' | 'stop';
  readonly taskId: string | null;
  readonly status: 'sending' | 'uncertain' | 'accepted';
}
export interface DesktopLocalAgentState {
  readonly phase: 'stopped' | 'starting' | 'running' | 'stopping' | 'failed';
  readonly error: KernelError | null;
  /** Failed launch/readiness (`start`) or initial authenticated connection after readiness (`connect`). */
  readonly failureStage?: 'start' | 'connect';
}
export interface DesktopCompanionState {
  readonly version: 1;
  readonly revision: number;
  readonly source: 'ready' | 'disabled' | 'unavailable';
  readonly mode: 'local-host' | 'remote' | null;
  readonly localAgent: DesktopLocalAgentState;
  /** Main's recommended workspace path, available for the local Agent. */
  readonly defaultWorkspacePath?: string;
  /** Saved address for manual connections. The owned Agent's address belongs to Main. */
  readonly baseUrl: string;
  readonly configRevision: number;
  readonly connectionId: string | null;
  readonly phase: 'idle' | 'connecting' | 'live' | 'offline' | 'retiring';
  readonly confirmedAt: number | null;
  readonly snapshot: CompanionSnapshot | null;
  readonly pending: readonly DesktopCompanionPending[];
  readonly error: KernelError | null;
}
/**
 * Where the Agent runs. `unset` is the first-run question still open, so no local service may
 * start until the user answers it.
 */
export type DeploymentMode = 'unset' | 'local' | 'remote';
export interface DeploymentChoice {
  readonly mode: DeploymentMode;
  readonly timestamp: number;
  readonly pendingLocalModel?: true;
  readonly pendingLocalWorkspace?: true;
  readonly pendingLocalVoice?: true;
  readonly pendingRemoteModel?: true;
  readonly pendingRemoteWorkspace?: true;
}
export interface DesktopWorkspaceSetupCompletion extends DesktopCompanionTarget {
  readonly expectedWorkspaceRoot?: string;
}

export interface DesktopAgentSetupCompletion extends DesktopCompanionTarget {
  /** Required for a verified local model; omitted for remote deployment. */
  readonly commandId?: string;
}
export interface DesktopCompanionTarget {
  readonly connectionId: string;
}
export interface DesktopArtifactSave {
  readonly status: 'saved' | 'cancelled';
  readonly name: string;
  readonly sizeBytes: number;
}
export interface DesktopWorkspacePickRequest extends DesktopCompanionTarget {
  readonly expectedRevision: number;
  /** When present, Main also answers the corresponding workspace-pick prompt. */
  readonly promptId?: string;
}

export interface DesktopMaterialUpload extends DesktopCompanionTarget {
  readonly name: string;
  /** Main and the service verify the supplied bytes and content type. */
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

export interface DesktopAgentPolicyUpdateRequest extends DesktopCompanionTarget {
  readonly command: Omit<AgentPermissionPolicyUpdateCommand, 'workspaceRoot'>;
  readonly expectedAgentId?: string;
  readonly expectedEpoch?: string;
}

export interface DesktopCompanionAgentBridge {
  uploadMaterial(input: DesktopMaterialUpload): Promise<Result<CompanionMaterialRef>>;
  updateAgentPolicy(
    input: DesktopAgentPolicyUpdateRequest,
  ): Promise<Result<AgentPermissionPolicyView>>;
  /** Null when the native dialog was cancelled without applying a new path. */
  pickWorkspaceDirectory(
    input: DesktopWorkspacePickRequest,
  ): Promise<Result<AgentPermissionPolicyView | null>>;
  /** Main selects the local default path and saves it at the supplied policy revision. */
  useDefaultWorkspace?(
    input: DesktopCompanionTarget & { readonly expectedRevision: number },
  ): Promise<Result<AgentPermissionPolicyView>>;
  decideAgentApproval(
    input: DesktopCompanionTarget & { readonly command: AgentApprovalDecisionCommand },
  ): Promise<Result<null>>;
  answerAgentPrompt(
    input: DesktopCompanionTarget & {
      readonly command: Omit<AgentPromptAnswerCommand, 'workspacePath'>;
    },
  ): Promise<Result<null>>;
  readAgentAudit?(
    input: DesktopCompanionTarget & { readonly cursor?: string | null; readonly limit?: number },
  ): Promise<Result<AgentAuditPage>>;
  readSkills(input: DesktopCompanionTarget): Promise<Result<AgentSkillCatalogView>>;
  rescanSkills?(input: DesktopCompanionTarget): Promise<Result<AgentSkillCatalogView>>;
  toggleSkill(
    input: DesktopCompanionTarget & { readonly command: AgentSkillToggleCommand },
  ): Promise<Result<AgentSkillCatalogView>>;
  openUserSkillsDirectory(input: DesktopCompanionTarget): Promise<Result<null>>;
  fetchModels(
    input: DesktopCompanionTarget & { readonly command: CompanionModelFetchCommand },
  ): Promise<Result<CompanionModelFetchResult>>;
  /** Sets or clears the manual provider key and returns only the model view. */
  writeModelCredential?(
    input: DesktopCompanionTarget & { readonly command: CompanionModelCredentialCommand },
  ): Promise<Result<CompanionModelView>>;
  readImageCatalog?(input: DesktopCompanionTarget): Promise<Result<CompanionImageCatalog>>;
}

/** Main and preload opt into this channel table once their handlers are installed. */
export const DESKTOP_COMPANION_AGENT_IPC = {
  uploadMaterial: 'companion:desktop:v1:uploadMaterial',
  updateAgentPolicy: 'companion:desktop:v1:updateAgentPolicy',
  pickWorkspaceDirectory: 'companion:desktop:v1:pickWorkspaceDirectory',
  useDefaultWorkspace: 'companion:desktop:v1:useDefaultWorkspace',
  decideAgentApproval: 'companion:desktop:v1:decideAgentApproval',
  answerAgentPrompt: 'companion:desktop:v1:answerAgentPrompt',
  readAgentAudit: 'companion:desktop:v1:readAgentAudit',
  readSkills: 'companion:desktop:v1:readSkills',
  rescanSkills: 'companion:desktop:v1:rescanSkills',
  toggleSkill: 'companion:desktop:v1:toggleSkill',
  openUserSkillsDirectory: 'companion:desktop:v1:openUserSkillsDirectory',
  fetchModels: 'companion:desktop:v1:fetchModels',
  writeModelCredential: 'companion:desktop:v1:writeModelCredential',
  readImageCatalog: 'companion:desktop:v1:readImageCatalog',
} as const satisfies Readonly<Record<keyof DesktopCompanionAgentBridge, string>>;

export interface DesktopCompanionBridge extends Partial<DesktopCompanionAgentBridge> {
  readonly version: 1;
  getState(): Promise<Result<DesktopCompanionState>>;
  /** The saved first-run answer; `unset` until the user picks where the Agent runs. */
  getDeploymentChoice(): Promise<Result<DeploymentChoice>>;
  /** Saves the answer. `local` starts the bundled Agent here; `remote` only records it. */
  setDeploymentChoice(mode: Exclude<DeploymentMode, 'unset'>): Promise<Result<DeploymentChoice>>;
  completeAgentSetup(input: DesktopAgentSetupCompletion): Promise<Result<DeploymentChoice>>;
  /** Saves completion after a workspace is bound on the current local Agent. */
  completeLocalWorkspaceSetup?(
    input: DesktopWorkspaceSetupCompletion,
  ): Promise<Result<DeploymentChoice>>;
  /** Saves completion after the user finishes or skips voice on the current local Agent. */
  completeLocalVoiceSetup(input: DesktopCompanionTarget): Promise<Result<DeploymentChoice>>;
  /** Fires after a deployment choice or first-run step is saved. */
  onDeploymentChoiceChanged(listener: () => void): () => void;
  onChanged(listener: () => void): () => void;
  /** The pet window can submit these credentials after selecting remote deployment. */
  connect(input: {
    readonly expectedRevision: number;
    readonly baseUrl: string;
    readonly token: string;
  }): Promise<Result<DesktopCompanionState>>;
  reconnect(input: DesktopCompanionTarget): Promise<Result<DesktopCompanionState>>;
  disconnect(input: DesktopCompanionTarget): Promise<Result<DesktopCompanionState>>;
  refresh(input: DesktopCompanionTarget): Promise<Result<DesktopCompanionState>>;
  /** Opens only the captured current service Web root, never a renderer-supplied URL/token. */
  openWeb(input: DesktopCompanionTarget): Promise<Result<null>>;
  sendMessage(
    input: DesktopCompanionTarget &
      CompanionMessageCommand & { readonly avatarVocab?: AvatarPromptVocab },
  ): Promise<Result<CompanionCommandReceipt>>;
  recordPetInteraction(
    input: DesktopCompanionTarget & { readonly command: CompanionPetInteractionCommand },
  ): Promise<Result<null>>;
  stopTask(
    input: DesktopCompanionTarget & CompanionStopCommand & { readonly taskId: string },
  ): Promise<Result<CompanionCommandReceipt>>;
  stopForeground(input: DesktopCompanionTarget): Promise<Result<null>>;
  readProfile(input: DesktopCompanionTarget): Promise<Result<CompanionProfileView>>;
  readMemory(input: DesktopCompanionTarget): Promise<Result<CompanionMemoryView>>;
  saveProfile(
    input: DesktopCompanionTarget & { readonly command: CompanionProfileSaveCommand },
  ): Promise<Result<CompanionProfileView>>;
  upsertFact(
    input: DesktopCompanionTarget & { readonly command: CompanionMemoryUpsertCommand },
  ): Promise<Result<CompanionMemoryMutationResult>>;
  forgetFact(
    input: DesktopCompanionTarget & { readonly command: CompanionMemoryForgetCommand },
  ): Promise<Result<CompanionMemoryMutationResult>>;
  readTask(
    input: DesktopCompanionTarget & { readonly taskId: string },
  ): Promise<Result<CompanionTask>>;
  saveArtifact(
    input: DesktopCompanionTarget & { readonly artifactId: string },
  ): Promise<Result<DesktopArtifactSave>>;
  /** Saves a material the reply already carries; the renderer never names its own bytes. */
  saveMaterial(
    input: DesktopCompanionTarget & { readonly materialId: string },
  ): Promise<Result<DesktopArtifactSave>>;
  readMagpieCatalog(
    input: DesktopCompanionTarget & { readonly source?: CompanionMagpieSource },
  ): Promise<Result<CompanionMagpieCatalog>>;
  saveModel(
    input: DesktopCompanionTarget & { readonly command: CompanionModelSaveCommand },
  ): Promise<Result<CompanionModelView>>;
  testModel(
    input: DesktopCompanionTarget & { readonly command: CompanionModelTestCommand },
  ): Promise<Result<CompanionModelView>>;
}
export const DESKTOP_COMPANION_IPC = {
  getState: 'companion:desktop:v1:getState',
  getDeploymentChoice: 'companion:desktop:v1:getDeploymentChoice',
  setDeploymentChoice: 'companion:desktop:v1:setDeploymentChoice',
  completeAgentSetup: 'companion:desktop:v1:completeAgentSetup',
  completeLocalWorkspaceSetup: 'companion:desktop:v1:completeLocalWorkspaceSetup',
  completeLocalVoiceSetup: 'companion:desktop:v1:completeLocalVoiceSetup',
  deploymentChoiceChanged: 'companion:desktop:v1:deploymentChoiceChanged',
  changed: 'companion:desktop:v1:changed',
  connect: 'companion:desktop:v1:connect',
  reconnect: 'companion:desktop:v1:reconnect',
  disconnect: 'companion:desktop:v1:disconnect',
  refresh: 'companion:desktop:v1:refresh',
  openWeb: 'companion:desktop:v1:openWeb',
  sendMessage: 'companion:desktop:v1:sendMessage',
  recordPetInteraction: 'companion:desktop:v1:recordPetInteraction',
  stopTask: 'companion:desktop:v1:stopTask',
  stopForeground: 'companion:desktop:v1:stopForeground',
  readProfile: 'companion:desktop:v1:readProfile',
  readMemory: 'companion:desktop:v1:readMemory',
  saveProfile: 'companion:desktop:v1:saveProfile',
  upsertFact: 'companion:desktop:v1:upsertFact',
  forgetFact: 'companion:desktop:v1:forgetFact',
  readTask: 'companion:desktop:v1:readTask',
  saveArtifact: 'companion:desktop:v1:saveArtifact',
  saveMaterial: 'companion:desktop:v1:saveMaterial',
  readMagpieCatalog: 'companion:desktop:v1:readMagpieCatalog',
  saveModel: 'companion:desktop:v1:saveModel',
  testModel: 'companion:desktop:v1:testModel',
} as const;
export const DESKTOP_PRESENTATION_KEYS = [
  'figure',
  'roam',
  'palette',
  'size',
  'visible',
  'alwaysOnTop',
  'draggable',
  'reducedMotion',
  'bubbleFontSize',
  'bubbleSpeed',
  'glow',
  'hover',
  'doubleClickTyping',
  'statusBubble',
  'saidBubble',
  'hideInFullscreen',
  'rememberPosition',
  'lockFps',
  'frameRate',
  'soundEnabled',
  'soundMove',
  'soundTouch',
  'soundFace',
  'soundSnore',
  'soundUi',
  'speechEnabled',
  'speechProvider',
  'speechVoice',
  'speechRate',
  'speechVolume',
] as const;
export type DesktopPresentationKey = (typeof DESKTOP_PRESENTATION_KEYS)[number];
export type DesktopPresentationPreferences = Pick<ApplicationPreferences, DesktopPresentationKey>;
export interface DesktopPresentationSnapshot {
  readonly version: 1;
  readonly revision: number;
  readonly preferences: Readonly<DesktopPresentationPreferences> | null;
  readonly desktop: { readonly available: boolean; readonly shown: boolean };
  readonly error: KernelError | null;
}
export interface DesktopPresentationBridge {
  readonly version: 1;
  getSnapshot(): Promise<Result<DesktopPresentationSnapshot>>;
  onChanged(listener: () => void): () => void;
  save(input: {
    readonly expectedRevision: number;
    readonly patch: Partial<DesktopPresentationPreferences>;
  }): Promise<Result<DesktopPresentationSnapshot>>;
}
export const DESKTOP_PRESENTATION_IPC = {
  snapshot: 'companion:presentation:v1:snapshot',
  save: 'companion:presentation:v1:save',
  changed: 'companion:presentation:v1:changed',
} as const;
