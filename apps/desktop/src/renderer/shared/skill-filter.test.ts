import type { AgentSkillCatalogEntry } from '@pet/contracts';
import { describe, expect, it } from 'vitest';

import {
  filterSkills,
  skillPickerKeyAction,
  skillPrefixQuery,
  skillSendPlan,
  skillTierLabel,
} from './skill-filter.js';

const skill = (over: Partial<AgentSkillCatalogEntry> = {}): AgentSkillCatalogEntry => ({
  name: 'pet-avatar-creator',
  description: '生成桌宠形象包',
  sourceTier: 'builtin',
  enabled: true,
  valid: true,
  ...over,
});

describe('`/` 前缀识别与过滤', () => {
  it('只有整个草稿是单个 /token 时才进入挑选态', () => {
    expect(skillPrefixQuery('/')).toBe('');
    expect(skillPrefixQuery('/pet')).toBe('pet');
    expect(skillPrefixQuery('/pet 你好')).toBeNull();
    expect(skillPrefixQuery('你好 /pet')).toBeNull();
    expect(skillPrefixQuery('')).toBeNull();
  });

  it('只列启用且校验通过的技能；失效的永不出现', () => {
    const skills = [
      skill(),
      skill({ name: 'user-skill', sourceTier: 'user' }),
      skill({ name: 'disabled', enabled: false }),
      skill({ name: 'broken', valid: false }),
      skill({ name: 'workspace-skill', sourceTier: 'workspace' }),
    ];
    expect(filterSkills(skills, '').map((entry) => entry.name)).toEqual([
      'pet-avatar-creator',
      'user-skill',
      'workspace-skill',
    ]);
    expect(filterSkills(skills, 'PET').map((entry) => entry.name)).toEqual(['pet-avatar-creator']);
    expect(filterSkills(skills, '用户')).toHaveLength(0);
    expect(skillTierLabel('workspace')).toBe('工作区');
    expect(skillTierLabel('user')).toBe('用户');
    expect(skillTierLabel('builtin')).toBe('内置');
  });

  it('同名技能只显示最高的有效启用版本，无效工作区版本回退到内置', () => {
    const builtin = skill();
    const workspace = skill({ sourceTier: 'workspace', description: '项目版本' });
    expect(filterSkills([builtin, workspace], 'pet')).toEqual([workspace]);
    expect(filterSkills([workspace, builtin], '')).toEqual([workspace]);
    expect(filterSkills([builtin, { ...workspace, valid: false }], '')).toEqual([builtin]);
    expect(filterSkills([builtin, { ...workspace, enabled: false }], '')).toEqual([builtin]);
  });

  it('发送前把首个已知 /name 解析成 skillHint，未知前缀原样保留', () => {
    const skills = [skill()];
    expect(skillSendPlan('/pet-avatar-creator 帮我生成形象', skills)).toEqual({
      skillHint: 'pet-avatar-creator',
      text: '帮我生成形象',
    });
    // 只有技能名时保留原文，避免发出空消息。
    expect(skillSendPlan('/pet-avatar-creator', skills)).toEqual({
      skillHint: 'pet-avatar-creator',
      text: '/pet-avatar-creator',
    });
    expect(skillSendPlan('/unknown 你好', skills)).toEqual({
      skillHint: null,
      text: '/unknown 你好',
    });
    expect(skillSendPlan('你好', skills)).toEqual({ skillHint: null, text: '你好' });
  });
});

describe('技能浮层键盘规则', () => {
  it('上下键循环、Enter/Tab 选中、Escape 只关闭浮层', () => {
    expect(skillPickerKeyAction({ key: 'ArrowDown' }, 3, 2)).toEqual({ type: 'move', index: 0 });
    expect(skillPickerKeyAction({ key: 'ArrowUp' }, 3, 0)).toEqual({ type: 'move', index: 2 });
    expect(skillPickerKeyAction({ key: 'Enter' }, 3, 1)).toEqual({ type: 'select', index: 1 });
    expect(skillPickerKeyAction({ key: 'Tab' }, 3, 1)).toEqual({ type: 'select', index: 1 });
    expect(skillPickerKeyAction({ key: 'Tab', shiftKey: true }, 3, 1)).toBeNull();
    expect(skillPickerKeyAction({ key: 'Escape' }, 3, 1)).toEqual({ type: 'dismiss' });
    // Escape 在没有候选时也照样只收浮层。
    expect(skillPickerKeyAction({ key: 'Escape' }, 0, 0)).toEqual({ type: 'dismiss' });
  });

  it('没有候选时 Enter 交回普通发送', () => {
    expect(skillPickerKeyAction({ key: 'Enter' }, 0, 0)).toBeNull();
    expect(skillPickerKeyAction({ key: 'a' }, 3, 0)).toBeNull();
  });
});
