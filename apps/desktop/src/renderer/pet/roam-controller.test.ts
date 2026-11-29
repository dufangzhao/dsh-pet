import { describe, expect, it } from 'vitest';

import {
  ROAM_INTERVALS,
  ROAM_TARGETS,
  RoamController,
  effectiveRoamState,
  nextRoamDelay,
  pickRoamTarget,
  restingState,
  roamAllowed,
  roamDecision,
  roamShouldStop,
  type RoamContext,
  type RoamMode,
} from './roam-controller.js';

const IDLE: RoamContext = {
  mode: 'calm',
  state: 'idle',
  dragging: false,
  hovered: false,
  menuOpen: false,
  composing: false,
  firstRun: false,
  reducedMotion: false,
  walking: false,
};

/** 手动调度器：不依赖真实计时器，测试自己决定什么时候到点。 */
function timers() {
  let pending: { id: number; run: () => void; delay: number }[] = [];
  let nextId = 1;
  return {
    schedule(run: () => void, delayMs: number): () => void {
      const id = nextId;
      nextId += 1;
      pending.push({ id, run, delay: delayMs });
      return () => {
        pending = pending.filter((entry) => entry.id !== id);
      };
    },
    fire(): number {
      const entry = pending.shift();
      if (entry === undefined) throw new Error('没有待触发的调度');
      entry.run();
      return entry.delay;
    },
    get delays(): readonly number[] {
      return pending.map((entry) => entry.delay);
    },
    get size(): number {
      return pending.length;
    },
  };
}

function make(over: Partial<RoamContext> = {}, random: () => number = () => 0) {
  const context: RoamContext = { ...IDLE, ...over };
  const queue = timers();
  const walks: { target: string; speed: number }[] = [];
  let stops = 0;
  const controller = new RoamController({
    context: () => context,
    walkTo: (target, speed) => walks.push({ target: String(target), speed }),
    stopWalk: () => {
      stops += 1;
    },
    schedule: queue.schedule,
    random,
  });
  return {
    context,
    queue,
    walks,
    controller,
    stops: () => stops,
    /** 模拟主进程推送的新快照：同一份 context 原地改，控制器下次读到的就是它。 */
    sync(patch: Partial<RoamContext>): void {
      Object.assign(context, patch);
    },
  };
}

describe('回复结束后恢复闲逛', () => {
  it('气泡还在显示时不闲逛', () => {
    const state = effectiveRoamState({
      state: 'replying',
      bubbleVisible: true,
      speaking: false,
      scriptPlaying: false,
    });
    expect(state).toBe('replying');
    expect(roamAllowed({ ...IDLE, state })).toBe(false);
  });

  it('气泡显示中即使朗读也仍算在回复', () => {
    expect(
      restingState('replying', true, true),
      '气泡没收起就不该回到 idle：用户还在看这条回复',
    ).toBe('replying');
  });

  it('气泡消失、朗读与剧本都结束：状态回到 idle 并重新调度自主走动', () => {
    const state = effectiveRoamState({
      state: 'replying',
      bubbleVisible: false,
      speaking: false,
      scriptPlaying: false,
    });
    expect(state).toBe('idle');

    // 走一遍 App 真正用的判定：该重新排一次，而不是永远暂停。
    const context = { ...IDLE, state };
    expect(roamShouldStop(context)).toBe(false);
    expect(roamDecision(context)).toBe('restart');

    const { queue, walks, controller, sync } = make({ state });
    controller.restart();
    expect(queue.size).toBe(1);
    queue.fire();
    expect(walks).toHaveLength(1);
    // 走完一轮继续排下一次：闲逛真的恢复了，不是只走这一下。
    expect(queue.size).toBe(1);

    // 期间新气泡出现：立刻停止再走。
    sync({ state: 'replying' });
    expect(roamDecision({ ...context, state: 'replying' })).toBe('pause');
    controller.pause();
    expect(queue.size).toBe(0);
    controller.dispose();
  });

  it('朗读还没停下时不回到 idle', () => {
    expect(
      effectiveRoamState({
        state: 'replying',
        bubbleVisible: false,
        speaking: true,
        scriptPlaying: false,
      }),
    ).toBe('replying');
  });

  it('剧本还在播时不回到 idle：它自己占着形象', () => {
    expect(
      effectiveRoamState({
        state: 'replying',
        bubbleVisible: false,
        speaking: false,
        scriptPlaying: true,
      }),
    ).toBe('replying');
  });

  it('其它状态不受这条规则影响', () => {
    for (const state of ['idle', 'listening', 'thinking', 'error', null] as const) {
      expect(restingState(state, false, false), JSON.stringify(state) + ' 不该被改写成 idle').toBe(
        state,
      );
    }
  });
});

describe('什么时候允许自己走', () => {
  it('只有待机、没有任何交互、没开减少动画时才允许', () => {
    expect(roamAllowed(IDLE)).toBe(true);
  });

  it('任一交互都立刻禁止', () => {
    for (const blocked of [
      { dragging: true },
      { hovered: true },
      { menuOpen: true },
      { composing: true },
      { firstRun: true },
      { reducedMotion: true },
      { walking: true },
    ] satisfies Partial<RoamContext>[]) {
      expect(roamAllowed({ ...IDLE, ...blocked }), JSON.stringify(blocked)).toBe(false);
    }
  });

  it('"该停"与"能不能走"分开：walking 只禁止再走一次，不算该停', () => {
    // 走动中收到同样的快照，不能判成"有交互来了"。
    const walking = { ...IDLE, walking: true };
    expect(roamShouldStop(walking)).toBe(false);
    expect(roamAllowed(walking)).toBe(false);
    // 真交互既该停、也不允许走。
    for (const blocked of [
      { dragging: true },
      { hovered: true },
      { menuOpen: true },
      { composing: true },
      { firstRun: true },
      { reducedMotion: true },
      { state: 'thinking' as const },
      { mode: 'off' as const },
    ] satisfies Partial<RoamContext>[]) {
      const context = { ...IDLE, ...blocked };
      expect(roamShouldStop(context), JSON.stringify(blocked)).toBe(true);
      expect(roamAllowed(context), JSON.stringify(blocked)).toBe(false);
    }
  });

  it('非 idle 的状态不走：聆听、思考、回复、出错时都留在原地', () => {
    for (const state of ['listening', 'thinking', 'replying', 'error'] as const) {
      expect(roamAllowed({ ...IDLE, state })).toBe(false);
    }
  });

  it('roam=off 完全不走', () => {
    expect(roamAllowed({ ...IDLE, mode: 'off' })).toBe(false);
    expect(nextRoamDelay('off', () => 0)).toBeNull();
  });
});

describe('上下文变化时对控制器的决定', () => {
  it('没有交互、也没在走：重新排一次', () => {
    expect(roamDecision(IDLE)).toBe('restart');
  });

  it('正在走：只暂停计时，不发 stopWalk', () => {
    expect(roamDecision({ ...IDLE, walking: true })).toBe('pause');
  });

  it('交互来了但没在走：只暂停计时，不发 stopWalk', () => {
    for (const blocked of [
      { dragging: true },
      { hovered: true },
      { menuOpen: true },
      { composing: true },
      { firstRun: true },
      { reducedMotion: true },
      { state: 'replying' as const },
      { mode: 'off' as const },
    ] satisfies Partial<RoamContext>[]) {
      expect(roamDecision({ ...IDLE, ...blocked }), JSON.stringify(blocked)).toBe('pause');
    }
  });

  it('交互来了而且在走：才真的停步', () => {
    for (const blocked of [
      { dragging: true },
      { hovered: true },
      { menuOpen: true },
      { composing: true },
      { firstRun: true },
      { reducedMotion: true },
      { state: 'listening' as const },
      { mode: 'off' as const },
    ] satisfies Partial<RoamContext>[]) {
      expect(roamDecision({ ...IDLE, ...blocked, walking: true }), JSON.stringify(blocked)).toBe(
        'interrupt',
      );
    }
  });
});

describe('间隔区间', () => {
  it('calm 落在 18–35 秒，free 落在 8–18 秒', () => {
    for (const mode of ['calm', 'free'] as const) {
      const [low, high] = ROAM_INTERVALS[mode];
      expect(nextRoamDelay(mode, () => 0)).toBe(low);
      expect(nextRoamDelay(mode, () => 0.999_999)).toBeLessThanOrEqual(high);
      expect(nextRoamDelay(mode, () => 0.5)).toBeGreaterThan(low);
      expect(nextRoamDelay(mode, () => 0.5)).toBeLessThan(high);
    }
    expect(ROAM_INTERVALS.calm[0]).toBe(18_000);
    expect(ROAM_INTERVALS.calm[1]).toBe(35_000);
    expect(ROAM_INTERVALS.free[0]).toBe(8_000);
    expect(ROAM_INTERVALS.free[1]).toBe(18_000);
  });

  it('越界的随机值不会算出区间外的间隔', () => {
    for (const mode of ['calm', 'free'] as const) {
      const [low, high] = ROAM_INTERVALS[mode];
      expect(nextRoamDelay(mode, () => -5)).toBe(low);
      expect(nextRoamDelay(mode, () => 5)).toBeLessThanOrEqual(high);
    }
  });
});

describe('目标选择', () => {
  it('一定换一个和上次不同的锚点', () => {
    for (const last of ROAM_TARGETS) {
      for (const random of [() => 0, () => 0.5, () => 0.999]) {
        expect(pickRoamTarget(last, random)).not.toBe(last);
      }
    }
  });

  it('只给三个锚点，渲染器不猜屏幕尺寸', () => {
    const seen = new Set<string>();
    for (let index = 0; index < 30; index += 1) {
      seen.add(String(pickRoamTarget(null, () => index / 30)));
    }
    expect([...seen].sort()).toEqual(ROAM_TARGETS.map(String).sort());
  });
});

describe('控制器：调度与打断', () => {
  it('下落时取消闲逛意图，触地后按形象包的速度恢复', () => {
    const { queue, walks, controller, stops, sync, context } = make({ walkSpeedPxPerSec: 78 });
    controller.restart();
    sync({ falling: true });
    expect(roamShouldStop(context)).toBe(false);
    expect(roamAllowed(context)).toBe(false);
    expect(roamDecision({ ...context, walking: true, hovered: true })).toBe('pause');
    queue.fire();
    expect(walks).toEqual([]);
    expect(stops()).toBe(0);

    sync({ falling: false });
    expect(roamDecision(context)).toBe('restart');
    controller.restart();
    queue.fire();
    expect(walks[0]?.speed).toBe(78);
    controller.dispose();
  });

  it('restart 按偏好排一次，到点就走并再排下一次', () => {
    const { queue, walks, controller } = make();
    controller.restart();
    expect(queue.size).toBe(1);
    queue.fire();
    expect(walks).toHaveLength(1);
    expect(walks[0]?.speed).toBe(60);
    // 走完一轮继续排，不靠外部再调 restart。
    expect(queue.size).toBe(1);
    controller.dispose();
  });

  it('到点时条件不满足就不走，也不补一次', () => {
    let context: RoamContext = { ...IDLE };
    const queue = timers();
    const walks: { target: string; speed: number }[] = [];
    const controller = new RoamController({
      context: () => context,
      walkTo: (target, speed) => walks.push({ target: String(target), speed }),
      stopWalk: () => undefined,
      schedule: queue.schedule,
      random: () => 0,
    });
    controller.restart();
    context = { ...context, dragging: true };
    queue.fire();
    expect(walks).toHaveLength(0);
    expect(queue.size).toBe(0);
    controller.dispose();
  });

  it('interrupt 在真的走着时立刻停步，并取消还没到点的下一次', () => {
    const { queue, controller, stops, sync } = make();
    controller.restart();
    expect(queue.size).toBe(1);
    sync({ walking: true });
    controller.interrupt();
    expect(queue.size).toBe(0);
    expect(stops()).toBe(1);
    controller.dispose();
  });

  it('没在走时 interrupt 不发 stopWalk：省掉无意义的 IPC', () => {
    const { queue, controller, stops } = make();
    controller.restart();
    controller.interrupt();
    expect(queue.size).toBe(0);
    expect(stops()).toBe(0);
    controller.dispose();
  });

  it('pause 只取消计时，任何时候都不发 stopWalk', () => {
    const { queue, controller, stops, sync } = make();
    controller.restart();
    sync({ walking: true });
    controller.pause();
    expect(queue.size).toBe(0);
    expect(stops()).toBe(0);
    controller.dispose();
  });

  it('打断之后重新允许走时会再排一次', () => {
    const { queue, controller, sync } = make();
    controller.restart();
    sync({ walking: true });
    controller.pause();
    expect(queue.size).toBe(0);
    sync({ walking: false });
    controller.restart();
    expect(queue.size).toBe(1);
    controller.dispose();
  });

  it('按帧重复同步 walking=true 的快照不会发出任何 stopWalk', () => {
    const { queue, controller, stops, sync } = make();
    controller.restart();
    // 主进程推一次「开始走动」，之后每一帧都是同一条 walking 快照。
    sync({ walking: true });
    for (let frame = 0; frame < 120; frame += 1) {
      // 走 App 真正用的那一条分支：walking 时只 pause，绝不 interrupt。
      const decision = roamDecision({ ...IDLE, walking: true });
      if (decision === 'interrupt') controller.interrupt();
      else if (decision === 'restart') controller.restart();
      else controller.pause();
    }
    expect(stops()).toBe(0);
    expect(queue.size).toBe(0);
    controller.dispose();
  });

  it('悬停、拖拽、非 idle 时即使 walking 也立刻停步', () => {
    for (const blocked of [
      { hovered: true },
      { dragging: true },
      { menuOpen: true },
      { composing: true },
      { firstRun: true },
      { reducedMotion: true },
      { state: 'thinking' as const },
      { mode: 'off' as const },
    ] satisfies Partial<RoamContext>[]) {
      const { queue, controller, stops, sync } = make();
      controller.restart();
      sync({ ...blocked, walking: true });
      const decision = roamDecision({ ...IDLE, ...blocked, walking: true });
      expect(decision, JSON.stringify(blocked)).toBe('interrupt');
      if (decision === 'interrupt') controller.interrupt();
      expect(stops(), JSON.stringify(blocked)).toBe(1);
      expect(queue.size).toBe(0);
      controller.dispose();
    }
  });

  it('roam=off 时连计时器都不排', () => {
    const { queue, controller } = make({ mode: 'off' as RoamMode });
    controller.restart();
    expect(queue.size).toBe(0);
    controller.dispose();
  });

  it('dispose 之后不再走，也不再排新的', () => {
    const { queue, walks, controller } = make();
    controller.restart();
    controller.dispose();
    expect(queue.size).toBe(0);
    controller.restart();
    expect(queue.size).toBe(0);
    expect(walks).toHaveLength(0);
  });
});
