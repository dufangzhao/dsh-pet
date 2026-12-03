export const SKILL_SOURCE_TIERS = ['workspace', 'user', 'builtin'] as const;
export const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export type SkillSourceTier = (typeof SKILL_SOURCE_TIERS)[number];

export function isSkillName(value: unknown): value is string {
  return typeof value === 'string' && SKILL_NAME_PATTERN.test(value);
}

export interface AgentSkillCatalogEntry {
  readonly name: string;
  readonly description: string;
  readonly sourceTier: SkillSourceTier;
  readonly enabled: boolean;
  readonly valid: boolean;
  readonly license?: string;
  readonly compatibility?: string;
  readonly error?: string;
}

export interface AgentSkillCatalogView {
  readonly skills: readonly AgentSkillCatalogEntry[];
  readonly revision: number;
}

export interface AgentSkillToggleCommand {
  readonly name: string;
  readonly enabled: boolean;
  readonly expectedRevision: number;
}
