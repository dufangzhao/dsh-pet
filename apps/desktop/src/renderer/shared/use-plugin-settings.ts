import type { OwnerRef, PluginSettingsSection } from '@pet/contracts';
import { useEffect, useState } from 'react';

const EMPTY: readonly PluginSettingsSection[] = [];

export function pluginOwnerKey(owner: OwnerRef): string {
  return `${owner.pluginId}/${owner.instanceId}/${owner.generation}`;
}

export type PluginSectionKey = `plugin:${string}`;

export function pluginSectionKey(section: PluginSettingsSection): PluginSectionKey {
  return `plugin:${pluginOwnerKey(section.owner)}/${section.id}`;
}

export function usePluginSettings() {
  const bridge = typeof window === 'undefined' ? undefined : window.petPluginSettings;
  const [sections, setSections] = useState<readonly PluginSettingsSection[] | null>(null);

  useEffect(() => {
    if (!bridge) return;
    let active = true;
    let request = 0;
    const refresh = async () => {
      const id = ++request;
      try {
        const result = await bridge.listSections();
        if (active && request === id) {
          if (result.ok) setSections(result.value);
          else setSections((known) => known ?? EMPTY);
        }
      } catch {
        if (active && request === id) setSections((known) => known ?? EMPTY);
      }
    };
    const unsubscribe = bridge.onChanged(() => void refresh());
    void refresh();
    return () => {
      active = false;
      unsubscribe();
    };
  }, [bridge]);

  return { bridge, sections: bridge ? sections : EMPTY };
}
