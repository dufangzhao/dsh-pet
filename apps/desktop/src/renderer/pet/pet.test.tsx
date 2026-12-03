import { readFileSync } from 'node:fs';
import type * as ReactModule from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  PET_STATES,
  makeError,
  type CompanionMessage,
  type CompanionPetInteractionCommand,
  type CompanionSnapshot,
  type DesktopCompanionBridge,
  type DesktopCompanionState,
  type PetCursorPoint,
  type PetPrototypeBridge,
  type PetSnapshot,
} from '@pet/contracts';

import type { ConsoleVoice } from '../console/use-console-voice.js';
import { byTestId, flush, maybeTestId, mount, textOf } from '../shared/renderer-test-harness.js';
import {
  HoverTracker,
  NATIVE_POINTER_GRACE_MS,
  PetApp,
  avatarKeyAction,
  composerDismisses,
  continueFirstRun,
  createPetInteractionSession,
  gestureAfterDrag,
  presetPolicyCommand,
  processDragSnapshot,
  reconcileHover,
  subscribeCursorHover,
  workspaceMenu,
  type PressRecord,
} from './App.js';
import { PetAvatar } from './PetAvatar.js';
import { PetBubble } from './PetBubble.js';
import { PetComposer } from './PetComposer.js';
import { PetMenu } from './PetMenu.js';
import { PetTools } from './PetTools.js';
import * as avatarScriptPlayer from './avatar-script-player.js';
import { PET_COPY, stateBubble } from './copy.js';
import { PET_INTERACTION_MIN_GAP_MS, PetInteractionReporter } from './pet-interaction.js';
import { DRAG_SLOP_DIP } from './pet-gesture.js';
import { VoiceModelField } from './VoiceSetupStep.js';
import { PetDragController, RENDERER_DRAG_TIMEOUT_MS } from './drag-controller.js';
import {
  avatarHitShapes,
  expandHitRect,
  isPointInHitShapes,
  isPointInteractive,
  mapViewBox,
  toHitRect,
} from './hit-regions.js';
import {
  callBridge,
  describeBridgeError,
  isPetPrototypeBridge,
  readBridge,
} from './use-pet-bridge.js';

vi.mock('react', async (importOriginal) => {
  const { mockRendererReact } = await import('../shared/renderer-test-harness.js');
  return mockRendererReact(await importOriginal<typeof ReactModule>());
});

function markup(element: React.ReactElement): string {
  return renderToStaticMarkup(element);
}

/** 按 data-testid 取出真实渲染出来的标签，用于断言 disabled 之类逐元素属性。 */
function tag(html: string, testId: string): string {
  const match = new RegExp('<[a-z]+[^>]*data-testid="' + testId + '"[^>]*>').exec(html);
  expect(match, '找不到 data-testid=' + testId + ' 的元素').not.toBeNull();
  return match?.[0] ?? '';
}

describe('全屏光标和拖拽回执', () => {
  it('光标回退进入和离场会更新命中，拖拽捕获期间忽略回退事件', () => {
    const shapes = [
      { kind: 'rect' as const, ...toHitRect({ left: 20, top: 20, width: 40, height: 40 }) },
    ];
    const session = createPetInteractionSession({
      beginDrag: vi.fn(),
      endDrag: vi.fn(),
      setInteraction: vi.fn(),
      collectHitShapes: () => shapes,
      onDraggingChange: vi.fn(),
      isUnmounting: () => false,
    });
    let emit: (point: PetCursorPoint) => void = () => undefined;
    const revealed = vi.fn();
    const off = vi.fn();
    const unsubscribe = subscribeCursorHover({
      onCursor: (listener) => {
        emit = listener;
        return off;
      },
      readSession: () => session,
      move: (point) => {
        session.tracker.move(point, shapes);
        revealed(session.tracker.hit);
      },
      leave: () => {
        session.tracker.leave();
        revealed(false);
      },
      nativeRemainingMs: () => 0,
      lastNativeAt: () => -Infinity,
    });
    emit({ x: 30, y: 30 });
    expect(session.tracker.interactive).toBe(true);
    expect(session.begin({ button: 0, pointerId: 1 }, null)).toBe(true);
    emit({ x: 5, y: 5 });
    emit(null);
    expect(session.tracker.lastPoint).toEqual({ x: 30, y: 30 });
    expect(revealed).toHaveBeenCalledTimes(1);
    session.end('pointerup');
    emit(null);
    expect(session.tracker.lastPoint).toBeNull();
    expect(session.tracker.interactive).toBe(false);
    expect(revealed.mock.calls).toEqual([[true], [false]]);
    unsubscribe();
    expect(off).toHaveBeenCalledOnce();
    session.dispose();
  });

  it('以松手快照的最终坐标分类，回落到地面不会吞掉原地点击', () => {
    const before = { x: 20, y: 80, width: 380, height: 420 };
    const press = {
      at: 0,
      releasedAt: 100,
      before,
      startedDrag: true,
      dragBounds: null,
      zone: 'head',
    } as const;
    const pressed = gestureAfterDrag(
      press,
      { dragging: true, locomotion: 'still', bounds: { ...before, x: before.x - 1 } },
      10,
    ).next!;
    // 松手快照：主进程补采后仍在原地（1 DIP 微抖），但松手那一刻刚好触发回落。
    const released = { ...before, x: before.x - 1 };
    const pending = gestureAfterDrag(
      pressed,
      { dragging: false, locomotion: 'falling', bounds: released },
      100,
    );
    expect(pending).toMatchObject({ gesture: null, next: { releaseBounds: released } });
    // 后续下落帧把 snapshot.bounds 继续下移：判定仍用钉住的松手坐标。
    const landed = {
      dragging: false,
      locomotion: 'still',
      bounds: { ...released, y: before.y + 60 },
    } as const;
    expect(gestureAfterDrag(pending.next!, landed, 500)).toMatchObject({
      gesture: 'poke',
      zone: 'head',
    });
    const moved = gestureAfterDrag(
      press,
      { dragging: true, locomotion: 'still', bounds: { ...before, y: before.y - 50 } },
      20,
    ).next!;
    const dropped = gestureAfterDrag(
      moved,
      { dragging: false, locomotion: 'falling', bounds: { ...before, y: before.y - 50 } },
      100,
    );
    expect(dropped.gesture).toBe('drag');
  });
});

describe('文案与状态标识', () => {
  it('五种状态都有面向用户的中文气泡文案', () => {
    expect(PET_STATES).toEqual(['idle', 'listening', 'thinking', 'replying', 'error']);
    for (const state of PET_STATES) {
      expect(stateBubble(state)).not.toBe('');
    }
  });

  it('产品文案里没有开发期的模拟或预览说明', () => {
    const copy = JSON.stringify(PET_COPY);
    expect(copy).not.toContain('M0');
    expect(copy).not.toMatch(/模拟/);
  });
});

describe('矩形命中区（面板按钮等真实矩形）', () => {
  const panel = toHitRect({ left: 20, top: 240, width: 300, height: 140 });

  it('按钮矩形内判定为可交互', () => {
    expect(isPointInteractive({ x: 100, y: 300 }, [panel])).toBe(true);
  });

  it('矩形外的空白判定为穿透', () => {
    expect(isPointInteractive({ x: 5, y: 5 }, [panel])).toBe(false);
  });

  it('边缘留少量余量，避免 1px 抖动', () => {
    expect(expandHitRect(panel, 4).right).toBe(324);
    expect(isPointInteractive({ x: 322, y: 300 }, [panel])).toBe(true);
    expect(isPointInteractive({ x: 330, y: 300 }, [panel])).toBe(false);
  });

  it('多个矩形取并集', () => {
    const quit = toHitRect({ left: 20, top: 400, width: 120, height: 32 });
    expect(isPointInteractive({ x: 100, y: 300 }, [panel, quit])).toBe(true);
    // 380 距面板下沿 380 只有 0，仍落在 4px 余量内，因此用更远的 392 验证间隙。
    expect(isPointInteractive({ x: 100, y: 392 }, [panel, quit])).toBe(false);
    expect(isPointInteractive({ x: 60, y: 410 }, [panel, quit])).toBe(true);
  });

  it('没有命中区时永远穿透', () => {
    expect(isPointInteractive({ x: 100, y: 100 }, [])).toBe(false);
  });

  it('整个角色容器（含气泡）的矩形不再是命中依据', () => {
    // 这是主会话指出的旧缺陷：外接矩形会把气泡与透明角也算成可交互。
    const container = { left: 12, top: 8, width: 356, height: 300 };
    const containerRect = toHitRect(container);
    // 容器矩形本身会命中外接框内的任意点……
    expect(isPointInteractive({ x: 20, y: 20 }, [containerRect])).toBe(true);
    // ……但角色真实命中形状不会，透明角必须穿透。
    const shapes = avatarHitShapes(container);
    expect(isPointInHitShapes({ x: 20, y: 20 }, shapes)).toBe(false);
    expect(isPointInHitShapes({ x: 190, y: 84 }, shapes)).toBe(true);
  });
});

describe('圆角气泡命中跟随实际绘制面', () => {
  const surface = {
    kind: 'roundedRect' as const,
    left: 10,
    top: 20,
    right: 256,
    bottom: 80,
    radius: 18,
  };
  it('正文与边线命中，四个透明角保持穿透', () => {
    expect(isPointInHitShapes({ x: 100, y: 45 }, [surface], 0)).toBe(true);
    expect(isPointInHitShapes({ x: 28, y: 20 }, [surface], 0)).toBe(true);
    for (const point of [
      { x: 11, y: 21 },
      { x: 255, y: 21 },
      { x: 11, y: 79 },
      { x: 255, y: 79 },
    ])
      expect(isPointInHitShapes(point, [surface])).toBe(false);
  });
  it('滚出内容视口的部分不会继续挡住透明窗口', () => {
    const clipped = { ...surface, clip: { left: 20, top: 30, right: 240, bottom: 70 } };
    expect(isPointInHitShapes({ x: 100, y: 25 }, [surface], 0)).toBe(true);
    expect(isPointInHitShapes({ x: 100, y: 25 }, [clipped], 0)).toBe(false);
    expect(isPointInHitShapes({ x: 100, y: 45 }, [clipped], 0)).toBe(true);
  });
  it('缩回后的边界不再覆盖原来的可点位置', () => {
    const point = { x: 245, y: 45 };
    expect(isPointInHitShapes(point, [surface], 0)).toBe(true);
    expect(isPointInHitShapes(point, [{ ...surface, right: 226, radius: 15 }], 0)).toBe(false);
  });
});

describe('角色命中区使用真实绘制形状，而不是外接矩形', () => {
  /** 与 PetAvatar 的 CSS 尺寸一致：152×152 的 viewBox 正方形。 */
  const rect = { left: 20, top: 10, width: 152, height: 152 };
  const shapes = avatarHitShapes(rect);

  it('躯干中心命中', () => {
    expect(isPointInHitShapes({ x: 96, y: 86 }, shapes)).toBe(true);
  });

  it('外接矩形的四个透明角一律穿透', () => {
    // 152 的方框里，(20,10) 是左上角，角色身体是居中的椭圆，这里完全透明。
    expect(isPointInHitShapes({ x: 22, y: 12 }, shapes)).toBe(false);
    expect(isPointInHitShapes({ x: 170, y: 12 }, shapes)).toBe(false);
    expect(isPointInHitShapes({ x: 22, y: 158 }, shapes)).toBe(false);
    expect(isPointInHitShapes({ x: 170, y: 158 }, shapes)).toBe(false);
  });

  it('耳朵的三角区域命中，耳朵外侧的空白穿透', () => {
    // viewBox 坐标 (50, 26) 落在左耳三角形内。
    const earPoint = { x: rect.left + 50, y: rect.top + 26 };
    expect(isPointInHitShapes(earPoint, shapes)).toBe(true);
    // (20, 20) 在左耳左侧、躯干上方的空白里。
    expect(isPointInHitShapes({ x: rect.left + 12, y: rect.top + 20 }, shapes)).toBe(false);
  });

  it('viewBox 等比缩放并居中，映射与浏览器 preserveAspectRatio 一致', () => {
    const mapping = mapViewBox({ left: 0, top: 0, width: 320, height: 160 });
    expect(mapping.scale).toBe(1);
    // 宽 320 高 160 的框里，160×160 的 viewBox 水平居中。
    expect(mapping.left).toBe(80);
    expect(mapping.top).toBe(0);
  });

  it('零尺寸元素不产生任何命中区', () => {
    expect(avatarHitShapes({ left: 0, top: 0, width: 0, height: 0 })).toEqual([]);
    expect(isPointInHitShapes({ x: 0, y: 0 }, [])).toBe(false);
  });
});

describe('拖拽控制器：六条结束路径都要释放', () => {
  function make() {
    const calls: string[] = [];
    const captured: number[] = [];
    const released: number[] = [];
    const target = {
      setPointerCapture(pointerId: number): void {
        captured.push(pointerId);
      },
      releasePointerCapture(pointerId: number): void {
        released.push(pointerId);
      },
    };
    const active: boolean[] = [];
    const controller = new PetDragController({
      bridge: {
        beginDrag: () => calls.push('begin'),
        endDrag: () => calls.push('end'),
      },
      onActiveChange: (value) => active.push(value),
    });
    return { controller, calls, captured, released, target, active };
  }

  it('开始拖拽时捕获指针并只调用一次 beginDrag', () => {
    const { controller, calls, captured, target, active } = make();
    expect(controller.begin({ button: 0, pointerId: 7 }, target)).toBe(true);
    expect(controller.isActive()).toBe(true);
    expect(calls).toEqual(['begin']);
    expect(captured).toEqual([7]);
    expect(active).toEqual([true]);
    controller.dispose();
  });

  it('非主键不开始拖拽', () => {
    const { controller, calls, target } = make();
    expect(controller.begin({ button: 2, pointerId: 7 }, target)).toBe(false);
    expect(controller.isActive()).toBe(false);
    expect(calls).toEqual([]);
  });

  it('重复 begin 不会重复上报主进程', () => {
    const { controller, calls, target } = make();
    controller.begin({ button: 0, pointerId: 1 }, target);
    controller.begin({ button: 0, pointerId: 2 }, target);
    expect(calls).toEqual(['begin']);
    controller.dispose();
  });

  it.each([
    ['pointerup', () => 'pointerup' as const],
    ['pointercancel', () => 'pointercancel' as const],
    ['lostpointercapture', () => 'lostpointercapture' as const],
    ['blur', () => 'blur' as const],
    ['escape', () => 'escape' as const],
  ])('结束路径 %s 恰好调用一次 endDrag 并释放捕获', (_name, reason) => {
    const { controller, calls, released, target, active } = make();
    controller.begin({ button: 0, pointerId: 3 }, target);
    controller.end(reason());
    expect(calls).toEqual(['begin', 'end']);
    expect(released).toEqual([3]);
    expect(controller.isActive()).toBe(false);
    expect(active).toEqual([true, false]);
    // 再结束一次不应重复调用。
    controller.end(reason());
    expect(calls).toEqual(['begin', 'end']);
    controller.dispose();
  });

  it('超时自动结束拖拽', () => {
    vi.useFakeTimers();
    try {
      const { controller, calls, target } = make();
      controller.begin({ button: 0, pointerId: 4 }, target);
      vi.advanceTimersByTime(RENDERER_DRAG_TIMEOUT_MS - 1);
      expect(controller.isActive()).toBe(true);
      vi.advanceTimersByTime(1);
      expect(controller.isActive()).toBe(false);
      expect(calls).toEqual(['begin', 'end']);
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('卸载 dispose 也会结束拖拽，不留计时器', () => {
    vi.useFakeTimers();
    try {
      const { controller, calls, target } = make();
      controller.begin({ button: 0, pointerId: 5 }, target);
      controller.dispose();
      expect(calls).toEqual(['begin', 'end']);
      vi.advanceTimersByTime(RENDERER_DRAG_TIMEOUT_MS * 2);
      expect(calls).toEqual(['begin', 'end']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('beginDrag 抛错时不进入拖拽态，避免本地与主进程状态分裂', () => {
    const active: boolean[] = [];
    const controller = new PetDragController({
      bridge: {
        beginDrag: () => {
          throw new Error('ipc down');
        },
        endDrag: () => {
          throw new Error('ipc down');
        },
      },
      onActiveChange: (value) => active.push(value),
    });
    expect(controller.begin({ button: 0, pointerId: 11 }, null)).toBe(false);
    expect(controller.isActive()).toBe(false);
    expect(active).toEqual([true, false]);
    expect(() => controller.end('pointerup')).not.toThrow();
  });

  it('beginDrag 抛错时归还已经取得的 pointer capture', () => {
    // 回归：捕获成功、主进程 beginDrag 失败时，若不释放捕获，
    // 元素会继续独占该指针，后续 pointerup 被重定向到它，窗口卡在拖拽态。
    const captured: number[] = [];
    const released: number[] = [];
    const target = {
      setPointerCapture(pointerId: number): void {
        captured.push(pointerId);
      },
      releasePointerCapture(pointerId: number): void {
        released.push(pointerId);
      },
    };
    const calls: string[] = [];
    const controller = new PetDragController({
      bridge: {
        beginDrag: () => {
          calls.push('begin');
          throw new Error('ipc down');
        },
        endDrag: () => calls.push('end'),
      },
    });

    expect(controller.begin({ button: 0, pointerId: 21 }, target)).toBe(false);
    expect(captured).toEqual([21]);
    expect(released).toEqual([21]);
    expect(controller.isActive()).toBe(false);
    // 主进程从未进入拖拽态，因此不能补一次 endDrag。
    expect(calls).toEqual(['begin']);
    expect(controller.endReason()).toBeNull();
  });

  it('捕获本身就失败时，beginDrag 抛错不再重复释放', () => {
    const released: number[] = [];
    const target = {
      setPointerCapture(): void {
        throw new Error('not in document');
      },
      releasePointerCapture(pointerId: number): void {
        released.push(pointerId);
      },
    };
    const controller = new PetDragController({
      bridge: {
        beginDrag: () => {
          throw new Error('ipc down');
        },
        endDrag: () => undefined,
      },
    });
    expect(controller.begin({ button: 0, pointerId: 22 }, target)).toBe(false);
    // 从未捕获成功，就不该假装释放。
    expect(released).toEqual([]);
    expect(controller.isActive()).toBe(false);
  });

  it('beginDrag 抛错后释放失败也不掩盖原始失败，且状态机已复位', () => {
    const target = {
      setPointerCapture(): void {},
      releasePointerCapture(): void {
        throw new Error('already released');
      },
    };
    const active: boolean[] = [];
    const controller = new PetDragController({
      bridge: {
        beginDrag: () => {
          throw new Error('ipc down');
        },
        endDrag: () => undefined,
      },
      onActiveChange: (value) => active.push(value),
    });
    expect(() => controller.begin({ button: 0, pointerId: 23 }, target)).not.toThrow();
    expect(controller.isActive()).toBe(false);
    expect(active).toEqual([true, false]);
    // 复位之后可以重新开始，不会永久卡死。
    const ok = new PetDragController({ bridge: { beginDrag: () => {}, endDrag: () => {} } });
    expect(ok.begin({ button: 0, pointerId: 24 }, null)).toBe(true);
    ok.dispose();
  });

  it('记录结束原因，便于排查拖拽为什么中断', () => {
    const { controller, target } = make();
    controller.begin({ button: 0, pointerId: 12 }, target);
    expect(controller.endReason()).toBeNull();
    controller.end('lostpointercapture');
    expect(controller.endReason()).toBe('lostpointercapture');
  });

  it('捕获/释放抛错不影响状态机', () => {
    const calls: string[] = [];
    const controller = new PetDragController({
      bridge: {
        beginDrag: () => calls.push('begin'),
        endDrag: () => calls.push('end'),
      },
    });
    const throwing = {
      setPointerCapture(): void {
        throw new Error('not in document');
      },
      releasePointerCapture(): void {
        throw new Error('already released');
      },
    };
    expect(() => controller.begin({ button: 0, pointerId: 9 }, throwing)).not.toThrow();
    expect(() => controller.end('pointerup')).not.toThrow();
    expect(calls).toEqual(['begin', 'end']);
  });
});

describe('桥失败不再静默', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const baseSnapshot: PetSnapshot = {
    state: 'idle',
    bounds: { x: 0, y: 0, width: 380, height: 420 },
    displayId: 1,
    displayCount: 1,
    scaleFactor: 1,
    clickThrough: true,
    dragging: false,
    velocityX: 0,
    velocityY: 0,
    locomotion: 'still',
    facing: 'left',
  };

  function makeBridge(overrides: Partial<Record<string, unknown>> = {}): PetPrototypeBridge {
    return {
      version: 1,
      getSnapshot: () => Promise.resolve({ ok: true as const, value: baseSnapshot }),
      setInteraction: () => Promise.resolve({ ok: true as const, value: baseSnapshot }),
      beginDrag: () => Promise.resolve({ ok: true as const, value: baseSnapshot }),
      endDrag: () => Promise.resolve({ ok: true as const, value: baseSnapshot }),
      previewState: () => Promise.resolve({ ok: true as const, value: baseSnapshot }),
      quit: () => Promise.resolve({ ok: true as const, value: null }),
      onSnapshot: () => () => {},
      ...overrides,
    } as unknown as PetPrototypeBridge;
  }

  it('callBridge 在 ok:false 时上报失败而不是静默忽略', async () => {
    const errors: string[] = [];
    const values: unknown[] = [];
    await callBridge(
      makeBridge(),
      () => Promise.resolve({ ok: false as const, error: 'untrusted-sender' }),
      (message) => errors.push(message),
      (value) => values.push(value),
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBe(describeBridgeError('untrusted-sender', ''));
    expect(values).toEqual([]);
  });

  it('callBridge 在 Promise 抛错时上报失败', async () => {
    const errors: string[] = [];
    await callBridge(
      makeBridge(),
      () => Promise.reject(new Error('boom')),
      () => errors.push('failed'),
      () => undefined,
    );
    expect(errors).toEqual(['failed']);
  });

  it('callBridge 在桥缺失时安全空操作', async () => {
    const errors: string[] = [];
    await callBridge(
      null,
      () => Promise.resolve({ ok: true as const, value: null }),
      () => errors.push('failed'),
      () => undefined,
    );
    expect(errors).toEqual([]);
  });

  it('三个契约错误码各有面向用户的中文提示', () => {
    for (const code of ['invalid-request', 'untrusted-sender', 'unavailable']) {
      const text = describeBridgeError(code, 'fallback');
      expect(text).not.toBe('fallback');
      expect(text.length).toBeGreaterThan(8);
    }
    expect(describeBridgeError('something-else', 'fallback')).toBe('fallback');
  });

  it('退出失败时给出提示文案', () => {
    expect(PET_COPY.quitFailed).toContain('退出');
    expect(PET_COPY.quitFailed).not.toBe(PET_COPY.bridgeError);
  });
});

describe('窗口桥校验', () => {
  const valid = {
    version: 1,
    getSnapshot: () => Promise.resolve({ ok: true, value: null }),
    setInteraction: () => Promise.resolve({ ok: true, value: null }),
    beginDrag: () => Promise.resolve({ ok: true, value: null }),
    endDrag: () => Promise.resolve({ ok: true, value: null }),
    previewState: () => Promise.resolve({ ok: true, value: null }),
    quit: () => Promise.resolve({ ok: true, value: null }),
    onSnapshot: () => () => {},
  } as unknown as PetPrototypeBridge;

  it('接受符合契约的桥', () => {
    expect(isPetPrototypeBridge(valid)).toBe(true);
  });

  it('拒绝版本不对或缺少方法的对象', () => {
    expect(isPetPrototypeBridge({ ...valid, version: 2 })).toBe(false);
    expect(isPetPrototypeBridge({ ...valid, quit: undefined })).toBe(false);
    expect(isPetPrototypeBridge({ ...valid, onSnapshot: 1 })).toBe(false);
    expect(isPetPrototypeBridge(null)).toBe(false);
    expect(isPetPrototypeBridge('pet')).toBe(false);
  });

  it('没有 window.pet 时返回 null，页面不崩', () => {
    expect(readBridge({})).toBeNull();
    expect(readBridge({ pet: {} })).toBeNull();
    expect(readBridge({ pet: valid })).toBe(valid);
  });
});

describe('角色渲染', () => {
  it('渲染原创 SVG 并带稳定 testid', () => {
    const html = markup(<PetAvatar state="idle" />);
    expect(html).toContain('data-testid="pet-avatar"');
    expect(html).toContain('data-state="idle"');
    expect(html).toContain('role="button"');
    expect(html).toContain('tabindex="0"');
    // 不使用远端资源：除 SVG 命名空间外没有 http(s) 引用，也没有 <image> 标签。
    expect(html.replace(/xmlns="http:\/\/www\.w3\.org\/2000\/svg"/g, '')).not.toMatch(/https?:/);
    expect(html).not.toContain('<image');
    expect(html).not.toMatch(/url\(['"]?https?:/);
  });

  it.each(PET_STATES)('状态 %s 有独立的外观钩子', (state) => {
    const html = markup(<PetAvatar state={state} />);
    expect(html).toContain(`pet-avatar--${state}`);
  });

  it('平时不画腮红，只有短时表情才画出来', () => {
    const neutral = markup(<PetAvatar state="idle" />);
    expect(neutral).toContain('data-expression="neutral"');
    // 红晕是一次回应，不是角色一直带着的妆：没戳过就不该有这两个椭圆。
    expect(neutral).not.toContain('pet-avatar__blush');

    const blush = markup(<PetAvatar state="idle" expression="blush" />);
    expect(blush).toContain('data-expression="blush"');
    expect(blush.match(/pet-avatar__blush/g)?.length).toBe(2);
  });
});

describe('气泡、提示与菜单', () => {
  it('气泡用 status 角色播报状态文案', () => {
    const html = markup(<PetBubble state="thinking" text={PET_COPY.stateBubbles.thinking} />);
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain(PET_COPY.stateBubbles.thinking);
  });

  it('气泡优先显示宿主给的真实文本', () => {
    const html = markup(<PetBubble state="listening" text="今天阴天，适合写代码。" />);
    expect(html).toContain('今天阴天，适合写代码。');
    expect(html).toContain('role="status"');
    expect(markup(<PetBubble state="listening" text={null} />)).toBe('');
  });

  it('普通气泡邀请的文字入口独立于状态播报，并可收起', () => {
    const html = markup(
      <PetBubble
        state="idle"
        text="可以接入 QQ。"
        lifetimeMs={null}
        action={{ label: '打开 QQ 设置', opening: false, error: null, onActivate: () => {} }}
      />,
    );
    const statusEnd = html.indexOf('</span></span>');
    const action = html.indexOf('class="pet-bubble__action"');
    expect(html).toContain('aria-label="可以接入 QQ。"');
    expect(statusEnd).toBeGreaterThan(html.indexOf('role="status"'));
    expect(action).toBeGreaterThan(statusEnd);
    expect(html).toContain('>打开 QQ 设置</button>');
    expect(html).toContain('aria-label="收起气泡"');
  });

  it('回复附件挂在正文之后，只有附件时气泡也仍然显示', () => {
    const html = markup(
      <PetBubble
        state="replying"
        text="验收清单在这里。"
        lifetimeMs={null}
        composer={
          <ul data-testid="pet-reply-materials">
            <li>验收清单.md</li>
          </ul>
        }
      />,
    );
    expect(html.indexOf('data-testid="pet-reply-materials"')).toBeGreaterThan(
      html.indexOf('验收清单在这里。'),
    );
    expect(html).toContain('data-compose="true"');
    // 只有附件、没有正文时气泡仍要出来，否则用户看不到可保存的文件。
    expect(
      markup(
        <PetBubble
          state="replying"
          text={null}
          lifetimeMs={null}
          composer={<ul data-testid="pet-reply-materials" />}
        />,
      ),
    ).toContain('data-testid="pet-bubble"');
  });

  it('必答的部署问题不给收起按钮，避免跳过首用', () => {
    const required = markup(
      <PetBubble state="idle" text="要在哪里运行 Agent？" lifetimeMs={null} closable={false} />,
    );
    expect(required).not.toContain('aria-label="收起气泡"');
    expect(required).not.toContain('pet-bubble-dismiss');
    expect(markup(<PetBubble state="idle" text="你好" lifetimeMs={null} />)).toContain(
      'pet-bubble-dismiss',
    );
  });

  it('菜单只有真实入口：设置、聊天、明暗、音效、停止这次回应与退出', () => {
    const html = markup(
      <PetMenu
        name="小蓝"
        connectionLabel="已连接"
        canStop
        stopping={false}
        onStop={() => {}}
        appearance="light"
        onToggleAppearance={() => {}}
        soundEnabled
        onToggleSound={() => {}}
        chatOpen={false}
        onChat={() => {}}
        quitDisabled={false}
        onQuit={() => {}}
      />,
    );
    expect(html).toContain('data-testid="pet-menu"');
    expect(html).toContain('data-testid="pet-name"');
    expect(html).toContain('小蓝');
    expect(html).toContain('已连接');
    for (const id of ['pet-settings', 'pet-stop', 'pet-quit', 'pet-menu-chat']) {
      expect(html).toContain(`data-testid="${id}"`);
    }
    // 共享组合里没有的旧入口一个都不留：暂停、引导、语音、装扮、模型与插件设置。
    for (const id of [
      'pet-menu-pause',
      'pet-guide',
      'pet-menu-voice',
      'pet-menu-appearance',
      'pet-menu-model-row',
      'pet-menu-model-toggle',
      'pet-menu-plugin-settings',
    ]) {
      expect(html).not.toContain(`data-testid="${id}"`);
    }
    expect(html).not.toContain('data-testid="state-idle"');
    expect(html).toContain('data-testid="pet-menu-more"');
  });

  it('宿主说不能停时不画停止按钮，没读到名字就留空，不可用的入口禁用', () => {
    const html = markup(
      <PetMenu name={null} canStop={false} stopping={false} quitDisabled onQuit={() => {}} />,
    );
    expect(html).not.toContain('data-testid="pet-stop"');
    expect(html).not.toContain('data-testid="pet-name"');
    expect(tag(html, 'pet-quit')).toContain('disabled');
    // 没有连接、没有本机呈现时，聊天与明暗都按不动，也不谎称可用。
    expect(tag(html, 'pet-menu-chat')).toContain('disabled');
    expect(tag(html, 'pet-menu-theme')).toContain('disabled');
  });

  it('空白不给发送，连不上服务时草稿照样能编辑并留着', () => {
    const ready = markup(<PetComposer canSend sending={false} onSend={async () => true} />);
    expect(tag(ready, 'pet-composer-input')).not.toContain('disabled');
    expect(tag(ready, 'pet-composer-send')).toContain('disabled');
    expect(ready).toContain(PET_COPY.sendPlaceholder);
    expect(ready).not.toContain('data-testid="pet-composer-reason"');

    const reason = '连接断开时不能发送，先重新连接。';
    const blocked = markup(
      <PetComposer
        canSend={false}
        sending={false}
        blockedReason={reason}
        disconnected
        onSend={async () => true}
      />,
    );
    const indicator = tag(blocked, 'pet-composer-reason');
    expect(blocked).toContain('data-icon="link-off"');
    expect(tag(blocked, 'pet-composer-input')).not.toContain('disabled');
    expect(tag(blocked, 'pet-composer-input')).toContain('rows="1"');
    expect(tag(blocked, 'pet-composer-send')).toContain('disabled');
    expect(indicator).toContain(`aria-label="${reason}"`);
    expect(indicator).toContain('tabindex="0"');
    expect(blocked).toContain(`role="tooltip">${reason}</div>`);
  });

  it('有可用语音控制器时才画麦克风；录音中换成停止格并显示活动条', () => {
    const quiet = markup(<PetComposer canSend sending={false} onSend={async () => true} />);
    expect(quiet).not.toContain('data-testid="pet-composer-voice"');
    expect(quiet).not.toContain('data-testid="pet-composer-voice-bar"');
    expect(quiet).not.toContain('data-testid="voice-input"');

    const controller = {
      state: {
        phase: 'idle',
        intent: null,
        preview: null,
        submitting: null,
        error: null,
        notice: null,
        release: 'settled',
      },
      view: null,
      mode: 'review',
      hint: '说一句话，结束后先预览',
      rules: { ok: true, reason: null },
      level: 0,
      reload() {},
      recover() {},
      start() {},
      finish() {},
      cancel() {},
      send() {},
      edit() {},
    } as unknown as NonNullable<Parameters<typeof PetComposer>[0]['voice']>;

    const voiced = markup(
      <PetComposer canSend sending={false} onSend={async () => true} voice={controller} />,
    );
    // 纯图标没有可见文字：模式与后果必须在点击前由名称说清。
    expect(tag(voiced, 'pet-composer-voice')).toContain(
      'aria-label="语音输入（录完先预览，说一句话，结束后先预览）"',
    );
    expect(tag(voiced, 'pet-composer-voice')).toContain(
      'title="语音输入（录完先预览，说一句话，结束后先预览）"',
    );
    expect(tag(voiced, 'pet-composer-voice')).not.toContain('disabled');
    // 空闲时条不渲染，也不再有旧 VoiceInput 的独立区域。
    expect(voiced).not.toContain('data-testid="pet-composer-voice-bar"');
    expect(voiced).not.toContain('data-testid="voice-input"');
    expect(voiced).not.toContain('pet-composer__voice"');
    // 语音与打字并行：录音入口出现时，文本输入和发送仍在。
    expect(voiced).toContain('data-testid="pet-composer-input"');
    expect(voiced).toContain('data-testid="pet-composer-send"');

    const recording = markup(
      <PetComposer
        canSend
        sending={false}
        onSend={async () => true}
        voice={{ ...controller, state: { ...controller.state, phase: 'recording' } }}
      />,
    );
    expect(tag(recording, 'pet-composer-voice')).toContain('data-recording="true"');
    expect(tag(recording, 'pet-composer-voice')).toContain('aria-label="结束并预览"');
    expect(tag(recording, 'pet-composer-voice')).toContain('title="结束并预览"');
    expect(recording).toContain('data-testid="pet-composer-voice-bar"');
    expect(recording).toContain('data-testid="pet-voice-finish"');
    expect(tag(recording, 'pet-voice-finish')).toContain('aria-label="结束并预览"');
    expect(/data-testid="pet-voice-state"[^>]*>([^<]*)</.exec(recording)?.[1]).toBe('正在录音');
  });

  it('直接发送模式在录音开始前就说清「录完直接发送」与 20 秒上限', () => {
    const controller = {
      state: {
        phase: 'idle',
        intent: null,
        preview: null,
        submitting: null,
        error: null,
        notice: null,
        release: 'settled',
      },
      view: null,
      mode: 'send',
      hint: '最多录 20 秒，到时自动结束并发送。',
      rules: { ok: true, reason: null },
      level: 0,
      reload() {},
      recover() {},
      start() {},
      finish() {},
      cancel() {},
      send() {},
      edit() {},
    } as unknown as NonNullable<Parameters<typeof PetComposer>[0]['voice']>;
    const voiced = markup(
      <PetComposer canSend sending={false} onSend={async () => true} voice={controller} />,
    );
    expect(tag(voiced, 'pet-composer-voice')).toContain(
      'aria-label="语音输入（录完直接发送，最多录 20 秒，到时自动结束并发送。）"',
    );
    const recording = markup(
      <PetComposer
        canSend
        sending={false}
        onSend={async () => true}
        voice={{ ...controller, state: { ...controller.state, phase: 'recording' } }}
      />,
    );
    expect(tag(recording, 'pet-composer-voice')).toContain('aria-label="结束并发送"');
    expect(tag(recording, 'pet-voice-finish')).toContain('aria-label="结束并发送"');
  });

  it('语音条先显示 owner 的说明；释放失败时保留提示且不提供关闭', () => {
    const controller = {
      state: {
        phase: 'transcribing',
        intent: null,
        preview: null,
        submitting: null,
        error: null,
        notice: '结果还没回来。',
        release: 'settled',
      },
      view: null,
      mode: 'send',
      hint: '',
      rules: { ok: true, reason: null },
      level: 0,
      reload() {},
      recover() {},
      start() {},
      finish() {},
      cancel() {},
      send() {},
      edit() {},
    } as unknown as NonNullable<Parameters<typeof PetComposer>[0]['voice']>;
    const busy = markup(
      <PetComposer canSend sending={false} onSend={async () => true} voice={controller} />,
    );
    expect(busy).toContain('结果还没回来。');
    expect(/data-testid="pet-voice-state"[^>]*>([^<]*)</.exec(busy)?.[1]).toBe('结果还没回来。');

    const failed = markup(
      <PetComposer
        canSend
        sending={false}
        onSend={async () => true}
        voice={{
          ...controller,
          state: {
            ...controller.state,
            phase: 'error',
            notice: '麦克风没有确认放开。',
            release: 'failed',
          },
          rules: { ok: false, reason: '上一次采集的设备没有确认放开，请重试或重启。' },
        }}
      />,
    );
    expect(failed).toContain('麦克风没有确认放开。');
    expect(failed).not.toContain('data-testid="pet-voice-cancel"');
    expect(tag(failed, 'pet-composer-voice')).toContain('disabled');
  });
});

/**
 * 远端工作区换不了本机目录，但「查看设置」仍要可达；
 * 只有断线、还没读到策略或正在切换时才禁用，且必须给出原因。
 */
describe('菜单里的工作区行', () => {
  const local = { remote: false, live: true, hasPolicy: true, changing: false };

  it('本机工作区保持换目录动作', () => {
    expect(workspaceMenu({ ...local, workspaceRoot: 'D:\\Projects\\dsh-pet' })).toEqual({
      name: 'dsh-pet',
      path: 'D:\\Projects\\dsh-pet',
      changing: false,
    });
  });

  it('远端连接可用时换成可点的「查看远端工作区设置」，不再给禁用理由', () => {
    const view = workspaceMenu({
      ...local,
      remote: true,
      workspaceRoot: '\\\\server\\share\\proj',
    });
    expect(view.actionLabel).toBe('查看远端工作区设置');
    expect(view.disabledReason).toBeUndefined();
    expect(view.name).toBe('proj');
  });

  it('远端断线或还没读到策略时禁用，并说清是哪一种', () => {
    expect(
      workspaceMenu({ ...local, remote: true, live: false, workspaceRoot: null }).disabledReason,
    ).toBe('连接断开时不能查看远端工作区设置。');
    expect(
      workspaceMenu({ ...local, remote: true, hasPolicy: false, workspaceRoot: null })
        .disabledReason,
    ).toBe('还没读到远端工作区状态。');
  });
});

describe('菜单权限切换命令', () => {
  const policy = { revision: 7, networkPolicy: 'ask' as const };

  it('三档预设映射到执行范围与审批强度，网络策略保持原样', () => {
    expect(presetPolicyCommand(policy, 'workspace-ask')).toEqual({
      scope: 'workspace-write',
      approval: 'ask',
      networkPolicy: 'ask',
      expectedRevision: 7,
    });
    expect(presetPolicyCommand(policy, 'workspace-auto')).toMatchObject({
      scope: 'workspace-write',
      approval: 'auto-workspace',
    });
    // 完整权限默认仍保留逐次审批，且二次确认必须显式带上。
    expect(presetPolicyCommand(policy, 'full-access', true)).toEqual({
      scope: 'full-access',
      approval: 'ask',
      networkPolicy: 'ask',
      expectedRevision: 7,
      confirmFullAccess: true,
    });
  });

  it('没有二次确认时不出现 confirmFullAccess 字段，绝不静默跳过', () => {
    expect(presetPolicyCommand(policy, 'full-access')).not.toHaveProperty('confirmFullAccess');
  });
});

describe('输入框的自动收起', () => {
  it('点输入框外收起；点输入框内或聊天入口不收起', () => {
    expect(composerDismisses({ source: 'press' })).toBe(true);
    expect(composerDismisses({ source: 'press', insideComposer: true })).toBe(false);
    expect(composerDismisses({ source: 'press', chatEntry: true })).toBe(false);
  });

  it('窗口失焦收起，但系统文件框开着时不收起', () => {
    expect(composerDismisses({ source: 'blur' })).toBe(true);
    expect(composerDismisses({ source: 'blur', filePickerOpen: true })).toBe(false);
  });
});

describe('桌宠物理互动上报', () => {
  const bounds = { x: 100, y: 300, width: 200, height: 260 };
  const held = { dragging: true, locomotion: 'still', bounds } as const;
  const released = { ...held, dragging: false };

  function make(live = true, connectionId = 'B') {
    const sent: CompanionPetInteractionCommand[] = [];
    let now = 1_000;
    let seq = 0;
    const reporter = new PetInteractionReporter({
      sink: {
        send: (command) => {
          sent.push(command);
        },
      },
      now: () => now,
      newId: () => `cmd-${(seq += 1)}`,
    });
    reporter.syncConnection(connectionId, live);
    return {
      reporter,
      sent,
      frame: (snapshot: Parameters<PetInteractionReporter['onSnapshot']>[0]) =>
        reporter.onSnapshot(snapshot, true),
      touch: (kind: 'poke' | 'pat') => {
        reporter.beginPress();
        reporter.reportGesture(kind);
      },
      advance: (ms: number) => {
        now += ms;
      },
    };
  }

  it('没连上 Agent 时一条都不发', () => {
    const { reporter, sent, frame, touch } = make(false);
    touch('poke');
    reporter.beginPress();
    frame(held);
    expect(sent).toEqual([]);
  });

  it('静止短按只报 poke', () => {
    const { reporter, sent, frame } = make();
    reporter.beginPress();
    frame(held);
    frame(released);
    reporter.reportGesture('poke');
    expect(sent).toEqual([{ commandId: 'cmd-1', kind: 'poke' }]);
  });

  it('拖拽超过位移阈值后只报一次 grab，松手再报 move', () => {
    const { reporter, sent, advance, frame } = make();
    reporter.beginPress();
    frame(held);
    frame({ ...held, bounds: { ...bounds, x: bounds.x + DRAG_SLOP_DIP } });
    expect(sent).toEqual([]);
    frame({ ...held, bounds: { ...bounds, x: 110 } });
    advance(PET_INTERACTION_MIN_GAP_MS);
    frame({ ...held, bounds: { ...bounds, x: 120 } });
    reporter.dragEnded(120, 300, false);
    frame({ ...released, bounds: { ...bounds, x: 120 } });
    expect(sent).toEqual([
      { commandId: 'cmd-1', kind: 'grab' },
      { commandId: 'cmd-2', kind: 'move', x: 120, y: 300 },
    ]);
  });

  it('同类 600ms 内只报一次，不同类互不影响', () => {
    const { sent, advance, touch } = make();
    touch('pat');
    advance(PET_INTERACTION_MIN_GAP_MS - 1);
    touch('pat');
    expect(sent).toHaveLength(1);
    touch('poke');
    expect(sent).toHaveLength(2);
    advance(1);
    touch('pat');
    expect(sent).toHaveLength(3);
  });

  it('拖动落点报整数屏幕坐标；空中松手等落地后按落地坐标报 throw', () => {
    const { reporter, sent, frame, advance } = make();
    reporter.beginPress();
    frame(held);
    frame({ ...held, bounds: { ...bounds, x: 120 } });
    reporter.dragEnded(120.4, 300.6, false);
    frame(released);
    expect(sent).toEqual([
      { commandId: 'cmd-1', kind: 'grab' },
      { commandId: 'cmd-2', kind: 'move', x: 120, y: 301 },
    ]);

    advance(PET_INTERACTION_MIN_GAP_MS);
    reporter.beginPress();
    frame(held);
    frame({ ...held, bounds: { ...bounds, x: 150 } });
    reporter.dragEnded(150.2, 130.8, true);
    expect(sent).toHaveLength(3);
    frame({
      dragging: false,
      locomotion: 'falling',
      bounds: { ...bounds, x: 160, y: 150 },
    });
    expect(sent).toHaveLength(3);
    frame({
      dragging: false,
      locomotion: 'still',
      bounds: { ...bounds, x: 168, y: 400 },
    });
    expect(sent).toEqual([
      { commandId: 'cmd-1', kind: 'grab' },
      { commandId: 'cmd-2', kind: 'move', x: 120, y: 301 },
      { commandId: 'cmd-3', kind: 'grab' },
      { commandId: 'cmd-4', kind: 'throw', x: 168, y: 400 },
    ]);
  });

  it('还没落地又开始新拖拽：挂起的 throw 作废，绝不误报', () => {
    const { reporter, sent, frame } = make();
    reporter.beginPress();
    frame(held);
    reporter.dragEnded(150, 130, true);
    frame({ ...released, locomotion: 'falling' });
    reporter.beginPress();
    frame(held);
    frame(released);
    expect(sent.map((command) => command.kind)).toEqual(['grab']);
  });

  it.each([
    {
      cause: '换到 C',
      change: (reporter: PetInteractionReporter) => reporter.syncConnection('C', true),
    },
    {
      cause: 'B 断线后重连',
      change: (reporter: PetInteractionReporter) => {
        reporter.syncConnection('B', false);
        reporter.syncConnection('B', true);
      },
    },
  ])('在 B 松手后$cause，落地丢弃旧 throw 并重置节流', ({ change }) => {
    const { reporter, sent, frame, touch } = make();
    touch('poke');
    reporter.beginPress();
    frame(held);
    frame({ ...held, bounds: { ...bounds, x: 150 } });
    reporter.dragEnded(150, 130, true);
    frame({ ...released, locomotion: 'falling' });
    change(reporter);
    frame(released);
    touch('poke');
    expect(sent.map((command) => command.kind)).toEqual(['poke', 'grab', 'poke']);
  });

  it('拖拽中换连接，后续位移和松手都不属于新连接', () => {
    const { reporter, sent, frame } = make();
    reporter.beginPress();
    frame(held);
    reporter.syncConnection('C', true);
    frame({ ...held, bounds: { ...bounds, x: 150 } });
    reporter.dragEnded(200, 300, false);
    frame(released);
    expect(sent).toEqual([]);
    reporter.beginPress();
    frame(held);
    frame({ ...held, bounds: { ...bounds, x: 200 } });
    expect(sent.map((command) => command.kind)).toEqual(['grab']);
  });

  it.each([false, true])('在 A 按下而首帧到达前换到 B，松手下落=%s 时 B 收不到互动', (falling) => {
    const { reporter, sent, frame } = make(true, 'A');
    reporter.beginPress();
    reporter.syncConnection('B', true);
    frame(held);
    const moved = { ...bounds, x: bounds.x + 10 };
    frame({ ...held, bounds: moved });
    reporter.dragEnded(moved.x, moved.y, falling);
    frame({ ...released, bounds: moved, locomotion: falling ? 'falling' : 'still' });
    frame(released);
    expect(sent).toEqual([]);
  });

  it.each(['poke', 'pat'] as const)('离线按下后连上 Agent，松手丢弃 %s', (kind) => {
    const { reporter, sent } = make(false);
    reporter.beginPress();
    reporter.syncConnection('B', true);
    reporter.reportGesture(kind);
    expect(sent).toEqual([]);
  });

  it.each([
    { x: 110, locomotion: 'still', kinds: ['grab', 'move'] },
    { x: 110, locomotion: 'falling', kinds: ['grab', 'throw'] },
    { x: 100, locomotion: 'still', kinds: ['poke'] },
  ] as const)('松手帧 x=$x locomotion=$locomotion 上报 $kinds', ({ x, locomotion, kinds }) => {
    const { reporter, sent, frame } = make();
    let press: PressRecord | null = {
      at: 0,
      before: bounds,
      startedDrag: true,
      dragBounds: null,
      zone: 'body',
    };
    const session = createPetInteractionSession({
      collectHitShapes: () => [],
      setInteraction: vi.fn(),
      beginDrag: vi.fn(),
      endDrag: vi.fn(),
      onDraggingChange: vi.fn(),
      isUnmounting: () => false,
    });
    const ctx = {
      readPress: () => press,
      writePress: (next: PressRecord | null) => {
        press = next;
      },
      readSession: () => session,
      recordGesture: (gesture: string) => {
        if (gesture === 'poke') reporter.reportGesture(gesture);
      },
      recordDrag: (input: { x: number; y: number; falling: boolean }) =>
        reporter.dragEnded(input.x, input.y, input.falling),
      now: () => 200,
    };
    const deliver = (snapshot: Parameters<typeof processDragSnapshot>[0]): void => {
      processDragSnapshot(snapshot, ctx);
      frame(snapshot);
    };
    reporter.beginPress();
    session.begin({ button: 0, pointerId: 1 }, null);
    deliver(held);
    expect(sent).toEqual([]);
    session.end('pointerup');
    deliver({ ...released, locomotion, bounds: { ...bounds, x } });
    if (locomotion === 'falling') {
      expect(sent.map((command) => command.kind)).toEqual(['grab']);
      deliver(released);
    }
    expect(sent.map((command) => command.kind)).toEqual(kinds);
    expect(sent.map((command) => command.commandId)).toEqual(
      kinds.map((_, index) => `cmd-${index + 1}`),
    );
    session.dispose();
  });
});

describe('首用收尾后语音立刻可输入', () => {
  it('完成首用时先重读语音视图再进入下一步，日常聊天不用重启就出现麦克风', () => {
    const order: string[] = [];
    continueFirstRun(
      {
        controller: {
          reload: () => {
            order.push('reload');
          },
        } as unknown as ConsoleVoice['controller'],
      },
      () => order.push('continue'),
    );
    expect(order).toEqual(['reload', 'continue']);
  });
});

/**
 * 回归 R5/A4：真实 Magpie 没有可列出的语音模型时，`.2` 首用只能选目录候选，
 * 语音这一步就此走不下去。首用必须能像日常语音设置一样手填完整模型 ID。
 */
describe('首用语音的模型字段', () => {
  const render = (overrides: Partial<Parameters<typeof VoiceModelField>[0]> = {}): string =>
    markup(
      <VoiceModelField
        kind="asr"
        value=""
        disabled={false}
        candidates={[]}
        savedModel=""
        onChange={() => {}}
        {...overrides}
      />,
    );

  it('目录为空也能手填：是文本框，不是只能挑的空下拉', () => {
    const html = render();
    const field = tag(html, 'voice-model-asr');
    expect(field).toContain('type="text"');
    expect(field).not.toContain('<select');
    // 与契约上限一致：超过 128 字符的模型 ID 本来就存不进去。
    expect(field).toMatch(/maxlength="128"/i);
    expect(field).not.toContain('disabled');
    expect(field).toContain(`aria-label="${PET_COPY.firstRunVoiceModel}"`);
    expect(html).toContain(PET_COPY.firstRunVoiceModelPlaceholder);
    expect(html).not.toContain('<option');
  });

  it('已经填下的完整 ID 原样回显，不会被目录覆盖', () => {
    const html = render({ value: 'mimo/mimo-v2-tts' });
    expect(tag(html, 'voice-model-asr')).toContain('value="mimo/mimo-v2-tts"');
  });

  it('目录候选与已保存模型仍作为建议列出', () => {
    const html = render({
      savedModel: 'saved/model',
      candidates: [{ label: '候选', modelRef: 'catalog/model' }] as unknown as Parameters<
        typeof VoiceModelField
      >[0]['candidates'],
    });
    // 建议不再走 Windows 原生 datalist：自定义组合框把候选留在气泡内联抽屉里。
    expect(html).not.toContain('<datalist');
    expect(html).not.toContain('<option');
    expect(html).toContain('aria-label="展开候选模型"');
    expect(html).toContain('title="展开候选模型"');
    expect(html).toContain('aria-controls="pet-voice-models-asr"');
  });

  it('测试进行中整个字段按不动', () => {
    expect(tag(render({ disabled: true }), 'voice-model-asr')).toContain('disabled');
  });
});

/**
 * 回归（主会话待证假设的渲染器侧）：主进程 stopDrag 之后的“120ms 自动释放”
 * 会让渲染器的 interactiveRef 停留在 true，移动去重从此永远跳过上报，
 * 光标停在角色上再按下时事件根本到不了渲染器——表现为“永久点不动”。
 *
 * 修复后的不变式：
 * 1. 命中状态变化才上报（去重仍然保留）；
 * 2. 拖拽中只记录位置、不切换穿透；
 * 3. 松手后按最后一次位置重算并重述意图；
 * 4. 权威快照与本地缓存分叉时能自愈，不需要等一次 pointerleave。
 */
describe('hover 意图缓存与权威快照对账', () => {
  const rect = { left: 20, top: 10, width: 152, height: 152 };
  const shapes = avatarHitShapes(rect);
  const center = { x: rect.left + 76, y: rect.top + 76 };
  const corner = { x: rect.left + 2, y: rect.top + 2 };

  it('同一位置的重复移动只上报一次（pointermove 与 mousemove 会重复到达）', () => {
    const tracker = new HoverTracker();
    expect(tracker.move(center, shapes)).toBe(true);
    expect(tracker.interactive).toBe(true);
    expect(tracker.move(center, shapes)).toBe(false);
    expect(tracker.move({ ...center }, shapes)).toBe(false);
    // 透明角必须回到穿透。
    expect(tracker.move(corner, shapes)).toBe(true);
    expect(tracker.interactive).toBe(false);
  });

  it('拖拽中只记录位置不改变状态，松手后按最后位置重算', () => {
    const tracker = new HoverTracker();
    tracker.move(center, shapes);

    // 拖拽期间 App 只调用 track()：状态不变，主进程保持非穿透。
    tracker.track({ x: center.x + 30, y: center.y + 20 });
    expect(tracker.interactive).toBe(true);

    // 松手：重算后仍然命中角色，且不需要“变化”也能重述意图。
    expect(tracker.resync(shapes)).toBe(false);
    expect(tracker.interactive).toBe(true);
    expect(tracker.lastPoint).toEqual({ x: center.x + 30, y: center.y + 20 });
  });

  it('松手时指针已经移出角色，重算后必须转为穿透', () => {
    const tracker = new HoverTracker();
    tracker.move(center, shapes);
    tracker.track(corner);
    expect(tracker.resync(shapes)).toBe(true);
    expect(tracker.interactive).toBe(false);
  });

  it('pointerleave 丢弃位置，松手不会用过期坐标复活交互', () => {
    const tracker = new HoverTracker();
    tracker.move(center, shapes);
    expect(tracker.leave()).toBe(true);
    expect(tracker.interactive).toBe(false);
    expect(tracker.lastPoint).toBeNull();
    // 没有位置信息时重算一律按穿透处理，不会凭空申请交互。
    expect(tracker.resync(shapes)).toBe(false);
    expect(tracker.interactive).toBe(false);
  });

  it('主进程单方面释放后，forget + 同点移动能重新上报（不再永久点不动）', () => {
    const tracker = new HoverTracker();
    tracker.move(center, shapes);
    // 主进程失焦/隐藏后释放了交互，权威快照 clickThrough=true。
    expect(reconcileHover({ clickThrough: true, dragging: false }, tracker.interactive)).toBe(
      'forget',
    );
    tracker.forget();
    // 关键：同一个点再移动一次必须重新上报 true，否则用户必须先把指针移出去再移回来。
    expect(tracker.move(center, shapes)).toBe(true);
    expect(tracker.interactive).toBe(true);
  });

  it('reconcileHover 只在对账确有分叉时动手，拖拽中与无快照一律不干预', () => {
    expect(reconcileHover(null, true)).toBe('none');
    expect(reconcileHover({ clickThrough: false, dragging: true }, false)).toBe('none');
    expect(reconcileHover({ clickThrough: true, dragging: false }, false)).toBe('none');
    expect(reconcileHover({ clickThrough: false, dragging: false }, true)).toBe('none');
    // 主进程已穿透、本地仍以为可交互：只清缓存，不重复发请求。
    expect(reconcileHover({ clickThrough: true, dragging: false }, true)).toBe('forget');
    // 主进程仍挡着、指针已经离开：主动释放，避免永久挡住下层应用。
    expect(reconcileHover({ clickThrough: false, dragging: false }, false)).toBe('release');
  });

  it('拖拽控制器先通知 inactive 再调用 endDrag，保证重述意图先于主进程决策', () => {
    const order: string[] = [];
    const controller = new PetDragController({
      bridge: {
        beginDrag: () => order.push('beginDrag'),
        endDrag: () => order.push('endDrag'),
      },
      onActiveChange: (active) => order.push(active ? 'active' : 'inactive'),
    });
    controller.begin({ button: 0, pointerId: 31 }, null);
    controller.end('pointerup');
    // App 的 onActiveChange 在这里 resync + setInteraction(true)，必须早于 endDrag，
    // 否则主进程 stopDrag 读到的还是旧意图，光标停在角色上也会被判定为离开。
    expect(order).toEqual(['active', 'beginDrag', 'inactive', 'endDrag']);
    controller.dispose();
  });
});

/**
 * 回归（主会话指出的两个边界，均已复现）：
 *
 * 边界1 —— 缓存被当成事实。
 * `forget()` 只把“上次上报值”清成 false，而 `lastPoint` 仍停在角色内。
 * 若随后收到一条 clickThrough=false 的快照（正是主进程对本地
 * setInteraction(true) 的回执），拿缓存 false 对账就会判定“指针已经离开”，
 * 反手发出 release，把仍位于命中区的窗口重新放回穿透。
 *
 * 边界2 —— StrictMode 复用已 dispose 的控制器。
 * `useMemo` 里的控制器在 cleanup 里被 dispose，第二次 setup 拿到的还是同一个
 * 已失效实例；`unmounting` 也被第一次 cleanup 永久置 true。
 */
describe('边界1：缓存值不得冒充真实指针位置', () => {
  const rect = { left: 20, top: 10, width: 152, height: 152 };
  const shapes = avatarHitShapes(rect);
  const center = { x: rect.left + 76, y: rect.top + 76 };
  const corner = { x: rect.left + 2, y: rect.top + 2 };

  it('确定性序列：旧 clickThrough=true 触发 forget 后，clickThrough=false 回执不得 release', () => {
    const tracker = new HoverTracker();
    const applied: string[] = [];
    /** 复刻 App 里那个对账 effect：只在 release 时下发 setInteraction(false)。 */
    const reconcile = (snapshot: { clickThrough: boolean; dragging: boolean }): void => {
      const action = reconcileHover(snapshot, tracker.interactive, tracker.hit);
      applied.push(action);
      if (action === 'forget') tracker.forget();
      if (action === 'release') {
        tracker.forget();
        applied.push('setInteraction(false)');
      }
    };

    // 1) 指针停在角色上，上报 true，主进程开始挡着。
    expect(tracker.move(center, shapes)).toBe(true);
    expect(tracker.interactive).toBe(true);
    expect(tracker.hit).toBe(true);

    // 2) 主进程因失焦/隐藏单方面释放，先广播一条较旧的 clickThrough=true 快照。
    reconcile({ clickThrough: true, dragging: false });
    expect(applied).toEqual(['forget']);
    expect(tracker.interactive).toBe(false);

    // 3) 指针一步都没动：真实位置仍在角色内，只是去重缓存被清了。
    expect(tracker.lastPoint).toEqual(center);
    expect(tracker.hit).toBeNull();

    // 4) 紧接着收到主进程对本地 setInteraction(true) 的回执（clickThrough=false）。
    //    这一步以前会返回 'release'，把窗口放回穿透。
    reconcile({ clickThrough: false, dragging: false });
    expect(applied).toEqual(['forget', 'none']);
    expect(applied).not.toContain('release');
    expect(applied).not.toContain('setInteraction(false)');
  });

  it('反证：只拿缓存 false 对账，同一序列确实会误判 release', () => {
    const tracker = new HoverTracker();
    tracker.move(center, shapes);
    tracker.forget();
    expect(tracker.interactive).toBe(false);
    // 旧签名（第三个参数缺省时退化为缓存值）与显式传缓存，都会得出 release。
    expect(reconcileHover({ clickThrough: false, dragging: false }, false)).toBe('release');
    expect(reconcileHover({ clickThrough: false, dragging: false }, false, false)).toBe('release');
    // 而带上真实命中结果后不再释放：这就是修复点。
    expect(reconcileHover({ clickThrough: false, dragging: false }, false, true)).toBe('none');
  });

  it('forget 后真实命中未知，而不是被断言为“在外”', () => {
    const tracker = new HoverTracker();
    tracker.move(center, shapes);
    tracker.forget();
    expect(tracker.hit).toBeNull();
    // 未知不得驱动 release（否则就是凭“没有证据”改变窗口行为）。
    expect(reconcileHover({ clickThrough: false, dragging: false }, false, tracker.hit)).toBe(
      'none',
    );
    // 但位置仍在，重算即可恢复真实意图，无需等一次 pointerleave。
    expect(tracker.resync(shapes)).toBe(true);
    expect(tracker.interactive).toBe(true);
    expect(tracker.hit).toBe(true);
  });

  it('修复不能永久挡住底层：指针真实移出命中区后仍必须释放', () => {
    const tracker = new HoverTracker();
    tracker.move(center, shapes);
    tracker.forget();
    // 真实移动到透明角：命中结果明确为 false。
    // 缓存本来就已是 false（刚 forget），因此这次移动不需要再上报。
    expect(tracker.move(corner, shapes)).toBe(false);
    expect(tracker.interactive).toBe(false);
    expect(tracker.hit).toBe(false);
    // 此时主进程仍挡着 -> 必须主动释放，不能因为“修缓存问题”就一直挡着。
    expect(
      reconcileHover({ clickThrough: false, dragging: false }, tracker.interactive, tracker.hit),
    ).toBe('release');
  });

  it('pointerleave 仍然是“确实离开”：清位置且命中为 false', () => {
    const tracker = new HoverTracker();
    tracker.move(center, shapes);
    expect(tracker.leave()).toBe(true);
    expect(tracker.lastPoint).toBeNull();
    expect(tracker.hit).toBe(false);
    expect(tracker.interactive).toBe(false);
    // 位置未知时重算只清缓存，不凭空申请交互。
    expect(tracker.resync(shapes)).toBe(false);
    expect(tracker.interactive).toBe(false);
  });

  it('拖拽中不参与对账，松手后按真实位置重述', () => {
    const tracker = new HoverTracker();
    tracker.move(center, shapes);
    tracker.forget();
    // 拖拽中主进程的快照一律不干预。
    expect(reconcileHover({ clickThrough: true, dragging: true }, false, null)).toBe('none');
    // 松手时位置仍在角色上：重述 true，主进程据此保持非穿透。
    expect(tracker.resync(shapes)).toBe(true);
    expect(tracker.interactive).toBe(true);
  });
});

/**
 * 回归（WP8-R1 Must-Fix #4）：原生鼠标事件必须压过较旧的光标轮询采样。
 *
 * 真实场景：原生 pointermove 刚把角色命中上报成 setInteraction(true)，
 * 主进程上一拍的轮询采样（null 或旧坐标）紧接着到达。采信它就会立刻
 * 发 setInteraction(false)，角色被打回穿透态——用户看到的是"鼠标明明在上面却点不动"。
 */
describe('Must-Fix #4：原生鼠标事件优先于光标轮询采样', () => {
  const rect = { left: 20, top: 10, width: 152, height: 152 };
  const shapes = avatarHitShapes(rect);
  const center = { x: rect.left + 76, y: rect.top + 76 };

  /** 复刻 App 的接线：原生事件更新时间戳，轮询采样受 120ms 宽限期约束。 */
  function harness() {
    const interactions: boolean[] = [];
    const session = createPetInteractionSession({
      beginDrag: vi.fn(),
      endDrag: vi.fn(),
      setInteraction: (value) => interactions.push(value),
      collectHitShapes: () => shapes,
      onDraggingChange: vi.fn(),
      isUnmounting: () => false,
    });
    let nativeAt = -Infinity;
    const nativeMove = (point: { x: number; y: number }): void => {
      nativeAt = performance.now();
      if (session.tracker.move(point, shapes)) interactions.push(session.tracker.interactive);
    };
    const nativeLeave = (): void => {
      nativeAt = performance.now();
      if (session.tracker.leave()) interactions.push(false);
    };
    let emit: (point: PetCursorPoint) => void = () => undefined;
    const off = subscribeCursorHover({
      onCursor: (listener) => {
        emit = listener;
        return () => undefined;
      },
      readSession: () => session,
      move: (point) => {
        if (session.tracker.move(point, shapes)) interactions.push(session.tracker.interactive);
      },
      leave: () => nativeLeave(),
      nativeRemainingMs: () => NATIVE_POINTER_GRACE_MS - (performance.now() - nativeAt),
      lastNativeAt: () => nativeAt,
    });
    return { session, interactions, nativeMove, nativeLeave, emit, off };
  }

  it('命中角色的原生 pointermove 之后，紧随的轮询 null 不得把角色打回穿透', () => {
    const { session, interactions, nativeMove, emit, off } = harness();
    // 1) 原生鼠标事件命中角色：上报 true。
    nativeMove(center);
    expect(interactions).toEqual([true]);
    expect(session.tracker.interactive).toBe(true);

    // 2) 主进程上一拍的轮询采样还是 null（光标刚到角色上，它还没跟上）。
    emit(null);
    // 关键断言：绝不能出现 setInteraction(false)。
    expect(interactions).toEqual([true]);
    expect(session.tracker.interactive).toBe(true);
    expect(session.tracker.lastPoint).toEqual(center);

    off();
    session.dispose();
  });

  it('原生 pointermove 命中后 10ms 的轮询 null 同样不产生 setInteraction(false)', () => {
    vi.useFakeTimers();
    try {
      const { session, interactions, nativeMove, emit, off } = harness();
      nativeMove(center);
      expect(interactions).toEqual([true]);

      // 主进程的轮询周期内那条 null 恰好落在宽限期里。
      vi.advanceTimersByTime(10);
      emit(null);
      // 宽限期里的 null 直接丢弃，既不发 false，也不污染暂存的坐标。
      expect(interactions).toEqual([true]);
      expect(session.tracker.interactive).toBe(true);
      expect(session.tracker.lastPoint).toEqual(center);

      // 补送定时器到点后仍然是同一次命中，不会反转成离开。
      vi.advanceTimersByTime(NATIVE_POINTER_GRACE_MS);
      expect(interactions).toEqual([true]);
      expect(session.tracker.lastPoint).toEqual(center);

      off();
      session.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('原生 pointerleave 之后唯一一次轮询命中会在宽限期满后补送，绝不永久丢失', () => {
    vi.useFakeTimers();
    try {
      const { session, interactions, nativeMove, nativeLeave, emit, off } = harness();
      // 光标先命中角色，再被全屏应用吞掉原生事件后原生 pointerleave 到窗口外。
      nativeMove(center);
      nativeLeave();
      expect(interactions).toEqual([true, false]);
      expect(session.tracker.interactive).toBe(false);

      // 40ms 后主进程轮询发来唯一一次有效命中；用户停住光标，之后不再有采样。
      vi.advanceTimersByTime(40);
      emit(center);
      // 宽限期内不立刻采信（它可能比原生事件旧）。
      expect(session.tracker.interactive).toBe(false);

      // 宽限期到点、期间没有更新的原生事件：补送这次命中。
      vi.advanceTimersByTime(NATIVE_POINTER_GRACE_MS);
      expect(session.tracker.interactive).toBe(true);
      expect(session.tracker.lastPoint).toEqual(center);
      expect(interactions).toEqual([true, false, true]);

      // 补送只发生一次：定时器没有被重复排上。
      vi.advanceTimersByTime(NATIVE_POINTER_GRACE_MS * 4);
      expect(interactions).toEqual([true, false, true]);

      off();
      session.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('宽限期内更新的原生 pointermove 让挂起的旧轮询采样作废', () => {
    vi.useFakeTimers();
    try {
      const { session, interactions, nativeMove, emit, off } = harness();
      // 先用一次原生命中进入 120ms 宽限期，确保随后的轮询采样确实走入挂起分支。
      nativeMove(center);
      expect(interactions).toEqual([true]);

      // 宽限期内轮询送来一个角色外的坐标：先挂起，不立刻打回穿透。
      vi.advanceTimersByTime(20);
      emit({ x: rect.left + 2, y: rect.top + 2 });
      expect(session.tracker.interactive).toBe(true);

      // 原生管线活着：用户把光标移到角色内另一处，产生更新的原生事件。
      const shifted = { x: center.x + 6, y: center.y + 4 };
      vi.advanceTimersByTime(20);
      nativeMove(shifted);
      expect(interactions).toEqual([true]);
      expect(session.tracker.lastPoint).toEqual(shifted);

      // 到点后旧采样绝不能被补送：它会用过期坐标把角色打回穿透。
      vi.advanceTimersByTime(NATIVE_POINTER_GRACE_MS * 2);
      expect(interactions).toEqual([true]);
      expect(session.tracker.lastPoint).toEqual(shifted);
      expect(session.tracker.interactive).toBe(true);

      off();
      session.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('暂存采样后在宽限期内完成一次短拖拽，到点绝不补送拖拽前的旧坐标', () => {
    vi.useFakeTimers();
    try {
      const { session, interactions, nativeMove, emit, off } = harness();
      const target = {
        setPointerCapture: vi.fn(),
        releasePointerCapture: vi.fn(),
      };
      // 先进入宽限期并命中角色，再让轮询暂存一条角色外的旧坐标。
      nativeMove(center);
      expect(interactions).toEqual([true]);

      vi.advanceTimersByTime(20);
      emit({ x: rect.left + 2, y: rect.top + 2 });
      expect(session.tracker.interactive).toBe(true);

      // 在剩余宽限期内完成一次短拖拽（期间没有任何原生 pointermove）。
      vi.advanceTimersByTime(10);
      expect(session.begin({ button: 0, pointerId: 1 }, target)).toBe(true);
      vi.advanceTimersByTime(40);
      session.end('pointerup');
      expect(session.isActive()).toBe(false);

      // 定时器到点时拖拽已结束，但 dragEpoch 已变化：拖拽前的旧坐标绝不补送。
      vi.advanceTimersByTime(NATIVE_POINTER_GRACE_MS * 2);
      expect(session.tracker.interactive).toBe(true);
      expect(session.tracker.lastPoint).toEqual(center);
      expect(interactions).not.toContain(false);

      off();
      session.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('宽限期一过，轮询重新成为有效兜底（不会永久失效）', () => {
    vi.useFakeTimers();
    try {
      const { session, interactions, nativeMove, emit, off } = harness();
      nativeMove(center);
      expect(interactions).toEqual([true]);

      // 120ms 之后原生管线不再更新，轮询采样重新被采信。
      vi.advanceTimersByTime(NATIVE_POINTER_GRACE_MS + 1);
      emit(null);
      expect(interactions).toEqual([true, false]);
      expect(session.tracker.interactive).toBe(false);

      off();
      session.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * 回归（WP8-R2 Must-Fix #5）：松手那一刻补采的最后一段位移属于这次拖动。
 *
 * 主进程 `endDrag()` 先补采最终光标位移，再同步发出 `dragging: false` 的释放快照。
 * 渲染器若拿前一条 `dragging: true` 的节流快照去分类，最后那 10 DIP 就被抹掉，
 * 一次真的拖动会被记成 `poke`。
 */
describe('Must-Fix #5：按松手快照的最终坐标分类', () => {
  const before = { x: 100, y: 300, width: 200, height: 260 };

  it('最后一条 dragging:true 在 x=100，松手多移 10 DIP 到 x=110，必须判为 drag', () => {
    const press = {
      at: 0,
      releasedAt: 200,
      before,
      startedDrag: true,
      dragBounds: null,
      zone: 'body',
    } as const;
    // 拖拽中最后一条节流快照：窗口还停在 x=100。
    const dragging = gestureAfterDrag(
      press,
      { dragging: true, locomotion: 'still', bounds: { ...before, x: 100 } },
      50,
    ).next!;
    // 松手快照：主进程补采后窗口已经到 x=110。
    const released = gestureAfterDrag(
      dragging,
      { dragging: false, locomotion: 'still', bounds: { ...before, x: 110 } },
      200,
    );
    expect(released.gesture).toBe('drag');
  });

  it('原地轻点（松手位移 <= 3 DIP）仍按按住时长判 poke / pat', () => {
    const settle = (at: number, releasedAt: number) => {
      const pressed = gestureAfterDrag(
        { before, at, releasedAt, startedDrag: true, dragBounds: null, zone: 'body' },
        { dragging: true, locomotion: 'still', bounds: before },
        50,
      ).next!;
      return gestureAfterDrag(
        pressed,
        { dragging: false, locomotion: 'still', bounds: { ...before, x: before.x + 2 } },
        releasedAt,
      );
    };
    expect(settle(0, 120).gesture).toBe('poke');
    expect(settle(0, 600).gesture).toBe('pat');
  });

  it('松手帧与贴地帧同拍连续交付时，同步逐帧处理仍按松手坐标判为 drag', () => {
    const target = {
      setPointerCapture: vi.fn(),
      releasePointerCapture: vi.fn(),
    };
    const session = createPetInteractionSession({
      collectHitShapes: () => [],
      setInteraction: vi.fn(),
      beginDrag: vi.fn(),
      endDrag: vi.fn(),
      onDraggingChange: vi.fn(),
      isUnmounting: () => false,
    });
    let press: PressRecord | null = {
      at: 0,
      before,
      startedDrag: true,
      dragBounds: null,
      zone: 'body',
    };
    const recorded: Array<[string, string | null]> = [];
    const dragged: Array<{ x: number; y: number; falling: boolean }> = [];
    const ctx = {
      readPress: () => press,
      writePress: (next: PressRecord | null) => {
        press = next;
      },
      readSession: () => session,
      recordGesture: (gesture: string, zone: 'head' | 'body' | null) => {
        recorded.push([gesture, zone]);
      },
      recordDrag: (input: { x: number; y: number; falling: boolean }) => {
        dragged.push(input);
      },
      now: () => 200,
    };

    expect(session.begin({ button: 0, pointerId: 1 }, target)).toBe(true);
    // 1) 主进程确认 dragging=true（窗口在 x=100）。
    processDragSnapshot({ dragging: true, locomotion: 'still', bounds: before }, ctx);
    // 2) 用户松手。
    press = { ...press!, releasedAt: 200 };
    session.end('pointerup');
    // 3) 主进程 stopDrag 连续发两帧：松手帧（x=110）紧接着贴地/回弹校正帧（x=100）。
    //    两帧在同一拍同步交付，不给 React 合并渲染跳过松手帧的机会。
    processDragSnapshot(
      { dragging: false, locomotion: 'still', bounds: { ...before, x: 110 } },
      ctx,
    );
    processDragSnapshot({ dragging: false, locomotion: 'still', bounds: before }, ctx);

    // 拖动只走落点通道：松手坐标是 x=110，贴地帧不会把它覆写成 x=100。
    expect(dragged).toEqual([{ x: 110, y: 300, falling: false }]);
    expect(recorded).toEqual([]);
    expect(press).toBeNull();
    session.dispose();
  });

  it('松手时还在空中：先挂起，落地帧按真实坐标报 throw', () => {
    const target = { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() };
    const session = createPetInteractionSession({
      collectHitShapes: () => [],
      setInteraction: vi.fn(),
      beginDrag: vi.fn(),
      endDrag: vi.fn(),
      onDraggingChange: vi.fn(),
      isUnmounting: () => false,
    });
    let press: PressRecord | null = {
      at: 0,
      before,
      startedDrag: true,
      dragBounds: null,
      zone: 'body',
    };
    const dragged: Array<{ x: number; y: number; falling: boolean }> = [];
    const ctx = {
      readPress: () => press,
      writePress: (next: PressRecord | null) => {
        press = next;
      },
      readSession: () => session,
      recordGesture: vi.fn(),
      recordDrag: (input: { x: number; y: number; falling: boolean }) => {
        dragged.push(input);
      },
      now: () => 200,
    };
    session.begin({ button: 0, pointerId: 1 }, target);
    processDragSnapshot({ dragging: true, locomotion: 'still', bounds: before }, ctx);
    press = { ...press!, releasedAt: 200 };
    session.end('pointerup');
    processDragSnapshot(
      { dragging: false, locomotion: 'falling', bounds: { ...before, x: 140, y: 120 } },
      ctx,
    );
    expect(dragged).toEqual([{ x: 140, y: 120, falling: true }]);
    session.dispose();
  });
});

/**
 * 回归（WP8-R1 Must-Fix #5）：主进程单方面取消拖拽时，本地必须同步收尾。
 *
 * 显示器拔出、看门狗、主进程取消都会让权威快照直接翻成 dragging=false。
 * 若渲染器只等自己的 pointerup，指针捕获会一直留在元素上、画面停在 grab，
 * 按压记录也不会被清掉——用户看到的是一只"卡住拎着"的桌宠。
 */
describe('Must-Fix #5：主进程取消拖拽时同步结束捕获与抓取态', () => {
  const target = {
    setPointerCapture: vi.fn(),
    releasePointerCapture: vi.fn(),
  };

  it('endByHost 释放指针捕获、把拖拽态复位，且绝不回发 endDrag', () => {
    const calls: string[] = [];
    const dragging: boolean[] = [];
    const controller = new PetDragController({
      bridge: {
        beginDrag: () => calls.push('beginDrag'),
        endDrag: () => calls.push('endDrag'),
      },
      onActiveChange: (active) => dragging.push(active),
    });
    expect(controller.begin({ button: 0, pointerId: 9 }, target)).toBe(true);
    expect(controller.isActive()).toBe(true);

    controller.endByHost();

    expect(controller.isActive()).toBe(false);
    // 抓取态复位。
    expect(dragging).toEqual([true, false]);
    // 指针捕获必须还回去，否则元素继续独占该指针。
    expect(target.releasePointerCapture).toHaveBeenCalledWith(9);
    // 主进程已经结束了这次拖拽：本地不能再发一次 endDrag。
    expect(calls).toEqual(['beginDrag']);
    expect(controller.endReason()).toBe('host');
  });

  it('会话层：主进程取消后 isActive 为 false，按压记录由 App 清理', () => {
    const beginDrag = vi.fn();
    const endDrag = vi.fn();
    const session = createPetInteractionSession({
      beginDrag,
      endDrag,
      setInteraction: vi.fn(),
      collectHitShapes: () => [],
      onDraggingChange: vi.fn(),
      isUnmounting: () => false,
    });
    expect(session.begin({ button: 0, pointerId: 3 }, target)).toBe(true);
    session.endByHost();
    expect(session.isActive()).toBe(false);
    expect(session.endReason()).toBe('host');
    expect(beginDrag).toHaveBeenCalledOnce();
    expect(endDrag).not.toHaveBeenCalled();
    // 重复调用是安全空操作。
    expect(() => session.endByHost()).not.toThrow();
    expect(endDrag).not.toHaveBeenCalled();
    session.dispose();
  });
});

describe('边界2：StrictMode 下会话可重复初始化', () => {
  function makeHarness(overrides: Partial<Parameters<typeof createPetInteractionSession>[0]> = {}) {
    const calls: string[] = [];
    const interactions: boolean[] = [];
    const dragging: boolean[] = [];
    let unmounting = false;
    const session = createPetInteractionSession({
      beginDrag: () => calls.push('beginDrag'),
      endDrag: () => calls.push('endDrag'),
      collectHitShapes: () => [],
      setInteraction: (value) => interactions.push(value),
      onDraggingChange: (value) => dragging.push(value),
      isUnmounting: () => unmounting,
      ...overrides,
    });
    return {
      session,
      calls,
      interactions,
      dragging,
      markUnmounting: () => {
        unmounting = true;
      },
    };
  }

  const target = {
    setPointerCapture(): void {},
    releasePointerCapture(): void {},
  };

  it('dispose 之后契约保持不变：不可再拖拽，也不再产生副作用', () => {
    const { session, calls, dragging } = makeHarness();
    session.dispose();
    expect(session.isActive()).toBe(false);
    // 未开始过拖拽，dispose 不应凭空调用 endDrag。
    expect(calls).toEqual([]);
    expect(dragging).toEqual([]);
    // dispose 后不可再用：begin 必须拒绝，不能半开一次拖拽。
    expect(session.begin({ button: 0, pointerId: 1 }, target)).toBe(false);
    expect(session.isActive()).toBe(false);
    // 重复 dispose / end / cancel 都是安全空操作。
    expect(() => session.dispose()).not.toThrow();
    expect(() => session.end('pointerup')).not.toThrow();
    expect(() => session.cancel('escape')).not.toThrow();
    expect(calls).toEqual([]);
    expect(dragging).toEqual([]);
  });

  it('拖拽中 dispose 恰好结束一次，之后不可再用', () => {
    const { session, calls, dragging } = makeHarness();
    expect(session.begin({ button: 0, pointerId: 7 }, target)).toBe(true);
    session.dispose();
    expect(calls).toEqual(['beginDrag', 'endDrag']);
    expect(dragging).toEqual([true, false]);
    expect(session.isActive()).toBe(false);
    expect(session.begin({ button: 0, pointerId: 8 }, target)).toBe(false);
    expect(calls).toEqual(['beginDrag', 'endDrag']);
  });

  it('setup→cleanup→setup：第二次 setup 后拖拽与松手重述都仍然有效', () => {
    const shapes = avatarHitShapes({ left: 0, top: 0, width: 152, height: 152 });
    const calls: string[] = [];
    const interactions: boolean[] = [];
    const dragging: boolean[] = [];
    // 与 App 的 cleanup 顺序一致：先置卸载标记，再 dispose，第二次 setup 复位。
    let unmounting = false;
    const options = {
      beginDrag: () => calls.push('beginDrag'),
      endDrag: () => calls.push('endDrag'),
      collectHitShapes: () => shapes,
      setInteraction: (value: boolean) => interactions.push(value),
      onDraggingChange: (value: boolean) => dragging.push(value),
      isUnmounting: () => unmounting,
    };

    // ── 第一次 setup ──
    unmounting = false;
    const first = createPetInteractionSession(options);
    first.tracker.track({ x: 76, y: 76 });
    expect(first.begin({ button: 0, pointerId: 1 }, target)).toBe(true);

    // ── StrictMode 的 cleanup ──
    unmounting = true;
    first.dispose();
    // dispose 期间不得再向主进程申请交互。
    expect(interactions).toEqual([]);

    // ── 第二次 setup ──
    unmounting = false;
    const second = createPetInteractionSession(options);
    expect(second).not.toBe(first);
    second.tracker.track({ x: 76, y: 76 });
    expect(second.begin({ button: 0, pointerId: 2 }, target)).toBe(true);
    expect(second.isActive()).toBe(true);
    second.end('pointerup');

    // 关键：第二次拖拽结束后仍会按真实位置重述 hover 意图。
    // 旧实现里 unmounting 被第一次 cleanup 永久置 true，这一步被整个跳过，
    // 主进程只能按过期意图决定穿透——光标停在角色上却再也点不动。
    expect(interactions).toEqual([true]);
    // 卸载期间的 dispose 不再 setState（所以第一次的 false 被有意跳过），
    // 第二次会话的 active/inactive 照常上报。
    expect(dragging).toEqual([true, true, false]);
    // cleanup 必须结束第一份仍活跃的拖拽；第二份会话随后独立 begin/end。
    // 卸载禁止重新申请交互和 setState，不等于可以省掉主程资源释放。
    expect(calls).toEqual(['beginDrag', 'endDrag', 'beginDrag', 'endDrag']);
  });

  it('复用同一个已 dispose 的会话会永久拖不动（被新工厂取代的旧行为）', () => {
    const { session, calls } = makeHarness();
    session.dispose();
    // 旧实现就是在这里失败：StrictMode 第二次 setup 拿到的还是这个实例。
    expect(session.begin({ button: 0, pointerId: 3 }, target)).toBe(false);
    expect(session.isActive()).toBe(false);
    expect(calls).toEqual([]);
  });

  it('cleanup 期间（已标记卸载）dispose 不得再申请交互或 setState', () => {
    const { session, interactions, dragging, markUnmounting } = makeHarness();
    expect(session.begin({ button: 0, pointerId: 4 }, target)).toBe(true);
    // 卸载：先置标记再 dispose（与 App 的 cleanup 顺序一致）。
    markUnmounting();
    session.dispose();
    // dispose 会同步回调 active=false，但那一步不能再 setInteraction / setState。
    expect(interactions).toEqual([]);
    expect(dragging).toEqual([true]);
  });

  it('卸载标记在重新 setup 时复位，回调恢复工作', () => {
    let unmounting = true;
    const dragging: boolean[] = [];
    const session = createPetInteractionSession({
      beginDrag: () => undefined,
      endDrag: () => undefined,
      collectHitShapes: () => [],
      setInteraction: () => undefined,
      onDraggingChange: (value) => dragging.push(value),
      isUnmounting: () => unmounting,
    });
    // 模拟第二次 setup 把标记复位。
    unmounting = false;
    expect(session.begin({ button: 0, pointerId: 5 }, target)).toBe(true);
    expect(dragging).toEqual([true]);
    session.dispose();
    expect(dragging).toEqual([true, false]);
  });

  it('松手时按真实位置重述意图，且重述早于 endDrag', () => {
    const order: string[] = [];
    const shapes = avatarHitShapes({ left: 0, top: 0, width: 152, height: 152 });
    const session = createPetInteractionSession({
      beginDrag: () => order.push('beginDrag'),
      endDrag: () => order.push('endDrag'),
      collectHitShapes: () => shapes,
      setInteraction: (value) => order.push(value ? 'interaction(true)' : 'interaction(false)'),
      onDraggingChange: (value) => order.push(value ? 'active' : 'inactive'),
      isUnmounting: () => false,
    });
    session.tracker.track({ x: 76, y: 76 });
    expect(session.begin({ button: 0, pointerId: 6 }, target)).toBe(true);
    session.end('pointerup');
    expect(order).toEqual(['active', 'beginDrag', 'interaction(true)', 'inactive', 'endDrag']);
  });
});

describe('桌宠回复气泡的连接基线', () => {
  const user: CompanionMessage = {
    id: 'user-1',
    role: 'user',
    text: '你好',
    createdAt: 1,
    inputId: null,
    taskId: null,
  };
  const historical: CompanionMessage = {
    ...user,
    id: 'historical',
    role: 'assistant',
    text: '<happy>历史回复',
    createdAt: 2,
  };
  const fresh: CompanionMessage = {
    ...historical,
    id: 'fresh',
    text: '新回复',
    createdAt: 3,
    materials: [
      {
        id: 'fresh-file',
        kind: 'file',
        name: '新附件.md',
        mediaType: 'text/markdown',
        sizeBytes: 6,
        sha256: 'a'.repeat(64),
        durationMs: null,
        audience: { kind: 'owner-private' },
        originInputIds: [],
      },
    ],
  };

  function snapshot(...messages: CompanionMessage[]): CompanionSnapshot {
    return {
      protocolVersion: 1,
      epoch: 'epoch',
      cursor: messages.length,
      now: 4,
      agent: {
        id: 'agent',
        name: '小蓝',
        profileRevision: 1,
        harness: 'cortico',
        mode: 'model',
        status: 'ready',
        error: null,
      },
      messages,
      facts: [],
      tasks: [],
      plugins: [],
    };
  }

  async function mountPet(initial: Partial<DesktopCompanionState> = {}) {
    let state: DesktopCompanionState = {
      version: 1,
      revision: 1,
      source: 'ready',
      mode: 'local-host',
      localAgent: { phase: 'running', error: null },
      baseUrl: '',
      configRevision: 1,
      connectionId: 'c1',
      phase: 'live',
      confirmedAt: 1,
      snapshot: snapshot(user, historical),
      pending: [],
      error: null,
      ...initial,
    };
    let changed = (): void => {};
    const companionBridge = {
      version: 1,
      getState: async () => ({ ok: true, value: state }),
      onChanged: (listener) => {
        changed = listener;
        return () => {};
      },
      getDeploymentChoice: async () => ({ ok: true, value: { mode: 'local', timestamp: 1 } }),
      onDeploymentChoiceChanged: () => () => {},
    } satisfies Partial<DesktopCompanionBridge>;
    const petSnapshot: PetSnapshot = {
      state: 'idle',
      bounds: { x: 0, y: 0, width: 320, height: 320 },
      displayId: 1,
      displayCount: 1,
      scaleFactor: 1,
      clickThrough: false,
      dragging: false,
      velocityX: 0,
      velocityY: 0,
      locomotion: 'still',
      facing: 'left',
    };
    const readPet = async () => ({ ok: true, value: petSnapshot }) as const;
    const petBridge: PetPrototypeBridge = {
      version: 1,
      getSnapshot: readPet,
      setInteraction: readPet,
      beginDrag: readPet,
      endDrag: readPet,
      walkTo: readPet,
      stopWalk: readPet,
      previewState: readPet,
      quit: async () => ({ ok: true, value: null }),
      onSnapshot: () => () => {},
    };
    vi.stubGlobal('window', {
      petCompanion: companionBridge,
      matchMedia: () => ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    mount(<PetApp bridge={petBridge} />);
    await flush();
    return async (update: Partial<DesktopCompanionState>) => {
      state = { ...state, ...update, revision: state.revision + 1 };
      changed();
      await flush();
    };
  }

  afterEach(() => {
    mount(<div />);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('启动时跳过已保存的助手回复，形象维持待机', async () => {
    const playback = vi.spyOn(avatarScriptPlayer, 'runPlayback');
    await mountPet();
    expect(maybeTestId('pet-bubble')).toBeNull();
    expect(byTestId('pet-stage').props['data-state']).toBe('idle');
    expect(playback).not.toHaveBeenCalled();
  });

  it('连接中的空快照之后，首份快照仍作为历史记录', async () => {
    const playback = vi.spyOn(avatarScriptPlayer, 'runPlayback');
    const publish = await mountPet({ phase: 'connecting', snapshot: null });
    await publish({ phase: 'live', snapshot: snapshot(user, historical) });
    expect(maybeTestId('pet-bubble')).toBeNull();
    expect(byTestId('pet-stage').props['data-state']).toBe('idle');
    expect(playback).not.toHaveBeenCalled();
  });

  it('同一连接的新回复显示正文和附件，剧本只启动一次', async () => {
    const playback = vi.spyOn(avatarScriptPlayer, 'runPlayback');
    const publish = await mountPet();
    await publish({ snapshot: snapshot(user, historical, fresh) });
    const text = textOf([byTestId('pet-bubble')]);
    expect(text).toContain(fresh.text);
    expect(text).toContain('新附件.md');
    await publish({ snapshot: snapshot(user, historical, fresh) });
    expect(playback).toHaveBeenCalledTimes(1);
  });

  it('首份快照没有消息时，仍显示随后到达的第一条助手回复', async () => {
    const publish = await mountPet({ snapshot: snapshot() });
    expect(maybeTestId('pet-bubble')).toBeNull();
    await publish({ snapshot: snapshot(user, fresh) });
    expect(textOf([byTestId('pet-bubble')])).toContain(fresh.text);
  });

  it('切换连接时跳过对方历史回复，再播放该连接的新回复', async () => {
    const playback = vi.spyOn(avatarScriptPlayer, 'runPlayback');
    const publish = await mountPet();
    await publish({ snapshot: snapshot(user, historical, fresh) });
    expect(textOf([byTestId('pet-bubble')])).toContain(fresh.text);

    const remoteHistory = { ...historical, id: 'remote-history' };
    await publish({ connectionId: 'c2', mode: 'remote', snapshot: snapshot(remoteHistory) });
    expect(maybeTestId('pet-bubble')).toBeNull();
    expect(playback).toHaveBeenCalledTimes(1);
    await publish({ snapshot: snapshot(remoteHistory, fresh) });
    expect(textOf([byTestId('pet-bubble')])).toContain(fresh.text);
    expect(playback).toHaveBeenCalledTimes(2);
  });

  it('断开连接后隐藏保留的回复，仍显示真实错误', async () => {
    const publish = await mountPet();
    await publish({ error: makeError('unavailable') });
    expect(textOf([byTestId('pet-bubble')])).toContain('连接问题');
    await publish({ error: null, snapshot: snapshot(user, historical, fresh) });
    expect(textOf([byTestId('pet-bubble')])).toContain(fresh.text);
    await publish({ connectionId: null, phase: 'idle' });
    expect(maybeTestId('pet-bubble')).toBeNull();
  });

  it.each(['agentId', 'epoch'])('同一连接更换 %s 时跳过带附件和剧本的历史回复', async (changed) => {
    const playback = vi.spyOn(avatarScriptPlayer, 'runPlayback');
    const publish = await mountPet();
    const history = { ...fresh, id: 'replacement-history', text: '<happy>另一位助手的历史回复' };
    const replacement = snapshot(history);
    await publish({
      snapshot: {
        ...replacement,
        agent: {
          ...replacement.agent,
          id: changed === 'agentId' ? 'agent-b' : replacement.agent.id,
        },
        epoch: changed === 'epoch' ? 'epoch-b' : replacement.epoch,
      },
    });
    expect(maybeTestId('pet-bubble')).toBeNull();
    expect(maybeTestId('pet-reply-materials')).toBeNull();
    expect(playback).not.toHaveBeenCalled();
  });

  it('同一 Agent 重连时保留回复基线，离线期间仍显示错误', async () => {
    const playback = vi.spyOn(avatarScriptPlayer, 'runPlayback');
    const publish = await mountPet();
    await publish({ phase: 'offline', snapshot: null, error: makeError('unavailable') });
    expect(textOf([byTestId('pet-bubble')])).toContain('连接问题');
    await publish({ phase: 'live', error: null, snapshot: snapshot(user, historical, fresh) });
    expect(textOf([byTestId('pet-bubble')])).toContain(fresh.text);
    expect(playback).toHaveBeenCalledOnce();
  });
});

describe('页面骨架', () => {
  it('无桥时渲染角色与实际错误，菜单和输入框保持关闭', () => {
    const html = markup(<PetApp bridge={null} />);
    expect(html).toContain('data-testid="pet-stage"');
    expect(html).toContain('data-testid="pet-avatar"');
    expect(html).not.toContain('data-testid="pet-menu"');
    expect(html).not.toContain('data-testid="pet-composer"');
    expect(html).toContain('data-testid="pet-bubble"');
    expect(html).toContain(PET_COPY.bridgeMissing);
  });

  it('有桥时初始状态为待机且不显示错误提示', () => {
    const bridge = {
      version: 1,
      getSnapshot: () => Promise.resolve({ ok: false, error: 'unavailable' }),
      setInteraction: () => Promise.resolve({ ok: true, value: null }),
      beginDrag: () => Promise.resolve({ ok: true, value: null }),
      endDrag: () => Promise.resolve({ ok: true, value: null }),
      previewState: () => Promise.resolve({ ok: true, value: null }),
      quit: () => Promise.resolve({ ok: true, value: null }),
      onSnapshot: () => () => {},
    };
    const html = markup(<PetApp bridge={bridge} />);
    expect(html).toContain('data-testid="pet-avatar"');
    expect(html).toContain('data-state="idle"');
    expect(html).not.toContain('data-testid="pet-notice"');
  });

  it('页面不引用远端字体、图片或网络地址', () => {
    const html = markup(<PetApp bridge={null} />);
    // xmlns 是 SVG 命名空间标识符，不会发起网络请求，先排除再检查。
    const withoutNamespace = html.replace(/xmlns="http:\/\/www\.w3\.org\/2000\/svg"/g, '');
    expect(withoutNamespace).not.toMatch(/https?:\/\//);
    expect(html).not.toContain('<img');
    expect(html).not.toContain('@import');
  });

  it('CSP 允许 blob: 缩略图，其余来源仍锁死在本地', () => {
    const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
    const policy = /content="([^"]+)"/.exec(html)?.[1] ?? '';
    // 附件缩略图是 URL.createObjectURL 生成的 blob:，不放开就整块空白。
    expect(policy).toContain('img-src ');
    expect(policy).toMatch(/img-src[^;]*\bblob:/);
    expect(policy).toMatch(/img-src[^;]*'self'/);
    expect(policy).toMatch(/img-src[^;]*data:/);
    expect(policy).toMatch(/img-src[^;]*pet-avatar:/);
    // 只放开图片：脚本、连接与默认来源不能被顺手放宽。
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("connect-src 'none'");
    expect(policy).toContain("script-src 'self'");
  });
});

/**
 * 回归（WP8-R1 Must-Fix #8）：6 颗悬停按钮全取消后，键盘仍能打开菜单。
 *
 * 悬停快捷按钮是可选装饰：全部取消之后，桌宠上唯一剩下的入口就是角色本身。
 * Shift+F10 / 菜单键必须照常打开菜单，菜单里的设置与退出也必须仍然可用，
 * 否则用户取消完快捷按钮就把自己关在了设置外面。
 */
describe('Must-Fix #8：快捷按钮全取消后菜单仍可由键盘打开', () => {
  it('Shift+F10 与 ContextMenu 都判定为打开菜单，Enter 是打开聊天', () => {
    expect(avatarKeyAction({ key: 'F10', shiftKey: true })).toBe('menu');
    expect(avatarKeyAction({ key: 'ContextMenu' })).toBe('menu');
    expect(avatarKeyAction({ key: 'Enter' })).toBe('chat');
    // 单按 F10 是 Windows 的菜单栏快捷键，不是这只角色的快捷键。
    expect(avatarKeyAction({ key: 'F10' })).toBeNull();
    expect(avatarKeyAction({ key: 'F10', shiftKey: false })).toBeNull();
    expect(avatarKeyAction({ key: 'Escape' })).toBeNull();
  });

  it('hover 为空时桌宠不画快捷按钮，但菜单仍保留设置与退出', () => {
    // 全部取消 = 空数组：桌面那一份偏好读到 []，PetTools 整块不出现。
    const tools = renderToStaticMarkup(
      <PetTools
        register={null}
        hover={[]}
        chatOpen={false}
        canChat
        onChat={() => {}}
        onToggleAppearance={() => {}}
        appearance="light"
        soundEnabled
        onToggleSound={() => {}}
        roamMode="calm"
        onToggleRoam={() => {}}
        onOpenPetSettings={() => {}}
        onHide={() => {}}
      />,
    );
    expect(tools).toBe('');

    // 菜单本身与悬停配置无关：设置与退出始终在。
    vi.stubGlobal('window', { petSettings: { open: () => Promise.resolve({ ok: true }) } });
    try {
      const menu = renderToStaticMarkup(
        <PetMenu
          name={null}
          quickActions={[]}
          chatOpen={false}
          onChat={() => {}}
          quitDisabled={false}
          onQuit={() => {}}
        />,
      );
      expect(menu).toContain('data-testid="pet-menu"');
      expect(menu).not.toContain('pet-menu__grid');
      const settings = /<button[^>]*data-testid="pet-settings"[^>]*>/.exec(menu)?.[0] ?? '';
      const quit = /<button[^>]*data-testid="pet-quit"[^>]*>/.exec(menu)?.[0] ?? '';
      expect(settings).not.toBe('');
      expect(settings).not.toContain('disabled');
      expect(quit).not.toBe('');
      expect(quit).not.toContain('disabled');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
