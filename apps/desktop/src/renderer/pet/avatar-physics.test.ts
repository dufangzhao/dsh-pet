import { describe, expect, it } from 'vitest';

import type { AvatarPhysicsSpec } from '@pet/contracts';

import {
  DIZZY_COOLDOWN_MS,
  DIZZY_FLIPS,
  DIZZY_MIN_VELOCITY,
  DIZZY_WINDOW_MS,
  HOVER_POP_MS,
  LAND_SQUASH_MS,
  REST_DIZZY,
  REST_POSE,
  REST_SWING,
  actionActive,
  actionProgress,
  avatarFrameGap,
  avatarMotionPose,
  composePose,
  hoverBounce,
  idleBreath,
  impactSquashAmplitude,
  landSquash,
  nextAvatarFrame,
  proceduralPose,
  resetDizzyGesture,
  stepDizzy,
  stepSwing,
  updateLanding,
  type LandingState,
} from './avatar-physics.js';

const PHYSICS: AvatarPhysicsSpec = {
  idleBreathAmp: 0.02,
  idleBreathPeriodMs: 2800,
  grabSwingStiffness: 0.14,
  grabSwingDamping: 0.84,
  grabMaxTiltDeg: 14,
  landSquashAmp: 0.22,
  walkSpeedPxPerSec: 78,
};

/** 一帧的步长；弹簧按 60fps 推进。 */
const FRAME = 1000 / 60;

function runSwing(
  velocityX: number,
  frames: number,
  physics: AvatarPhysicsSpec = PHYSICS,
  dragging = true,
) {
  let state = REST_SWING;
  for (let index = 0; index < frames; index += 1) {
    state = stepSwing(state, { velocityX, dragging, dtMs: FRAME, reducedMotion: false }, physics);
  }
  return state;
}

describe('拎起的二阶弹簧', () => {
  it('水平速度把倾角推起来，但不超过 grabMaxTiltDeg', () => {
    // 5000 DIP/s 远超上限；倾角必须夹在 maxTiltDeg 里，不能凭速度无限歪。
    const state = runSwing(5000, 60);
    expect(Math.abs(state.angleDeg)).toBeLessThanOrEqual(PHYSICS.grabMaxTiltDeg);
    expect(Math.abs(state.angleDeg)).toBeGreaterThan(1);
  });

  it('向右拖时向左倒：倾角与速度反号', () => {
    const right = runSwing(600, 30);
    const left = runSwing(-600, 30);
    expect(Math.sign(right.angleDeg)).toBe(-1);
    expect(Math.sign(left.angleDeg)).toBe(1);
    expect(left.angleDeg).toBeCloseTo(-right.angleDeg, 6);
  });

  it('松手后自己回到 0，不需要第二份回正逻辑', () => {
    const held = runSwing(800, 30);
    expect(Math.abs(held.angleDeg)).toBeGreaterThan(0.5);
    let state = held;
    for (let index = 0; index < 180; index += 1) {
      state = stepSwing(
        state,
        { velocityX: 0, dragging: false, dtMs: FRAME, reducedMotion: false },
        PHYSICS,
      );
    }
    expect(state).toEqual(REST_SWING);
  });

  it('reducedMotion 一开就完全静止，残余摆动也一起清掉', () => {
    const held = runSwing(900, 20);
    const stopped = stepSwing(
      held,
      { velocityX: 900, dragging: true, dtMs: FRAME, reducedMotion: true },
      PHYSICS,
    );
    expect(stopped).toEqual(REST_SWING);
  });

  it('刚度与阻尼都为 0 的内置包不会被拖着动', () => {
    const flat: AvatarPhysicsSpec = {
      ...PHYSICS,
      grabSwingStiffness: 0,
      grabSwingDamping: 0,
    };
    expect(runSwing(900, 30, flat)).toEqual(REST_SWING);
  });

  it('掉帧时按比例放大步长，但不会一步跳出发散值', () => {
    const longFrame = stepSwing(
      REST_SWING,
      { velocityX: 900, dragging: true, dtMs: 5000, reducedMotion: false },
      PHYSICS,
    );
    expect(Number.isFinite(longFrame.angleDeg)).toBe(true);
    expect(Math.abs(longFrame.angleDeg)).toBeLessThanOrEqual(PHYSICS.grabMaxTiltDeg);
  });

  it('60、120、144Hz 的钟摆在同一时间到达相同倾角', () => {
    const atQuarterSecond = (rate: number) => {
      let swing = REST_SWING;
      for (let frame = 0; frame < rate / 4; frame += 1) {
        swing = stepSwing(
          swing,
          {
            velocityX: 440,
            dragging: true,
            dtMs: 1000 / rate,
            reducedMotion: false,
          },
          PHYSICS,
        );
      }
      return swing.angleDeg;
    };
    expect(atQuarterSecond(120)).toBeCloseTo(atQuarterSecond(60), 2);
    expect(atQuarterSecond(144)).toBeCloseTo(atQuarterSecond(60), 2);
  });
});

describe('绘制节拍', () => {
  const idle = {
    frameRate: '144',
    lockFps: false,
    reducedMotion: false,
    dragging: false,
    locomotion: 'still',
    squash: 0,
    hoverPop: 0,
    action: null,
    hovered: false,
    expression: 'neutral',
    state: 'idle',
  } as const;

  it('静止待机用 30fps，锁帧与活动姿态使用用户选择的帧率', () => {
    expect(avatarFrameGap(idle)).toBeCloseTo(1000 / 30);
    expect(avatarFrameGap({ ...idle, lockFps: true })).toBeCloseTo(1000 / 144);
    for (const activity of [
      { dragging: true },
      { locomotion: 'walking' },
      { locomotion: 'falling' },
      { squash: 0.1 },
      { hoverPop: 0.1 },
      { hovered: true },
      { expression: 'blush' },
      { state: 'listening' },
      { action: { id: 'land', startedAtMs: 0, spec: { durationMs: 420 } } },
    ] as const) {
      expect(avatarFrameGap({ ...idle, ...activity })).toBeCloseTo(1000 / 144);
    }
    expect(avatarFrameGap({ ...idle, hovered: true, reducedMotion: true })).toBeNull();
  });

  it.each([
    ['60', 60],
    ['120', 120],
    ['144', 144],
    ['unlimited', 240],
  ] as const)('240Hz 刷新时按 %s 选项均匀推进', (frameRate, expected) => {
    const gap = avatarFrameGap({ ...idle, frameRate, lockFps: true })!;
    let due = 0;
    const samples: number[] = [];
    for (let refresh = 0; refresh < 480; refresh += 1) {
      const now = (refresh * 1000) / 240;
      const next = nextAvatarFrame(now, due, gap);
      if (next === null) continue;
      due = next;
      samples.push(refresh);
    }
    expect(samples.filter((sample) => sample >= 240)).toHaveLength(expected);
    samples.slice(2).forEach((sample, index) => {
      const interval = sample - samples[index + 1]!;
      expect(interval).toBeGreaterThanOrEqual(Math.floor(240 / expected));
      expect(interval).toBeLessThanOrEqual(Math.ceil(240 / expected));
    });
  });

  it('允许提前四分之一帧，并在丢帧后恢复原节拍', () => {
    expect(nextAvatarFrame(94.99, 100, 20)).toBeNull();
    expect(nextAvatarFrame(95, 100, 20)).toBe(120);
    expect(nextAvatarFrame(155, 100, 20)).toBe(180);
  });
});

describe('下落、触地与悬停微动', () => {
  const sample = {
    locomotion: 'falling',
    dragging: false,
    velocityY: 0,
    now: 0,
    amp: PHYSICS.landSquashAmp,
    reducedMotion: false,
  } as const;
  const rest: LandingState = {
    locomotion: 'still',
    dragging: false,
    peakFallSpeed: 0,
    rebound: null,
  };

  it('空中的拉伸随下落速度变化，上限 13%，并随水平速度倾斜', () => {
    const fall = {
      ...sample,
      facing: 'right',
      velocityX: 450,
      state: 'idle',
      expression: 'neutral',
      elapsedMs: 200,
    } as const;
    const slow = avatarMotionPose({ ...fall, velocityY: 300 }, PHYSICS, 152);
    const fast = avatarMotionPose({ ...fall, velocityY: 1800 }, PHYSICS, 152);
    expect(slow.scaleY).toBeGreaterThan(1);
    expect(slow.scaleY).toBeLessThan(fast.scaleY);
    expect(fast.scaleY).toBeCloseTo(1.13);
    expect(fast.scaleX * fast.scaleY).toBeCloseTo(1);
    expect(fast.tiltDeg).toBeLessThan(0);
    expect(avatarMotionPose({ ...fall, velocityY: -300 }, PHYSICS, 152).scaleY).toBe(1);
  });

  it('只在第一次触地报告下降峰值并缩放回弹，松手原地只做软回弹', () => {
    const falling = updateLanding(rest, { ...sample, velocityY: 960 });
    const slower = updateLanding(falling, { ...sample, velocityY: 720, now: 16 });
    expect(slower.impactSpeed).toBeNull();
    expect(slower.rebound).toBeNull();
    const grounded = { ...sample, locomotion: 'still', now: 32 } as const;
    const landed = updateLanding(slower, grounded);
    expect(landed.impactSpeed).toBe(960);
    expect(landed.rebound?.amp).toBeCloseTo(0.22 * 0.8);
    expect(updateLanding(landed, grounded).impactSpeed).toBeNull();
    expect(impactSquashAmplitude(100, 0.22)).toBeCloseTo(0.22 * 0.4);
    expect(impactSquashAmplitude(2400, 0.22)).toBeCloseTo(0.22 * 1.15);
    const released = updateLanding({ ...rest, dragging: true }, grounded);
    expect(released.impactSpeed).toBeNull();
    expect(released.rebound?.amp).toBeLessThan(landed.rebound!.amp);
    expect(updateLanding(slower, { ...grounded, reducedMotion: true }).rebound).toBeNull();
  });

  it('悬停弹跳先压后弹，280ms 内结束', () => {
    expect(hoverBounce(0)).toBe(0);
    expect(hoverBounce(HOVER_POP_MS / 4)).toBeGreaterThan(0);
    expect(hoverBounce(HOVER_POP_MS * 0.75)).toBeLessThan(0);
    expect(hoverBounce(HOVER_POP_MS)).toBe(0);
  });
});

describe('落地回弹与待机呼吸', () => {
  it('落地挤压从 0 起跳、衰减到时长的末端归零', () => {
    expect(landSquash(0, 0.18)).toBeCloseTo(0.18, 6);
    expect(landSquash(LAND_SQUASH_MS, 0.18)).toBe(0);
    expect(landSquash(LAND_SQUASH_MS + 1, 0.18)).toBe(0);
    expect(landSquash(-1, 0.18)).toBe(0);
    // 中间有回弹：不是单调递减到 0 的直线。
    expect(landSquash(LAND_SQUASH_MS / 3, 0.18)).toBeLessThan(0);
    expect(landSquash((LAND_SQUASH_MS * 2) / 3, 0.18)).toBeGreaterThan(0);
  });

  it('呼吸是一个 0..1 的周期，端点与中点都确定', () => {
    expect(idleBreath(0, 3200)).toBeCloseTo(0, 6);
    expect(idleBreath(1600, 3200)).toBeCloseTo(1, 6);
    expect(idleBreath(3200, 3200)).toBeCloseTo(0, 6);
    // 周期非法时不除零、不出 NaN。
    expect(Number.isFinite(idleBreath(10, 0))).toBe(true);
  });
});

describe('程序化动作', () => {
  it('跳跃先离地再落回，末帧回到静止姿态', () => {
    expect(proceduralPose('jump', 0, 320).offsetY).toBeCloseTo(0, 6);
    expect(proceduralPose('jump', 0.5, 320).offsetY).toBeLessThan(0);
    const last = proceduralPose('jump', 1, 320);
    expect(last.offsetY).toBeCloseTo(0, 6);
    expect(last.tiltDeg).toBeCloseTo(0, 6);
    expect(last.scaleY).toBeCloseTo(1, 6);
  });

  it('转圈走满一圈，末帧正好回到正面', () => {
    expect(proceduralPose('spin', 0.25, 320).spinDeg).toBeCloseTo(90, 6);
    expect(proceduralPose('spin', 1, 320).spinDeg).toBeCloseTo(360, 6);
  });

  it('动作位移跟着角色尺寸缩放，小档位不会跳得比大档位还远', () => {
    const small = Math.abs(proceduralPose('jump', 0.5, 120).offsetY);
    const large = Math.abs(proceduralPose('jump', 0.5, 320).offsetY);
    expect(small).toBeLessThan(large);
  });

  it('进度越界会被夹住，不会算出动作之外的姿态', () => {
    expect(proceduralPose('nod', -1, 320)).toEqual(proceduralPose('nod', 0, 320));
    expect(proceduralPose('nod', 4, 320)).toEqual(proceduralPose('nod', 1, 320));
  });
});

describe('姿态合成', () => {
  it('呼吸与挤压同时生效时互不覆盖', () => {
    const pose = composePose({
      swing: { angleDeg: 6, velocity: 0 },
      motion: { ...REST_POSE, offsetY: -3, scaleX: 1 / 1.02, scaleY: 1.02 },
      squash: 0.1,
    });
    expect(pose.tiltDeg).toBeCloseTo(6, 6);
    expect(pose.offsetY).toBeLessThan(0);
    expect(pose.scaleX).toBeGreaterThan(1);
    expect(pose.scaleY).toBeLessThan(1);
  });

  it('什么都不给就是静止姿态', () => {
    expect(composePose({})).toEqual(REST_POSE);
  });
});

describe('快速晃动触发眩晕', () => {
  /** 一次真正的左右晃动：每次翻转都要够快，且首尾方向交替。 */
  const SHAKE = [600, -600, 600, -600, 600, -600] as const;

  it('速度符号来回翻转够次数才算晕', () => {
    let state = REST_DIZZY;
    let dizzy = false;
    SHAKE.forEach((velocity, index) => {
      const step = stepDizzy(state, velocity, index * 100);
      state = step.state;
      dizzy = dizzy || step.dizzy;
    });
    expect(dizzy).toBe(true);
    // 触发后进入冷却：马上再来一次不重复触发。
    expect(stepDizzy(state, 600, 400).dizzy).toBe(false);
    expect(state.cooldownUntilMs).toBeGreaterThan(0);
  });

  it('同一方向的连续速度不算晃动', () => {
    let state = REST_DIZZY;
    for (let index = 0; index < 20; index += 1) {
      const step = stepDizzy(state, 900, index * 50);
      expect(step.dizzy).toBe(false);
      state = step.state;
    }
    // 只记下了第一次摆动，没有累计到翻转。
    expect(state.direction).toBe(1);
    expect(state.flips).toBe(1);
  });

  it('两次短拖拽各自计数，拖拽边界不清除已触发的冷却', () => {
    let state = REST_DIZZY;
    for (let time = 0; time <= 200; time += 200) {
      state = resetDizzyGesture(state);
      state = stepDizzy(state, 600, time).state;
      const second = stepDizzy(state, -600, time + 100);
      expect(second.dizzy).toBe(false);
      expect(second.state.flips).toBe(2);
      state = second.state;
    }
    state = stepDizzy(state, 600, 400).state;
    const triggered = stepDizzy(state, -600, 500);
    expect(triggered.dizzy).toBe(true);

    state = resetDizzyGesture(triggered.state);
    expect(state).toEqual({ ...REST_DIZZY, cooldownUntilMs: 500 + DIZZY_COOLDOWN_MS });
    for (const [index, velocity] of SHAKE.entries()) {
      const step = stepDizzy(state, velocity, 600 + index * 100);
      expect(step.dizzy).toBe(false);
      state = step.state;
    }
  });

  it('速度低于阈值不算一次有意的晃动', () => {
    let state = REST_DIZZY;
    for (let index = 0; index < 20; index += 1) {
      const step = stepDizzy(state, DIZZY_MIN_VELOCITY - 1, index * 100);
      state = step.state;
      expect(step.dizzy).toBe(false);
    }
    expect(state.direction).toBe(0);
  });

  it('翻转间隔超过窗口就重新计数，慢慢摇不会晕', () => {
    let state = REST_DIZZY;
    let dizzy = false;
    for (let index = 0; index < DIZZY_FLIPS * 2; index += 1) {
      const step = stepDizzy(state, index % 2 === 0 ? 600 : -600, index * (DIZZY_WINDOW_MS + 1));
      state = step.state;
      dizzy = dizzy || step.dizzy;
    }
    expect(dizzy).toBe(false);
  });

  it('冷却结束后可以再晕一次', () => {
    let state = REST_DIZZY;
    let dizzy = false;
    SHAKE.forEach((velocity, index) => {
      const step = stepDizzy(state, velocity, index * 100);
      state = step.state;
      dizzy = dizzy || step.dizzy;
    });
    expect(dizzy).toBe(true);
    let again = false;
    const start = state.cooldownUntilMs + 1;
    SHAKE.forEach((velocity, index) => {
      const step = stepDizzy(state, velocity, start + index * 100);
      state = step.state;
      again = again || step.dizzy;
    });
    expect(again).toBe(true);
    expect(state.cooldownUntilMs).toBeGreaterThan(start + DIZZY_COOLDOWN_MS - 1);
  });
});

describe('动作的生命周期', () => {
  it('进度在时长内是 0..1，过期就是 null', () => {
    const action = {
      id: 'wave',
      spec: { procedural: 'wave' as const, durationMs: 900 },
      startedAtMs: 1000,
    };
    expect(actionProgress(action, 1000)).toBe(0);
    expect(actionProgress(action, 1450)).toBeCloseTo(0.5, 6);
    expect(actionProgress(action, 1900)).toBe(1);
    expect(actionProgress(action, 1901)).toBeNull();
    expect(actionActive(action, 1901)).toBe(false);
  });

  it('零时长的动作只在一瞬有效，不会除零', () => {
    const action = { id: 'land', spec: { durationMs: 0 }, startedAtMs: 0 };
    expect(actionProgress(action, 0)).toBe(1);
    expect(actionProgress(action, 1)).toBeNull();
  });
});
