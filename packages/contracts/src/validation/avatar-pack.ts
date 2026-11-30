import type { ValidateFunction } from 'ajv';
import {
  AVATAR_EXPRESSION_KEYS,
  AVATAR_ID_PATTERN,
  AVATAR_PACK_SCHEMA_VERSION,
  AVATAR_PROCEDURAL_PRESETS,
  AVATAR_RENDERERS,
  AVATAR_STATE_KEYS,
  AVATAR_TAG_MAX_LENGTH,
  AVATAR_VOCAB_MAX_ENTRIES,
  avatarAssetPaths,
  isAvatarLabel,
  isAvatarRelativePath,
  type AvatarHitShape,
  type AvatarPackManifest,
  type AvatarVocab,
} from '../avatar-pack.js';
import { makeError, type Result } from '../errors.js';
import type { JsonObject } from '../json.js';
import { jsonPreflight } from './json-preflight.js';
import { contractAjv } from './registry.js';

const assetPath = { type: 'string', maxLength: 240, pattern: '\\.(?:webp|png|svg)$' };
const number = (minimum: number, maximum: number) => ({ type: 'number', minimum, maximum });
const integer = (minimum: number, maximum: number) => ({ type: 'integer', minimum, maximum });
const text = (maxLength: number, minLength = 1) => ({ type: 'string', minLength, maxLength });
const id = { ...text(64), pattern: AVATAR_ID_PATTERN.source };
const unit = number(0, 1);
const radius = { ...unit, exclusiveMinimum: 0 };
const facing = { enum: ['left', 'right'] };
function object(properties: JsonObject, required = Object.keys(properties)): JsonObject {
  return { type: 'object', properties, required, additionalProperties: false };
}
const clip = object(
  {
    src: assetPath,
    frameWidth: integer(1, 2048),
    frameHeight: integer(1, 2048),
    frames: integer(1, 120),
    fps: number(1, 60),
    loop: { type: 'boolean' },
    defaultFacing: facing,
  },
  ['src', 'frameWidth', 'frameHeight', 'frames', 'fps', 'loop'],
);
const action = {
  ...object(
    {
      clip,
      procedural: { enum: [...AVATAR_PROCEDURAL_PRESETS] },
      expression: { enum: [...AVATAR_EXPRESSION_KEYS] },
      locomotion: facing,
      durationMs: integer(1, 15_000),
    },
    ['durationMs'],
  ),
  minProperties: 2,
};
const hitShapes = {
  type: 'array',
  maxItems: 16,
  items: {
    oneOf: [
      object({ kind: { const: 'ellipse' }, cx: unit, cy: unit, rx: radius, ry: radius }),
      object({
        kind: { const: 'polygon' },
        points: { type: 'array', minItems: 3, maxItems: 64, items: object({ x: unit, y: unit }) },
      }),
    ],
  },
};
const aliases = {
  type: 'array',
  maxItems: 16,
  uniqueItems: true,
  items: text(AVATAR_TAG_MAX_LENGTH),
};
const stateClips = object(Object.fromEntries(AVATAR_STATE_KEYS.map((key) => [key, clip])), []);
const expressionClips = object(
  Object.fromEntries(AVATAR_EXPRESSION_KEYS.map((key) => [key, clip])),
  [],
);
const expressionIds = { enum: [...AVATAR_EXPRESSION_KEYS] };

const manifestProperties = {
  schemaVersion: { const: AVATAR_PACK_SCHEMA_VERSION },
  id,
  name: text(80),
  version: text(64),
  author: text(128),
  license: text(128),
  description: text(1024, 0),
  renderer: { enum: [...AVATAR_RENDERERS] },
  preview: { anyOf: [assetPath, { type: 'null' }] },
  canvas: object({ width: integer(1, 2048), height: integer(1, 2048) }),
  anchors: object({ footBaselineY: unit }),
  hitRegions: object({ head: hitShapes, body: hitShapes }),
  physics: object({
    idleBreathAmp: number(0, 0.3),
    idleBreathPeriodMs: integer(200, 30_000),
    grabSwingStiffness: number(0, 1000),
    grabSwingDamping: number(0, 100),
    grabMaxTiltDeg: number(0, 90),
    landSquashAmp: number(0, 0.5),
    walkSpeedPxPerSec: number(1, 1000),
  }),
  states: stateClips,
  expressions: expressionClips,
  actions: {
    type: 'object',
    maxProperties: AVATAR_VOCAB_MAX_ENTRIES,
    propertyNames: id,
    additionalProperties: action,
  },
  vocab: object({
    actions: {
      type: 'object',
      maxProperties: AVATAR_VOCAB_MAX_ENTRIES,
      propertyNames: id,
      additionalProperties: aliases,
    },
    expressions: { type: 'object', propertyNames: expressionIds, additionalProperties: aliases },
  }),
} satisfies JsonObject;

export const AVATAR_PACK_MANIFEST_SCHEMA: JsonObject = object(
  {
    ...manifestProperties,
    rig: object({
      src: { ...text(240), pattern: '\\.(?:obone|obonb)$' },
      stateMachine: text(64),
    }),
  },
  Object.keys(manifestProperties),
);

let validate: ValidateFunction<AvatarPackManifest> | undefined;

function uniqueLabels(vocab: AvatarVocab['actions']): boolean {
  const labels = new Set<string>();
  for (const [id, aliases] of Object.entries(vocab)) {
    for (const label of new Set([id, ...aliases])) {
      const key = label.toLowerCase();
      if (!isAvatarLabel(label) || labels.has(key)) return false;
      labels.add(key);
    }
  }
  return true;
}

function hasHitArea(shape: AvatarHitShape): boolean {
  if (shape.kind === 'ellipse') {
    return (
      shape.rx <= Math.min(shape.cx, 1 - shape.cx) + Number.EPSILON &&
      shape.ry <= Math.min(shape.cy, 1 - shape.cy) + Number.EPSILON
    );
  }
  const last = shape.points.at(-1);
  if (!last) return false;
  let previous = last;
  let area = 0;
  for (const point of shape.points) {
    area += previous.x * point.y - point.x * previous.y;
    previous = point;
  }
  return Math.abs(area) > Number.EPSILON;
}

export function validateAvatarPackManifest(raw: unknown): Result<AvatarPackManifest> {
  const invalid = () => ({ ok: false as const, error: makeError('invalid-input') });
  const json = jsonPreflight(raw);
  validate ??= contractAjv().compile<AvatarPackManifest>(AVATAR_PACK_MANIFEST_SCHEMA);
  if (!json.ok || !validate(json.value)) return invalid();

  const manifest = json.value;
  if (manifest.renderer === 'sprite' && !manifest.states.idle) return invalid();
  if ((manifest.renderer === 'puppet') !== (manifest.rig !== undefined)) return invalid();
  if (
    !isAvatarRelativePath(manifest.id) ||
    !avatarAssetPaths(manifest).every(isAvatarRelativePath) ||
    ![...manifest.hitRegions.head, ...manifest.hitRegions.body].every(hasHitArea) ||
    !uniqueLabels(manifest.vocab.actions) ||
    !uniqueLabels(manifest.vocab.expressions) ||
    !Object.keys(manifest.vocab.actions).every((id) => Object.hasOwn(manifest.actions, id))
  )
    return invalid();

  return { ok: true, value: manifest };
}
