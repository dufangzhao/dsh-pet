import { useEffect, useRef, useState } from 'react';

import { parseWebAddress } from '../../web-address.js';
import { endpointMoved, errorText } from '../shared/companion-state.js';
import { isLiveLocalAgent, type ModelSetupProof } from '../shared/magpie-model.js';
import type { CompanionView } from '../shared/use-companion.js';
import {
  needsDeploymentChoice,
  type DeploymentChoiceView,
  type DeploymentTarget,
} from '../shared/use-deployment-choice.js';
import { PET_COPY } from './copy.js';
import {
  firstRunDismissible,
  firstRunPending,
  firstRunStage,
  firstRunStepIndex,
  firstRunStepLabel,
  firstRunView,
  type FirstRunStage,
  type FirstRunStep,
  type RemoteReceipt,
} from './first-run.js';
import type { PetBubbleChoice } from './PetBubble.js';

export interface FirstRunForm {
  readonly baseUrl: string;
  readonly token: string;
  readonly missingAddress: boolean;
  readonly missingToken: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly readLatestAddress: (() => void) | null;
  setBaseUrl(value: string): void;
  setToken(value: string): void;
  submit(): void;
}

interface FirstRunPrompt {
  readonly key: string;
  readonly text: string;
  readonly tone: 'info' | 'error';
  readonly choices: readonly PetBubbleChoice[];
  readonly error: string | null;
  readonly form: FirstRunForm | null;
  /** Step 2：Magpie / 手动供应商选路。 */
  readonly model: {
    readonly mode: 'local' | 'remote';
    readonly complete: (proof?: ModelSetupProof) => Promise<boolean>;
    readonly switchRemote: () => void;
  } | null;
  /** Step 3：本机选择文件夹或默认工作区；远端模式只读告知。 */
  readonly workspace: {
    readonly mode: 'local' | 'remote';
    /** 本地：确认的路径作为 expectedWorkspaceRoot，路径漂移时 Main 判 conflict。 */
    readonly complete: (expectedWorkspaceRoot?: string) => Promise<boolean>;
  } | null;
  readonly voice: {
    readonly onContinue: () => Promise<boolean>;
    readonly onSkip: () => Promise<boolean>;
  } | null;
  readonly stage: FirstRunStage;
  /** `第 X/4 步 · 标题`；气泡顶部只显示这一行。 */
  readonly label: string;
  /** 1..4：气泡顶部的进度轨按它点亮。 */
  readonly stepIndex: number;
  readonly dismiss: () => void;
  /** False on the deployment question: closing it would leave the user without an Agent. */
  readonly dismissible: boolean;
}

export interface FirstRunState {
  /** 当前该显示的气泡；没有未完成的引导或已被收起时为 null。 */
  readonly prompt: FirstRunPrompt | null;
  /** 有未完成的首次配置被临时收起：菜单据此给出「继续首次配置」。 */
  readonly resumable: boolean;
  /** 重新唤起被收起的引导，回到当前没做完的那一步。 */
  readonly reopen: () => void;
}

interface RemoteDraft {
  readonly baseUrl: string;
  readonly revision: number;
  readonly receipt: RemoteReceipt | null;
  readonly error: string | null;
}

export function useFirstRun({
  companion,
  deployment,
  visible,
  onContinue,
}: {
  companion: CompanionView;
  deployment: DeploymentChoiceView;
  visible: boolean;
  onContinue: () => void;
}): FirstRunState {
  const [started, setStarted] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const closed = useRef(false);
  const [choiceFrom, setChoiceFrom] = useState<FirstRunStep | null>(null);
  const [draft, setDraft] = useState<RemoteDraft | null>(null);
  const [token, setToken] = useState('');
  const [missingAddress, setMissingAddress] = useState(false);
  const [missingToken, setMissingToken] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  /** 本次会话里已收口的推进标记；持久化标记随后由 Main 的快照接上。 */
  const [deployAcked, setDeployAcked] = useState(false);
  const [sessionStage, setSessionStage] = useState<'workspace' | 'voice' | null>(null);
  const [remoteStage, setRemoteStage] = useState<'model' | 'workspace' | null>(null);
  const [completing, setCompleting] = useState(false);
  const [completionError, setCompletionError] = useState<string | null>(null);
  // Choice writes and connection submits also exclude each other before React commits busy UI.
  const inFlight = useRef(false);

  const state = companion.state;
  const mode = deployment.mode;
  const liveLocal = isLiveLocalAgent(state) ? (state?.connectionId ?? null) : null;
  const remoteLive =
    state?.mode === 'remote' && state.phase === 'live' && state.connectionId !== null;
  const pendingAny = firstRunPending({
    mode,
    pendingLocalModel: deployment.pendingLocalModel,
    pendingLocalWorkspace: deployment.pendingLocalWorkspace,
    pendingLocalVoice: deployment.pendingLocalVoice,
    pendingRemoteModel: deployment.pendingRemoteModel,
    pendingRemoteWorkspace: deployment.pendingRemoteWorkspace,
  });

  const step: FirstRunStep =
    choiceFrom ?? (mode === 'local' ? 'local' : mode === 'remote' ? 'remote' : 'ask');

  // 远端还没填完地址就退出重启：没有本次会话的 started，也必须把地址/令牌表单恢复出来。
  const draftWanted = (started || pendingAny) && !dismissed && mode === 'remote';
  useEffect(() => {
    if (!draftWanted) {
      setDraft(null);
      setMissingAddress(false);
      setMissingToken(false);
    } else if (state !== null) {
      setDraft(
        (current) =>
          current ?? {
            baseUrl: state.baseUrl,
            revision: state.configRevision,
            receipt: null,
            error: null,
          },
      );
    }
  }, [draftWanted, state]);

  const waitingForSnapshot =
    draft?.receipt != null && state !== null && state.configRevision < draft.revision;
  const addressConflict =
    draft !== null &&
    state !== null &&
    !waitingForSnapshot &&
    endpointMoved(draft.revision, state.configRevision, submitting);
  const view = firstRunView({
    step,
    state,
    saving: deployment.saving,
    submitting: submitting || (waitingForSnapshot && companion.readError === null),
    saveError: deployment.error,
    connectError: draft?.error ?? companion.readError,
    remoteReceipt: draft?.receipt ?? null,
    addressConflict,
  });
  const formVisible = visible && !dismissed && view.form !== undefined;

  useEffect(() => {
    if (!formVisible || addressConflict) {
      setToken('');
      setMissingToken(false);
    }
  }, [addressConflict, formVisible]);

  const pick = async (target: DeploymentTarget): Promise<void> => {
    if (closed.current || inFlight.current) return;
    inFlight.current = true;
    setStarted(true);
    setChoiceFrom(step);
    setCompletionError(null);
    setToken('');
    setMissingAddress(false);
    setMissingToken(false);
    try {
      if (await deployment.choose(target)) {
        setSessionStage(null);
        setRemoteStage(null);
        setDeployAcked(false);
      }
    } finally {
      setChoiceFrom(null);
      inFlight.current = false;
    }
  };

  const canSubmit =
    formVisible && view.form?.busy === false && !addressConflict && !waitingForSnapshot;
  const submit = async (): Promise<void> => {
    if (closed.current || inFlight.current || !canSubmit || draft === null || state === null)
      return;
    const baseUrl = draft.baseUrl.trim();
    const secret = token.trim();
    setMissingAddress(baseUrl === '');
    setMissingToken(secret === '');
    if (baseUrl === '' || secret === '') return;

    inFlight.current = true;
    setToken('');
    setSubmitting(true);
    try {
      const result = await companion.connect({
        baseUrl,
        token: secret,
        expectedRevision: draft.revision,
      });
      const { endpoint, configRevision } = result;
      // The address in a successful reply is canonicalized by Main. A different address is
      // never evidence for the attempt made with this draft.
      if (
        result.outcome === 'accepted' &&
        configRevision !== null &&
        endpoint !== null &&
        endpoint.baseUrl === parseWebAddress(baseUrl)?.origin
      ) {
        setDraft((current) =>
          current === draft
            ? {
                ...draft,
                revision: configRevision,
                receipt: { ...endpoint, configRevision },
                error: null,
              }
            : current,
        );
      } else {
        setDraft((current) =>
          current === draft
            ? { ...draft, receipt: null, error: result.error ?? PET_COPY.firstRunConnectFailed }
            : current,
        );
      }
    } finally {
      setSubmitting(false);
      inFlight.current = false;
    }
  };

  const dismiss = (): void => {
    closed.current = true;
    setToken('');
    setDismissed(true);
  };
  /** 从菜单重新唤起：回到当前没做完的那一步，而不是从头再问一次。 */
  const reopen = (): void => {
    closed.current = false;
    setDismissed(false);
  };
  const advance = (): void => {
    dismiss();
    onContinue();
  };

  /** Step 1 的 [继续]：本地/远端都只是进入下一步，真正的写入在各自的步骤里。 */
  const acknowledgeDeploy = (): void => {
    setStarted(true);
    setDeployAcked(true);
    setCompletionError(null);
    if (pendingAny) return;
    if (mode === 'remote') {
      setRemoteStage('model');
      return;
    }
    // 本地已经没有任何待补标记：这是一条配置完整的连接，不再假装还有步骤。
    if (mode === 'local') advance();
  };

  const completeModel = async (proof?: ModelSetupProof): Promise<boolean> => {
    if (closed.current || inFlight.current) return false;
    inFlight.current = true;
    setCompleting(true);
    setCompletionError(null);
    try {
      // 远端收口不接受 commandId（Main 会判 invalid-input）：模型证明只属于本地步骤。
      const result = await companion.completeAgentSetup(mode === 'local' ? proof : undefined);
      if (closed.current) return false;
      const expected = mode === 'local' ? 'local' : 'remote';
      if (result.ok && result.value.mode === expected) {
        if (mode === 'remote') setRemoteStage('workspace');
        else setSessionStage('workspace');
        return true;
      }
      setCompletionError(
        PET_COPY.firstRunCompletionFailed + (result.ok ? '' : (errorText(result.error) ?? '')),
      );
      return false;
    } finally {
      inFlight.current = false;
      setCompleting(false);
    }
  };

  /** Step 3 收口：本地由 Main 核验工作区确实已绑定；远端只确认连接仍匹配。 */
  const completeWorkspace = async (expectedWorkspaceRoot?: string): Promise<boolean> => {
    if (closed.current || inFlight.current) return false;
    if (mode === 'remote') {
      const done = await completeModel();
      if (done) advance();
      return done;
    }
    if (liveLocal === null) {
      setCompletionError(PET_COPY.firstRunWorkspaceMissing);
      return false;
    }
    inFlight.current = true;
    setCompleting(true);
    setCompletionError(null);
    try {
      if (!(await deployment.completeLocalWorkspaceSetup(liveLocal, expectedWorkspaceRoot))) {
        setCompletionError(deployment.completionError ?? PET_COPY.firstRunCompletionFailed);
        return false;
      }
      if (closed.current) return false;
      setSessionStage('voice');
      return true;
    } finally {
      inFlight.current = false;
      setCompleting(false);
    }
  };

  // 语音步骤的收尾：用进入这一步时捕获的本地连接，语音保存已在此之前完成。
  const completeVoice = async (): Promise<boolean> => {
    if (closed.current || inFlight.current || liveLocal === null) return false;
    inFlight.current = true;
    setCompleting(true);
    setCompletionError(null);
    try {
      const result = await companion.completeLocalVoiceSetup(liveLocal);
      if (closed.current) return false;
      if (
        result.ok &&
        result.value.mode === 'local' &&
        result.value.pendingLocalVoice !== true &&
        result.value.pendingLocalWorkspace !== true
      ) {
        advance();
        return true;
      }
      setCompletionError(
        PET_COPY.firstRunVoiceCompletionFailed + (result.ok ? '' : (errorText(result.error) ?? '')),
      );
      return false;
    } finally {
      inFlight.current = false;
      setCompleting(false);
    }
  };

  // 还没答部署方式时也要问：否则桌宠会停在「没有 Agent」的默认状态里。
  const unfinished = pendingAny || needsDeploymentChoice(deployment);
  const active = started || unfinished;
  // 没有可用连接时，四个步骤都退回 Step 1 的进度/失败提示：先连上再谈下一步。
  const connected = mode === 'remote' ? remoteLive : liveLocal !== null;
  const persisted = firstRunStage({
    mode,
    pendingLocalModel: deployment.pendingLocalModel,
    pendingLocalWorkspace: deployment.pendingLocalWorkspace,
    pendingLocalVoice: deployment.pendingLocalVoice,
    pendingRemoteModel: deployment.pendingRemoteModel,
    pendingRemoteWorkspace: deployment.pendingRemoteWorkspace,
  });
  const localStage =
    sessionStage === 'voice' ? 'voice' : sessionStage === 'workspace' ? 'workspace' : persisted;
  // 远端重启后回到持久化记下的那一步；本次会话刚点过 [继续] 时以内存阶段为准。
  const remotePersisted =
    persisted === 'workspace' ? 'workspace' : persisted === 'model' ? 'model' : null;
  // 重启恢复的待补标记等同于已经走过 Step 1：不必再点一次 [继续]。
  // 本次会话刚选完的部署方式则仍要给用户看一眼连接结果。
  const acknowledged = deployAcked || (!started && pendingAny);
  const stage: FirstRunStage =
    !connected || !acknowledged
      ? 'deploy'
      : mode === 'remote'
        ? (remoteStage ?? remotePersisted ?? 'model')
        : localStage;

  if (dismissed || !active) return { prompt: null, resumable: dismissed && unfinished, reopen };

  if (stage === 'model' && (mode === 'local' || mode === 'remote')) {
    return {
      prompt: {
        key: 'first-run:model',
        text: '',
        tone: 'info',
        choices: [],
        error: completionError,
        form: null,
        model: { mode, complete: completeModel, switchRemote: () => void pick('remote') },
        workspace: null,
        voice: null,
        stage,
        label: firstRunStepLabel(stage),
        stepIndex: firstRunStepIndex(stage),
        dismiss,
        dismissible: true,
      },
      resumable: false,
      reopen,
    };
  }

  if (stage === 'workspace' && (mode === 'local' || mode === 'remote')) {
    return {
      prompt: {
        key: 'first-run:workspace',
        text: '',
        tone: 'info',
        choices: [],
        error: completionError ?? deployment.completionError,
        form: null,
        model: null,
        workspace: { mode, complete: completeWorkspace },
        voice: null,
        stage,
        label: firstRunStepLabel(stage),
        stepIndex: firstRunStepIndex(stage),
        dismiss,
        dismissible: true,
      },
      resumable: false,
      reopen,
    };
  }

  if (stage === 'voice' && mode === 'local' && liveLocal !== null) {
    return {
      prompt: {
        key: 'first-run:voice',
        text: PET_COPY.firstRunVoiceAsk,
        tone: 'info',
        choices: [],
        error: completionError,
        form: null,
        model: null,
        workspace: null,
        voice: { onContinue: completeVoice, onSkip: completeVoice },
        stage,
        label: firstRunStepLabel(stage),
        stepIndex: firstRunStepIndex(stage),
        dismiss,
        dismissible: true,
      },
      resumable: false,
      reopen,
    };
  }

  return {
    prompt: {
      key: view.key,
      text: view.text,
      tone: view.tone,
      choices: view.choices.map(({ action, label, hint, recommended, busy, disabled }) => ({
        key: action,
        label,
        ...(hint === undefined ? {} : { hint }),
        ...(recommended === undefined ? {} : { recommended }),
        busy: busy === true || completing,
        disabled: disabled === true || completing,
        onActivate: () => {
          if (closed.current || inFlight.current || disabled) return;
          if (action !== 'continue') void pick(action);
          else acknowledgeDeploy();
        },
      })),
      error: view.error ?? completionError,
      form:
        view.form && draft !== null
          ? {
              baseUrl: draft.baseUrl,
              token: addressConflict ? '' : token,
              missingAddress,
              missingToken,
              busy: view.form.busy || waitingForSnapshot,
              error: view.form.error,
              readLatestAddress:
                addressConflict && state !== null
                  ? () => {
                      if (closed.current || inFlight.current || view.form?.busy) return;
                      setDraft({
                        baseUrl: state.baseUrl,
                        revision: state.configRevision,
                        receipt: null,
                        error: null,
                      });
                      setToken('');
                      setMissingAddress(false);
                      setMissingToken(false);
                    }
                  : null,
              setBaseUrl: (value) => {
                if (inFlight.current) return;
                setDraft({ ...draft, baseUrl: value, receipt: null, error: null });
                setToken('');
                setMissingAddress(false);
                setMissingToken(false);
              },
              setToken: (value) => {
                if (inFlight.current || addressConflict) return;
                setToken(value);
                setMissingToken(false);
              },
              submit: () => void submit(),
            }
          : null,
      model: null,
      workspace: null,
      voice: null,
      stage: 'deploy',
      label: firstRunStepLabel('deploy'),
      stepIndex: 1,
      dismiss,
      dismissible: firstRunDismissible(step),
    },
    resumable: false,
    reopen,
  };
}
