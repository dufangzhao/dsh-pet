import type * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { lstat, mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type * as timers from 'node:timers/promises';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  delay: vi.fn(),
  openPrivateDirectory: vi.fn(),
  readRendezvousSnapshot: vi.fn(),
  attachLocalManagement: vi.fn(),
  RefusedError: class LocalManagementConnectionRefused extends Error {},
}));

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof childProcess>()),
  spawn: mocks.spawn,
}));
vi.mock('node:timers/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof timers>()),
  setTimeout: mocks.delay,
}));
vi.mock('../../../../packages/local-host/src/rendezvous.js', () => ({
  openPrivateDirectory: mocks.openPrivateDirectory,
  readRendezvousSnapshot: mocks.readRendezvousSnapshot,
}));
vi.mock('../../../../packages/local-host/src/management.js', () => ({
  attachLocalManagement: mocks.attachLocalManagement,
  LocalManagementConnectionRefused: mocks.RefusedError,
}));

import { startOrAttachLocalHost } from './client.js';

beforeEach(() => {
  vi.resetAllMocks();
});

it('replaces only a positively refused rendezvous and authenticates its replacement', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'local-host-stale-rendezvous-'));
  const managementPath = path.join(root, 'management');
  const rendezvousPath = path.join(managementPath, 'rendezvous.json');
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  await mkdir(managementPath);
  await writeFile(rendezvousPath, 'old rendezvous');
  const oldRecord = { packageVersion: '1.2.3', bootId: 'old' };
  const nextRecord = { packageVersion: '1.2.3', bootId: 'new' };
  let replaced = false;
  const client = { close: vi.fn() };
  const executablePath = await realpath(process.execPath);
  const fileIdentity = async () => {
    const info = await lstat(rendezvousPath);
    return {
      dev: info.dev,
      ino: info.ino,
      size: info.size,
      mtimeMs: info.mtimeMs,
      ctimeMs: info.ctimeMs,
    };
  };
  try {
    mocks.openPrivateDirectory.mockImplementation(async (directory: string) => ({
      path: directory,
    }));
    mocks.readRendezvousSnapshot.mockImplementation(async () => ({
      value: replaced ? nextRecord : oldRecord,
      file: await fileIdentity(),
    }));
    const beforeStart = vi.fn(async () => {
      expect(mocks.readRendezvousSnapshot).toHaveBeenCalledOnce();
      expect(mocks.spawn).not.toHaveBeenCalled();
    });
    const attach = mocks.attachLocalManagement.mockRejectedValueOnce(
      new mocks.RefusedError('refused'),
    );
    if (process.platform !== 'win32')
      attach.mockRejectedValueOnce(new mocks.RefusedError('refused'));
    attach.mockResolvedValue(client);
    mocks.spawn.mockImplementation(() => {
      queueMicrotask(() => child.emit('spawn'));
      return child;
    });
    mocks.delay.mockImplementationOnce(async () => {
      replaced = true;
      await writeFile(rendezvousPath, 'new rendezvous record with a new identity');
    });

    const connected = await startOrAttachLocalHost({
      profileDirectory: root,
      packageVersion: '1.2.3',
      launch: { executablePath, entryPath: executablePath },
      beforeStart,
    });
    expect(connected).toBe(client);
    expect(beforeStart).toHaveBeenCalledOnce();
    expect(mocks.spawn).toHaveBeenCalledOnce();
    const replacementAttempt = process.platform === 'win32' ? 2 : 3;
    expect(mocks.readRendezvousSnapshot).toHaveBeenCalledTimes(replacementAttempt);
    expect(mocks.attachLocalManagement).toHaveBeenNthCalledWith(
      1,
      oldRecord,
      expect.any(AbortSignal),
    );
    if (replacementAttempt === 3) {
      expect(mocks.attachLocalManagement).toHaveBeenNthCalledWith(
        2,
        oldRecord,
        expect.any(AbortSignal),
      );
    }
    expect(mocks.attachLocalManagement).toHaveBeenNthCalledWith(
      replacementAttempt,
      nextRecord,
      expect.any(AbortSignal),
    );
  } finally {
    child.emit('exit', 0, null);
    await rm(root, { recursive: true, force: true });
  }
});

it('does not replace a rendezvous when the initial connection failure is not a refusal', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'local-host-auth-failure-'));
  const managementPath = path.join(root, 'management');
  const rendezvousPath = path.join(managementPath, 'rendezvous.json');
  await mkdir(managementPath);
  await writeFile(rendezvousPath, 'existing rendezvous');
  const executablePath = await realpath(process.execPath);
  try {
    mocks.openPrivateDirectory.mockImplementation(async (directory: string) => ({
      path: directory,
    }));
    mocks.readRendezvousSnapshot.mockResolvedValue({
      value: { packageVersion: '1.2.3' },
      file: await lstat(rendezvousPath),
    });
    mocks.attachLocalManagement.mockRejectedValue(new Error('management unavailable'));

    await expect(
      startOrAttachLocalHost({
        profileDirectory: root,
        packageVersion: '1.2.3',
        launch: { executablePath, entryPath: executablePath },
      }),
    ).rejects.toThrow('management unavailable');
    expect(mocks.spawn).not.toHaveBeenCalled();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('does not run the before-spawn hook when an existing host is attachable', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'local-host-existing-rendezvous-'));
  const managementPath = path.join(root, 'management');
  const rendezvousPath = path.join(managementPath, 'rendezvous.json');
  const executablePath = await realpath(process.execPath);
  const client = { close: vi.fn() };
  const beforeStart = vi.fn(async () => {});
  await mkdir(managementPath);
  await writeFile(rendezvousPath, 'existing rendezvous');
  try {
    mocks.openPrivateDirectory.mockImplementation(async (directory: string) => ({
      path: directory,
    }));
    mocks.readRendezvousSnapshot.mockResolvedValue({
      value: { packageVersion: '1.2.3' },
      file: await lstat(rendezvousPath),
    });
    mocks.attachLocalManagement.mockResolvedValue(client);

    const connected = await startOrAttachLocalHost({
      profileDirectory: root,
      packageVersion: '1.2.3',
      launch: { executablePath, entryPath: executablePath },
      beforeStart,
    });
    expect(connected).toBe(client);
    expect(beforeStart).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.skipIf(process.platform !== 'win32')(
  'does not repeat native ACL discovery while the rendezvous file is absent',
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'local-host-startup-probe-'));
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    try {
      const managementPath = path.join(root, 'management');
      await mkdir(managementPath);
      const executablePath = await realpath(process.execPath);
      const record = { packageVersion: '1.2.3' };
      const client = { close: vi.fn() };
      mocks.openPrivateDirectory.mockImplementation(async (directory: string) => ({
        path: directory,
      }));
      mocks.readRendezvousSnapshot.mockResolvedValueOnce(null).mockImplementation(async () => ({
        value: record,
        file: await lstat(path.join(managementPath, 'rendezvous.json')),
      }));
      mocks.attachLocalManagement.mockResolvedValue(client);
      mocks.spawn.mockImplementation(() => {
        queueMicrotask(() => child.emit('spawn'));
        return child;
      });
      mocks.delay
        .mockImplementationOnce(async () => {
          expect(mocks.readRendezvousSnapshot).toHaveBeenCalledTimes(1); // Initial discovery only.
          expect(mocks.attachLocalManagement).not.toHaveBeenCalled();
          await writeFile(path.join(managementPath, 'rendezvous.json'), 'test marker');
        })
        .mockRejectedValue(new Error('Discovery did not see the published marker'));

      const connected = await startOrAttachLocalHost({
        profileDirectory: root,
        packageVersion: record.packageVersion,
        launch: { executablePath, entryPath: executablePath },
      });
      expect(connected).toBe(client);
      expect(mocks.readRendezvousSnapshot).toHaveBeenCalledTimes(2);
      expect(mocks.attachLocalManagement).toHaveBeenCalledExactlyOnceWith(
        record,
        expect.any(AbortSignal),
      );
    } finally {
      child.emit('exit', 0, null);
      await rm(root, { recursive: true, force: true });
    }
  },
);
