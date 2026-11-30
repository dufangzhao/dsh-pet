import { describe, expect, it, vi } from 'vitest';
import { DESKTOP_AVATAR_IPC } from '@pet/contracts';
import { createDesktopAvatarBridge } from './avatar-bridge.js';

describe('desktop avatar preload', () => {
  it('freezes a fixed bridge, forwards only allowed arities, and unsubscribes', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true, value: null });
    const unsubscribe = vi.fn();
    const listen = vi.fn().mockReturnValue(unsubscribe);
    const bridge = createDesktopAvatarBridge(invoke, listen);
    expect(Object.isFrozen(bridge)).toBe(true);
    expect(Object.keys(bridge).sort()).toEqual([
      'importFolder',
      'importZip',
      'list',
      'onChanged',
      'openFolder',
      'readRig',
      'refresh',
      'remove',
      'version',
    ]);
    await bridge.list();
    await bridge.remove('selected');
    expect(invoke.mock.calls).toEqual([
      [DESKTOP_AVATAR_IPC.list],
      [DESKTOP_AVATAR_IPC.remove, 'selected'],
    ]);
    const importWithPath = bridge.importZip as (
      path: string,
    ) => ReturnType<typeof bridge.importZip>;
    await expect(importWithPath('C:/ignored.zip')).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    expect(invoke).toHaveBeenCalledTimes(2);
    const callback = vi.fn();
    bridge.onChanged(callback)();
    expect(listen).toHaveBeenCalledWith(callback);
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('forwards a single pack ID and returns the binary result', async () => {
    const bytes = new Uint8Array([0x4f, 0x42, 0x4e, 0x42, 1, 0]);
    const invoke = vi.fn().mockResolvedValue({ ok: true, value: bytes });
    const bridge = createDesktopAvatarBridge(invoke, vi.fn());
    await expect(bridge.readRig('puppet')).resolves.toEqual({ ok: true, value: bytes });
    const readWithPath = bridge.readRig as (
      id: string,
      path: string,
    ) => ReturnType<typeof bridge.readRig>;
    await expect(readWithPath('puppet', 'pet.obonb')).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    expect(invoke).toHaveBeenCalledExactlyOnceWith(DESKTOP_AVATAR_IPC.readRig, 'puppet');
  });
});
