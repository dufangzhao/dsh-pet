import type { Ref } from 'react';

import { PetQuickIcon, petQuickActions, type PetQuickActionProps } from './pet-quick-actions.js';

export interface PetToolsProps extends Omit<PetQuickActionProps, 'chatDisabled'> {
  register: Ref<HTMLDivElement>;
  hover: readonly string[];
  chatOpen: boolean;
  /** 连接通道存在即可打开：真正的发送可用性由输入框自己判断。 */
  canChat: boolean;
}

/** 每颗按钮保留独立的圆形命中区，按钮间隙可以穿透。 */
export function PetTools(props: PetToolsProps): React.JSX.Element | null {
  const actions = petQuickActions(props.hover, { ...props, chatDisabled: !props.canChat }).filter(
    (action) => action.run !== undefined,
  );
  if (actions.length === 0) return null;
  return (
    <div ref={props.register} className="pet-tools" data-testid="pet-tools" data-pet-surface>
      <div className="pet-tools__buttons">
        {actions.map(({ id, label, icon, run, disabled, pressed, busy }) => (
          <button
            key={id}
            type="button"
            className="pet-tool"
            data-pet-circle
            data-testid={`pet-${id}`}
            aria-label={id === 'chat' ? '文字聊天' : label}
            aria-expanded={id === 'chat' ? props.chatOpen : undefined}
            aria-controls={id === 'chat' ? 'pet-chat-surface' : undefined}
            aria-pressed={id === 'chat' ? undefined : pressed}
            aria-busy={busy}
            disabled={disabled}
            title={
              id === 'chat' ? (props.canChat ? '文字聊天' : '这台机器没有连接服务的通道') : label
            }
            onClick={run}
          >
            <PetQuickIcon name={icon} />
          </button>
        ))}
      </div>
    </div>
  );
}
