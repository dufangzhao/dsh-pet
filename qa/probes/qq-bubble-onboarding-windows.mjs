// Run with: node qa/probes/qq-bubble-onboarding-windows.mjs <packaged Pet.exe>
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron, expect } from '@playwright/test';

assert.equal(process.platform, 'win32');
assert.equal(process.argv.length, 3, 'Provide the Windows portable Pet.exe');
const executablePath = await realpath(process.argv[2]);
const cache = fileURLToPath(new URL('../../.cache/', import.meta.url));
await mkdir(cache, { recursive: true });
const evidence = await mkdtemp(path.join(cache, 'qq-bubble-native-'));
const profile = await realpath(await mkdtemp(path.join(os.tmpdir(), 'pet-qq-bubble-profile-')));
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) =>
    /^(systemroot|windir|temp|tmp|path|userprofile|appdata|localappdata|homedrive|homepath)$/i.test(name),
  ),
);
const account = '10000042';
const address = 'http://127.0.0.1:19090/';
const draft = '这是一条未发送的验收草稿';
const report = { executablePath, profile, launches: [], checks: [] };
let app, pet, consolePage;
const guide = () => pet.getByRole('region', { name: 'QQ 接入向导' });
const button = (surface, name) => surface.getByRole('button', { name, exact: true });
const action = (name) => button(guide(), name);
const invitation = () => button(pet.getByTestId('pet-bubble'), '打开 QQ 接入设置');
const input = () => pet.getByTestId('pet-composer-input');

async function read() {
  const result = await pet.evaluate(() => window.petQQSetup.getState());
  assert.equal(result.ok, true, result.error?.code);
  return result.value;
}

function settingsVisible() {
  return app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().some((window) =>
      window.webContents.getURL().endsWith('/console/index.html') && window.isVisible(),
    ),
  );
}

async function launch() {
  app = await _electron.launch({
    executablePath,
    args: [`--user-data-dir=${profile}`],
    chromiumSandbox: true,
    env,
    timeout: 30000,
  });
  await expect.poll(() => app.windows().some((w) => w.url().endsWith('/pet/index.html')), { timeout: 25000 }).toBe(true);
  await expect.poll(() => app.windows().some((w) => w.url().endsWith('/console/index.html')), { timeout: 25000 }).toBe(true);
  pet = app.windows().find((w) => w.url().endsWith('/pet/index.html'));
  consolePage = app.windows().find((w) => w.url().endsWith('/console/index.html'));
  pet.setDefaultTimeout(12000);
  consolePage.setDefaultTimeout(12000);
  const runtime = await app.evaluate(({ app, BrowserWindow }) => ({
    pid: process.pid,
    version: app.getVersion(),
    electron: process.versions.electron,
    packaged: app.isPackaged,
    profile: app.getPath('userData'),
    sandboxDisabled: app.commandLine.hasSwitch('no-sandbox'),
    windows: BrowserWindow.getAllWindows().map((window) => {
      const prefs = window.webContents.getLastWebPreferences();
      return {
        renderer: window.webContents.getURL().split('/').at(-2),
        visible: window.isVisible(),
        sandbox: prefs.sandbox,
        isolated: prefs.contextIsolation,
        node: prefs.nodeIntegration,
      };
    }),
  }));
  report.launches.push(runtime);
  assert.equal(path.resolve(runtime.profile), path.resolve(profile));
  assert.ok(runtime.packaged && !runtime.sandboxDisabled);
  assert.ok(runtime.windows.some(({ renderer, visible }) => renderer === 'pet' && visible));
  for (const { sandbox, isolated, node } of runtime.windows) {
    assert.deepEqual({ sandbox, isolated, node }, { sandbox: true, isolated: true, node: false });
  }
  await expect(pet.getByTestId('pet-avatar')).toBeVisible();
}

async function hostMarkerExists() {
  const record = path.join(profile, 'local-plugin-host', 'management', 'rendezvous.json');
  try {
    await stat(record);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function close() {
  if (!app) return;
  const running = app;
  try {
    // Stop the host belonging to this profile before the persistence read on the next launch.
    const stopped = consolePage && !consolePage.isClosed() && await consolePage.evaluate(async () => {
      const state = await window.petLocalHost.getState();
      if (!state.ok) throw new Error(state.error.code);
      if (state.value.phase !== 'running') return false;
      const { hostId, bootId } = state.value.view.identity;
      const stop = await window.petLocalHost.stop({ hostId, bootId });
      if (!stop.ok || stop.value.phase !== 'stopped') throw new Error('Test host did not stop');
      return true;
    });
    if (stopped) await expect.poll(hostMarkerExists, { timeout: 30000 }).toBe(false);
  } finally {
    const child = running.process();
    await running.close();
    await expect.poll(() => child.exitCode, { timeout: 10000 }).toBe(0);
    app = undefined;
    consolePage = undefined;
  }
}

async function fromChat() {
  const avatar = pet.getByTestId('pet-avatar');
  await avatar.press('Enter');
  await expect(input()).toBeFocused();
  await input().fill(draft);
  const composer = pet.getByTestId('pet-composer');
  await expect(composer.getByRole('button', { name: /QQ|插件/ })).toHaveCount(0);
  await avatar.press('Shift+F10');
  const menu = pet.getByTestId('pet-menu');
  await expect(menu.getByRole('button', { name: /QQ/ })).toHaveCount(0);
  await button(menu, '插件设置').click();
  await button(pet.getByRole('region', { name: '插件设置', exact: true }), 'QQ 接入').click();
  await expect(guide()).toBeVisible();
}

async function summary() {
  await expect(guide().getByText('基础设置已保存', { exact: true })).toBeVisible({ timeout: 90000 });
  await expect(guide()).toContainText(account);
  await expect(guide()).toContainText(address);
  const saved = await read();
  assert.equal(saved.selection, 'existing');
  assert.equal(saved.source.accountId, account);
  assert.equal(saved.managementUrl, address);
  assert.equal(saved.source.phase, 'disabled');
  return saved.source;
}

console.log(JSON.stringify({ evidence, profile }));
try {
  await launch();
  await expect(invitation()).toBeVisible();
  await expect(guide()).toBeHidden();
  assert.equal((await read()).selection, null);
  assert.equal(await settingsVisible(), false);
  await pet.screenshot({ path: path.join(evidence, 'invitation.png'), omitBackground: true });
  await invitation().click();
  await expect.poll(settingsVisible).toBe(true);
  const navigation = consolePage.getByRole('navigation');
  await expect(button(navigation, 'QQ 接入')).toHaveAttribute('aria-current', 'page');
  const card = consolePage.getByTestId('qq-host-entry');
  await expect(card).toBeVisible();
  await expect(card.getByRole('combobox', { name: 'QQ 客户端' })).toHaveValue('');
  assert.equal((await read()).hostPhase, 'stopped');
  await consolePage.screenshot({ path: path.join(evidence, 'settings.png') });
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find((window) =>
      window.webContents.getURL().endsWith('/console/index.html'),
    ).close();
  });
  await expect.poll(settingsVisible).toBe(false);
  report.checks.push('新资料的说话气泡打开真实 QQ 设置窗口，接入宿主保持未运行');

  await fromChat();
  await pet.screenshot({ path: path.join(evidence, 'choose.png'), omitBackground: true });
  await action('已有 OneBot 客户端').click();
  await expect(action('启动本机接入')).toBeVisible();
  assert.equal((await read()).hostPhase, 'stopped');
  await action('启动本机接入').click();
  const field = guide().getByLabel('机器人的 QQ 号是多少？');
  await expect(field).toBeVisible({ timeout: 90000 });
  await field.fill(account);
  await pet.screenshot({ path: path.join(evidence, 'account.png'), omitBackground: true });
  await action('保存账号').click();
  const url = guide().getByLabel('管理页地址（选填）');
  await expect(url).toBeVisible({ timeout: 30000 });
  await url.fill(address.slice(0, -1));
  await pet.screenshot({ path: path.join(evidence, 'address.png'), omitBackground: true });
  await action('保存地址').click();
  const first = await summary();
  await pet.screenshot({ path: path.join(evidence, 'saved.png'), omitBackground: true });
  await action('完成').click();
  await expect(guide()).toBeHidden();
  await expect(input()).toHaveValue(draft);
  await expect(input()).toBeFocused();
  assert.equal(await settingsVisible(), false);
  report.checks.push('通用菜单继续接入，保存测试账号和地址后返回聊天草稿与焦点');
  await close();

  await launch();
  const saved = await read();
  assert.equal(saved.selection, 'existing');
  assert.equal(saved.managementUrl, address);
  await expect(invitation()).toHaveCount(0);
  await fromChat();
  await action('启动本机接入').click();
  const second = await summary();
  assert.equal(second.hostId, first.hostId);
  assert.notEqual(second.bootId, first.bootId);
  assert.equal(second.configRevision, first.configRevision);
  report.hosts = [first, second].map(({ hostId, bootId, configRevision }) => ({
    hostId, bootId, configRevision,
  }));
  await pet.screenshot({ path: path.join(evidence, 'reopened.png'), omitBackground: true });
  await action('完成').click();
  await expect(input()).toHaveValue(draft);
  await expect(input()).toBeFocused();
  await expect(invitation()).toHaveCount(0);
  assert.equal(await settingsVisible(), false);
  report.checks.push('已配置重启不再邀请，通过通用菜单重启宿主并读回相同配置');
  await close();
  report.passed = true;
} catch (error) {
  report.failure = String(error?.stack ?? error);
  console.error(report.failure);
  if (pet && !pet.isClosed()) {
    report.visibleText = await pet.locator('body').innerText({ timeout: 2000 }).catch(() => '');
    await pet.screenshot({ path: path.join(evidence, 'failure.png'), timeout: 3000 }).catch(() => undefined);
  }
  process.exitCode = 1;
} finally {
  try {
    await close();
    assert.equal(await hostMarkerExists(), false, 'Test host still owns the profile');
    await rm(profile, { recursive: true, maxRetries: 3, retryDelay: 100 });
    report.profileRemoved = true;
  } catch (error) {
    report.passed = false;
    report.cleanupError = String(error);
    process.exitCode = 1;
  }
  await writeFile(path.join(evidence, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ passed: report.passed === true, evidence, checks: report.checks, failure: report.failure, cleanup: report.cleanupError }));
}
