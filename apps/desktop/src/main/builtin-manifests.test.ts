import { expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateAvatarPackManifest, validateManifest } from '@pet/contracts/validation';
import { ConfigService, MemoryConfigStore } from '@pet/host-kernel';
import type { DesktopHost } from './desktop-host.js';
import {
  desktopWindowSnapshot,
  LocalPresentationController,
  showPetFromTray,
} from './local-presentation-controller.js';
import { footInsetDip } from './windows/pet-foot-inset.js';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
it.each([
  'audio-capture',
  'avatar-default',
  'companion-client',
  'local-agent-link',
  'page-appearance',
  'page-conversation',
  'page-persona',
  'page-qq',
  'page-start',
  'profile',
  'speech-output',
  'ui-settings',
])('discovers and prepares the real %s plugin manifest', async (name) => {
  const parsed = validateManifest(
    JSON.parse(await readFile(path.join(root, 'plugins', name, 'plugin.json'), 'utf8')),
  );
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) return;
  const configs = new ConfigService(new MemoryConfigStore());
  const identity = { pluginId: parsed.value.id, instanceId: 'default' };
  const prepared = configs.register(identity, parsed.value);
  expect(prepared.ok).toBe(true);
  if (name === 'profile' && prepared.ok) {
    const { defaults, validate } = prepared.value;
    expect(defaults).toMatchObject({ figure: 'dafeiyu', roam: 'calm' });
    for (const figure of ['minimal', 'round'])
      expect(validate({ ...defaults, figure }).ok).toBe(true);
  }
  configs.close();
});

it('restores a shortcut-hidden pet through the profile revision and shows the window', async () => {
  const manifest = validateManifest(
    JSON.parse(await readFile(path.join(root, 'plugins', 'profile', 'plugin.json'), 'utf8')),
  );
  if (!manifest.ok) throw new Error('Invalid profile manifest');
  const configs = new ConfigService(new MemoryConfigStore());
  try {
    const identity = { pluginId: manifest.value.id, instanceId: 'default' };
    expect(configs.register(identity, manifest.value).ok).toBe(true);
    expect((await configs.initialize(identity)).ok).toBe(true);
    const host = {
      configs,
      manager: { get: () => ({ owner: identity }), isActive: () => true },
    } as unknown as DesktopHost;
    let visible = true;
    const showInactive = vi.fn(() => {
      visible = true;
    });
    const window = { isDestroyed: () => false, isVisible: () => visible };
    const controller = new LocalPresentationController(
      host,
      () => desktopWindowSnapshot(window),
      vi.fn(),
      (preferences) => {
        if (!preferences.visible) visible = false;
        else if (!visible) showInactive();
      },
    );
    const before = await controller.snapshot();
    expect((await controller.save(before.revision, { visible: false })).ok).toBe(true);
    expect(window.isVisible()).toBe(false);

    await showPetFromTray(controller, () => showInactive());

    expect(await controller.snapshot()).toMatchObject({
      revision: before.revision + 2,
      preferences: { visible: true },
      desktop: { available: true, shown: true },
    });
    expect(showInactive).toHaveBeenCalledOnce();
  } finally {
    configs.close();
  }
});

it.each(['sprite', 'puppet'] as const)(
  'uses canvas height for the %s foot inset',
  async (renderer) => {
    const result = validateAvatarPackManifest(
      JSON.parse(
        await readFile(path.join(root, 'apps/desktop/assets/avatars/dafeiyu/avatar.json'), 'utf8'),
      ),
    );
    if (!result.ok) throw new Error('Invalid avatar manifest');
    const manifest = {
      ...result.value,
      renderer,
      canvas: { width: 320, height: 160 },
      anchors: { footBaselineY: 0.94 },
    };
    const packs = [{ origin: 'builtin' as const, manifest, assetUrls: {}, previewUrl: null }];
    expect(footInsetDip({ figure: manifest.id, size: 'normal' }, packs)).toBe(5);
  },
);
