import {
  COMPANION_MANUAL_CONNECTOR_ID,
  type CompanionModelView,
  type DesktopCompanionState,
} from '@pet/contracts';

import { canConnect, errorText } from '../shared/companion-state.js';
import { activeModelView } from '../shared/agent-labels.js';
import { isLiveLocalAgent, verifiedModelProof } from '../shared/magpie-model.js';
import type { DeploymentTarget } from '../shared/use-deployment-choice.js';
import { PET_COPY } from './copy.js';

export type FirstRunStep = 'ask' | DeploymentTarget | 'voice';

/** 四步引导的粗粒度阶段：同一个阶段可能包含多个子态（例如 Step 2 的选路与等待）。 */
export type FirstRunStage = 'deploy' | 'model' | 'workspace' | 'voice';

export const FIRST_RUN_STEP_LABELS: Readonly<Record<FirstRunStage, string>> = {
  deploy: '运行方式',
  model: '模型网关',
  workspace: '工作区',
  voice: '语音（可选）',
};

/** `第 X/4 步 · 标题`：远端模式同样保留 /4，避免用户以为步骤被吞了。 */
export function firstRunStepIndex(stage: FirstRunStage): number {
  return stage === 'deploy' ? 1 : stage === 'model' ? 2 : stage === 'workspace' ? 3 : 4;
}

export function firstRunStepLabel(stage: FirstRunStage): string {
  return `第 ${firstRunStepIndex(stage)}/4 步 · ${FIRST_RUN_STEP_LABELS[stage]}`;
}

/** 目录名：窄卡片只显示最后一段，完整路径放 title。 */
export function basenameOf(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part !== '');
  return parts.at(-1) ?? path;
}

export interface FirstRunProgressInput {
  readonly mode: string | null;
  readonly pendingLocalModel: boolean;
  readonly pendingLocalWorkspace: boolean;
  readonly pendingLocalVoice: boolean;
  /** 远端连接已经建立、模型还欠着：重启后直接回到 Step 2。 */
  readonly pendingRemoteModel?: boolean;
  /** 远端模型已收口、工作区确认还欠着：重启后直接回到 Step 3。 */
  readonly pendingRemoteWorkspace?: boolean;
}

/**
 * 现在该显示哪一步。
 *
 * 持久化的待补标记优先于内存里的进度：重启后直接回到没做完的那一步。
 * 远端与本地各有一套标记，互不冒充：远端重启后回到的是远端的模型/工作区步。
 * 三项全空时回到部署步（Step 1 的连接/结果态），由 Step 1 自己决定是否已可继续。
 */
export function firstRunStage(input: FirstRunProgressInput): FirstRunStage {
  if (input.mode !== 'local' && input.mode !== 'remote') return 'deploy';
  if (input.mode === 'remote') {
    if (input.pendingRemoteWorkspace === true) return 'workspace';
    if (input.pendingRemoteModel === true) return 'model';
    return 'deploy';
  }
  if (input.pendingLocalVoice) return 'voice';
  if (input.pendingLocalWorkspace) return 'workspace';
  if (input.pendingLocalModel) return 'model';
  return 'deploy';
}

/** The deployment question cannot be skipped: without an answer there is no Agent to talk to. */
export function firstRunDismissible(step: FirstRunStep): boolean {
  return step !== 'ask';
}

/** 还有没做完的首次配置：本地或远端任一待补标记都算。 */
export function firstRunPending(input: FirstRunProgressInput): boolean {
  return (
    input.pendingLocalModel ||
    input.pendingLocalWorkspace ||
    input.pendingLocalVoice ||
    input.pendingRemoteModel === true ||
    input.pendingRemoteWorkspace === true
  );
}
export type FirstRunAction = DeploymentTarget | 'continue';
export type RemoteReceipt = Pick<
  DesktopCompanionState,
  'baseUrl' | 'configRevision' | 'connectionId'
>;

interface FirstRunChoice {
  readonly action: FirstRunAction;
  readonly label: string;
  /** 选择卡的静默副说明：只有带副说明的选项才渲染成整行卡片。 */
  readonly hint?: string;
  readonly recommended?: boolean;
  readonly busy?: boolean;
  readonly disabled?: boolean;
}

interface FirstRunView {
  readonly key: string;
  readonly text: string;
  readonly tone: 'info' | 'error';
  readonly choices: readonly FirstRunChoice[];
  readonly error?: string | null;
  readonly form?: { readonly busy: boolean; readonly error: string | null };
}

export interface FirstRunInput {
  readonly step: FirstRunStep;
  readonly state: DesktopCompanionState | null;
  readonly saving: DeploymentTarget | null;
  readonly submitting: boolean;
  readonly saveError: string | null;
  readonly connectError: string | null;
  readonly remoteReceipt: RemoteReceipt | null;
  readonly addressConflict: boolean;
}

const CONTINUE = { action: 'continue', label: PET_COPY.firstRunContinue } as const;
const SWITCH_LOCAL = { action: 'local', label: PET_COPY.firstRunSwitchLocal } as const;
const SWITCH_REMOTE = { action: 'remote', label: PET_COPY.firstRunSwitchRemote } as const;

export function firstRunView(input: FirstRunInput): FirstRunView {
  const key = `first-run:${input.step}`;
  if (input.step === 'ask') {
    return {
      key,
      text: input.saving === null ? PET_COPY.deploymentQuestion : PET_COPY.firstRunSaving,
      tone: 'info',
      choices: [
        {
          action: 'local',
          label: PET_COPY.deploymentLocal,
          hint: PET_COPY.deploymentLocalHint,
          recommended: true,
          busy: input.saving === 'local',
          disabled: input.saving !== null,
        },
        {
          action: 'remote',
          label: PET_COPY.deploymentRemote,
          hint: PET_COPY.deploymentRemoteHint,
          busy: input.saving === 'remote',
          disabled: input.saving !== null,
        },
      ],
      error: input.saveError,
    };
  }
  if (input.saving !== null) {
    return { key, text: PET_COPY.firstRunSaving, tone: 'info', choices: [] };
  }
  // 语音步骤只在本地连接就绪时才出表单；没就绪时它欠的正是本地启动或失败那一步。
  return input.step === 'remote' ? remoteView(key, input) : localView(key, input);
}

function localView(key: string, { state, saveError }: FirstRunInput): FirstRunView {
  const local = state?.localAgent;
  const progress = (text: string): FirstRunView => ({ key, text, tone: 'info', choices: [] });
  const failure = (text: string, label: string, error: string | null): FirstRunView => ({
    key,
    text,
    tone: 'error',
    choices: [{ action: 'local', label }, SWITCH_REMOTE],
    error: saveError ?? error,
  });

  // The deployment choice applies before the previous remote address leaves the projection.
  if (local?.phase === 'failed') {
    const text =
      local.failureStage === 'start'
        ? PET_COPY.firstRunLocalFailedStart
        : local.failureStage === 'connect'
          ? PET_COPY.firstRunLocalFailedConnect
          : PET_COPY.firstRunLocalFailed;
    return failure(text, PET_COPY.firstRunRetryLocal, errorText(local.error));
  }
  if (local?.phase === 'stopping' || state?.phase === 'retiring') {
    return progress(PET_COPY.firstRunSwitching);
  }
  if (state === null || local?.phase !== 'running') return progress(PET_COPY.firstRunLocalStarting);
  if (isLiveLocalAgent(state)) {
    return { key, text: PET_COPY.firstRunLocalLive, tone: 'info', choices: [CONTINUE] };
  }
  if (state.mode === 'local-host' && state.phase === 'offline') {
    return failure(
      PET_COPY.firstRunLocalFailedConnect,
      PET_COPY.firstRunReconnect,
      errorText(state.error),
    );
  }
  return progress(PET_COPY.firstRunLocalConnecting);
}

function remoteView(
  key: string,
  { state, submitting, saveError, connectError, remoteReceipt, addressConflict }: FirstRunInput,
): FirstRunView {
  const busy = submitting || state?.phase === 'connecting' || state?.phase === 'retiring';
  const matches =
    remoteReceipt !== null &&
    state?.mode === 'remote' &&
    state.baseUrl === remoteReceipt.baseUrl &&
    state.configRevision === remoteReceipt.configRevision &&
    state.connectionId === remoteReceipt.connectionId;
  if (
    !busy &&
    !addressConflict &&
    matches &&
    state.phase === 'live' &&
    state.connectionId !== null
  ) {
    return { key, text: PET_COPY.firstRunRemoteLive, tone: 'info', choices: [CONTINUE] };
  }
  const reason =
    (addressConflict ? PET_COPY.firstRunAddressConflict : connectError) ??
    (matches && state.phase === 'offline' ? remoteReason(state) : null);
  return {
    key,
    text: busy
      ? PET_COPY.firstRunRemoteConnecting
      : reason !== null
        ? PET_COPY.firstRunRemoteFailed
        : PET_COPY.firstRunRemoteAsk,
    tone: !busy && (reason !== null || saveError !== null) ? 'error' : 'info',
    choices: busy ? [] : [SWITCH_LOCAL],
    error: busy ? null : saveError,
    form: { busy: busy || state === null || !canConnect(state), error: busy ? null : reason },
  };
}

function remoteReason(state: DesktopCompanionState): string {
  if (state.error?.code === 'auth-failed') return PET_COPY.firstRunAuthFailed;
  return errorText(state.error) ?? PET_COPY.firstRunConnectFailed;
}

export type ModelWaitTone = 'muted' | 'warn' | 'ok' | 'error';

export interface ModelWaitView {
  readonly tone: ModelWaitTone;
  readonly text: string;
  /** 真实网络测试通过且绑定未变：只有这时才能点亮「进入下一步」。 */
  readonly ready: boolean;
}

/**
 * Step 2 手动配置等待态的一句真话。
 *
 * 全部从 `snapshot.model` 投影：保存、应用、启用、验证是四件事，必须分开说，
 * 不能因为保存返回 200 就画「已就绪」。
 */
export function modelWaitView(view: CompanionModelView | undefined): ModelWaitView {
  if (view === undefined) return { tone: 'muted', text: '正在读取模型配置…', ready: false };
  const connector = view.connectors.find(({ id }) => id === COMPANION_MANUAL_CONNECTOR_ID);
  const manual = connector?.manual;
  const provider = manual?.providers.find(({ id }) => id === manual.activeProviderId);
  const model = provider?.models.find(({ id }) => id === manual?.activeModelId);
  const applied = activeModelView(view);
  const verified = verifiedModelProof(view);
  // 远端 Agent 可能用 Magpie，也可能用手动供应商：任何一条绑定通过网络测试都算就绪。
  if ((provider === undefined || model === undefined) && verified !== null && applied !== null)
    return {
      tone: 'ok',
      text: `已就绪：${applied.label}（${applied.sourceLabel}）（连接测试通过）`,
      ready: true,
    };
  if (provider === undefined || model === undefined)
    return { tone: 'muted', text: PET_COPY.firstRunModelWaitEmpty, ready: false };
  const label = `${provider.label} / ${model.label || model.id}`;
  const manualApplied = applied !== null && applied.connectorId === COMPANION_MANUAL_CONNECTOR_ID;
  if (verified !== null && manualApplied)
    return { tone: 'ok', text: `已就绪：${label}（连接测试通过）`, ready: true };
  if (connector === undefined || connector.model !== model.id || !manualApplied)
    return {
      tone: 'warn',
      text: `已保存 ${model.label || model.id}，请先在设置页启用该模型。`,
      ready: false,
    };
  if (view.check.state === 'validating')
    return { tone: 'warn', text: `正在测试 ${model.label || model.id} 连通性…`, ready: false };
  if (view.check.state === 'failed')
    return {
      tone: 'error',
      text: `测试未通过：${errorText(view.check.error) ?? '未知原因'}。请在设置页核对地址或 API Key 后重试。`,
      ready: false,
    };
  return {
    tone: 'warn',
    text: `已保存 ${label}，请在设置页点击「测试模型」验证连通性。`,
    ready: false,
  };
}
