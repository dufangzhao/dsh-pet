import type { ConfigInspection, ConfigSave } from './config.js';
import type { ConsoleConfigSaveRequest } from './console.js';
import type { Result } from './errors.js';
import type { LocalId, OwnerRef } from './ids.js';

export const SETTINGS_UI_PLUGIN_ID = 'pet.ui-settings';
export const QQ_SETTINGS_PLUGIN_ID = 'pet.page-qq';

export type PluginSectionKey = `plugin:${string}`;

export function pluginSectionKey({
  owner,
  id,
}: Pick<PluginSettingsSection, 'owner' | 'id'>): PluginSectionKey {
  return `plugin:${owner.pluginId}/${owner.instanceId}/${owner.generation}/${id}`;
}

export interface PluginSettingsInvitation {
  readonly text: string;
  readonly actionLabel: string;
}

/** A live settings contribution. The host selects the renderer for this owner. */
export interface PluginSettingsSection {
  readonly owner: OwnerRef;
  readonly id: LocalId;
  readonly section: LocalId;
  readonly title: string;
  readonly view: 'schema' | 'qq-setup';
  readonly bubble: boolean;
  readonly invitation?: PluginSettingsInvitation;
}

export const PLUGIN_SETTINGS_IPC = {
  listSections: 'pet:plugin-settings:sections',
  inspectConfig: 'pet:plugin-settings:inspect',
  saveConfig: 'pet:plugin-settings:save',
  changed: 'pet:plugin-settings:changed',
} as const;

export interface PluginSettingsBridge {
  listSections(): Promise<Result<readonly PluginSettingsSection[]>>;
  inspectConfig(owner: OwnerRef): Promise<Result<ConfigInspection>>;
  saveConfig(request: ConsoleConfigSaveRequest): Promise<Result<ConfigSave>>;
  onChanged(listener: () => void): () => void;
}
