import {
  makeError,
  pluginSectionKey,
  QQ_SETTINGS_PLUGIN_ID,
  type ConfigInspection,
  type ConfigSave,
  type PluginSettingsSection,
  type Result,
} from '@pet/contracts';
import { record, sameOwner } from '@pet/host-kernel';
import { admittedApplicationSource } from './application-admission.js';
import { handleConsoleConfigRequest } from './console-config-request.js';
import type { DemoRequestSource } from './demo-request.js';
import type { DesktopHost } from './desktop-host.js';
import { isTrustedPetSource } from './ipc-request.js';

import type { QQSetupController } from './qq-setup.js';

type SettingsHost = Pick<DesktopHost, 'manager' | 'configs' | 'getPackage' | 'tasks'>;
type InvitationSource = Pick<QQSetupController, 'invitationState'>;
type SettingsEntry = PluginSettingsSection & { invitationCommand?: string };

function settingsSections(
  host: SettingsHost,
  role: DemoRequestSource['role'],
  contributions = host.manager.contributions(),
) {
  const sections: SettingsEntry[] = [];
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
      ...(declaration.invitationCommand && { invitationCommand: declaration.invitationCommand }),
    });
  }
  return sections;
}

function settingsSurfaceSignal(
  host: SettingsHost,
  target: 'bubble' | 'sidebar',
  contributions = host.manager.contributions(),
) {
  const surface = contributions.find(
    ({ declaration }) => declaration.kind === 'settings-surface' && declaration.surface === target,
  );
  const signal = surface && host.manager.signal(surface.owner);
  return signal && !signal.aborted ? signal : null;
}

function pluginSettingsSurface(host: SettingsHost, role: DemoRequestSource['role']) {
  const contributions = host.manager.contributions();
  const signal = settingsSurfaceSignal(host, role === 'pet' ? 'bubble' : 'sidebar', contributions);
  return signal && { signal, sections: settingsSections(host, role, contributions) };
}

async function readInvitation(
  host: SettingsHost,
  section: PluginSettingsSection,
  commandId: string,
  signal: AbortSignal,
  qq?: InvitationSource,
) {
  const command = host.manager.resolveCommand(section.owner, commandId);
  if (!command.ok) return null;
  const task = host.tasks.run(
    section.owner,
    async (context) => {
      // Only the reviewed QQ section receives facts from the native account store.
      const input = section.view === 'qq-setup' && qq ? await qq.invitationState() : null;
      context.signal.throwIfAborted();
      return command.value(context, input);
    },
    { signal, timeoutMs: 5000 },
  );
  if (!task.ok) return null;
  try {
    const result = await task.value.result;
    const message = result.ok ? record(result.value) : null;
    const text = message?.['text'];
    const actionLabel = message?.['actionLabel'];
    return typeof text === 'string' &&
      text.trim() &&
      typeof actionLabel === 'string' &&
      actionLabel.trim()
      ? { text: text.trim(), actionLabel: actionLabel.trim() }
      : null;
  } finally {
    task.value.release();
  }
}

async function listSections(
  host: SettingsHost,
  role: DemoRequestSource['role'],
  qq?: InvitationSource,
) {
  const surface = pluginSettingsSurface(host, role);
  if (!surface) return [];
  const sidebar = role === 'pet' && settingsSurfaceSignal(host, 'sidebar');
  const signal = sidebar && AbortSignal.any([surface.signal, sidebar]);
  const entries = await Promise.all(
    surface.sections.map(async ({ invitationCommand, ...section }) => ({
      section,
      invitation:
        invitationCommand && signal
          ? await readInvitation(host, section, invitationCommand, signal, qq)
          : null,
    })),
  );
  if (surface.signal.aborted) return [];
  return entries
    .filter(({ section }) => host.manager.isActive(section.owner))
    .map(({ section, invitation }) =>
      invitation && signal && !signal.aborted ? { ...section, invitation } : section,
    );
}

export function hasSidebarSettingsSection(host: SettingsHost, view: string): boolean {
  return (
    pluginSettingsSurface(host, 'console')?.sections.some(
      (section) => pluginSectionKey(section) === view,
    ) === true
  );
}

export function qqSetupAvailable(host: SettingsHost, role: DemoRequestSource['role']): boolean {
  // The console also hosts the independent plugin manager.
  const sections =
    role === 'console' ? settingsSections(host, role) : pluginSettingsSurface(host, role)?.sections;
  return sections?.some((section) => section.view === 'qq-setup') === true;
}

export async function handlePluginSettingsRequest(
  source: DemoRequestSource,
  action: 'listSections' | 'inspectConfig' | 'saveConfig',
  args: readonly unknown[],
  host: SettingsHost,
  qq?: InvitationSource,
): Promise<Result<readonly PluginSettingsSection[] | ConfigInspection | ConfigSave>> {
  if (!isTrustedPetSource(source))
    return { ok: false, error: makeError('permission-denied', false) };
  if (action === 'listSections')
    return args.length === 0
      ? { ok: true, value: await listSections(host, source.role, qq) }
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
