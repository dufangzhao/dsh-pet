import type { PluginSettingsSection } from '@pet/contracts';
import { useState } from 'react';

import { pluginSectionKey, type PluginSectionKey } from '../shared/use-plugin-settings.js';

const DISMISSALS = 'pet.plugin-invitation-dismissals';

function readDismissals(): Set<string> {
  try {
    const saved: unknown = JSON.parse(window.sessionStorage.getItem(DISMISSALS) ?? '[]');
    if (Array.isArray(saved)) return new Set(saved.filter((entry) => typeof entry === 'string'));
  } catch {
    // Keep this window usable when session storage is unavailable.
  }
  return new Set();
}

/**
 * 气泡里的邀请就是通往插件设置栏的入口：点一下在桌宠窗口内打开它，
 * 不另开设置窗，也不在这里等一个跨窗口的结果。
 */
export function usePluginInvitation(
  sections: readonly PluginSettingsSection[] | null,
  open: (key: PluginSectionKey) => void,
) {
  const [dismissed, setDismissed] = useState(readDismissals);
  const section = sections?.find(
    (entry) =>
      entry.bubble && entry.invitation !== undefined && !dismissed.has(pluginSectionKey(entry)),
  );
  if (!section?.invitation) return null;

  const key = pluginSectionKey(section);
  const dismiss = (): void => {
    const next = new Set(dismissed).add(key);
    setDismissed(next);
    try {
      window.sessionStorage.setItem(DISMISSALS, JSON.stringify([...next]));
    } catch {
      // The window still remembers the dismissal until it reloads.
    }
  };

  return {
    ...section.invitation,
    key,
    open: (): void => {
      open(key);
      dismiss();
    },
    dismiss,
  };
}
