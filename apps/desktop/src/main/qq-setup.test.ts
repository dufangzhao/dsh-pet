import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { makeError, QQ_SETUP_IPC, type DesktopLocalHostState, type Result } from '@pet/contracts';
import { FileConfigStore, MemoryConfigStore } from '@pet/host-kernel';
import { createQQSetupBridge } from '../preload/companion-bridge.js';
import { hasOneBotSource } from '../local-host/source-package.js';
import { QQSetupController } from './qq-setup.js';
import { handleQQSetupRequest } from './qq-setup-request.js';

const stopped = { phase: 'stopped', revision: 0, view: null, error: null } as const;
const host = () => ({
  getState: vi.fn(async (): Promise<Result<DesktopLocalHostState>> => ({
    ok: true,
    value: stopped,
  })),
  start: vi.fn(async (): Promise<Result<never>> => ({ ok: false, error: makeError('not-ready') })),
  saveSource: vi.fn(async (): Promise<Result<never>> => ({
    ok: false,
    error: makeError('not-ready'),
  })),
});
const frame = (name: 'pet' | 'console') => ({
  senderId: name === 'pet' ? 7 : 8,
  expectedId: name === 'pet' ? 7 : 8,
  mainFrame: true,
  frameUrl: `file:///${name}/index.html`,
  expectedUrl: `file:///${name}/index.html`,
});
function bridge(name: 'pet' | 'console', controller: QQSetupController) {
  return createQQSetupBridge(
    async (channel, ...args) => {
      const action = (['getState', 'prepare', 'updateProgress', 'saveAccount'] as const).find(
        (key) => QQ_SETUP_IPC[key] === channel,
      );
      if (!action) throw new Error('Unexpected setup channel');
      return handleQQSetupRequest(frame(name), action, args, controller);
    },
    () => () => {},
  );
}

it('offers the installed source on fresh profiles and preserves existing profiles when the host is stopped', async () => {
  const local = host();
  const installed = await hasOneBotSource();
  expect(installed).toBe(process.arch === 'x64' && ['linux', 'win32'].includes(process.platform));
  let fresh = true;
  for (const packageInstalled of [false, true]) {
    const controller = new QQSetupController({
      host: local,
      store: new MemoryConfigStore(),
      packageInstalled,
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

it('persists one choice and deferral for both trusted frames and a restarted Main', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'pet-qq-setup-')));
  const local = host();
  const changed = vi.fn();
  const open = () =>
    new QQSetupController({
      store: new FileConfigStore(root),
      host: local,
      packageInstalled: true,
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

it('accepts only fixed requests from the exact Main-owned frame', async () => {
  const actions = {
    getState: vi.fn(),
    prepare: vi.fn(),
    updateProgress: vi.fn(),
    saveAccount: vi.fn(),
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
  for (const [action, args] of [
    ['getState', [{}]],
    ['prepare', [{ expectedRevision: 0, client: 'napcat' }]],
    ['updateProgress', [{ selection: 'unlisted', deferred: false, expectedRevision: 0 }]],
  ] as const)
    expect(await handleQQSetupRequest(source, action, args, actions)).toMatchObject({
      error: { code: 'invalid-input' },
    });
  for (const action of Object.values(actions)) expect(action).not.toHaveBeenCalled();
});
