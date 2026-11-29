import { describe, expect, it } from 'vitest';

import {
  clampIntoDisplay,
  dragPosition,
  ensureVisible,
  fitInsideWorkArea,
  FULL_VISIBLE_MARGIN_DIP,
  groundBounds,
  groundY,
  initialBounds,
  isFullyInside,
  isVisibleEnough,
  MIN_VISIBLE_EDGE_DIP,
  restoreVisible,
  roundRect,
  selectDisplay,
  walkPath,
  type DisplayLike,
} from './pet-geometry.js';
import { parsePetPosition } from './pet-position.js';

const main: DisplayLike = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  scaleFactor: 1,
};

/** 主屏左侧的副屏：负坐标、150% 缩放，Windows 上很常见。 */
const leftHiDpi: DisplayLike = {
  id: 2,
  bounds: { x: -2560, y: -200, width: 2560, height: 1440 },
  workArea: { x: -2560, y: -200, width: 2560, height: 1400 },
  scaleFactor: 1.5,
};

/** 主屏右侧的副屏：125% 缩放。 */
const right: DisplayLike = {
  id: 3,
  bounds: { x: 1920, y: 0, width: 1280, height: 1024 },
  workArea: { x: 1920, y: 0, width: 1280, height: 984 },
  scaleFactor: 1.25,
};

const displays = [main, leftHiDpi, right];

describe('dragPosition', () => {
  it('按光标 DIP 差值平移，不因缩放比例二次换算', () => {
    const start = { x: 100, y: 200, width: 360, height: 420 };
    const cursor = { x: 500, y: 600 };
    expect(dragPosition(start, cursor, { x: 560, y: 640 })).toEqual({ x: 160, y: 240 });
  });

  it('支持负坐标屏幕上的拖拽', () => {
    const start = { x: -2400, y: -100, width: 360, height: 420 };
    const cursor = { x: -2400, y: -100 };
    expect(dragPosition(start, cursor, { x: -2600, y: 40 })).toEqual({ x: -2600, y: 40 });
  });

  it('返回整数 DIP，避免亚像素累积漂移', () => {
    const start = { x: 0, y: 0, width: 360, height: 420 };
    expect(dragPosition(start, { x: 0, y: 0 }, { x: 10.6, y: -4.4 })).toEqual({ x: 11, y: -4 });
  });
});

describe('isVisibleEnough / ensureVisible', () => {
  it('完全在屏幕内时不移动窗口', () => {
    const bounds = { x: 200, y: 200, width: 360, height: 420 };
    expect(ensureVisible(bounds, displays)).toEqual(bounds);
  });

  it('只剩一条边可抓时也不强行吸附，避免拖拽中窗口跳动', () => {
    const bounds = { x: 1870, y: 900, width: 360, height: 420 };
    expect(isVisibleEnough(bounds, displays)).toBe(true);
    expect(ensureVisible(bounds, displays)).toEqual(bounds);
  });

  it('屏幕被移除、窗口完全在屏幕外时拉回最近屏幕的可见区域', () => {
    // 窗口中心离右侧副屏最近，因此应被夹进右侧副屏而不是主屏。
    const bounds = { x: 5000, y: 300, width: 360, height: 420 };
    expect(isVisibleEnough(bounds, displays)).toBe(false);
    const recovered = ensureVisible(bounds, displays);
    const area = right.workArea;
    expect(recovered.x).toBe(area.x + area.width - MIN_VISIBLE_EDGE_DIP);
    expect(recovered.x + recovered.width).toBeGreaterThan(area.x);
    expect(isVisibleEnough(recovered, displays)).toBe(true);
  });

  it('负坐标屏幕被移除后也能回到主屏可见区域', () => {
    const bounds = { x: -3000, y: 100, width: 360, height: 420 };
    const recovered = ensureVisible(bounds, [main, right]);
    expect(isVisibleEnough(recovered, [main, right])).toBe(true);
    expect(recovered.x).toBeGreaterThanOrEqual(main.workArea.x - 360);
  });

  it('夹取时至少留下最小可抓取边', () => {
    const bounds = { x: -10000, y: -10000, width: 360, height: 420 };
    const clamped = clampIntoDisplay(bounds, main);
    expect(clamped.x).toBe(main.workArea.x - 360 + MIN_VISIBLE_EDGE_DIP);
    expect(clamped.y).toBe(main.workArea.y - 420 + MIN_VISIBLE_EDGE_DIP);
  });

  it('没有屏幕信息时原样返回，不抛异常', () => {
    const bounds = { x: 10, y: 10, width: 360, height: 420 };
    expect(ensureVisible(bounds, [])).toEqual(bounds);
  });
});

describe('restoreVisible（拖拽结束/显示器变化后的完整可见）', () => {
  it('只剩 48DIP 透明边时，ensureVisible 不动但 restoreVisible 把窗口完整夹回', () => {
    // 窗口右下角超出主屏，屏幕上只剩一条可抓的边——旧逻辑认为“够可见”就不动。
    const bounds = { x: 1870, y: 900, width: 360, height: 420 };
    expect(ensureVisible(bounds, displays)).toEqual(bounds);

    const target = selectDisplay(bounds, displays);
    expect(target).not.toBeNull();
    const restored = restoreVisible(bounds, displays);
    expect(restored).not.toEqual(bounds);
    // 完整落在（交集更大的）目标屏工作区内，角色与退出按钮都不会被裁掉。
    const area = (target as DisplayLike).workArea;
    expect(restored.x).toBeGreaterThanOrEqual(area.x);
    expect(restored.y).toBeGreaterThanOrEqual(area.y);
    expect(restored.x + restored.width).toBeLessThanOrEqual(area.x + area.width);
    expect(restored.y + restored.height).toBeLessThanOrEqual(area.y + area.height);
  });

  it('完整夹入时留出可读的边距，而不是紧贴任务栏', () => {
    const bounds = { x: 5000, y: 5000, width: 360, height: 420 };
    const target = selectDisplay(bounds, displays);
    expect(target?.id).toBe(right.id);
    const restored = restoreVisible(bounds, displays);
    const area = right.workArea;
    expect(restored.x).toBe(area.x + area.width - 360 - FULL_VISIBLE_MARGIN_DIP);
    expect(restored.y).toBe(area.y + area.height - 420 - FULL_VISIBLE_MARGIN_DIP);
  });

  it('已经完整可见时不做任何位移，避免无意义的抖动', () => {
    const bounds = { x: 200, y: 200, width: 360, height: 420 };
    expect(restoreVisible(bounds, displays)).toEqual(bounds);
  });

  it.each([-900, 900])('小屏放不下整个窗口时从 %s 夹回工作区并缩小窗口', (position) => {
    const tiny: DisplayLike = {
      id: 9,
      bounds: { x: 0, y: 0, width: 320, height: 240 },
      workArea: { x: 0, y: 0, width: 320, height: 200 },
      scaleFactor: 1,
    };
    expect(restoreVisible({ x: position, y: position, width: 360, height: 420 }, [tiny])).toEqual(
      tiny.workArea,
    );
  });

  it('负坐标副屏上同样按工作区完整夹入', () => {
    const bounds = { x: -6000, y: -3000, width: 360, height: 420 };
    const restored = restoreVisible(bounds, displays);
    const area = leftHiDpi.workArea;
    expect(restored.x).toBe(area.x + FULL_VISIBLE_MARGIN_DIP);
    expect(restored.y).toBe(area.y + FULL_VISIBLE_MARGIN_DIP);
    expect(selectDisplay(restored, displays)?.id).toBe(leftHiDpi.id);
  });

  it('没有显示器信息时原样返回，不抛异常', () => {
    const bounds = { x: 10, y: 10, width: 360, height: 420 };
    expect(restoreVisible(bounds, [])).toEqual(bounds);
  });
});

describe('isFullyInside', () => {
  it('完全落在工作区内为真，越界一点也为假', () => {
    const area = main.workArea;
    expect(isFullyInside({ x: 100, y: 100, width: 360, height: 420 }, area)).toBe(true);
    expect(isFullyInside({ x: -1, y: 100, width: 360, height: 420 }, area)).toBe(false);
    expect(
      isFullyInside({ x: area.x + area.width - 359, y: 100, width: 360, height: 420 }, area),
    ).toBe(false);
  });
});

describe('fitInsideWorkArea', () => {
  it('放得下时返回夹取结果，放不下时返回 null 交给兜底', () => {
    const fits = fitInsideWorkArea({ x: 5000, y: 5000, width: 360, height: 420 }, main);
    expect(fits).not.toBeNull();
    expect(fits?.width).toBe(360);

    const wide = fitInsideWorkArea({ x: 0, y: 0, width: 5000, height: 420 }, main);
    expect(wide).toBeNull();
  });

  it('margin 为 0 时允许贴边但不越界', () => {
    const fitted = fitInsideWorkArea({ x: 9999, y: 9999, width: 360, height: 420 }, main, 0);
    expect(fitted).toEqual({
      x: main.workArea.x + main.workArea.width - 360,
      y: main.workArea.y + main.workArea.height - 420,
      width: 360,
      height: 420,
    });
  });
});

describe('selectDisplay', () => {
  it('按交集面积选择跨屏窗口所在的主屏', () => {
    // 1700..2060 与主屏交集 220，与右屏交集 140，主屏胜出。
    const bounds = { x: 1700, y: 100, width: 360, height: 420 };
    expect(selectDisplay(bounds, displays)?.id).toBe(main.id);
  });

  it('跨屏窗口以交集更大的那一侧为准', () => {
    const bounds = { x: 1800, y: 100, width: 360, height: 420 };
    expect(selectDisplay(bounds, displays)?.id).toBe(right.id);
  });

  it('负坐标屏幕上按交集选择', () => {
    const bounds = { x: -2400, y: -100, width: 360, height: 420 };
    expect(selectDisplay(bounds, displays)?.id).toBe(leftHiDpi.id);
  });

  it('没有交集时退化为中心距离最近', () => {
    const bounds = { x: 6000, y: 3000, width: 360, height: 420 };
    expect(selectDisplay(bounds, displays)?.id).toBe(right.id);
  });

  it('没有屏幕时返回 null', () => {
    expect(selectDisplay({ x: 0, y: 0, width: 10, height: 10 }, [])).toBeNull();
  });
});

describe('initialBounds', () => {
  const left: DisplayLike = {
    ...leftHiDpi,
    bounds: { ...leftHiDpi.bounds, x: -1920, width: 1920 },
    workArea: { ...leftHiDpi.workArea, x: -1920, width: 1920 },
  };

  it('首次启动站在主屏右侧任务栏上沿', () => {
    const bounds = initialBounds(main.workArea, { width: 360, height: 420 }, displays);
    expect(bounds).toEqual({ x: 1536, y: 620, width: 360, height: 420 });
  });

  it.each([
    [{ x: -700, displayId: 2 }, -700, 789],
    [{ x: -700 }, -700, 789],
    [{ x: -4000 }, -1920, 789],
    [{ x: 2500 }, 2500, 573],
    [{ x: -700, displayId: 9 }, 0, 629],
    [{ x: 2500, displayId: 2 }, -380, 789],
  ])('恢复位置 %j 并贴在目标屏的地面', (stored, x, y) => {
    const size = { width: 380, height: 420 };
    expect(
      initialBounds(main.workArea, size, [main, left, right], 24, 9, parsePetPosition(stored)),
    ).toEqual({
      ...size,
      x,
      y,
    });
  });

  it('副屏拔出后回到主屏，即使另一个副屏包含同一横坐标', () => {
    const lower = { ...left, id: 4 };
    const saved = parsePetPosition({ x: -700, displayId: left.id });
    expect(
      initialBounds(main.workArea, { width: 380, height: 420 }, [main, lower], 24, 9, saved),
    ).toMatchObject({ x: 0, y: 629 });
  });
});

describe('taskbar ground', () => {
  const bounds = { x: -2390, y: 200, width: 360, height: 420 };

  it('按 DIP 四舍五入脚底留白，并受屏幕底边限制', () => {
    expect(groundY(bounds, main, -4)).toBe(620);
    expect(groundY(bounds, main, 9.5)).toBe(630);
    expect(groundY(bounds, main, 100)).toBe(660);
    expect(groundY(bounds, { ...main, workArea: main.bounds }, 10)).toBe(660);
  });

  it('在负坐标副屏落地并沿同一地面走动', () => {
    expect(groundBounds({ ...bounds, x: -2600 }, displays, 9)).toEqual({
      ...bounds,
      x: -2560,
      y: 789,
    });
    expect(walkPath(bounds, leftHiDpi, 'right', 9)).toEqual({
      start: { ...bounds, y: 789 },
      endX: -360,
    });
  });

  it.each([
    [400, 399, 1, 1],
    [380, 380, 9, 0],
  ])('用小工作区实际窗口高度 %s 计算地面并避免整屏覆盖', (workHeight, height, y, restoredY) => {
    const display: DisplayLike = {
      id: 9,
      bounds: { x: 0, y: 0, width: 360, height: 400 },
      workArea: { x: 0, y: 0, width: 360, height: workHeight },
      scaleFactor: 1,
    };
    const oversized = { x: 10, y: 100, width: 380, height: 420 };
    const grounded = { x: 0, y, width: 360, height };
    expect(initialBounds(display.workArea, oversized, [display], 24, 9)).toEqual(grounded);
    expect(groundY(oversized, display, 9)).toBe(y);
    expect(groundBounds(oversized, [display], 9)).toEqual(grounded);
    expect(restoreVisible(oversized, [display])).toEqual({ ...grounded, y: restoredY });
    expect(walkPath(oversized, display, 'right', 9)).toEqual({ start: grounded, endX: 0 });
  });
});

describe('roundRect', () => {
  it('把 DIP 取整，避免 Windows 上出现半像素模糊', () => {
    expect(roundRect({ x: 1.4, y: -1.6, width: 359.5, height: 420.2 })).toEqual({
      x: 1,
      y: -2,
      width: 360,
      height: 420,
    });
  });
});
