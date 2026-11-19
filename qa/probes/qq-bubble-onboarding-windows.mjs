// Run with: node qa/probes/qq-bubble-onboarding-windows.mjs <packaged Pet.exe>
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron, expect } from '@playwright/test';

assert.equal(process.platform, 'win32');
assert.equal(process.argv.length, 3, 'Provide the Windows portable Pet.exe');
const executablePath = await realpath(process.argv[2]);
const profile = await mkdtemp(path.join(os.tmpdir(), 'pet-qq-bubble-profile-'));
const cache = fileURLToPath(new URL('../../.cache/', import.meta.url));
await mkdir(cache, { recursive: true });
const evidence = await mkdtemp(path.join(cache, 'qq-bubble-native-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  /^(systemroot|windir|temp|tmp|path|userprofile|appdata|localappdata|homedrive|homepath)$/i.test(name),
));
const account = '10000042';
const address = 'http://127.0.0.1:19090/';
const report = { executablePath, profile, launches: [], checks: [] };
let app, pet, settingsShown;
const guide = () => pet.getByRole('region', { name: 'QQ 接入向导' });
const button = (name) => guide().getByRole('button', { name, exact: true });
const read = async () => {
  const result = await pet.evaluate(() => window.petQQSetup.getState());
  assert.equal(result.ok, true, result.error?.code);
  return result.value;
};
async function launch() {
  app = await _electron.launch({ executablePath, args: [`--user-data-dir=${profile}`], chromiumSandbox: true, env, timeout: 30000 });
  await expect.poll(() => app.windows().some(w => w.url().endsWith('/console/index.html')), { timeout: 25000 }).toBe(true);
  pet = app.windows().find(w => w.url().endsWith('/pet/index.html'));
  assert.ok(pet);
  pet.setDefaultTimeout(12000);
  const runtime = await app.evaluate(({ app, BrowserWindow }) => ({
    pid: process.pid, version: app.getVersion(), electron: process.versions.electron, packaged: app.isPackaged,
    profile: app.getPath('userData'), sandboxDisabled: app.commandLine.hasSwitch('no-sandbox'),
    windows: BrowserWindow.getAllWindows().map(w => {
      const prefs = w.webContents.getLastWebPreferences();
      return { sandbox: prefs.sandbox, isolated: prefs.contextIsolation, node: prefs.nodeIntegration };
    }),
  }));
  assert.equal(path.resolve(runtime.profile), path.resolve(profile));
  assert.ok(runtime.packaged && !runtime.sandboxDisabled);
  for (const prefs of runtime.windows) assert.deepEqual(prefs, { sandbox: true, isolated: true, node: false });
  report.launches.push(runtime);
  settingsShown = await app.evaluateHandle(({ BrowserWindow }) => {
    const settings = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/console/index.html'));
    let shown = settings.isVisible();
    settings.on('show', () => { shown = true; });
    return () => shown;
  });
  await expect(pet.getByTestId('pet-avatar')).toBeVisible();
}
async function close() {
  if (!app) return;
  try {
    // Stop only the test profile's host. This also makes the next launch a disk read.
    const consolePage = app.windows().find(w => w.url().endsWith('/console/index.html'));
    const stopped = consolePage && await consolePage.evaluate(async () => {
      const state = await window.petLocalHost.getState();
      if (!state.ok) throw new Error(state.error.code);
      if (state.value.phase !== 'running') return false;
      const { hostId, bootId } = state.value.view.identity;
      const stop = await window.petLocalHost.stop({ hostId, bootId });
      if (!stop.ok || stop.value.phase !== 'stopped') throw new Error('Test host did not stop');
      return true;
    });
    if (stopped) {
      const record = path.join(profile, 'local-plugin-host', 'management', 'rendezvous.json');
      await expect.poll(() => stat(record).then(() => true, error => {
        if (error.code === 'ENOENT') return false;
        throw error;
      }), { timeout: 30000 }).toBe(false);
    }
    if (settingsShown) assert.equal(await settingsShown.evaluate(wasShown => wasShown()), false, 'Settings became visible');
  } finally {
    settingsShown = undefined;
    const process = app.process();
    await app.close();
    await expect.poll(() => process.exitCode, { timeout: 10000 }).toBe(0);
    app = undefined;
  }
}
async function fromChat(draft) {
  await pet.getByTestId('pet-avatar').press('Enter');
  await pet.getByTestId('pet-composer-input').fill(draft);
  await pet.getByRole('button', { name: '配置 QQ 接入', exact: true }).click();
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
  await expect(button('已有 OneBot 客户端')).toBeVisible();
  assert.equal((await read()).autoPrompt, true);
  await pet.screenshot({ path: path.join(evidence, 'choose.png'), omitBackground: true });
  await button('已有 OneBot 客户端').click();
  await expect(button('启动本机接入')).toBeVisible();
  assert.equal((await read()).hostPhase, 'stopped');
  await button('启动本机接入').click();
  const field = guide().getByLabel('机器人的 QQ 号是多少？');
  await expect(field).toBeVisible({ timeout: 90000 });
  await field.fill(account);
  await pet.screenshot({ path: path.join(evidence, 'account.png'), omitBackground: true });
  await button('保存账号').click();
  const url = guide().getByLabel('管理页地址（选填）');
  await expect(url).toBeVisible({ timeout: 30000 });
  await url.fill(address.slice(0, -1));
  await pet.screenshot({ path: path.join(evidence, 'address.png'), omitBackground: true });
  await button('保存地址').click();
  const first = await summary();
  await pet.screenshot({ path: path.join(evidence, 'saved.png'), omitBackground: true });
  await button('完成').click();
  await expect(guide()).toBeHidden();
  report.checks.push('首次气泡选择客户端、显式启动、保存账号和管理页地址、读回配置');
  await close();

  await launch();
  assert.equal((await read()).autoPrompt, false);
  const draft = '这是一条未发送的验收草稿';
  await fromChat(draft);
  await button('启动本机接入').click();
  const second = await summary();
  assert.notEqual(second.bootId, first.bootId);
  assert.equal(second.configRevision, first.configRevision);
  await pet.screenshot({ path: path.join(evidence, 'reopened.png'), omitBackground: true });
  await button('完成').click();
  const input = pet.getByTestId('pet-composer-input');
  await expect(input).toHaveValue(draft);
  await expect(input).toBeFocused();
  report.checks.push('退出桌宠并停止宿主后，重新打开桌宠和宿主，读回同一配置');
  report.checks.push('对话草稿和焦点恢复，整个流程设置窗口始终隐藏');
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
  try { await close(); } catch (error) { report.cleanupError = String(error); process.exitCode = 1; }
  await writeFile(path.join(evidence, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ passed: report.passed === true, evidence, checks: report.checks, failure: report.failure, cleanup: report.cleanupError }));
}
