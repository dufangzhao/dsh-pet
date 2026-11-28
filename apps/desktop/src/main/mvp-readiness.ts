import { VOICE_CAPTURE_PLUGIN_ID } from '@pet/contracts';
import type { HostAdapterAvailability } from './host-readiness.js';
/** Native adapter availability only; authorization still belongs to PermissionKernel. */
export function mvpReadiness(captureInstalled = false): HostAdapterAvailability {
  return {
    permission(permission, manifest) {
      if (permission.kind === 'files' && permission.scope === 'plugin-data') return true;
      if (manifest.id === VOICE_CAPTURE_PLUGIN_ID && permission.kind === 'microphone')
        return captureInstalled;
      return false;
    },
  };
}
