import { describe, expect, it } from 'vitest';
import {
  APPLICATION_DEFAULTS,
  APPLICATION_PROFILE_SCHEMA,
  AVATAR_STANDARD_VOCAB,
  DESKTOP_PRESENTATION_KEYS,
  avatarAssetPaths,
  extractAvatarPromptVocab,
  isAvatarId,
  isAvatarLabel,
  isAvatarPromptVocab,
  type AvatarPackManifest,
  type AvatarRigSpec,
} from './index.js';
import { validateAvatarPackManifest } from './validation/index.js';
import { contractAjv } from './validation/registry.js';

const clip = {
  src: 'assets/idle.webp',
  frameWidth: 320,
  frameHeight: 320,
  frames: 4,
  fps: 6,
  loop: true,
};
const manifest: AvatarPackManifest = {
  schemaVersion: 1,
  id: 'dafeiyu',
  name: '大肥鱼',
  version: '1.0.0',
  author: 'dsh-pet',
  license: 'MIT',
  description: '',
  renderer: 'sprite',
  preview: 'preview.png',
  canvas: { width: 320, height: 320 },
  anchors: { footBaselineY: 0.94 },
  hitRegions: {
    head: [{ kind: 'ellipse', cx: 0.5, cy: 0.3, rx: 0.2, ry: 0.2 }],
    body: [
      {
        kind: 'polygon',
        points: [
          { x: 0.2, y: 0.5 },
          { x: 0.8, y: 0.5 },
          { x: 0.5, y: 0.95 },
        ],
      },
    ],
  },
  physics: {
    idleBreathAmp: 0.025,
    idleBreathPeriodMs: 3500,
    grabSwingStiffness: 140,
    grabSwingDamping: 18,
    grabMaxTiltDeg: 22,
    landSquashAmp: 0.14,
    walkSpeedPxPerSec: 120,
  },
  states: { idle: clip },
  expressions: { happy: { ...clip, src: 'assets/happy.webp' } },
  actions: { jump: { procedural: 'jump', durationMs: 400 } },
  vocab: { actions: { jump: ['跳跃', '跳一下'] }, expressions: { happy: ['开心'] } },
};

describe('avatar pack v1', () => {
  it('validates and copies a complete sprite manifest', () => {
    const result = validateAvatarPackManifest(manifest);
    expect(result).toEqual({ ok: true, value: manifest });
    if (result.ok) expect(result.value).not.toBe(manifest);
  });

  it.each(['rigs/pet.obone', 'rigs/pet.obonb'])('validates and lists rig asset %s', (src) => {
    const rig: AvatarRigSpec = { src, stateMachine: 'pet' };
    const puppet = { ...manifest, renderer: 'puppet' as const, states: {}, expressions: {}, rig };
    expect(validateAvatarPackManifest(puppet)).toEqual({ ok: true, value: puppet });
    expect(avatarAssetPaths(puppet)).toEqual(['preview.png', src]);
    expect(validateAvatarPackManifest({ ...puppet, preview: src }).ok).toBe(false);
  });

  it('requires a well-formed rig exclusively on puppet packs', () => {
    const rig = { src: 'rig.obonb', stateMachine: 'pet' };
    expect(validateAvatarPackManifest({ ...manifest, renderer: 'puppet' }).ok).toBe(false);
    for (const renderer of ['sprite', 'svg']) {
      expect(validateAvatarPackManifest({ ...manifest, renderer, rig }).ok).toBe(false);
    }
    for (const badRig of [
      null,
      { ...rig, src: '../rig.obonb' },
      { ...rig, src: 'rig.png' },
      { ...rig, stateMachine: '' },
      { ...rig, stateMachine: 'x'.repeat(65) },
      { ...rig, extra: true },
    ]) {
      expect(validateAvatarPackManifest({ ...manifest, renderer: 'puppet', rig: badRig }).ok).toBe(
        false,
      );
    }
  });

  it.each([
    '../outside.png',
    'assets/../a.png',
    '/tmp/a.png',
    'C:/a.png',
    'assets\\a.png',
    'a.png:stream',
    'assets/%2e%2e/a.png',
    'assets//a.webp',
    'a.js',
    'assets/CON.png',
    'a.png?query',
  ])('rejects unsafe path %s in both clips and previews', (src) => {
    expect(validateAvatarPackManifest({ ...manifest, preview: src }).ok).toBe(false);
    expect(validateAvatarPackManifest({ ...manifest, states: { idle: { ...clip, src } } }).ok).toBe(
      false,
    );
  });

  it.each([
    { schemaVersion: 2 },
    { id: 'Wrong id' },
    { canvas: { width: 0, height: 320 } },
    { anchors: { footBaselineY: 1.1 } },
    { states: {} },
    { states: { idle: { ...clip, frameWidth: 2049 } } },
    { states: { idle: { ...clip, frameHeight: 0 } } },
    { states: { idle: { ...clip, frames: 2.5 } } },
    { states: { idle: { ...clip, frames: 121 } } },
    { states: { idle: { ...clip, fps: 0 } } },
    { states: { idle: { ...clip, fps: 61 } } },
    { states: { idle: { ...clip, fps: NaN } } },
    { states: { idle: { ...clip, defaultFacing: 'up' } } },
    {
      hitRegions: {
        ...manifest.hitRegions,
        head: [{ kind: 'ellipse', cx: 0.5, cy: 0.5, rx: 0, ry: 1 }],
      },
    },
    {
      hitRegions: { ...manifest.hitRegions, body: [{ kind: 'polygon', points: [{ x: 1, y: 1 }] }] },
    },
    { physics: { ...manifest.physics, idleBreathAmp: -1 } },
    { physics: { ...manifest.physics, walkSpeedPxPerSec: 1001 } },
    { actions: { jump: { durationMs: 1 } } },
    { actions: { jump: { procedural: 'teleport', durationMs: 500 } } },
    { vocab: { ...manifest.vocab, actions: { walk: ['散步'] } } },
    { vocab: { ...manifest.vocab, expressions: { invalid: ['奇怪'] } } },
    { vocab: { ...manifest.vocab, expressions: { happy: ['开心'], sad: ['开心'] } } },
    { vocab: { ...manifest.vocab, expressions: { happy: ['<开心>'] } } },
    { extra: 'unexpected' },
  ])('rejects %j', (override) => {
    expect(validateAvatarPackManifest({ ...manifest, ...override })).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
  });
});

describe('avatar words for the Agent', () => {
  it('uses the same explicit label ranges and length limit as the offline validator', () => {
    for (const label of ['挥手 㐀', 'Latin café', 'かなカナ', '한글', 'A1_2-3', '中'.repeat(32)])
      expect(isAvatarLabel(label)).toBe(true);
    for (const label of ['\u{2EBF0}', 'A  B', 'A\tB', ' A', 'A\n', '中'.repeat(33)])
      expect(isAvatarLabel(label)).toBe(false);
  });

  it('takes one supported label per ID, preferring the first declared alias', () => {
    expect(extractAvatarPromptVocab(manifest.vocab)).toEqual({
      actions: ['跳跃'],
      expressions: ['开心'],
    });
    expect(isAvatarPromptVocab(extractAvatarPromptVocab(AVATAR_STANDARD_VOCAB))).toBe(true);
    expect(extractAvatarPromptVocab({ actions: { jump: [] }, expressions: {} })).toEqual({
      actions: ['jump'],
      expressions: [],
    });
  });
  it.each([
    null,
    [],
    { actions: [] },
    { actions: [], expressions: [], extra: 1 },
    { actions: ['\n'], expressions: [] },
    { actions: [1], expressions: [] },
    { actions: ['a'.repeat(33)], expressions: [] },
    { actions: [], expressions: Array.from({ length: 25 }, (_, i) => 'term' + i) },
    { actions: ['jump', 'jump'], expressions: [] },
  ])('rejects unbounded or invalid vocab %j', (value) => {
    expect(isAvatarPromptVocab(value)).toBe(false);
  });
});

it('keeps both existing v2 SVG figures valid and defaults new profiles to dafeiyu/calm', () => {
  const validate = contractAjv().compile(APPLICATION_PROFILE_SCHEMA);
  expect(APPLICATION_DEFAULTS).toMatchObject({ figure: 'dafeiyu', roam: 'calm' });
  expect(DESKTOP_PRESENTATION_KEYS).toContain('roam');
  for (const figure of ['minimal', 'round', 'user-pack_1']) {
    expect(validate({ ...APPLICATION_DEFAULTS, figure })).toBe(true);
  }
  for (const figure of ['', '../pack', 'UPPER', 'a'.repeat(65)]) {
    expect(isAvatarId(figure)).toBe(false);
  }
  expect(validate({ ...APPLICATION_DEFAULTS, figure: '' })).toBe(false);
  expect(validate({ ...APPLICATION_DEFAULTS, figure: 'a'.repeat(65) })).toBe(false);
});
