import { useCallback, useState } from 'react';

import {
  needsDeploymentChoice,
  useDeploymentChoice,
  type DeploymentTarget,
} from '../shared/use-deployment-choice.js';
import type { PetBubbleChoice } from './PetBubble.js';
import { PET_COPY } from './copy.js';

export interface DeploymentPrompt {
  readonly key: string;
  readonly text: string;
  readonly choices: readonly PetBubbleChoice[];
  readonly error: string | null;
  readonly dismiss: () => void;
}

/**
 * The first-run question in the pet's bubble: deploy a local Agent or connect a remote one.
 * Null when there is nothing to ask: the choice is made or still loading, the user closed the
 * bubble, or this window has no companion bridge.
 */
export function useDeploymentPrompt(): DeploymentPrompt | null {
  const deployment = useDeploymentChoice();
  const save = deployment.choose;
  const [dismissed, setDismissed] = useState(false);
  // Remote is saved, but the settings window it leads to did not open.
  const [settingsFailed, setSettingsFailed] = useState(false);
  const [opening, setOpening] = useState(false);

  const openSettings = useCallback(async (): Promise<void> => {
    const launcher = typeof window === 'undefined' ? undefined : window.petSettings;
    setOpening(true);
    let opened: boolean;
    try {
      opened = launcher !== undefined && (await launcher.open({ view: 'start' })).ok;
    } catch {
      opened = false;
    }
    setOpening(false);
    setSettingsFailed(!opened);
  }, []);

  const choose = useCallback(
    async (mode: DeploymentTarget): Promise<void> => {
      // Saving `local` is enough: Main starts the local Agent itself.
      if ((await save(mode)) && mode === 'remote') await openSettings();
    },
    [save, openSettings],
  );
  const dismiss = useCallback((): void => {
    setDismissed(true);
  }, []);

  if (dismissed) return null;
  if (settingsFailed) {
    return {
      key: 'deployment:settings',
      text: PET_COPY.deploymentSettingsFailed,
      choices: [
        {
          key: 'settings',
          label: PET_COPY.deploymentOpenSettings,
          busy: opening,
          disabled: opening,
          onActivate: () => void openSettings(),
        },
      ],
      error: null,
      dismiss,
    };
  }
  if (!needsDeploymentChoice(deployment)) return null;
  const { saving } = deployment;
  return {
    key: 'deployment:ask',
    text: PET_COPY.deploymentQuestion,
    choices: [
      {
        key: 'local',
        label: PET_COPY.deploymentLocal,
        busy: saving === 'local',
        disabled: saving !== null,
        onActivate: () => void choose('local'),
      },
      {
        key: 'remote',
        label: PET_COPY.deploymentRemote,
        busy: saving === 'remote',
        disabled: saving !== null,
        onActivate: () => void choose('remote'),
      },
    ],
    error: deployment.error,
    dismiss,
  };
}
