/**
 * Agent 权限：工作区、三档操作权限、联网与待审批队列。
 *
 * 卡片只消费 CompanionView 的投影：队列来自快照（与桌宠气泡同一份），
 * 权限来自 `snapshot.agentPolicy`。提交只发动作，采纳与否由下一次快照决定；
 * 高风险档位先过一道确认，确认后才带 `confirmFullAccess`。没有待审批时整块不渲染，
 * 页面上只留工作区与权限本身。
 */
import type {
  AgentApprovalPrompt,
  AgentPermissionPolicyView,
  AgentPermissionPreset,
} from '@pet/contracts';
import {
  agentPresetToDials,
  deriveAgentPermissionPreset,
  type AgentApprovalPolicy,
  type AgentExecutionScope,
  type AgentNetworkPolicy,
} from '@pet/contracts';
import { useCallback, useEffect, useId, useState, type JSX } from 'react';

import { Dialog } from '@pet/ui-kit';

import {
  AGENT_NETWORK_LABELS,
  AGENT_NETWORK_OPTIONS,
  agentPresetViews,
  agentRiskView,
  agentToolLabel,
} from '../../shared/agent-labels.js';
import { companionTargetKey, errorText } from '../../shared/companion-state.js';
import type { CompanionView } from '../../shared/use-companion.js';
import { Button, Card, Status } from '../minimal-ui/controls.js';
import { Icon } from '../minimal-ui/icons.js';

export interface AgentPermissionsSectionProps {
  companion: CompanionView;
  notify: (message: string, tone: 'ok' | 'danger') => void;
}

/** 待提交的一次策略改动；确认弹窗期间原样保留，取消就丢掉。 */
interface PendingPolicy {
  readonly scope: AgentExecutionScope;
  readonly approval: AgentApprovalPolicy;
  readonly networkPolicy: AgentNetworkPolicy;
}

/**
 * 高风险确认框捕获的那一次提交：连接、策略版本与完整目标策略。
 *
 * 只记 `PendingPolicy` 不够：确认框还开着时用户可能已经切到另一条连接，
 * 那一刻「当前策略版本」属于另一台 Agent，拿它当 `expectedRevision` 就会把
 * A 的意图写到 B 上。所以这三样在**打开弹窗时**一次捕获，之后只读不刷新。
 */
interface PendingConfirmation {
  readonly connectionId: string;
  readonly agentId: string;
  readonly epoch: string;
  readonly targetKey: string;
  readonly policyRevision: number;
  readonly policy: PendingPolicy;
}

/** 按钮上的说法；档位说明沿用 `agentPresetViews` 的那一份，不另写一套。 */
const PERMISSION_LABELS = {
  'workspace-ask': '每次询问',
  'workspace-auto': '工作区自动',
  'full-access': '完全访问',
} as const;

const PERMISSION_OPTIONS = agentPresetViews().map((preset) => ({
  value: preset.id,
  label: PERMISSION_LABELS[preset.id],
  testId: `agent-preset-${preset.id}`,
  detail: preset.detail,
}));

/** 会被二次确认拦下的组合：完整路径，或跳过执行前审批。 */
export function policyNeedsConfirmation(
  next: Pick<PendingPolicy, 'scope' | 'approval'>,
  current?: Pick<PendingPolicy, 'scope' | 'approval'>,
): boolean {
  return (
    (next.scope === 'full-access' && current?.scope !== 'full-access') ||
    (next.approval === 'never' && current?.approval !== 'never')
  );
}

export function AgentPermissionsSection({
  companion,
  notify,
}: AgentPermissionsSectionProps): JSX.Element {
  const snapshot = companion.state?.snapshot ?? null;
  const policy = snapshot?.agentPolicy ?? null;
  const approvals = snapshot?.pendingApprovals ?? [];
  const connectionId = companion.state?.connectionId ?? null;
  const targetKey = companionTargetKey(companion.state);
  const remote = companion.state?.mode === 'remote';
  const live = companion.state?.phase === 'live';
  const [pending, setPending] = useState<PendingConfirmation | null>(null);
  const [saving, setSaving] = useState(false);

  const write = useCallback(
    async (
      { policy: next, policyRevision: expectedRevision, agentId, epoch }: PendingConfirmation,
      confirmFullAccess = false,
    ): Promise<void> => {
      if (!live) {
        notify('连接断开时不能修改权限，先重新连接。', 'danger');
        return;
      }
      const update = companion.updateAgentPolicy;
      if (update === undefined) {
        notify('这台机器没有更新 Agent 权限的通道。', 'danger');
        return;
      }
      setSaving(true);
      try {
        const result = await update(
          {
            scope: next.scope,
            approval: next.approval,
            networkPolicy: next.networkPolicy,
            expectedRevision,
            ...(confirmFullAccess ? { confirmFullAccess: true } : {}),
          },
          { expectedAgentId: agentId, expectedEpoch: epoch },
        );
        notify(
          result.ok
            ? '已更新 Agent 权限，新的设置立即生效。'
            : (errorText(result.error) ?? '这次权限改动没有送达，策略仍是原来那一档。'),
          result.ok ? 'ok' : 'danger',
        );
      } finally {
        setSaving(false);
      }
    },
    [companion, live, notify],
  );

  /** 所有改动先过这道闸：高风险组合只登记待确认，不立即提交。 */
  const request = useCallback(
    (next: PendingPolicy) => {
      if (policy === null || connectionId === null || targetKey === null || snapshot === null)
        return;
      const change = {
        connectionId,
        targetKey,
        agentId: snapshot.agent.id,
        epoch: snapshot.epoch,
        policyRevision: policy.revision,
        policy: next,
      };
      if (policyNeedsConfirmation(next, policy)) {
        setPending(change);
        return;
      }
      void write(change);
    },
    [connectionId, policy, snapshot, targetKey, write],
  );

  const currentPending =
    pending !== null &&
    connectionId === pending.connectionId &&
    targetKey === pending.targetKey &&
    policy?.revision === pending.policyRevision
      ? pending
      : null;
  useEffect(() => {
    if (pending !== currentPending) setPending(null);
  }, [currentPending, pending]);

  /** 提交前再核验一次：弹窗作废与用户点击之间还有一帧。 */
  const confirm = useCallback((): void => {
    setPending(null);
    if (pending === null) return;
    if (currentPending === null) {
      notify('连接或权限设置已经变化，这次高风险改动已作废；请按当前设置重新操作。', 'danger');
      return;
    }
    void write(currentPending, true);
  }, [currentPending, notify, pending, write]);

  const choosePreset = useCallback(
    (preset: AgentPermissionPreset) => {
      if (policy === null) return;
      request({ ...agentPresetToDials(preset), networkPolicy: policy.networkPolicy });
    },
    [policy, request],
  );

  const custom =
    policy !== null && deriveAgentPermissionPreset(policy.scope, policy.approval) === 'custom';

  return (
    <>
      {approvals.length === 0 ? null : (
        <AgentApprovalQueue
          approvals={approvals}
          live={live}
          companion={companion}
          notify={notify}
        />
      )}

      <Card
        title="Agent 工作区与操作权限"
        testId="agent-policy-card"
        action={
          custom ? (
            <span data-testid="agent-policy-custom-badge">
              <Status tone="warn">自定义</Status>
            </span>
          ) : null
        }
      >
        {policy === null ? (
          <p className="row__desc">
            {companion.state === null
              ? '连接 Agent 后可读取权限设置。'
              : 'Agent 尚未提供工作区与权限设置。'}
          </p>
        ) : (
          <AgentPolicyBody
            policy={policy}
            remote={remote}
            live={live}
            saving={saving}
            companion={companion}
            notify={notify}
            onChoosePreset={choosePreset}
            onRequest={request}
          />
        )}
      </Card>

      <AgentFullAccessDialog
        target={currentPending?.policy ?? null}
        onClose={() => setPending(null)}
        onConfirm={confirm}
      />
    </>
  );
}

/* ---------------------------------------------------------------- 待审批 */

interface QueueProps {
  approvals: readonly AgentApprovalPrompt[];
  live: boolean;
  companion: CompanionView;
  notify: (message: string, tone: 'ok' | 'danger') => void;
}

/** 只有待审批时才挂载，所以这里按「至少一条」画。 */
function AgentApprovalQueue({ approvals, live, companion, notify }: QueueProps): JSX.Element {
  const now = useNow();
  const [busy, setBusy] = useState<string | null>(null);
  const [openReason, setOpenReason] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  const decide = async (
    approval: AgentApprovalPrompt,
    approved: boolean,
    note?: string,
  ): Promise<void> => {
    if (busy !== null) return;
    const decideCall = companion.decideAgentApproval;
    if (decideCall === undefined) {
      setError('这台机器没有提交审批决定的通道。');
      return;
    }
    setBusy(approval.approvalId);
    setError(null);
    try {
      const result = await decideCall({
        approvalId: approval.approvalId,
        approved,
        ...(note === undefined || note === '' ? {} : { reason: note }),
        actionDigest: approval.actionDigest,
        policyEpoch: approval.policyEpoch,
      });
      if (result.ok) {
        setOpenReason(null);
        setReason('');
        notify(approved ? '已同意这一次操作。' : '已拒绝这一次操作。', approved ? 'ok' : 'danger');
        return;
      }
      // stale / conflict 都说明这条审批已经不在手里了：刷新后由快照收敛。
      setError(
        result.error.code === 'stale-owner' || result.error.code === 'conflict'
          ? '该审批已失效或已在其他位置处理。'
          : (errorText(result.error) ?? '这次决定没有送达。'),
      );
      companion.refresh();
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card
      title="Agent 待审批请求"
      testId="agent-approval-queue"
      action={<Status tone="warn">{`${approvals.length} 条`}</Status>}
    >
      <div className="rows rows--tight">
        {approvals.map((approval) => {
          const risk = agentRiskView(approval.riskTier);
          const left = approval.expiresAt - now;
          const expired = left <= 0;
          const disabled = !live || expired || busy === approval.approvalId;
          return (
            <div className="row agent-approval" key={approval.approvalId}>
              <span className="row__text">
                <span className="row__label">
                  {agentToolLabel(approval.toolName)}
                  {' · '}
                  <Status tone={risk.tone}>{risk.label}</Status>
                </span>
                <span className="row__desc">{approval.summary}</span>
                <code className="agent-approval__target" title={approval.target}>
                  {approval.target}
                </code>
                <span className="row__desc">
                  {expired ? '已超时，等待结果' : `剩余 ${Math.max(1, Math.ceil(left / 1000))}s`}
                </span>
                {openReason === approval.approvalId ? (
                  <span className="agent-approval__reason">
                    <input
                      className="input"
                      type="text"
                      maxLength={300}
                      value={reason}
                      placeholder="写下原因或替代要求…"
                      aria-label="拒绝原因"
                      data-testid={`agent-approval-reason-${approval.approvalId}`}
                      disabled={disabled}
                      onChange={(event) => setReason(event.target.value)}
                    />
                    <Button
                      size="small"
                      disabled={disabled}
                      data-testid={`agent-approval-deny-reason-${approval.approvalId}`}
                      onClick={() => void decide(approval, false, reason.trim())}
                    >
                      提交拒绝
                    </Button>
                  </span>
                ) : null}
              </span>
              <span className="row__value">
                <Button
                  variant="primary"
                  size="small"
                  disabled={disabled}
                  data-testid={`agent-approval-allow-${approval.approvalId}`}
                  onClick={() => void decide(approval, true)}
                >
                  仅本次允许
                </Button>
                <Button
                  size="small"
                  disabled={disabled}
                  data-testid={`agent-approval-deny-${approval.approvalId}`}
                  onClick={() => void decide(approval, false)}
                >
                  拒绝
                </Button>
                <Button
                  size="small"
                  variant="ghost"
                  disabled={disabled}
                  aria-expanded={openReason === approval.approvalId}
                  data-testid={`agent-approval-deny-reason-toggle-${approval.approvalId}`}
                  onClick={() => {
                    setReason('');
                    setOpenReason((current) =>
                      current === approval.approvalId ? null : approval.approvalId,
                    );
                  }}
                >
                  拒绝并说明
                </Button>
              </span>
            </div>
          );
        })}
      </div>
      {!live ? (
        <p className="row__desc" role="status" data-testid="agent-approval-offline">
          连接已断开，重连后确认处置结果；在此之前不会替服务断言已拒绝。
        </p>
      ) : null}
      {error === null ? null : (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </Card>
  );
}

/** 每秒走一次的时钟：卡片只在有待审批项时挂载，计时器跟着它一起存在。 */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/* ---------------------------------------------------------------- 策略 */

interface PolicyBodyProps {
  policy: AgentPermissionPolicyView;
  remote: boolean;
  live: boolean;
  saving: boolean;
  companion: CompanionView;
  notify: (message: string, tone: 'ok' | 'danger') => void;
  onChoosePreset: (preset: AgentPermissionPreset) => void;
  onRequest: (next: PendingPolicy) => void;
}

function AgentPolicyBody({
  policy,
  remote,
  live,
  saving,
  companion,
  notify,
  onChoosePreset,
  onRequest,
}: PolicyBodyProps): JSX.Element {
  const [busy, setBusy] = useState(false);
  const derived = deriveAgentPermissionPreset(policy.scope, policy.approval);
  const selectedPreset =
    derived === 'workspace-ask' || derived === 'workspace-auto' || derived === 'full-access'
      ? derived
      : null;
  const permissionHint =
    selectedPreset === null
      ? derived === 'safe-readonly'
        ? '当前为只读安全策略，选择以上任一档位后立即更新'
        : '当前为自定义权限组合，选择以上任一档位后立即更新'
      : PERMISSION_OPTIONS.find((option) => option.value === selectedPreset)?.detail;
  const isDefault =
    policy.workspaceRoot !== null && policy.workspaceRoot === companion.state?.defaultWorkspacePath;
  const disabled = remote || !live || busy || saving;

  /** 系统对话框取消时 value 为 null：不报错，也不改动工作区。 */
  const pick = async (): Promise<void> => {
    const call = companion.pickWorkspaceDirectory;
    if (call === undefined) {
      notify('这台机器没有选择工作区的通道。', 'danger');
      return;
    }
    setBusy(true);
    try {
      const result = await call({ expectedRevision: policy.revision });
      if (!result.ok) {
        notify(errorText(result.error) ?? '这次没有换工作区。', 'danger');
        return;
      }
      if (result.value === null) return;
      notify('已更换工作区，旧的待审批项随之作废。', 'ok');
    } finally {
      setBusy(false);
    }
  };

  const useDefault = async (): Promise<void> => {
    const call = companion.useDefaultWorkspace;
    if (call === undefined) {
      notify('这台机器没有使用默认目录的通道。', 'danger');
      return;
    }
    setBusy(true);
    try {
      const result = await call(policy.revision);
      notify(
        result.ok
          ? '已把工作区换到默认目录。'
          : (errorText(result.error) ?? '默认目录没有保存成功。'),
        result.ok ? 'ok' : 'danger',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="rows rows--tight">
        <div className="row agent-workspace">
          <span className="row__text">
            <span className="row__label">工作区目录</span>
            <code className="agent-workspace__path">
              {policy.workspaceRoot ?? '尚未选择工作区'}
            </code>
            <span className="row__desc">更换工作区会立即递增策略代次并作废旧的待审批项。</span>
            {remote ? (
              <span className="row__desc" role="status">
                远端模式的工作区由服务端管理，本机不能替它选目录。
              </span>
            ) : null}
          </span>
          <span className="row__value">
            <Button
              size="small"
              disabled={disabled}
              title={remote ? '远端模式不支持绑定本机目录' : '打开系统目录选择器'}
              data-testid="agent-workspace-pick"
              onClick={() => void pick()}
            >
              {busy ? '正在切换…' : '更换文件夹'}
            </Button>
            {policy.workspaceRoot !== null && !isDefault ? (
              <Button
                size="small"
                variant="ghost"
                disabled={disabled}
                data-testid="agent-workspace-default"
                onClick={() => void useDefault()}
              >
                使用默认目录
              </Button>
            ) : null}
          </span>
        </div>
      </div>

      <div className="agent-dials">
        <Segmented
          label="操作权限"
          name="agent-permission-preset"
          options={PERMISSION_OPTIONS}
          value={selectedPreset}
          hint={permissionHint}
          disabled={!live || saving}
          onChange={onChoosePreset}
        />
        <Segmented
          label="是否联网"
          name="agent-network"
          options={AGENT_NETWORK_OPTIONS.map((value) => ({
            value,
            label: AGENT_NETWORK_LABELS[value],
            testId: `agent-dial-network-${value}`,
          }))}
          value={policy.networkPolicy === 'ask' ? null : policy.networkPolicy}
          hint={
            policy.networkPolicy === 'ask'
              ? '当前为联网前询问，选择禁止或允许后立即更新'
              : undefined
          }
          disabled={!live || saving}
          onChange={(networkPolicy) =>
            onRequest({ scope: policy.scope, approval: policy.approval, networkPolicy })
          }
        />
      </div>
      {live ? null : (
        <p className="row__desc" role="status">
          连接断开时权限只读；重新连接后才能修改。
        </p>
      )}
    </>
  );
}

/* ---------------------------------------------------------------- 确认 */

/**
 * 高风险组合的二次确认。
 *
 * 文案严格跟着「这一次到底放开了什么」走：跳过审批与放开目录是两件事，
 * 只有真的勾到哪一条才说哪一条。两段都为空时不画空的能力清单。
 */
export function AgentFullAccessDialog({
  target,
  onClose,
  onConfirm,
}: {
  target: PendingPolicy | null;
  onClose: () => void;
  onConfirm: () => void;
}): JSX.Element {
  const opensWorkspace = target?.scope === 'full-access';
  const skipsApproval = target?.approval === 'never';
  const capabilities = [
    opensWorkspace
      ? { key: 'workspace', text: '访问工作区之外的路径：读、写与执行都不再受目录限制。' }
      : null,
    skipsApproval ? { key: 'approval', text: '跳过执行前的逐次审批：动作会直接执行。' } : null,
  ].filter((entry) => entry !== null);
  return (
    <Dialog
      open={target !== null}
      title="确认开启高风险权限？"
      onClose={onClose}
      footer={
        <>
          <Button data-autofocus onClick={onClose}>
            取消
          </Button>
          <Button variant="danger" data-testid="agent-full-access-confirm" onClick={onConfirm}>
            确认开启
          </Button>
        </>
      }
    >
      <div className="agent-risk-dialog" data-testid="agent-full-access-dialog">
        {target === null ? null : (
          <p className="agent-risk-dialog__lead">
            {skipsApproval
              ? 'Agent 将不再逐次征求你的同意。'
              : 'Agent 将可以访问工作区之外的路径。'}
          </p>
        )}
        {capabilities.length === 0 ? null : (
          <div className="agent-risk-dialog__box">
            <span className="agent-risk-dialog__box-title">开启后，Agent 将获得这些能力</span>
            <ul className="agent-risk-dialog__list">
              {capabilities.map((entry) => (
                <li key={entry.key}>
                  <Icon name="shield" size={15} />
                  <span>{entry.text}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {/*
          收尾这句与「跳过审批」严格对应：它说的是这一次真正放开的那一面，
          关闭状态（target 为 null）按不跳过审批的那一份画。
        */}
        <p className="agent-risk-dialog__note">
          {skipsApproval
            ? '文件可能被直接改动，且执行前不再逐次询问。随时可以切回「每次询问」，立即生效。'
            : '工作区之外的文件也可能被读取或修改，工作区外的读取、写入与执行命令前仍会向你确认。随时可以切回「每次询问」，立即生效。'}
        </p>
      </div>
    </Dialog>
  );
}

/* ---------------------------------------------------------------- 分段 */

interface SegmentOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly testId: string;
}

/** 原生分段单选：方向键、焦点与播报都由 radio 自己给。 */
function Segmented<T extends string>({
  label,
  name,
  options,
  value,
  hint,
  disabled,
  onChange,
}: {
  label: string;
  name: string;
  options: readonly SegmentOption<T>[];
  /** null 表示当前是旧的第三档（服务端尚未迁移），两档都不选中。 */
  value: T | null;
  hint?: string | undefined;
  disabled: boolean;
  onChange: (value: T) => void;
}): JSX.Element {
  const id = useId();
  return (
    <div className="field">
      <span className="field__label" id={id}>
        {label}
      </span>
      <div className="segmented" role="radiogroup" aria-labelledby={id}>
        {options.map((option) => (
          <label className="segment" key={option.value}>
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              disabled={disabled}
              data-testid={option.testId}
              onChange={() => onChange(option.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
      {hint === undefined ? null : <p className="row__desc">{hint}</p>}
    </div>
  );
}
