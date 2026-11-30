/**
 * 剧本播放器：把一条助手回复里的【动作】与<表情>变成真的动作与表情。
 *
 * 四条边界：
 * - 气泡只显示剥离标记后的正文。裸标签不进气泡，也不进历史与朗读。
 * - 同一条消息只播一次：回复 id 不变就不再重放，重复渲染不会让桌宠一直跳。
 * - 拍按出现顺序执行：一个【挥手、点头】拍里的动作按顺序全演一遍，
 *   每个动作占住它自己的时长。走动拍不另开一条路：它和普通动作拍一样
 *   交给同一个 `onAction`，由 `consumeAction` 消费完整声明。
 * - 内联<表情>跟着正文出现：气泡每揭示一段就报一次已揭示的 UTF-16 长度，
 *   到了 `beat.offset` 那一刻才触发。这里不自己排第二套计时器去猜表情时刻。
 *
 * 这里不碰 DOM，也不自己持有计时器：`schedule` 由调用方注入，
 * 于是播放器可以在没有浏览器的环境里被完整测到。
 */
import {
  parseAvatarScript,
  type AvatarActionSpec,
  type AvatarExpressionKey,
  type AvatarFacing,
  type AvatarPackDescriptor,
  type AvatarScriptBeat,
  type AvatarVocab,
} from '@pet/contracts';
import { puppetActionState } from './puppet-avatar-controller.js';

/** 一个待播放的拍：动作、表情，或一段不产生动作的正文。 */
export type ScriptStep =
  | { readonly kind: 'action'; readonly id: string }
  | {
      readonly kind: 'expression';
      readonly expression: AvatarExpressionKey;
      readonly offset: number;
    }
  | { readonly kind: 'text'; readonly text: string };

export interface ScriptPlayback {
  /** 去掉标记后的正文：气泡、历史与朗读都只认它。 */
  readonly plainText: string;
  /** 顺序播放的拍；text 拍只占位，不产生动作。 */
  readonly steps: readonly ScriptStep[];
  /** 无法识别的标记：不假装播过，也不留在正文里。 */
  readonly dropped: readonly string[];
}

/**
 * 一个【】拍里可以写多个动作（`【挥手、点头】`），它们按写的顺序依次播放。
 *
 * 只取第一个会静默丢掉后面几个——用户写了两个动作，桌宠只做一个，
 * 看起来像剧本没被读懂。
 */
function toSteps(beats: readonly AvatarScriptBeat[]): ScriptStep[] {
  const steps: ScriptStep[] = [];
  for (const beat of beats) {
    if (beat.kind === 'action') {
      for (const id of beat.actions) {
        if (id !== '') steps.push({ kind: 'action', id });
      }
      continue;
    }
    if (beat.kind === 'expression') {
      steps.push({ kind: 'expression', expression: beat.expression, offset: beat.offset });
      continue;
    }
    steps.push({ kind: 'text', text: beat.text });
  }
  return steps;
}

export function parsePlayback(text: string, vocab?: AvatarVocab): ScriptPlayback {
  const parsed = parseAvatarScript(text, vocab);
  return { plainText: parsed.plainText, steps: toSteps(parsed.beats), dropped: parsed.dropped };
}

/** 一个动作拍真正要演的东西：本地手势与剧本拍共用这一个消费者。 */
export interface ActionSink {
  /** 位移；减少动画时在这里拦下。 */
  walk?(direction: AvatarFacing, speedPxPerSec: number): void;
  /** 动作自带的表情，与动作同时开始、同时结束。 */
  expression?(expression: AvatarExpressionKey, durationMs: number): void;
  /** 有片或程序化姿态要渲染；没有就不必占住动作槽。 */
  render?(id: string, spec: AvatarActionSpec): void;
}

/**
 * 消费一个动作 id 的完整声明。
 *
 * 走动不是另一条路径：`walk_left` 也可以声明表情或片，先按 id 分流再
 * `return` 会把它们一起丢掉。减少动画只拦位移本身，同一拍里别的声明照演。
 */
export function consumeAction(
  id: string,
  pack: AvatarPackDescriptor | null,
  sink: ActionSink,
  reducedMotion = false,
): void {
  const spec = pack?.manifest.actions[id] ?? null;
  if (spec === null) return;
  if (spec.expression !== undefined) sink.expression?.(spec.expression, spec.durationMs);
  if (spec.locomotion !== undefined && !reducedMotion)
    sink.walk?.(spec.locomotion, pack?.manifest.physics.walkSpeedPxPerSec ?? 60);
  const hasRigAction = pack?.manifest.renderer === 'puppet' && puppetActionState(id) !== undefined;
  if (hasRigAction || spec.clip !== undefined || spec.procedural !== undefined)
    sink.render?.(id, spec);
}

export interface ScriptRunnerOptions {
  /** 动作拍：调用方按包里的完整声明消费表情、位移与片。 */
  onAction?: (id: string) => void;
  /** 正文里的内联表情锚点。 */
  onExpression?: (expression: AvatarExpressionKey) => void;
  /** 拍与拍之间的停顿由这里安排，返回取消函数。 */
  schedule?: (run: () => void, delayMs: number) => () => void;
  /**
   * 气泡会不会逐字报告揭示进度。
   *
   * 不会（关闭了 saidBubble、气泡没显示正文、开了减少动画）时，整段正文
   * 直接视为已显示完：表情立刻出现，一个都不丢。
   */
  revealsWithBubble?: boolean;
  /**
   * 气泡最多显示正文的前 n 个 UTF-16 码元（长回复会被截断）。
   *
   * 截断之后气泡不再报告进度，后面的锚点永远等不到自己的 offset。
   * 揭示到这个长度就算整段已显示完：可见范围内的锚点照旧按真实进度触发，
   * 省略号之后的尾部锚点在这里一次收口，不会丢。
   */
  revealLimit?: number | null;
  /** 减少动画：表情立即出现（位移由 onAction 的消费者拦下）。 */
  reducedMotion?: boolean;
  /** 整套拍播完（不是取消）时通知一次。 */
  onEnd?: () => void;
}

/** 一次播放的句柄：揭示进度从气泡来，取消由换回复/关气泡/卸载触发。 */
export interface ScriptPlaybackController {
  /** 气泡已揭示到第 n 个 UTF-16 码元；到点的表情锚点立刻触发。 */
  advanceReveal(revealedUtf16Length: number): void;
  /** 气泡收起或不再揭示：剩下的锚点一次放行，不丢表情。 */
  revealAll(): void;
  cancel(): void;
}

/** 一条回复里最多排这么多拍：避免一条回复把桌宠钉在动作里几分钟。 */
export const MAX_SCRIPT_STEPS = 8;

/**
 * 顺序执行一整套拍。
 *
 * 返回的控制器负责两件事：接收气泡的揭示进度（表情锚点据此触发），
 * 以及取消剩下的播放（换回复、关气泡、卸载）。
 */
export function runPlayback(
  playback: ScriptPlayback,
  pack: AvatarPackDescriptor | null,
  options: ScriptRunnerOptions,
): ScriptPlaybackController {
  const schedule =
    options.schedule ??
    ((run: () => void, delayMs: number) => {
      const timer = setTimeout(run, delayMs);
      return () => clearTimeout(timer);
    });
  const steps = playback.steps.filter((step) => step.kind !== 'text').slice(0, MAX_SCRIPT_STEPS);
  const reducedMotion = options.reducedMotion === true;
  let cancelled = false;
  let ended = false;
  /** 正文已经整段显示完：之后所有锚点无条件放行。 */
  let allRevealed = reducedMotion || options.revealsWithBubble !== true;
  /** 所有还挂着的计时器：取消播放时一次清干净。 */
  const pending = new Set<() => void>();

  const later = (run: () => void, delayMs: number): void => {
    const cancel = schedule(() => {
      pending.delete(cancel);
      run();
    }, delayMs);
    pending.add(cancel);
  };

  // 表情锚点按出现顺序排队：offset 只增不减，指针一路向前，每条只触发一次。
  const anchors = steps.filter(
    (step): step is Extract<ScriptStep, { kind: 'expression' }> => step.kind === 'expression',
  );
  let nextAnchor = 0;
  const fireExpressions = (revealed: number): void => {
    if (cancelled) return;
    while (nextAnchor < anchors.length) {
      const anchor = anchors[nextAnchor];
      if (anchor === undefined) return;
      if (!allRevealed && revealed < anchor.offset) return;
      nextAnchor += 1;
      options.onExpression?.(anchor.expression);
    }
  };

  const finish = (): void => {
    if (cancelled || ended) return;
    ended = true;
    options.onEnd?.();
  };

  const playFrom = (index: number): void => {
    if (cancelled) return;
    if (index >= steps.length) {
      finish();
      return;
    }
    const step = steps[index];
    if (step === undefined) return;
    if (step.kind === 'expression') {
      // 表情由正文揭示进度放行，这里只占位。
      playFrom(index + 1);
      return;
    }
    options.onAction?.(step.id);
    const duration = pack?.manifest.actions[step.id]?.durationMs ?? 0;
    // 最后一拍也要占满自己的时长：提前 finish() 会让 `scriptPlaying` 在动作
    // 还没演完时就落回 false，闲逛随即插队，15 秒的动作只演 8 秒。
    if (duration <= 0) {
      playFrom(index + 1);
      return;
    }
    later(() => playFrom(index + 1), duration);
  };

  // offset 0 的锚点"正文一开始就出现"，不等第一次进度回报；
  // 没有气泡可等时，整段正文一次性算作已显示。
  fireExpressions(0);
  playFrom(0);

  return {
    advanceReveal: (revealed) => {
      const reached = Math.max(0, revealed);
      // 气泡已经把能显示的字全显示完了（截断的长回复）：之后不会再有进度，
      // 尾部锚点在这里放行，而不是等一个永远不会到来的 offset。
      if (options.revealLimit != null && reached >= options.revealLimit) allRevealed = true;
      fireExpressions(reached);
    },
    revealAll: () => {
      allRevealed = true;
      fireExpressions(0);
    },
    cancel: () => {
      cancelled = true;
      for (const cancel of pending) cancel();
      pending.clear();
    },
  };
}

/**
 * 一条消息是否该播：同一条回复只播一次。
 *
 * 返回 true 时调用方应把 `played` 更新成这次的 key；空 key 永远不播。
 */
export function shouldPlay(key: string | null, played: string | null): boolean {
  return key !== null && key !== '' && key !== played;
}
