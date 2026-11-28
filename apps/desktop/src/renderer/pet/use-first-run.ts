import { useEffect, useRef, useState } from 'react';

import { parseWebAddress } from '../../web-address.js';
import { endpointMoved, errorText } from '../shared/companion-state.js';
import { isLiveLocalAgent, type MagpieModelProof } from '../shared/magpie-model.js';
import type { CompanionView } from '../shared/use-companion.js';
import {
  needsDeploymentChoice,
  type DeploymentChoiceView,
  type DeploymentTarget,
} from '../shared/use-deployment-choice.js';
import { PET_COPY } from './copy.js';
import {
  firstRunDismissible,
  firstRunView,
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
  readonly model: {
    readonly connectionId: string;
    readonly complete: (proof: MagpieModelProof) => Promise<boolean>;
    readonly switchRemote: () => void;
  } | null;
  readonly voice: {
    readonly onContinue: () => Promise<boolean>;
    readonly onSkip: () => Promise<boolean>;
  } | null;
  readonly dismiss: () => void;
  /** False on the deployment question: closing it would leave the user without an Agent. */
  readonly dismissible: boolean;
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
}): FirstRunPrompt | null {
  const [started, setStarted] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const closed = useRef(false);
  const [choiceFrom, setChoiceFrom] = useState<FirstRunStep | null>(null);
  const [draft, setDraft] = useState<RemoteDraft | null>(null);
  const [token, setToken] = useState('');
  const [missingAddress, setMissingAddress] = useState(false);
  const [missingToken, setMissingToken] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [modelConnection, setModelConnection] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);
  const [completionError, setCompletionError] = useState<string | null>(null);
  // Choice writes and connection submits also exclude each other before React commits busy UI.
  const inFlight = useRef(false);

  const state = companion.state;
  const mode = deployment.mode;
  const liveLocal = isLiveLocalAgent(state) ? (state?.connectionId ?? null) : null;
  // 模型步骤的完成标记只属于提交它的那条连接，换绑定后旧连接不能替新连接推进引导。
  const bound = modelConnection === liveLocal ? modelConnection : null;
  const pendingModel = deployment.pendingLocalModel || bound !== null;
  // 重启后内存里的模型连接已经不在了，但待补的语音步骤仍然欠着。
  const owedVoice = deployment.pendingLocalVoice || bound !== null;
  const step =
    choiceFrom ??
    ((started || pendingModel || owedVoice) && (mode === 'local' || mode === 'remote')
      ? mode === 'local'
        ? deployment.pendingLocalModel
          ? 'local'
          : 'voice'
        : 'remote'
      : 'ask');

  useEffect(() => {
    if (!started || dismissed || mode !== 'remote') {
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
  }, [dismissed, mode, started, state]);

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
      if (await deployment.choose(target)) setModelConnection(null);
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
  const advance = (): void => {
    dismiss();
    onContinue();
  };

  const complete = async (proof?: MagpieModelProof): Promise<boolean> => {
    if (closed.current || inFlight.current) return false;
    inFlight.current = true;
    setCompleting(true);
    setCompletionError(null);
    try {
      const result = await companion.completeAgentSetup(proof);
      if (closed.current) return false;
      if (
        result.ok &&
        result.value.mode === (proof ? 'local' : 'remote') &&
        result.value.pendingLocalModel !== true
      ) {
        if (proof && liveLocal !== null) {
          setModelConnection(liveLocal);
          return true;
        }
        advance();
        return true;
      }
      if (!proof)
        setCompletionError(
          PET_COPY.firstRunCompletionFailed + (result.ok ? '' : (errorText(result.error) ?? '')),
        );
      return false;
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
        result.value.pendingLocalModel !== true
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

  if (dismissed || (!started && !pendingModel && !owedVoice && !needsDeploymentChoice(deployment)))
    return null;

  // 重开时内存里的模型连接已经丢了，此时待补的语音步骤就认当前的本地连接。
  if (step === 'voice' && deployment.saving === null && liveLocal !== null) {
    return {
      key: 'first-run:voice',
      text: PET_COPY.firstRunVoiceAsk,
      tone: 'info',
      choices: [],
      error: completionError,
      form: null,
      model: null,
      voice: { onContinue: completeVoice, onSkip: completeVoice },
      dismiss,
      dismissible: true,
    };
  }

  if (
    step === 'local' &&
    mode === 'local' &&
    deployment.saving === null &&
    liveLocal !== null &&
    bound !== null
  ) {
    return {
      key: 'first-run:model',
      text: PET_COPY.firstRunModel,
      tone: 'info',
      choices: [],
      error: deployment.error,
      form: null,
      model: { connectionId: liveLocal, complete, switchRemote: () => void pick('remote') },
      voice: null,
      dismiss,
      dismissible: true,
    };
  }

  return {
    key: view.key,
    text: view.text,
    tone: view.tone,
    choices: view.choices.map(({ action, label, busy, disabled }) => ({
      key: action,
      label,
      busy: busy === true || completing,
      disabled: disabled === true || completing,
      onActivate: () => {
        if (closed.current || inFlight.current || disabled) return;
        if (action !== 'continue') void pick(action);
        else if (step === 'remote') void complete();
        else if (pendingModel && liveLocal !== null) {
          setStarted(true);
          setModelConnection(liveLocal);
        } else if (!pendingModel) advance();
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
    voice: null,
    dismiss,
    dismissible: firstRunDismissible(step),
  };
}
