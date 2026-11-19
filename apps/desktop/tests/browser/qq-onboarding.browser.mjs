/**
 * 首次 QQ 接入向导的双窗口真实 DOM 回归。
 *
 * 加载真实的 pet 与 console 构建产物，两个页面共用同一份 Node 侧假控制面
 * （与 `QQSetupController` + 本机宿主同语义：进度 CAS、配置修订、显式启动），
 * 然后真实点击、真实输入：
 *
 * - 设置 → 插件在 Agent 离线且未选客户端时也可启停本机宿主。
 * - 管理页地址归当前客户端，过期修订不能写入地址或打开其他实例。
 * - 桌宠气泡只问客户端、机器人账号，并可稍后继续或打开插件设置。
 * - 旧 QQ 页保留手动表单；其提交使桌宠中旧修订的账号草稿过期。
 * - 重新加载后保留选择和已保存的账号。
 *
 * 这不是产品验收：没有真实 Electron/Main/preload，没有真实宿主进程和 QQ。
 *
 * 运行（显式选择）：
 *   TC_BROWSER=<chrome> node apps/desktop/tests/browser/qq-onboarding.browser.mjs
 *   可通过 TC_QQ_SCREENSHOTS 指定截图目录。
 *
 * 没有浏览器时以退出码 2 明确跳过，不静默通过。
 */
/* global window */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const consoleDist = path.join(root, 'apps/desktop/dist/renderer/console');
const petDist = path.join(root, 'apps/desktop/dist/renderer/pet');

const executablePath =
  process.env.TC_BROWSER ??
  path.join(
    root,
    '.companion-data/tooling/browser/chromium-156/chrome-headless-shell-linux64/chrome-headless-shell',
  );

let chromium, expect;
try {
  ({ chromium, expect } = await import('@playwright/test'));
} catch {
  console.error('skip: @playwright/test is not resolvable');
  process.exit(2);
}

/** `console` 挂在根路径，`pet` 挂在 `/pet/`；两份构建的资产都相对各自目录。 */
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
  if (pathname === '/favicon.ico') return response.writeHead(204).end();
  const pet = pathname.startsWith('/pet/');
  const base = pet ? petDist : consoleDist;
  const file = pet ? pathname.slice('/pet/'.length) : pathname.slice(1);
  try {
    const body = await readFile(path.join(base, file === '' ? 'index.html' : file));
    const type = file.endsWith('.css')
      ? 'text/css'
      : file.endsWith('.js')
        ? 'text/javascript'
        : 'text/html';
    response.writeHead(200, { 'Content-Type': type });
    response.end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

let browser;
try {
  browser = await chromium.launch({
    executablePath,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
} catch (cause) {
  console.error(`skip: cannot launch ${executablePath}`);
  console.error(String(cause).split('\n')[0]);
  server.close();
  process.exit(2);
}

const ONE_BOT = 'pet.qq-onebot';
const ok = (value) => ({ ok: true, value });
const fail = (code) => ({
  ok: false,
  error: { code, messageKey: `errors.${code}`, retryable: false },
});

/**
 * 两个窗口共用的一份世界。
 *
 * 进度、修订号、账号都只有这一份：这正是 Main + 本机宿主的所有权。
 * 页面拿到的每个快照都是当场算出来的，陈旧值不缓存。
 */
const world = {
  progress: { selection: null, deferred: false, progressRevision: 0 },
  host: {
    phase: 'stopped',
    revision: 1,
    hostId: 'host-1',
    bootId: 'boot-1',
    configRevision: 1,
    appliedRevision: null,
    settings: {
      protocol: 'onebot-v11',
      accountId: '',
      mode: 'reverse-ws',
      channelMode: 'universal',
      mediaProfile: 'snowluma-v11',
      listenHost: '127.0.0.1',
      listenPort: 6700,
      path: '/onebot',
    },
  },
  starts: 0,
  managementUrls: {},
  openRequests: [],
  openedUrls: [],
  saveRequests: [],
  targetsStopped: [],
  rejectWeb: false,
  rejectSave: false,
  records: [],
};

const pages = [];

const notify = () => {
  const calls = pages.map((page) => page.evaluate(() => window.__changed()).catch(() => undefined));
  void Promise.allSettled(calls);
};

function sourceRows() {
  const host = world.host;
  return [
    {
      protocol: 'official',
      sourcePluginId: 'pet.qq-official',
      instanceId: 'default',
      desiredEnabled: false,
      source: 'ready',
      configRevision: 1,
      appliedRevision: 1,
      settings: { protocol: 'official', appId: 'app-1', scenes: ['private'] },
      account: null,
      bindingId: null,
      phase: 'disabled',
      credential: { available: false, writable: true, version: 'v1', source: 'none' },
      installedVersion: '1.0.0',
      media: { text: 'available', image: 'available', voice: 'available', file: 'available' },
      cleanup: null,
      error: null,
    },
    {
      protocol: 'onebot-v11',
      sourcePluginId: ONE_BOT,
      instanceId: 'default',
      desiredEnabled: false,
      source: 'ready',
      configRevision: host.configRevision,
      appliedRevision: host.appliedRevision,
      settings: host.settings,
      account: null,
      bindingId: null,
      phase: 'disabled',
      credential: { available: false, writable: true, version: 'v1', source: 'none' },
      installedVersion: '1.0.0',
      media: { text: 'available', image: 'available', voice: 'available', file: 'available' },
      cleanup: null,
      error: null,
    },
  ];
}

function hostView() {
  return {
    identity: {
      protocolVersion: 1,
      packageVersion: '0.1.0',
      hostId: world.host.hostId,
      bootId: world.host.bootId,
    },
    sourcesRevision: 1,
    sources: sourceRows(),
    agentLink: {
      revision: 1,
      target: { baseUrl: 'https://agent.example', agentId: 'agent-1', agentEpoch: 'epoch-1' },
      credentialVersion: 'v1',
      hasCredential: false,
      phase: 'offline',
      sessionId: null,
      error: null,
    },
  };
}

function hostState() {
  return {
    revision: world.host.revision,
    phase: world.host.phase,
    view: world.host.phase === 'running' ? hostView() : null,
    error: null,
  };
}

function setupState() {
  const { progress, host } = world;
  const live = host.phase === 'running';
  return {
    ...progress,
    revision: host.revision + progress.progressRevision,
    managementUrl: world.managementUrls[progress.selection] ?? null,
    installed: true,
    autoPrompt: progress.selection === null && !progress.deferred && !host.settings.accountId,
    hostPhase: host.phase,
    source: live
      ? {
          hostId: host.hostId,
          bootId: host.bootId,
          configRevision: host.configRevision,
          appliedRevision: host.appliedRevision,
          accountId: host.settings.accountId,
          reverseUrl: 'ws://127.0.0.1:6700/onebot',
          phase: 'disabled',
        }
      : null,
  };
}

function saveAccount(accountId) {
  world.host.settings = { ...world.host.settings, accountId };
  world.host.configRevision += 1;
  world.host.appliedRevision = world.host.configRevision;
  world.host.revision += 1;
}

/** 本机宿主面：与 `DesktopLocalHostBridge` 同名同形。 */
const hostApi = {
  getState: () => ok(hostState()),
  start: () => {
    world.starts += 1;
    world.host.phase = 'running';
    world.host.bootId = `boot-${world.starts}`;
    world.host.revision += 1;
    notify();
    return ok(hostState());
  },
  stop: (target) => {
    if (world.host.phase !== 'running') return fail('not-ready');
    if (target.hostId !== world.host.hostId || target.bootId !== world.host.bootId)
      return fail('stale-owner');
    world.targetsStopped.push(target);
    world.host.phase = 'stopped';
    world.host.revision += 1;
    notify();
    return ok(hostState());
  },
  reviewSource: () =>
    ok({
      protocol: 'onebot-v11',
      digest: 'a'.repeat(64),
      trusted: false,
      preset: 'deny',
      blocked: false,
      permissionEpoch: 0,
      cleanup: 'settled',
    }),
  confirmSourceTrust: () => ok({ view: hostView(), error: null }),
  setSourcePreset: () => ok({ view: hostView(), error: null }),
  saveSource: (input) => {
    const host = world.host;
    if (host.phase !== 'running') return fail('not-ready');
    if (input.hostId !== host.hostId || input.bootId !== host.bootId) return fail('stale-owner');
    if (input.protocol !== 'onebot-v11') return fail('invalid-input');
    if (input.expectedRevision !== host.configRevision) return fail('conflict');
    world.host.settings = input.settings;
    world.host.configRevision += 1;
    world.host.appliedRevision = world.host.configRevision;
    world.host.revision += 1;
    notify();
    return ok({ view: hostView(), error: null });
  },
  setSourceEnabled: () => ok({ view: hostView(), error: null }),
  setSourceCredential: () => ok({ view: hostView(), error: null }),
  linkCurrentAgent: () => ok({ view: hostView(), error: null }),
  setAgentEnabled: () => ok({ view: hostView(), error: null }),
  setAgentCredential: () => ok({ view: hostView(), error: null }),
};

/** 与 `QQSetupController` 同语义：进度 CAS、显式启动、账号保存。 */
const setupApi = {
  getState: () => ok(setupState()),
  updateProgress: ({ selection, deferred, expectedRevision }) => {
    const progress = world.progress;
    if (expectedRevision !== progress.progressRevision) return fail('conflict');
    if (selection === progress.selection && deferred === progress.deferred) return ok(null);
    world.progress = { selection, deferred, progressRevision: progress.progressRevision + 1 };
    notify();
    return ok(null);
  },
  saveManagementUrl: (input) => {
    world.saveRequests.push(input);
    const { progress } = world;
    if (input.expectedRevision !== progress.progressRevision) return fail('conflict');
    if (!progress.selection) return fail('not-ready');
    if (world.rejectSave) return fail('unavailable');
    if (input.url === null) delete world.managementUrls[progress.selection];
    else world.managementUrls[progress.selection] = new URL(input.url).href;
    world.progress = { ...progress, progressRevision: progress.progressRevision + 1 };
    notify();
    return ok(null);
  },
  openManagement: (input) => {
    world.openRequests.push(input);
    if (input.expectedRevision !== world.progress.progressRevision) return fail('conflict');
    const url = world.managementUrls[world.progress.selection];
    if (!url) return fail('not-ready');
    if (world.rejectWeb) return fail('unavailable');
    world.openedUrls.push(url);
    return ok(null);
  },
  saveAccount: (input) => {
    const progress = world.progress;
    const host = world.host;
    if (!progress.selection || progress.deferred) return fail('not-ready');
    if (host.phase !== 'running') return fail('not-ready');
    if (host.hostId !== input.hostId || host.bootId !== input.bootId) return fail('stale-owner');
    if (progress.progressRevision !== input.expectedProgressRevision) return fail('conflict');
    if (host.configRevision !== input.expectedConfigRevision) return fail('conflict');
    saveAccount(input.accountId);
    notify();
    return ok(null);
  },
};

async function installStubs(page, label) {
  await page.exposeFunction('__bridgeCall', async (surface, method, input) => {
    if (surface === 'host') return hostApi[method](input);
    if (surface === 'setup') return setupApi[method](input);
    throw new Error(`unknown surface ${surface}`);
  });
  await page.exposeFunction('__openSettings', async (request) => {
    world.records.push({ page: label, kind: 'settings.open', payload: request });
    await consolePage.evaluate((target) => window.__navigateSettings(target), request);
    return ok(null);
  });
  await page.addInitScript(() => {
    const qqListeners = new Set();
    const hostListeners = new Set();
    const settingsListeners = new Set();
    window.__navigateSettings = (target) => {
      for (const listener of settingsListeners) listener(target);
    };
    window.__testReads = 0;
    window.__changed = () => {
      for (const listener of [...qqListeners]) listener();
      for (const listener of [...hostListeners]) listener();
    };
    window.petQQSetup = {
      getState: async () => {
        window.__testReads += 1;
        return window.__bridgeCall('setup', 'getState', null);
      },
      updateProgress: (input) => window.__bridgeCall('setup', 'updateProgress', input),
      saveAccount: (input) => window.__bridgeCall('setup', 'saveAccount', input),
      saveManagementUrl: (input) => window.__bridgeCall('setup', 'saveManagementUrl', input),
      openManagement: (input) => window.__bridgeCall('setup', 'openManagement', input),
      onChanged: (listener) => {
        qqListeners.add(listener);
        return () => qqListeners.delete(listener);
      },
    };
    window.petLocalHost = {
      version: 1,
      getState: () => window.__bridgeCall('host', 'getState', null),
      start: () => window.__bridgeCall('host', 'start', null),
      stop: (input) => window.__bridgeCall('host', 'stop', input),
      reviewSource: (input) => window.__bridgeCall('host', 'reviewSource', input),
      confirmSourceTrust: (input) => window.__bridgeCall('host', 'confirmSourceTrust', input),
      setSourcePreset: (input) => window.__bridgeCall('host', 'setSourcePreset', input),
      saveSource: (input) => window.__bridgeCall('host', 'saveSource', input),
      setSourceEnabled: (input) => window.__bridgeCall('host', 'setSourceEnabled', input),
      setSourceCredential: (input) => window.__bridgeCall('host', 'setSourceCredential', input),
      linkCurrentAgent: (input) => window.__bridgeCall('host', 'linkCurrentAgent', input),
      setAgentEnabled: (input) => window.__bridgeCall('host', 'setAgentEnabled', input),
      setAgentCredential: (input) => window.__bridgeCall('host', 'setAgentCredential', input),
      onChanged: (listener) => {
        hostListeners.add(listener);
        return () => hostListeners.delete(listener);
      },
    };
    window.petSettings = {
      open: (request) => window.__openSettings(request ?? null),
      onNavigate: (listener) => {
        settingsListeners.add(listener);
        return () => settingsListeners.delete(listener);
      },
    };
  });
}

const context = await browser.newContext({ viewport: { width: 1280, height: 960 } });
const pet = await context.newPage();
const consolePage = await context.newPage();
pages.push(pet, consolePage);
const pageErrors = [];
for (const page of pages) page.on('pageerror', (cause) => pageErrors.push(String(cause)));
await installStubs(pet, 'pet');
await installStubs(consolePage, 'console');

const failures = [];
async function step(name, work) {
  try {
    await work();
    console.log(`  ok  ${name}`);
  } catch (cause) {
    failures.push({ name, cause });
    console.error(`  FAIL ${name}: ${String(cause)}`);
    throw cause;
  }
}

const guide = (page) => page.locator('[data-testid="qq-setup"]');
const button = (page, name) => page.getByRole('button', { name, exact: true });
const card = consolePage.getByTestId('qq-host-entry');
const client = card.getByRole('combobox', { name: 'QQ 客户端' });
const address = card.getByLabel('管理页地址（选填）');
const saveAddress = button(card, '保存地址');
const openService = button(card, '打开服务设置');
const petGuide = pet.getByRole('region', { name: 'QQ 接入向导' });
const avatar = pet.getByTestId('pet-avatar');
const account = guide(pet).getByLabel('机器人的 QQ 号是多少？');
const manualForm = consolePage.getByTestId('local-source-form-onebot-v11');
const manualAccount = manualForm.getByTestId('local-source-account-id');
const existingUrl = 'http://127.0.0.1:3210/console';
const napcatUrl = 'http://127.0.0.1:6099/webui';

async function screenshot(locator, filename) {
  const directory = process.env.TC_QQ_SCREENSHOTS;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await locator.screenshot({ path: path.join(directory, filename), animations: 'disabled' });
}

async function resumeFromMenu() {
  await avatar.press('Shift+F10');
  await button(pet, 'QQ 接入向导').click();
  await expect(guide(pet)).toBeVisible();
}

// The other window committed first, but its change event has yet to reach Settings.
function switchBeforeChangeNotification(selection) {
  const { progress } = world;
  world.progress = { ...progress, selection, progressRevision: progress.progressRevision + 1 };
  return progress.progressRevision;
}

try {
  await step('首次邀请只问客户端，选择与暂缓没有启动副作用', async () => {
    await Promise.all([pet.goto(`${origin}/pet/`), consolePage.goto(`${origin}/`)]);
    await expect(guide(pet)).toContainText('想用哪个客户端接入 QQ？');
    await screenshot(petGuide, 'pet-qq-choice.png');
    await button(guide(pet), '已有 OneBot 客户端').click();
    await expect(guide(pet)).toContainText('设置 → 插件 → QQ');
    assert.equal(world.progress.selection, 'existing');

    await button(pet, '稍后再说').click();
    await expect(guide(pet)).toHaveCount(0);
    assert.equal(world.progress.deferred, true);
    await resumeFromMenu();
    await expect(guide(pet)).toContainText('上次停在');
    await button(pet, '继续接入').click();
    await expect(guide(pet)).toContainText('设置 → 插件 → QQ');
    assert.equal(world.progress.deferred, false);
    assert.equal(world.starts, 0);
  });

  await step('键盘可收起气泡并独立使用聊天输入', async () => {
    const revision = world.progress.progressRevision;
    await button(pet, '前往插件设置').press('Escape');
    await expect(guide(pet)).toHaveCount(0);
    await expect(avatar).toBeFocused();
    await avatar.press('Enter');
    const composer = pet.getByTestId('pet-composer-input');
    await expect(composer).toBeFocused();
    await composer.fill('普通聊天');
    await expect(composer).toHaveValue('普通聊天');
    await expect(guide(pet)).toHaveCount(0);
    await composer.press('Escape');
    await expect(composer).toHaveCount(0);
    assert.equal(world.progress.progressRevision, revision);
    await resumeFromMenu();
  });

  await step('气泡打开插件页，账号和服务配置各有入口', async () => {
    await button(pet, '前往插件设置').click();
    await expect(client).toHaveValue('existing');
    assert.deepEqual(world.records, [
      { page: 'pet', kind: 'settings.open', payload: { view: 'plugins' } },
    ]);
    await expect(guide(consolePage)).toHaveCount(0);
    await expect(button(guide(pet), '启动本机接入')).toHaveCount(0);
    await expect(address).toHaveValue('');
    await expect(openService).toBeDisabled();
    assert.deepEqual(world.openRequests, []);
  });

  await step('未选择客户端、Agent 离线时可以显式启动本机宿主', async () => {
    await client.selectOption('');
    await expect(client).toHaveValue('');
    const phase = card.getByTestId('qq-host-phase');
    await expect(phase).toHaveText('未运行');
    await button(card, '启动本机接入').click();
    await expect(phase).toHaveText('运行中');
    await expect(card).toContainText('OneBot 未启用');
    assert.equal(world.progress.selection, null);
    assert.equal(world.starts, 1);
    assert.deepEqual(world.openRequests, []);
  });

  await step('NapCat 和 SnowLuma 说明部署缺项，未配置实例时无可打开地址', async () => {
    await client.selectOption('snowluma');
    await expect(card).toContainText('尚缺第三方部署授权');
    await expect(guide(pet)).toContainText('SnowLuma');
    await expect(address).toHaveValue('');
    await expect(openService).toBeDisabled();
    await client.selectOption('napcat');
    await expect(card).toContainText('尚缺经核验的发行包');
    await expect(guide(pet)).toContainText('NapCat');
    await expect(openService).toBeDisabled();
    assert.equal(world.starts, 1);
  });

  await step('地址校验、保存失败与读回都反映在当前实例', async () => {
    for (const suffix of ['?token=123', '#login', String.fromCharCode(127)]) {
      await address.fill(napcatUrl + suffix);
      await expect(saveAddress).toBeDisabled();
    }
    await address.fill('http://user:password@127.0.0.1:6099/webui');
    await expect(saveAddress).toBeDisabled();
    assert.deepEqual(world.saveRequests, []);

    world.rejectSave = true;
    await address.fill(napcatUrl);
    await saveAddress.click();
    await expect(card.getByRole('alert')).toContainText('未能保存管理页地址');
    await expect(address).toHaveValue(napcatUrl);
    await expect(openService).toBeDisabled();
    assert.equal(world.managementUrls.napcat, undefined);

    world.rejectSave = false;
    await address.press('Enter');
    await expect(openService).toBeEnabled();
    assert.equal(world.managementUrls.napcat, napcatUrl);
    assert.deepEqual(world.openRequests, []);
    await openService.click();
    await expect(openService).toBeEnabled();
    assert.deepEqual(world.openedUrls, [napcatUrl]);
  });

  await step('切换实例不借用旧地址，过时的打开请求不能打开新目标', async () => {
    await client.selectOption('existing');
    await expect(client).toHaveValue('existing');
    await expect(address).toHaveValue('');
    await expect(openService).toBeDisabled();
    await address.fill(existingUrl);
    await saveAddress.click();
    await expect(openService).toBeEnabled();
    assert.equal(world.managementUrls.existing, existingUrl);
    await openService.click();
    await expect(openService).toBeEnabled();
    assert.deepEqual(world.openedUrls, [napcatUrl, existingUrl]);

    const expectedRevision = switchBeforeChangeNotification('napcat');
    await openService.click();
    await expect(card.getByRole('alert')).toContainText('未能打开服务设置');
    await expect(client).toHaveValue('napcat');
    await expect(address).toHaveValue(napcatUrl);
    assert.deepEqual(world.openRequests.at(-1), { expectedRevision });
    assert.deepEqual(world.openedUrls, [napcatUrl, existingUrl]);

    world.rejectWeb = true;
    await openService.click();
    await expect(openService).toBeEnabled();
    await expect(card.getByRole('alert')).toContainText('未能打开服务设置');
    assert.deepEqual(world.openedUrls, [napcatUrl, existingUrl]);
    world.rejectWeb = false;
  });

  await step('地址草稿在跨窗口冲突后保留在原客户端，不能写到新目标', async () => {
    const draft = 'http://127.0.0.1:6099/alternate';
    await address.fill(draft);
    const expectedRevision = switchBeforeChangeNotification('existing');
    await saveAddress.click();
    await expect(card.getByRole('alert')).toContainText('未能保存管理页地址');
    await expect(client).toHaveValue('existing');
    await expect(address).toHaveValue(existingUrl);
    assert.deepEqual(world.saveRequests.at(-1), { expectedRevision, url: draft });
    assert.deepEqual(world.managementUrls, { napcat: napcatUrl, existing: existingUrl });
    await client.selectOption('napcat');
    await expect(address).toHaveValue(draft);
    await expect(address).toHaveJSProperty('readOnly', true);
    await expect(saveAddress).toHaveCount(0);
    await expect(openService).toBeDisabled();
    await button(card, '载入已保存地址').click();
    await expect(address).toHaveValue(napcatUrl);

    await address.fill('');
    await saveAddress.click();
    await expect(saveAddress).toBeDisabled();
    await expect(openService).toBeDisabled();
    assert.equal(world.saveRequests.at(-1).url, null);
    assert.deepEqual(world.managementUrls, { existing: existingUrl });
    await client.selectOption('existing');
    await expect(address).toHaveValue(existingUrl);
    await screenshot(card, 'settings-qq-client.png');
  });

  await step('气泡保存账号，旧 QQ 页从同一宿主读取新值', async () => {
    await button(card, '本机宿主与 Agent 设置').click();
    await expect(manualAccount).toHaveValue('');
    await account.fill('56789');
    await account.press('Enter');
    await expect(manualAccount).toHaveValue('56789');
    await expect(button(pet, '保存账号')).toBeDisabled();
    assert.equal(world.host.settings.accountId, '56789');
  });

  await step('旧 QQ 页可手配，外部账号修改使气泡草稿过期', async () => {
    await account.fill('12345');
    await manualAccount.fill('67890');
    await manualForm.getByTestId('local-source-save').click();
    await expect(manualForm.getByTestId('local-source-form-saved')).toHaveText('已保存 修订 3');
    await expect(guide(pet)).toContainText('本机配置已变更。当前保存的是 67890。');
    await expect(account).toHaveValue('12345');
    await expect(button(pet, '保存账号')).toHaveCount(0);
    await button(pet, '采用当前配置').click();
    await expect(account).toHaveValue('67890');
    await expect(button(pet, '保存账号')).toBeDisabled();
    assert.equal(world.host.settings.accountId, '67890');
    await screenshot(petGuide, 'pet-qq-account.png');
  });

  await step('手配保存后跟随气泡改号，提交冲突仍保留未保存的输入', async () => {
    const save = manualForm.getByTestId('local-source-save');
    await account.fill('78901');
    await account.press('Enter');
    await expect(manualAccount).toHaveValue('78901');
    await expect(save).toBeDisabled();
    await expect(manualForm.getByTestId('local-source-secret-blocked')).toHaveCount(0);

    await manualAccount.fill('12345');
    await account.fill('67890');
    await account.press('Enter');
    await expect(manualForm.getByTestId('local-source-form-saved')).toHaveText('已保存 修订 5');
    await save.click();
    await expect(consolePage.getByTestId('local-host-notice')).toContainText(
      '配置没有确认保存成功',
    );
    await expect(manualAccount).toHaveValue('12345');
    await expect(save).toBeEnabled();
    assert.equal(world.host.settings.accountId, '67890');
  });

  await step('页面重载保留客户端、账号和实例地址，显式停止只发给当前宿主', async () => {
    await Promise.all([pet.reload(), consolePage.reload()]);
    await pet.waitForFunction(() => window.__testReads > 0);
    await expect(guide(pet)).toHaveCount(0);
    await resumeFromMenu();
    await expect(account).toHaveValue('67890');
    await consolePage.setViewportSize({ width: 880, height: 720 });
    await consolePage.getByTestId('nav-plugins').click();
    await expect(client).toHaveValue('existing');
    await expect(address).toHaveValue(existingUrl);
    await button(card, '停止本机接入').click();
    await expect(card.getByTestId('qq-host-phase')).toHaveText('未运行');
    assert.deepEqual(world.targetsStopped, [{ hostId: 'host-1', bootId: 'boot-1' }]);
    assert.deepEqual(world.openedUrls, [napcatUrl, existingUrl]);
    assert.equal(world.starts, 1);
  });
} catch {
  // 失败已记录；上面的步骤依赖前一步的界面，继续跑只会产生噪声。
}

if (pageErrors.length > 0) {
  failures.push({ name: '两个页面都没有未捕获异常', cause: new Error(pageErrors.join('\n')) });
  console.error(`  FAIL 两个页面都没有未捕获异常: ${pageErrors[0]}`);
}
await browser.close();
server.close();

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log('\nqq onboarding browser checks passed');
