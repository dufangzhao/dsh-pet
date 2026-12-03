/**
 * 桌宠的物理互动上报：把真的发生在桌面上的手势告诉 Agent。
 *
 * 只报有证据支撑的动作（戳、摸、拎起、晃晕、拖动落点与扔出落点），
 * 这条通道是旁路：不阻塞手势动画、失败不弹窗；同类动作 600ms 内只报一次，
 * 免得连续摸头把会话刷满。没连上 Agent 时整条通道静默。
 */
import type { CompanionPetInteractionCommand, PetBounds, PetSnapshot } from '@pet/contracts';

import { newCommandId } from '../shared/commands.js';
import { DRAG_SLOP_DIP } from './pet-gesture.js';

export type PetInteractionKind = 'poke' | 'pat' | 'grab' | 'dizzy' | 'move' | 'throw';

export type PetInteractionReport =
  | { readonly kind: 'poke' | 'pat' | 'grab' | 'dizzy' }
  | { readonly kind: 'move' | 'throw'; readonly x: number; readonly y: number };

/** 同类互动的最小间隔：一次手势的余波不该变成第二、第三条记录。 */
export const PET_INTERACTION_MIN_GAP_MS = 600;

export interface PetInteractionSink {
  /** 发出去就算完成；返回的 Promise 不参与手势动画。 */
  send(command: CompanionPetInteractionCommand): Promise<unknown> | void;
}

export interface PetInteractionReporterOptions {
  sink: PetInteractionSink;
  now?(): number;
  newId?(): string;
}

type DragSnapshot = Pick<PetSnapshot, 'dragging' | 'locomotion' | 'bounds'>;
type InteractionPress = { connectionId: string; origin: PetBounds | null; grabbed: boolean };

export class PetInteractionReporter {
  private readonly sink: PetInteractionSink;
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly lastSentAt = new Map<PetInteractionKind, number>();
  private connectionId: string | null = null;
  private press: InteractionPress | null = null;
  /** 松手时还在空中：记住这一次，落地后拿真实坐标再报 throw。 */
  private pendingThrow: string | null = null;

  constructor(options: PetInteractionReporterOptions) {
    this.sink = options.sink;
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? newCommandId;
  }

  syncConnection(connectionId: string | null, live: boolean): void {
    const active = live ? connectionId : null;
    if (active === this.connectionId) return;
    this.connectionId = active;
    // 连接变化使本次按压失效，即使随后恢复同一个 connectionId。
    this.press = null;
    this.pendingThrow = null;
    this.lastSentAt.clear();
  }

  beginPress(): void {
    this.press =
      this.connectionId === null
        ? null
        : { connectionId: this.connectionId, origin: null, grabbed: false };
  }

  reportGesture(kind: 'poke' | 'pat' | 'dizzy'): void {
    if (this.press === null) return;
    if (kind !== 'dizzy') this.press = null;
    this.report({ kind });
  }

  /** 立刻报一条；没连上、同类还在节流窗口里都直接跳过。 */
  private report(report: PetInteractionReport): void {
    if (this.connectionId === null) return;
    const at = this.now();
    const last = this.lastSentAt.get(report.kind);
    if (last !== undefined && at - last < PET_INTERACTION_MIN_GAP_MS) return;
    this.lastSentAt.set(report.kind, at);
    const command: CompanionPetInteractionCommand =
      report.kind === 'move' || report.kind === 'throw'
        ? {
            commandId: this.newId(),
            kind: report.kind,
            x: Math.round(report.x),
            y: Math.round(report.y),
          }
        : { commandId: this.newId(), kind: report.kind };
    try {
      // 上报只是旁路：宿主拒收不能让手势变成异常。
      void Promise.resolve(this.sink.send(command)).catch(() => undefined);
    } catch {
      // 同步抛错同样只说明这一条没送到。
    }
  }

  /** 按下也会进入 dragging，越过位移阈值才算拎起。 */
  onSnapshot(snapshot: DragSnapshot, startedDrag: boolean): void {
    if (snapshot.dragging) {
      this.pendingThrow = null;
      const press = this.press;
      if (!startedDrag || press === null) return;
      press.origin ??= snapshot.bounds;
      if (
        Math.hypot(snapshot.bounds.x - press.origin.x, snapshot.bounds.y - press.origin.y) >
        DRAG_SLOP_DIP
      ) {
        this.grabOnce(press);
      }
      return;
    }
    if (snapshot.locomotion !== 'falling') this.landed(snapshot.bounds);
  }

  /** 先处理松手分类，再用同一帧快照结束拖拽。 */
  dragEnded(x: number, y: number, falling: boolean): void {
    const press = this.press;
    if (press === null) return;
    this.press = null;
    // 最后一段位移可能只在主进程补采的松手帧出现。
    this.grabOnce(press);
    if (falling) {
      this.pendingThrow = press.connectionId;
      return;
    }
    this.report({ kind: 'move', x, y });
  }

  private grabOnce(press: InteractionPress): void {
    if (press.grabbed) return;
    press.grabbed = true;
    this.report({ kind: 'grab' });
  }

  /** 落地：只补报真的等过落地的那一次，用落地后的权威坐标。 */
  private landed(bounds: PetBounds): void {
    const target = this.pendingThrow;
    this.pendingThrow = null;
    if (target === null || target !== this.connectionId) return;
    this.report({ kind: 'throw', x: bounds.x, y: bounds.y });
  }
}
