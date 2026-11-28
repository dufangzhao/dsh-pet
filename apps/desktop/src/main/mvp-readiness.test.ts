import { expect, it } from 'vitest';
import { mvpReadiness } from './mvp-readiness.js';
import {
  VOICE_CAPTURE_PLUGIN_ID,
  type PluginManifest,
  type PermissionDeclaration,
} from '@pet/contracts';
const capture = { id: VOICE_CAPTURE_PLUGIN_ID } as PluginManifest;
const other = { id: 'pet.ui-settings' } as PluginManifest;
it('admits plugin-data files for every builtin', () => {
  const files: PermissionDeclaration = { kind: 'files', scope: 'plugin-data', access: 'write' };
  expect(mvpReadiness().permission?.(files, other, {})).toBe(true);
  expect(mvpReadiness(true).permission?.(files, capture, {})).toBe(true);
});
it('admits only the exact capture source when its native adapter is installed, without generic mic readiness', () => {
  const microphone: PermissionDeclaration = { kind: 'microphone' };
  expect(mvpReadiness().permission?.(microphone, capture, {})).toBe(false);
  expect(mvpReadiness(true).permission?.(microphone, capture, {})).toBe(true);
  expect(mvpReadiness(true).permission?.(microphone, other, {})).toBe(false);
});
it('leaves every other permission to the permission kernel', () => {
  const network: PermissionDeclaration = { kind: 'network', origins: ['https://example.com'] };
  expect(mvpReadiness(true).permission?.(network, capture, {})).toBe(false);
});
