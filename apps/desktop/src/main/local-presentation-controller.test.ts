import { expect, it } from 'vitest';
import { desktopWindowSnapshot } from './local-presentation-controller.js';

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
