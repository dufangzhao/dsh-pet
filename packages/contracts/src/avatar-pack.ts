import type { Result } from './errors.js';

export const AVATAR_PACK_SCHEMA_VERSION = 1;
export const AVATAR_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const AVATAR_RENDERERS = ['sprite', 'svg', 'puppet'] as const;
export const AVATAR_STATE_KEYS = [
  'idle',
  'listening',
  'thinking',
  'replying',
  'error',
  'grab',
  'walk',
] as const;
export const AVATAR_EXPRESSION_KEYS = [
  'neutral',
  'happy',
  'blush',
  'surprised',
  'thinking',
  'sad',
  'sleepy',
  'dizzy',
  'wink',
  'pat',
] as const;
export const AVATAR_PROCEDURAL_PRESETS = [
  'jump',
  'wave',
  'nod',
  'shake',
  'spin',
  'bounce',
  'pat',
  'land',
] as const;
export const AVATAR_TAG_MAX_LENGTH = 32;
export const AVATAR_VOCAB_MAX_ENTRIES = 24;
// Keep these explicit ranges in sync with the offline avatar validator.
const AVATAR_LABEL_PATTERN =
  /^[A-Za-z0-9_\u00C0-\u024F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF-]+(?: [A-Za-z0-9_\u00C0-\u024F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF-]+)*$/u;

export function isAvatarId(value: unknown): value is string {
  return typeof value === 'string' && AVATAR_ID_PATTERN.test(value);
}

export type AvatarRenderer = (typeof AVATAR_RENDERERS)[number];
export type AvatarStateKey = (typeof AVATAR_STATE_KEYS)[number];
export type AvatarExpressionKey = (typeof AVATAR_EXPRESSION_KEYS)[number];
export type AvatarProceduralPreset = (typeof AVATAR_PROCEDURAL_PRESETS)[number];
export type AvatarFacing = 'left' | 'right';

export interface AvatarClipSpec {
  src: string;
  frameWidth: number;
  frameHeight: number;
  frames: number;
  fps: number;
  loop: boolean;
  defaultFacing?: AvatarFacing;
}

export interface AvatarActionSpec {
  clip?: AvatarClipSpec;
  procedural?: AvatarProceduralPreset;
  expression?: AvatarExpressionKey;
  locomotion?: AvatarFacing;
  durationMs: number;
}

export type AvatarHitShape =
  | { kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number }
  | { kind: 'polygon'; points: readonly { x: number; y: number }[] };

export interface AvatarPhysicsSpec {
  idleBreathAmp: number;
  idleBreathPeriodMs: number;
  grabSwingStiffness: number;
  grabSwingDamping: number;
  grabMaxTiltDeg: number;
  landSquashAmp: number;
  walkSpeedPxPerSec: number;
}

export interface AvatarVocab {
  actions: Readonly<Record<string, readonly string[]>>;
  expressions: Readonly<Record<string, readonly string[]>>;
}

export interface AvatarPromptVocab {
  readonly actions: readonly string[];
  readonly expressions: readonly string[];
}

export interface AvatarRigSpec {
  src: string;
  stateMachine: string;
}

export interface AvatarPackManifest {
  schemaVersion: typeof AVATAR_PACK_SCHEMA_VERSION;
  id: string;
  name: string;
  version: string;
  author: string;
  license: string;
  description: string;
  renderer: AvatarRenderer;
  rig?: AvatarRigSpec;
  preview: string | null;
  canvas: { width: number; height: number };
  anchors: { footBaselineY: number };
  hitRegions: { head: readonly AvatarHitShape[]; body: readonly AvatarHitShape[] };
  physics: AvatarPhysicsSpec;
  states: Readonly<Partial<Record<AvatarStateKey, AvatarClipSpec>>>;
  expressions: Readonly<Partial<Record<AvatarExpressionKey, AvatarClipSpec>>>;
  actions: Readonly<Record<string, AvatarActionSpec>>;
  vocab: AvatarVocab;
}

export interface AvatarPackDescriptor {
  origin: 'builtin' | 'user';
  manifest: AvatarPackManifest;
  assetUrls: Readonly<Record<string, string>>;
  previewUrl: string | null;
}

export interface DesktopAvatarCatalog {
  version: 1;
  packs: readonly AvatarPackDescriptor[];
  userDirectory: string;
  issues: readonly { id: string; reason: string }[];
}

export const DESKTOP_AVATAR_IPC = {
  list: 'avatar:desktop:v1:list',
  importFolder: 'avatar:desktop:v1:importFolder',
  importZip: 'avatar:desktop:v1:importZip',
  remove: 'avatar:desktop:v1:remove',
  openFolder: 'avatar:desktop:v1:openFolder',
  refresh: 'avatar:desktop:v1:refresh',
  readRig: 'avatar:desktop:v1:readRig',
  changed: 'avatar:desktop:v1:changed',
} as const;

export interface DesktopAvatarBridge {
  readonly version: 1;
  list(): Promise<Result<DesktopAvatarCatalog>>;
  importFolder(): Promise<Result<DesktopAvatarCatalog>>;
  importZip(): Promise<Result<DesktopAvatarCatalog>>;
  remove(id: string): Promise<Result<DesktopAvatarCatalog>>;
  openFolder(): Promise<Result<null>>;
  refresh(): Promise<Result<DesktopAvatarCatalog>>;
  readRig(id: string): Promise<Result<Uint8Array>>;
  onChanged(listener: () => void): () => void;
}

/** Canonical IDs map to the terms used in the pet's dialogue. */
export const AVATAR_STANDARD_VOCAB = {
  actions: {
    jump: ['跳跃', '跳一下'],
    wave: ['挥手', '打招呼'],
    nod: ['点头'],
    shake: ['摇头'],
    spin: ['转圈'],
    bounce: ['蹦跳'],
    pat: ['摸头'],
    land: ['落地'],
    walk_left: ['向左走', '往左走'],
    walk_right: ['向右走', '往右走'],
  },
  expressions: {
    neutral: ['平静'],
    happy: ['开心', '高兴'],
    blush: ['脸红', '害羞'],
    surprised: ['惊讶'],
    thinking: ['思考'],
    sad: ['难过', '伤心', '委屈'],
    sleepy: ['困倦', '打瞌睡'],
    dizzy: ['眩晕', '头晕'],
    wink: ['眨眼'],
    pat: ['享受摸头'],
  },
} as const satisfies AvatarVocab;

export function isAvatarLabel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    [...value].length <= AVATAR_TAG_MAX_LENGTH &&
    AVATAR_LABEL_PATTERN.test(value) &&
    value === value.trim()
  );
}

function isPromptList(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length <= AVATAR_VOCAB_MAX_ENTRIES &&
    Array.from(value).every(isAvatarLabel) &&
    new Set(value).size === value.length
  );
}

export function isAvatarPromptVocab(value: unknown): value is AvatarPromptVocab {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    Object.keys(record).length === 2 &&
    Object.hasOwn(record, 'actions') &&
    Object.hasOwn(record, 'expressions') &&
    isPromptList(record['actions']) &&
    isPromptList(record['expressions'])
  );
}

export function extractAvatarPromptVocab(vocab: AvatarVocab): AvatarPromptVocab {
  const terms = (entries: AvatarVocab['actions']): readonly string[] =>
    [
      ...new Set(
        Object.entries(entries)
          .map(([id, aliases]) => aliases[0] ?? id)
          .filter(isAvatarLabel),
      ),
    ].slice(0, AVATAR_VOCAB_MAX_ENTRIES);
  return { actions: terms(vocab.actions), expressions: terms(vocab.expressions) };
}

/** Both imported ZIP names and manifest paths must map to one portable filename. */
export function isAvatarRelativePath(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 240 &&
    value
      .split('/')
      .every(
        (part) =>
          part.length > 0 &&
          !/[<>:"\\|?*%#]/u.test(part) &&
          ![...part].some((char) => char.charCodeAt(0) < 32) &&
          !/[ .]$/.test(part) &&
          !/^(?:con|prn|aux|nul|null|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(
            part,
          ),
      )
  );
}

export function avatarClips(manifest: AvatarPackManifest): readonly AvatarClipSpec[] {
  const clips = [...Object.values(manifest.states), ...Object.values(manifest.expressions)];
  for (const action of Object.values(manifest.actions)) {
    if (action.clip) clips.push(action.clip);
  }
  return clips;
}

export function avatarAssetPaths(manifest: AvatarPackManifest): readonly string[] {
  const paths = new Set<string>();
  if (manifest.preview !== null) paths.add(manifest.preview);
  for (const clip of avatarClips(manifest)) paths.add(clip.src);
  if (manifest.rig) paths.add(manifest.rig.src);
  return [...paths];
}
