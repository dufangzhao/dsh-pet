import type { AgentPermissionPolicyView } from '@pet/contracts';
import { useEffect, useState } from 'react';

import { errorText } from '../shared/companion-state.js';
import type { CompanionAgentView } from '../shared/use-companion.js';
import { PetSpeechLine } from './PetSpeechLine.js';
import { PET_COPY } from './copy.js';
import { OnboardingIcon } from './OnboardingIcon.js';
import { basenameOf } from './first-run.js';

export interface FirstRunWorkspaceStepProps {
  readonly companion: CompanionAgentView;
  readonly mode: 'local' | 'remote';
  readonly policy: AgentPermissionPolicyView | null;
  readonly defaultWorkspacePath: string | null;
  /** Step 3 收口；本地核验工作区确实已绑定，远端只确认连接。 */
  readonly complete: (expectedWorkspaceRoot?: string) => Promise<boolean>;
  readonly onGeometryChange?: () => void;
  /** 逐字揭示：与气泡正文同一套时钟，默认关闭以便同步单测。 */
  readonly reveal?: boolean;
  readonly speed?: number;
  readonly reducedMotion?: boolean;
}

/** 保存回执的临时预览：只认 revision 还没被服务端快照追上的那一份。 */
export interface WorkspacePreview {
  readonly path: string;
  readonly revision: number;
}

/**
 * 确认要展示/提交的工作区路径。
 *
 * 本地预览只用来追上保存回执到达前的那一小段；一旦服务端快照的 revision 追平，
 * 就以真实投影为准——设置台在别处改了路径时，气泡必须显示新的那条并要求重新确认。
 */
export function confirmedWorkspacePath(
  preview: WorkspacePreview | null,
  policy: AgentPermissionPolicyView | null,
): string | null {
  const revision = policy?.revision ?? null;
  if (preview !== null && (revision === null || preview.revision > revision)) return preview.path;
  return policy?.workspaceRoot ?? null;
}

const FOLDER_ICON = (
  <svg
    aria-hidden="true"
    focusable="false"
    viewBox="0 0 16 16"
    width="14"
    height="14"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M2 5.5A1.5 1.5 0 0 1 3.5 4h2.2l1.4 1.6h5.4A1.5 1.5 0 0 1 14 7.1v4.4A1.5 1.5 0 0 1 12.5 13h-9A1.5 1.5 0 0 1 2 11.5Z" />
  </svg>
);

const CHECK_ICON = (
  <svg
    className="pet-status-strip__check"
    aria-hidden="true"
    focusable="false"
    viewBox="0 0 16 16"
    width="16"
    height="16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="m3 8 3 3 7-7" />
  </svg>
);

/**
 * Step 3 工作区：本机选文件夹或使用默认目录；远端只读告知，绝不把本机路径伪装成远端工作区。
 *
 * 已确认的路径永远以服务端最新投影为准：本地 `picked` 只是保存回执到达前的临时预览，
 * 一旦快照的 revision 追上来，或路径在别处（设置台）被改掉，就重新要求用户确认真实路径。
 */
export function FirstRunWorkspaceStep({
  companion,
  mode,
  policy,
  defaultWorkspacePath,
  complete,
  onGeometryChange,
  reveal = false,
  speed = 100,
  reducedMotion = false,
}: FirstRunWorkspaceStepProps): React.JSX.Element {
  const [picked, setPicked] = useState<WorkspacePreview | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [softNote, setSoftNote] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const revision = policy?.revision ?? null;
  const snapshotPath = policy?.workspaceRoot ?? null;
  const currentPath = confirmedWorkspacePath(picked, policy);
  const confirmed = mode === 'remote' || (currentPath !== null && !editing);

  useEffect(() => {
    onGeometryChange?.();
  }, [confirmed, editing, softNote, failure, currentPath, onGeometryChange]);

  useEffect(() => {
    // 外部（设置台/另一条引导）把工作区改成另一个路径：旧确认态作废，要求对新路径再点一次。
    if (
      picked !== null &&
      revision !== null &&
      revision >= picked.revision &&
      snapshotPath !== picked.path
    ) {
      setPicked(null);
      setEditing(false);
      setSoftNote(PET_COPY.firstRunWorkspaceMoved);
    }
  }, [picked, revision, snapshotPath]);

  const pick = (): void => {
    if (busy) return;
    if (revision === null) {
      setFailure(PET_COPY.firstRunWorkspaceMissing);
      return;
    }
    setBusy(true);
    setFailure(null);
    setSoftNote(null);
    void companion
      .pickWorkspaceDirectory({ expectedRevision: revision })
      .then((result) => {
        if (!result.ok) {
          setFailure(errorText(result.error) ?? PET_COPY.firstRunWorkspaceMissing);
          return;
        }
        // 用户点了系统对话框的取消：不是错误，留在这一步。
        if (result.value === null) {
          setSoftNote(PET_COPY.firstRunWorkspaceCancelled);
          return;
        }
        if (result.value.workspaceRoot === null) {
          setFailure(PET_COPY.firstRunWorkspaceMissing);
          return;
        }
        setPicked({ path: result.value.workspaceRoot, revision: result.value.revision });
        setEditing(false);
      })
      .finally(() => setBusy(false));
  };

  const useDefault = (): void => {
    if (busy) return;
    if (revision === null) {
      setFailure(PET_COPY.firstRunWorkspaceMissing);
      return;
    }
    setBusy(true);
    setFailure(null);
    setSoftNote(null);
    void companion
      .useDefaultWorkspace(revision)
      .then((result) => {
        if (!result.ok) {
          setFailure(errorText(result.error) ?? PET_COPY.firstRunWorkspaceMissing);
          return;
        }
        if (result.value.workspaceRoot === null) {
          setFailure(PET_COPY.firstRunWorkspaceMissing);
          return;
        }
        setPicked({ path: result.value.workspaceRoot, revision: result.value.revision });
        setEditing(false);
      })
      .finally(() => setBusy(false));
  };

  const finish = (): void => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    void complete(currentPath ?? undefined).finally(() => setBusy(false));
  };

  const speech = (text: string): React.JSX.Element => (
    <PetSpeechLine text={text} reveal={reveal && !reducedMotion} speed={speed} />
  );

  const softNoteNode =
    softNote !== null ? (
      <p className="pet-onboard__note" role="status">
        {softNote}
      </p>
    ) : null;

  const failureNode =
    failure !== null ? (
      <p
        className="pet-status-strip"
        role="alert"
        data-tone="error"
        data-testid="first-run-workspace-error"
      >
        {failure}
      </p>
    ) : null;

  if (mode === 'remote') {
    return (
      <section
        className="pet-first-run-workspace"
        data-testid="first-run-workspace"
        data-pet-surface
      >
        {speech(
          PET_COPY.firstRunWorkspaceRemoteManaged(
            currentPath === null ? null : basenameOf(currentPath),
          ),
        )}
        {currentPath !== null ? (
          <div className="pet-path-well" data-tone="muted">
            <span className="pet-path-well__head">
              <span className="pet-path-well__icon">{FOLDER_ICON}</span>
              <span className="pet-path-well__name">{basenameOf(currentPath)}</span>
            </span>
            <code className="pet-path-well__path" title={currentPath}>
              {currentPath}
            </code>
          </div>
        ) : null}
        {softNoteNode}
        {failureNode}
        <div className="pet-onboard__action-row">
          <button
            type="button"
            className="pet-btn pet-btn--primary pet-onboard__submit"
            data-testid="first-run-workspace-continue"
            aria-busy={busy}
            disabled={busy}
            onClick={finish}
          >
            {PET_COPY.firstRunWorkspaceRemoteFinish}
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="pet-first-run-workspace" data-testid="first-run-workspace" data-pet-surface>
      {confirmed ? (
        <>
          {speech(PET_COPY.firstRunWorkspaceConfirmed)}
          <div className="pet-path-well" data-tone="ok">
            <span className="pet-path-well__head">
              {CHECK_ICON}
              <strong className="pet-path-well__name">
                {currentPath === null ? '' : basenameOf(currentPath)}
              </strong>
              <span className="pet-path-well__pill">工作区协作</span>
            </span>
            <code
              className="pet-path-well__path"
              data-testid="first-run-workspace-preview"
              title={currentPath ?? ''}
            >
              {currentPath ?? ''}
            </code>
          </div>
          <div className="pet-onboard__action-row">
            <button
              type="button"
              className="pet-btn pet-btn--secondary"
              data-testid="first-run-workspace-repick"
              disabled={busy}
              onClick={() => {
                setEditing(true);
                setSoftNote(null);
              }}
            >
              <OnboardingIcon name="repick" size={14} />
              {PET_COPY.firstRunWorkspaceRepick}
            </button>
            <button
              type="button"
              className="pet-btn pet-btn--primary"
              data-testid="first-run-workspace-continue"
              aria-busy={busy}
              disabled={busy}
              onClick={finish}
            >
              {PET_COPY.firstRunWorkspaceContinue}
            </button>
          </div>
        </>
      ) : (
        <>
          {speech(PET_COPY.firstRunWorkspaceIntro)}
          {defaultWorkspacePath !== null ? (
            <div
              className="pet-path-well"
              title={defaultWorkspacePath}
              data-testid="first-run-workspace-default-hint"
            >
              <span className="pet-path-well__head">
                <span className="pet-path-well__icon">{FOLDER_ICON}</span>
                <span className="pet-path-well__name">
                  {PET_COPY.firstRunWorkspaceDefaultLabel}
                </span>
              </span>
              <code className="pet-path-well__path">{defaultWorkspacePath}</code>
            </div>
          ) : null}
          <div className="pet-onboard__action-row">
            <button
              type="button"
              className="pet-bubble__choice pet-btn pet-btn--primary"
              data-testid="first-run-workspace-pick"
              disabled={busy}
              onClick={pick}
            >
              {FOLDER_ICON}
              {PET_COPY.firstRunWorkspacePick}
            </button>
            <button
              type="button"
              className="pet-bubble__choice pet-btn pet-btn--secondary"
              data-testid="first-run-workspace-default"
              disabled={busy}
              onClick={useDefault}
            >
              {PET_COPY.firstRunWorkspaceDefault}
            </button>
          </div>
        </>
      )}
      {softNoteNode}
      {failureNode}
    </section>
  );
}
