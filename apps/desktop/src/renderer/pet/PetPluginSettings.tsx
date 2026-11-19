import type { PluginSettingsBridge, PluginSettingsSection } from '@pet/contracts';
import type { Ref } from 'react';

import { PluginConfigSections } from '../console/pages/plugin-config.js';
import { QQSetupSteps } from '../shared/qq-setup-steps.js';
import { pluginSectionKey, type PluginSectionKey } from '../shared/use-plugin-settings.js';
import type { QQSetupView } from '../shared/use-qq-setup.js';
import './plugin-settings.css';

export interface PetPluginShortcut {
  id: 'qq' | 'plugins';
  label: string;
  menuLabel?: string;
  open: () => void;
}

export type PetPluginPanel = 'list' | PluginSectionKey;

export function PetPluginSettings({
  panel,
  sections,
  bridge,
  qq,
  qqKey,
  register,
  onOpen,
  onInteract,
  onClose,
}: {
  panel: PetPluginPanel | null;
  sections: readonly PluginSettingsSection[];
  bridge: PluginSettingsBridge | null;
  qq: QQSetupView;
  qqKey: PluginSectionKey | null;
  register: Ref<HTMLElement>;
  onOpen: (panel: PetPluginPanel) => void;
  onInteract: () => void;
  onClose: () => void;
}): React.JSX.Element {
  const showList = panel === 'list';
  const showQQ = panel !== null && panel === qqKey;
  return (
    <div className="pet-dialog-wrap" hidden={panel === null}>
      <section
        ref={register}
        className={`pet-popover ${showQQ ? 'pet-qq-guide' : 'pet-plugin-settings'}`}
        aria-label={showQQ ? 'QQ 接入向导' : '插件设置'}
        tabIndex={-1}
        data-pet-surface
        onClickCapture={onInteract}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          onClose();
        }}
      >
        {showQQ ? <QQSetupSteps key={qqKey} setup={qq} onDismiss={onClose} /> : null}
        {panel !== null && !showQQ ? (
          <div className="pet-plugin-settings__toolbar">
            {showList ? (
              <h2>插件设置</h2>
            ) : (
              <button type="button" onClick={() => onOpen('list')}>
                返回插件列表
              </button>
            )}
            <button type="button" onClick={onClose}>
              收起
            </button>
          </div>
        ) : null}
        {showList ? (
          <ul className="pet-plugin-settings__list">
            {sections.map((section) => {
              const key = pluginSectionKey(section);
              return (
                <li key={key}>
                  <button type="button" onClick={() => onOpen(key)}>
                    {section.title}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
        <PluginConfigSections
          sections={sections}
          selected={panel !== 'list' ? panel : null}
          bridge={bridge}
          showTitle
        />
      </section>
    </div>
  );
}
