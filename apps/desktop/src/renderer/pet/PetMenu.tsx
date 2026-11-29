import { useId, useState } from 'react';

import { PET_COPY } from './copy.js';
import { PetQuickIcon, petQuickActions, type PetQuickActionProps } from './pet-quick-actions.js';

export interface PetMenuProps extends PetQuickActionProps {
  name: string | null;
  /** 服务连接的一句话事实；没有连接时说明为什么。 */
  connectionLabel?: string | null;
  quickActions?: readonly string[];
  onPluginSettings?(): void;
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
  quickActions = ['chat', 'theme', 'sound'],
  onPluginSettings,
  ...controls
}: PetMenuProps): React.JSX.Element {
  const launcher = typeof window === 'undefined' ? undefined : window.petSettings;
  const [opening, setOpening] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreId = useId();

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

  const actions = petQuickActions(quickActions, controls);

  return (
    <section
      className="pet-menu"
      data-testid="pet-menu"
      aria-label={PET_COPY.menuLabel}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && onClose) {
          event.stopPropagation();
          onClose();
        }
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
      {onPluginSettings ? (
        <button
          type="button"
          className="pet-menu__button"
          data-testid="pet-menu-plugin-settings"
          onClick={onPluginSettings}
        >
          插件设置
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
