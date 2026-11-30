import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { AvatarPackDescriptor, AvatarPackManifest } from '@pet/contracts';
import { describe, expect, it } from 'vitest';

import { avatarHitShapes, avatarHitZones, hitZoneOf, isPointInHitShapes } from './hit-regions.js';

/**
 * 用仓库里真实的第一版形象包做输入：命中区必须按素材自己声明的那一份算，
 * 测试里不再抄一套坐标——抄一份就会和素材漂移。
 */
const manifest = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../../assets/avatars/dafeiyu/avatar.json', import.meta.url)),
    'utf8',
  ),
) as AvatarPackManifest;

const pack: Pick<AvatarPackDescriptor, 'manifest'> = { manifest };

/** 角色在窗口里的真实矩形：与 App 里量到的 DOMRect 同形。 */
const rect = { left: 100, top: 40, width: 160, height: 160 };

describe('形象包命中区映射', () => {
  it('把 0..1 的归一化多边形映射到窗口 CSS 像素', () => {
    const zones = avatarHitZones(rect, pack);
    expect(zones.head.length).toBeGreaterThan(0);
    expect(zones.body.length).toBeGreaterThan(0);
    expect(zones.all).toHaveLength(zones.head.length + zones.body.length);
    for (const shape of zones.all) {
      if (shape.kind === 'polygon') {
        for (const point of shape.points) {
          expect(point.x).toBeGreaterThanOrEqual(rect.left);
          expect(point.x).toBeLessThanOrEqual(rect.left + rect.width);
          expect(point.y).toBeGreaterThanOrEqual(rect.top);
          expect(point.y).toBeLessThanOrEqual(rect.top + rect.height);
        }
      }
    }
  });

  it('头部中心命中 head，身体中心命中 body', () => {
    const zones = avatarHitZones(rect, pack);
    // 大肥鱼的头部多边形大致在画布中上部；躯干在中下部。
    const head = { x: rect.left + rect.width * 0.46, y: rect.top + rect.height * 0.3 };
    const body = { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.78 };
    expect(hitZoneOf(head, zones)).toBe('head');
    expect(hitZoneOf(body, zones)).toBe('body');
  });

  it('画布四个角都是透明的，必须穿透', () => {
    const zones = avatarHitZones(rect, pack);
    for (const point of [
      { x: rect.left + 1, y: rect.top + 1 },
      { x: rect.left + rect.width - 1, y: rect.top + 1 },
      { x: rect.left + 1, y: rect.top + rect.height - 1 },
      { x: rect.left + rect.width - 1, y: rect.top + rect.height - 1 },
    ]) {
      expect(hitZoneOf(point, zones)).toBeNull();
    }
  });

  it('内置 SVG 形态退回躯干椭圆 + 耳朵，没有 head 分区', () => {
    const zones = avatarHitZones(rect, null, 'minimal');
    expect(zones.head).toHaveLength(0);
    expect(zones.body).toEqual(avatarHitShapes(rect, 'minimal'));
    expect(hitZoneOf({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }, zones)).toBe(
      'body',
    );
  });

  it('SVG 渲染器的包不吃 sprite 命中区，按内置形态算', () => {
    const svgPack = {
      manifest: { ...manifest, id: 'minimal', renderer: 'svg' as const },
    };
    const zones = avatarHitZones(rect, svgPack, 'round');
    expect(zones.head).toHaveLength(0);
    expect(zones.body).toEqual(avatarHitShapes(rect, 'round'));
  });

  it('空矩形与非法尺寸不产出任何命中区', () => {
    const empty = avatarHitZones({ left: 0, top: 0, width: 0, height: 0 }, pack);
    expect(empty.all).toHaveLength(0);
    expect(hitZoneOf({ x: 0, y: 0 }, empty)).toBeNull();
  });

  it('矩形移动后命中区跟着移动：不缓存绝对坐标', () => {
    const a = avatarHitZones(rect, pack);
    const b = avatarHitZones({ ...rect, left: rect.left + 40 }, pack);
    const head = a.head[0];
    const moved = b.head[0];
    expect(head).toBeDefined();
    expect(moved?.kind).toBe(head?.kind);
    if (head?.kind === 'ellipse' && moved?.kind === 'ellipse') {
      expect(moved.cx).toBeCloseTo(head.cx + 40, 6);
    } else if (head?.kind === 'polygon' && moved?.kind === 'polygon') {
      expect(moved.points[0]?.x).toBeCloseTo((head.points[0]?.x ?? 0) + 40, 6);
    }
  });

  it('既有 avatarHitShapes 导出保持不变：单测与旧调用照旧可用', () => {
    const shapes = avatarHitShapes({ left: 20, top: 240, width: 300, height: 140 });
    expect(shapes.length).toBeGreaterThan(0);
    // viewBox 是正方形，铺进宽矩形后居中：中心必命中，左上角必穿透。
    expect(isPointInHitShapes({ x: 170, y: 310 }, shapes)).toBe(true);
    expect(isPointInHitShapes({ x: 20, y: 240 }, shapes)).toBe(false);
  });
});

describe('镜像命中区', () => {
  /** 期望值：把归一化坐标按 x -> 1 - x 手动翻一份，再映射进 rect。 */
  const expectedX = (x: number) => rect.left + (1 - x) * rect.width;
  const expectedY = (y: number) => rect.top + y * rect.height;

  it('mirrored 时多边形的 x 全部翻到 1 - x，y 保持不变', () => {
    const declared = {
      kind: 'polygon' as const,
      points: [
        { x: 0.35, y: 0.12 },
        { x: 0.65, y: 0.14 },
        { x: 0.72, y: 0.48 },
        { x: 0.24, y: 0.46 },
      ],
    };
    const polygonPack = {
      manifest: {
        ...manifest,
        hitRegions: { head: [declared], body: manifest.hitRegions.body },
      },
    };
    const mirrored = avatarHitZones(rect, polygonPack, 'dafeiyu', true);
    const head = mirrored.head[0];
    expect(head?.kind).toBe('polygon');
    if (head?.kind !== 'polygon') return;
    expect(head.points).toHaveLength(declared.points.length);
    declared.points.forEach((point, index) => {
      expect(head.points[index]?.x).toBeCloseTo(expectedX(point.x), 6);
      expect(head.points[index]?.y).toBeCloseTo(expectedY(point.y), 6);
    });
  });

  it('椭圆的 cx 一起翻，rx 不变：镜像不改变形状大小', () => {
    const ellipsePack = {
      manifest: {
        ...manifest,
        hitRegions: {
          head: [{ kind: 'ellipse' as const, cx: 0.3, cy: 0.25, rx: 0.12, ry: 0.1 }],
          body: [{ kind: 'ellipse' as const, cx: 0.7, cy: 0.7, rx: 0.2, ry: 0.15 }],
        },
      },
    };
    const mirrored = avatarHitZones(rect, ellipsePack, 'dafeiyu', true);
    const head = mirrored.head[0];
    expect(head?.kind).toBe('ellipse');
    if (head?.kind !== 'ellipse') return;
    expect(head.cx).toBeCloseTo(expectedX(0.3), 6);
    expect(head.rx).toBeCloseTo(0.12 * rect.width, 6);
    expect(head.ry).toBeCloseTo(0.1 * rect.height, 6);
    expect(head.cy).toBeCloseTo(expectedY(0.25), 6);
    const body = mirrored.body[0];
    if (body?.kind !== 'ellipse') return;
    expect(body.cx).toBeCloseTo(expectedX(0.7), 6);
  });

  it('不对称的头/身分界会真的换边：左边是头、右边是身，翻过来就相反', () => {
    // 真实素材的头形近似左右对称，用它验不出"换边"；这里用一份明确不对称的
    // 声明，才能证明命中区跟着画面上的朝向一起翻。
    const asymmetric = {
      manifest: {
        ...manifest,
        hitRegions: {
          head: [
            {
              kind: 'polygon' as const,
              points: [
                { x: 0.1, y: 0.1 },
                { x: 0.45, y: 0.1 },
                { x: 0.45, y: 0.5 },
                { x: 0.1, y: 0.5 },
              ],
            },
          ],
          body: [
            {
              kind: 'polygon' as const,
              points: [
                { x: 0.55, y: 0.55 },
                { x: 0.9, y: 0.55 },
                { x: 0.9, y: 0.95 },
                { x: 0.55, y: 0.95 },
              ],
            },
          ],
        },
      },
    };
    // 归一化坐标 -> 窗口点；同一组 x 在镜像前后分别落在哪一侧，就是"换边"的证据。
    const at = (x: number, y: number) => ({
      x: rect.left + rect.width * x,
      y: rect.top + rect.height * y,
    });
    const normal = avatarHitZones(rect, asymmetric, 'dafeiyu', false);
    expect(hitZoneOf(at(0.25, 0.3), normal)).toBe('head');
    expect(hitZoneOf(at(0.75, 0.3), normal)).toBeNull();
    expect(hitZoneOf(at(0.75, 0.75), normal)).toBe('body');
    expect(hitZoneOf(at(0.25, 0.75), normal)).toBeNull();

    // 镜像之后左右互换：原来点头的位置变成空的，原来空的位置变成头/身。
    const mirrored = avatarHitZones(rect, asymmetric, 'dafeiyu', true);
    expect(hitZoneOf(at(0.25, 0.3), mirrored)).toBeNull();
    expect(hitZoneOf(at(0.75, 0.3), mirrored)).toBe('head');
    expect(hitZoneOf(at(0.75, 0.75), mirrored)).toBeNull();
    expect(hitZoneOf(at(0.25, 0.75), mirrored)).toBe('body');
  });

  it('默认不镜像：不传第四个参数时与旧行为完全一致', () => {
    expect(avatarHitZones(rect, pack, 'dafeiyu')).toEqual(
      avatarHitZones(rect, pack, 'dafeiyu', false),
    );
  });

  it('内置 SVG 形态不受 mirrored 影响：它的几何本来就按朝向画', () => {
    expect(avatarHitZones(rect, null, 'minimal', true)).toEqual(
      avatarHitZones(rect, null, 'minimal', false),
    );
    expect(avatarHitZones(rect, null, 'round', true).body).toEqual(avatarHitShapes(rect, 'round'));
  });

  it('镜像后的命中区仍在角色矩形内，不会翻到窗口外面', () => {
    const zones = avatarHitZones(rect, pack, 'dafeiyu', true);
    for (const shape of zones.all) {
      if (shape.kind !== 'polygon') continue;
      for (const point of shape.points) {
        expect(point.x).toBeGreaterThanOrEqual(rect.left - 0.001);
        expect(point.x).toBeLessThanOrEqual(rect.left + rect.width + 0.001);
      }
    }
  });
});
