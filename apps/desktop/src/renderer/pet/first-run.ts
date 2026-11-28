import type { DesktopCompanionState } from '@pet/contracts';

import { canConnect, errorText } from '../shared/companion-state.js';
import { isLiveLocalAgent } from '../shared/magpie-model.js';
import type { DeploymentTarget } from '../shared/use-deployment-choice.js';
import { PET_COPY } from './copy.js';

export type FirstRunStep = 'ask' | DeploymentTarget | 'voice';

/** The deployment question cannot be skipped: without an answer there is no Agent to talk to. */
export function firstRunDismissible(step: FirstRunStep): boolean {
  return step !== 'ask';
}
export type FirstRunAction = DeploymentTarget | 'continue';
export type RemoteReceipt = Pick<
  DesktopCompanionState,
  'baseUrl' | 'configRevision' | 'connectionId'
>;

interface FirstRunChoice {
  readonly action: FirstRunAction;
  readonly label: string;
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
          busy: input.saving === 'local',
          disabled: input.saving !== null,
        },
        {
          action: 'remote',
          label: PET_COPY.deploymentRemote,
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
