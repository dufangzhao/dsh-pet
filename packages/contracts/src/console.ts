import type { Result, KernelError } from './errors.js';
import type { HostStatus } from './host-status.js';
import type { OwnerRef } from './ids.js';
import { LOCAL_ID_PATTERN, PLUGIN_ID_PATTERN } from './patterns.js';
import type { PluginSectionKey } from './plugin-settings.js';
import type { PluginLifecycleState } from './lifecycle.js';
import type { PermissionDeclaration } from './permission.js';
import type { ContributionKind } from './contribution.js';
import type { ConfigInspection, ConfigSave } from './config.js';
import type { JsonObject } from './json.js';
import type {
  ConsoleApprovalDecision,
  ConsoleAuditPage,
  ConsolePresetRequest,
  ConsoleSecurityChange,
  ConsoleSecuritySnapshot,
  ConsoleTrustRequest,
  ConsoleBuiltinRestoreRequest,
} from './security.js';

export type ConsolePluginAction = 'enable' | 'disable' | 'uninstall';
export interface ConsolePluginRequest {
  readonly owner: OwnerRef;
  readonly action: ConsolePluginAction;
}
export interface ConsolePluginChange {
  readonly snapshot: ConsoleSnapshot;
  /** A valid request can fail after changing lifecycle state; always apply its snapshot. */
  readonly operationError: KernelError | null;
}
export interface ConsoleConfigSaveRequest {
  readonly owner: OwnerRef;
  /** Zero creates the first record; positive revisions compare an existing record. */
  readonly expectedRevision: number;
  readonly data: JsonObject;
}
export interface ConsoleContribution {
  readonly owner: OwnerRef;
  readonly id: string;
  readonly kind: ContributionKind;
  readonly title: string;
}
export const CONSOLE_IPC = {
  snapshot: 'console:v1:snapshot',
  open: 'console:v1:open',
  navigate: 'console:v1:navigate',
  stopAll: 'console:v1:stop-all',
  inspectConfig: 'console:v1:inspect-config',
  saveConfig: 'console:v1:save-config',
  pluginAction: 'console:v1:plugin-action',
  security: 'console:v1:security',
  trust: 'console:v1:trust',
  preset: 'console:v1:preset',
  approval: 'console:v1:approval',
  audit: 'console:v1:audit',
  securityChanged: 'console:v1:security-changed',
  restoreBuiltin: 'console:v1:restore-builtin',
} as const;
export interface ConsolePlugin {
  readonly desiredActive: boolean;
  readonly owner: OwnerRef;
  readonly name: string;
  readonly version: string;
  readonly state: PluginLifecycleState;
  readonly origin: 'builtin' | 'user';
  readonly protected: boolean;
  readonly permissions: readonly PermissionDeclaration[];
  readonly reason?: KernelError;
}
export interface ConsoleSnapshot {
  readonly version: 1;
  readonly host: HostStatus;
  readonly plugins: readonly ConsolePlugin[];
  readonly contributions: readonly ConsoleContribution[];
  readonly app: {
    readonly name: string;
    readonly version: string;
    readonly electron: string;
    readonly node: string;
    readonly platform: string;
  };
}
export interface ConsoleBridge {
  readonly version: 1;
  getSnapshot(): Promise<Result<ConsoleSnapshot>>;
  stopAll(): Promise<Result<HostStatus>>;
  inspectConfig(owner: OwnerRef): Promise<Result<ConfigInspection>>;
  saveConfig(request: ConsoleConfigSaveRequest): Promise<Result<ConfigSave>>;
  runPluginAction(request: ConsolePluginRequest): Promise<Result<ConsolePluginChange>>;
  getSecurity(): Promise<Result<ConsoleSecuritySnapshot>>;
  setTrust(request: ConsoleTrustRequest): Promise<Result<ConsoleSecurityChange>>;
  setPermissionPreset(request: ConsolePresetRequest): Promise<Result<ConsoleSecurityChange>>;
  answerApproval(request: ConsoleApprovalDecision): Promise<Result<ConsoleSecurityChange>>;
  getAudit(request: { offset: number; limit: number }): Promise<Result<ConsoleAuditPage>>;
  onSecurityChanged(listener: () => void): () => void;
  restoreBuiltin(request: ConsoleBuiltinRestoreRequest): Promise<Result<ConsoleSecurityChange>>;
}
const STATIC_SETTINGS_DESTINATIONS = [
  'start',
  'persona',
  'appearance',
  'pet',
  'conversation',
  'model',
  'voice',
  'qq',
  'plugins',
  'permissions',
  'about',
] as const;
const pluginIdPattern = new RegExp(PLUGIN_ID_PATTERN);
const localIdPattern = new RegExp(LOCAL_ID_PATTERN);

export type SettingsDestination = (typeof STATIC_SETTINGS_DESTINATIONS)[number] | PluginSectionKey;
export interface SettingsOpenRequest {
  readonly view: SettingsDestination;
}
export interface SettingsSectionOpenRequest {
  readonly section: 'model';
}
export type SettingsLauncherOpenRequest = SettingsOpenRequest | SettingsSectionOpenRequest;
export interface SettingsLauncher {
  open(request?: SettingsLauncherOpenRequest): Promise<Result<null>>;
  onNavigate(listener: (request: SettingsOpenRequest) => void): () => void;
}
export function isSettingsSectionOpenRequest(value: unknown): value is SettingsSectionOpenRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== 1 || keys[0] !== 'section') return false;
  const section = Object.getOwnPropertyDescriptor(value, 'section');
  return section?.enumerable === true && section.value === 'model';
}
export function isSettingsOpenRequest(value: unknown): value is SettingsOpenRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== 'view') return false;
  const view: unknown = Object.getOwnPropertyDescriptor(value, 'view')?.value;
  if (typeof view !== 'string') return false;
  if (STATIC_SETTINGS_DESTINATIONS.some((destination) => destination === view)) return true;

  const prefix = 'plugin:';
  if (!view.startsWith(prefix)) return false;
  const [pluginId, instanceId, generationText, id, extra] = view.slice(prefix.length).split('/', 5);
  const generation = Number(generationText);
  return (
    extra === undefined &&
    pluginIdPattern.test(pluginId ?? '') &&
    localIdPattern.test(instanceId ?? '') &&
    Number.isSafeInteger(generation) &&
    generation > 0 &&
    String(generation) === generationText &&
    localIdPattern.test(id ?? '')
  );
}
