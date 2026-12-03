import type { DeploymentMode, DesktopCompanionBridge } from '@pet/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';

export type { DeploymentMode };
export type DeploymentTarget = Exclude<DeploymentMode, 'unset'>;

export interface DeploymentChoiceView {
  /** False without the companion bridge: nothing can be read or saved, so the pet never asks. */
  readonly available: boolean;
  readonly loading: boolean;
  /** Last answer from Main; null until there is one. */
  readonly mode: DeploymentMode | null;
  readonly pendingLocalModel: boolean;
  /** 模型已收口、工作区还欠着：重启后直接回到 Step 3。 */
  readonly pendingLocalWorkspace: boolean;
  /** The local Agent still owes its voice step: set when the model is proven, cleared by finishing voice. */
  readonly pendingLocalVoice: boolean;
  /** 远端连接已建立、模型步骤还欠着：重启后直接回到 Step 2。 */
  readonly pendingRemoteModel: boolean;
  /** 远端模型已收口、工作区确认还欠着：重启后直接回到 Step 3。 */
  readonly pendingRemoteWorkspace: boolean;
  /** The option being saved right now. */
  readonly saving: DeploymentTarget | null;
  readonly error: string | null;
  /** Step 3 收尾进行中。 */
  readonly completing: boolean;
  /** Step 3 收尾失败的真实原因；不冒充保存成功。 */
  readonly completionError: string | null;
  /** Saves the choice; Main starts the local Agent itself when it is `local`. */
  readonly choose: (mode: DeploymentTarget) => Promise<boolean>;
  /** Step 3 收口：绑定好工作区之后清掉待补标记。 */
  readonly completeLocalWorkspaceSetup: (
    connectionId: string,
    expectedWorkspaceRoot?: string,
  ) => Promise<boolean>;
}

export const DEPLOYMENT_READ_FAILED = '没能读取 Agent 部署方式。';
export const DEPLOYMENT_SAVE_FAILED = '没能保存你的选择，请再试一次。';
export const DEPLOYMENT_COMPLETE_FAILED = '没能完成工作区步骤，请确认连接后再试。';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Main answers `Result<DeploymentChoice>`. Nothing checks it on the way over IPC, so anything
 * else, a bare mode included, counts as unreadable.
 */
export function readDeploymentChoice(
  raw: unknown,
): Pick<
  DeploymentChoiceView,
  | 'mode'
  | 'pendingLocalModel'
  | 'pendingLocalWorkspace'
  | 'pendingLocalVoice'
  | 'pendingRemoteModel'
  | 'pendingRemoteWorkspace'
> | null {
  const choice = isRecord(raw) && raw['ok'] === true ? raw['value'] : null;
  if (!isRecord(choice)) return null;
  const mode = choice['mode'];
  if (mode !== 'unset' && mode !== 'local' && mode !== 'remote') return null;
  const local = mode === 'local';
  const remote = mode === 'remote';
  return {
    mode,
    pendingLocalModel: local && choice['pendingLocalModel'] === true,
    pendingLocalWorkspace: local && choice['pendingLocalWorkspace'] === true,
    pendingLocalVoice: local && choice['pendingLocalVoice'] === true,
    pendingRemoteModel: remote && choice['pendingRemoteModel'] === true,
    pendingRemoteWorkspace: remote && choice['pendingRemoteWorkspace'] === true,
  };
}

/** True only once Main has said the user still has to pick a deployment. */
export function needsDeploymentChoice(
  view: Pick<DeploymentChoiceView, 'available' | 'loading' | 'mode'>,
): boolean {
  return view.available && !view.loading && view.mode === 'unset';
}

function readBridge(): DesktopCompanionBridge | null {
  return typeof window === 'undefined' ? null : (window.petCompanion ?? null);
}

export function useDeploymentChoice(): DeploymentChoiceView {
  const [bridge] = useState(readBridge);
  const [choice, setChoice] = useState<ReturnType<typeof readDeploymentChoice>>(null);
  const [loading, setLoading] = useState(() => bridge !== null);
  const [saving, setSaving] = useState<DeploymentTarget | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);
  const [completionError, setCompletionError] = useState<string | null>(null);
  const alive = useRef(false);
  // Every read and save takes a ticket, so a slow, older read never overwrites a newer answer.
  const ticket = useRef(0);

  const reload = useCallback(async (): Promise<void> => {
    if (!bridge) return;
    const mine = ++ticket.current;
    let next: ReturnType<typeof readDeploymentChoice> = null;
    try {
      next = readDeploymentChoice(await bridge.getDeploymentChoice());
    } catch {
      // A rejected read is reported like an unreadable answer below.
    }
    if (!alive.current || mine !== ticket.current) return;
    if (next) setChoice(next);
    setReadError(next ? null : DEPLOYMENT_READ_FAILED);
    setLoading(false);
  }, [bridge]);

  useEffect(() => {
    alive.current = true;
    void reload();
    // The other window can save a choice too; follow it rather than keep a stale one.
    const unsubscribe = bridge?.onDeploymentChoiceChanged(() => void reload());
    return () => {
      alive.current = false;
      unsubscribe?.();
    };
  }, [bridge, reload]);

  const choose = useCallback(
    async (next: DeploymentTarget): Promise<boolean> => {
      if (!bridge) return false;
      setSaveError(null);
      const mine = ++ticket.current;
      setSaving(next);
      let received: ReturnType<typeof readDeploymentChoice> = null;
      try {
        received = readDeploymentChoice(await bridge.setDeploymentChoice(next));
      } catch {
        // The save failure below keeps the last readable choice.
      }
      const saved = received?.mode === next;
      if (!alive.current) return saved;
      if (saved && mine === ticket.current) {
        setChoice(received);
        setLoading(false);
      } else {
        // Keep the controls busy until a read settles the choice after a refusal or change event.
        await reload();
      }
      if (alive.current) {
        setSaving(null);
        if (!saved) setSaveError(DEPLOYMENT_SAVE_FAILED);
      }
      return saved;
    },
    [bridge, reload],
  );

  /**
   * Step 3 收口。目标连接由调用方捕获，Main 再按它核验工作区确实已绑定；
   * `pendingLocalWorkspace` 只有真的清掉才算成功。
   */
  const completeLocalWorkspaceSetup = useCallback(
    async (connectionId: string, expectedWorkspaceRoot?: string): Promise<boolean> => {
      const complete = bridge?.completeLocalWorkspaceSetup;
      if (bridge === null || bridge === undefined || complete === undefined) {
        setCompletionError(DEPLOYMENT_COMPLETE_FAILED);
        return false;
      }
      setCompletionError(null);
      setCompleting(true);
      const mine = ++ticket.current;
      let received: ReturnType<typeof readDeploymentChoice> = null;
      try {
        received = readDeploymentChoice(
          await complete({
            connectionId,
            ...(expectedWorkspaceRoot === undefined ? {} : { expectedWorkspaceRoot }),
          }),
        );
      } catch {
        // Fall through to the honest failure below.
      }
      const saved =
        received !== null && received.mode === 'local' && received.pendingLocalWorkspace === false;
      if (!alive.current) return saved;
      if (saved && mine === ticket.current) setChoice(received);
      else await reload();
      if (alive.current) {
        setCompleting(false);
        if (!saved) setCompletionError(DEPLOYMENT_COMPLETE_FAILED);
      }
      return saved;
    },
    [bridge, reload],
  );

  return {
    available: bridge !== null,
    loading,
    mode: choice?.mode ?? null,
    pendingLocalModel: choice?.pendingLocalModel ?? false,
    pendingLocalWorkspace: choice?.pendingLocalWorkspace ?? false,
    pendingLocalVoice: choice?.pendingLocalVoice ?? false,
    pendingRemoteModel: choice?.pendingRemoteModel ?? false,
    pendingRemoteWorkspace: choice?.pendingRemoteWorkspace ?? false,
    saving,
    error: saveError ?? readError,
    completing,
    completionError,
    choose,
    completeLocalWorkspaceSetup,
  };
}
