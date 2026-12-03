/**
 * M0-06 桌宠窗口控制器：透明、无边框、置顶、默认鼠标穿透、不抢焦点。
 *
 * 边界（与 qa/M0-06-bridge.md 一致）：
 * - 不注册 IPC、不创建菜单、不开新窗口、不做外部导航；IPC 由主会话实现。
 * - 拖拽只读主进程 screen.getCursorScreenPoint() 的 DIP 坐标，渲染器不传任何坐标。
 * - 默认 ignoreMouseEvents(true, { forward: true })；只有渲染器上报“指针在角色或按钮的
 *   实际命中区”时才临时关闭穿透；空白区域、失焦、隐藏时立即恢复穿透。
 * - 穿透只由“最近一次真实 hover 意图”决定，且释放没有延迟：透明区域上的点击不能被
 *   一段 120ms 的可交互窗口吞掉（见 qa/V-06-native-mouse.md 的源码核对结论）。
 * - 拖拽用有界轮询 + 看门狗超时，光标停在窗口外也不会卡死；结束、失焦、关闭、dispose
 *   都释放计时器，dispose 后的回调一律不再广播。
 */
import { createRequire } from 'node:module';

import {
  isPetState,
  type AvatarFacing,
  type PetBounds,
  type PetCursorPoint,
  type PetGazeVector,
  type PetSnapshot,
  type PetState,
  type PetWalkTarget,
} from '@pet/contracts';

import type { DisplayFacade, ElectronFacade, WindowFacade } from './electron-runtime.js';

export type { DisplayFacade, ElectronFacade, WindowFacade } from './electron-runtime.js';
export type { DisplayLike, Point, Rect } from './pet-geometry.js';
import {
  dragPosition,
  initialBounds,
  groundBounds,
  groundY,
  roundRect,
  selectDisplay,
  walkPath,
  type DisplayLike,
  type GroundedPetPosition,
  type Point,
  type SavedPetPosition,
} from './pet-geometry.js';

export interface CreatePetWindowOptions {
  /** 主会话提供的绝对构建产物路径；渲染器不能指定。 */
  preloadPath: string;
  /** 主会话提供的绝对构建产物路径；渲染器不能指定。 */
  rendererPath: string;
  /** 状态或几何变化时的回调，由主会话广播固定事件。 */
  onSnapshot: (snapshot: PetSnapshot) => void;
  onCursor?: (point: PetCursorPoint) => void;
  onGaze?: (gaze: PetGazeVector | null) => void;
  onGroundedPosition?: (position: GroundedPetPosition) => void;
  shouldShowOnReady?: () => boolean;
}

export interface PetWindowController {
  window: WindowFacade;
  getSnapshot(): PetSnapshot;
  setInteraction(interactive: boolean): void;
  beginDrag(): void;
  endDrag(): void;
  walkTo(target: PetWalkTarget, speedPxPerSec?: number): void;
  stopWalk(): void;
  setGroundInset(insetDip: number): void;
  setReducedMotion(reduced: boolean): void;
  setTopmostPolicy(policy: { alwaysOnTop: boolean; allowOverFullscreen: boolean }): void;
  setState(state: PetState): void;
  dispose(): void;
}

export interface PetWindowSize {
  width: number;
  height: number;
}

export interface PetWindowDependencies {
  /** 缺省用 electron 的 screen/BrowserWindow；单元测试注入 mock。 */
  electron?: ElectronFacade;
  size?: PetWindowSize;
  /** 拖拽跟随光标的轮询周期。 */
  dragTickMs?: number;
  /** 拖拽看门狗：超过此时长仍未结束就自动结束，避免窗口卡在拖拽态。 */
  dragTimeoutMs?: number;
  /** 状态事件去重窗口，避免短时间内重复广播。 */
  snapshotDebounceMs?: number;
  savedPosition?: SavedPetPosition | null;
  footInsetDip?: number;
  fallTickMs?: number;
  topmostGuardMs?: number;
  cursorPollMs?: number;
  gazePollMs?: number;
}

export const PET_WINDOW_DEFAULT_SIZE: PetWindowSize = { width: 420, height: 540 };
export const PET_WINDOW_DRAG_TICK_MS = 16;
export const PET_WINDOW_DRAG_TIMEOUT_MS = 30_000;
export const PET_WINDOW_SNAPSHOT_DEBOUNCE_MS = 40;
const WALK_TICK_MS = 16;
const DEFAULT_WALK_SPEED = 120;
const DRAG_SMOOTHING_MS = 60;
const GRAVITY = 2400;
const MAX_FALL_SPEED = 1800;

/**
 * 只在真正创建窗口时才加载 electron：单元测试可以完全注入 mock，
 * 纯 node 环境也不会在 import 阶段就触发 Electron 的二进制查找。
 */
function loadElectron(): ElectronFacade {
  let loaded: ElectronFacade | undefined;
  try {
    loaded = createRequire(import.meta.url)('electron') as ElectronFacade;
  } catch {
    loaded = undefined;
  }
  if (!loaded?.screen || typeof loaded.BrowserWindow !== 'function') {
    throw new Error(
      '无法加载 electron 的 screen/BrowserWindow；请在 ESM 主进程中调用，或通过 createPetWindow 的第二个参数注入 electron',
    );
  }
  return loaded;
}

function toDisplayLike(display: DisplayFacade): DisplayLike {
  return {
    id: display.id,
    bounds: display.bounds,
    workArea: display.workArea,
    scaleFactor: display.scaleFactor,
  };
}

function sameBounds(a: PetBounds, b: PetBounds): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function quantizeGaze(value: number): number {
  const steps = Math.round(Math.max(-1, Math.min(1, value)) * 50);
  return steps === 0 ? 0 : steps / 50;
}

export function createPetWindow(
  options: CreatePetWindowOptions,
  dependencies: PetWindowDependencies = {},
): PetWindowController {
  if (typeof options.preloadPath !== 'string' || options.preloadPath.length === 0) {
    throw new Error('createPetWindow 需要主会话提供的 preloadPath');
  }
  if (typeof options.rendererPath !== 'string' || options.rendererPath.length === 0) {
    throw new Error('createPetWindow 需要主会话提供的 rendererPath');
  }
  if (typeof options.onSnapshot !== 'function') {
    throw new Error('createPetWindow 需要 onSnapshot 回调');
  }

  const electron = dependencies.electron ?? loadElectron();
  const size = dependencies.size ?? PET_WINDOW_DEFAULT_SIZE;
  const dragTickMs = dependencies.dragTickMs ?? PET_WINDOW_DRAG_TICK_MS;
  const dragTimeoutMs = dependencies.dragTimeoutMs ?? PET_WINDOW_DRAG_TIMEOUT_MS;
  const snapshotDebounceMs = dependencies.snapshotDebounceMs ?? PET_WINDOW_SNAPSHOT_DEBOUNCE_MS;
  const fallTickMs = dependencies.fallTickMs ?? 16;
  const topmostGuardMs = dependencies.topmostGuardMs ?? 1000;
  const cursorPollMs = dependencies.cursorPollMs ?? 50;
  const gazePollMs = dependencies.gazePollMs ?? 33;
  let footInsetDip = dependencies.footInsetDip ?? 0;

  const readDisplays = (): DisplayLike[] => {
    const all = electron.screen.getAllDisplays();
    return (all.length > 0 ? all : [electron.screen.getPrimaryDisplay()]).map(toDisplayLike);
  };

  const initial = initialBounds(
    electron.screen.getPrimaryDisplay().workArea,
    size,
    readDisplays(),
    24,
    footInsetDip,
    dependencies.savedPosition,
  );

  const window = new electron.BrowserWindow({
    ...initial,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    acceptFirstMouse: true,
    webPreferences: {
      preload: options.preloadPath,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  window.setMenuBarVisibility?.(false);
  window.setIgnoreMouseEvents(true, { forward: true });

  let disposed = false;
  let state: PetState = 'idle';
  let dragging = false;
  let interactive = false;
  let dragStartBounds: PetBounds = roundRect(initial);
  let dragStartCursor: Point | null = null;
  let dragSample: { x: number; y: number; time: number } | null = null;
  let lastSnapshot: PetSnapshot | null = null;
  let currentDisplayId: number | undefined;
  let velocityX = 0;
  let velocityY = 0;
  let facing: AvatarFacing = 'left';
  let reducedMotion = false;
  let alwaysOnTop = true;
  let allowOverFullscreen = true;
  let lastCursor: PetCursorPoint = null;
  let lastGaze: PetGazeVector | null = null;

  let walkTick: ReturnType<typeof setInterval> | null = null;
  let fallTick: ReturnType<typeof setInterval> | null = null;
  let dragTick: ReturnType<typeof setInterval> | null = null;
  let dragWatchdog: ReturnType<typeof setTimeout> | null = null;
  let snapshotTimer: ReturnType<typeof setTimeout> | null = null;
  let topmostGuard: ReturnType<typeof setInterval> | null = null;
  let cursorPoll: ReturnType<typeof setInterval> | null = null;
  let gazePoll: ReturnType<typeof setInterval> | null = null;

  function clearTimer(
    handle: ReturnType<typeof setTimeout> | ReturnType<typeof setInterval> | null,
    kind: 'timeout' | 'interval',
  ): null {
    if (handle === null) return null;
    if (kind === 'interval') clearInterval(handle as ReturnType<typeof setInterval>);
    else clearTimeout(handle as ReturnType<typeof setTimeout>);
    return null;
  }

  function isAlive(): boolean {
    return !disposed && !window.isDestroyed();
  }

  function applyClickThrough(next: boolean): void {
    if (!isAlive()) return;
    window.setIgnoreMouseEvents(next, { forward: true });
  }

  function currentBounds(): PetBounds {
    if (!isAlive()) return roundRect(dragStartBounds);
    return roundRect(window.getBounds());
  }

  function buildSnapshot(): PetSnapshot {
    const bounds = currentBounds();
    const all = readDisplays();
    const matched = selectDisplay(bounds, all);
    currentDisplayId = matched?.id;
    return {
      state,
      bounds,
      displayId: currentDisplayId ?? 0,
      displayCount: all.length,
      scaleFactor: matched?.scaleFactor ?? 1,
      clickThrough: !(interactive || dragging),
      dragging,
      velocityX: fallTick === null ? velocityX : Math.round(velocityX),
      velocityY: fallTick === null ? velocityY : Math.round(velocityY),
      locomotion: fallTick !== null ? 'falling' : walkTick === null ? 'still' : 'walking',
      facing,
    };
  }

  function emitNow(): PetSnapshot | undefined {
    if (disposed) return;
    snapshotTimer = clearTimer(snapshotTimer, 'timeout');
    const snapshot = buildSnapshot();
    lastSnapshot = snapshot;
    try {
      options.onSnapshot(snapshot);
    } catch {
      // 订阅方（主会话广播）出错不应打断窗口生命周期。
    }
    return snapshot;
  }

  /** 首次快照立即发送，后续合并短时间内的重复变化。 */
  function scheduleSnapshot(): void {
    if (disposed) return;
    if (lastSnapshot === null || snapshotDebounceMs <= 0) {
      emitNow();
      return;
    }
    if (snapshotTimer !== null) return;
    snapshotTimer = setTimeout(() => {
      snapshotTimer = null;
      emitNow();
    }, snapshotDebounceMs);
  }

  /**
   * 清除 hover 意图。拖拽期间只能清意图，绝不允许开启原生穿透：
   * 渲染器在拖拽途中收到 pointerleave（指针移出窗口/命中区）会调用它，
   * 若此时 setIgnoreMouseEvents(true)，窗口会在拖拽中途丢失鼠标事件，
   * 快照却仍报 dragging=true，OS 行为与快照矛盾。穿透统一由 stopDrag 恢复。
   */
  function releaseInteraction(): void {
    if (!interactive) return;
    interactive = false;
    if (dragging) {
      // 拖拽中：只清意图，保持非穿透，等 stopDrag 再决定。
      scheduleSnapshot();
      return;
    }
    applyClickThrough(true);
    scheduleSnapshot();
  }

  function clearDrag(): void {
    dragWatchdog = clearTimer(dragWatchdog, 'timeout');
    dragTick = clearTimer(dragTick, 'interval');
    dragging = false;
    dragStartCursor = null;
    dragSample = null;
  }

  function stopFall(): void {
    fallTick = clearTimer(fallTick, 'interval');
    velocityX = 0;
    velocityY = 0;
  }

  function moveWindow(next: PetBounds, before = currentBounds()): void {
    if (next.width !== before.width || next.height !== before.height) window.setBounds(next, false);
    else if (next.x !== before.x || next.y !== before.y) window.setPosition(next.x, next.y, false);
  }

  function reportGroundedPosition(snapshot: PetSnapshot | undefined): void {
    if (snapshot)
      options.onGroundedPosition?.({ x: snapshot.bounds.x, displayId: snapshot.displayId });
  }

  function land(bounds: PetBounds): void {
    stopFall();
    moveWindow(bounds);
    reportGroundedPosition(emitNow());
    syncGazePoll();
  }

  function readDragCursor(): Point | null {
    try {
      return electron.screen.getCursorScreenPoint();
    } catch {
      return null;
    }
  }

  function stopDrag({
    sampleCursor = false,
    landImmediately = false,
    targetDisplays,
  }: {
    sampleCursor?: boolean;
    landImmediately?: boolean;
    targetDisplays?: readonly DisplayLike[];
  } = {}): void {
    if (!dragging) return;
    if (sampleCursor && isAlive() && dragStartCursor) {
      const cursor = readDragCursor();
      if (cursor) followCursor(cursor);
    }
    clearDrag();
    // 保留渲染器最后上报的 hover 意图，避免松手后光标未移动时无法再次按下。
    applyClickThrough(!interactive);
    if (!isAlive()) return;
    startTopmostGuards();

    const before = currentBounds();
    const display = selectDisplay(before, targetDisplays ?? readDisplays());
    if (!display) {
      stopFall();
      emitNow();
      syncGazePoll();
      return;
    }
    const grounded = groundBounds(before, [display], footInsetDip);
    const area = display.workArea;
    const minX = area.x;
    const maxX = area.x + area.width - grounded.width;
    let x = grounded.x;
    let y = before.y;
    velocityX = Math.min(720, Math.max(-720, velocityX * 0.45));
    velocityY = Math.min(600, Math.max(-420, velocityY * 0.35));

    if (landImmediately || reducedMotion || (y >= grounded.y - 1 && velocityY >= 0)) {
      stopFall();
      // 发布松手位置，让渲染器在贴地校正前判定真实的拖拽位移。
      if (!sameBounds(grounded, before)) emitNow();
      land(grounded);
      return;
    }

    let last = performance.now();
    fallTick = setInterval(() => {
      const now = performance.now();
      const dt = Math.min(now - last, 50) / 1000;
      last = now;
      velocityX *= Math.exp(-2.8 * dt);
      x += velocityX * dt;
      if (x < minX || x > maxX) {
        x = Math.min(maxX, Math.max(minX, x));
        velocityX *= -0.35;
      }
      if (Math.abs(velocityX) > 40) facing = velocityX < 0 ? 'left' : 'right';
      velocityY = Math.min(MAX_FALL_SPEED, velocityY + GRAVITY * dt);
      y += velocityY * dt;
      if (y < area.y) {
        y = area.y;
        velocityY = Math.max(0, velocityY);
      }

      const target = groundY(grounded, display, footInsetDip);
      if (y >= target) land({ ...grounded, x: Math.round(x), y: target });
      else {
        window.setPosition(Math.round(x), Math.round(y), false);
        scheduleSnapshot();
      }
    }, fallTickMs);
    emitNow();
    moveWindow({ ...grounded, x, y }, before);
  }

  function followCursor(cursor: Point): void {
    const start = dragStartCursor;
    if (start === null) return;
    const target = dragPosition(dragStartBounds, start, cursor);
    const next = roundRect({ ...dragStartBounds, ...target });
    const previous = currentBounds();
    const previousVelocity = velocityX;
    const previousVelocityY = velocityY;
    const now = performance.now();
    const elapsed = dragSample === null ? 0 : now - dragSample.time;
    if (dragSample !== null && elapsed > 0) {
      const dx = next.x - dragSample.x;
      const dy = next.y - dragSample.y;
      const weight = 1 - Math.exp(-elapsed / DRAG_SMOOTHING_MS);
      velocityX += ((dx * 1000) / elapsed - velocityX) * weight;
      velocityY += ((dy * 1000) / elapsed - velocityY) * weight;
      if (Math.abs(velocityX) < 1) velocityX = 0;
      if (Math.abs(velocityY) < 1) velocityY = 0;
      if (dx !== 0) facing = dx < 0 ? 'left' : 'right';
    }
    dragSample = { x: next.x, y: next.y, time: now };
    if (!sameBounds(next, previous)) {
      window.setBounds(next, false);
      // 拖拽跨屏后，拔屏事件可能早于下一次快照广播。
      currentDisplayId = selectDisplay(next, readDisplays())?.id;
    }
    if (
      !sameBounds(next, previous) ||
      velocityX !== previousVelocity ||
      velocityY !== previousVelocityY
    )
      scheduleSnapshot();
  }

  function stopWalk(): void {
    if (walkTick === null) return;
    walkTick = clearTimer(walkTick, 'interval');
    velocityX = 0;
    scheduleSnapshot();
    if (options.onGroundedPosition) reportGroundedPosition(buildSnapshot());
    syncGazePoll();
  }

  function walkTo(target: PetWalkTarget, speed = DEFAULT_WALK_SPEED): void {
    if (
      !isAlive() ||
      !window.isVisible() ||
      dragging ||
      interactive ||
      fallTick !== null ||
      reducedMotion
    )
      return;
    stopWalk();
    const bounds = currentBounds();
    const display = selectDisplay(bounds, readDisplays());
    if (!display) return;
    const route = walkPath(bounds, display, target, footInsetDip);
    if (!route) return;
    const { start, endX } = route;
    moveWindow(start, bounds);
    if (start.x === endX) {
      scheduleSnapshot();
      return;
    }

    const direction = Math.sign(endX - start.x);
    facing = direction < 0 ? 'left' : 'right';
    velocityX = direction * speed;
    let position = start.x;
    let time = performance.now();
    walkTick = setInterval(() => {
      const now = performance.now();
      const distance = Math.min(
        Math.abs(endX - position),
        (speed * Math.min(now - time, 80)) / 1000,
      );
      time = now;
      position += distance * direction;
      const nextX = Math.round(position);
      const current = currentBounds();
      const y = groundY(start, display, footInsetDip);
      if (nextX !== current.x || y !== current.y) window.setPosition(nextX, y, false);
      if (nextX === endX) stopWalk();
      else scheduleSnapshot();
    }, WALK_TICK_MS);
    syncGazePoll();
    scheduleSnapshot();
  }

  /** 即使几何未变，也要发布新的 DPI 和显示器数量。 */
  function recoverVisibility(displayChanged = false): void {
    if (!isAlive()) return;
    let targetDisplays = readDisplays();
    if (displayChanged) {
      const currentDisplay = targetDisplays.find((display) => display.id === currentDisplayId);
      targetDisplays = [currentDisplay ?? toDisplayLike(electron.screen.getPrimaryDisplay())];
    }
    stopWalk();
    if (dragging) {
      stopDrag({ landImmediately: true, targetDisplays });
      return;
    }
    land(groundBounds(currentBounds(), targetDisplays, footInsetDip));
  }

  function reassertTopmost(): void {
    if (
      !alwaysOnTop ||
      !allowOverFullscreen ||
      !isAlive() ||
      !window.isVisible() ||
      dragging ||
      window.isFocused?.()
    )
      return;
    window.setAlwaysOnTop?.(true, 'screen-saver');
    window.moveTop?.();
  }

  function publishCursor(point: PetCursorPoint): void {
    if (point?.x === lastCursor?.x && point?.y === lastCursor?.y) return;
    lastCursor = point;
    options.onCursor?.(point);
  }

  function pollCursor(): void {
    if (!isAlive() || !window.isVisible() || dragging) return;
    const bounds = currentBounds();
    const cursor = electron.screen.getCursorScreenPoint();
    const x = cursor.x - bounds.x;
    const y = cursor.y - bounds.y;
    publishCursor(x >= 0 && x < bounds.width && y >= 0 && y < bounds.height ? { x, y } : null);
  }

  function syncGazePoll(): void {
    const { onGaze } = options;
    if (!onGaze) return;
    if (!isAlive() || !window.isVisible() || dragging || walkTick || fallTick || reducedMotion) {
      gazePoll = clearTimer(gazePoll, 'interval');
      if (lastGaze !== null) {
        lastGaze = null;
        onGaze(null);
      }
      return;
    }
    gazePoll ??= setInterval(() => {
      const bounds = currentBounds();
      const cursor = electron.screen.getCursorScreenPoint();
      const x = quantizeGaze((cursor.x - (bounds.x + bounds.width * 0.5)) / 360);
      const y = quantizeGaze((bounds.y + bounds.height * 0.55 - cursor.y) / 260);
      if (lastGaze?.x === x && lastGaze.y === y) return;
      lastGaze = { x, y };
      onGaze(lastGaze);
    }, gazePollMs);
  }

  function startTopmostGuards(): void {
    if (!alwaysOnTop || !allowOverFullscreen || !isAlive() || !window.isVisible()) return;
    topmostGuard ??= setInterval(reassertTopmost, topmostGuardMs);
    if (options.onCursor && !dragging) cursorPoll ??= setInterval(pollCursor, cursorPollMs);
  }

  function stopCursorPoll(): void {
    cursorPoll = clearTimer(cursorPoll, 'interval');
    lastCursor = null;
  }

  function stopTopmostGuards(): void {
    topmostGuard = clearTimer(topmostGuard, 'interval');
    stopCursorPoll();
  }

  function applyTopmostPolicy(): void {
    if (!alwaysOnTop || !allowOverFullscreen) stopTopmostGuards();
    if (!alwaysOnTop) {
      window.setAlwaysOnTop?.(false);
      window.setVisibleOnAllWorkspaces?.(false);
      return;
    }
    window.setAlwaysOnTop?.(true, allowOverFullscreen ? 'screen-saver' : 'normal');
    window.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: allowOverFullscreen });
    startTopmostGuards();
  }

  function detachDisplayListeners(): void {
    const screenWithOff = electron.screen as unknown as {
      off?(event: string, listener: () => void): unknown;
    };
    if (typeof screenWithOff.off !== 'function') return;
    for (const { event, listener } of displayListeners) {
      screenWithOff.off(event, listener);
    }
    displayListeners.length = 0;
  }

  function handleReadyToShow(): void {
    if (!isAlive() || options.shouldShowOnReady?.() === false) return;
    // showInactive：显示时不抢当前应用的前台焦点。
    window.showInactive();
  }

  function handleBlur(): void {
    if (!isAlive()) return;
    stopWalk();
    releaseInteraction();
    stopDrag();
    reassertTopmost();
  }

  function handleHide(): void {
    if (!isAlive()) return;
    stopTopmostGuards();
    syncGazePoll();
    interactive = false;
    if (!dragging) applyClickThrough(true);
    recoverVisibility();
  }

  function handleClosed(): void {
    // 关闭后清理本地状态与计时器，并重置视线。
    disposed = true;
    walkTick = clearTimer(walkTick, 'interval');
    stopFall();
    clearDrag();
    stopTopmostGuards();
    snapshotTimer = clearTimer(snapshotTimer, 'timeout');
    interactive = false;
    detachDisplayListeners();
    syncGazePoll();
  }

  window.once('ready-to-show', handleReadyToShow);
  window.on('show', startTopmostGuards);
  window.on('show', syncGazePoll);
  window.on('blur', handleBlur);
  window.on('hide', handleHide);
  window.once('unresponsive', handleBlur);
  window.on('closed', handleClosed);

  // 屏幕被拔出、分辨率或缩放变化时，把窗口拉回可见区域。
  const displayEvents = electron.screen as unknown as {
    on?(event: string, listener: () => void): unknown;
  };
  const displayListeners: Array<{ event: string; listener: () => void }> = [];
  for (const event of ['display-removed', 'display-added', 'display-metrics-changed']) {
    const listener = (): void => {
      if (!disposed) recoverVisibility(true);
    };
    if (typeof displayEvents.on === 'function') {
      displayEvents.on(event, listener);
      displayListeners.push({ event, listener });
    }
  }

  // 加载失败不能让窗口静默空白：切到 error 状态并由主会话决定后续提示。
  const loadFile = window.loadFile;
  if (typeof loadFile === 'function') {
    void loadFile.call(window, options.rendererPath).catch(() => {
      if (disposed) return;
      state = 'error';
      scheduleSnapshot();
    });
  }

  applyTopmostPolicy();
  reportGroundedPosition(emitNow());

  const controller: PetWindowController = {
    window,
    getSnapshot(): PetSnapshot {
      // 实时读取窗口几何：窗口可能被 OS 直接移动，缓存值会过期。
      if (disposed && lastSnapshot !== null)
        return {
          ...lastSnapshot,
          dragging: false,
          clickThrough: true,
          velocityX: 0,
          velocityY: 0,
          locomotion: 'still',
        };
      return buildSnapshot();
    },
    setInteraction(next: boolean): void {
      if (!isAlive()) return;
      if (next) {
        if (!window.isVisible()) return;
        stopWalk();
        if (interactive && !dragging) return;
        interactive = true;
        if (!dragging) applyClickThrough(false);
        scheduleSnapshot();
        return;
      }
      releaseInteraction();
    },
    beginDrag(): void {
      if (!isAlive() || !window.isVisible() || dragging) return;
      stopWalk();
      stopFall();
      dragging = true;
      stopCursorPoll();
      syncGazePoll();
      dragStartBounds = currentBounds();
      dragStartCursor = readDragCursor();
      dragSample = { x: dragStartBounds.x, y: dragStartBounds.y, time: performance.now() };
      // 拖拽期间必须能接收鼠标事件，否则窗口无法跟随光标。
      applyClickThrough(false);
      dragTick = clearTimer(dragTick, 'interval');
      dragTick = setInterval(() => {
        if (!isAlive() || !dragStartCursor) return;
        const cursor = readDragCursor();
        if (cursor) followCursor(cursor);
        else stopDrag();
      }, dragTickMs);
      dragWatchdog = clearTimer(dragWatchdog, 'timeout');
      dragWatchdog = setTimeout(() => {
        dragWatchdog = null;
        stopDrag();
      }, dragTimeoutMs);
      // 立即通过有序快照流发布 dragging=true，保证极短点击也在松手帧前入队。
      emitNow();
    },
    endDrag(): void {
      if (disposed) return;
      stopDrag({ sampleCursor: true });
    },
    walkTo,
    stopWalk,
    setGroundInset(insetDip): void {
      if (!isAlive() || insetDip === footInsetDip) return;
      const previousInset = footInsetDip;
      footInsetDip = insetDip;
      if (dragging || fallTick !== null || walkTick !== null) return;
      const bounds = currentBounds();
      const display = selectDisplay(bounds, readDisplays());
      if (!display || bounds.y !== groundY(bounds, display, previousInset)) return;
      const y = groundY(bounds, display, footInsetDip);
      if (bounds.y === y) return;
      window.setPosition(bounds.x, y, false);
      scheduleSnapshot();
    },
    setReducedMotion(reduced): void {
      if (!isAlive()) return;
      reducedMotion = reduced;
      syncGazePoll();
      if (!reduced) return;
      if (fallTick !== null) recoverVisibility();
      stopWalk();
    },
    setTopmostPolicy(policy): void {
      if (
        !isAlive() ||
        (alwaysOnTop === policy.alwaysOnTop && allowOverFullscreen === policy.allowOverFullscreen)
      )
        return;
      alwaysOnTop = policy.alwaysOnTop;
      allowOverFullscreen = policy.allowOverFullscreen;
      applyTopmostPolicy();
    },
    setState(next: PetState): void {
      if (disposed) return;
      if (!isPetState(next)) return;
      if (next === state) return;
      state = next;
      scheduleSnapshot();
    },
    dispose(): void {
      if (disposed) return;
      handleClosed();
      if (!window.isDestroyed()) window.destroy();
    },
  };

  return controller;
}
