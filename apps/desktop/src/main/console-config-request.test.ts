import { expect, it, vi } from 'vitest';
import path from 'node:path';
import {
  ConfigService,
  MemoryConfigStore,
  PluginManager,
  TaskSupervisor,
  CordisRuntimeDriver,
} from '@pet/host-kernel';
import { pluginSectionKey, type PluginManifest, type PluginSectionKey } from '@pet/contracts';
import settingsManifest from '../../../../plugins/ui-settings/plugin.json' with { type: 'json' };
import qqManifest from '../../../../plugins/page-qq/plugin.json' with { type: 'json' };
import qqPlugin from '../../../../plugins/page-qq/src/index.js';
import admission from './builtin-admission.json' with { type: 'json' };
import { handleConsoleConfigRequest } from './console-config-request.js';
import {
  handlePluginSettingsRequest,
  hasSidebarSettingsSection,
  qqSetupAvailable,
} from './plugin-settings-request.js';
import { handleSettingsOpenRequest } from './settings-open-request.js';
const source = {
  senderId: 7,
  expectedId: 7,
  mainFrame: true,
  frameUrl: 'file:///console/index.html',
  expectedUrl: 'file:///console/index.html',
};
const id = { pluginId: 'test.settings', instanceId: 'default' };
const surfaceId = { pluginId: settingsManifest.id, instanceId: 'default' };
function setup(bubble?: boolean) {
  const manifest: PluginManifest = {
    schemaVersion: 1,
    id: id.pluginId,
    version: '1.0.0',
    displayName: { en: 'Settings' },
    description: { en: 'Settings' },
    license: 'MIT',
    host: '^1.0.0',
    platforms: ['win32-x64'],
    entries: { runtime: 'index.js' },
    contributes: [
      {
        kind: 'settings',
        id: 'options',
        section: 'options',
        title: { en: 'Options' },
        ...(bubble ? { bubble } : {}),
      },
    ],
    permissions: [{ kind: 'credentials', keys: ['service-key'] }],
    config: {
      version: 1,
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['name'],
        properties: {
          name: { type: 'string', minLength: 1 },
          key: { type: 'string', format: 'credential-ref', enum: ['service-key'] },
        },
      },
    },
  };
  const manager = new PluginManager({
    driver: new CordisRuntimeDriver(async ({ manifest }) => ({
      activate(ctx) {
        if (manifest.id === qqManifest.id) {
          return qqPlugin.activate({
            ...ctx,
            get host(): never {
              throw new Error('The invitation must only use the supplied account status');
            },
          });
        }
        for (const item of manifest.contributes ?? []) ctx.contribute(item.id);
      },
    })),
    trust: async () => true,
    readiness: async () => null,
    hostApiVersion: '1.0.0',
    platform: 'win32-x64',
  });
  expect(
    manager.install(manifest, { origin: 'user', directory: path.resolve('settings-fixture') }).ok,
  ).toBe(true);
  expect(
    manager.install(settingsManifest, {
      origin: 'builtin',
      directory: path.resolve('plugins/ui-settings'),
    }).ok,
  ).toBe(true);
  const store = new MemoryConfigStore(),
    configs = new ConfigService(store);
  configs.register(id, manifest);
  const owner = manager.get(id)!.owner;
  return {
    host: { manager, tasks: new TaskSupervisor(manager), configs, getPackage: () => null },
    owner,
    store,
  };
}
const consoleSource = { ...source, role: 'console' } as const;
const petSource = {
  ...source,
  role: 'pet',
  frameUrl: 'file:///pet/index.html',
  expectedUrl: 'file:///pet/index.html',
} as const;

it('publishes enabled plugin settings, shares revisions across windows and retires the form on disable', async () => {
  const { host } = setup(true);
  const sections = () => handlePluginSettingsRequest(petSource, 'listSections', [], host);
  try {
    expect(await sections()).toEqual({ ok: true, value: [] });
    expect((await host.manager.enable(id)).ok).toBe(true);
    expect(await sections()).toEqual({ ok: true, value: [] });
    expect((await host.manager.enable(surfaceId)).ok).toBe(true);
    const owner = host.manager.get(id)!.owner;
    expect(await sections()).toEqual({
      ok: true,
      value: [
        {
          owner,
          id: 'options',
          section: 'options',
          title: 'Options',
          view: 'schema',
          bubble: true,
        },
      ],
    });
    const initial = { owner, expectedRevision: 0, data: { name: 'from pet' } };
    expect(
      await handlePluginSettingsRequest(petSource, 'saveConfig', [initial], host),
    ).toMatchObject({ ok: true, value: { snapshot: { revision: 1 } } });
    expect(
      await handlePluginSettingsRequest(consoleSource, 'inspectConfig', [owner], host),
    ).toMatchObject({ ok: true, value: { snapshot: { revision: 1, data: initial.data } } });
    const updated = { ...initial, expectedRevision: 1, data: { name: 'from settings' } };
    expect(
      await handlePluginSettingsRequest(consoleSource, 'saveConfig', [updated], host),
    ).toMatchObject({ ok: true, value: { snapshot: { revision: 2 } } });
    expect(
      await handlePluginSettingsRequest(petSource, 'saveConfig', [initial], host),
    ).toMatchObject({ ok: false, error: { code: 'conflict' } });
    const latest = { ok: true, value: { snapshot: { revision: 2, data: updated.data } } };
    expect(
      await handlePluginSettingsRequest(petSource, 'inspectConfig', [owner], host),
    ).toMatchObject(latest);
    await host.manager.disable(id);
    expect(await sections()).toEqual({ ok: true, value: [] });
    expect(
      (
        await handlePluginSettingsRequest(
          petSource,
          'saveConfig',
          [{ ...initial, expectedRevision: 2 }],
          host,
        )
      ).ok,
    ).toBe(false);
    await host.manager.enable(id);
    expect(
      await handlePluginSettingsRequest(consoleSource, 'inspectConfig', [owner], host),
    ).toMatchObject({ ok: false, error: { code: 'stale-owner' } });
    expect(
      await handlePluginSettingsRequest(
        petSource,
        'inspectConfig',
        [host.manager.get(id)!.owner],
        host,
      ),
    ).toMatchObject(latest);
  } finally {
    await host.manager.shutdown();
  }
});

it('withdraws both windows and cancels a pending write when the settings UI stops', async () => {
  const { host, store } = setup(true);
  try {
    await host.manager.enable(surfaceId);
    await host.manager.enable(id);
    const owner = host.manager.get(id)!.owner;
    vi.spyOn(store, 'read').mockImplementationOnce(async () => {
      expect((await host.manager.disable(surfaceId)).ok).toBe(true);
      return null;
    });
    const save = await handlePluginSettingsRequest(
      petSource,
      'saveConfig',
      [{ owner, expectedRevision: 0, data: { name: 'draft' } }],
      host,
    );
    expect(save).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect(await store.read(id)).toBeNull();
    for (const window of [consoleSource, petSource]) {
      expect(await handlePluginSettingsRequest(window, 'listSections', [], host)).toEqual({
        ok: true,
        value: [],
      });
    }
    expect(host.manager.isLive(owner)).toBe(true);
    expect((await host.manager.enable(surfaceId)).ok).toBe(true);
    expect(
      await handlePluginSettingsRequest(petSource, 'inspectConfig', [owner], host),
    ).toMatchObject({ ok: true, value: { snapshot: null } });
  } finally {
    await host.manager.shutdown();
  }
});

it('keeps active QQ available in the plugin manager when the settings UI is disabled', async () => {
  const { host } = setup();
  const qq = { pluginId: qqManifest.id, instanceId: 'default' };
  const location = { origin: 'builtin', directory: path.resolve('plugins/page-qq') } as const;
  expect(host.manager.install(qqManifest, location).ok).toBe(true);
  const candidate = {
    ...location,
    manifest: host.manager.get(qq)!.manifest,
    files: admission.plugins['pet.page-qq'].files,
  };
  const reviewed = { ...host, getPackage: () => candidate };
  try {
    expect((await host.manager.enable(qq)).ok).toBe(true);
    expect((await host.manager.enable(surfaceId)).ok).toBe(true);
    expect(qqSetupAvailable(reviewed, 'pet')).toBe(true);
    const status = { installed: true, deferred: false, accountConfigured: false };
    const native = { invitationState: vi.fn(async () => status) };
    const list = (window: typeof petSource | typeof consoleSource) =>
      handlePluginSettingsRequest(window, 'listSections', [], reviewed, native);
    const section = {
      id: 'setup',
      section: 'qq',
      title: 'QQ 接入',
      view: 'qq-setup',
      bubble: true,
      owner: host.manager.get(qq)!.owner,
    };
    expect(await list(consoleSource)).toEqual({ ok: true, value: [section] });
    expect(native.invitationState).not.toHaveBeenCalled();
    expect(await list(petSource)).toMatchObject({
      ok: true,
      value: [
        {
          ...section,
          invitation: {
            text: '要在 QQ 上继续聊天吗？',
            actionLabel: '打开 QQ 接入设置',
          },
        },
      ],
    });
    status.accountConfigured = true;
    expect(await list(petSource)).toEqual({ ok: true, value: [section] });
    expect((await host.manager.disable(surfaceId)).ok).toBe(true);
    expect(qqSetupAvailable(reviewed, 'pet')).toBe(false);
    expect(qqSetupAvailable(reviewed, 'console')).toBe(true);
    expect(await handlePluginSettingsRequest(consoleSource, 'listSections', [], reviewed)).toEqual({
      ok: true,
      value: [],
    });
    const replacement = {
      ...settingsManifest,
      id: 'example.bubble-surface',
      contributes: settingsManifest.contributes.filter((item) => item.surface === 'bubble'),
    };
    const userPackage = { origin: 'user', directory: path.resolve('replacement-bubble') } as const;
    expect(host.manager.install(replacement, userPackage).ok).toBe(true);
    expect(
      (await host.manager.enable({ pluginId: replacement.id, instanceId: 'default' })).ok,
    ).toBe(true);
    expect(qqSetupAvailable(reviewed, 'pet')).toBe(true);
    const unreviewed = { ...host, getPackage: () => ({ ...candidate, files: [] }) };
    expect(qqSetupAvailable(unreviewed, 'console')).toBe(false);
    expect((await host.manager.disable(qq)).ok).toBe(true);
    expect(qqSetupAvailable(reviewed, 'console')).toBe(false);
    expect(qqSetupAvailable(reviewed, 'pet')).toBe(false);
  } finally {
    await host.manager.shutdown();
  }
});

it('keeps a settings-only contribution out of the pet configuration bridge', async () => {
  const { host } = setup();
  try {
    await host.manager.enable(surfaceId);
    await host.manager.enable(id);
    const owner = host.manager.get(id)!.owner;
    expect(
      await handlePluginSettingsRequest(consoleSource, 'listSections', [], host),
    ).toMatchObject({ ok: true, value: [{ owner, bubble: false }] });
    expect(await handlePluginSettingsRequest(petSource, 'listSections', [], host)).toEqual({
      ok: true,
      value: [],
    });
    expect(
      await handlePluginSettingsRequest(petSource, 'inspectConfig', [owner], host),
    ).toMatchObject({ ok: false, error: { code: 'permission-denied' } });
    expect(
      (await handlePluginSettingsRequest(consoleSource, 'inspectConfig', [owner], host)).ok,
    ).toBe(true);
  } finally {
    await host.manager.shutdown();
  }
});

it('opens only a registered sidebar section for the current generation', async () => {
  const { host } = setup();
  const open = vi.fn();
  const navigate = vi.fn();
  const inactive = { ok: false, error: { code: 'stale-owner' } };
  const requestOpen = (view: PluginSectionKey, show = open) =>
    handleSettingsOpenRequest(petSource, [{ view }], show, navigate, (key) =>
      hasSidebarSettingsSection(host, key),
    );
  const viewFor = (sectionId = 'options') =>
    pluginSectionKey({ owner: host.manager.get(id)!.owner, id: sectionId });

  try {
    expect((await host.manager.enable(id)).ok).toBe(true);
    const first = viewFor();
    expect(await requestOpen(first)).toMatchObject(inactive);
    expect((await host.manager.enable(surfaceId)).ok).toBe(true);
    expect(await requestOpen(viewFor('unknown'))).toMatchObject(inactive);
    expect(open).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(await requestOpen(first)).toEqual({ ok: true, value: null });
    expect(navigate).toHaveBeenCalledExactlyOnceWith({ view: first });

    // A target can retire while Main waits for the settings window to open.
    const retireWhileOpening = vi.fn(async () => {
      expect((await host.manager.disable(id)).ok).toBe(true);
    });
    expect(await requestOpen(first, retireWhileOpening)).toMatchObject(inactive);
    expect(retireWhileOpening).toHaveBeenCalledOnce();
    expect((await host.manager.enable(id)).ok).toBe(true);
    expect(await requestOpen(first)).toMatchObject(inactive);
    expect(open).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledOnce();

    const current = viewFor();
    expect(current).not.toEqual(first);
    expect(await requestOpen(current)).toEqual({ ok: true, value: null });
    expect(navigate).toHaveBeenNthCalledWith(2, { view: current });
    expect((await host.manager.disable(surfaceId)).ok).toBe(true);
    expect(await requestOpen(current)).toMatchObject(inactive);
    expect(open).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenCalledTimes(2);
  } finally {
    await host.manager.shutdown();
  }
});

it('uses the current disabled owner for pure inspection and a single Result on first save', async () => {
  const { host, owner, store } = setup();
  expect(host.manager.isLive(owner)).toBe(false);
  const inspected = await handleConsoleConfigRequest(source, 'inspect', [owner], host);
  expect(inspected).toMatchObject({
    ok: true,
    value: { snapshot: null, definition: { version: 1 } },
  });
  expect(await store.read(id)).toBeNull();
  expect(
    await handleConsoleConfigRequest(
      source,
      'save',
      [{ owner, expectedRevision: 0, data: { name: 'first', key: 'service-key' } }],
      host,
    ),
  ).toMatchObject({ ok: true, value: { snapshot: { revision: 1 } } });
  expect(host.manager.get(id)!.state).toBe('disabled');
  await host.manager.disable(id);
  expect(await handleConsoleConfigRequest(source, 'inspect', [owner], host)).toMatchObject({
    ok: true,
  });
  expect(
    await handleConsoleConfigRequest(
      source,
      'save',
      [{ owner, expectedRevision: 1, data: { name: 'after-disable', key: 'service-key' } }],
      host,
    ),
  ).toMatchObject({ ok: true, value: { snapshot: { revision: 2 } } });
  expect(
    await handleConsoleConfigRequest(
      source,
      'save',
      [{ owner, expectedRevision: 1, data: { name: 'first', key: 'UNDECLARED_KEY' } }],
      host,
    ),
  ).toMatchObject({ ok: false, error: { code: 'invalid-input' } });
});
it('rejects other windows, subframes and changed URLs before reaching config storage', async () => {
  const { host, owner } = setup(),
    inspect = vi.spyOn(host.configs, 'inspect'),
    save = vi.spyOn(host.configs, 'save');
  for (const changed of [
    { senderId: 8 },
    { mainFrame: false },
    { frameUrl: 'file:///pet/index.html' },
    { frameUrl: source.frameUrl + '?x=1' },
    { frameUrl: 'https://example.com', expectedUrl: 'https://example.com' },
  ]) {
    for (const action of ['inspect', 'save'] as const)
      expect(
        await handleConsoleConfigRequest({ ...source, ...changed }, action, [owner], host),
      ).toMatchObject({ ok: false, error: { code: 'permission-denied' } });
  }
  expect(inspect).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});
it('rejects missing, extra or malformed payloads and stale generations without a write', async () => {
  const { host, owner, store } = setup();
  for (const args of [
    [],
    [owner, owner],
    [{ ...owner, extra: true }],
    [{ ...id }],
    [{ ...owner, generation: 0 }],
  ])
    expect(await handleConsoleConfigRequest(source, 'inspect', args, host)).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
  expect(
    await handleConsoleConfigRequest(
      source,
      'inspect',
      [{ ...owner, generation: owner.generation + 1 }],
      host,
    ),
  ).toMatchObject({ ok: false, error: { code: 'stale-owner' } });
  const request = { owner, expectedRevision: 0, data: { name: 'first' } };
  for (const payload of [
    { ...request, path: 'PRIVATE' },
    { ...request, expectedRevision: -1 },
    { ...request, expectedRevision: 0.5 },
    { ...request, owner: { ...owner, generation: 99 } },
  ])
    expect((await handleConsoleConfigRequest(source, 'save', [payload], host)).ok).toBe(false);
  expect(await store.read(id)).toBeNull();
});
it('does not commit a stopped generation after enable renews its owner during a read', async () => {
  const { host, owner, store } = setup();
  await host.manager.disable(id);
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const began = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const read = store.read.bind(store);
  vi.spyOn(store, 'read').mockImplementationOnce(async (identity) => {
    entered();
    await gate;
    return read(identity);
  });
  const pending = handleConsoleConfigRequest(
    source,
    'save',
    [{ owner, expectedRevision: 0, data: { name: 'old-generation' } }],
    host,
  );
  await began;
  await host.manager.enable(id);
  expect(host.manager.get(id)!.owner.generation).toBeGreaterThan(owner.generation);
  release();
  expect(await pending).toMatchObject({ ok: false, error: { code: 'cancelled' } });
  expect(await store.read(id)).toBeNull();
});
it('cancels a queued save when the owner expires before commit', async () => {
  const { host, owner, store } = setup();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const read = store.read.bind(store);
  vi.spyOn(store, 'read').mockImplementationOnce(async (identity) => {
    await gate;
    return read(identity);
  });
  const pending = handleConsoleConfigRequest(
    source,
    'save',
    [{ owner, expectedRevision: 0, data: { name: 'first' } }],
    host,
  );
  await host.manager.disable(id);
  release();
  expect((await pending).ok).toBe(false);
  expect(await store.read(id)).toBeNull();
});
