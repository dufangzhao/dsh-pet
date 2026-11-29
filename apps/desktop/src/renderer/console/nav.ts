/** Settings navigation groups, plus sections published by active plugins. */
import type { PluginSettingsSection } from '@pet/contracts';

import { pluginSectionKey, type PluginSectionKey } from '../shared/use-plugin-settings.js';
import type { SettingsNavIcon } from './icons.js';
import type { SettingsNavGroup, SettingsNavItem } from './settings-shell.js';

export type ConsoleView =
  'start' | 'conversation' | 'persona' | 'appearance' | 'pet' | 'model' | 'asr' | 'tts';

export interface ConsoleNavGroup {
  readonly id: SettingsNavGroup;
  readonly label: string;
}

export const CONSOLE_NAV_GROUPS: readonly ConsoleNavGroup[] = [
  { id: 'main', label: '智能体' },
  { id: 'desktop', label: '桌面' },
  { id: 'plugins', label: '插件' },
];

const VIEW_ICON: Readonly<Record<ConsoleView, SettingsNavIcon>> = {
  start: 'connect',
  conversation: 'chat',
  persona: 'bot',
  appearance: 'sliders',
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
  { id: 'start', label: 'Agent 连接', group: 'main' },
  { id: 'conversation', label: '对话', group: 'main' },
  { id: 'persona', label: '人格', group: 'main' },
  { id: 'pet', label: '桌宠', group: 'desktop' },
  { id: 'appearance', label: '习惯', group: 'desktop' },
  { id: 'model', label: '模型网关', group: 'plugins' },
  { id: 'asr', label: '语音输入', group: 'plugins' },
  { id: 'tts', label: '语音输出', group: 'plugins' },
];

export const CONSOLE_VIEW_SUMMARY: Readonly<Record<ConsoleView, string>> = {
  start: '',
  conversation: '和同一个助手说过的话、它做过的事，都在这一条时间线上。',
  persona: 'Agent 的人格与记忆。',
  appearance: '界面配色、气泡大小示例、右键与悬停快捷按键及日常配套设置。',
  pet: '形象更换、桌面展示、交互、全屏点击与动画帧率。',
  model: '配置 Agent 用于文字回复的模型网关。',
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

function isPluginSectionKey(value: string): value is PluginSectionKey {
  return value.startsWith('plugin:');
}

/** Contribution links are resolved against the active section list by the console. */
export function resolveConsoleView(value: string): ConsoleView | PluginSectionKey | 'qq' | null {
  if (isConsoleView(value) || isPluginSectionKey(value)) return value;
  if (value === 'voice') return 'asr';
  // 这一栏对外叫「习惯」，内部视图 id 仍是 appearance：旧路由与插件贡献继续命中。
  if (value === 'habits') return 'appearance';
  if (value === 'qq' || value === 'local-host') return 'qq';
  return null;
}
