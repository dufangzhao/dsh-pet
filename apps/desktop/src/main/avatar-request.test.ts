import { describe, expect, it, vi } from 'vitest';
import { AvatarRegistry } from './avatar-registry.js';
import { handleAvatarRequest } from './avatar-request.js';
import type { RequestSource } from './ipc-request.js';

const consoleFrame: RequestSource = {
  role: 'console',
  senderId: 1,
  expectedId: 1,
  mainFrame: true,
  frameUrl: 'file:///console/index.html',
  expectedUrl: 'file:///console/index.html',
};

function setup() {
  const registry = new AvatarRegistry('/no-user-avatars', []);
  const select = vi.fn<() => Promise<string | undefined>>().mockResolvedValue('selected');
  const open = vi.fn().mockResolvedValue('');
  const stillTrusted = vi.fn().mockReturnValue(true);
  return { registry, ports: { select, open, stillTrusted } };
}

describe('avatar IPC authority', () => {
  it('permits listing only to a trusted main frame', async () => {
    const { registry, ports } = setup();
    await expect(
      handleAvatarRequest({ ...consoleFrame, role: 'pet' }, 'list', [], registry, ports),
    ).resolves.toEqual({
      ok: true,
      value: registry.list(),
    });
    await expect(
      handleAvatarRequest({ ...consoleFrame, mainFrame: false }, 'list', [], registry, ports),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'permission-denied' },
    });
  });

  it.each(['importFolder', 'importZip', 'remove', 'openFolder'] as const)(
    'rejects %s from Pet before any side effect',
    async (action) => {
      const { registry, ports } = setup();
      await expect(
        handleAvatarRequest({ ...consoleFrame, role: 'pet' }, action, [], registry, ports),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: 'permission-denied' },
      });
      expect(ports.select).not.toHaveBeenCalled();
      expect(ports.open).not.toHaveBeenCalled();
    },
  );

  it('accepts no caller path and rechecks the console frame after the native picker', async () => {
    const { registry, ports } = setup();
    const install = vi.spyOn(registry, 'importZip');
    await expect(
      handleAvatarRequest(consoleFrame, 'importZip', ['C:/avatar.zip'], registry, ports),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    expect(ports.select).not.toHaveBeenCalled();
    ports.stillTrusted.mockReturnValue(false);
    await expect(
      handleAvatarRequest(consoleFrame, 'importZip', [], registry, ports),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'permission-denied' },
    });
    expect(ports.select).toHaveBeenCalledWith('zip');
    expect(install).not.toHaveBeenCalled();
  });

  it('maps native dialog cancellation to cancelled', async () => {
    const { registry, ports } = setup();
    ports.select.mockResolvedValue(undefined);
    await expect(
      handleAvatarRequest(consoleFrame, 'importFolder', [], registry, ports),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'cancelled' },
    });
  });
});
