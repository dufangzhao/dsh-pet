import type { PluginSettingsSection } from '@pet/contracts';
import { useRef, useState } from 'react';

import { pluginSectionKey, type PluginSectionKey } from '../shared/use-plugin-settings.js';
import { PET_COPY } from './copy.js';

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

export function usePluginInvitation(sections: readonly PluginSettingsSection[] | null) {
  const [dismissed, setDismissed] = useState(readDismissals);
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState<PluginSectionKey | null>(null);
  const inFlight = useRef(false);
  const latestDismissals = useRef(dismissed);
  const launcher = typeof window === 'undefined' ? undefined : window.petSettings;
  const section = sections?.find(
    (entry) =>
      entry.bubble && entry.invitation !== undefined && !dismissed.has(pluginSectionKey(entry)),
  );
  if (!launcher || !section?.invitation) return null;

  const key = pluginSectionKey(section);
  const dismiss = (): void => {
    const next = new Set(latestDismissals.current).add(key);
    latestDismissals.current = next;
    setDismissed(next);
    try {
      window.sessionStorage.setItem(DISMISSALS, JSON.stringify([...next]));
    } catch {
      // The window still remembers the dismissal until it reloads.
    }
  };

  const open = async (): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    setOpening(true);
    setFailed(null);
    try {
      const result = await launcher.open({ view: key });
      if (result.ok) dismiss();
      else setFailed(key);
    } catch {
      setFailed(key);
    } finally {
      inFlight.current = false;
      setOpening(false);
    }
  };

  return {
    ...section.invitation,
    key,
    opening,
    error: failed === key ? PET_COPY.settingsFailed : null,
    open,
    dismiss,
  };
}
