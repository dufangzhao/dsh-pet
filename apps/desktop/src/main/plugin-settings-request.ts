import {
  makeError,
  QQ_SETTINGS_PLUGIN_ID,
  type ConfigInspection,
  type ConfigSave,
  type PluginSettingsSection,
  type Result,
} from '@pet/contracts';
import { sameOwner } from '@pet/host-kernel';
import { admittedApplicationSource } from './application-admission.js';
import { handleConsoleConfigRequest } from './console-config-request.js';
import type { DemoRequestSource } from './demo-request.js';
import type { DesktopHost } from './desktop-host.js';
import { isTrustedPetSource } from './ipc-request.js';

type SettingsHost = Pick<DesktopHost, 'manager' | 'configs' | 'getPackage'>;

export function pluginSettingsSurface(host: SettingsHost, role: DemoRequestSource['role']) {
  const contributions = host.manager.contributions();
  const target = role === 'pet' ? 'bubble' : 'sidebar';
  const surface = contributions.find(
    ({ declaration }) => declaration.kind === 'settings-surface' && declaration.surface === target,
  );
  const signal = surface && host.manager.signal(surface.owner);
  if (!signal || signal.aborted) return null;

  const sections: PluginSettingsSection[] = [];
  for (const { owner, id, declaration } of contributions) {
    if (declaration.kind !== 'settings' || (role === 'pet' && !declaration.bubble)) continue;
    const source =
      owner.pluginId === QQ_SETTINGS_PLUGIN_ID && owner.instanceId === 'default'
        ? host.getPackage(owner)
        : null;
    sections.push({
      owner,
      id,
      section: declaration.section,
      title: declaration.title['zh-CN'] ?? Object.values(declaration.title)[0]!,
      view: source && admittedApplicationSource(source) ? 'qq-setup' : 'schema',
      bubble: declaration.bubble === true,
    });
  }
  return { signal, sections };
}

export async function handlePluginSettingsRequest(
  source: DemoRequestSource,
  action: 'listSections' | 'inspectConfig' | 'saveConfig',
  args: readonly unknown[],
  host: SettingsHost,
): Promise<Result<readonly PluginSettingsSection[] | ConfigInspection | ConfigSave>> {
  if (!isTrustedPetSource(source))
    return { ok: false, error: makeError('permission-denied', false) };
  if (action === 'listSections')
    return args.length === 0
      ? { ok: true, value: pluginSettingsSurface(host, source.role)?.sections ?? [] }
      : { ok: false, error: makeError('invalid-input', false) };
  return handleConsoleConfigRequest(
    source,
    action === 'inspectConfig' ? 'inspect' : 'save',
    args,
    host,
    (owner) => {
      const surface = pluginSettingsSurface(host, source.role);
      return surface?.sections.some(
        (section) => section.view === 'schema' && sameOwner(section.owner, owner),
      )
        ? surface.signal
        : null;
    },
  );
}
