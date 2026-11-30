import type { AvatarPackDescriptor, AvatarPackManifest } from '@pet/contracts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  PREVIEW_MAX_LIFT_PX,
  REST_PREVIEW_MOTION,
  clampPreviewPosition,
  previewActionsForPack,
  previewSnapshotOf,
  releasePreviewDrag,
  stepPreviewFall,
  stepPreviewWalk,
  type PreviewWalkPlan,
} from './pet-preview-stage.js';

const dafeiyuManifest = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../../../assets/avatars/dafeiyu/avatar.json', import.meta.url)),
    'utf8',
  ),
) as AvatarPackManifest;

const dafeiyuPack: AvatarPackDescriptor = {
  origin: 'builtin',
  manifest: dafeiyuManifest,
  assetUrls: {},
  previewUrl: 'pet-avatar://pack/dafeiyu/preview.webp',
};

describe('设置台预览舞台物理与巡步', () => {
  it('水平位移夹在舞台边框内，垂直位移只允许抬起不能穿地', () => {
    expect(clampPreviewPosition(500, -200, 480)).toEqual({ x: 154, y: -PREVIEW_MAX_LIFT_PX });
    expect(clampPreviewPosition(-500, 40, 480)).toEqual({ x: -154, y: 0 });
    expect(clampPreviewPosition(30, -20, 120)).toEqual({ x: 0, y: -20 });
  });

  it('抬起松手后进入自由落体并最终贴回地面触发 landed', () => {
    const lifted = {
      ...REST_PREVIEW_MOTION,
      x: 40,
      y: -44,
      velocityX: 120,
      velocityY: -40,
    };
    const released = releasePreviewDrag(lifted, false);
    expect(released.locomotion).toBe('falling');
    expect(released.y).toBe(-44);

    let current = released;
    let landed = false;
    for (let i = 0; i < 60; i++) {
      const next = stepPreviewFall(current, 1 / 60, 520);
      current = next.motion;
      if (next.landed) {
        landed = true;
        break;
      }
    }
    expect(landed).toBe(true);
    expect(current.y).toBe(0);
    expect(current.locomotion).toBe('still');
    expect(current.velocityY).toBe(0);
  });

  it('减少动画或贴地松手时不进入下落', () => {
    expect(releasePreviewDrag({ ...REST_PREVIEW_MOTION, y: -60 }, true)).toMatchObject({
      y: 0,
      locomotion: 'still',
    });
    expect(releasePreviewDrag({ ...REST_PREVIEW_MOTION, y: -1 }, false)).toMatchObject({
      y: 0,
      locomotion: 'still',
    });
  });

  it('舞台巡步完整走完「向左 → 向右 → 回中」并自动停步回正', () => {
    let motion = REST_PREVIEW_MOTION;
    let plan: PreviewWalkPlan | null = { leg: 'left', speed: 120 };
    const visitedLegs = new Set<string>();
    const seenFacings = new Set<string>();
    for (let i = 0; i < 600 && plan !== null; i++) {
      visitedLegs.add(plan.leg);
      const next = stepPreviewWalk(motion, plan, 1 / 60, 520);
      motion = next.motion;
      plan = next.plan;
      if (motion.locomotion === 'walking') seenFacings.add(motion.facing);
    }
    expect(plan).toBeNull();
    expect(visitedLegs).toEqual(new Set(['left', 'right', 'center']));
    expect(seenFacings).toEqual(new Set(['left', 'right']));
    expect(motion.x).toBe(0);
    expect(motion.locomotion).toBe('still');
  });

  it('按内置大肥鱼清单生成可试播动作并正确拼装预览快照', () => {
    const actions = previewActionsForPack(dafeiyuPack);
    expect(actions.map((item) => item.id)).toEqual([
      'wave',
      'nod',
      'shake',
      'jump',
      'bounce',
      'spin',
      'pat',
    ]);
    expect(previewActionsForPack(null)).toEqual([]);

    const snap = previewSnapshotOf('thinking', { ...REST_PREVIEW_MOTION, x: -30, y: -24 }, true);
    expect(snap).toMatchObject({
      state: 'thinking',
      dragging: true,
      locomotion: 'still',
      bounds: { x: -30, y: -24 },
    });
  });
});
