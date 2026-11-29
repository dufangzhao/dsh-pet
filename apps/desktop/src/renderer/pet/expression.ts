/**
 * 短时表情：戳一下之后脸红，过一会儿自己收回。
 *
 * 两条硬约束：
 * - 表情只有真的画到屏幕上才算数。调用方在这里只拿到一个"可以记一条回执"的回调，
 *   而它要等两帧之后才触发：第一帧提交了这次更新，第二帧说明它已经上屏；
 *   窗口被隐藏时画面没给人看过，一律不回报。
 * - 每次戳都带自己的序号。后一次戳会作废旧计时与旧帧回调，
 *   晚到的旧结果既不能把表情收回，也不能替新的一次记事件。
 *
 * 这里不写历史：表情回执仍然走宿主既有的 interact({kind:'blush'})，一条不多、一条不少。
 * 十种表情共用同一条时间线；`blush()` 保留原来的两帧可见回执语义，其余表情用 `show()`
 * 时只有 `visible` 为 true 才回报——摸头/眩晕这类互动没有宿主回执，就不该凭空记一条。
 */
import { AVATAR_EXPRESSION_KEYS, type AvatarExpressionKey } from '@pet/contracts';

/**
 * 表情键就是形象包的十种表情：桌宠画什么，桌宠说什么，只有这一份取值。
 */
export type PetExpression = AvatarExpressionKey;

export const PET_EXPRESSIONS: readonly PetExpression[] = AVATAR_EXPRESSION_KEYS;

/** 红晕停留时长：够看清是一次回应，又不至于一直挂着像固定妆。 */
export const EXPRESSION_VISIBLE_MS = 1200;

export interface ExpressionTimelineOptions {
  /** 把表情交给 React；真正的提交与绘制由浏览器决定。 */
  onApply(expression: PetExpression): void;
  /** 表情确实出现在一帧可见画面之后，调用一次。 */
  onVisible(expression: PetExpression): void;
  /** 窗口此刻是否真的在显示（document.visibilityState === 'visible'）。 */
  isVisible(): boolean;
  durationMs?: number;
}

export class ExpressionTimeline {
  private readonly onApply: (expression: PetExpression) => void;
  private readonly onVisible: (expression: PetExpression) => void;
  private readonly isVisible: () => boolean;
  private readonly durationMs: number;
  private seq = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private frame: number | null = null;
  private disposed = false;

  constructor(options: ExpressionTimelineOptions) {
    this.onApply = options.onApply;
    this.onVisible = options.onVisible;
    this.isVisible = options.isVisible;
    this.durationMs = options.durationMs ?? EXPRESSION_VISIBLE_MS;
  }

  /** 戳一下：先红脸，再在可见帧之后回报一次，最后自己收回。 */
  blush(): void {
    this.show('blush', EXPRESSION_VISIBLE_MS, true);
  }

  /**
   * 通用短时表情：`visible` 表示这一种表情要替宿主记一条回执。
   *
   * 只有 blush 有宿主回执；摸头、眩晕、惊讶这些是本机反应，
   * 它们照样上脸、照样自己收回，但不往宿主的互动记录里塞一条没发生的事。
   */
  show(expression: PetExpression, durationMs = EXPRESSION_VISIBLE_MS, visible = false): void {
    if (this.disposed) return;
    const mine = (this.seq += 1);
    this.onApply(expression);
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      // 只有还是这一次才收回：新的表情已经把旧的计时作废。
      if (this.seq === mine) this.onApply('neutral');
    }, durationMs);
    this.cancelFrame();
    if (!visible) return;
    // 两帧：第一帧把这次更新交上去，第二帧说明它已经画出来了。
    this.frame = requestAnimationFrame(() => {
      this.frame = requestAnimationFrame(() => {
        this.frame = null;
        if (this.disposed || this.seq !== mine) return;
        // 隐藏窗口里没有“看见”，就不能替宿主记一条已经发生过的表情。
        if (!this.isVisible()) return;
        this.onVisible(expression);
      });
    });
  }

  /** 立刻收回：菜单收起、窗口失焦这类"不再展示"的路径用它，不等计时。 */
  clear(): void {
    if (this.disposed) return;
    this.seq += 1;
    this.cancelFrame();
    this.clearTimer();
    this.onApply('neutral');
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.seq += 1;
    this.cancelFrame();
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }

  private cancelFrame(): void {
    if (this.frame === null) return;
    cancelAnimationFrame(this.frame);
    this.frame = null;
  }
}
