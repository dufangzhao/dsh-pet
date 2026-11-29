import { expect, it, vi } from 'vitest';
import type { DesktopHost } from './desktop-host.js';
import {
  desktopWindowSnapshot,
  LocalPresentationController,
} from './local-presentation-controller.js';

it('reports the pet window unavailable when it is destroyed during shutdown', () => {
  let destroyed = false;
  const window = {
    isDestroyed: () => destroyed,
    isVisible: () => {
      if (destroyed) throw new TypeError('Object has been destroyed');
      return true;
    },
  };
  expect(desktopWindowSnapshot(window)).toEqual({ available: true, shown: true });
  destroyed = true;
  expect(desktopWindowSnapshot(window)).toEqual({ available: false, shown: false });
});

it('rejects malformed figure IDs before accessing the profile store', async () => {
  const get = vi.fn();
  const host = { manager: { get } } as unknown as DesktopHost;
  const controller = new LocalPresentationController(
    host,
    () => ({ available: true, shown: true }),
    vi.fn(),
    vi.fn(),
  );
  for (const figure of ['../outside', 'Uppercase', '', null, 'a'.repeat(65)]) {
    await expect(controller.save(1, { figure })).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
  }
  expect(get).not.toHaveBeenCalled();
});
