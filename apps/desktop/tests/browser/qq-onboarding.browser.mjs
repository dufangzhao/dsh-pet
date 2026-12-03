/**
 * 首次 QQ 接入向导的双窗口真实 DOM 回归。
 *
 * 加载真实的 pet 与 console 构建产物，两个页面共用同一份 Node 侧假控制面
 * （与 `QQSetupController` + 本机宿主同语义：进度 CAS、配置修订、显式启动），
 * 然后真实点击、真实输入：
 *
 * - 全新资料确认本地 Agent 连接、验证模型并处理语音步骤后，可在说话气泡中接受或跳过 QQ 邀请。
 * - 已选部署方式时，邀请入口仍在普通说话气泡中，同代请求不会反复打断聊天。
 * - 通过气泡邀请选择客户端、显式启动宿主、保存账号和可选地址。
 * - 启动和保存失败时停在当前步骤，确认读回后完成设置。
 * - 设置 → 插件在 Agent 离线且未选客户端时也可启停本机宿主。
 * - 管理页地址按客户端保存，过期修订不能写入地址或打开其他实例。
 * - 气泡保存官方机器人的 AppID，设置页继续配置，并同步显示腾讯网关的连接状态。
 * - 桌宠和设置共用宿主配置，手配冲突保留原草稿，页面重载后读回已保存项。
 * - 插件管理启停 QQ 设置贡献，通用表单跨窗口读写并保护草稿。
 *
 * 浏览器运行真实 renderer，Main/preload、宿主进程与 QQ 使用测试替身。
 *
 *   TC_BROWSER=<edge-or-chrome> node apps/desktop/tests/browser/qq-onboarding.browser.mjs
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

import {
  createAgent,
  enterMagpie,
  finishWorkspace,
  pickOption,
  runMagpieFirstUse,
} from './magpie-first-use.fixture.mjs';
import { qqSettings, qqSettingsNav } from './qq-settings.fixture.mjs';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const rendererDist = process.env.TC_RENDERER_DIST ?? path.join(root, 'apps/desktop/dist/renderer');
const consoleDist = path.join(rendererDist, 'console');
const petDist = path.join(rendererDist, 'pet');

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
const QQ_PLUGIN_NAME = 'QQ 接入设置';
const SETTINGS_UI = 'pet.ui-settings';
const SETTINGS_UI_NAME = '插件设置界面';
const REPLACEMENT_BUBBLE = 'example.bubble';
const qqInvitation = { text: '要在 QQ 上继续聊天吗？', actionLabel: '打开 QQ 接入设置' };
const sampleInvitation = { text: '要编辑示例偏好吗？', actionLabel: '打开示例偏好' };
const sampleSettings = {
  owner: { pluginId: 'example.preferences', instanceId: 'default', generation: 1 },
  id: qqSettings.id,
  section: 'general',
  title: '示例偏好',
  view: 'schema',
  bubble: true,
  invitation: sampleInvitation,
};
const consoleOnlySettings = {
  ...sampleSettings,
  owner: { ...sampleSettings.owner, instanceId: 'console' },
  title: '仅在设置中编辑',
  bubble: false,
};
const configDefinition = {
  version: 1,
  schema: {
    type: 'object',
    required: ['greeting'],
    properties: { greeting: { type: 'string', title: '问候语', minLength: 1 } },
  },
  defaults: { greeting: '初始问候' },
  fields: [{ pointer: '/greeting', type: 'string', apply: 'immediate' }],
};
const ok = (value) => ({ ok: true, value });
const fail = (code) => ({
  ok: false,
  error: { code, messageKey: `errors.${code}`, retryable: false },
});

function consolePlugin(owner, name, origin = 'builtin') {
  return {
    owner,
    name,
    version: '0.1.0',
    state: 'active',
    desiredActive: true,
    origin,
    protected: false,
    permissions: [],
  };
}

function sameOwner(a, b) {
  return (
    a.pluginId === b.pluginId && a.instanceId === b.instanceId && a.generation === b.generation
  );
}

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
    bootId: 'boot-0',
    error: null,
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
  official: {
    protocol: 'official',
    sourcePluginId: 'pet.qq-official',
    instanceId: 'default',
    desiredEnabled: false,
    source: 'ready',
    configRevision: 1,
    appliedRevision: 1,
    settings: { protocol: 'official', appId: '', scenes: ['private'] },
    account: null,
    bindingId: null,
    phase: 'disabled',
    credential: { available: false, writable: true, version: 'v1', source: 'none' },
    installedVersion: '1.0.0',
    media: { text: 'available', image: 'available', voice: 'available', file: 'available' },
    cleanup: null,
    error: null,
  },
  officialReview: {
    protocol: 'official',
    digest: 'b'.repeat(64),
    trusted: false,
    preset: 'deny',
    blocked: false,
    permissionEpoch: 0,
    cleanup: 'settled',
  },
  starts: 0,
  managementUrls: {},
  prepareRequests: [],
  openRequests: [],
  openedUrls: [],
  saveRequests: [],
  targetsStopped: [],
  rejectStart: false,
  rejectAccount: false,
  rejectWeb: false,
  rejectSave: false,
  beforePetSetupRead: null,
  beforeConsoleSetupReply: null,
  beforeSnapshotReply: null,
  records: [],
  plugins: [
    consolePlugin(qqSettings.owner, QQ_PLUGIN_NAME),
    consolePlugin(
      { pluginId: SETTINGS_UI, instanceId: 'default', generation: 1 },
      SETTINGS_UI_NAME,
    ),
  ],
  sections: [],
  config: null,
  configWrites: [],
  beforeListReply: null,
  beforeConfigReply: null,
  beforeConfigSaveReply: null,
};

const pages = [];

async function notifyPluginSettings() {
  await Promise.all(pages.map((page) => page.evaluate(() => window.__pluginSettingsChanged())));
}

function activePlugin(pluginId) {
  return world.plugins.find(
    (plugin) => plugin.owner.pluginId === pluginId && plugin.state === 'active',
  );
}

function settingsAvailable(label) {
  return Boolean(
    activePlugin(SETTINGS_UI) || (label === 'pet' && activePlugin(REPLACEMENT_BUBBLE)),
  );
}

function settingsSections(label) {
  if (!settingsAvailable(label)) return [];
  const qq = activePlugin(qqSettings.owner.pluginId);
  const invite = label === 'pet' && !world.progress.deferred && !world.host.settings.accountId;
  const sections = qq
    ? [
        { ...qqSettings, owner: qq.owner, ...(invite ? { invitation: qqInvitation } : {}) },
        ...world.sections,
      ]
    : world.sections;
  return sections.filter((item) => label !== 'pet' || item.bubble);
}

async function callPluginSettings(label, method, input) {
  // Capture reads before delaying the reply so race tests can deliver genuinely stale results.
  const sections = settingsSections(label);
  if (method === 'listSections') {
    await world.beforeListReply?.(label);
    return ok(sections);
  }
  return callConfig(
    label,
    method,
    input,
    sections.filter((item) => item.view === 'schema'),
  );
}

async function callConfig(label, method, input, owners) {
  const owner = method === 'inspectConfig' ? input : input.owner;
  if (!owners.some((item) => sameOwner(item.owner, owner))) return fail('stale-owner');
  const snapshot = world.config;
  if (method === 'inspectConfig') {
    await world.beforeConfigReply?.(label);
    return ok({ definition: configDefinition, snapshot });
  }
  if (method !== 'saveConfig') throw new Error(`unknown settings method ${method}`);
  world.configWrites.push(input);
  if (input.expectedRevision !== (snapshot?.revision ?? 0)) return fail('conflict');
  const next = {
    pluginId: owner.pluginId,
    instanceId: owner.instanceId,
    schemaVersion: configDefinition.version,
    revision: input.expectedRevision + 1,
    data: input.data,
  };
  world.config = next;
  await notifyPluginSettings();
  await world.beforeConfigSaveReply?.(label);
  return ok({ snapshot: next, changeMode: 'immediate' });
}

function consoleSnapshot() {
  return {
    version: 1,
    app: { name: 'AI 桌宠', version: '0.0.0', electron: '45', node: '24', platform: 'win32-x64' },
    host: {
      version: 1,
      runtime: 'ready',
      installedPlugins: world.plugins.length,
      activePlugins: world.plugins.filter((plugin) => plugin.state === 'active').length,
      unreadyPlugins: 0,
      pendingRestartPlugins: 0,
      runningTasks: 0,
      pendingWork: 0,
    },
    plugins: world.plugins,
    contributions: [],
  };
}

async function runPluginAction({ owner, action }) {
  const current = world.plugins.find((plugin) => sameOwner(plugin.owner, owner));
  if (!current) return fail('stale-owner');
  if (action === 'uninstall') {
    world.plugins = world.plugins.filter((plugin) => plugin !== current);
  } else if (action === 'enable' || action === 'disable') {
    const active = action === 'enable';
    const next = {
      ...current,
      owner: active ? { ...owner, generation: owner.generation + 1 } : owner,
      state: active ? 'active' : 'disabled',
      desiredActive: active,
    };
    world.plugins = world.plugins.map((plugin) => (plugin === current ? next : plugin));
  } else {
    return fail('invalid-input');
  }
  await notifyPluginSettings();
  return ok({ snapshot: consoleSnapshot(), operationError: null });
}

const notify = () => {
  const calls = pages.map((page) => page.evaluate(() => window.__changed()).catch(() => undefined));
  void Promise.allSettled(calls);
};

function sourceRows() {
  const host = world.host;
  return [
    world.official,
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
    error: world.host.error,
  };
}

function setupState() {
  const { progress, host, official } = world;
  const live = host.phase === 'running';
  return {
    ...progress,
    revision: host.revision + progress.progressRevision,
    managementUrl: world.managementUrls[progress.selection] ?? null,
    installed: true,
    officialInstalled: true,
    hostPhase: host.phase,
    officialSource: live
      ? {
          hostId: host.hostId,
          bootId: host.bootId,
          appId: official.settings.appId,
          configRevision: official.configRevision,
          appliedRevision: official.appliedRevision,
          controlRevision: host.revision,
          desiredEnabled: official.desiredEnabled,
          phase: official.phase,
          credential: official.credential,
          error: official.error,
        }
      : null,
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

/** 本机宿主面与 `DesktopLocalHostBridge` 同名同形。 */
const hostApi = {
  getState: () => ok(hostState()),
  start: () => {
    const host = world.host;
    if (host.phase === 'running') return ok(hostState());
    world.starts += 1;
    host.revision += 1;
    if (world.rejectStart) {
      const failure = fail('unavailable');
      host.phase = 'failed';
      host.error = failure.error;
      notify();
      return failure;
    }
    host.phase = 'running';
    host.bootId = `boot-${world.starts}`;
    host.error = null;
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

function officialTargetError(input) {
  const { progress, host } = world;
  if (input.expectedProgressRevision !== progress.progressRevision) return 'conflict';
  if (progress.selection !== 'official' || progress.deferred) return 'not-ready';
  if (host.phase !== 'running' || host.hostId !== input.hostId || host.bootId !== input.bootId) {
    return 'stale-owner';
  }
  return null;
}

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
  prepare: (input) => {
    world.prepareRequests.push(input);
    const { progress } = world;
    if (input.expectedRevision !== progress.progressRevision) return fail('conflict');
    if (!progress.selection || progress.deferred) return fail('not-ready');
    const started = hostApi.start();
    if (!started.ok) return started;
    if (!setupState().source) return fail(started.value.error?.code ?? 'not-ready');
    return ok(null);
  },
  saveManagementUrl: (input) => {
    world.saveRequests.push(input);
    const { progress } = world;
    if (input.expectedRevision !== progress.progressRevision) return fail('conflict');
    if (!progress.selection) return fail('not-ready');
    if (world.rejectSave) return fail('unavailable');
    const url = input.url === null ? null : new URL(input.url).href;
    if ((world.managementUrls[progress.selection] ?? null) === url) return ok(null);
    if (url === null) delete world.managementUrls[progress.selection];
    else world.managementUrls[progress.selection] = url;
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
    if (progress.progressRevision !== input.expectedProgressRevision) return fail('conflict');
    if (!progress.selection || progress.deferred) return fail('not-ready');
    if (host.phase !== 'running' || host.hostId !== input.hostId || host.bootId !== input.bootId)
      return fail('stale-owner');
    if (host.configRevision !== input.expectedConfigRevision) return fail('conflict');
    if (world.rejectAccount) return fail('unavailable');
    const saved = hostApi.saveSource({
      hostId: input.hostId,
      bootId: input.bootId,
      protocol: 'onebot-v11',
      expectedRevision: input.expectedConfigRevision,
      settings: { ...host.settings, accountId: input.accountId },
    });
    return saved.ok ? ok(null) : saved;
  },
  reviewOfficial(input) {
    const error = officialTargetError(input);
    return error ? fail(error) : ok(world.officialReview);
  },
  manageOfficial(input) {
    const error = officialTargetError(input);
    if (error) return fail(error);
    const { host, official, officialReview: review } = world;
    if (
      'expectedConfigRevision' in input &&
      input.expectedConfigRevision !== official.configRevision
    )
      return fail('conflict');
    if (
      'expectedCredentialVersion' in input &&
      input.expectedCredentialVersion !== official.credential.version
    )
      return fail('conflict');
    switch (input.kind) {
      case 'save-app-id':
        official.settings = { ...official.settings, appId: input.appId };
        official.configRevision += 1;
        break;
      case 'set-secret':
        assert.equal(input.value, 'test-only-app-secret');
        official.credential = { available: true, writable: true, version: 'v2', source: 'memory' };
        break;
      case 'trust':
      case 'allow':
        if (
          input.expectedDigest !== review.digest ||
          input.expectedPermissionEpoch !== review.permissionEpoch
        )
          return fail('conflict');
        if (input.kind === 'allow' && !review.trusted) return fail('permission-denied');
        if (input.kind === 'trust') review.trusted = true;
        else review.preset = 'allow';
        review.permissionEpoch += 1;
        break;
      case 'set-enabled':
        if (input.expectedControlRevision !== host.revision) return fail('conflict');
        if (input.enabled && review.preset !== 'allow') return fail('permission-denied');
        official.desiredEnabled = input.enabled;
        official.phase = input.enabled ? 'connecting' : 'disabled';
        official.error = null;
        break;
      default:
        throw new Error(`unknown official operation ${input.kind}`);
    }
    host.revision += 1;
    notify();
    return ok(null);
  },
};

async function installStubs(
  page,
  label,
  { hasPluginSettings = true, firstUse = false, callAgent } = {},
) {
  await page.exposeFunction('__bridgeCall', async (surface, method, input) => {
    if (surface === 'companion' && callAgent) return callAgent(label, method, input);
    if (firstUse) {
      if (surface === 'plugins' && method === 'listSections') return ok(settingsSections(label));
      if (surface === 'setup' && method === 'getState') return ok(setupState());
      throw new Error(`unexpected first-use bridge call: ${surface}.${method}`);
    }
    if (surface === 'plugins') return callPluginSettings(label, method, input);
    if (surface === 'console' && label === 'console') {
      if (method === 'getSnapshot') {
        const snapshot = consoleSnapshot();
        await world.beforeSnapshotReply?.();
        return ok(snapshot);
      }
      if (method === 'runPluginAction') return runPluginAction(input);
      if (method === 'inspectConfig' || method === 'saveConfig') {
        return callConfig(label, method, input, world.plugins);
      }
    }
    if (surface === 'host') return hostApi[method](input);
    if (surface === 'setup') {
      if (label === 'pet' && method === 'getState') await world.beforePetSetupRead?.();
      if (
        !activePlugin(qqSettings.owner.pluginId) ||
        (label === 'pet' && !settingsAvailable(label))
      ) {
        return fail('not-ready');
      }
      const result = setupApi[method](input);
      if (label === 'console' && method === 'getState') await world.beforeConsoleSetupReply?.();
      return result;
    }
    throw new Error(`unknown surface ${surface}`);
  });
  await page.exposeFunction('__openSettings', async (request) => {
    world.records.push({ page: label, kind: 'settings.open', payload: request });
    await consolePage.evaluate((target) => window.__navigateSettings(target), request);
    return ok(null);
  });
  await page.addInitScript(
    ({ label, hasPluginSettings, firstUse, sharedAgent }) => {
      const qqListeners = new Set();
      const hostListeners = new Set();
      const settingsListeners = new Set();
      const pluginListeners = new Set();
      window.__configReadReplies = 0;
      window.__pluginListReplies = 0;
      window.__snapshotReplies = 0;
      window.__setupReplies = 0;
      window.__pluginSettingsChanged = () => {
        for (const listener of [...pluginListeners]) listener();
      };
      if (hasPluginSettings) {
        window.petPluginSettings = {
          listSections: async () => {
            const result = await window.__bridgeCall('plugins', 'listSections', null);
            window.__pluginListReplies += 1;
            return result;
          },
          inspectConfig: async (owner) => {
            const result = await window.__bridgeCall('plugins', 'inspectConfig', owner);
            window.__configReadReplies += 1;
            return result;
          },
          saveConfig: (input) => window.__bridgeCall('plugins', 'saveConfig', input),
          onChanged: (listener) => {
            pluginListeners.add(listener);
            return () => pluginListeners.delete(listener);
          },
        };
      }
      if (label === 'console') {
        window.petConsole = {
          version: 1,
          getSnapshot: async () => {
            const result = await window.__bridgeCall('console', 'getSnapshot', null);
            window.__snapshotReplies += 1;
            return result;
          },
          runPluginAction: (input) => window.__bridgeCall('console', 'runPluginAction', input),
          inspectConfig: (owner) => window.__bridgeCall('console', 'inspectConfig', owner),
          saveConfig: (input) => window.__bridgeCall('console', 'saveConfig', input),
          getSecurity: async () => ({
            ok: true,
            value: { sessionOnly: true, availableBuiltins: [], plugins: [], pending: [] },
          }),
          onSecurityChanged: () => () => {},
        };
      }
      window.__navigateSettings = (target) => {
        for (const listener of settingsListeners) listener(target);
      };
      window.__testReads = 0;
      window.__changed = () => {
        for (const listener of [...qqListeners]) listener();
        for (const listener of [...hostListeners]) listener();
        window.__pluginSettingsChanged();
      };
      window.petQQSetup = {
        getState: async () => {
          window.__testReads += 1;
          const result = await window.__bridgeCall('setup', 'getState', null);
          window.__setupReplies += 1;
          return result;
        },
        updateProgress: (input) => window.__bridgeCall('setup', 'updateProgress', input),
        prepare: (input) => window.__bridgeCall('setup', 'prepare', input),
        saveAccount: (input) => window.__bridgeCall('setup', 'saveAccount', input),
        saveManagementUrl: (input) => window.__bridgeCall('setup', 'saveManagementUrl', input),
        openManagement: (input) => window.__bridgeCall('setup', 'openManagement', input),
        reviewOfficial: (input) => window.__bridgeCall('setup', 'reviewOfficial', input),
        manageOfficial: (input) => window.__bridgeCall('setup', 'manageOfficial', input),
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
      if (label === 'pet') {
        let petSnapshot = {
          state: 'idle',
          bounds: { x: 0, y: 0, width: 380, height: 420 },
          displayId: 1,
          displayCount: 1,
          scaleFactor: 1,
          clickThrough: true,
          dragging: false,
        };
        const updatePet = async (changes) => {
          petSnapshot = { ...petSnapshot, ...changes };
          return { ok: true, value: petSnapshot };
        };
        window.pet = {
          version: 1,
          getSnapshot: async () => ({ ok: true, value: petSnapshot }),
          setInteraction: (interactive) => updatePet({ clickThrough: !interactive }),
          beginDrag: () => updatePet({ dragging: true }),
          endDrag: () => updatePet({ dragging: false }),
          previewState: (state) => updatePet({ state }),
          quit: async () => ({ ok: true, value: null }),
          onSnapshot: () => () => {},
        };
        const companionListeners = new Set();
        const deploymentListeners = new Set();
        window.__deploymentRequests = [];
        window.__completionRequests = [];
        window.__voiceCompletionRequests = [];
        let deployment = { mode: firstUse ? 'unset' : 'local', timestamp: firstUse ? 0 : 1 };
        let phase = firstUse ? 'idle' : 'offline';
        let revision = 1;
        let companionPatch = {};
        window.__patchCompanion = (patch, publish = true) => {
          companionPatch = { ...companionPatch, ...patch };
          revision += 1;
          if (publish) for (const listener of companionListeners) listener();
        };
        const snapshot = {
          protocolVersion: 1,
          epoch: 'fixture-agent-epoch',
          cursor: 1,
          now: 1,
          agent: {
            id: 'fixture-agent',
            name: '助手',
            profileRevision: 1,
            harness: 'fixture',
            mode: 'scripted',
            status: 'ready',
            error: null,
          },
          messages: [],
          tasks: [],
          facts: [],
          plugins: [],
          agentPolicy: {
            workspaceRoot: '/fixture/workspace',
            revision: 1,
            policyEpoch: 1,
            scope: 'workspace-write',
            approval: 'ask',
            networkPolicy: 'ask',
            preset: 'workspace-ask',
          },
        };
        window.__setCompanionLive = (reply) => {
          phase = 'live';
          if (reply !== undefined) {
            snapshot.cursor += 1;
            snapshot.messages.push({
              id: 'fixture-assistant-reply',
              role: 'assistant',
              text: reply,
              createdAt: 2,
              inputId: null,
              taskId: null,
            });
          }
          revision += 1;
          for (const listener of companionListeners) listener();
        };
        window.__sentMessages = [];
        window.petCompanion = {
          version: 1,
          getState: async () => ({
            ok: true,
            value: {
              version: 1,
              revision,
              source: 'ready',
              ...(firstUse && {
                mode: phase === 'live' ? 'local-host' : null,
                localAgent: { phase: phase === 'live' ? 'running' : 'stopped', error: null },
              }),
              baseUrl: firstUse ? '' : 'http://127.0.0.1:4120',
              configRevision: firstUse ? 0 : 1,
              connectionId: firstUse && phase !== 'live' ? null : 'fixture-agent-connection',
              phase,
              confirmedAt: phase === 'live' ? 1 : null,
              snapshot: phase === 'live' ? snapshot : null,
              pending: [],
              error: null,
              ...companionPatch,
            },
          }),
          sendMessage: async (input) => {
            window.__sentMessages.push(input);
            return {
              ok: true,
              value: {
                commandId: input.commandId,
                status: 'accepted',
                messageId: 'fixture-message',
                taskId: null,
              },
            };
          },
          onChanged: (listener) => {
            companionListeners.add(listener);
            return () => companionListeners.delete(listener);
          },
          getDeploymentChoice: async () => ({ ok: true, value: deployment }),
          setDeploymentChoice: async (mode) => {
            window.__deploymentRequests.push(mode);
            deployment = {
              mode,
              timestamp: 2,
              ...(firstUse && mode === 'local' && { pendingLocalModel: true }),
              ...(firstUse && mode === 'remote' && { pendingRemoteModel: true }),
            };
            for (const listener of deploymentListeners) listener();
            return { ok: true, value: deployment };
          },
          onDeploymentChoiceChanged: (listener) => {
            deploymentListeners.add(listener);
            return () => deploymentListeners.delete(listener);
          },
          completeAgentSetup: async (input) => {
            window.__completionRequests.push(input);
            if (window.__failNextCompletion) {
              window.__failNextCompletion = false;
              return { ok: false, error: { code: 'not-ready' } };
            }
            deployment = deployment.pendingRemoteModel
              ? { mode: 'remote', timestamp: 3, pendingRemoteWorkspace: true }
              : { mode: 'remote', timestamp: 3 };
            for (const listener of deploymentListeners) listener();
            return { ok: true, value: deployment };
          },
          completeLocalVoiceSetup: async (input) => {
            window.__voiceCompletionRequests.push(input);
            deployment = { mode: 'local', timestamp: 4 };
            for (const listener of deploymentListeners) listener();
            return { ok: true, value: deployment };
          },
        };
      }
      if (sharedAgent) {
        const subscribers = { state: new Set(), deployment: new Set() };
        window.__agentFixtureChanged = (event) => {
          for (const listener of subscribers[event]) listener();
        };
        const subscribe = (event) => (listener) => {
          subscribers[event].add(listener);
          return () => subscribers[event].delete(listener);
        };
        const call = (method) => (input) => window.__bridgeCall('companion', method, input ?? null);
        window.petCompanion = {
          ...window.petCompanion,
          version: 1,
          getState: call('getState'),
          onChanged: subscribe('state'),
          getDeploymentChoice: call('getDeploymentChoice'),
          setDeploymentChoice: call('setDeploymentChoice'),
          onDeploymentChoiceChanged: subscribe('deployment'),
          readMagpieCatalog: call('readMagpieCatalog'),
          saveModel: call('saveModel'),
          testModel: call('testModel'),
          completeAgentSetup: call('completeAgentSetup'),
          useDefaultWorkspace: call('useDefaultWorkspace'),
          completeLocalWorkspaceSetup: call('completeLocalWorkspaceSetup'),
          completeLocalVoiceSetup: call('completeLocalVoiceSetup'),
        };
      }
      window.__settingsOpenRequests = [];
      window.petSettings = {
        open: async (request) => {
          if (!firstUse) return window.__openSettings(request ?? null);
          window.__settingsOpenRequests.push(request ?? null);
          return { ok: true, value: null };
        },
        onNavigate: (listener) => {
          settingsListeners.add(listener);
          return () => settingsListeners.delete(listener);
        },
      };
    },
    { label, hasPluginSettings, firstUse, sharedAgent: Boolean(callAgent) },
  );
}

const context = await browser.newContext({ viewport: { width: 1280, height: 960 } });
const pet = await context.newPage();
await pet.setViewportSize({ width: 380, height: 420 });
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
    console.error(`  FAIL ${name}: ${cause.stack ?? cause}`);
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
const phase = card.getByTestId('qq-host-phase');
const petGuide = pet.getByRole('region', { name: 'QQ 接入向导' });
const avatar = pet.getByTestId('pet-avatar');
const composer = pet.getByTestId('pet-composer-input');
const petStart = button(petGuide, '启动本机接入');
const account = petGuide.getByLabel('机器人的 QQ 号是多少？');
const petAddress = petGuide.getByLabel('管理页地址（选填）');
const summary = petGuide.getByText('基础设置已保存', { exact: true });
const finishSetup = button(petGuide, '完成');
const manualForm = consolePage.getByTestId('local-source-form-onebot-v11');
const manualAccount = manualForm.getByTestId('local-source-account-id');
const existingUrl = 'http://127.0.0.1:3210/console';
const napcatUrl = 'http://127.0.0.1:6099/webui';
const managerUrl = 'http://127.0.0.1:3210/from-plugin-manager';
const chatDraft = '普通聊天草稿';
const pluginPanel = pet.getByRole('region', { name: '插件设置', exact: true });
const petGreeting = pluginPanel.getByRole('textbox', { name: '问候语' });
const consoleGreeting = consolePage.getByRole('textbox', { name: '问候语' });
const sampleNav = button(consolePage.getByRole('navigation'), sampleSettings.title);
const qqModule = consolePage.getByTestId('plugin-module-qq');
const qqRow = qqModule.locator(`[data-plugin-id="${qqSettings.owner.pluginId}"]`);
const openQQ = qqRow.getByTestId(`plugin-open-${qqSettings.owner.pluginId}`);
const qqToggle = qqModule.getByRole('switch', { name: `启用 ${QQ_PLUGIN_NAME}`, exact: true });
const petBubble = pet.getByTestId('pet-bubble');
const invite = button(petBubble, qqInvitation.actionLabel);
const composerPluginActions = pet
  .getByTestId('pet-composer')
  .getByRole('button', { name: /QQ|插件/ });

async function openSampleInPet() {
  await button(petBubble, sampleInvitation.actionLabel).click();
  await expect(petGreeting).toBeVisible();
}

async function screenshot(locator, filename) {
  const directory = process.env.TC_QQ_SCREENSHOTS;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await locator.screenshot({ path: path.join(directory, filename), animations: 'disabled' });
}

async function openQqInvitation() {
  await invite.click();
  await expect(guide(pet)).toBeVisible();
}

async function reactivateQq() {
  await disableQQ();
  await qqToggle.click();
  await expect(qqToggle).toBeChecked();
}

async function disableQQ() {
  await consolePage.getByTestId('nav-plugins').click();
  await qqToggle.click();
  await consolePage
    .getByRole('dialog', { name: `停用 ${QQ_PLUGIN_NAME}？` })
    .getByTestId('plugin-action-confirm')
    .click();
  await expect(qqToggle).not.toBeChecked();
}

// The other window committed first, but its change event has yet to reach Settings.
function switchBeforeChangeNotification(selection) {
  const { progress } = world;
  world.progress = { ...progress, selection, progressRevision: progress.progressRevision + 1 };
  return progress.progressRevision;
}

async function withFirstUsePet(check, agent = null) {
  const page = await browser.newPage({ viewport: { width: 380, height: 420 } });
  page.on('pageerror', (cause) => pageErrors.push(String(cause)));
  try {
    await installStubs(page, 'pet', {
      firstUse: true,
      callAgent: agent?.(page),
    });
    await page.goto(`${origin}/pet/`);
    await check(page, page.getByTestId('pet-bubble'));
    assert.deepEqual(await page.evaluate(() => window.__settingsOpenRequests), []);
  } finally {
    await page.close();
  }
}

async function withFirstUseInvitation(check) {
  let agent;
  await withFirstUsePet(
    async (page, bubble) => {
      const proceed = button(bubble, '继续');
      const invitation = button(bubble, qqInvitation.actionLabel);
      const wizard = guide(page);
      const modelId = 'fixture/provider/model-alpha';
      agent.catalog = ok({
        status: 'ready',
        revision: 'fixture-invitation-1',
        models: [{ id: modelId, label: 'Alpha 示例模型' }],
        source: 'local-gateway',
      });

      await expect(button(bubble, '本地部署')).toBeVisible();
      await page.waitForFunction(() => window.__pluginListReplies > 0);
      await button(bubble, '本地部署').click();
      await expect(bubble.getByText('正在启动本地 Agent…', { exact: true })).toBeVisible();
      assert.deepEqual(
        agent.records('setDeploymentChoice').map(({ input }) => input),
        ['local'],
      );
      await expect(proceed).toHaveCount(0);
      await expect(invitation).toHaveCount(0);
      await expect(wizard).toHaveCount(0);

      await agent.connect('fixture-invitation-connection');
      const connected = bubble.getByText('已连接本地 Agent。', { exact: true });
      await expect(connected).toBeVisible();
      await expect(invitation).toHaveCount(0);
      await expect(wizard).toHaveCount(0);
      await proceed.click();

      const picker = await enterMagpie(bubble, expect);
      // 只剩本机 Magpie 一条来源：选中即保存，没有来源下拉也没有保存按钮。
      const model = picker.getByRole('combobox', { name: '文本模型' });
      await expect(model).toBeEnabled();
      await pickOption(model, modelId, expect);
      await expect(picker.getByRole('status')).toContainText('已保存，正在等待 Agent 应用模型');
      await agent.apply();
      await button(picker, '测试').click();
      const { commandId } = agent.records('testModel').at(-1).input.command;
      await expect(invitation).toHaveCount(0);
      await expect(button(picker, '继续')).toBeDisabled();
      await agent.setCheck('verified', commandId, 'network');
      await button(picker, '继续').click();
      await finishWorkspace(bubble, expect);
      await button(bubble, '跳过').click();

      await expect(invitation).toBeVisible();
      await expect(bubble).toContainText(qqInvitation.text);
      await expect(connected).toHaveCount(0);
      await expect(wizard).toHaveCount(0);
      assert.deepEqual(await page.evaluate(() => window.__settingsOpenRequests), []);

      await check({ page, bubble, invitation, wizard });
    },
    (page) => {
      agent = createAgent([page]);
      return agent.call;
    },
  );
}

// 两个分支各开一份新资料。step 已记录失败，单个分支无需阻断后续用例。
await step('首用本地模型测试通过并跳过语音后，接受邀请才打开桌宠 QQ 向导', async () => {
  await withFirstUseInvitation(async ({ page, invitation, wizard }) => {
    await invitation.click();
    const region = page.getByRole('region', { name: 'QQ 接入向导' });
    await expect(region).toBeVisible();
    await expect(wizard).toContainText('想用哪个客户端接入 QQ？');
    await expect(invitation).toHaveCount(0);
  });
}).catch(() => undefined);

await step('首用 QQ 邀请用关闭按钮跳过，不打开 QQ 接入向导或设置', async () => {
  await withFirstUseInvitation(async ({ bubble, invitation, wizard }) => {
    await button(bubble, '收起气泡').click();
    await expect(invitation).toHaveCount(0);
    await expect(wizard).toHaveCount(0);
  });
}).catch(() => undefined);

await step('部署保存期间只提交一次，失败可重选，本地两种重试都保存 local', async () => {
  await withFirstUsePet(async (page, bubble) => {
    const local = button(bubble, '本地部署');
    const remote = button(bubble, '连接远端');
    await expect(local).toBeVisible();
    await page.evaluate(() => {
      const save = window.petCompanion.setDeploymentChoice;
      const reply = Promise.withResolvers();
      window.__rejectFirstChoice = () =>
        reply.resolve({ ok: false, error: { code: 'unavailable' } });
      window.petCompanion.setDeploymentChoice = (mode) => {
        window.petCompanion.setDeploymentChoice = save;
        window.__deploymentRequests.push(mode);
        return reply.promise;
      };
    });
    await bubble.evaluate((element) => {
      const [local, remote] = element.querySelectorAll('.pet-bubble__choice');
      remote.click();
      local.click();
      remote.click();
    });
    await expect(bubble.getByText('正在保存部署方式…', { exact: true })).toBeVisible();
    await expect(local).toBeDisabled();
    await expect(remote).toBeDisabled();
    await expect(page.getByTestId('pet-first-run-form')).toHaveCount(0);
    assert.deepEqual(await page.evaluate(() => window.__deploymentRequests), ['remote']);

    await page.evaluate(() => window.__rejectFirstChoice());
    await expect(bubble.getByText('没能保存你的选择，请再试一次。', { exact: true })).toBeVisible();
    await expect(local).toBeEnabled();
    await local.click();
    await page.evaluate(() =>
      window.__patchCompanion({
        mode: 'remote',
        phase: 'offline',
        localAgent: { phase: 'failed', failureStage: 'start', error: null },
      }),
    );
    await expect(bubble.getByText('本地 Agent 没能启动。', { exact: true })).toBeVisible();
    await button(bubble, '重试').click();
    await page.evaluate(() =>
      window.__patchCompanion({
        mode: 'local-host',
        phase: 'offline',
        connectionId: 'owned-connection',
        localAgent: { phase: 'running', error: null },
      }),
    );
    await expect(
      bubble.getByText('本地 Agent 已启动，但没能连上。', { exact: true }),
    ).toBeVisible();
    await button(bubble, '重连').click();
    assert.deepEqual(await page.evaluate(() => window.__deploymentRequests), [
      'remote',
      'local',
      'local',
      'local',
    ]);
  });
}).catch(() => undefined);

await step('切换部署方式和收起远端表单都会清除管理令牌', async () => {
  await withFirstUsePet(async (page, bubble) => {
    const form = page.getByTestId('pet-first-run-form');
    const token = form.getByLabel('管理令牌');
    const menu = page.getByTestId('pet-menu');
    const fixtureToken = 'fixture-first-use-clear';
    await button(bubble, '连接远端').click();
    await token.fill(fixtureToken);

    await button(bubble, '改用本地').click();
    await expect(form).toHaveCount(0);
    await page.evaluate(() =>
      window.__patchCompanion({
        localAgent: { phase: 'failed', failureStage: 'start', error: null },
      }),
    );
    await button(bubble, '改用远端').click();
    await expect(token).toHaveValue('');

    await token.fill(fixtureToken);
    await page.getByTestId('pet-avatar').press('Shift+F10');
    await expect(menu).toBeVisible();
    await expect(form).toHaveCount(0);
    await menu.press('Escape');
    await expect(token).toHaveValue('');
    await token.fill(fixtureToken);
    await token.press('Escape');
    await expect(form).toHaveCount(0);
  });
}).catch(() => undefined);

await step('远端草稿遇到配置变更需重新确认，认证失败可重试，仅对应连接能继续', async () => {
  await withFirstUsePet(async (page, bubble) => {
    const updated = 'https://agent-new.example.test';
    const draft = 'https://agent-draft.example.test';
    const fixtureToken = 'fixture-management-token-first-use';
    const form = page.getByTestId('pet-first-run-form');
    const address = form.getByLabel('远端地址');
    const token = form.getByLabel('管理令牌');
    const submit = button(form, '连接');
    const proceed = button(bubble, '继续');
    const conflict = form.getByText(
      'Agent 地址已在其他位置更新。请先读取最新地址，再确认要连接的地址并重新输入令牌。',
      { exact: true },
    );
    await page.evaluate(() => {
      window.__connectRequests = [];
      window.petCompanion.connect = ({ baseUrl, expectedRevision }) => {
        window.__connectRequests.push({ baseUrl, expectedRevision });
        const reply = Promise.withResolvers();
        window.__finishConnect = async (connectionId) => {
          const result = await window.petCompanion.getState();
          reply.resolve({ ok: true, value: { ...result.value, connectionId } });
        };
        return reply.promise;
      };
    });
    await button(bubble, '连接远端').click();
    await expect(address).toBeFocused();
    await token.fill(fixtureToken);
    await address.fill(draft);
    await expect(token).toHaveValue('');
    await token.fill(fixtureToken);
    await page.evaluate(
      (baseUrl) =>
        window.__patchCompanion({
          mode: 'remote',
          phase: 'live',
          baseUrl,
          configRevision: 1,
          connectionId: 'other-window',
        }),
      updated,
    );
    await expect(conflict).toBeVisible();
    await expect(address).toHaveValue(draft);
    await expect(token).toHaveValue('');
    await expect(submit).toBeDisabled();
    await expect(proceed).toHaveCount(0);
    await button(form, '读取地址').click();
    await expect(address).toHaveValue(updated);
    await expect(address).toBeFocused();
    await expect(token).toHaveValue('');
    assert.deepEqual(await page.evaluate(() => window.__connectRequests), []);

    await token.fill(fixtureToken);
    await token.press('Enter');
    await expect(submit).toBeDisabled();
    await expect(token).toHaveValue('');
    await expect(button(bubble, '改用本地')).toHaveCount(0);
    await page.evaluate(() =>
      window.__patchCompanion({
        phase: 'offline',
        configRevision: 2,
        connectionId: 'refused',
        error: { code: 'auth-failed' },
      }),
    );
    await expect(conflict).toHaveCount(0);
    await page.evaluate(() => window.__finishConnect('refused'));
    await expect(
      form.getByText('Agent 拒绝了管理令牌，请核对后重试。', { exact: true }),
    ).toBeVisible();
    await expect(submit).toBeEnabled();
    await expect(proceed).toHaveCount(0);

    await token.fill(fixtureToken);
    await submit.evaluate((element) => {
      const switchLocal = element
        .closest('[data-testid="pet-bubble"]')
        .querySelector('.pet-bubble__choice');
      element.click();
      switchLocal.click();
      element.click();
    });
    await expect(submit).toBeDisabled();
    assert.deepEqual(await page.evaluate(() => window.__deploymentRequests), ['remote']);
    await page.evaluate(() =>
      window.__patchCompanion({
        phase: 'live',
        configRevision: 3,
        connectionId: 'different-live-connection',
        error: null,
      }),
    );
    await page.evaluate(() => window.__finishConnect('confirmed-connection'));
    await expect(submit).toBeEnabled();
    await expect(proceed).toHaveCount(0);
    assert.deepEqual(await page.evaluate(() => window.__connectRequests), [
      { baseUrl: updated, expectedRevision: 1 },
      { baseUrl: updated, expectedRevision: 2 },
    ]);
    await page.evaluate(() => window.__patchCompanion({ connectionId: 'confirmed-connection' }));
    await expect(bubble.getByText('已连接远端 Agent。', { exact: true })).toBeVisible();
    await expect(form).toHaveCount(0);
    await expect(proceed).toBeEnabled();
    const invitation = button(bubble, qqInvitation.actionLabel);
    await page.evaluate(() => {
      window.__failNextCompletion = true;
    });
    await proceed.click();
    const keepModel = button(bubble, '保持现状');
    await keepModel.click();
    await expect(bubble.getByText(/没能完成 Agent 设置/)).toBeVisible();
    await expect(invitation).toHaveCount(0);
    await keepModel.click();
    await button(bubble, '开始对话').click();
    await expect(invitation).toBeVisible();
    assert.deepEqual(await page.evaluate(() => window.__completionRequests), [
      { connectionId: 'confirmed-connection' },
      { connectionId: 'confirmed-connection' },
      { connectionId: 'confirmed-connection' },
    ]);
  });
}).catch(() => undefined);

await runMagpieFirstUse({
  browser,
  origin,
  expect,
  step,
  installStubs,
  pageErrors,
  screenshot,
  invitationLabel: qqInvitation.actionLabel,
}).catch(() => undefined);

try {
  await step('贡献列表返回前没有 QQ 入口，旧深链等待实际贡献', async () => {
    const list = Promise.withResolvers();
    const requests = new Set();
    world.beforeListReply = (page) => {
      requests.add(page);
      return list.promise;
    };
    try {
      await Promise.all([pet.goto(`${origin}/pet/`), consolePage.goto(`${origin}/`)]);
      await expect.poll(() => requests.size).toBe(2);
      await consolePage.evaluate(() => window.__navigateSettings({ view: 'local-host' }));
      await expect(qqSettingsNav(consolePage)).toHaveCount(0);
      await expect(card).toHaveCount(0);
      await expect(petGuide).toHaveCount(0);
      assert.equal(await pet.evaluate(() => window.__testReads), 0);
    } finally {
      world.beforeListReply = null;
      list.resolve();
    }
    await expect(card).toBeVisible();
    await expect(qqSettingsNav(consolePage)).toHaveAttribute('aria-current', 'page');
  });

  const agentNav = consolePage.getByTestId('nav-start');
  const gatewayNav = consolePage.getByTestId('nav-model');
  await step('Agent 连接、模型网关与 QQ 接入是三个独立栏目', async () => {
    await expect(agentNav).toHaveAccessibleName('Agent 连接');
    await expect(gatewayNav).toHaveAccessibleName('模型网关');
    await agentNav.click();
    await expect(agentNav).toHaveAttribute('aria-current', 'page');
    await expect(card).toHaveCount(0);
    await gatewayNav.click();
    await expect(gatewayNav).toHaveAttribute('aria-current', 'page');
    await expect(card).toHaveCount(0);
  });

  await step('断线原因平时收起，键盘可读且悬停可见', async () => {
    await avatar.press('Enter');
    await expect(composer).toBeFocused();
    await composer.fill(chatDraft);
    const send = pet.getByTestId('pet-composer-send');
    const reason = '连接断开时不能发送，先重新连接。';
    const status = pet.getByRole('img', { name: reason, exact: true });
    const tooltip = pet.getByRole('tooltip');
    await expect(send).toBeDisabled();
    await expect(send).toHaveAccessibleDescription(reason);
    await expect(status).toBeVisible();
    await expect(tooltip).toBeHidden();
    await composer.press('Tab');
    await expect(status).toBeFocused();
    await expect(tooltip).toHaveText(reason);
    await expect(tooltip).toBeVisible();
    await pet.keyboard.press('Shift+Tab');
    await expect(tooltip).toBeHidden();
    await status.hover();
    await expect(tooltip).toBeVisible();
    await composer.hover();
    await expect(tooltip).toBeHidden();
    await expect(composer).toHaveValue(chatDraft);
    await composer.press('Escape');
    await expect(composer).toHaveCount(0);
  });

  await step('初次邀请出现在说话气泡，文字入口在气泡里打开 QQ 接入向导', async () => {
    await pet.waitForFunction(() => window.__pluginListReplies > 0);
    await expect(invite).toBeVisible();
    await expect(petBubble).toContainText(qqInvitation.text);
    await expect(petGuide).toHaveCount(0);
    await screenshot(petBubble, 'pet-qq-invitation.png');
    await invite.click();
    // 向导就在桌宠窗口里展开，不再另开设置窗。
    await expect(petGuide).toBeVisible();
    await expect(petGuide).toContainText('想用哪个客户端接入 QQ？');
    assert.deepEqual(world.records, []);
    assert.equal(world.starts, 0);
    await pet.keyboard.press('Escape');
    await expect(petGuide).toHaveCount(0);
    await expect(avatar).toBeFocused();
  });

  await step('新邀请到达时普通聊天保留焦点和草稿，并可正常发送', async () => {
    await disableQQ();
    await expect(qqSettingsNav(consolePage)).toHaveCount(0);
    await expect(invite).toHaveCount(0);
    await avatar.press('Enter');
    await expect(composer).toBeFocused();
    await composer.fill(chatDraft);
    await pet.evaluate(() => window.__setCompanionLive());
    await expect(pet.getByTestId('pet-composer-send')).toBeEnabled();

    const replies = await pet.evaluate(() => window.__pluginListReplies);
    await qqToggle.click();
    await expect(qqToggle).toBeChecked();
    await pet.waitForFunction((count) => window.__pluginListReplies > count, replies);
    await expect(petGuide).toHaveCount(0);
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue(chatDraft);
    await expect(composerPluginActions).toHaveCount(0);
    await composer.press('Enter');
    await expect(composer).toHaveValue('');
    const messages = await pet.evaluate(() => window.__sentMessages);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].connectionId, 'fixture-agent-connection');
    assert.equal(messages[0].text, chatDraft);
    assert.ok(messages[0].commandId);
    await composer.press('Escape');
    await expect(composer).toHaveCount(0);
    await expect(invite).toBeVisible();
  });

  await step('Agent 已连接且插件桥已启用时，右键菜单保留工作区、权限、设置和退出', async () => {
    await expect(qqSettingsNav(consolePage)).toBeVisible();
    await avatar.click({ button: 'right' });
    const menu = pet.getByTestId('pet-menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByTestId('pet-menu-connection')).toHaveText('已连接');
    await expect(menu.getByTestId('pet-menu-workspace')).toBeVisible();
    await expect(menu.getByTestId('pet-menu-workspace')).toContainText('workspace');
    await expect(menu.getByTestId('pet-menu-permissions')).toBeVisible();
    await expect(button(menu, '设置')).toBeVisible();
    await expect(button(menu, '退出桌宠')).toBeVisible();
    await expect(menu.getByRole('button', { name: '插件设置', includeHidden: true })).toHaveCount(
      0,
    );
    await expect(menu.locator('button', { hasText: '插件设置' })).toHaveCount(0);
    await menu.press('Escape');
    await expect(menu).toHaveCount(0);
  });

  await step('关闭邀请只影响同一代，刷新、聊天后维持关闭', async () => {
    await button(petBubble, '收起气泡').click();
    await expect(invite).toHaveCount(0);
    await pet.reload();
    await pet.waitForFunction(() => window.__pluginListReplies > 0);
    await expect(invite).toHaveCount(0);

    await avatar.press('Enter');
    await expect(composer).toBeFocused();
    await composer.fill(chatDraft);
    await pet.evaluate(() => window.__setCompanionLive());
    await expect(pet.getByTestId('pet-composer-send')).toBeEnabled();
    const replies = await pet.evaluate(() => window.__pluginListReplies);
    await notifyPluginSettings();
    await pet.waitForFunction((count) => window.__pluginListReplies > count, replies);
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue(chatDraft);
    await expect(composerPluginActions).toHaveCount(0);
    await expect(invite).toHaveCount(0);
    await expect(petGuide).toHaveCount(0);
    await composer.press('Escape');
    await expect(composer).toHaveCount(0);
    await expect(invite).toHaveCount(0);

    await disableQQ();
    await expect(qqSettingsNav(consolePage)).toHaveCount(0);
    await qqToggle.click();
    await expect(qqToggle).toBeChecked();
    await expect(invite).toBeVisible();
    await button(petBubble, '收起气泡').click();
    await expect(invite).toHaveCount(0);
    assert.equal(world.progress.selection, null);
    assert.equal(world.starts, 0);
  });

  await step('已关闭 QQ 邀请后，普通回复气泡没有常驻 QQ 操作', async () => {
    const reply = '普通聊天已经收到回复。';
    await pet.evaluate((text) => window.__setCompanionLive(text), reply);
    await expect(petBubble).toBeVisible();
    await expect(petBubble).toContainText(reply);
    await expect(petBubble.getByRole('button', { name: /QQ/ })).toHaveCount(0);
    await expect(petBubble.getByRole('link', { name: /QQ/ })).toHaveCount(0);
    await button(petBubble, '收起气泡').click();
  });

  await step('从气泡邀请选择客户端，暂缓接入不启动宿主', async () => {
    await reactivateQq();
    await openQqInvitation();
    await expect(petGuide).toContainText('想用哪个客户端接入 QQ？');
    await expect(petStart).toHaveCount(0);
    await expect(account).toHaveCount(0);
    await screenshot(petGuide, 'pet-qq-choice.png');
    await button(petGuide, '已有 OneBot 客户端').click();
    await expect(petStart).toBeEnabled();
    assert.equal(world.progress.selection, 'existing');

    await button(petGuide, '稍后再说').click();
    await expect(petGuide).toHaveCount(0);
    assert.equal(world.progress.deferred, true);
    await expect(invite).toHaveCount(0);
    assert.equal(world.starts, 0);
    assert.deepEqual(world.prepareRequests, []);
  });

  await step('设置台可继续暂缓的接入，下一次气泡邀请沿用当前选择', async () => {
    await qqSettingsNav(consolePage).click();
    await expect(client).toHaveAttribute('data-value', 'existing');
    await pickOption(client, 'napcat', expect);
    await pickOption(client, 'existing', expect);
    assert.equal(world.progress.deferred, false);
    await reactivateQq();
    const revision = world.progress.progressRevision;
    await openQqInvitation();
    await expect(petStart).toBeEnabled();
    await expect(petGuide).toContainText('已有 OneBot 客户端');
    assert.equal(world.progress.progressRevision, revision);
    assert.equal(world.starts, 0);
  });

  await step('气泡仅启动当前选择，过期或失败时停在启动步骤', async () => {
    await qqSettingsNav(consolePage).click();
    await expect(client).toHaveAttribute('data-value', 'existing');
    await expect(phase).toHaveText('未运行');
    await expect(guide(consolePage)).toHaveCount(0);

    const staleRevision = switchBeforeChangeNotification('napcat');
    await petStart.click();
    await expect(petGuide.getByRole('alert')).toContainText('未能启动本机 QQ 接入');
    await expect(petGuide).toContainText('NapCat');
    await expect(account).toHaveCount(0);
    assert.deepEqual(world.prepareRequests, [{ expectedRevision: staleRevision }]);
    assert.equal(world.starts, 0);
    await button(petGuide, '更换客户端').click();
    await button(petGuide, '已有 OneBot 客户端').click();
    await expect(petStart).toBeEnabled();
    const expectedRevision = world.progress.progressRevision;

    world.rejectStart = true;
    await petStart.click();
    await expect(petGuide.getByRole('alert')).toContainText('未能启动本机 QQ 接入');
    await expect(petStart).toBeEnabled();
    await expect(account).toHaveCount(0);
    await expect(phase).toHaveText('启动失败');
    assert.equal(world.starts, 1);
    assert.equal(world.progress.progressRevision, expectedRevision);
    world.rejectStart = false;

    await petStart.click();
    await expect(account).toBeFocused();
    await expect(account).toHaveValue('');
    await expect(phase).toHaveText('运行中');
    await expect(card).toContainText('OneBot 未启用');
    assert.deepEqual(world.prepareRequests.slice(1), [{ expectedRevision }, { expectedRevision }]);
    assert.equal(world.starts, 2);
    assert.equal(world.progress.progressRevision, expectedRevision);
    assert.deepEqual(world.records, []);
  });

  await step('账号失败保留输入，宿主读回后才进入可选地址', async () => {
    await button(card, '本机宿主与 Agent 设置').click();
    await expect(manualAccount).toHaveValue('');
    const saveAccount = button(petGuide, '保存账号');
    await account.fill('abc');
    await expect(saveAccount).toBeDisabled();
    await account.fill('56789');
    world.rejectAccount = true;
    await account.press('Enter');
    await expect(petGuide.getByRole('alert')).toContainText('未能保存 QQ 号');
    await expect(account).toHaveValue('56789');
    await expect(petAddress).toHaveCount(0);
    await expect(manualAccount).toHaveValue('');
    await expect(saveAccount).toBeEnabled();
    world.rejectAccount = false;

    // 让设置先收到宿主更新，气泡仍需等待自己的读回。
    const read = Promise.withResolvers();
    world.beforePetSetupRead = () => read.promise;
    try {
      await account.press('Enter');
      await expect(manualAccount).toHaveValue('56789');
      await expect(guide(pet)).toHaveAttribute('aria-busy', 'true');
      await expect(petAddress).toHaveCount(0);
      assert.equal(world.host.settings.accountId, '56789');
    } finally {
      world.beforePetSetupRead = null;
      read.resolve();
    }
    await expect(petAddress).toBeFocused();
    await expect(petGuide).toContainText('QQ 号 56789 已保存');
  });

  await step('跳过管理地址后可查看已保存账号与接入状态', async () => {
    await expect(petAddress).toHaveValue('');
    await button(petGuide, '跳过').click();
    await expect(summary).toBeVisible();
    await expect(petGuide).toContainText('机器人 QQ 号 56789');
    await expect(petGuide).toContainText('OneBot 未启用');
    await expect(petGuide).toContainText('ws://127.0.0.1:6700/onebot');
    await expect(button(petGuide, '打开客户端管理页')).toHaveCount(0);
    await expect(finishSetup).toBeEnabled();
    assert.deepEqual(world.saveRequests, []);
    assert.deepEqual(world.records, []);
  });

  await step('气泡可保存管理地址，失败留在原表单，成功后读回地址', async () => {
    await expect(summary).toBeVisible();
    await button(petGuide, '填写管理页地址').click();
    const petSaveAddress = button(petGuide, '保存地址');
    await petAddress.fill(`${existingUrl}?mode=test`);
    await expect(petSaveAddress).toBeDisabled();
    assert.deepEqual(world.saveRequests, []);

    world.rejectSave = true;
    await petAddress.fill(existingUrl);
    await petSaveAddress.click();
    await expect(petGuide.getByRole('alert')).toContainText('未能保存管理页地址');
    await expect(petAddress).toHaveValue(existingUrl);
    await expect(summary).toHaveCount(0);
    assert.deepEqual(world.managementUrls, {});
    await expect(petSaveAddress).toBeEnabled();
    world.rejectSave = false;

    await petAddress.press('Enter');
    await expect(summary).toBeVisible();
    await expect(petGuide).toContainText(`管理页 ${existingUrl}`);
    await expect(button(petGuide, '打开客户端管理页')).toBeEnabled();
    assert.equal(world.managementUrls.existing, existingUrl);
    assert.deepEqual(world.records, []);
    assert.deepEqual(world.openRequests, []);
  });

  await step('设置可停止气泡启动的宿主，并在未选客户端且 Agent 离线时启动', async () => {
    await qqSettingsNav(consolePage).click();
    await expect(client).toHaveAttribute('data-value', 'existing');
    await expect(address).toHaveValue(existingUrl);
    await button(card, '停止本机接入').click();
    await expect(phase).toHaveText('未运行');
    await expect(petStart).toBeEnabled();
    assert.deepEqual(world.targetsStopped, [{ hostId: 'host-1', bootId: 'boot-2' }]);

    await pickOption(client, '', expect);
    await expect(client).toHaveAttribute('data-value', '');
    await button(card, '启动本机接入').click();
    await expect(phase).toHaveText('运行中');
    await expect(card).toContainText('OneBot 未启用');
    assert.equal(world.progress.selection, null);
    assert.equal(world.starts, 3);
    assert.deepEqual(world.openRequests, []);
  });

  await step('NapCat 和 SnowLuma 说明部署缺项，未配置实例时无可打开地址', async () => {
    await pickOption(client, 'snowluma', expect);
    await expect(card).toContainText('尚缺第三方部署授权');
    await expect(guide(pet)).toContainText('SnowLuma');
    await expect(address).toHaveValue('');
    await expect(openService).toBeDisabled();
    await pickOption(client, 'napcat', expect);
    await expect(card).toContainText('尚缺经核验的发行包');
    await expect(guide(pet)).toContainText('NapCat');
    await expect(openService).toBeDisabled();
    assert.equal(world.starts, 3);
  });

  await step('地址校验、保存失败与读回都反映在当前实例', async () => {
    const writes = world.saveRequests.length;
    for (const suffix of ['?mode=test', '#login', String.fromCharCode(127)]) {
      await address.fill(napcatUrl + suffix);
      await expect(saveAddress).toBeDisabled();
    }
    await address.fill('http://example:placeholder@127.0.0.1:6099/webui');
    await expect(saveAddress).toBeDisabled();
    assert.equal(world.saveRequests.length, writes);

    world.rejectSave = true;
    await address.fill(napcatUrl);
    await saveAddress.click();
    await expect(card.getByRole('alert')).toContainText('未能保存管理页地址');
    await expect(address).toHaveValue(napcatUrl);
    await expect(openService).toBeDisabled();
    assert.equal(world.managementUrls.napcat, undefined);

    await expect(saveAddress).toBeEnabled();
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
    await pickOption(client, 'snowluma', expect);
    await expect(client).toHaveAttribute('data-value', 'snowluma');
    await expect(address).toHaveValue('');
    await expect(openService).toBeDisabled();
    await pickOption(client, 'existing', expect);
    await expect(client).toHaveAttribute('data-value', 'existing');
    await expect(address).toHaveValue(existingUrl);
    await expect(openService).toBeEnabled();
    await openService.click();
    await expect(openService).toBeEnabled();
    assert.deepEqual(world.openedUrls, [napcatUrl, existingUrl]);

    const expectedRevision = switchBeforeChangeNotification('napcat');
    await openService.click();
    await expect(card.getByRole('alert')).toContainText('未能打开服务设置');
    await expect(client).toHaveAttribute('data-value', 'napcat');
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
    await expect(client).toHaveAttribute('data-value', 'existing');
    await expect(address).toHaveValue(existingUrl);
    assert.deepEqual(world.saveRequests.at(-1), { expectedRevision, url: draft });
    assert.deepEqual(world.managementUrls, { napcat: napcatUrl, existing: existingUrl });
    await pickOption(client, 'napcat', expect);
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
    await pickOption(client, 'existing', expect);
    await expect(address).toHaveValue(existingUrl);
    await screenshot(card, 'settings-qq-client.png');
  });

  await step('气泡保存官方 AppID，设置页完成授权，两处读回同一连接状态', async () => {
    const label = '官方 QQ 机器人';
    const initialAppId = '102345678';
    const correctedAppId = '102345679';
    const replacementAppId = '102345680';
    await button(petGuide, '更换客户端').click();
    await button(petGuide, label).click();
    await expect(client).toHaveAttribute('data-value', 'official');
    await expect(address).toHaveCount(0);
    await expect(openService).toHaveCount(0);
    await petGuide.getByLabel('AppID', { exact: true }).fill(initialAppId);
    await button(petGuide, '保存 AppID').click();
    await expect(petGuide).toContainText(initialAppId);

    await consolePage.reload();
    await qqSettingsNav(consolePage).click();
    await expect(client).toHaveAttribute('data-value', 'official');
    await expect(card).toContainText(initialAppId);
    await button(card, '修改 AppID').click();
    const appId = card.getByLabel('AppID', { exact: true });
    await expect(appId).toHaveValue(initialAppId);
    await appId.clear();
    await expect(appId).toHaveValue('');
    await expect(button(card, '保存 AppID')).toBeDisabled();
    await appId.fill(correctedAppId);
    await button(card, '保存 AppID').click();
    await expect(petGuide).toContainText(correctedAppId);

    const secret = card.getByLabel('AppSecret（临时）');
    await expect(secret).toHaveAttribute('type', 'password');
    await secret.fill('stale-test-app-secret');
    await button(petGuide, '修改 AppID').click();
    await petGuide.getByLabel('AppID', { exact: true }).fill(replacementAppId);
    await button(petGuide, '保存 AppID').click();
    await expect(card).toContainText(replacementAppId);
    await expect(secret).toHaveValue('');
    assert.equal(world.official.credential.available, false);
    await secret.fill('test-only-app-secret');
    await button(card, '保存并继续').click();
    await button(card, '查看插件权限').click();
    await button(card, '信任此插件').click();
    await expect(card).not.toContainText('连接已允许');
    await button(card, '允许连接').click();
    await button(card, '启用').click();
    await expect(card).toContainText('正在连接平台');
    await expect(card).not.toContainText('平台已连接');

    await consolePage.reload();
    await qqSettingsNav(consolePage).click();
    await expect(petGuide).toContainText(replacementAppId);
    await expect(petGuide).toContainText('正在连接平台');
    await expect(card).toContainText(replacementAppId);
    await expect(card).toContainText('正在连接平台');
    assert.doesNotMatch(JSON.stringify(setupState()), /test-only-app-secret/);

    world.official.phase = 'failed';
    world.official.error = fail('auth-failed').error;
    world.host.revision += 1;
    notify();
    for (const surface of [petGuide, card]) {
      await expect(surface).toContainText('认证失败');
      await expect(button(surface, '修改 AppSecret')).toBeVisible();
    }

    world.official.phase = 'ready';
    world.official.error = null;
    world.host.revision += 1;
    notify();
    for (const surface of [petGuide, card]) await expect(surface).toContainText('平台已连接');
    await pickOption(client, 'existing', expect);
    await expect(address).toHaveValue(existingUrl);
  });

  await step('旧 QQ 页可手配，外部账号修改使气泡草稿过期', async () => {
    await button(card, '本机宿主与 Agent 设置').click();
    await expect(manualAccount).toHaveValue('56789');
    await expect(summary).toBeVisible();
    await button(petGuide, '修改账号').click();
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
    await expect(petGuide).toContainText('机器人 QQ 号 78901');
    await expect(save).toBeDisabled();
    await expect(manualForm.getByTestId('local-source-secret-blocked')).toHaveCount(0);

    await manualAccount.fill('12345');
    await button(petGuide, '修改账号').click();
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

  await step('气泡完成后在设置台读回配置，显式停止只发给当前宿主', async () => {
    await finishSetup.click();
    await expect(guide(pet)).toHaveCount(0);
    await expect(avatar).toBeFocused();
    await Promise.all([pet.reload(), consolePage.reload()]);
    await pet.waitForFunction(() => window.__testReads > 0);
    await expect(guide(pet)).toHaveCount(0);
    await expect(invite).toHaveCount(0);
    await consolePage.setViewportSize({ width: 880, height: 720 });
    await qqSettingsNav(consolePage).click();
    await expect(client).toHaveAttribute('data-value', 'existing');
    await expect(address).toHaveValue(existingUrl);
    await button(card, '停止本机接入').click();
    await expect(phase).toHaveText('未运行');
    assert.deepEqual(world.targetsStopped, [
      { hostId: 'host-1', bootId: 'boot-2' },
      { hostId: 'host-1', bootId: 'boot-3' },
    ]);
    assert.deepEqual(world.openedUrls, [napcatUrl, existingUrl]);
    assert.equal(world.starts, 3);
    assert.equal(world.host.settings.accountId, '67890');
    assert.deepEqual(world.records, []);
  });

  await step('启用插件后自动加入设置侧栏，气泡只显示已贡献给气泡的项', async () => {
    await expect(sampleNav).toHaveCount(0);
    await expect(button(pet, '插件设置')).toHaveCount(0);
    world.plugins = [
      ...world.plugins,
      consolePlugin(sampleSettings.owner, sampleSettings.title, 'user'),
    ];
    world.sections = [sampleSettings, consoleOnlySettings];
    await notifyPluginSettings();
    await expect(qqSettingsNav(consolePage)).toBeVisible();
    await expect(button(consolePage, consoleOnlySettings.title)).toBeVisible();
    await sampleNav.click();
    await expect(consoleGreeting).toHaveValue('初始问候');
    await expect(composerPluginActions).toHaveCount(0);
    await openSampleInPet();
    await button(pluginPanel, '返回插件列表').click();
    await expect(button(pluginPanel, consoleOnlySettings.title)).toHaveCount(0);
    await button(pluginPanel, sampleSettings.title).click();
    await expect(petGreeting).toHaveValue('初始问候');
    await expect(composer).toHaveCount(0);
  });

  await step('气泡提交同一配置，晚到的设置窗口读取不能覆盖新版本', async () => {
    const delayed = Promise.withResolvers();
    let held = false;
    const replies = await consolePage.evaluate(() => window.__configReadReplies);
    world.beforeConfigReply = (page) => {
      if (page !== 'console' || held) return;
      held = true;
      return delayed.promise;
    };
    try {
      await notifyPluginSettings();
      await expect.poll(() => held).toBe(true);
      await petGreeting.fill('气泡先保存');
      await pluginPanel.getByTestId('config-save').click();
      await expect(consoleGreeting).toHaveValue('气泡先保存');
      await expect(pluginPanel.getByRole('status')).toContainText('已保存。');
      assert.deepEqual(world.configWrites.at(-1), {
        owner: sampleSettings.owner,
        expectedRevision: 0,
        data: { greeting: '气泡先保存' },
      });
    } finally {
      world.beforeConfigReply = null;
      delayed.resolve();
    }
    await consolePage.waitForFunction((count) => window.__configReadReplies >= count + 2, replies);
    await expect(consoleGreeting).toHaveValue('气泡先保存');
  });

  await step('返回插件列表后保留气泡草稿，跨窗通知保留草稿和保存回执', async () => {
    await petGreeting.fill('气泡未保存的输入');
    await button(pluginPanel, '返回插件列表').click();
    const reply = Promise.withResolvers();
    world.beforeConfigSaveReply = () => reply.promise;
    try {
      await consoleGreeting.fill('改自设置窗口');
      await consolePage.getByTestId('config-save').click();
      await expect(consolePage.getByTestId('config-save')).toHaveText('保存中…');
      await button(pluginPanel, sampleSettings.title).click();
      await expect(pluginPanel.getByRole('alert')).toContainText('你的编辑仍保留在这里');
      await expect(petGreeting).toHaveValue('气泡未保存的输入');
      await expect(pluginPanel.getByTestId('config-save')).toBeDisabled();
      assert.deepEqual(world.configWrites.at(-1), {
        owner: sampleSettings.owner,
        expectedRevision: 1,
        data: { greeting: '改自设置窗口' },
      });
    } finally {
      world.beforeConfigSaveReply = null;
      reply.resolve();
    }
    await expect(consolePage.getByText('已保存。生效方式：立即。')).toBeVisible();
    await expect(consolePage.getByTestId('config-save')).toBeEnabled();
    await button(pluginPanel, '放弃草稿并重新读取').click();
    await expect(petGreeting).toHaveValue('改自设置窗口');
    await expect(pluginPanel.getByRole('alert')).toHaveCount(0);
  });

  await step('保存遇到尚未广播的更新时使用旧修订并保留草稿', async () => {
    world.config = { ...world.config, revision: 3, data: { greeting: '另一处已保存' } };
    await petGreeting.fill('保留这段输入');
    await pluginPanel.getByTestId('config-save').click();
    await expect(pluginPanel.getByRole('alert')).toContainText('你的编辑仍保留在这里');
    await expect(petGreeting).toHaveValue('保留这段输入');
    assert.equal(world.configWrites.at(-1).expectedRevision, 2);
    assert.deepEqual(world.config.data, { greeting: '另一处已保存' });
  });

  await step('从 QQ 接入分组停用插件，两处入口撤回且旧列表不能恢复它们', async () => {
    const oldList = Promise.withResolvers();
    const captured = new Set();
    const listReplies = await Promise.all(
      pages.map((page) => page.evaluate(() => window.__pluginListReplies)),
    );
    world.beforeListReply = (page) => {
      captured.add(page);
      return oldList.promise;
    };
    try {
      await notifyPluginSettings();
      await expect.poll(() => captured.size).toBe(2);
      world.beforeListReply = null;
      await consolePage.getByTestId('nav-plugins').click();
      await expect(qqModule.getByRole('heading', { name: 'QQ 接入', exact: true })).toBeVisible();
      await expect(qqToggle).toBeChecked();
      await qqToggle.click();
      const confirm = consolePage.getByRole('dialog', { name: `停用 ${QQ_PLUGIN_NAME}？` });
      await expect(confirm).toBeVisible();
      world.sections = world.sections.filter((section) => section !== sampleSettings);
      await confirm.getByTestId('plugin-action-confirm').click();
      await expect(qqToggle).not.toBeChecked();
      await expect(pluginPanel).toHaveCount(0);
      await expect(sampleNav).toHaveCount(0);
      await expect(qqSettingsNav(consolePage)).toHaveCount(0);
      await expect(invite).toHaveCount(0);
      await expect(composerPluginActions).toHaveCount(0);
    } finally {
      world.beforeListReply = null;
      oldList.resolve();
    }
    await Promise.all(
      pages.map((page, index) =>
        page.waitForFunction(
          (count) => window.__pluginListReplies >= count + 2,
          listReplies[index],
        ),
      ),
    );
    await expect(sampleNav).toHaveCount(0);
    await expect(qqSettingsNav(consolePage)).toHaveCount(0);
    await consolePage.evaluate(() => window.__navigateSettings({ view: 'qq' }));
    await expect(consolePage.getByTestId('nav-plugins')).toHaveAttribute('aria-current', 'page');
    await expect(card).toHaveCount(0);
  });

  await step('重新启用后读取真实记录，无旧代际草稿', async () => {
    const sample = { ...sampleSettings, owner: { ...sampleSettings.owner, generation: 2 } };
    world.sections = [sample, consoleOnlySettings];
    world.plugins = world.plugins.map((plugin) =>
      sameOwner(plugin.owner, sampleSettings.owner) ? { ...plugin, owner: sample.owner } : plugin,
    );
    const replies = await pet.evaluate(() => window.__pluginListReplies);
    await qqToggle.click();
    await expect(qqToggle).toBeChecked();
    await expect(qqSettingsNav(consolePage)).toBeVisible();
    await pet.waitForFunction((count) => window.__pluginListReplies > count, replies);
    await expect(invite).toHaveCount(0);
    await expect(composerPluginActions).toHaveCount(0);
    await sampleNav.click();
    await expect(consoleGreeting).toHaveValue('另一处已保存');
    await openSampleInPet();
    await expect(petGreeting).toHaveValue('另一处已保存');
    await qqSettingsNav(consolePage).click();
    await expect(client).toHaveAttribute('data-value', 'existing');
    await expect(address).toHaveValue(existingUrl);
    assert.equal(world.host.settings.accountId, '67890');
  });

  await step('缺失贡献桥时两个窗口不显示插件入口', async () => {
    const plainPet = await context.newPage();
    const plainConsole = await context.newPage();
    try {
      await Promise.all([
        installStubs(plainPet, 'pet', { hasPluginSettings: false }),
        installStubs(plainConsole, 'console', { hasPluginSettings: false }),
      ]);
      await Promise.all([plainPet.goto(`${origin}/pet/`), plainConsole.goto(`${origin}/`)]);
      await plainPet.getByTestId('pet-avatar').press('Enter');
      await expect(plainPet.getByTestId('pet-composer-input')).toBeFocused();
      await expect(button(plainPet, qqInvitation.actionLabel)).toHaveCount(0);
      await plainPet.getByTestId('pet-avatar').press('Shift+F10');
      await expect(button(plainPet.getByTestId('pet-menu'), '插件设置')).toHaveCount(0);
      await expect(qqSettingsNav(plainConsole)).toHaveCount(0);
      await expect(button(plainConsole, sampleSettings.title)).toHaveCount(0);
      assert.equal(await plainPet.evaluate(() => window.__testReads), 0);
    } finally {
      await Promise.all([plainPet.close(), plainConsole.close()]);
    }
  });

  await step('停用插件设置界面后，QQ 插件行仍能读取账号和保存同一份地址', async () => {
    await button(card, '启动本机接入').click();
    await expect(phase).toHaveText('运行中');
    const { bootId } = world.host;
    await expect(pluginPanel).toBeVisible();
    const openPlugins = consolePage.getByTestId('nav-plugins');
    await openPlugins.click();
    const settingsToggle = consolePage.getByRole('switch', { name: `启用 ${SETTINGS_UI_NAME}` });
    await settingsToggle.click();
    await consolePage
      .getByRole('dialog', { name: `停用 ${SETTINGS_UI_NAME}？` })
      .getByTestId('plugin-action-confirm')
      .click();
    await expect(settingsToggle).not.toBeChecked();
    await expect(qqToggle).toBeChecked();
    await expect(petGuide).toHaveCount(0);
    await expect(pluginPanel).toHaveCount(0);
    await expect(invite).toHaveCount(0);
    await expect(composerPluginActions).toHaveCount(0);
    await expect(qqSettingsNav(consolePage)).toHaveCount(0);
    await expect(sampleNav).toHaveCount(0);
    await consolePage.evaluate(() => window.__navigateSettings({ view: 'qq' }));
    await expect(openPlugins).toHaveAttribute('aria-current', 'page');
    await expect(card).toHaveCount(0);

    await openQQ.click();
    await expect(client).toHaveAttribute('data-value', 'existing');
    await expect(manualAccount).toHaveValue('67890');
    await expect(address).toHaveValue(existingUrl);
    await address.fill(managerUrl);
    await saveAddress.click();
    await expect.poll(() => world.managementUrls.existing).toBe(managerUrl);
    await expect(saveAddress).toBeDisabled();
    assert.equal(world.host.bootId, bootId);
    await button(consolePage, '返回插件列表').click();
    await expect(openQQ).toBeVisible();
    await expect(card).toHaveCount(0);

    const openSample = consolePage.getByTestId(`plugin-open-${sampleSettings.owner.pluginId}`);
    await openSample.click();
    await expect(consoleGreeting).toHaveValue('另一处已保存');
    await consoleGreeting.fill('由插件管理器保存');
    await consolePage.getByTestId('config-save').click();
    await expect(consolePage.getByText('已保存。生效方式：立即。')).toBeVisible();
    assert.deepEqual(world.config.data, { greeting: '由插件管理器保存' });
    await button(consolePage, '返回扩展列表').click();
    await expect(openSample).toBeVisible();
  });

  await step('QQ 实例换代后自动退出详情，晚到的旧快照和设置读回不能恢复入口', async () => {
    const previousKey = await qqRow.getAttribute('data-owner-key');
    await openQQ.click();
    await expect(address).toHaveValue(managerUrl);
    await address.fill('http://127.0.0.1:3210/unsaved');
    const delayed = Promise.withResolvers();
    const staleReads = new Set();
    const replies = await consolePage.evaluate(() => [
      window.__snapshotReplies,
      window.__setupReplies,
    ]);
    world.beforeSnapshotReply = () => {
      staleReads.add('snapshot');
      return delayed.promise;
    };
    world.beforeConsoleSetupReply = () => {
      staleReads.add('setup');
      return delayed.promise;
    };
    try {
      await notifyPluginSettings();
      notify();
      await expect.poll(() => staleReads.size).toBe(2);
      world.beforeSnapshotReply = null;
      world.beforeConsoleSetupReply = null;
      const qq = activePlugin(qqSettings.owner.pluginId);
      world.plugins = world.plugins.map((plugin) =>
        plugin === qq
          ? { ...plugin, owner: { ...plugin.owner, generation: plugin.owner.generation + 1 } }
          : plugin,
      );
      await notifyPluginSettings();
      await expect(card).toHaveCount(0);
      await expect(openQQ).toBeVisible();
      await expect(qqRow).not.toHaveAttribute('data-owner-key', previousKey);
    } finally {
      world.beforeSnapshotReply = null;
      world.beforeConsoleSetupReply = null;
      delayed.resolve();
    }
    await consolePage.waitForFunction(
      ([snapshot, setup]) =>
        window.__snapshotReplies >= snapshot + 2 && window.__setupReplies > setup,
      replies,
    );
    await expect(card).toHaveCount(0);
    await expect(qqRow).not.toHaveAttribute('data-owner-key', previousKey);
    await openQQ.click();
    await expect(address).toHaveValue(managerUrl);
    await expect(manualAccount).toHaveValue('67890');
  });

  await step('宿主停用或移除 QQ 后，详情和对应操作随快照撤回', async () => {
    const qqId = qqSettings.owner.pluginId;
    assert.equal(
      (await runPluginAction({ owner: activePlugin(qqId).owner, action: 'disable' })).ok,
      true,
    );
    await expect(card).toHaveCount(0);
    await expect(qqToggle).not.toBeChecked();
    await expect(openQQ).toHaveCount(0);
    await qqToggle.click();
    await expect(openQQ).toBeEnabled();
    await expect(card).toHaveCount(0);
    await openQQ.click();
    await expect(address).toHaveValue(managerUrl);
    assert.equal(
      (await runPluginAction({ owner: activePlugin(qqId).owner, action: 'uninstall' })).ok,
      true,
    );
    await expect(card).toHaveCount(0);
    await expect(qqRow).toHaveCount(0);
    await expect(qqSettingsNav(consolePage)).toHaveCount(0);
  });

  await step('兼容气泡出现后，通过当前邀请接续已选客户端', async () => {
    world.plugins.push(consolePlugin({ ...qqSettings.owner, generation: 10 }, QQ_PLUGIN_NAME));
    world.host.settings = { ...world.host.settings, accountId: '' };
    await notifyPluginSettings();
    await expect(qqRow).toBeVisible();
    await expect(invite).toHaveCount(0);

    world.plugins.push(
      consolePlugin(
        { pluginId: REPLACEMENT_BUBBLE, instanceId: 'default', generation: 1 },
        '替换气泡',
        'user',
      ),
    );
    await notifyPluginSettings();
    await openQqInvitation();
    await expect(petGuide).toContainText('已有 OneBot 客户端');
    await expect(account).toHaveValue('');
    await expect(qqSettingsNav(consolePage)).toHaveCount(0);
  });
} catch {
  // 失败已记录；上面的步骤依赖前一步的界面，继续跑只会产生噪声。
}

if (pageErrors.length > 0) {
  failures.push({ name: '浏览器页面没有未捕获异常', cause: new Error(pageErrors.join('\n')) });
  console.error(`  FAIL 浏览器页面没有未捕获异常: ${pageErrors[0]}`);
}
await browser.close();
server.close();

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log('\nqq onboarding browser checks passed');
