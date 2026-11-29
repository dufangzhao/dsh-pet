import type { RoamMode } from './roam-controller.js';

export const PET_QUICK_ACTIONS = ['chat', 'theme', 'sound', 'roam', 'dress', 'hide'] as const;
type QuickActionId = (typeof PET_QUICK_ACTIONS)[number];

export interface PetQuickActionProps {
  chatOpen?: boolean;
  chatDisabled?: boolean;
  onChat?(): void;
  appearance?: 'light' | 'dark';
  onToggleAppearance?(): void;
  soundEnabled?: boolean;
  soundPending?: boolean;
  onToggleSound?(): void;
  roamMode?: RoamMode;
  roamPending?: boolean;
  onToggleRoam?(): void;
  onOpenPetSettings?(): void;
  onHide?(): void;
}

type IconName = 'chat' | 'sun' | 'moon' | 'sound' | 'sound-off' | 'roam' | 'shirt' | 'hide';

interface QuickAction {
  label: string;
  icon: IconName;
  run: (() => void) | undefined;
  disabled?: boolean;
  pressed?: boolean | undefined;
  busy?: boolean;
  unavailable?: string;
}

export function petQuickActions(ids: readonly string[], props: PetQuickActionProps) {
  const actions: Record<QuickActionId, QuickAction> = {
    chat: {
      label: '打开聊天',
      icon: 'chat',
      run: props.onChat,
      disabled: props.chatDisabled ?? false,
      pressed: props.chatOpen,
      unavailable: '聊天暂不可用',
    },
    theme: {
      label: props.appearance === 'dark' ? '切换为浅色' : '切换为深色',
      icon: props.appearance === 'light' ? 'sun' : 'moon',
      run: props.onToggleAppearance,
      disabled: props.appearance === undefined,
      pressed: props.appearance === undefined ? undefined : props.appearance === 'dark',
      unavailable: '主题切换暂不可用',
    },
    sound: {
      label: props.soundEnabled ? '关闭音效' : '开启音效',
      icon: props.soundEnabled === false ? 'sound-off' : 'sound',
      run: props.onToggleSound,
      disabled: props.soundEnabled === undefined || props.soundPending === true,
      pressed: props.soundEnabled,
      busy: props.soundPending ?? false,
      unavailable: '音效暂不可用',
    },
    roam: {
      label: props.roamMode === 'off' ? '开启走动' : '暂停走动',
      icon: 'roam',
      run: props.onToggleRoam,
      disabled: props.roamPending ?? false,
      pressed: props.roamMode !== 'off',
      busy: props.roamPending ?? false,
    },
    dress: { label: '更换形象', icon: 'shirt', run: props.onOpenPetSettings },
    hide: { label: '隐藏桌宠', icon: 'hide', run: props.onHide },
  };
  return [...new Set(ids)].flatMap((id) => {
    const key = PET_QUICK_ACTIONS.find((action) => action === id);
    return key === undefined ? [] : [{ id: key, ...actions[key] }];
  });
}

/** 两处快捷按钮共用一套线稿。 */
export function PetQuickIcon({ name }: { name: IconName }): React.JSX.Element {
  const glyphs: Record<IconName, React.ReactNode> = {
    chat: (
      <path d="M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-7l-5 4v-4H5a2 2 0 0 1-2-2V7a3 3 0 0 1 3-3Z" />
    ),
    sun: (
      <>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
      </>
    ),
    moon: <path d="M20 15.5A8.7 8.7 0 0 1 8.5 4 9 9 0 1 0 20 15.5Z" />,
    sound: <path d="M4 9h4l5-4v14l-5-4H4Zm12-1a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14" />,
    'sound-off': <path d="M4 9h4l5-4v14l-5-4H4Zm12 1 5 5m0-5-5 5" />,
    roam: (
      <>
        <ellipse cx="8" cy="14.5" rx="2.2" ry="3.5" transform="rotate(22 8 14.5)" />
        <ellipse cx="16" cy="7.5" rx="2.2" ry="3.5" transform="rotate(22 16 7.5)" />
        <path d="M5.5 20.5h.1m8-7h.1" />
      </>
    ),
    hide: (
      <path d="M3 3l18 18M9 5.5A11 11 0 0 1 21 12a12 12 0 0 1-3 4m-3.5 2a11 11 0 0 1-12-6A14 14 0 0 1 6 8m4 2a3 3 0 0 0 4 4" />
    ),
    shirt: <path d="m8 3-5 3-2 5 5 2v8h12v-8l5-2-2-5-5-3a4 4 0 0 1-8 0Z" />,
  };
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {glyphs[name]}
    </svg>
  );
}
