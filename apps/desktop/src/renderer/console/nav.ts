/** Settings navigation groups, plus sections published by active plugins. */
import type { PluginSettingsSection } from '@pet/contracts';

import { pluginSectionKey } from '../shared/use-plugin-settings.js';
import type { SettingsNavIcon } from './icons.js';
import type { SettingsNavItem } from './settings-shell.js';

export type ConsoleView =
  'start' | 'conversation' | 'persona' | 'appearance' | 'pet' | 'model' | 'asr' | 'tts';

export interface ConsoleNavGroup {
  readonly id: 'main' | 'assistant' | 'plugins';
  readonly label: string;
}

export const CONSOLE_NAV_GROUPS: readonly ConsoleNavGroup[] = [
  { id: 'main', label: '连接' },
  { id: 'assistant', label: '助手' },
  { id: 'plugins', label: '插件' },
];

const VIEW_ICON: Readonly<Record<ConsoleView, SettingsNavIcon>> = {
  start: 'connect',
  conversation: 'chat',
  persona: 'bot',
  appearance: 'shirt',
  pet: 'cat',
  model: 'model',
  asr: 'microphone',
  tts: 'volume',
};

export const CONSOLE_VIEWS: readonly {
  id: ConsoleView;
  label: string;
  group: ConsoleNavGroup['id'];
}[] = [
  { id: 'start', label: '开始', group: 'main' },
  { id: 'conversation', label: '对话', group: 'main' },
  { id: 'persona', label: '人格', group: 'assistant' },
  { id: 'appearance', label: '外观', group: 'assistant' },
  { id: 'pet', label: '桌宠', group: 'assistant' },
  { id: 'model', label: '模型', group: 'plugins' },
  { id: 'asr', label: '语音输入', group: 'plugins' },
  { id: 'tts', label: '语音输出', group: 'plugins' },
];

export const CONSOLE_VIEW_SUMMARY: Readonly<Record<ConsoleView, string>> = {
  start: '',
  conversation: '和同一个助手说过的话、它做过的事，都在这一条时间线上。',
  persona: '服务里的助手是谁，以及这台机器上它怎么说话。',
  appearance: '桌面上的样子：形态、配色、大小和是否显示。',
  pet: '桌宠在这台机器上的显示与交互。',
  model: '服务里的模型连接与当前回复来源。',
  asr: '你说的话怎么变成文字。',
  tts: '回复怎么变成声音。',
};

export function consoleNavItems(
  sections: readonly PluginSettingsSection[] = [],
): SettingsNavItem[] {
  return [
    ...CONSOLE_VIEWS.map((item) => ({
      id: item.id,
      label: item.label,
      icon: VIEW_ICON[item.id],
      group: item.group,
    })),
    ...sections.map((section): SettingsNavItem => ({
      id: pluginSectionKey(section),
      label: section.title,
      icon: section.view === 'qq-setup' ? 'qq' : 'puzzle',
      group: 'plugins',
    })),
  ];
}

export function consoleViewLabel(view: ConsoleView): string {
  return CONSOLE_VIEWS.find((item) => item.id === view)?.label ?? view;
}

export function isConsoleView(value: string): value is ConsoleView {
  return CONSOLE_VIEWS.some((item) => item.id === value);
}

/** A QQ link waits for the active contribution list before it can select a page. */
export function resolveConsoleView(value: string): ConsoleView | 'qq' | null {
  if (isConsoleView(value)) return value;
  if (value === 'voice') return 'asr';
  if (value === 'qq' || value === 'local-host') return 'qq';
  return null;
}
