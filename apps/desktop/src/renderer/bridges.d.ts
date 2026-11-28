import type {
  DesktopCompanionBridge,
  DesktopLocalHostBridge,
  QQSetupBridge,
  PluginSettingsBridge,
  DesktopPresentationBridge,
  ConsoleBridge,
  SettingsLauncher,
} from '@pet/contracts';

declare global {
  interface Window {
    readonly petCompanion?: DesktopCompanionBridge;
    readonly petLocalPresentation?: DesktopPresentationBridge;
    readonly petConsole?: ConsoleBridge;
    /** 独立本地宿主的管理面；缺失表示这台机器没有本地宿主桥。 */
    readonly petLocalHost?: DesktopLocalHostBridge;
    readonly petQQSetup?: QQSetupBridge;
    readonly petPluginSettings?: PluginSettingsBridge;
    readonly petSettings?: SettingsLauncher;
  }
}
