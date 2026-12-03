import { describe, expect, it, vi, beforeEach, afterEach, type Mock } from 'vitest';

import type { PetCursorPoint, PetGazeVector, PetSnapshot, PetState } from '@pet/contracts';

import type { DisplayFacade, ElectronFacade, WindowFacade } from './electron-runtime.js';
import type { GroundedPetPosition } from './pet-geometry.js';
import { groundedPetPosition } from './pet-position.js';
import { createPetWindow, type PetWindowDependencies } from './pet-window.js';

interface MockWindow extends WindowFacade {
  options: Record<string, unknown>;
  bounds: { x: number; y: number; width: number; height: number };
  destroyed: boolean;
  visible: boolean;
  focused: boolean;
  setAlwaysOnTop: Mock<NonNullable<WindowFacade['setAlwaysOnTop']>>;
  setVisibleOnAllWorkspaces: Mock<NonNullable<WindowFacade['setVisibleOnAllWorkspaces']>>;
  moveTop: Mock<() => void>;
  ignoreMouseCalls: Array<{ ignore: boolean; options?: { forward?: boolean } }>;
  listeners: Map<string, Array<(...args: unknown[]) => void>>;
  emit(event: string): void;
  setBoundsCalls: Array<{ x: number; y: number; width: number; height: number }>;
  loadFileCalls: string[];
}

const primary: DisplayFacade = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  scaleFactor: 1,
};

const secondary: DisplayFacade = {
  id: 2,
  bounds: { x: -2560, y: 0, width: 2560, height: 1440 },
  workArea: { x: -2560, y: 0, width: 2560, height: 1400 },
  scaleFactor: 1.5,
};

const secondaryA: DisplayFacade = {
  ...primary,
  id: 2,
  bounds: { ...primary.bounds, x: -1920 },
  workArea: { ...primary.workArea, x: -1920 },
};

const secondaryB: DisplayFacade = {
  ...primary,
  id: 3,
  bounds: { ...primary.bounds, x: -3840 },
  workArea: { ...primary.workArea, x: -3840 },
};

function createHarness(
  overrides: {
    displays?: DisplayFacade[];
    cursor?: { x: number; y: number };
    loadFile?: () => Promise<void>;
  } = {},
) {
  const windows: MockWindow[] = [];
  const displays = overrides.displays ?? [primary];
  let cursor = overrides.cursor ?? { x: 0, y: 0 };

  class BrowserWindowMock implements MockWindow {
    options: Record<string, unknown>;
    bounds = { x: 0, y: 0, width: 0, height: 0 };
    destroyed = false;
    visible = false;
    focused = false;
    setAlwaysOnTop: MockWindow['setAlwaysOnTop'] = vi.fn();
    setVisibleOnAllWorkspaces: MockWindow['setVisibleOnAllWorkspaces'] = vi.fn();
    moveTop = vi.fn<() => void>();
    ignoreMouseCalls: Array<{ ignore: boolean; options?: { forward?: boolean } }> = [];
    listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    setBoundsCalls: Array<{ x: number; y: number; width: number; height: number }> = [];
    loadFileCalls: string[] = [];

    constructor(options: Record<string, unknown>) {
      this.options = options;
      const x = typeof options['x'] === 'number' ? options['x'] : 0;
      const y = typeof options['y'] === 'number' ? options['y'] : 0;
      const width = typeof options['width'] === 'number' ? options['width'] : 0;
      const height = typeof options['height'] === 'number' ? options['height'] : 0;
      this.bounds = { x, y, width, height };
      windows.push(this);
    }

    setBounds(next: { x: number; y: number; width: number; height: number }): void {
      this.bounds = { ...next };
      this.setBoundsCalls.push({ ...next });
    }
    getBounds() {
      return { ...this.bounds };
    }
    setPosition(x: number, y: number): void {
      this.bounds = { ...this.bounds, x, y };
    }
    setIgnoreMouseEvents(ignore: boolean, options?: { forward?: boolean }): void {
      this.ignoreMouseCalls.push(options === undefined ? { ignore } : { ignore, options });
    }
    isDestroyed(): boolean {
      return this.destroyed;
    }
    isVisible(): boolean {
      return this.visible;
    }
    isFocused(): boolean {
      return this.focused;
    }
    showInactive(): void {
      this.visible = true;
      this.emit('show');
    }
    destroy(): void {
      this.destroyed = true;
      this.emit('closed');
    }
    on(event: string, listener: (...args: unknown[]) => void): this {
      const list = this.listeners.get(event) ?? [];
      list.push(listener);
      this.listeners.set(event, list);
      return this;
    }
    once(event: string, listener: (...args: unknown[]) => void): this {
      return this.on(event, listener);
    }
    loadFile(filePath: string): Promise<void> {
      this.loadFileCalls.push(filePath);
      return overrides.loadFile ? overrides.loadFile() : Promise.resolve();
    }
    emit(event: string): void {
      if (event === 'hide') this.visible = false;
      for (const listener of this.listeners.get(event) ?? []) listener();
    }
  }

  const displayListeners = new Map<string, Array<() => void>>();
  const screenMock = {
    getPrimaryDisplay: () => primary,
    getAllDisplays: () => displays,
    getCursorScreenPoint: () => cursor,
    on(event: string, listener: () => void): void {
      const list = displayListeners.get(event) ?? [];
      list.push(listener);
      displayListeners.set(event, list);
    },
    off(event: string, listener: () => void): void {
      const list = (displayListeners.get(event) ?? []).filter((item) => item !== listener);
      displayListeners.set(event, list);
    },
  };
  const electron: ElectronFacade = {
    screen: screenMock as unknown as ElectronFacade['screen'],
    BrowserWindow: BrowserWindowMock as unknown as ElectronFacade['BrowserWindow'],
  };

  return {
    electron,
    windows,
    moveCursor(next: { x: number; y: number }): void {
      cursor = next;
    },
    emitDisplayEvent(event: string): void {
      for (const listener of displayListeners.get(event) ?? []) listener();
    },
    displayListenerCount(event: string): number {
      return (displayListeners.get(event) ?? []).length;
    },
    get cursor() {
      return cursor;
    },
  };
}

const baseOptions = {
  preloadPath: 'C:/build/preload/pet.mjs',
  rendererPath: 'C:/build/renderer/pet/index.html',
  onSnapshot: (): void => {},
};

describe('pet window locomotion', () => {
  beforeEach(() =>
    vi.useFakeTimers({
      toFake: ['setInterval', 'setTimeout', 'clearInterval', 'clearTimeout', 'performance'],
    }),
  );
  afterEach(() => vi.useRealTimers());

  function motionHarness(savedX: number) {
    const h = createHarness();
    const onSnapshot = vi.fn<(snapshot: PetSnapshot) => void>();
    const onGroundedPosition = vi.fn<(position: GroundedPetPosition) => void>();
    const controller = createPetWindow(
      { ...baseOptions, onSnapshot, onGroundedPosition },
      { electron: h.electron, savedPosition: { x: savedX }, footInsetDip: 9 },
    );
    const window = h.windows[0]!;
    window.emit('ready-to-show');
    return { ...h, controller, window, onSnapshot, onGroundedPosition };
  }

  it('resets gaze for walking, dragging and falling, then resumes at rest', () => {
    const h = createHarness({ cursor: { x: 0, y: 0 } });
    const onGaze = vi.fn<(gaze: PetGazeVector | null) => void>();
    const controller = createPetWindow({ ...baseOptions, onGaze }, { electron: h.electron });
    const window = h.windows[0]!;
    window.emit('ready-to-show');
    vi.advanceTimersByTime(33);
    expect(onGaze.mock.calls).toEqual([[{ x: -1, y: 1 }]]);

    controller.walkTo('left');
    expect(controller.getSnapshot().locomotion).toBe('walking');
    vi.advanceTimersByTime(160);
    expect(onGaze.mock.calls).toEqual([[{ x: -1, y: 1 }], [null]]);
    controller.stopWalk();
    vi.advanceTimersByTime(33);
    expect(onGaze).toHaveBeenLastCalledWith({ x: -1, y: 1 });

    controller.beginDrag();
    h.moveCursor({ x: 0, y: -180 });
    vi.advanceTimersByTime(48);
    expect(onGaze).toHaveBeenLastCalledWith(null);
    controller.endDrag();
    expect(controller.getSnapshot().locomotion).toBe('falling');
    vi.advanceTimersByTime(160);
    expect(onGaze).toHaveBeenCalledTimes(4);
    vi.advanceTimersByTime(1000);
    expect(controller.getSnapshot().locomotion).toBe('still');
    expect(onGaze).toHaveBeenCalledTimes(5);
    expect(onGaze).toHaveBeenLastCalledWith({ x: -1, y: 1 });
    controller.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('restores X and reports the grounded position after a walk along the new inset', () => {
    const { controller, window, onGroundedPosition } = motionHarness(200);
    expect(window.getBounds()).toEqual({ x: 200, y: 509, width: 420, height: 540 });
    expect(onGroundedPosition).toHaveBeenCalledExactlyOnceWith({ x: 200, displayId: 1 });
    controller.setGroundInset(20);
    expect(window.getBounds()).toMatchObject({ x: 200, y: 520 });
    controller.walkTo('left', 500);
    vi.advanceTimersByTime(160);
    expect(controller.getSnapshot().locomotion).toBe('walking');
    expect(groundedPetPosition(controller.getSnapshot())).toEqual({ x: 120, displayId: 1 });
    expect(onGroundedPosition).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(500);
    expect(window.getBounds()).toMatchObject({ x: 0, y: 520 });
    expect(onGroundedPosition.mock.lastCall).toEqual([{ x: 0, displayId: 1 }]);
    controller.dispose();
  });

  it('throws upward on release, accelerates downward and publishes the landing immediately', () => {
    const { controller, window, moveCursor, onSnapshot, onGroundedPosition } = motionHarness(300);
    controller.beginDrag();
    moveCursor({ x: 32, y: -180 });
    vi.advanceTimersByTime(16);
    const released = window.getBounds();
    controller.endDrag();
    expect(controller.getSnapshot()).toMatchObject({
      locomotion: 'falling',
      dragging: false,
      velocityY: -420,
    });
    controller.walkTo('left');
    vi.advanceTimersByTime(16);
    expect(window.getBounds().x).toBeGreaterThan(released.x);
    expect(window.getBounds().y).toBeLessThan(released.y);
    vi.advanceTimersByTime(320);
    expect(controller.getSnapshot().velocityY).toBeGreaterThan(0);
    expect(onGroundedPosition).toHaveBeenCalledTimes(1);
    expect(groundedPetPosition(controller.getSnapshot())).toBeNull();

    vi.advanceTimersByTime(500);
    const landed = window.getBounds();
    expect(landed.y).toBe(509);
    expect(onSnapshot.mock.lastCall?.[0]).toMatchObject({
      locomotion: 'still',
      velocityX: 0,
      velocityY: 0,
      bounds: landed,
    });
    expect(onGroundedPosition.mock.lastCall).toEqual([{ x: landed.x, displayId: 1 }]);
    controller.dispose();
  });

  it('bounces off the side, clamps an upward throw at the work-area top, and can be caught', () => {
    const { controller, window, moveCursor } = motionHarness(1500);
    controller.beginDrag();
    moveCursor({ x: 100, y: -650 });
    vi.advanceTimersByTime(16);
    controller.endDrag();
    vi.advanceTimersByTime(16);
    expect(controller.getSnapshot()).toMatchObject({
      bounds: { x: 1500, y: 0 },
      locomotion: 'falling',
      facing: 'left',
      velocityY: 0,
    });
    expect(controller.getSnapshot().velocityX).toBeLessThan(0);
    vi.advanceTimersByTime(16);
    const caught = window.getBounds();
    expect(caught.x).toBeLessThan(1500);
    controller.beginDrag();
    vi.advanceTimersByTime(160);
    expect(controller.getSnapshot()).toMatchObject({
      bounds: caught,
      dragging: true,
      locomotion: 'still',
      velocityX: 0,
      velocityY: 0,
    });
    controller.dispose();
  });

  it('starts falling on blur and lands immediately when reduced motion is enabled', () => {
    const { controller, window, moveCursor, onGroundedPosition } = motionHarness(500);
    controller.beginDrag();
    moveCursor({ x: 0, y: -200 });
    vi.advanceTimersByTime(16);
    window.emit('blur');
    expect(controller.getSnapshot()).toMatchObject({
      dragging: false,
      clickThrough: true,
      locomotion: 'falling',
    });
    controller.setReducedMotion(true);
    expect(controller.getSnapshot()).toMatchObject({
      bounds: { x: 500, y: 509 },
      locomotion: 'still',
      velocityY: 0,
    });
    expect(onGroundedPosition.mock.calls).toEqual([
      [{ x: 500, displayId: 1 }],
      [{ x: 500, displayId: 1 }],
    ]);
    controller.beginDrag();
    moveCursor({ x: -10, y: -300 });
    vi.advanceTimersByTime(16);
    controller.endDrag();
    expect(window.getBounds()).toMatchObject({ x: 490, y: 509 });
    controller.dispose();
  });

  it.each([false, true])(
    'samples final cursor movement and emits release synchronously (reducedMotion=%s)',
    (reduced) => {
      const { controller, window, moveCursor, onSnapshot } = motionHarness(300);
      const start = window.getBounds();
      controller.setReducedMotion(reduced);
      controller.beginDrag();
      vi.advanceTimersByTime(7);
      moveCursor({ x: 10, y: -20 });
      expect(window.getBounds()).toEqual(start);
      onSnapshot.mockClear();
      controller.endDrag();
      expect(onSnapshot.mock.calls[0]?.[0]).toMatchObject({
        dragging: false,
        locomotion: reduced ? 'still' : 'falling',
        bounds: { x: start.x + 10, y: start.y - 20 },
      });
      if (reduced) expect(onSnapshot.mock.lastCall?.[0].bounds.y).toBe(start.y);
      controller.dispose();
    },
  );

  it('lands on the primary display if the pet crosses onto an unplugged display before its next snapshot', () => {
    const displays = [primary, secondaryA, secondaryB];
    const h = createHarness({ displays });
    const onSnapshot = vi.fn<(snapshot: PetSnapshot) => void>();
    const onGroundedPosition = vi.fn<(position: GroundedPetPosition) => void>();
    const controller = createPetWindow(
      { ...baseOptions, onSnapshot, onGroundedPosition },
      { electron: h.electron, savedPosition: { x: -2300, displayId: secondaryB.id } },
    );
    const window = h.windows[0]!;
    window.emit('ready-to-show');
    expect(onGroundedPosition).toHaveBeenCalledWith({ x: -2340, displayId: secondaryB.id });
    controller.beginDrag();
    expect(groundedPetPosition(controller.getSnapshot())).toBeNull();
    h.moveCursor({ x: 640, y: -30 });
    vi.advanceTimersByTime(16);
    expect(window.getBounds().x).toBe(-1700);
    expect(onSnapshot.mock.lastCall?.[0].displayId).toBe(secondaryB.id);
    displays.splice(1, 1);
    h.emitDisplayEvent('display-removed');
    expect(onSnapshot.mock.lastCall?.[0]).toMatchObject({
      dragging: false,
      locomotion: 'still',
      displayId: primary.id,
      bounds: { x: 0, y: 500 },
    });
    expect(onGroundedPosition.mock.lastCall).toEqual([{ x: 0, displayId: primary.id }]);
    controller.dispose();
  });

  it.each(['hide', 'display', 'closed', 'dispose'] as const)(
    'ends an active fall on %s',
    (interruption) => {
      const { controller, window, moveCursor, emitDisplayEvent } = motionHarness(500);
      controller.beginDrag();
      moveCursor({ x: 0, y: -200 });
      vi.advanceTimersByTime(16);
      controller.endDrag();
      expect(controller.getSnapshot().locomotion).toBe('falling');
      if (interruption === 'display') emitDisplayEvent('display-metrics-changed');
      else if (interruption === 'dispose') controller.dispose();
      else if (interruption === 'closed') window.destroy();
      else window.emit('hide');
      const visible = interruption === 'display';
      expect(vi.getTimerCount()).toBe(visible ? 1 : 0);
      expect(controller.getSnapshot()).toMatchObject({ locomotion: 'still', velocityY: 0 });
      if (!window.destroyed) expect(window.getBounds().y).toBe(509);
      controller.dispose();
    },
  );

  it('walks to a proportional target across the current display bottom without leaving its work area', () => {
    const h = createHarness({ displays: [primary, secondary] });
    const controller = createPetWindow(baseOptions, { electron: h.electron });
    const window = h.windows[0];
    if (!window) throw new Error('Missing pet window');
    window.emit('ready-to-show');
    window.setPosition(-1000, 300);
    controller.walkTo(0.25, 200);
    expect(controller.getSnapshot()).toMatchObject({
      bounds: { x: -1000, y: 860 },
      velocityX: -200,
      facing: 'left',
      locomotion: 'walking',
    });
    vi.advanceTimersByTime(160);
    expect(window.getBounds().x).toBe(-1032);
    vi.advanceTimersByTime(6000);
    expect(controller.getSnapshot()).toMatchObject({
      bounds: { x: -2025, y: 860 },
      velocityX: 0,
      facing: 'left',
      locomotion: 'still',
    });
    controller.dispose();
  });

  it.each(['interaction', 'drag', 'blur', 'hide', 'display', 'dispose'] as const)(
    'clears walking immediately on %s',
    (interruption) => {
      const h = createHarness();
      const controller = createPetWindow(baseOptions, { electron: h.electron });
      const window = h.windows[0];
      if (!window) throw new Error('Missing pet window');
      window.emit('ready-to-show');
      window.setPosition(100, 620);
      controller.walkTo('right', 250);
      expect(controller.getSnapshot()).toMatchObject({ locomotion: 'walking', facing: 'right' });
      vi.advanceTimersByTime(100);
      if (interruption === 'interaction') controller.setInteraction(true);
      else if (interruption === 'drag') controller.beginDrag();
      else if (interruption === 'display') h.emitDisplayEvent('display-metrics-changed');
      else if (interruption === 'dispose') controller.dispose();
      else window.emit(interruption);
      const stoppedAt = window.getBounds().x;
      expect(controller.getSnapshot()).toMatchObject({ locomotion: 'still', velocityX: 0 });
      vi.advanceTimersByTime(500);
      expect(window.getBounds().x).toBe(stoppedAt);
      controller.dispose();
    },
  );

  it('reports a smoothed horizontal drag speed, decays when idle, and clears it on release', () => {
    const h = createHarness();
    const controller = createPetWindow(baseOptions, { electron: h.electron });
    h.windows[0]?.emit('ready-to-show');
    controller.beginDrag();
    h.moveCursor({ x: -16, y: 0 });
    vi.advanceTimersByTime(16);
    const moved = controller.getSnapshot();
    expect(moved.velocityX).toBeLessThan(0);
    expect(moved.velocityX).toBeGreaterThan(-1000);
    expect(moved).toMatchObject({ facing: 'left', locomotion: 'still', dragging: true });
    vi.advanceTimersByTime(32);
    expect(controller.getSnapshot().velocityX).toBeGreaterThan(moved.velocityX);
    controller.endDrag();
    expect(controller.getSnapshot()).toMatchObject({ velocityX: 0, dragging: false });
    controller.dispose();
  });
});

describe('fullscreen pet policy', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reasserts topmost when unfocused and forwards only changed window-local points', () => {
    const h = createHarness();
    const onCursor = vi.fn<(point: PetCursorPoint) => void>();
    const controller = createPetWindow({ ...baseOptions, onCursor }, { electron: h.electron });
    const window = h.windows[0]!;
    const { x, y, width } = window.getBounds();
    expect(window.setAlwaysOnTop).toHaveBeenCalledExactlyOnceWith(true, 'screen-saver');
    expect(window.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, {
      visibleOnFullScreen: true,
    });
    expect(vi.getTimerCount()).toBe(0);
    window.emit('ready-to-show');

    h.moveCursor({ x: x + 20, y: y + 10 });
    vi.advanceTimersByTime(900);
    expect(onCursor.mock.calls).toEqual([[{ x: 20, y: 10 }]]);
    expect(window.moveTop).not.toHaveBeenCalled();
    window.focused = true;
    vi.advanceTimersByTime(100);
    expect(window.moveTop).not.toHaveBeenCalled();
    window.focused = false;
    window.emit('blur');
    expect(window.moveTop).toHaveBeenCalledOnce();
    expect(window.setAlwaysOnTop).toHaveBeenLastCalledWith(true, 'screen-saver');

    controller.beginDrag();
    vi.advanceTimersByTime(1000);
    expect(window.moveTop).toHaveBeenCalledOnce();
    expect(onCursor).toHaveBeenCalledOnce();
    controller.endDrag();
    h.moveCursor({ x: x + width, y });
    vi.advanceTimersByTime(1000);
    expect(onCursor).toHaveBeenCalledOnce();
    h.moveCursor({ x: x + 20, y: y + 10 });
    vi.advanceTimersByTime(50);
    h.moveCursor({ x: x + width, y });
    vi.advanceTimersByTime(100);
    expect(onCursor.mock.calls).toEqual([[{ x: 20, y: 10 }], [{ x: 20, y: 10 }], [null]]);
    expect(window.moveTop).toHaveBeenCalledTimes(2);
    controller.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops both guards when either setting turns off and restarts them on show', () => {
    const h = createHarness();
    const onCursor = vi.fn<(point: PetCursorPoint) => void>();
    const controller = createPetWindow({ ...baseOptions, onCursor }, { electron: h.electron });
    const window = h.windows[0]!;
    const { x, y } = window.getBounds();
    window.emit('ready-to-show');
    h.moveCursor({ x: x + 1, y: y + 1 });
    vi.advanceTimersByTime(50);
    controller.setTopmostPolicy({ alwaysOnTop: true, allowOverFullscreen: false });
    expect(window.setAlwaysOnTop).toHaveBeenLastCalledWith(true, 'normal');
    expect(window.setVisibleOnAllWorkspaces).toHaveBeenLastCalledWith(true, {
      visibleOnFullScreen: false,
    });
    expect(onCursor.mock.calls).toEqual([[{ x: 1, y: 1 }]]);
    expect(vi.getTimerCount()).toBe(0);
    controller.setTopmostPolicy({ alwaysOnTop: false, allowOverFullscreen: true });
    vi.advanceTimersByTime(1000);
    expect(window.setAlwaysOnTop).toHaveBeenLastCalledWith(false);
    expect(window.setVisibleOnAllWorkspaces).toHaveBeenLastCalledWith(false);
    expect(window.moveTop).not.toHaveBeenCalled();
    expect(onCursor).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    controller.setTopmostPolicy({ alwaysOnTop: true, allowOverFullscreen: true });
    expect(vi.getTimerCount()).toBe(2);
    vi.advanceTimersByTime(50);
    window.emit('hide');
    expect(vi.getTimerCount()).toBe(0);
    expect(onCursor.mock.calls).toEqual([[{ x: 1, y: 1 }], [{ x: 1, y: 1 }]]);
    window.showInactive();
    expect(vi.getTimerCount()).toBe(2);
    window.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('full-screen gaze', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('samples outside the window at 33 ms, deduplicates and stops when hidden or reduced', () => {
    const h = createHarness();
    const onGaze = vi.fn<(gaze: PetGazeVector | null) => void>();
    const controller = createPetWindow({ ...baseOptions, onGaze }, { electron: h.electron });
    const window = h.windows[0]!;
    const { x, y, width, height } = window.getBounds();
    const centerX = x + width * 0.5;
    const centerY = y + height * 0.55;
    controller.setTopmostPolicy({ alwaysOnTop: false, allowOverFullscreen: false });
    h.moveCursor({ x: centerX + 250, y: centerY - 130 });
    vi.advanceTimersByTime(100);
    expect(onGaze).not.toHaveBeenCalled();

    window.emit('ready-to-show');
    vi.advanceTimersByTime(32);
    expect(onGaze).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onGaze).toHaveBeenCalledExactlyOnceWith({ x: 0.7, y: 0.5 });
    h.moveCursor({ x: centerX + 251, y: centerY - 131 });
    vi.advanceTimersByTime(99);
    expect(onGaze).toHaveBeenCalledTimes(1);
    h.moveCursor({ x: centerX + 500, y: centerY + 500 });
    vi.advanceTimersByTime(33);
    expect(onGaze).toHaveBeenLastCalledWith({ x: 1, y: -1 });

    controller.setReducedMotion(true);
    expect(onGaze).toHaveBeenLastCalledWith(null);
    expect(vi.getTimerCount()).toBe(0);
    controller.setReducedMotion(false);
    vi.advanceTimersByTime(33);
    expect(onGaze).toHaveBeenLastCalledWith({ x: 1, y: -1 });
    window.emit('hide');
    expect(onGaze).toHaveBeenLastCalledWith(null);
    expect(vi.getTimerCount()).toBe(0);
    window.showInactive();
    vi.advanceTimersByTime(33);
    expect(onGaze).toHaveBeenCalledTimes(6);
    window.destroy();
    expect(onGaze).toHaveBeenLastCalledWith(null);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('createPetWindow 创建与安全基线', () => {
  it('拒绝缺失的构建产物路径与回调', () => {
    expect(() =>
      createPetWindow({ ...baseOptions, preloadPath: '' }, { electron: createHarness().electron }),
    ).toThrow(/preloadPath/);
    expect(() =>
      createPetWindow({ ...baseOptions, rendererPath: '' }, { electron: createHarness().electron }),
    ).toThrow(/rendererPath/);
    const withoutCallback = {
      preloadPath: baseOptions.preloadPath,
      rendererPath: baseOptions.rendererPath,
    } as unknown as Parameters<typeof createPetWindow>[0];
    expect(() => createPetWindow(withoutCallback, { electron: createHarness().electron })).toThrow(
      /onSnapshot/,
    );
  });

  it('使用透明无边框置顶、不抢焦点的窗口参数', () => {
    const harness = createHarness();
    const controller = createPetWindow(baseOptions, { electron: harness.electron });
    const options = harness.windows[0]?.options ?? {};
    expect(options['transparent']).toBe(true);
    expect(options['frame']).toBe(false);
    expect(harness.windows[0]?.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver');
    expect(options['show']).toBe(false);
    expect(options['skipTaskbar']).toBe(true);
    expect(options['resizable']).toBe(false);

    const web = options['webPreferences'] as Record<string, unknown>;
    expect(web['sandbox']).toBe(true);
    expect(web['contextIsolation']).toBe(true);
    expect(web['nodeIntegration']).toBe(false);
    expect(web['preload']).toBe(baseOptions.preloadPath);
    expect(web['webviewTag']).toBe(false);
    controller.dispose();
  });

  it('默认开启鼠标穿透并转发移动事件，ready-to-show 才 showInactive', () => {
    const harness = createHarness();
    const controller = createPetWindow(baseOptions, { electron: harness.electron });
    const window = harness.windows[0] as MockWindow;

    expect(window.ignoreMouseCalls[0]).toEqual({ ignore: true, options: { forward: true } });
    expect(window.visible).toBe(false);

    window.emit('ready-to-show');
    expect(window.visible).toBe(true);
    controller.dispose();
  });

  it('ready-to-show 遵循当前可见设置，隐藏时拒绝交互与拖拽', () => {
    const harness = createHarness();
    const controller = createPetWindow(
      { ...baseOptions, shouldShowOnReady: () => false },
      { electron: harness.electron },
    );
    const window = harness.windows[0]!;
    const show = vi.spyOn(window, 'showInactive');
    window.emit('ready-to-show');
    expect(show).not.toHaveBeenCalled();
    controller.setInteraction(true);
    controller.beginDrag();
    expect(controller.getSnapshot()).toMatchObject({ dragging: false, clickThrough: true });
    expect(window.ignoreMouseCalls).toEqual([{ ignore: true, options: { forward: true } }]);

    window.showInactive();
    controller.setInteraction(true);
    controller.beginDrag();
    window.emit('hide');
    controller.setInteraction(true);
    controller.beginDrag();
    expect(controller.getSnapshot()).toMatchObject({ dragging: false, clickThrough: true });
    expect(window.ignoreMouseCalls.at(-1)?.ignore).toBe(true);
    controller.dispose();
  });

  it('loadFile 使用主会话给的绝对渲染器路径', () => {
    const harness = createHarness();
    const controller = createPetWindow(baseOptions, { electron: harness.electron });
    expect((harness.windows[0] as MockWindow).loadFileCalls).toEqual([baseOptions.rendererPath]);
    controller.dispose();
  });

  it('loadFile 失败时切到 error 状态并上报，不抛未处理异常', async () => {
    const snapshots: PetSnapshot[] = [];
    const harness = createHarness({ loadFile: () => Promise.reject(new Error('ENOENT')) });
    const controller = createPetWindow(
      { ...baseOptions, onSnapshot: (snapshot) => snapshots.push(snapshot) },
      { electron: harness.electron, snapshotDebounceMs: 0 },
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(snapshots.at(-1)?.state).toBe('error');
    controller.dispose();
  });

  it('初始快照是 idle 且几何在屏幕可见区域内', () => {
    const harness = createHarness();
    const controller = createPetWindow(baseOptions, { electron: harness.electron });
    const snapshot = controller.getSnapshot();
    expect(snapshot.state).toBe('idle');
    expect(snapshot.dragging).toBe(false);
    expect(snapshot.clickThrough).toBe(true);
    expect(snapshot.displayId).toBe(primary.id);
    expect(snapshot.displayCount).toBe(1);
    expect(snapshot.scaleFactor).toBe(1);
    expect(snapshot.bounds.x + snapshot.bounds.width).toBeLessThanOrEqual(
      primary.workArea.x + primary.workArea.width,
    );
    controller.dispose();
  });
});

describe('交互与穿透切换', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('命中区请求交互时关闭穿透，离开后立即恢复穿透（没有延迟窗口）', () => {
    const harness = createHarness();
    const controller = createPetWindow(baseOptions, {
      electron: harness.electron,
      snapshotDebounceMs: 0,
    });
    const window = harness.windows[0] as MockWindow;
    window.emit('ready-to-show');
    window.ignoreMouseCalls.length = 0;

    controller.setInteraction(true);
    expect(window.ignoreMouseCalls.at(-1)).toEqual({ ignore: false, options: { forward: true } });
    expect(controller.getSnapshot().clickThrough).toBe(false);

    // 与 qa/V-06-native-mouse.md 记录的源码事实一致：setInteraction(false) 即时 release，
    // 不是“等 120ms 再穿透”；否则透明区域上的点击会在这段窗口里被白白吞掉。
    controller.setInteraction(false);
    expect(window.ignoreMouseCalls.at(-1)).toEqual({ ignore: true, options: { forward: true } });
    expect(controller.getSnapshot().clickThrough).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(window.ignoreMouseCalls.at(-1)).toEqual({ ignore: true, options: { forward: true } });
    controller.dispose();
  });

  it('重复上报交互不会反复切换穿透状态', () => {
    const harness = createHarness();
    const controller = createPetWindow(baseOptions, {
      electron: harness.electron,
      snapshotDebounceMs: 0,
    });
    const window = harness.windows[0] as MockWindow;
    window.emit('ready-to-show');
    window.ignoreMouseCalls.length = 0;
    controller.setInteraction(true);
    controller.setInteraction(true);
    controller.setInteraction(true);
    expect(window.ignoreMouseCalls).toHaveLength(1);
    controller.dispose();
  });

  it('失焦立即结束拖拽并恢复穿透', () => {
    const harness = createHarness({ cursor: { x: 100, y: 100 } });
    const controller = createPetWindow(baseOptions, {
      electron: harness.electron,
      snapshotDebounceMs: 0,
    });
    const window = harness.windows[0] as MockWindow;
    window.emit('ready-to-show');
    controller.setInteraction(true);
    controller.beginDrag();
    expect(controller.getSnapshot().dragging).toBe(true);

    window.emit('blur');
    expect(controller.getSnapshot().dragging).toBe(false);
    expect(controller.getSnapshot().clickThrough).toBe(true);
    expect(window.ignoreMouseCalls.at(-1)).toEqual({ ignore: true, options: { forward: true } });
    controller.dispose();
  });
});

describe('拖拽几何', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function make(deps: Partial<PetWindowDependencies> = {}) {
    const harness = createHarness({ cursor: { x: 900, y: 500 } });
    const snapshots: PetSnapshot[] = [];
    const controller = createPetWindow(
      { ...baseOptions, onSnapshot: (snapshot) => snapshots.push(snapshot) },
      { electron: harness.electron, snapshotDebounceMs: 0, ...deps },
    );
    const window = harness.windows[0] as MockWindow;
    window.emit('ready-to-show');
    return { harness, controller, snapshots, window };
  }

  it('只按光标 DIP 差值移动，渲染器不参与坐标', () => {
    const { harness, controller, window } = make();
    const start = window.getBounds();
    controller.beginDrag();
    harness.moveCursor({ x: 950, y: 460 });
    vi.advanceTimersByTime(16);
    expect(window.getBounds()).toEqual({
      x: start.x + 50,
      y: start.y - 40,
      width: start.width,
      height: start.height,
    });
    controller.endDrag();
    controller.dispose();
  });

  it('跨到负坐标副屏时按 DIP 平移，不因 scaleFactor 二次缩放', () => {
    const harness = createHarness({ displays: [primary, secondary], cursor: { x: 100, y: 300 } });
    const controller = createPetWindow(baseOptions, {
      electron: harness.electron,
      snapshotDebounceMs: 0,
    });
    const window = harness.windows[0] as MockWindow;
    window.emit('ready-to-show');
    const start = window.getBounds();
    controller.beginDrag();
    harness.moveCursor({ x: -2500, y: 300 });
    vi.advanceTimersByTime(16);
    expect(window.getBounds().x).toBe(start.x - 2600);
    expect(controller.getSnapshot().displayId).toBe(secondary.id);
    expect(controller.getSnapshot().scaleFactor).toBe(1.5);
    expect(controller.getSnapshot().displayCount).toBe(2);
    controller.endDrag();
    controller.dispose();
  });

  it('拖拽期间保持非穿透，结束后按指针位置决定', () => {
    const { controller, window } = make();
    window.ignoreMouseCalls.length = 0;
    controller.beginDrag();
    expect(window.ignoreMouseCalls.at(-1)).toEqual({ ignore: false, options: { forward: true } });
    controller.endDrag();
    expect(window.ignoreMouseCalls.at(-1)).toEqual({ ignore: true, options: { forward: true } });
    controller.dispose();
  });

  it('拖拽超时自动结束，不会卡在拖拽态', () => {
    const { controller } = make({ dragTimeoutMs: 1000, dragTickMs: 100 });
    controller.beginDrag();
    expect(controller.getSnapshot().dragging).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(controller.getSnapshot().dragging).toBe(false);
    controller.dispose();
  });

  it('重复 beginDrag 不会叠加计时器', () => {
    const { controller } = make({ dragTimeoutMs: 1000, dragTickMs: 100 });
    controller.beginDrag();
    controller.beginDrag();
    controller.beginDrag();
    vi.advanceTimersByTime(999);
    expect(controller.getSnapshot().dragging).toBe(true);
    vi.advanceTimersByTime(1);
    expect(controller.getSnapshot().dragging).toBe(false);
    controller.dispose();
  });

  it('dispose 后计时器不再触发回调', () => {
    const { controller, snapshots } = make({ dragTimeoutMs: 1000, dragTickMs: 100 });
    controller.beginDrag();
    const count = snapshots.length;
    controller.dispose();
    vi.advanceTimersByTime(5000);
    expect(snapshots.length).toBe(count);
  });
});

describe('状态与生命周期', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('接受五种状态并去重广播', () => {
    const harness = createHarness();
    const snapshots: PetSnapshot[] = [];
    const controller = createPetWindow(
      { ...baseOptions, onSnapshot: (snapshot) => snapshots.push(snapshot) },
      { electron: harness.electron, snapshotDebounceMs: 0 },
    );
    const states: PetState[] = ['listening', 'thinking', 'replying', 'error', 'idle'];
    for (const state of states) controller.setState(state);
    expect(snapshots.map((s) => s.state)).toEqual(['idle', ...states]);
    const before = snapshots.length;
    controller.setState('idle');
    expect(snapshots.length).toBe(before);
    controller.dispose();
  });

  it('拒绝未声明的状态值', () => {
    const harness = createHarness();
    const controller = createPetWindow(baseOptions, {
      electron: harness.electron,
      snapshotDebounceMs: 0,
    });
    controller.setState('recording' as PetState);
    expect(controller.getSnapshot().state).toBe('idle');
    controller.dispose();
  });

  it('onSnapshot 抛错不影响窗口生命周期', () => {
    const harness = createHarness();
    const controller = createPetWindow(
      {
        ...baseOptions,
        onSnapshot: () => {
          throw new Error('广播失败');
        },
      },
      { electron: harness.electron, snapshotDebounceMs: 0 },
    );
    expect(() => controller.setState('thinking')).not.toThrow();
    expect(controller.getSnapshot().state).toBe('thinking');
    controller.dispose();
  });

  it('dispose 销毁窗口并清空计时器，之后调用是安全的空操作', () => {
    const harness = createHarness();
    const controller = createPetWindow(baseOptions, {
      electron: harness.electron,
      snapshotDebounceMs: 0,
    });
    const window = harness.windows[0] as MockWindow;
    window.emit('ready-to-show');
    controller.beginDrag();
    controller.dispose();
    expect(window.destroyed).toBe(true);
    expect(() => controller.dispose()).not.toThrow();
    expect(() => controller.setState('error')).not.toThrow();
    expect(() => controller.setInteraction(true)).not.toThrow();
    expect(() => controller.beginDrag()).not.toThrow();
    expect(() => controller.endDrag()).not.toThrow();
    expect(window.setBoundsCalls.length).toBe(0);
    expect(harness.displayListenerCount('display-removed')).toBe(0);
  });

  it('窗口被外部关闭后不再广播快照', () => {
    const harness = createHarness();
    const snapshots: PetSnapshot[] = [];
    const controller = createPetWindow(
      { ...baseOptions, onSnapshot: (snapshot) => snapshots.push(snapshot) },
      { electron: harness.electron, snapshotDebounceMs: 0 },
    );
    const window = harness.windows[0] as MockWindow;
    const count = snapshots.length;
    window.destroy();
    controller.setState('error');
    controller.setInteraction(true);
    expect(snapshots.length).toBe(count);
    controller.dispose();
  });
});

describe('拖拽期间的穿透不变式', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function make(deps: Partial<PetWindowDependencies> = {}) {
    const harness = createHarness({ cursor: { x: 900, y: 500 } });
    const snapshots: PetSnapshot[] = [];
    const controller = createPetWindow(
      { ...baseOptions, onSnapshot: (snapshot) => snapshots.push(snapshot) },
      { electron: harness.electron, snapshotDebounceMs: 0, ...deps },
    );
    const window = harness.windows[0] as MockWindow;
    window.emit('ready-to-show');
    return { harness, controller, snapshots, window };
  }

  it('拖拽途中 pointerleave 清零 hover 意图但绝不开启原生穿透', () => {
    const { controller, snapshots, window } = make();
    controller.setInteraction(true);
    controller.beginDrag();
    window.ignoreMouseCalls.length = 0;

    // 渲染器在拖拽中收到 pointerleave 时会上报 setInteraction(false)。
    controller.setInteraction(false);

    // 关键回归：拖拽期间不得出现任何 ignore=true 的调用。
    expect(window.ignoreMouseCalls.filter((call) => call.ignore)).toEqual([]);
    const last = snapshots.at(-1);
    expect(last?.dragging).toBe(true);
    // 快照必须与 OS 行为一致：仍在拖拽 => 不能报穿透。
    expect(last?.clickThrough).toBe(false);
    expect(controller.getSnapshot().clickThrough).toBe(false);

    controller.endDrag();
    controller.dispose();
  });

  it('拖拽中 hover 意图被清零后，结束拖拽立即恢复穿透（不再等释放延迟）', () => {
    const { controller, window } = make();
    controller.setInteraction(true);
    controller.beginDrag();
    controller.setInteraction(false);
    window.ignoreMouseCalls.length = 0;

    controller.endDrag();
    // 意图已经清零，endDrag 后必须马上恢复穿透，不能留下任何“可交互窗口”。
    expect(window.ignoreMouseCalls.at(-1)).toEqual({ ignore: true, options: { forward: true } });
    expect(controller.getSnapshot().clickThrough).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(window.ignoreMouseCalls.at(-1)).toEqual({ ignore: true, options: { forward: true } });
    controller.dispose();
  });

  /**
   * 回归（主会话待证假设）：拖拽结束后的“120ms 自动释放”会让主进程与渲染器分叉。
   *
   * 旧实现里 stopDrag() 在 interactive=true 时调用 scheduleInteractionRelease()，
   * 120ms 后主进程把 interactive 清成 false 并开启原生穿透；渲染器的 interactiveRef
   * 却仍是 true，它按“命中状态没变”去重、不再上报，光标停在角色上再按下时事件
   * 根本到不了渲染器。这一组用例锁死“松手后保持真实 hover 意图、显式清理才释放”。
   */
  it('松手后保持 hover 意图：超过旧的 120ms 也不会自动清掉交互', () => {
    const { controller, window } = make();
    controller.setInteraction(true);
    controller.beginDrag();
    window.ignoreMouseCalls.length = 0;

    controller.endDrag();
    // 指针仍在角色上：拖拽结束后必须保持可交互，且不产生任何 ignore=true。
    expect(window.ignoreMouseCalls).toEqual([{ ignore: false, options: { forward: true } }]);
    expect(controller.getSnapshot().dragging).toBe(false);
    expect(controller.getSnapshot().clickThrough).toBe(false);

    // 旧实现会在 120ms 后悄悄清掉 interactive 并开启穿透；这里必须一条都没有。
    vi.advanceTimersByTime(5_000);
    expect(window.ignoreMouseCalls).toEqual([{ ignore: false, options: { forward: true } }]);
    expect(controller.getSnapshot().clickThrough).toBe(false);
    controller.dispose();
  });

  it('松手后重复 beginDrag/endDrag 不叠加计时器，也不改变 hover 意图', () => {
    const { controller, window } = make({ dragTimeoutMs: 1_000, dragTickMs: 100 });
    const guardTimers = vi.getTimerCount();
    controller.setInteraction(true);
    controller.beginDrag();
    controller.endDrag();
    controller.beginDrag();
    controller.endDrag();
    window.ignoreMouseCalls.length = 0;

    // 第二次结束同样按真实意图保持可交互。
    expect(controller.getSnapshot().dragging).toBe(false);
    expect(controller.getSnapshot().clickThrough).toBe(false);

    // 计时器必须都已释放：再推进旧的拖拽超时不应产生任何状态变化。
    const calls = window.ignoreMouseCalls.length;
    vi.advanceTimersByTime(5_000);
    expect(controller.getSnapshot().dragging).toBe(false);
    expect(window.ignoreMouseCalls.length).toBe(calls);
    expect(vi.getTimerCount()).toBe(guardTimers);
    controller.dispose();
  });

  it('移出再进入：pointerleave 立即穿透，重新进入立即恢复可交互', () => {
    const { controller, window } = make();
    controller.setInteraction(true);
    controller.beginDrag();
    controller.endDrag();

    // 渲染器在指针离开命中区时上报 setInteraction(false)：必须即时穿透。
    controller.setInteraction(false);
    expect(window.ignoreMouseCalls.at(-1)).toEqual({ ignore: true, options: { forward: true } });
    expect(controller.getSnapshot().clickThrough).toBe(true);

    // 重新移回角色：立刻恢复可交互，并且不需要等任何延迟。
    controller.setInteraction(true);
    expect(window.ignoreMouseCalls.at(-1)).toEqual({ ignore: false, options: { forward: true } });
    expect(controller.getSnapshot().clickThrough).toBe(false);
    vi.advanceTimersByTime(5_000);
    expect(window.ignoreMouseCalls.at(-1)).toEqual({ ignore: false, options: { forward: true } });
    controller.dispose();
  });

  it('失焦、看门狗超时、关闭都显式清理 hover 意图', () => {
    // 失焦
    {
      const { controller, window } = make();
      controller.setInteraction(true);
      controller.beginDrag();
      controller.endDrag();
      window.emit('blur');
      expect(controller.getSnapshot().clickThrough).toBe(true);
      expect(window.ignoreMouseCalls.at(-1)).toEqual({ ignore: true, options: { forward: true } });
      controller.dispose();
    }
    // 看门狗：拖拽超时自动结束后，hover 意图仍然有效（指针可能还压在角色上），
    // 因此保持可交互；之后失焦才释放。
    {
      const { controller, window } = make({ dragTimeoutMs: 1_000, dragTickMs: 100 });
      controller.setInteraction(true);
      controller.beginDrag();
      vi.advanceTimersByTime(1_000);
      expect(controller.getSnapshot().dragging).toBe(false);
      expect(controller.getSnapshot().clickThrough).toBe(false);
      window.emit('blur');
      expect(controller.getSnapshot().clickThrough).toBe(true);
      controller.dispose();
    }
    // 关闭
    {
      const { controller, window } = make();
      controller.setInteraction(true);
      window.destroy();
      // 关闭后不再广播，也不允许再改 OS 状态。
      const calls = window.ignoreMouseCalls.length;
      controller.setInteraction(false);
      controller.setInteraction(true);
      expect(window.ignoreMouseCalls.length).toBe(calls);
      controller.dispose();
    }
  });

  it('拖拽中重复 setInteraction(false) 不会累积释放计时器或切换穿透', () => {
    const { controller, window } = make();
    controller.setInteraction(true);
    controller.beginDrag();
    window.ignoreMouseCalls.length = 0;
    controller.setInteraction(false);
    controller.setInteraction(false);
    vi.advanceTimersByTime(100);
    expect(window.ignoreMouseCalls.filter((call) => call.ignore)).toEqual([]);
    expect(controller.getSnapshot().dragging).toBe(true);
    controller.dispose();
  });

  it('拖拽中失焦走同一路径：先结束拖拽再恢复穿透', () => {
    const { controller, window } = make();
    controller.setInteraction(true);
    controller.beginDrag();
    controller.setInteraction(false);
    window.ignoreMouseCalls.length = 0;
    window.emit('blur');
    expect(controller.getSnapshot().dragging).toBe(false);
    expect(window.ignoreMouseCalls.at(-1)).toEqual({ ignore: true, options: { forward: true } });
    expect(controller.getSnapshot().clickThrough).toBe(true);
    controller.dispose();
  });
});

describe('拖拽结束后的完整可见恢复', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('结束拖拽时把窗口完整夹回工作区，而不是只留 48DIP 透明边', () => {
    const harness = createHarness({ cursor: { x: 900, y: 500 } });
    const snapshots: PetSnapshot[] = [];
    const controller = createPetWindow(
      { ...baseOptions, onSnapshot: (snapshot) => snapshots.push(snapshot) },
      { electron: harness.electron, snapshotDebounceMs: 0 },
    );
    const window = harness.windows[0] as MockWindow;
    window.emit('ready-to-show');
    controller.beginDrag();
    // 拖到主屏右下角之外，只剩一条边在屏幕上。
    const start = window.getBounds();
    harness.moveCursor({ x: 900 + 1870 - start.x, y: 500 + 900 - start.y });
    controller.endDrag();

    const bounds = window.getBounds();
    const area = primary.workArea;
    expect(bounds.x).toBeGreaterThanOrEqual(area.x);
    expect(bounds.y).toBeGreaterThanOrEqual(area.y);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(area.x + area.width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(area.y + area.height);
    // 最后一条快照必须与 OS 几何一致，否则 UI 会显示过期坐标。
    expect(snapshots.at(-1)?.bounds).toEqual(bounds);
    expect(snapshots.at(-1)?.dragging).toBe(false);
    controller.dispose();
  });

  it('拖拽跟手过程中不吸附：越界位置原样保留，只有结束才恢复', () => {
    const harness = createHarness({ cursor: { x: 900, y: 500 } });
    const controller = createPetWindow(baseOptions, {
      electron: harness.electron,
      snapshotDebounceMs: 0,
    });
    const window = harness.windows[0] as MockWindow;
    window.emit('ready-to-show');
    const start = window.getBounds();
    controller.beginDrag();
    // 把光标拖到主屏右下角之外，跟手位置本身就已经越界。
    harness.moveCursor({ x: 4000, y: 4000 });
    vi.advanceTimersByTime(16);
    const during = window.getBounds();
    expect(during.x).toBe(start.x + 3100);
    expect(during.y).toBe(start.y + 3500);
    // 拖拽期间继续推进 tick，位置不应被可见恢复逻辑“吸”回屏幕。
    vi.advanceTimersByTime(16 * 5);
    expect(window.getBounds()).toEqual(during);

    controller.endDrag();
    const after = window.getBounds();
    expect(after).not.toEqual(during);
    expect(after.x).toBeLessThanOrEqual(primary.workArea.x + primary.workArea.width - after.width);
    expect(after.y).toBeLessThanOrEqual(
      primary.workArea.y + primary.workArea.height - after.height,
    );
    controller.dispose();
  });

  it('小屏启动和拖拽结束时原生窗口都不覆盖整屏', () => {
    const tiny: DisplayFacade = {
      id: 9,
      bounds: { x: 0, y: 0, width: 360, height: 400 },
      workArea: { x: 0, y: 0, width: 360, height: 400 },
      scaleFactor: 1,
    };
    const harness = createHarness({ displays: [tiny], cursor: { x: 0, y: 0 } });
    const controller = createPetWindow(baseOptions, {
      electron: harness.electron,
      snapshotDebounceMs: 0,
    });
    const window = harness.windows[0] as MockWindow;
    const grounded = { x: 0, y: 1, width: 360, height: 399 };
    expect(window.getBounds()).toEqual(grounded);
    window.emit('ready-to-show');
    controller.beginDrag();
    harness.moveCursor({ x: 50, y: 50 });
    controller.endDrag();
    expect(window.getBounds()).toEqual(grounded);
    controller.dispose();
  });
});

describe('显示器/DPI 变化后的快照广播', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('bounds 未变但 DPI 变化时仍广播新快照', () => {
    const displays = [primary];
    const harness = createHarness({ displays });
    const snapshots: PetSnapshot[] = [];
    const controller = createPetWindow(
      { ...baseOptions, onSnapshot: (snapshot) => snapshots.push(snapshot) },
      { electron: harness.electron, snapshotDebounceMs: 0 },
    );
    const window = harness.windows[0] as MockWindow;
    const boundsBefore = window.getBounds();
    expect(snapshots.at(-1)?.scaleFactor).toBe(1);
    const countBefore = snapshots.length;

    // 用户把主屏缩放从 100% 调到 150%：窗口 DIP 几何不变。
    displays[0] = { ...primary, scaleFactor: 1.5 };
    harness.emitDisplayEvent('display-metrics-changed');

    expect(window.getBounds()).toEqual(boundsBefore);
    expect(window.setBoundsCalls).toEqual([]);
    expect(snapshots.length).toBe(countBefore + 1);
    expect(snapshots.at(-1)?.scaleFactor).toBe(1.5);
    controller.dispose();
  });

  it('新增显示器后即使几何不变也广播新的 displayCount', () => {
    const displays = [primary];
    const harness = createHarness({ displays });
    const snapshots: PetSnapshot[] = [];
    const controller = createPetWindow(
      { ...baseOptions, onSnapshot: (snapshot) => snapshots.push(snapshot) },
      { electron: harness.electron, snapshotDebounceMs: 0 },
    );
    expect(snapshots.at(-1)?.displayCount).toBe(1);

    displays.push(secondary);
    harness.emitDisplayEvent('display-added');

    expect(snapshots.at(-1)?.displayCount).toBe(2);
    expect(snapshots.at(-1)?.displayId).toBe(primary.id);
    controller.dispose();
  });

  it('屏幕变化后按完整可见恢复，而不是只留 48DIP 透明边', () => {
    const displays = [primary, secondary];
    const harness = createHarness({ displays });
    const controller = createPetWindow(baseOptions, {
      electron: harness.electron,
      snapshotDebounceMs: 0,
    });
    const window = harness.windows[0] as MockWindow;
    // 副屏被拔掉后，窗口只与主屏右下角相交一条边。
    window.setBounds({ x: 1870, y: 900, width: 380, height: 420 });
    displays.splice(1, 1);
    harness.emitDisplayEvent('display-removed');

    const bounds = window.getBounds();
    const area = primary.workArea;
    expect(bounds.x).toBeGreaterThanOrEqual(area.x);
    expect(bounds.y).toBeGreaterThanOrEqual(area.y);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(area.x + area.width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(area.y + area.height);
    expect(controller.getSnapshot().bounds).toEqual(bounds);
    controller.dispose();
  });

  it('窗口已经完整可见时，显示器事件不移动窗口但照样广播', () => {
    const displays = [primary];
    const harness = createHarness({ displays });
    const snapshots: PetSnapshot[] = [];
    const controller = createPetWindow(
      { ...baseOptions, onSnapshot: (snapshot) => snapshots.push(snapshot) },
      { electron: harness.electron, snapshotDebounceMs: 0 },
    );
    const window = harness.windows[0] as MockWindow;
    const before = window.getBounds();
    const count = snapshots.length;

    displays[0] = { ...primary, scaleFactor: 1.25 };
    harness.emitDisplayEvent('display-metrics-changed');

    expect(window.getBounds()).toEqual(before);
    expect(window.setBoundsCalls).toEqual([]);
    expect(snapshots.length).toBe(count + 1);
    expect(snapshots.at(-1)?.scaleFactor).toBe(1.25);
    controller.dispose();
  });

  it('所有显示器事件类型都会发布快照', () => {
    const displays = [primary];
    const harness = createHarness({ displays });
    const snapshots: PetSnapshot[] = [];
    const controller = createPetWindow(
      { ...baseOptions, onSnapshot: (snapshot) => snapshots.push(snapshot) },
      { electron: harness.electron, snapshotDebounceMs: 0 },
    );
    for (const event of ['display-removed', 'display-added', 'display-metrics-changed']) {
      const before = snapshots.length;
      harness.emitDisplayEvent(event);
      expect(snapshots.length).toBe(before + 1);
    }
    controller.dispose();
  });
});

describe('屏幕变化后的可见恢复', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    { removed: secondaryA, expected: primary, x: 0 },
    { removed: secondaryB, expected: secondaryA, x: -1700 },
  ])('移除显示器 $removed.id 后在显示器 $expected.id 贴地', ({ removed, expected, x }) => {
    const displays = [primary, secondaryA, secondaryB];
    const harness = createHarness({ displays });
    const onSnapshot = vi.fn<(snapshot: PetSnapshot) => void>();
    const controller = createPetWindow(
      { ...baseOptions, onSnapshot },
      { electron: harness.electron, savedPosition: { x: -1700, displayId: secondaryA.id } },
    );
    expect(onSnapshot.mock.lastCall?.[0]).toMatchObject({
      displayId: secondaryA.id,
      bounds: { x: -1700, y: 500 },
    });

    displays.splice(displays.indexOf(removed), 1);
    harness.emitDisplayEvent('display-removed');

    expect(onSnapshot.mock.lastCall?.[0]).toMatchObject({
      displayId: expected.id,
      bounds: { x, y: 500 },
    });
    expect(harness.windows[0]?.getBounds()).toMatchObject({ x, y: 500 });
    controller.dispose();
  });

  it('副屏被移除后窗口回到主屏可见区域', () => {
    const displays = [primary, secondary];
    const harness = createHarness({ displays });
    const controller = createPetWindow(baseOptions, {
      electron: harness.electron,
      snapshotDebounceMs: 0,
    });
    const window = harness.windows[0] as MockWindow;
    window.setBounds({ x: -2400, y: 200, width: 360, height: 420 });
    expect(controller.getSnapshot().displayId).toBe(secondary.id);

    // 模拟 OS 移除副屏：display 列表变化后触发 display-removed。
    displays.splice(1, 1);
    harness.emitDisplayEvent('display-removed');

    const recovered = window.getBounds();
    expect(recovered.x).toBeGreaterThanOrEqual(primary.workArea.x - 360);
    expect(recovered.x + recovered.width).toBeGreaterThan(primary.workArea.x);
    expect(controller.getSnapshot().displayCount).toBe(1);
    expect(controller.getSnapshot().displayId).toBe(primary.id);
    controller.dispose();
  });
});
