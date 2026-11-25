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
  /** The option being saved right now. */
  readonly saving: DeploymentTarget | null;
  readonly error: string | null;
  /** Saves the choice; Main starts the local Agent itself when it is `local`. */
  readonly choose: (mode: DeploymentTarget) => Promise<boolean>;
}

export const DEPLOYMENT_READ_FAILED = '没能读取 Agent 部署方式。';
export const DEPLOYMENT_SAVE_FAILED = '没能保存你的选择，请再试一次。';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Main answers `Result<DeploymentChoice>`. Nothing checks it on the way over IPC, so anything
 * else, a bare mode included, counts as unreadable.
 */
export function readDeploymentMode(raw: unknown): DeploymentMode | null {
  const choice = isRecord(raw) && raw['ok'] === true ? raw['value'] : null;
  const mode = isRecord(choice) ? choice['mode'] : null;
  return mode === 'unset' || mode === 'local' || mode === 'remote' ? mode : null;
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
  const [mode, setMode] = useState<DeploymentMode | null>(null);
  const [loading, setLoading] = useState(() => bridge !== null);
  const [saving, setSaving] = useState<DeploymentTarget | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const alive = useRef(false);
  // Every read and save takes a ticket, so a slow, older read never overwrites a newer answer.
  const ticket = useRef(0);

  const reload = useCallback(async (): Promise<void> => {
    if (!bridge) return;
    const mine = ++ticket.current;
    let next: DeploymentMode | null = null;
    try {
      next = readDeploymentMode(await bridge.getDeploymentChoice());
    } catch {
      // A rejected read is reported like an unreadable answer below.
    }
    if (!alive.current || mine !== ticket.current) return;
    if (next) setMode(next);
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
      let saved: boolean;
      try {
        saved = readDeploymentMode(await bridge.setDeploymentChoice(next)) !== null;
      } catch {
        saved = false;
      }
      if (!alive.current) return saved;
      setSaving(null);
      if (!saved) setSaveError(DEPLOYMENT_SAVE_FAILED);
      // A change event that arrived meanwhile started a newer read; let that one decide.
      if (mine !== ticket.current) return saved;
      if (saved) {
        setMode(next);
        setLoading(false);
      } else {
        // Our ticket may have discarded an in-flight read; read again so `mode` and `loading` settle.
        void reload();
      }
      return saved;
    },
    [bridge, reload],
  );

  return {
    available: bridge !== null,
    loading,
    mode,
    saving,
    error: saveError ?? readError,
    choose,
  };
}
