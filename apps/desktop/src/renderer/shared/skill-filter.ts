/**
 * `/` 技能前缀的识别与过滤：桌宠输入框与设置台对话页共用。
 *
 * 只列启用且校验通过的技能；发送前把首个已知的 `/<name>` 解析成 skillHint，
 * 未知的 `/xxx` 仍当普通文本发出去，不吞用户打的字。
 */
import type { AgentSkillCatalogEntry, SkillSourceTier } from '@pet/contracts';

export const SKILL_TIER_RANK: Readonly<Record<SkillSourceTier, number>> = {
  workspace: 0,
  user: 1,
  builtin: 2,
};

/** 整个草稿只有一个 `/` 开头的 token 时才进入挑选态。 */
export const SKILL_PREFIX = /^\/([^\s]*)$/;

/** `/pet` → `pet`；不是前缀写法（含空格、不以 / 开头）时返回 null。 */
export function skillPrefixQuery(text: string): string | null {
  return SKILL_PREFIX.exec(text)?.[1] ?? null;
}

/** 按名字筛选，每个名字只保留优先级最高的有效启用项。 */
export function filterSkills(
  skills: readonly AgentSkillCatalogEntry[],
  query: string,
): readonly AgentSkillCatalogEntry[] {
  const needle = query.toLowerCase();
  const matches = new Map<string, AgentSkillCatalogEntry>();
  for (const skill of skills) {
    if (!skill.enabled || !skill.valid || !skill.name.toLowerCase().includes(needle)) continue;
    const previous = matches.get(skill.name);
    if (
      previous === undefined ||
      SKILL_TIER_RANK[skill.sourceTier] < SKILL_TIER_RANK[previous.sourceTier]
    )
      matches.set(skill.name, skill);
  }
  return [...matches.values()];
}

export interface SkillSendPlan {
  /** 首个已知技能名；没有就 null（不发这条字段）。 */
  readonly skillHint: string | null;
  /** 去掉技能 token 后的正文；只有技能名时保留原文，避免发出空消息。 */
  readonly text: string;
}

/** 首 token `/<name>` 命中目录里的技能时，把它转成 skillHint。 */
export function skillSendPlan(
  text: string,
  skills: readonly AgentSkillCatalogEntry[],
): SkillSendPlan {
  const trimmed = text.trim();
  const token = /^\/([a-z0-9][a-z0-9-]{0,63})(?=\s|$)/.exec(trimmed)?.[1];
  const known =
    token !== undefined &&
    skills.some((skill) => skill.name === token && skill.valid && skill.enabled);
  if (!known) return { skillHint: null, text: trimmed };
  const rest = trimmed.slice(token.length + 1).trim();
  return { skillHint: token, text: rest === '' ? trimmed : rest };
}

export type SkillPickerKeyAction =
  | { readonly type: 'move'; readonly index: number }
  | { readonly type: 'select'; readonly index: number }
  | { readonly type: 'dismiss' }
  | null;

/**
 * 浮层内的键盘语义。
 *
 * Escape 只收起浮层（由调用方 stopPropagation），不能关掉输入框本身；
 * 上下键循环移动，Enter/Tab 选中当前项。没有候选时 Enter 交回普通发送。
 */
export function skillPickerKeyAction(
  event: { readonly key: string; readonly shiftKey?: boolean },
  count: number,
  activeIndex: number,
): SkillPickerKeyAction {
  if (event.key === 'Escape') return { type: 'dismiss' };
  if (count === 0) return null;
  if (event.key === 'ArrowDown') return { type: 'move', index: (activeIndex + 1) % count };
  if (event.key === 'ArrowUp') return { type: 'move', index: (activeIndex - 1 + count) % count };
  if (event.key === 'Enter' || (event.key === 'Tab' && event.shiftKey !== true))
    return { type: 'select', index: Math.min(Math.max(activeIndex, 0), count - 1) };
  return null;
}

/** 技能来源的中文微标签。 */
export function skillTierLabel(tier: AgentSkillCatalogEntry['sourceTier']): string {
  return tier === 'workspace' ? '工作区' : tier === 'user' ? '用户' : '内置';
}
