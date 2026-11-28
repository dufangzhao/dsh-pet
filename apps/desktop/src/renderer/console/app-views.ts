import type { SettingsNavItem } from './settings-shell.js';

/** 恢复类入口：日常页之外仍然可达，但不占主视线。 */
export const RECOVERY_ITEMS: readonly SettingsNavItem[] = [
  { id: 'plugins', label: '插件', icon: 'puzzle', quiet: true },
  { id: 'permissions', label: '权限', icon: 'shield', quiet: true },
  { id: 'about', label: '关于', icon: 'info', quiet: true },
];
