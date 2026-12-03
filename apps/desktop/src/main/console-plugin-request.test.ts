import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  QQ_SETTINGS_PLUGIN_ID,
  SPEECH_FEATURE_PLUGIN_ID,
  type PluginManifest,
} from '@pet/contracts';
import {
  ConfigService,
  FileConfigStore,
  MemoryConfigStore,
  PluginManager,
  CordisRuntimeDriver,
} from '@pet/host-kernel';
import { ConsolePluginRequests } from './console-plugin-request.js';
import { consoleSnapshot } from './console-snapshot.js';
import { SharedApplicationState } from './shared-application-state.js';
const source = {
  senderId: 7,
  expectedId: 7,
  mainFrame: true,
  frameUrl: 'file:///console/index.html',
  expectedUrl: 'file:///console/index.html',
};
const id = { pluginId: 'test.actions', instanceId: 'default' };
const hosts: { manager: PluginManager; configs: ConfigService }[] = [];
const ledgerRoots: string[] = [];
async function ledgerFixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'console-plugin-ledger-'));
  ledgerRoots.push(root);
  const directory = path.join(root, 'host-settings');
  await mkdir(directory);
  const ledger = await SharedApplicationState.create(root);
  return { root, ledger, store: new FileConfigStore(directory) };
}
async function setup(
  options: {
    trust?: boolean;
    remove?: () => Promise<boolean>;
    protected?: boolean;
    cleanupFails?: boolean;
    adopted?: (pluginId: string, enabled: boolean) => Promise<void>;
  } = {},
) {
  let received: unknown;
  const manifest: PluginManifest = {
    schemaVersion: 1,
    id: id.pluginId,
    version: '1.0.0',
    displayName: { en: 'Actions' },
    description: { en: 'Actions' },
    license: 'MIT',
    host: '^1.0.0',
    platforms: ['win32-x64'],
    entries: { runtime: 'index.mjs' },
    contributes: [
      { id: 'settings', kind: 'settings', section: 'general', title: { en: 'Settings' } },
    ],
    config: {
      version: 1,
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { count: { type: 'integer', default: 1 } },
      },
    },
  };
  const directory = path.resolve('actions-fixture');
  const manager = new PluginManager({
    driver: new CordisRuntimeDriver(async (activation) => {
      received = activation.config;
      return {
        activate(ctx) {
          ctx.contribute('settings');
          if (options.cleanupFails)
            return () => {
              throw new Error('PRIVATE_CLEANUP');
            };
          return undefined;
        },
      };
    }),
    hostApiVersion: '1.0.0',
    platform: 'win32-x64',
    trust: async () => options.trust !== false,
    readiness: async () => null,
    removeInstallation: options.remove ?? (async () => true),
    ...(options.protected ? { protectedPackages: { [id.pluginId]: directory } } : {}),
  });
  expect(
    manager.install(manifest, { directory, origin: options.protected ? 'builtin' : 'user' }).ok,
  ).toBe(true);
  const configs = new ConfigService(new MemoryConfigStore());
  configs.register(id, manifest);
  await configs.initialize(id);
  const host = { manager, configs };
  hosts.push(host);
  const snapshot = vi.fn(() =>
    consoleSnapshot(
      {
        version: 1,
        runtime: 'ready',
        installedPlugins: manager.list().length,
        activePlugins: manager.list().filter((p) => p.state === 'active').length,
        unreadyPlugins: manager.list().filter((p) => p.state === 'unready').length,
        pendingRestartPlugins: 0,
        runningTasks: 0,
        pendingWork: 0,
      },
      manager.list(),
      { name: 'Pet', version: '1', node: '24', electron: '45', platform: 'win32-x64' },
      manager.contributions(),
    ),
  );
  return {
    host,
    snapshot,
    requests: new ConsolePluginRequests(host, snapshot, options.adopted),
    owner: () => manager.get(id)!.owner,
    received: () => received,
    async install(pluginId: string) {
      const identity = { pluginId, instanceId: 'default' };
      const plugin = { ...manifest, id: pluginId };
      expect(manager.install(plugin, { directory, origin: 'builtin' }).ok).toBe(true);
      expect(configs.register(identity, plugin).ok).toBe(true);
      expect((await configs.initialize(identity)).ok).toBe(true);
      return identity;
    },
  };
}
afterEach(async () => {
  for (const host of hosts.splice(0)) {
    host.configs.close();
    await host.manager.shutdown();
  }
  for (const root of ledgerRoots.splice(0)) {
    if (
      path.dirname(root) !== path.resolve(tmpdir()) ||
      !path.basename(root).startsWith('console-plugin-ledger-')
    )
      throw new Error('Unexpected temp directory');
    await rm(root, { recursive: true });
  }
});
it('reports adopted intent only for the acted-on role, not unrelated installed defaults or rejected actions', async () => {
  const adopted = vi.fn(async (_pluginId: string, _enabled: boolean) => {});
  const f = await setup({ adopted });
  const base = f.host.manager.get(id)?.manifest;
  if (!base) throw new Error('missing manifest');
  f.host.manager.install(
    { ...base, id: 'test.skipped' },
    { directory: path.resolve('skipped-fixture'), origin: 'user' },
  );
  const old = f.owner();
  await f.requests.handle(source, [{ owner: old, action: 'enable' }]);
  expect(adopted.mock.calls).toEqual([[id.pluginId, true]]);
  await f.requests.handle(source, [{ owner: old, action: 'disable' }]); // stale owner: no intent adopted
  expect(adopted.mock.calls).toEqual([[id.pluginId, true]]);
  expect(
    f.host.manager.get({ pluginId: 'test.skipped', instanceId: 'default' })?.desiredActive,
  ).toBe(false);
});
it('records adopted stop when uninstall fails after stopping an already-disabled role', async () => {
  const adopted = vi.fn(async (_pluginId: string, _enabled: boolean) => {});
  const f = await setup({ adopted, remove: async () => false });
  expect(
    await f.requests.handle(source, [{ owner: f.owner(), action: 'uninstall' }]),
  ).toMatchObject({
    ok: true,
    value: {
      operationError: { code: 'unavailable' },
      snapshot: { plugins: [{ state: 'disabled', desiredActive: false }] },
    },
  });
  expect(adopted.mock.calls).toEqual([[id.pluginId, false]]);
});

it('retains an adopted disable despite pending_restart but not a pre-admission protected failure', async () => {
  const adopted = vi.fn(async (_pluginId: string, _enabled: boolean) => {});
  const f = await setup({ adopted, cleanupFails: true });
  await f.requests.handle(source, [{ owner: f.owner(), action: 'enable' }]);
  const stopped = await f.requests.handle(source, [{ owner: f.owner(), action: 'disable' }]);
  expect(stopped).toMatchObject({
    ok: true,
    value: {
      operationError: expect.any(Object),
      snapshot: { plugins: [{ state: 'pending_restart', desiredActive: false }] },
    },
  });
  expect(adopted.mock.calls).toEqual([
    [id.pluginId, true],
    [id.pluginId, false],
  ]);
  await f.requests.handle(source, [{ owner: f.owner(), action: 'enable' }]); // pending_restart rejects before adopting
  expect(adopted).toHaveBeenCalledTimes(2);
  const protected_ = await setup({ adopted, protected: true });
  await protected_.requests.handle(source, [{ owner: protected_.owner(), action: 'disable' }]);
  expect(adopted).toHaveBeenCalledTimes(2);
});

it('enables with the persisted candidate and returns the new owner and real contributions without a followup read', async () => {
  const f = await setup();
  await f.host.configs.save(id, { count: 9 }, 1);
  const old = f.owner();
  const result = await f.requests.handle(source, [{ owner: old, action: 'enable' }]);
  expect(result).toMatchObject({
    ok: true,
    value: {
      operationError: null,
      snapshot: {
        plugins: [{ state: 'active', owner: { generation: 2 } }],
        contributions: [{ id: 'settings' }],
      },
    },
  });
  expect(f.received()).toEqual({ count: 9 });
  const stale = await f.requests.handle(source, [{ owner: old, action: 'disable' }]);
  expect(stale).toMatchObject({
    ok: true,
    value: {
      operationError: { code: 'stale-owner' },
      snapshot: { plugins: [{ state: 'active' }] },
    },
  });
  expect(await f.requests.handle(source, [{ owner: f.owner(), action: 'disable' }])).toMatchObject({
    ok: true,
    value: {
      operationError: null,
      snapshot: { plugins: [{ state: 'disabled' }], contributions: [] },
    },
  });
});
it('returns changed unready generation on denied trust without approving it', async () => {
  const adopted = vi.fn(async (_pluginId: string, _enabled: boolean) => {});
  const f = await setup({ trust: false, adopted });
  expect(await f.requests.handle(source, [{ owner: f.owner(), action: 'enable' }])).toMatchObject({
    ok: true,
    value: {
      operationError: { code: 'permission-denied' },
      snapshot: { plugins: [{ state: 'unready', owner: { generation: 2 } }] },
    },
  });
  expect(f.received()).toBeUndefined();
  expect(adopted).not.toHaveBeenCalled();
});

it('adopts simultaneous QQ enable and speech disable through the same ledger', async () => {
  const { root, ledger } = await ledgerFixture();
  let release = () => {};
  const both = new Promise<void>((resolve) => {
    release = resolve;
  });
  let arrivals = 0;
  const f = await setup({
    adopted: async (pluginId, enabled) => {
      if (++arrivals === 2) release();
      await both;
      await ledger.record(pluginId, enabled);
    },
  });
  const qq = await f.install(QQ_SETTINGS_PLUGIN_ID);
  const speech = await f.install(SPEECH_FEATURE_PLUGIN_ID);
  expect((await f.host.manager.enable(speech, { count: 1 })).ok).toBe(true);
  await ledger.record(speech.pluginId, true);

  const results = await Promise.all([
    f.requests.handle(source, [{ owner: f.host.manager.get(qq)!.owner, action: 'enable' }]),
    f.requests.handle(source, [{ owner: f.host.manager.get(speech)!.owner, action: 'disable' }]),
  ]);
  for (const result of results) {
    expect(result).toMatchObject({ ok: true, value: { operationError: null } });
  }
  expect(f.host.manager.get(qq)?.state).toBe('active');
  expect(f.host.manager.get(speech)?.state).toBe('disabled');
  const restarted = await SharedApplicationState.create(root);
  expect(restarted.disabled(qq.pluginId)).toBe(false);
  expect(restarted.disabled(speech.pluginId)).toBe(true);
});

it.each(['enable', 'disable', 'uninstall'] as const)(
  'rolls back runtime %s when another writer wins the ledger CAS',
  async (action) => {
    const { root, ledger, store } = await ledgerFixture();
    const remove = vi.fn(async () => false);
    const f = await setup({
      adopted: (pluginId, enabled) => ledger.record(pluginId, enabled),
      remove,
    });
    const qq = await f.install(QQ_SETTINGS_PLUGIN_ID);
    const wasActive = action !== 'enable';
    if (wasActive) {
      expect((await f.host.configs.save(qq, { count: 9 }, 1)).ok).toBe(true);
      expect(
        await f.requests.handle(source, [
          { owner: f.host.manager.get(qq)!.owner, action: 'enable' },
        ]),
      ).toMatchObject({ ok: true, value: { operationError: null } });
    }
    const identity = { pluginId: 'host.application-state', instanceId: 'default' };
    const current = await store.read(identity);
    if (!current) throw new Error('Missing ledger');
    expect(
      await store.compareAndSet(identity, current.revision, {
        ...current,
        revision: current.revision + 1,
        data: { ...current.data, deferred: true },
      }),
    ).toBe(true);

    expect(
      await f.requests.handle(source, [{ owner: f.host.manager.get(qq)!.owner, action }]),
    ).toMatchObject({
      ok: true,
      value: {
        operationError: { code: 'unavailable' },
        snapshot: {
          plugins: expect.arrayContaining([
            expect.objectContaining({
              owner: expect.objectContaining(qq),
              state: wasActive ? 'active' : 'disabled',
              desiredActive: wasActive,
            }),
          ]),
          contributions: wasActive ? [expect.objectContaining({ id: 'settings' })] : [],
        },
      },
    });
    if (action === 'uninstall') expect(remove).toHaveBeenCalledOnce();
    if (wasActive) expect(f.received()).toEqual({ count: 9 });
    expect((await SharedApplicationState.create(root)).disabled(qq.pluginId)).toBe(!wasActive);
    expect((await store.read(identity))?.data['deferred']).toBe(true);
  },
);
it('retains failed uninstall state, allows explicit retry and preserves stored configuration', async () => {
  let removable = false;
  const remove = vi.fn(async () => removable);
  const f = await setup({ remove });
  await f.requests.handle(source, [{ owner: f.owner(), action: 'enable' }]);
  expect(
    await f.requests.handle(source, [{ owner: f.owner(), action: 'uninstall' }]),
  ).toMatchObject({
    ok: true,
    value: {
      operationError: { code: 'unavailable' },
      snapshot: { plugins: [{ state: 'disabled' }], contributions: [] },
    },
  });
  removable = true;
  expect(
    await f.requests.handle(source, [{ owner: f.owner(), action: 'uninstall' }]),
  ).toMatchObject({
    ok: true,
    value: { operationError: null, snapshot: { plugins: [], contributions: [] } },
  });
  expect((await f.host.configs.get(id)).ok).toBe(true);
  expect(remove).toHaveBeenCalledTimes(2);
});
it('reports incomplete stop as pending restart rather than success', async () => {
  const remove = vi.fn(async () => true),
    f = await setup({ cleanupFails: true, remove });
  await f.requests.handle(source, [{ owner: f.owner(), action: 'enable' }]);
  expect(await f.requests.handle(source, [{ owner: f.owner(), action: 'disable' }])).toMatchObject({
    ok: true,
    value: {
      operationError: expect.objectContaining({ code: expect.any(String) }),
      snapshot: { plugins: [{ state: 'pending_restart' }], contributions: [] },
    },
  });
  expect(
    await f.requests.handle(source, [{ owner: f.owner(), action: 'uninstall' }]),
  ).toMatchObject({ ok: true, value: { operationError: { code: 'not-ready' } } });
  expect(remove).not.toHaveBeenCalled();
});
it('rejects protected operations in the host before cleanup or deletion', async () => {
  const remove = vi.fn(async () => true);
  const f = await setup({ protected: true, remove });
  for (const action of ['disable', 'uninstall'])
    expect(await f.requests.handle(source, [{ owner: f.owner(), action }])).toMatchObject({
      ok: true,
      value: { operationError: { code: 'permission-denied' } },
    });
  expect(remove).not.toHaveBeenCalled();
});
it('rejects invalid payloads and foreign frames without exposing a snapshot', async () => {
  const f = await setup();
  for (const changed of [
    { senderId: 8 },
    { mainFrame: false },
    { frameUrl: source.frameUrl + '?query' },
    { frameUrl: 'https://example.com', expectedUrl: 'https://example.com' },
  ]) {
    expect(
      await f.requests.handle({ ...source, ...changed }, [{ owner: f.owner(), action: 'enable' }]),
    ).toMatchObject({ ok: false, error: { code: 'permission-denied' } });
  }
  for (const args of [
    [],
    [id, id],
    [{ owner: id, action: 'enable' }],
    [{ owner: f.owner(), action: 'run' }],
    [{ owner: f.owner(), action: 'enable', path: 'PRIVATE' }],
  ])
    expect(await f.requests.handle(source, args)).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
  expect(f.snapshot).not.toHaveBeenCalled();
});
it('rejects a duplicate while config is loading and a generation that expires before enable', async () => {
  const f = await setup();
  const owner = f.owner(),
    read = f.host.configs.get.bind(f.host.configs);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(f.host.configs, 'get').mockImplementationOnce(async (identity) => {
    await gate;
    return read(identity);
  });
  const first = f.requests.handle(source, [{ owner, action: 'enable' }]);
  expect(await f.requests.handle(source, [{ owner, action: 'enable' }])).toMatchObject({
    ok: true,
    value: { operationError: { code: 'rate-limited' } },
  });
  await f.host.manager.enable(id, { count: 1 });
  release();
  expect(await first).toMatchObject({
    ok: true,
    value: { operationError: { code: 'stale-owner' } },
  });
});
