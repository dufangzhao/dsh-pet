import { app, BrowserWindow } from 'electron';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import type {
  ConsoleSnapshot,
  DesktopPresentationSnapshot,
  HostStatus,
  Result,
} from '../../packages/contracts/src/index.js';

const root = path.resolve(__dirname, '../..');
const dist = path.join(root, 'apps/desktop/dist');
const report: Record<string, unknown> = { status: 'starting' };

async function waitLoaded(window: BrowserWindow): Promise<void> {
  const contents = window.webContents;
  if (!contents.isLoadingMainFrame() && contents.getURL().startsWith('file:')) return;
  await new Promise<void>((resolve, reject) => {
    contents.once('did-finish-load', resolve);
    contents.once('did-fail-load', (_event, _code, description) => reject(new Error(description)));
  });
}

async function waitHostReady(pet: BrowserWindow): Promise<HostStatus> {
  const deadline = performance.now() + 5000;
  while (true) {
    const status: Result<HostStatus> = await pet.webContents.executeJavaScript(
      'window.petHost.getStatus()',
    );
    assert.equal(status.ok, true);
    report['hostStatus'] = status.value;
    assert.equal(status.value.runtime, 'ready');
    if (status.value.pendingWork === 0) return status.value;
    assert.ok(performance.now() < deadline, 'Host startup work did not settle');
    await delay(100);
  }
}

async function check(): Promise<void> {
  report['stage'] = 'startup';
  const flag = process.argv.find((arg) => arg.startsWith('--demo-acceptance='));
  assert.ok(flag);
  const first = new Promise<BrowserWindow>((resolve) => {
    app.once('browser-window-created', (_event, window) => resolve(window));
  });
  await import(pathToFileURL(path.join(dist, 'main/index.mjs')).href);
  const profileId = flag.slice('--demo-acceptance='.length);
  assert.equal(
    app.getPath('userData'),
    path.join(root, '.cache', `pet-demo-acceptance-${profileId}`),
  );
  const pet = await first;
  await waitLoaded(pet);
  assert.equal(app.commandLine.hasSwitch('no-sandbox'), false);
  const contents = pet.webContents;
  assert.ok(
    'getLastWebPreferences' in contents && typeof contents.getLastWebPreferences === 'function',
  );
  assert.equal(contents.getLastWebPreferences().sandbox, true);
  report['runtime'] = { electron: process.versions.electron, sandbox: true };

  report['stage'] = 'bridge';
  const shape = await pet.webContents.executeJavaScript(`({
    keys: Object.keys(window.petHost).sort(),
    version: window.petHost.version,
    frozen: Object.isFrozen(window.petHost),
    petVersion: window.pet.version,
    petFrozen: Object.isFrozen(window.pet),
  })`);
  assert.deepEqual(shape, {
    keys: ['getStatus', 'version'],
    version: 1,
    frozen: true,
    petVersion: 1,
    petFrozen: true,
  });
  const consoleWindow = BrowserWindow.getAllWindows().find((window) => window !== pet);
  assert.ok(consoleWindow, 'Settings window was not created');
  await waitLoaded(consoleWindow);
  const status = await waitHostReady(pet);
  const snapshot: Result<ConsoleSnapshot> = await consoleWindow.webContents.executeJavaScript(
    'window.petConsole.getSnapshot()',
  );
  assert.equal(snapshot.ok, true);
  const failed = snapshot.value.plugins
    .filter((plugin) => plugin.state === 'failed')
    .map((plugin) => plugin.owner.pluginId);
  report['failedPlugins'] = failed;
  assert.deepEqual(failed, []);
  const active = snapshot.value.plugins.filter((plugin) => plugin.state === 'active');
  assert.equal(status.activePlugins, 10);
  assert.equal(status.activePlugins, active.length);
  assert.ok(!active.some((plugin) => plugin.owner.pluginId === 'pet.local-agent-link'));
  const activeBuiltins = active
    .filter((plugin) => plugin.origin === 'builtin')
    .map((plugin) => plugin.owner.pluginId)
    .sort();
  report['activeBuiltins'] = activeBuiltins;
  assert.deepEqual(activeBuiltins, [
    'pet.audio-capture',
    'pet.avatar-default',
    'pet.companion-client',
    'pet.page-appearance',
    'pet.page-conversation',
    'pet.page-persona',
    'pet.page-qq',
    'pet.page-start',
    'pet.profile',
    'pet.ui-settings',
  ]);

  const extra: Result<HostStatus> = await pet.webContents.executeJavaScript(
    'window.petHost.getStatus("private.execute")',
  );
  assert.equal(extra.ok, false);
  assert.equal(extra.error.code, 'invalid-input');

  report['stage'] = 'untrusted-window';
  const other = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(dist, 'preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  try {
    await other.loadFile(path.join(dist, 'renderer/pet/index.html'));
    const denied: Result<HostStatus> = await other.webContents.executeJavaScript(
      'window.petHost.getStatus()',
    );
    assert.equal(denied.ok, false);
    assert.equal(denied.error.code, 'permission-denied');
  } finally {
    other.destroy();
  }

  report['stage'] = 'rate-limit';
  const burst: Result<HostStatus>[] = await pet.webContents.executeJavaScript(
    'Promise.all(Array.from({ length: 65 }, () => window.petHost.getStatus()))',
  );
  assert.ok(burst.some((result) => !result.ok && result.error.code === 'quota-exceeded'));

  report['stage'] = 'destroyed-pet-window';
  pet.destroy();
  const presentation: Result<DesktopPresentationSnapshot> =
    await consoleWindow.webContents.executeJavaScript('window.petLocalPresentation.getSnapshot()');
  assert.equal(presentation.ok, true);
  assert.deepEqual(presentation.value.desktop, { available: false, shown: false });

  report['checks'] = [
    'isolated-profile',
    'actual-preload-frozen-bridge',
    'host-ready-active-builtins-no-failed-plugins',
    'extra-arguments-refused',
    'other-webcontents-refused',
    'rate-limit',
    'm0-bridge-retained',
    'destroyed-pet-window-snapshot',
  ];
}

void (async () => {
  try {
    await check();
    report['status'] = 'passed';
  } catch (error) {
    report['status'] = 'failed';
    report['error'] = String(error);
  } finally {
    try {
      const output = JSON.stringify(report);
      await fs.writeFile(path.join(__dirname, 'report.json'), `${output}\n`);
      console.log(output);
    } finally {
      app.quit();
    }
  }
})();
