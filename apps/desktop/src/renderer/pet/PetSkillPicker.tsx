import type { AgentSkillCatalogEntry } from '@pet/contracts';

import { skillTierLabel } from '../shared/skill-filter.js';

export function skillOptionId(listId: string, name: string): string {
  return `${listId}-${name}`;
}

export interface PetSkillPickerProps {
  readonly id: string;
  readonly skills: readonly AgentSkillCatalogEntry[];
  /** 高亮项；焦点始终留在输入框，用 aria-activedescendant 指过来。 */
  readonly activeIndex: number;
  readonly onSelect: (name: string) => void;
  /** 鼠标划过时同步高亮，避免「看到的是 A、回车选的是 B」。 */
  readonly onActiveChange: (index: number) => void;
}

/**
 * `/` 触发的轻量技能浮层：只是列表，键盘由输入框统一处理。
 *
 * 选项用 `onMouseDown` 阻止默认行为：点击不能把焦点从 textarea 抢走，
 * 否则选完技能用户还得再点回输入框。
 */
export function PetSkillPicker({
  id,
  skills,
  activeIndex,
  onSelect,
  onActiveChange,
}: PetSkillPickerProps): React.JSX.Element {
  return (
    <div className="pet-skill-picker" data-testid="pet-skill-picker" id={id} data-pet-surface>
      {skills.length === 0 ? (
        <p className="pet-skill-picker__empty">没有匹配的技能</p>
      ) : (
        <ul className="pet-skill-picker__list" role="listbox" aria-label="技能" id={`${id}-list`}>
          {skills.map((skill, index) => (
            <li key={skill.name} role="none">
              <button
                type="button"
                role="option"
                id={skillOptionId(id, skill.name)}
                className="pet-skill-picker__option"
                data-testid={`pet-skill-option-${skill.name}`}
                aria-selected={index === activeIndex}
                tabIndex={-1}
                onMouseEnter={() => onActiveChange(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onSelect(skill.name)}
              >
                <span className="pet-skill-picker__name">{`/${skill.name}`}</span>
                <span className="pet-skill-picker__tier">{skillTierLabel(skill.sourceTier)}</span>
                <span className="pet-skill-picker__description" title={skill.description}>
                  {skill.description}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
