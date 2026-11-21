import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { makeError, QQ_SETUP_IPC, type DesktopLocalHostState, type Result } from '@pet/contracts';
import { FileConfigStore, MemoryConfigStore } from '@pet/host-kernel';
import { createQQSetupBridge } from '../preload/companion-bridge.js';
import { hasQQSource } from '../local-host/source-package.js';
import { attachLocalHost } from '../local-host/client.js';
import { QQSetupController } from './qq-setup.js';
import { handleQQSetupRequest } from './qq-setup-request.js';

const stopped = { phase: 'stopped', revision: 0, view: null, error: null } as const;
const host = () => ({
  getState: vi.fn(async (): Promise<Result<DesktopLocalHostState>> => ({
    ok: true,
    value: stopped,
  })),
  start: vi.fn(async (): Promise<Result<never>> => ({ ok: false, error: makeError('not-ready') })),
  saveSource: vi.fn(unavailable),
  setSourceCredential: vi.fn(unavailable),
  setSourceEnabled: vi.fn(unavailable),
  reviewSource: vi.fn(unavailable),
  confirmSourceTrust: vi.fn(unavailable),
  setSourcePreset: vi.fn(unavailable),
});
async function unavailable(): Promise<Result<never>> {
  return { ok: false, error: makeError('not-ready') };
}
const frame = (name: 'pet' | 'console') => ({
  role: name,
  senderId: name === 'pet' ? 7 : 8,
  expectedId: name === 'pet' ? 7 : 8,
  mainFrame: true,
  frameUrl: `file:///${name}/index.html`,
  expectedUrl: `file:///${name}/index.html`,
});
function bridge(name: 'pet' | 'console', controller: QQSetupController) {
  return createQQSetupBridge(
    async (channel, ...args) => {
      const action = (
        [
          'getState',
          'prepare',
          'updateProgress',
          'saveAccount',
          'saveManagementUrl',
          'openManagement',
          'reviewOfficial',
          'manageOfficial',
        ] as const
      ).find((key) => QQ_SETUP_IPC[key] === channel);
      if (!action) throw new Error('Unexpected setup channel');
      return handleQQSetupRequest(frame(name), action, args, controller);
    },
    () => () => {},
  );
}

it('offers the installed source on fresh profiles and preserves existing profiles when the host is stopped', async () => {
  const local = host();
  const supported = process.arch === 'x64' && ['linux', 'win32'].includes(process.platform);
  expect(await hasQQSource('onebot-v11')).toBe(supported);
  expect(await hasQQSource('official')).toBe(supported);
  let fresh = true;
  for (const packageInstalled of [false, true]) {
    const controller = new QQSetupController({
      host: local,
      store: new MemoryConfigStore(),
      packageInstalled,
      officialPackageInstalled: false,
      openExternal: vi.fn(),
      freshProfile: () => fresh,
      changed() {},
    });
    expect(await controller.getState()).toMatchObject({
      installed: packageInstalled,
      autoPrompt: packageInstalled,
    });
    if (!packageInstalled)
      await expect(
        controller.updateProgress({ selection: 'napcat', deferred: false, expectedRevision: 0 }),
      ).rejects.toMatchObject({ error: { code: 'not-ready' } });
    fresh = false;
    expect((await controller.getState()).autoPrompt).toBe(false);
    fresh = true;
  }
  expect(local.start).not.toHaveBeenCalled();
  expect(local.saveSource).not.toHaveBeenCalled();
});

it('keeps the first invitation visible through automatic startup and across a cold restart', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'pet-qq-first-invitation-')));
  const profile = path.join(root, 'local-plugin-host');
  const local = host();
  let fresh = true;
  const create = () =>
    new QQSetupController({
      host: local,
      store: new FileConfigStore(root),
      packageInstalled: true,
      officialPackageInstalled: true,
      freshProfile: () => fresh,
      openExternal: vi.fn(),
      changed() {},
    });
  try {
    const controller = create();
    await expect(attachLocalHost(profile, '0.0.0')).rejects.toMatchObject({
      error: { code: 'not-ready' },
    });
    await expect(lstat(profile)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await controller.invitationState()).toMatchObject({ accountConfigured: false });
    await controller.recordFirstInvitation(new AbortController().signal);

    fresh = false;
    local.getState.mockResolvedValue({ ok: true, value: { ...stopped, phase: 'starting' } });
    expect(await controller.getState()).toMatchObject({ hostPhase: 'starting', autoPrompt: true });
    expect(await controller.invitationState()).toMatchObject({ accountConfigured: false });

    local.getState.mockResolvedValue({ ok: true, value: stopped });
    const restarted = create();
    expect(await restarted.getState()).toMatchObject({ progressRevision: 0, autoPrompt: true });
    await restarted.updateProgress({ expectedRevision: 0, selection: null, deferred: true });
    expect(await create().getState()).toMatchObject({ progressRevision: 1, autoPrompt: false });
    expect(local.start).not.toHaveBeenCalled();
  } finally {
    expect(path.dirname(await realpath(root))).toBe(await realpath(tmpdir()));
    await rm(root, { recursive: true });
  }
});

it('persists one choice and deferral for both trusted frames and a restarted Main', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'pet-qq-setup-')));
  const local = host();
  const changed = vi.fn();
  const open = () =>
    new QQSetupController({
      store: new FileConfigStore(root),
      host: local,
      packageInstalled: true,
      officialPackageInstalled: true,
      openExternal: vi.fn(),
      freshProfile: () => true,
      changed,
    });
  try {
    const main = open(),
      pet = bridge('pet', main),
      settings = bridge('console', main);
    const patch = { expectedRevision: 0, selection: 'snowluma', deferred: false } as const;
    expect((await pet.prepare({ expectedRevision: 0 })).ok).toBe(false);
    const first = pet.updateProgress(patch);
    expect(await settings.updateProgress({ ...patch, selection: 'napcat' })).toMatchObject({
      error: { code: 'conflict' },
    });
    expect(await first).toEqual({ ok: true, value: null });
    expect(await settings.getState()).toMatchObject({
      value: { selection: 'snowluma', progressRevision: 1, autoPrompt: false },
    });
    expect(
      await settings.updateProgress({ ...patch, deferred: true, expectedRevision: 1 }),
    ).toEqual({ ok: true, value: null });
    expect(await pet.prepare({ expectedRevision: 2 })).toMatchObject({
      error: { code: 'not-ready' },
    });
    const restarted = bridge('pet', open());
    expect(await restarted.getState()).toMatchObject({
      value: { selection: 'snowluma', deferred: true, progressRevision: 2, autoPrompt: false },
    });
    expect(await restarted.updateProgress(patch)).toMatchObject({ error: { code: 'conflict' } });
    expect(changed).toHaveBeenCalledTimes(2);
    expect(local.start).not.toHaveBeenCalled();
    expect(local.saveSource).not.toHaveBeenCalled();
  } finally {
    expect(path.dirname(await realpath(root))).toBe(await realpath(tmpdir()));
    await rm(root, { recursive: true });
  }
});

it('opens only the saved page of the selected service, including after a version-one profile upgrade', async () => {
  const store = new MemoryConfigStore();
  const identity = { pluginId: 'host.qq-setup', instanceId: 'default' };
  await store.compareAndSet(identity, null, {
    ...identity,
    format: 1,
    schemaVersion: 1,
    revision: 1,
    data: { selection: 'existing', deferred: true },
  });
  const openExternal = vi.fn(async (_url: string) => {});
  const create = () =>
    new QQSetupController({
      store,
      host: host(),
      packageInstalled: true,
      officialPackageInstalled: true,
      freshProfile: () => false,
      openExternal,
      changed() {},
    });
  const main = create(),
    pet = bridge('pet', main),
    settings = bridge('console', main);
  const url = 'http://127.0.0.1:6109/webui/';
  expect(await settings.getState()).toMatchObject({
    value: { selection: 'existing', deferred: true, managementUrl: null },
  });
  expect(await settings.openManagement({ expectedRevision: 1 })).toMatchObject({
    error: { code: 'not-ready' },
  });
  for (const invalidUrl of [
    'file:///ui',
    'https://u:p@host.test/ui',
    url + '?token=x',
    url + '#',
    'http:///ui',
    `${url}a\0b`,
    url + '页'.repeat(240),
  ])
    expect(
      await settings.saveManagementUrl({ expectedRevision: 1, url: invalidUrl }),
    ).toMatchObject({ error: { code: 'invalid-input' } });
  expect((await pet.saveManagementUrl({ expectedRevision: 1, url })).ok).toBe(true);
  expect(await settings.getState()).toMatchObject({ value: { managementUrl: url } });
  expect(await pet.openManagement({ expectedRevision: 1 })).toMatchObject({
    error: { code: 'conflict' },
  });
  expect(openExternal).not.toHaveBeenCalled();
  expect((await pet.openManagement({ expectedRevision: 2 })).ok).toBe(true);
  expect(
    (await pet.updateProgress({ expectedRevision: 2, selection: 'snowluma', deferred: false })).ok,
  ).toBe(true);
  expect(await settings.getState()).toMatchObject({ value: { managementUrl: null } });
  expect(await settings.saveManagementUrl({ expectedRevision: 2, url })).toMatchObject({
    error: { code: 'conflict' },
  });
  expect(await settings.openManagement({ expectedRevision: 3 })).toMatchObject({
    error: { code: 'not-ready' },
  });
  const second = 'https://qq.example.test/settings';
  expect((await settings.saveManagementUrl({ expectedRevision: 3, url: second })).ok).toBe(true);
  expect((await settings.openManagement({ expectedRevision: 4 })).ok).toBe(true);
  expect(
    (await pet.updateProgress({ expectedRevision: 4, selection: 'existing', deferred: false })).ok,
  ).toBe(true);
  const restarted = bridge('console', create());
  expect(await restarted.getState()).toMatchObject({
    value: { managementUrl: url, progressRevision: 5 },
  });
  expect((await restarted.openManagement({ expectedRevision: 5 })).ok).toBe(true);
  openExternal.mockRejectedValueOnce(new Error('no browser'));
  expect(await restarted.openManagement({ expectedRevision: 5 })).toMatchObject({
    error: { code: 'unavailable' },
  });
  expect((await restarted.saveManagementUrl({ expectedRevision: 5, url: null })).ok).toBe(true);
  expect(await restarted.openManagement({ expectedRevision: 6 })).toMatchObject({
    error: { code: 'not-ready' },
  });
  expect(openExternal.mock.calls).toEqual([[url], [second], [url], [url]]);
});

it('accepts only fixed requests from the exact Main-owned frame', async () => {
  const actions = {
    getState: vi.fn(),
    prepare: vi.fn(),
    updateProgress: vi.fn(),
    saveAccount: vi.fn(),
    saveManagementUrl: vi.fn(),
    openManagement: vi.fn(),
    reviewOfficial: vi.fn(),
    manageOfficial: vi.fn(),
  };
  const source = frame('pet'),
    command = {
      hostId: 'host',
      bootId: 'boot',
      expectedConfigRevision: 1,
      expectedProgressRevision: 2,
      accountId: '123',
    };
  for (const sender of [
    { ...source, senderId: 2 },
    { ...source, mainFrame: false },
    { ...source, frameUrl: 'file:///other' },
  ])
    expect(await handleQQSetupRequest(sender, 'saveAccount', [command], actions)).toMatchObject({
      error: { code: 'permission-denied' },
    });
  for (const input of [
    { ...command, path: '/override' },
    { ...command, accountId: 'id' },
    { ...command, bootId: '' },
    { ...command, expectedConfigRevision: -1 },
    { ...command, expectedProgressRevision: 0.5 },
  ])
    expect(await handleQQSetupRequest(source, 'saveAccount', [input], actions)).toMatchObject({
      error: { code: 'invalid-input' },
    });
  const official = {
    hostId: command.hostId,
    bootId: command.bootId,
    expectedProgressRevision: command.expectedProgressRevision,
    expectedConfigRevision: command.expectedConfigRevision,
    expectedCredentialVersion: 'credential-version',
    kind: 'set-secret',
    value: 'synthetic-official-secret',
  };
  expect(
    await handleQQSetupRequest(
      { ...source, mainFrame: false },
      'manageOfficial',
      [official],
      actions,
    ),
  ).toMatchObject({ error: { code: 'permission-denied' } });
  for (const input of [
    { ...official, protocol: 'onebot-v11' },
    { ...official, value: null },
    { ...official, value: 'invalid\nsecret' },
    { ...official, expectedCredentialVersion: '' },
    { ...official, kind: 'unknown' },
  ])
    expect(await handleQQSetupRequest(source, 'manageOfficial', [input], actions)).toMatchObject({
      error: { code: 'invalid-input' },
    });
  for (const [action, args] of [
    ['getState', [{}]],
    ['prepare', [{ expectedRevision: 0, client: 'napcat' }]],
    ['updateProgress', [{ selection: 'unlisted', deferred: false, expectedRevision: 0 }]],
  ] as const)
    expect(await handleQQSetupRequest(source, action, args, actions)).toMatchObject({
      error: { code: 'invalid-input' },
    });
  for (const [action, body] of [
    ['openManagement', { expectedRevision: 0, url: 'https://other.example/' }],
    ['saveManagementUrl', { expectedRevision: 0, url: 123 }],
  ] as const)
    expect(await handleQQSetupRequest(frame('console'), action, [body], actions)).toMatchObject({
      error: { code: 'invalid-input' },
    });
  for (const action of Object.values(actions)) expect(action).not.toHaveBeenCalled();
});
