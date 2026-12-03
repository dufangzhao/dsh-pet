import type { AgentToolActivityView, CompanionTask } from '@pet/contracts';
import { useEffect, useState } from 'react';

import { agentToolActivity } from '../shared/agent-labels.js';

const ACTIVE_STATUSES: ReadonlySet<AgentToolActivityView['status']> = new Set([
  'running',
  'waiting-approval',
  'waiting-user',
]);

/** 队尾那条还在进行的工具调用：后来的覆盖前面的，符合「现在在做什么」。 */
export function activeToolActivity(
  activity: readonly AgentToolActivityView[] | undefined,
): AgentToolActivityView | null {
  if (activity === undefined) return null;
  for (let index = activity.length - 1; index >= 0; index -= 1) {
    const entry = activity[index];
    if (entry !== undefined && ACTIVE_STATUSES.has(entry.status)) return entry;
  }
  return null;
}

/** 前台空闲时降级展示的后台任务；终止态不算。 */
export function activeBackgroundTask(
  tasks: readonly CompanionTask[] | undefined,
): CompanionTask | null {
  return (
    tasks?.find(
      (task) =>
        task.status === 'accepted' ||
        task.status === 'running' ||
        task.status === 'cancel-requested',
    ) ?? null
  );
}

export function activityStageLabel(status: AgentToolActivityView['status']): string {
  switch (status) {
    case 'running':
      return '执行中';
    case 'waiting-approval':
      return '等待审批';
    case 'waiting-user':
      return '等待你的答复';
    case 'completed':
      return '已完成';
    case 'failed':
      return '失败';
    case 'cancelled':
      return '已取消';
  }
}

export function activityElapsedSeconds(startedAt: number, now: number): number {
  return Math.max(0, Math.floor((now - startedAt) / 1000));
}

/** 一行截断的活动描述；优先用服务给的 label，缺了再回退工具中文名。 */
export function activityLine(entry: AgentToolActivityView): string {
  const tool = agentToolActivity(entry.toolName);
  if (entry.status === 'waiting-approval') return `等待你确认：${entry.label || tool}`;
  if (entry.status === 'waiting-user') return `等待你的答复：${entry.label || tool}`;
  return entry.label !== '' ? entry.label : `正在${tool}…`;
}

export interface PetActivityStripProps {
  readonly activity: AgentToolActivityView | null;
  readonly task: CompanionTask | null;
  readonly now: number;
  readonly live: boolean;
  readonly stopping: boolean;
  readonly reducedMotion?: boolean;
  readonly onStop: () => void;
  readonly onOpenConversation?: () => void;
  readonly onGeometryChange?: () => void;
  readonly register?: (element: HTMLDivElement | null) => void;
}

/**
 * 单行工具活动条：只在有真实活动时出现，绝不塞终端日志。
 *
 * 前台有活跃工具时显示它；前台空闲但后台任务在跑时降级为低打扰的一条。
 */
export function PetActivityStrip({
  activity,
  task,
  now,
  live,
  stopping,
  reducedMotion = false,
  onStop,
  onOpenConversation,
  onGeometryChange,
  register,
}: PetActivityStripProps): React.JSX.Element | null {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    onGeometryChange?.();
  }, [open, onGeometryChange]);

  if (activity === null && task === null) return null;
  const line =
    activity !== null ? activityLine(activity) : task !== null ? `后台运行中：${task.title}` : '';
  const startedAt = activity?.startedAt ?? task?.createdAt ?? now;
  const elapsed = activityElapsedSeconds(startedAt, now);
  const running = activity?.status === 'running';

  return (
    <section
      ref={register}
      className="pet-activity"
      data-testid="pet-activity-strip"
      data-pet-surface
      data-paused={running && !reducedMotion ? 'false' : 'true'}
      aria-label="工具执行状态"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        if (open) setOpen(false);
      }}
    >
      <div className="pet-activity__line">
        <span
          className="pet-activity__dot"
          data-running={running ? 'true' : 'false'}
          aria-hidden="true"
        />
        <span className="pet-activity__text" data-testid="pet-activity-line" title={line}>
          {line}
        </span>
        <span className="pet-activity__elapsed" aria-label={`已耗时 ${elapsed} 秒`}>
          {`${elapsed}s`}
        </span>
        <button
          type="button"
          className="pet-activity__toggle"
          data-testid="pet-activity-toggle"
          aria-expanded={open}
          aria-controls="pet-activity-drawer"
          title="查看执行摘要"
          onClick={() => setOpen((value) => !value)}
        >
          {open ? '收起' : '详情'}
        </button>
        <button
          type="button"
          className="pet-activity__stop"
          data-testid="pet-activity-stop"
          aria-busy={stopping}
          title="停止这次工具调用"
          disabled={!live || stopping}
          onClick={onStop}
        >
          {stopping ? '停止中…' : '停止'}
        </button>
      </div>
      {open ? (
        <div
          className="pet-activity__drawer"
          id="pet-activity-drawer"
          data-testid="pet-activity-drawer"
        >
          {activity !== null ? (
            <>
              <p className="pet-activity__row">
                <span>工具</span>
                <code>{`${agentToolActivity(activity.toolName)} · ${activity.toolName}`}</code>
              </p>
              <p className="pet-activity__row">
                <span>阶段</span>
                <span>{activityStageLabel(activity.status)}</span>
              </p>
              <p className="pet-activity__row">
                <span>已耗时</span>
                <span>{`${elapsed}s`}</span>
              </p>
            </>
          ) : (
            <>
              <p className="pet-activity__row">
                <span>任务</span>
                <span>{task?.title ?? ''}</span>
              </p>
              <p className="pet-activity__row">
                <span>已耗时</span>
                <span>{`${elapsed}s`}</span>
              </p>
            </>
          )}
          {task !== null ? <p className="pet-activity__note">已转后台运行 · 可继续对话</p> : null}
          {task !== null && onOpenConversation !== undefined ? (
            <button
              type="button"
              className="pet-activity__link"
              data-testid="pet-activity-open-conversation"
              onClick={onOpenConversation}
            >
              去对话页查看
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
