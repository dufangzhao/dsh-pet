import type { AvatarPackDescriptor, AvatarPackManifest } from '@pet/contracts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  MAX_SCRIPT_STEPS,
  consumeAction,
  parsePlayback,
  runPlayback,
  shouldPlay,
} from './avatar-script-player.js';

const manifest = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../../assets/avatars/dafeiyu/avatar.json', import.meta.url)),
    'utf8',
  ),
) as AvatarPackManifest;

const pack: AvatarPackDescriptor = {
  origin: 'builtin',
  manifest,
  assetUrls: {},
  previewUrl: null,
};

/** 手动推进的调度器：测试自己决定"下一拍什么时候到"。 */
function scheduler() {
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
    /** 推进到下一拍；返回这一拍等了多久。 */
    next(): number {
      const entry = pending.shift();
      if (entry === undefined) throw new Error('没有待执行的拍');
      entry.run();
      return entry.delay;
    },
    get size(): number {
      return pending.length;
    },
  };
}

/**
 * 带时钟的调度器：`advance()` 把时间往前走，到点的拍才执行。
 *
 * "第 8 秒还没结束、第 15 秒才结束"这种断言需要一条真实时间轴，
 * 只按排队顺序推进的 scheduler 证明不了中途没有提前收尾。
 */
function timeline() {
  let now = 0;
  let nextId = 1;
  let pending: { id: number; due: number; run: () => void }[] = [];
  return {
    get now(): number {
      return now;
    },
    schedule(run: () => void, delayMs: number): () => void {
      const id = nextId;
      nextId += 1;
      pending.push({ id, due: now + delayMs, run });
      return () => {
        pending = pending.filter((entry) => entry.id !== id);
      };
    },
    advance(ms: number): void {
      const target = now + ms;
      for (;;) {
        const due = pending
          .filter((entry) => entry.due <= target)
          .sort((left, right) => left.due - right.due)[0];
        if (due === undefined) break;
        pending = pending.filter((entry) => entry.id !== due.id);
        now = due.due;
        due.run();
      }
      now = target;
    },
    get size(): number {
      return pending.length;
    },
  };
}

/** 只有 `wave` / `nod`、时长可以指定的包：用来验证"最后一拍也播满"。 */
function packWithDuration(durationMs: number): AvatarPackDescriptor {
  const spec = { procedural: 'wave' as const, durationMs };
  return {
    ...pack,
    manifest: {
      ...manifest,
      actions: { wave: spec, nod: { ...spec, procedural: 'nod' } },
    },
  };
}

describe('剧本解析：气泡只说正文', () => {
  it('剥离【动作】与<表情>，正文保持原样', () => {
    const playback = parsePlayback('【挥手】你好呀<开心>，今天也要加油。', manifest.vocab);
    expect(playback.plainText).toBe('你好呀，今天也要加油。');
    expect(playback.steps.filter((step) => step.kind === 'action')).toEqual([
      { kind: 'action', id: 'wave' },
    ]);
    // offset 是"表情在正文里的第几个字之后"：'你好呀' 是 3 个字。
    expect(playback.steps.filter((step) => step.kind === 'expression')).toEqual([
      { kind: 'expression', expression: 'happy', offset: 3 },
    ]);
  });

  it('没有标记的消息就是一条正文，不产生任何动作', () => {
    const playback = parsePlayback('今天阴天，适合写代码。');
    expect(playback.plainText).toBe('今天阴天，适合写代码。');
    expect(playback.steps.filter((step) => step.kind !== 'text')).toEqual([]);
    expect(playback.dropped).toEqual([]);
  });

  it('词表外的标签不冒充动作：既不播，也不留在正文里', () => {
    const playback = parsePlayback('【不存在的动作】正文', manifest.vocab);
    expect(playback.steps.filter((step) => step.kind === 'action')).toEqual([]);
    expect(playback.dropped).toEqual(['不存在的动作']);
  });

  it('代码块里的方括号原样保留，不当成动作', () => {
    const playback = parsePlayback('看这段：`const a = 【b】`', manifest.vocab);
    expect(playback.plainText).toContain('【b】');
  });

  it('中文别名与英文 id 都认，指向同一个动作', () => {
    expect(parsePlayback('【跳一下】', manifest.vocab).steps[0]).toEqual({
      kind: 'action',
      id: 'jump',
    });
    expect(parsePlayback('【jump】', manifest.vocab).steps[0]).toEqual({
      kind: 'action',
      id: 'jump',
    });
  });
});

describe('剧本播放：顺序执行，按包里的时长', () => {
  it('动作按出现顺序播，每一拍占住它自己的时长', () => {
    const queue = scheduler();
    const actions: string[] = [];
    const playback = parsePlayback('【挥手】你好【点头】', manifest.vocab);
    runPlayback(playback, pack, {
      onAction: (id) => actions.push(id),
      schedule: queue.schedule,
    });
    expect(actions).toEqual(['wave']);
    expect(queue.next()).toBe(manifest.actions['wave']?.durationMs);
    expect(actions).toEqual(['wave', 'nod']);
  });

  it('一个【】拍里写多个动作时，按顺序全部播一遍', () => {
    const playback = parsePlayback('【挥手、点头】', manifest.vocab);
    // 解析层就要展开成两拍：只取第一个会静默丢掉"点头"。
    expect(playback.steps).toEqual([
      { kind: 'action', id: 'wave' },
      { kind: 'action', id: 'nod' },
    ]);
    const queue = scheduler();
    const actions: string[] = [];
    runPlayback(playback, pack, {
      onAction: (id) => actions.push(id),
      schedule: queue.schedule,
    });
    expect(actions).toEqual(['wave']);
    expect(queue.next()).toBe(manifest.actions['wave']?.durationMs);
    expect(actions).toEqual(['wave', 'nod']);
  });

  it('多动作拍里的第一个是走动时，后面的动作照样轮得到', () => {
    const queue = scheduler();
    const actions: string[] = [];
    const playback = parsePlayback('【向左走、挥手】', manifest.vocab);
    runPlayback(playback, pack, {
      onAction: (id) => actions.push(id),
      schedule: queue.schedule,
    });
    expect(actions).toEqual(['walk_left']);
    expect(queue.next()).toBe(manifest.actions['walk_left']?.durationMs);
    expect(actions).toEqual(['walk_left', 'wave']);
  });

  it('walk_left / walk_right 交给动作消费者，并且用包里的步速', () => {
    const queue = scheduler();
    const walks: { direction: string; speed: number }[] = [];
    const playback = parsePlayback('【向左走】再【向右走】', manifest.vocab);
    runPlayback(playback, pack, {
      onAction: (id) =>
        consumeAction(id, pack, {
          walk: (direction, speed) => walks.push({ direction, speed }),
        }),
      schedule: queue.schedule,
    });
    expect(walks).toEqual([{ direction: 'left', speed: manifest.physics.walkSpeedPxPerSec }]);
    queue.next();
    expect(walks).toHaveLength(2);
    expect(walks[1]).toEqual({ direction: 'right', speed: manifest.physics.walkSpeedPxPerSec });
  });

  it('没有 walk 桥时走动拍只少走一步，后面的拍照常轮到', () => {
    const queue = scheduler();
    const actions: string[] = [];
    const playback = parsePlayback('【向左走】【挥手】', manifest.vocab);
    runPlayback(playback, pack, {
      // 消费者什么都不做：没桥就等于没有位移，但拍本身仍然占住自己的时长。
      onAction: (id) => actions.push(id),
      schedule: queue.schedule,
    });
    expect(actions).toEqual(['walk_left']);
    expect(queue.next()).toBe(manifest.actions['walk_left']?.durationMs);
    expect(actions).toEqual(['walk_left', 'wave']);
  });

  it('减少动画时走动拍一次都不调 walkTo', () => {
    const queue = scheduler();
    const walks: string[] = [];
    const actions: string[] = [];
    const playback = parsePlayback('【向左走、挥手】【向右走】', manifest.vocab);
    runPlayback(playback, pack, {
      onAction: (id) => {
        actions.push(id);
        consumeAction(id, pack, { walk: (direction) => walks.push(direction) }, true);
      },
      schedule: queue.schedule,
      reducedMotion: true,
    });
    // 桥在，但减少动画优先级更高：一次位移都不该发生。
    expect(walks).toEqual([]);
    expect(actions).toEqual(['walk_left']);
    // 走动拍仍然占住自己的时长，后面的拍不会因此被吞掉。
    queue.next();
    expect(actions).toEqual(['walk_left', 'wave']);
    expect(walks).toEqual([]);
  });

  it('表情锚点是瞬时的：不占用时长，也不排进下一拍', () => {
    const queue = scheduler();
    const expressions: string[] = [];
    const playback = parsePlayback('<开心>正文', manifest.vocab);
    runPlayback(playback, pack, {
      onExpression: (name) => expressions.push(name),
      schedule: queue.schedule,
    });
    expect(expressions).toEqual(['happy']);
    expect(queue.size).toBe(0);
  });

  it('取消播放时连还没到点的表情锚点一起清掉', () => {
    const queue = scheduler();
    const expressions: string[] = [];
    const playback = parsePlayback('你好呀<开心>，今天也要加油。', manifest.vocab);
    const controller = runPlayback(playback, pack, {
      onExpression: (name) => expressions.push(name),
      schedule: queue.schedule,
      revealsWithBubble: true,
    });
    controller.cancel();
    controller.advanceReveal(99);
    expect(expressions).toEqual([]);
    expect(queue.size).toBe(0);
  });

  it('取消之后剩下的拍不再执行', () => {
    const queue = scheduler();
    const actions: string[] = [];
    const playback = parsePlayback('【挥手】【点头】', manifest.vocab);
    const controller = runPlayback(playback, pack, {
      onAction: (id) => actions.push(id),
      schedule: queue.schedule,
    });
    controller.cancel();
    expect(queue.size).toBe(0);
    expect(actions).toEqual(['wave']);
  });

  it('一条回复最多排 MAX_SCRIPT_STEPS 拍，不会把桌宠钉在动作里', () => {
    const queue = scheduler();
    const actions: string[] = [];
    const text = '【挥手】'.repeat(MAX_SCRIPT_STEPS + 4);
    const playback = parsePlayback(text, manifest.vocab);
    runPlayback(playback, pack, {
      onAction: (id) => actions.push(id),
      schedule: queue.schedule,
    });
    // 第一拍已经开演；余下每一拍都靠计时器推进，但排的总数不超过上限。
    expect(actions).toHaveLength(1);
    for (let index = 1; index < MAX_SCRIPT_STEPS; index += 1) queue.next();
    expect(actions).toHaveLength(MAX_SCRIPT_STEPS);
    // 末拍还占着自己的时长：队列里只剩它这一个收尾计时器。
    expect(queue.size).toBe(1);
    queue.next();
    expect(queue.size).toBe(0);
  });

  it('包没有这个动作时整拍跳过，不空等', () => {
    const queue = scheduler();
    const actions: string[] = [];
    const thin = {
      ...pack,
      manifest: { ...manifest, actions: {} },
    };
    const playback = parsePlayback('【挥手】【点头】', manifest.vocab);
    runPlayback(playback, thin, {
      onAction: (id) => actions.push(id),
      schedule: queue.schedule,
    });
    // 两个动作都没有时长也没有 clip：调用方仍会被告知，但不排计时器。
    expect(actions).toEqual(['wave', 'nod']);
    expect(queue.size).toBe(0);
  });
});

/**
 * 最后一拍也要占满自己的时长。
 *
 * 提前 finish() 会让 App 里的 `scriptPlaying` 在动作还没演完时就落回 false，
 * 自主闲逛随即插队：一个 15 秒的动作只演了 8 秒就被打断。
 */
describe('最后一拍播满 durationMs 之后才 onEnd', () => {
  it('单拍 15000ms：0ms、8000ms 都不结束，满 15000ms 才 onEnd', () => {
    const clock = timeline();
    let ended = 0;
    const playback = parsePlayback('【挥手】', manifest.vocab);
    runPlayback(playback, packWithDuration(15_000), {
      schedule: clock.schedule,
      onEnd: () => {
        ended += 1;
      },
    });
    expect(ended).toBe(0);
    clock.advance(8_000);
    expect(ended).toBe(0);
    // 还差 1ms：计时器仍挂着，闲逛没有可乘之机。
    clock.advance(6_999);
    expect(ended).toBe(0);
    expect(clock.size).toBe(1);
    clock.advance(1);
    expect(ended).toBe(1);
    expect(clock.size).toBe(0);
  });

  it('多拍时末拍同样播满，中途不提前收尾', () => {
    const clock = timeline();
    const actions: string[] = [];
    let ended = 0;
    const playback = parsePlayback('【挥手】【点头】', manifest.vocab);
    runPlayback(playback, packWithDuration(15_000), {
      onAction: (id) => actions.push(id),
      schedule: clock.schedule,
      onEnd: () => {
        ended += 1;
      },
    });
    expect(actions).toEqual(['wave']);
    clock.advance(15_000);
    expect(actions).toEqual(['wave', 'nod']);
    // 末拍（点头）也拿 15000ms：刚换过去时远没结束。
    expect(ended).toBe(0);
    clock.advance(8_000);
    expect(ended).toBe(0);
    clock.advance(7_000);
    expect(ended).toBe(1);
  });

  it('cancel() 取消挂起的收尾计时器，onEnd 不再触发', () => {
    const clock = timeline();
    let ended = 0;
    const playback = parsePlayback('【挥手】', manifest.vocab);
    const controller = runPlayback(playback, packWithDuration(15_000), {
      schedule: clock.schedule,
      onEnd: () => {
        ended += 1;
      },
    });
    clock.advance(8_000);
    controller.cancel();
    expect(clock.size).toBe(0);
    clock.advance(60_000);
    expect(ended).toBe(0);
  });
});

/**
 * 表情锚点必须跟着气泡**实际揭示出来的文字**走。
 *
 * 气泡每次上报的是 `shown.length`（UTF-16 码元数），锚点 offset 也是同一个域；
 * 两条时钟各自估算必然错位，emoji 代理对会让差距更大。
 */
describe('表情锚点跟着正文揭示进度', () => {
  it('揭示到 offset 那一刻才触发，早一个码元不触发、到达即触发、不重复', () => {
    const expressions: string[] = [];
    const playback = parsePlayback('好。<开心>正文', manifest.vocab);
    const controller = runPlayback(playback, pack, {
      onExpression: (name) => expressions.push(name),
      revealsWithBubble: true,
    });
    // '好。' 是 2 个码元：1 还不够。
    controller.advanceReveal(1);
    expect(expressions).toEqual([]);
    controller.advanceReveal(2);
    expect(expressions).toEqual(['happy']);
    // 再报多少次都不会重放。
    controller.advanceReveal(2);
    controller.advanceReveal(99);
    expect(expressions).toEqual(['happy']);
  });

  it('emoji 代理对不制造偏移：按 UTF-16 长度对齐同一个锚点', () => {
    const text = '🎉好。<开心>正文';
    const playback = parsePlayback(text, manifest.vocab);
    expect(playback.plainText).toBe('🎉好。正文');
    const anchor = playback.steps.find((step) => step.kind === 'expression');
    // '🎉好。' = 2（代理对）+ 1 + 1 = 4 个码元；按"第几个字"数会算成 3。
    expect(anchor).toEqual({ kind: 'expression', expression: 'happy', offset: 4 });

    const expressions: string[] = [];
    const controller = runPlayback(playback, pack, {
      onExpression: (name) => expressions.push(name),
      revealsWithBubble: true,
    });
    controller.advanceReveal(3);
    expect(expressions).toEqual([]);
    controller.advanceReveal(4);
    expect(expressions).toEqual(['happy']);
  });

  it('多个锚点严格按顺序各触发一次', () => {
    const expressions: string[] = [];
    const playback = parsePlayback('甲<开心>乙<眨眼>丙', manifest.vocab);
    const controller = runPlayback(playback, pack, {
      onExpression: (name) => expressions.push(name),
      revealsWithBubble: true,
    });
    controller.advanceReveal(1);
    expect(expressions).toEqual(['happy']);
    controller.advanceReveal(2);
    expect(expressions).toEqual(['happy', 'wink']);
  });

  it('没有气泡报告进度时整段算已显示：表情立刻出现，一个都不丢', () => {
    const expressions: string[] = [];
    const playback = parsePlayback('你好呀<开心>，今天也要加油。', manifest.vocab);
    const queue = scheduler();
    runPlayback(playback, pack, {
      onExpression: (name) => expressions.push(name),
      schedule: queue.schedule,
    });
    expect(expressions).toEqual(['happy']);
    expect(queue.size).toBe(0);
  });

  it('气泡中途收起时 revealAll 放行剩下的锚点', () => {
    const expressions: string[] = [];
    const playback = parsePlayback('甲<开心>乙<眨眼>丙', manifest.vocab);
    const controller = runPlayback(playback, pack, {
      onExpression: (name) => expressions.push(name),
      revealsWithBubble: true,
    });
    controller.advanceReveal(1);
    controller.revealAll();
    expect(expressions).toEqual(['happy', 'wink']);
  });

  it('减少动画时表情立即出现，不等任何进度', () => {
    const expressions: string[] = [];
    const playback = parsePlayback('你好呀<开心>，今天也要加油。', manifest.vocab);
    runPlayback(playback, pack, {
      onExpression: (name) => expressions.push(name),
      reducedMotion: true,
      revealsWithBubble: true,
    });
    expect(expressions).toEqual(['happy']);
  });
});

/**
 * 被截断的长回复：气泡只揭示前 56 个字，后面的锚点等不到进度。
 *
 * 正确行为不是"整段直接算已显示"（那会让首字揭示前就把表情全放出来），
 * 而是可见范围内照旧按真实进度触发，揭示到截断末尾时再把尾部一次收口。
 */
describe('截断的长回复：可见范围按真实进度，尾部在末尾收口', () => {
  const TAIL = '长'.repeat(60);
  const text = `你好<开心>${TAIL}<眨眼>尾巴`;
  /** 气泡显示的串：前 56 个码元 + 省略号。 */
  const displayed = `${text.replace(/<[^>]*>/gu, '').slice(0, 56)}…`;

  it('前置：这条回复确实被截断，两个锚点分别落在可见范围内与截断之后', () => {
    const playback = parsePlayback(text, manifest.vocab);
    expect(playback.plainText.length).toBeGreaterThan(displayed.length);
    expect(playback.steps.filter((step) => step.kind === 'expression')).toEqual([
      { kind: 'expression', expression: 'happy', offset: 2 },
      { kind: 'expression', expression: 'wink', offset: 62 },
    ]);
  });

  it('首字揭示前不触发；到偏移 2 才亮<开心>；到截断末尾才放尾部<眨眼>', () => {
    const expressions: string[] = [];
    const playback = parsePlayback(text, manifest.vocab);
    const controller = runPlayback(playback, pack, {
      onExpression: (name) => expressions.push(name),
      revealsWithBubble: true,
      revealLimit: displayed.length,
    });
    // 一个字都还没揭示：可见范围里的锚点也不许提前亮。
    controller.advanceReveal(0);
    expect(expressions).toEqual([]);
    controller.advanceReveal(1);
    expect(expressions).toEqual([]);
    // 揭示到偏移 2：可见范围里的<开心>。
    controller.advanceReveal(2);
    expect(expressions).toEqual(['happy']);
    // 一直揭示到截断串的最后一个码元，尾部锚点仍在省略号之后，不该亮。
    controller.advanceReveal(displayed.length - 1);
    expect(expressions).toEqual(['happy']);
    // 到达截断末尾：尾部一次收口，并且不重复。
    controller.advanceReveal(displayed.length);
    expect(expressions).toEqual(['happy', 'wink']);
    controller.advanceReveal(999);
    expect(expressions).toEqual(['happy', 'wink']);
  });

  it('没给 revealLimit 时可见范围内的锚点照旧按进度触发', () => {
    const expressions: string[] = [];
    const playback = parsePlayback(text, manifest.vocab);
    const controller = runPlayback(playback, pack, {
      onExpression: (name) => expressions.push(name),
      revealsWithBubble: true,
    });
    controller.advanceReveal(1);
    expect(expressions).toEqual([]);
    controller.advanceReveal(2);
    expect(expressions).toEqual(['happy']);
  });
});

/**
 * 走动拍不是另一条路：它和普通动作拍一样交出完整声明。
 *
 * 之前按 id 分流后直接 return，`walk_left` 声明的表情与片会被静默丢掉。
 */
describe('走动拍消费完整动作声明', () => {
  const walkingPack = (): AvatarPackDescriptor => ({
    ...pack,
    manifest: {
      ...manifest,
      actions: {
        ...manifest.actions,
        walk_left: { locomotion: 'left', expression: 'happy', durationMs: 1200 },
      },
    },
  });

  it('同一个走动拍既触发走动，也触发它声明的表情', () => {
    const walks: string[] = [];
    const expressions: string[] = [];
    consumeAction('walk_left', walkingPack(), {
      walk: (direction) => walks.push(direction),
      expression: (name) => expressions.push(name),
    });
    expect(walks).toEqual(['left']);
    expect(expressions).toEqual(['happy']);
  });

  it('减少动画只拦走动，同一拍声明的表情照演', () => {
    const walks: string[] = [];
    const expressions: string[] = [];
    consumeAction(
      'walk_left',
      walkingPack(),
      {
        walk: (direction) => walks.push(direction),
        expression: (name) => expressions.push(name),
      },
      true,
    );
    expect(walks).toEqual([]);
    expect(expressions).toEqual(['happy']);
  });

  it('带 clip/procedural 的走动拍也要渲染，不被走动吞掉', () => {
    const rendered: string[] = [];
    const custom: AvatarPackDescriptor = {
      ...pack,
      manifest: {
        ...manifest,
        actions: {
          ...manifest.actions,
          walk_right: {
            locomotion: 'right',
            expression: 'wink',
            procedural: 'bounce',
            durationMs: 1200,
          },
        },
      },
    };
    consumeAction('walk_right', custom, {
      render: (id) => rendered.push(id),
    });
    expect(rendered).toEqual(['walk_right']);
  });

  it('普通动作拍不被走动逻辑影响', () => {
    const walks: string[] = [];
    const rendered: string[] = [];
    const expressions: string[] = [];
    consumeAction('wave', pack, {
      walk: (direction) => walks.push(direction),
      render: (id) => rendered.push(id),
      expression: (name) => expressions.push(name),
    });
    expect(walks).toEqual([]);
    expect(rendered).toEqual(['wave']);
    expect(expressions).toEqual(['wink']);
  });
});

describe('同一条消息不重复播放', () => {
  it('空 key 永远不播', () => {
    expect(shouldPlay(null, null)).toBe(false);
    expect(shouldPlay('', null)).toBe(false);
  });

  it('同一个 key 第二次返回 false', () => {
    expect(shouldPlay('reply-1', null)).toBe(true);
    expect(shouldPlay('reply-1', 'reply-1')).toBe(false);
    expect(shouldPlay('reply-2', 'reply-1')).toBe(true);
  });
});
