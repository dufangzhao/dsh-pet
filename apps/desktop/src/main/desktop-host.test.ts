import { afterEach, expect, it, vi } from 'vitest';
import { build } from 'esbuild';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { QQ_SETTINGS_PLUGIN_ID } from '@pet/contracts';
import { FileConfigStore } from '@pet/host-kernel';
import { ConsolePluginRequests } from './console-plugin-request.js';
import { ConsoleSecurityRequests } from './console-security-request.js';
import { consoleSnapshot } from './console-snapshot.js';
import { DesktopHost } from './desktop-host.js';

// The fixture stands in for a shipped package. Trust review still checks its real files.
vi.mock('./application-admission.js', () => ({ admittedApplicationSource: () => true }));

const source = {
  senderId: 7,
  expectedId: 7,
  mainFrame: true,
  frameUrl: 'file:///console/index.html',
  expectedUrl: 'file:///console/index.html',
};
const qq = { pluginId: QQ_SETTINGS_PLUGIN_ID, instanceId: 'default' };
const application = { pluginId: 'host.application-state', instanceId: 'default' };
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'desktop-qq-restore-'));
  cleanups.push(async () => {
    if (
      path.dirname(root) !== path.resolve(tmpdir()) ||
      !path.basename(root).startsWith('desktop-qq-restore-')
    )
      throw new Error('Unexpected temp directory');
    await rm(root, { recursive: true });
  });
  const pkg = path.join(root, 'builtin', 'qq');
  await mkdir(pkg, { recursive: true });
  await writeFile(
    path.join(pkg, 'plugin.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: qq.pluginId,
      version: '1.0.0',
      host: '^1.0.0',
      platforms: [`${process.platform}-${process.arch}`],
      displayName: { en: 'QQ' },
      description: { en: 'QQ restore fixture' },
      license: 'MIT',
      entries: { runtime: 'entry.mjs' },
    }),
  );
  await writeFile(path.join(pkg, 'entry.mjs'), 'export default {activate(){}};');
  const workerEntry = path.join(root, 'worker.cjs');
  await build({
    entryPoints: [fileURLToPath(new URL('../runtime/worker.ts', import.meta.url))],
    outfile: workerEntry,
    platform: 'node',
    format: 'cjs',
    bundle: true,
    target: 'node24',
    external: ['electron'],
  });
  const profile = path.join(root, 'profile');
  const store = new FileConfigStore(path.join(profile, 'host-settings'));
  return {
    store,
    async boot() {
      const host = await DesktopHost.create({
        executable: process.execPath,
        workerEntry,
        builtinDirectory: path.dirname(pkg),
        userDirectory: path.join(profile, 'plugins'),
        sharedCompanion: true,
        applicationRoles: [qq.pluginId],
      });
      cleanups.push(() => host.shutdown());
      await host.startApplicationRoles();
      const snapshot = () =>
        consoleSnapshot(
          host.status(),
          host.manager.list(),
          { name: 'Pet', version: '1', node: '26', electron: '45', platform: process.platform },
          host.manager.contributions(),
        );
      const security = new ConsoleSecurityRequests(host, snapshot);
      const requests = new ConsolePluginRequests(host, snapshot, (pluginId, enabled) =>
        host.recordApplicationRole(pluginId, enabled),
      );
      return {
        host,
        security,
        plugin: (action: 'enable' | 'uninstall') =>
          requests.handle(source, [{ owner: host.manager.get(qq)!.owner, action }]),
      };
    },
  };
}

it('requires fresh trust after restoring QQ, including across a restart before opt-in', async () => {
  const f = await fixture();
  let desktop = await f.boot();
  expect(desktop.security.read().plugins[0]).toMatchObject({ trusted: true, state: 'disabled' });
  expect(await desktop.plugin('enable')).toMatchObject({
    ok: true,
    value: { operationError: null, snapshot: { plugins: [{ state: 'active' }] } },
  });
  expect(await desktop.plugin('uninstall')).toMatchObject({
    ok: true,
    value: { operationError: null, snapshot: { plugins: [] } },
  });
  const available = desktop.security.read().availableBuiltins[0]!;
  expect(
    await desktop.security.handle(source, 'restore', [
      { pluginId: available.pluginId, expectedDigest: available.digest },
    ]),
  ).toMatchObject({
    ok: true,
    value: { operationError: null, security: { plugins: [{ trusted: false, state: 'disabled' }] } },
  });
  const restoredLedger = await f.store.read(application);
  expect(restoredLedger?.data['optionalEnabled']).toEqual([]);
  expect(await desktop.plugin('enable')).toMatchObject({
    ok: true,
    value: {
      operationError: { code: 'permission-denied' },
      snapshot: { plugins: [{ state: 'unready' }] },
    },
  });
  expect(await f.store.read(application)).toEqual(restoredLedger);
  await desktop.host.shutdown();

  desktop = await f.boot();
  const entry = desktop.security.read().plugins[0]!;
  expect(entry).toMatchObject({ trusted: false, state: 'disabled' });
  expect(await desktop.plugin('enable')).toMatchObject({
    ok: true,
    value: { operationError: { code: 'permission-denied' } },
  });
  const unready = desktop.security.read().plugins[0]!;
  expect(
    await desktop.security.handle(source, 'trust', [
      { owner: unready.owner, expectedDigest: unready.digest, approved: true },
    ]),
  ).toMatchObject({
    ok: true,
    value: { operationError: null, security: { plugins: [{ trusted: true, state: 'unready' }] } },
  });
  expect(await desktop.plugin('enable')).toMatchObject({
    ok: true,
    value: { operationError: null, snapshot: { plugins: [{ state: 'active' }] } },
  });
  expect((await f.store.read(application))?.data['optionalEnabled']).toEqual([qq.pluginId]);
  await desktop.host.shutdown();

  desktop = await f.boot();
  expect(desktop.security.read().plugins[0]).toMatchObject({ trusted: true, state: 'active' });
}, 30000);
