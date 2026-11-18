/**
 * 首次 QQ 接入向导的双窗口真实 DOM 回归。
 *
 * 加载真实的 pet 与 console 构建产物，两个页面共用同一份 Node 侧假控制面
 * （与 `QQSetupController` + 本机宿主同语义：进度 CAS、配置修订、显式启动），
 * 然后真实点击、真实输入：
 *
 * - 首次邀请只来自桌宠；未选择前不启动本机接入。
 * - 桌宠选择后，设置页显示同一进度，不重复邀请。
 * - 收起后从桌宠菜单继续；「打开 QQ 设置」带着 `{view:'qq'}`。
 * - 显式启动后桌宠才问账号；设置页手配先改账号时，桌宠里的旧草稿变成过期，
 *   不能再保存，采用当前配置后读回设置页的值。
 * - 重新加载后选择仍在，且不再自动邀请。
 *
 * 这不是产品验收：没有真实 Electron/Main/preload，没有真实宿主进程和 QQ。
 *
 * 运行（显式选择）：
 *   TC_BROWSER=<chrome> node apps/desktop/tests/browser/qq-onboarding.browser.mjs
 *
 * 没有浏览器时以退出码 2 明确跳过，不静默通过。
 */
/* global window, document */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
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

let chromium;
try {
  ({ chromium } = await import('@playwright/test'));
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
  /** 显式启动本机接入的次数；未选择前必须一直是 0。 */
  starts: 0,
  /** 页面记录：`settings.open` 的参数。 */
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
    progressRevision: progress.progressRevision,
    installed: true,
    autoPrompt: progress.selection === null && !progress.deferred && !live,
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
    world.host.revision += 1;
    notify();
    return ok(hostState());
  },
  stop: () => {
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
  prepare: ({ expectedRevision }) => {
    const progress = world.progress;
    if (expectedRevision !== progress.progressRevision) return fail('conflict');
    if (!progress.selection || progress.deferred) return fail('not-ready');
    world.starts += 1;
    world.host.phase = 'running';
    world.host.revision += 1;
    notify();
    return ok(null);
  },
  saveAccount: (input) => {
    const progress = world.progress;
    const host = world.host;
    if (!progress.selection || progress.deferred) return fail('not-ready');
    if (host.phase !== 'running') return fail('not-ready');
    if (host.hostId !== input.hostId || host.bootId !== input.bootId) return fail('stale-owner');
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
  await page.exposeFunction('__record', (kind, payload) => {
    world.records.push({ page: label, kind, payload });
  });
  await page.addInitScript(() => {
    const qqListeners = new Set();
    const hostListeners = new Set();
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
      prepare: (input) => window.__bridgeCall('setup', 'prepare', input),
      saveAccount: (input) => window.__bridgeCall('setup', 'saveAccount', input),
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
      open: async (request) => {
        window.__record('settings.open', request ?? null);
        return { ok: true, value: null };
      },
      onNavigate: () => () => undefined,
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
    console.error(`  FAIL ${name}: ${String(cause).split('\n')[0]}`);
    throw cause;
  }
}

const guide = (page) => page.locator('[data-testid="qq-setup"]');
const button = (page, name) => page.getByRole('button', { name, exact: true });
const sawText = (page, text) =>
  page.getByText(text, { exact: false }).first().waitFor({ timeout: 5_000 });

/** Node 侧断言的重试：页面异步落地后才成立，给它一个短窗口而不是固定等待。 */
async function eventually(check, timeout = 3_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    try {
      return check();
    } catch (cause) {
      if (Date.now() > deadline) throw cause;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

try {
  await step('桌宠首次打开时只问客户端，且没有启动本机接入', async () => {
    await pet.goto(`${origin}/pet/`);
    await guide(pet).waitFor({ timeout: 10_000 });
    await sawText(pet, '想用哪个客户端接入 QQ？');
    assert.equal(world.starts, 0);
    assert.equal(world.progress.selection, null);
  });

  await step('选择客户端后不再追问，也没有启动本机接入', async () => {
    await button(pet, '已有 OneBot 客户端').click();
    await button(pet, '启动本机接入').waitFor({ timeout: 5_000 });
    assert.equal(world.progress.selection, 'existing');
    assert.equal(world.starts, 0);
  });

  await step('稍后再说收起，从桌宠菜单继续同一次接入', async () => {
    await button(pet, '稍后再说').click();
    await guide(pet).waitFor({ state: 'detached', timeout: 5_000 });
    assert.equal(world.progress.deferred, true);

    await pet.click('[data-testid="pet-avatar"]', { button: 'right' });
    await button(pet, 'QQ 接入向导').click();
    await sawText(pet, '上次停在 已有 OneBot 客户端 的接入配置');
    await button(pet, '继续接入').click();
    await button(pet, '启动本机接入').waitFor({ timeout: 5_000 });
    assert.equal(world.progress.deferred, false);
    assert.equal(world.starts, 0);
  });

  await step('气泡里的「打开 QQ 设置」请求 QQ 视图', async () => {
    await button(pet, '打开 QQ 设置').click();
    await eventually(() =>
      assert.deepEqual(world.records.find((row) => row.kind === 'settings.open')?.payload, {
        view: 'qq',
      }),
    );
  });

  await step('设置页显示同一进度，而不是再次邀请', async () => {
    await consolePage.goto(`${origin}/`);
    await consolePage.waitForSelector('[data-testid="nav-qq"]', { timeout: 15_000 });
    await consolePage.click('[data-testid="nav-qq"]');
    await guide(consolePage).waitFor({ timeout: 10_000 });
    await sawText(consolePage, '已有 OneBot 客户端');
    await button(consolePage, '启动本机接入').waitFor({ timeout: 5_000 });
    assert.equal(await consolePage.getByText('想用哪个客户端接入 QQ？').count(), 0);
  });

  await step('从桌宠显式启动后，两个窗口都出现账号问题', async () => {
    await button(pet, '启动本机接入').click();
    await pet.locator('.qq-setup__account input').waitFor({ timeout: 5_000 });
    assert.equal(world.starts, 1);
    await sawText(consolePage, '尚未保存账号');
  });

  await step('设置页手配先改账号，桌宠旧草稿变成过期且不能保存', async () => {
    await pet.locator('.qq-setup__account input').fill('12345');
    const form = consolePage.locator('[data-testid="local-source-form-onebot-v11"]');
    await form.waitFor({ timeout: 10_000 });
    await form.locator('[data-testid="local-source-account-id"]').fill('67890');
    await form.locator('[data-testid="local-source-save"]').click();
    await sawText(consolePage, '已保存账号 67890');

    await pet.locator('.qq-setup__account p[role="status"]').waitFor({ timeout: 5_000 });
    assert.equal(
      await pet.locator('.qq-setup__account p[role="status"]').innerText(),
      '本机配置已变更。当前保存的是 67890。',
    );
    assert.equal(await pet.locator('.qq-setup__account input').isDisabled(), true);
    assert.equal(await button(pet, '保存账号').count(), 0);
    assert.equal(world.host.settings.accountId, '67890');
  });

  await step('采用当前配置后，桌宠读回设置页保存的账号', async () => {
    await button(pet, '采用当前配置').click();
    await pet.waitForFunction(
      () => document.querySelector('.qq-setup__account input')?.value === '67890',
      undefined,
      { timeout: 5_000 },
    );
    assert.equal(await button(pet, '保存账号').isDisabled(), true);
    assert.equal(world.host.settings.accountId, '67890');
  });

  await step('重新加载后选择仍在，且不再自动邀请', async () => {
    await pet.reload();
    await pet.waitForFunction(() => window.__testReads > 0, undefined, { timeout: 10_000 });
    await pet.waitForSelector('[data-testid="pet-avatar"]', { timeout: 10_000 });
    assert.equal(await guide(pet).count(), 0);

    await pet.click('[data-testid="pet-avatar"]', { button: 'right' });
    await button(pet, 'QQ 接入向导').click();
    await sawText(pet, '已保存账号 67890');
    assert.equal(world.records.filter((row) => row.kind === 'settings.open').length, 1);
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
