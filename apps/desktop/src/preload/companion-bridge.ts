import {
  DESKTOP_COMPANION_IPC,
  DESKTOP_COMPANION_AGENT_IPC,
  DESKTOP_LOCAL_HOST_IPC,
  PLUGIN_SETTINGS_IPC,
  type PluginSettingsSection,
  type PluginSettingsBridge,
  type ConfigInspection,
  type ConfigSave,
  QQ_SETUP_IPC,
  type QQSetupBridge,
  type QQSetupState,
  type LocalHostSourceReview,
  DESKTOP_PRESENTATION_IPC,
  makeError,
  type DesktopCompanionBridge,
  type DesktopLocalHostBridge,
  type DesktopPresentationBridge,
  type DesktopPresentationSnapshot,
  type Result,
} from '@pet/contracts';
export type Invoke = (channel: string, ...args: unknown[]) => Promise<unknown>;
export function call<T>(invoke: Invoke, channel: string, count: number) {
  return async (...args: unknown[]): Promise<Result<T>> => {
    if (args.length !== count) return { ok: false, error: makeError('invalid-input', false) };
    try {
      return (await invoke(channel, ...args)) as Result<T>;
    } catch {
      return { ok: false, error: makeError('unavailable', false) };
    }
  };
}
export function subscription(listen: (listener: () => void) => () => void) {
  return (listener: () => void): (() => void) => {
    if (typeof listener !== 'function') throw new TypeError('Expected callback');
    return listen(listener);
  };
}
export function createDesktopCompanionBridge(
  invoke: Invoke,
  listen: (listener: () => void) => () => void,
  listenDeployment: (listener: () => void) => () => void,
): DesktopCompanionBridge {
  const noArgs = new Set(['getState', 'getDeploymentChoice']);
  const events = new Set(['changed', 'deploymentChoiceChanged']);
  const methods = Object.fromEntries(
    Object.entries({ ...DESKTOP_COMPANION_IPC, ...DESKTOP_COMPANION_AGENT_IPC })
      .filter(([name]) => !events.has(name))
      .map(([name, channel]) => [name, call(invoke, channel, noArgs.has(name) ? 0 : 1)]),
  );
  return Object.freeze({
    ...methods,
    version: 1,
    onChanged: subscription(listen),
    onDeploymentChoiceChanged: subscription(listenDeployment),
  }) as unknown as DesktopCompanionBridge;
}
export function createDesktopLocalHostBridge(
  invoke: Invoke,
  listen: (listener: () => void) => () => void,
): DesktopLocalHostBridge {
  const methods = Object.fromEntries(
    Object.entries(DESKTOP_LOCAL_HOST_IPC)
      .filter(([name]) => name !== 'changed')
      .map(([name, channel]) => [
        name,
        call(invoke, channel, name === 'getState' || name === 'start' ? 0 : 1),
      ]),
  );
  return Object.freeze({
    ...methods,
    version: 1,
    onChanged: subscription(listen),
  }) as unknown as DesktopLocalHostBridge;
}
export function createPluginSettingsBridge(
  invoke: Invoke,
  listen: (listener: () => void) => () => void,
): PluginSettingsBridge {
  return Object.freeze({
    listSections: call<readonly PluginSettingsSection[]>(
      invoke,
      PLUGIN_SETTINGS_IPC.listSections,
      0,
    ),
    inspectConfig: call<ConfigInspection>(invoke, PLUGIN_SETTINGS_IPC.inspectConfig, 1),
    saveConfig: call<ConfigSave>(invoke, PLUGIN_SETTINGS_IPC.saveConfig, 1),
    onChanged: subscription(listen),
  });
}
export function createQQSetupBridge(
  invoke: Invoke,
  listen: (listener: () => void) => () => void,
): QQSetupBridge {
  return Object.freeze({
    getState: call<QQSetupState>(invoke, QQ_SETUP_IPC.getState, 0),
    updateProgress: call<null>(invoke, QQ_SETUP_IPC.updateProgress, 1),
    prepare: call<null>(invoke, QQ_SETUP_IPC.prepare, 1),
    saveAccount: call<null>(invoke, QQ_SETUP_IPC.saveAccount, 1),
    saveManagementUrl: call<null>(invoke, QQ_SETUP_IPC.saveManagementUrl, 1),
    openManagement: call<null>(invoke, QQ_SETUP_IPC.openManagement, 1),
    reviewOfficial: call<LocalHostSourceReview>(invoke, QQ_SETUP_IPC.reviewOfficial, 1),
    manageOfficial: call<null>(invoke, QQ_SETUP_IPC.manageOfficial, 1),
    onChanged: subscription(listen),
  });
}
export function createDesktopPresentationBridge(
  invoke: Invoke,
  listen: (listener: () => void) => () => void,
): DesktopPresentationBridge {
  return Object.freeze({
    version: 1,
    getSnapshot: call<DesktopPresentationSnapshot>(invoke, DESKTOP_PRESENTATION_IPC.snapshot, 0),
    save: call<DesktopPresentationSnapshot>(invoke, DESKTOP_PRESENTATION_IPC.save, 1),
    onChanged: subscription(listen),
  });
}
