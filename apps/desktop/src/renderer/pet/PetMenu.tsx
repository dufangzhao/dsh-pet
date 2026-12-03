import type {
  AgentPermissionPolicyView,
  AgentPermissionPreset,
  AgentPermissionPresetOrCustom,
} from '@pet/contracts';
import { useEffect, useId, useState } from 'react';

import { agentPresetViews } from '../shared/agent-labels.js';
import { PET_COPY } from './copy.js';
import { PetQuickIcon, petQuickActions, type PetQuickActionProps } from './pet-quick-actions.js';

export interface PetMenuWorkspace {
  /** 目录名；未设置时为 null。 */
  readonly name: string | null;
  /** 完整路径；远端模式为服务端路径，具体值由服务端给。 */
  readonly path: string | null;
  /** 不能换目录时的说明（远端/断线）；有值就禁用按钮。 */
  readonly disabledReason?: string | null;
  /** 图标按钮的动作名：默认「更换工作区目录」，远端是「查看远端工作区设置」。 */
  readonly actionLabel?: string;
  readonly changing?: boolean;
}

export interface PetMenuPreset {
  /** 当前生效的预设；只读安全与自定义也如实给，面板里仍只有三档可选。 */
  readonly preset: AgentPermissionPresetOrCustom;
  readonly risky: boolean;
  readonly connectionId: string | null;
  readonly agentId: string;
  readonly epoch: string;
  readonly targetKey: string;
  readonly revision: number;
  readonly networkPolicy: AgentPermissionPolicyView['networkPolicy'];
  readonly disabledReason?: string | null;
  readonly busy?: boolean;
}

interface PresetBaseline {
  readonly expectedConnectionId: string | null;
  readonly expectedAgentId: string;
  readonly expectedEpoch: string;
  readonly targetKey: string;
  readonly expectedRevision: number;
  readonly policy: Pick<AgentPermissionPolicyView, 'revision' | 'networkPolicy'>;
}

export interface PetMenuProps extends PetQuickActionProps {
  name: string | null;
  /** 服务连接的一句话事实；没有连接时说明为什么。 */
  connectionLabel?: string | null;
  quickActions?: readonly string[];
  /** 停止这次回应：只打断当前前台生成，不取消任何已受理的后台任务。 */
  canStop?: boolean;
  stopping?: boolean;
  onStop?(): void;
  /** 停止朗读：只停本机音频，不影响生成、后台任务或语音输入。 */
  canStopSpeech?: boolean;
  stoppingSpeech?: boolean;
  onStopSpeech?(): void;
  quitDisabled: boolean;
  onQuit(): void;
  onClose?(): void;
  /** 有未完成的首次配置被收起：菜单据此把它重新唤回气泡。 */
  onResumeFirstRun?: (() => void) | undefined;
  /** 工作区与权限同一行：只读投影，动作由父级执行。 */
  workspace?: PetMenuWorkspace | null;
  preset?: PetMenuPreset | null;
  onChangeWorkspace?(): void;
  onSelectPreset?(
    preset: AgentPermissionPreset,
    selection: PresetBaseline & { readonly confirmFullAccess?: boolean },
  ): Promise<{ ok: true } | { ok: false; error: string }>;
}

type MenuIconName = 'settings' | 'power';

/** Independently drawn menu glyphs share one stroke and viewBox. */
function MenuIcon({ name }: { name: MenuIconName }): React.JSX.Element {
  const glyphs: Record<MenuIconName, React.ReactNode> = {
    settings: (
      <>
        <path d="m10 3-1 3-3 1-2-1-2 3 2 2v3l-2 2 2 3 3-1 2 1 1 3h4l1-3 2-1 3 1 2-3-2-2v-3l2-2-2-3-2 1-3-1-1-3Z" />
        <circle cx="12" cy="12" r="3" />
      </>
    ),
    power: (
      <>
        <path d="M12 3v8m-5-6a8 8 0 1 0 10 0" />
      </>
    ),
  };
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {glyphs[name]}
    </svg>
  );
}

function FolderGlyph(): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2.5h8.5A1.5 1.5 0 0 1 21 10v7.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5Z" />
    </svg>
  );
}

function ShieldGlyph(): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M12 3.5 19 6v5.5c0 4.2-2.9 7.4-7 9-4.1-1.6-7-4.8-7-9V6Z" />
    </svg>
  );
}

/** 同一行只放得下一枚短标签：三档预设用共享短名，只读与自定义如实说。 */
function presetShortLabel(preset: AgentPermissionPresetOrCustom): string {
  if (preset === 'safe-readonly') return '只读安全';
  if (preset === 'custom') return '自定义';
  return agentPresetViews().find((view) => view.id === preset)?.shortLabel ?? '自定义';
}

/** 头像：既说明这是哪一只桌宠，也是「更多操作」的折叠入口。 */
function MenuPortrait(): React.JSX.Element {
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
      <path d="m9 13-2-9 10 6m14 3 2-9-10 6" fill="var(--pet-body-bottom)" />
      <ellipse cx="20" cy="22" rx="15" ry="14" fill="var(--pet-body-bottom)" />
      <ellipse cx="20" cy="23" rx="11" ry="10" fill="var(--pet-face)" />
      <g fill="var(--pet-character-ink)">
        <ellipse cx="16" cy="21" rx="1.5" ry="2" />
        <ellipse cx="24" cy="21" rx="1.5" ry="2" />
      </g>
      <path
        d="M17 28q3 3 6 0"
        fill="none"
        stroke="var(--pet-character-ink)"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** All toggle state is projected by the parent; this menu never saves its own preferences. */
export function PetMenu({
  name,
  connectionLabel = null,
  canStop = false,
  stopping = false,
  onStop,
  canStopSpeech = false,
  stoppingSpeech = false,
  onStopSpeech,
  quitDisabled,
  onQuit,
  onClose,
  onResumeFirstRun,
  quickActions = ['chat', 'theme', 'sound'],
  workspace = null,
  preset = null,
  onChangeWorkspace,
  onSelectPreset,
  ...controls
}: PetMenuProps): React.JSX.Element {
  const launcher = typeof window === 'undefined' ? undefined : window.petSettings;
  const [opening, setOpening] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [permissionsOpen, setPermissionsOpen] = useState(false);
  /** 完整权限不是一次点击就能开：先在面板里展开一行确认。 */
  const [confirmation, setConfirmation] = useState<PresetBaseline | null>(null);
  const [presetError, setPresetError] = useState<string | null>(null);
  const moreId = useId();
  const permissionsId = `${moreId}-permissions`;
  const presetDisabled =
    preset?.connectionId == null ||
    preset.disabledReason != null ||
    preset.busy === true ||
    onSelectPreset === undefined;
  const showPermissions = permissionsOpen && !presetDisabled;
  const currentConfirmation =
    showPermissions &&
    confirmation !== null &&
    confirmation.expectedConnectionId === preset?.connectionId &&
    confirmation.targetKey === preset.targetKey &&
    confirmation.expectedRevision === preset.revision
      ? confirmation
      : null;

  useEffect(() => {
    setConfirmation(null);
    if (presetDisabled) setPermissionsOpen(false);
  }, [preset?.connectionId, preset?.targetKey, preset?.revision, presetDisabled]);

  async function openSettings(): Promise<void> {
    if (!launcher || opening) return;
    setOpening(true);
    setSettingsError(null);
    try {
      const result = await launcher.open();
      if (!result.ok) setSettingsError(PET_COPY.settingsFailed);
    } catch {
      setSettingsError(PET_COPY.settingsFailed);
    } finally {
      setOpening(false);
    }
  }

  async function choosePreset(
    next: AgentPermissionPreset,
    selection: PresetBaseline & { readonly confirmFullAccess?: boolean },
  ): Promise<void> {
    if (
      onSelectPreset === undefined ||
      presetDisabled ||
      selection.expectedConnectionId !== preset?.connectionId ||
      selection.targetKey !== preset.targetKey ||
      selection.expectedRevision !== preset.revision
    )
      return;
    setPresetError(null);
    setConfirmation(null);
    const result = await onSelectPreset(next, selection);
    if (result.ok) {
      setPermissionsOpen(false);
    } else {
      setPresetError(result.error);
    }
  }

  const actions = petQuickActions(quickActions, controls);
  const workspaceAction = workspace?.actionLabel ?? '更换工作区目录';
  const workspaceName =
    workspace === null
      ? null
      : (workspace.name ?? (workspace.path === null ? '未设工作区' : '远端工作区'));
  const presetLabel = preset === null ? null : presetShortLabel(preset.preset);
  const closeTopLayer = (): boolean => {
    if (currentConfirmation !== null) {
      setConfirmation(null);
      return true;
    }
    if (showPermissions) {
      setPermissionsOpen(false);
      return true;
    }
    return false;
  };

  return (
    <section
      className="pet-menu"
      data-testid="pet-menu"
      aria-label={PET_COPY.menuLabel}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        // Escape 一次只收一层：确认条 → 权限面板 → 整个菜单。
        if (closeTopLayer()) return;
        onClose?.();
      }}
    >
      <header className="pet-menu__header">
        <button
          type="button"
          className="pet-menu__avatar"
          data-testid="pet-menu-more"
          aria-label="更多桌宠操作"
          title="更多操作"
          aria-expanded={moreOpen}
          aria-controls={moreId}
          onClick={() => setMoreOpen((open) => !open)}
        >
          <span aria-hidden="true" inert>
            <MenuPortrait />
          </span>
          <span className="pet-menu__more-mark" aria-hidden="true">
            ⌄
          </span>
        </button>
        <span className="pet-menu__title">
          {name !== null && name !== '' ? (
            <p className="pet-menu__name" data-testid="pet-name" title={name}>
              {name}
            </p>
          ) : (
            <span className="pet-menu__name" />
          )}
          {connectionLabel === null ? null : (
            <span className="pet-menu__connection" data-testid="pet-menu-connection">
              {connectionLabel}
            </span>
          )}
        </span>
        <div className="pet-menu__header-actions">
          <button
            type="button"
            className="pet-menu__header-button"
            data-testid="pet-settings"
            aria-label={opening ? PET_COPY.settingsOpening : PET_COPY.settings}
            onClick={() => void openSettings()}
            disabled={!launcher || opening}
            aria-busy={opening}
            title={launcher ? PET_COPY.settingsTitle : PET_COPY.settingsUnavailable}
          >
            <MenuIcon name="settings" />
          </button>
          <button
            type="button"
            className="pet-menu__header-button pet-menu__quit"
            data-testid="pet-quit"
            aria-label={PET_COPY.quit}
            onClick={onQuit}
            disabled={quitDisabled}
            title={PET_COPY.quitHint}
          >
            <MenuIcon name="power" />
          </button>
        </div>
      </header>
      {actions.length > 0 ? (
        <div className="pet-menu__grid" role="group" aria-label="桌宠快捷操作">
          {actions.map(({ id, label, icon, run, disabled, pressed, busy, unavailable }) => (
            <button
              key={id}
              type="button"
              className="pet-menu__tile"
              data-testid={`pet-menu-${id}`}
              aria-label={label}
              aria-pressed={pressed}
              aria-busy={busy}
              disabled={!run || disabled}
              data-off={id === 'sound' ? pressed === false : undefined}
              title={(!run || disabled) && !busy ? (unavailable ?? label) : label}
              onClick={run}
            >
              <PetQuickIcon name={icon} />
            </button>
          ))}
        </div>
      ) : null}
      {workspace !== null || preset !== null ? (
        <div className="pet-menu__context">
          <div className="pet-menu__context-row">
            {workspace !== null && workspaceName !== null ? (
              <button
                type="button"
                className="pet-menu__context-item"
                data-testid="pet-menu-workspace"
                aria-label={`${workspaceName}（${workspaceAction}）`}
                aria-busy={workspace.changing === true}
                disabled={
                  onChangeWorkspace === undefined ||
                  workspace.changing === true ||
                  workspace.disabledReason != null
                }
                title={workspace.disabledReason ?? workspace.path ?? workspaceAction}
                onClick={onChangeWorkspace}
              >
                <span className="pet-menu__context-icon" aria-hidden="true">
                  <FolderGlyph />
                </span>
                <span className="pet-menu__context-text" data-testid="pet-menu-workspace-name">
                  {workspaceName}
                </span>
              </button>
            ) : null}
            {preset !== null && presetLabel !== null ? (
              <button
                type="button"
                className="pet-menu__context-item pet-menu__context-item--permissions"
                data-testid="pet-menu-permissions"
                data-risky={preset.risky ? 'true' : 'false'}
                aria-label={`当前权限：${presetLabel}`}
                aria-haspopup="menu"
                aria-expanded={showPermissions}
                aria-controls={showPermissions ? permissionsId : undefined}
                aria-busy={preset.busy === true}
                title={preset.disabledReason ?? `当前权限：${presetLabel}，点击切换`}
                disabled={presetDisabled}
                onClick={() => {
                  setPresetError(null);
                  setConfirmation(null);
                  setPermissionsOpen((open) => !open);
                }}
              >
                <span className="pet-menu__context-icon" aria-hidden="true">
                  <ShieldGlyph />
                </span>
                <span className="pet-menu__context-text" data-testid="pet-menu-permissions-label">
                  {presetLabel}
                </span>
                <span className="pet-menu__context-caret" aria-hidden="true">
                  ⌄
                </span>
              </button>
            ) : null}
          </div>
          {preset !== null && showPermissions ? (
            <div
              className="pet-menu__permissions"
              id={permissionsId}
              role="menu"
              aria-label="工作区权限"
              data-testid="pet-menu-permissions-picker"
            >
              {agentPresetViews().map((view) => {
                const active = preset.preset === view.id;
                return (
                  <button
                    key={view.id}
                    type="button"
                    role="menuitemradio"
                    className="pet-menu__preset"
                    data-testid={`pet-menu-preset-${view.id}`}
                    data-active={active ? 'true' : 'false'}
                    data-risky={view.risky ? 'true' : 'false'}
                    aria-checked={active}
                    title={view.detail}
                    onClick={() => {
                      setPresetError(null);
                      const baseline = {
                        expectedConnectionId: preset.connectionId,
                        expectedAgentId: preset.agentId,
                        expectedEpoch: preset.epoch,
                        targetKey: preset.targetKey,
                        expectedRevision: preset.revision,
                        policy: { revision: preset.revision, networkPolicy: preset.networkPolicy },
                      };
                      if (view.risky) {
                        setConfirmation(baseline);
                        return;
                      }
                      void choosePreset(view.id, baseline);
                    }}
                  >
                    <span className="pet-menu__preset-check" aria-hidden="true">
                      {active ? '✓' : ''}
                    </span>
                    <span className="pet-menu__preset-label">{view.shortLabel}</span>
                  </button>
                );
              })}
              {currentConfirmation !== null ? (
                <div className="pet-menu__confirm" data-testid="pet-menu-preset-confirm-row">
                  <p className="pet-menu__confirm-text">允许工作区外路径与系统命令</p>
                  <div className="pet-menu__confirm-actions">
                    <button
                      type="button"
                      className="pet-menu__confirm-go"
                      data-testid="pet-menu-preset-confirm"
                      onClick={() =>
                        void choosePreset('full-access', {
                          ...currentConfirmation,
                          confirmFullAccess: true,
                        })
                      }
                    >
                      确认开启
                    </button>
                    <button
                      type="button"
                      className="pet-menu__confirm-cancel"
                      data-testid="pet-menu-preset-cancel"
                      onClick={() => setConfirmation(null)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
          {presetError !== null ? (
            <p
              className="pet-menu__permissions-error"
              data-testid="pet-menu-permissions-error"
              role="alert"
            >
              {presetError}
            </p>
          ) : null}
        </div>
      ) : null}
      {onResumeFirstRun !== undefined ? (
        <button
          type="button"
          className="pet-menu__button"
          data-testid="pet-menu-resume-first-run"
          onClick={onResumeFirstRun}
        >
          继续首次配置
        </button>
      ) : null}
      <div className="pet-menu__more" id={moreId} hidden={!moreOpen}>
        {canStop && onStop !== undefined ? (
          <button
            type="button"
            className="pet-menu__button"
            data-testid="pet-stop"
            onClick={onStop}
            disabled={stopping}
            title={PET_COPY.stopTitle}
          >
            {stopping ? PET_COPY.stopping : PET_COPY.stop}
          </button>
        ) : null}
        {canStopSpeech && onStopSpeech !== undefined ? (
          <button
            type="button"
            className="pet-menu__button"
            data-testid="pet-stop-speech"
            onClick={onStopSpeech}
            disabled={stoppingSpeech}
            title="停止朗读；不会停止它正在做的事"
          >
            {stoppingSpeech ? '停止中…' : '停止朗读'}
          </button>
        ) : null}
        {onClose ? (
          <button
            type="button"
            className="pet-menu__button"
            data-testid="pet-menu-close"
            onClick={onClose}
          >
            收起菜单
          </button>
        ) : null}
      </div>
      {settingsError !== null ? (
        <p className="pet-menu__error" role="alert" data-testid="pet-settings-error">
          {settingsError}
        </p>
      ) : null}
    </section>
  );
}
