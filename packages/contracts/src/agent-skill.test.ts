import { expect, it } from 'vitest';
import { SKILL_SOURCE_TIERS, isSkillName } from './index.js';
import {
  validateAgentSkillCatalogEntry,
  validateAgentSkillCatalogView,
  validateAgentSkillToggleCommand,
} from './validation/index.js';

it('uses one skill name rule for runtime callers and JSON commands', () => {
  for (const name of ['a', 'pet-avatar-creator', 'a'.repeat(64)]) {
    expect(isSkillName(name)).toBe(true);
    expect(validateAgentSkillToggleCommand({ name, enabled: true, expectedRevision: 0 }).ok).toBe(
      true,
    );
  }
  for (const name of [
    'a'.repeat(65),
    '-first',
    'Uppercase',
    './other',
    'a_b',
    '/skill',
    'a\n',
    42,
  ]) {
    expect(isSkillName(name)).toBe(false);
    expect(validateAgentSkillToggleCommand({ name, enabled: true, expectedRevision: 0 }).ok).toBe(
      false,
    );
  }
});

it('validates a bounded catalog with one entry per name and source tier', () => {
  const skill = {
    name: 'pet-avatar-creator',
    description: 'Build a desktop pet avatar.',
    sourceTier: 'builtin',
    enabled: true,
    valid: true,
  };
  expect(SKILL_SOURCE_TIERS).toEqual(['workspace', 'user', 'builtin']);
  expect(validateAgentSkillCatalogEntry(skill).ok).toBe(true);
  expect(
    validateAgentSkillCatalogEntry({
      ...skill,
      description: '',
      valid: false,
      error: 'Missing description',
    }).ok,
  ).toBe(true);
  for (const description of [' ', '<tag>', '>', 'a'.repeat(1025)]) {
    expect(validateAgentSkillCatalogEntry({ ...skill, description }).ok).toBe(false);
  }
  expect(validateAgentSkillCatalogView({ skills: [skill], revision: 0 }).ok).toBe(true);
  expect(
    validateAgentSkillCatalogView({
      skills: [skill, { ...skill, sourceTier: 'user' }],
      revision: 1,
    }).ok,
  ).toBe(true);
  expect(validateAgentSkillCatalogView({ skills: [skill, skill], revision: 1 }).ok).toBe(false);
  expect(
    validateAgentSkillToggleCommand({
      name: skill.name,
      enabled: false,
      expectedRevision: 0,
      path: './skill',
    }).ok,
  ).toBe(false);
});
