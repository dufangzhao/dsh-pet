import type { JSX } from 'react';

import { Button } from '@pet/ui-kit';

export interface ApprovalNoticeProps {
  /** Agent 待审批：在 Agent 连接页逐项处理。 */
  agentCount: number;
  /** 插件待审批：在插件权限页逐项处理。 */
  pluginCount: number;
  onOpenAgent: () => void;
  onOpenPlugin: () => void;
}

/**
 * 外壳级的待审批提示：停在任何页面都看得到，点进去处理。
 *
 * 两类待审批的去处不同：Agent 的在工作区与权限卡（Agent 连接页），插件的在插件权限页。
 * 同时存在时各给一枚按钮——合并成一个「去处理」只会把其中一类藏起来。
 * 整句播报而不是一个裸数字：读屏听到的是“有 2 个请求等待审批”，
 * 而不是不知从哪冒出来的 2。live region 常驻，内容随数量出现或清空。
 */
export function ApprovalNotice({
  agentCount,
  pluginCount,
  onOpenAgent,
  onOpenPlugin,
}: ApprovalNoticeProps): JSX.Element {
  const total = agentCount + pluginCount;
  const both = agentCount > 0 && pluginCount > 0;
  const text =
    total === 0
      ? ''
      : both
        ? `有 ${total} 个请求等待审批：Agent ${agentCount} 个、插件 ${pluginCount} 个。每项只对那一次操作有效，超时会自动拒绝。`
        : agentCount > 0
          ? `有 ${agentCount} 个 Agent 操作等待审批。每项只对那一次操作有效，超时会自动拒绝。`
          : `有 ${pluginCount} 个插件请求等待审批。每项只对那一次操作有效，超时会自动拒绝。`;
  return (
    <div role="status" aria-atomic="true">
      {total === 0 ? null : (
        <div className="console-notice">
          <p className="console-notice__text">{text}</p>
          {both ? (
            <>
              <Button size="small" onClick={onOpenAgent}>
                Agent 审批（{agentCount}）
              </Button>
              <Button size="small" onClick={onOpenPlugin}>
                插件审批（{pluginCount}）
              </Button>
            </>
          ) : agentCount > 0 ? (
            <Button size="small" onClick={onOpenAgent}>
              去处理
            </Button>
          ) : (
            <Button size="small" onClick={onOpenPlugin}>
              去处理
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
