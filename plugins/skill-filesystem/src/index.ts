/**
 * `@pet/skill-filesystem` — the standard agentskills.io / DSH skill runtime.
 *
 * The service can either drive `SkillFilesystemRegistry` directly or mount the
 * plugin and call the `companion.skills@1` capability:
 *
 * - `scan({ workspaceRoot?, userSkillsDir?, builtinSkillsDir? })`
 * - `catalog({ disabledNames? })`
 * - `prompt({ disabledNames? })`
 * - `read({ name, resource?, disabledNames? })`
 */

import {
  definePlugin,
  type PluginContext,
  type PluginDefinition,
  type PluginTask,
} from '@pet/plugin-sdk';
import { SKILL_NAME_PATTERN } from '@pet/contracts';
import type { JsonObject, JsonSchema, JsonValue } from '@pet/contracts';
import { SKILL_READ_CHUNK_MAX_BYTES } from './bounded-read.js';
import { SkillFilesystemRegistry } from './registry.js';
import type { SkillRoots } from './scanner.js';

export {
  SKILL_COMPATIBILITY_MAX_LENGTH,
  SKILL_DESCRIPTION_MAX_LENGTH,
  SKILL_FILE_MAX_BYTES,
  SKILL_LICENSE_MAX_LENGTH,
  parseSkillFile,
  parseSkillFrontmatter,
  type SkillDocument,
  type SkillFrontmatter,
  type SkillParseResult,
} from './frontmatter.js';
export { isPathInside, scanSkills, type DiscoveredSkill, type SkillRoots } from './scanner.js';
export {
  SKILL_PROMPT_DESCRIPTION_MAX_LENGTH,
  SKILL_RESOURCE_DIRECTORIES,
  SKILL_RESOURCE_MAX_BYTES,
  SKILL_RESOURCE_PATH_MAX_LENGTH,
  SkillFilesystemRegistry,
  type SkillReadOptions,
  type SkillReadResult,
} from './registry.js';
export { SKILL_READ_CHUNK_MAX_BYTES } from './bounded-read.js';

export const SKILL_READ_TOOL_NAME = 'skill_read';

/**
 * Tool input for `skill_read`; resource paths are validated again at read time.
 * Both stages return at most 48 KiB per call, so a client continues a long read
 * with the `nextOffset` the previous result returned.
 */
export const SKILL_READ_TOOL_SCHEMA: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['name'],
  description: `Read a skill body or one resource file. Each call returns at most ${SKILL_READ_CHUNK_MAX_BYTES} UTF-8 bytes (48 KiB); when the result reports truncated=true, call again with offset=nextOffset.`,
  properties: {
    name: { type: 'string', pattern: SKILL_NAME_PATTERN.source },
    resource: {
      type: 'string',
      minLength: 1,
      maxLength: 240,
      pattern: '^(references|assets|scripts)/[^\\\\]+$',
    },
    offset: {
      type: 'integer',
      minimum: 0,
      description:
        'UTF-8 byte offset used to continue a truncated read. Omit it for the first chunk and pass nextOffset thereafter.',
    },
  },
};

export type SkillFilesystemPluginOptions = SkillRoots;

type CapabilityMethod = (task: PluginTask, input: JsonValue) => Promise<JsonValue>;

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(input: JsonObject, key: string): string | null | undefined {
  const value = input[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length === 0) return null;
  return value;
}

function readRoots(input: JsonValue, defaults: SkillFilesystemPluginOptions): SkillRoots | null {
  if (input !== null && !isJsonObject(input)) return null;
  const source: JsonObject = input ?? {};
  const workspaceRoot = optionalString(source, 'workspaceRoot');
  const userSkillsDir = optionalString(source, 'userSkillsDir');
  const builtinSkillsDir = optionalString(source, 'builtinSkillsDir');
  if (workspaceRoot === null || userSkillsDir === null || builtinSkillsDir === null) return null;
  const resolvedWorkspace = workspaceRoot ?? defaults.workspaceRoot;
  const resolvedUser = userSkillsDir ?? defaults.userSkillsDir;
  const resolvedBuiltin = builtinSkillsDir ?? defaults.builtinSkillsDir;
  return {
    ...(resolvedWorkspace === undefined ? {} : { workspaceRoot: resolvedWorkspace }),
    ...(resolvedUser === undefined ? {} : { userSkillsDir: resolvedUser }),
    ...(resolvedBuiltin === undefined ? {} : { builtinSkillsDir: resolvedBuiltin }),
  };
}

function readDisabledNames(input: JsonValue): ReadonlySet<string> | undefined | null {
  if (input === null) return undefined;
  if (!isJsonObject(input)) return null;
  const value = input['disabledNames'];
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return null;
  const names: string[] = [];
  for (const name of value) {
    if (typeof name !== 'string') return null;
    names.push(name);
  }
  return new Set(names);
}

interface ReadRequest {
  readonly name: string;
  readonly resource?: string;
  readonly disabledNames?: ReadonlySet<string>;
  readonly offset?: number;
}

function readRequest(input: JsonValue): ReadRequest | null {
  if (!isJsonObject(input)) return null;
  const name = input['name'];
  if (typeof name !== 'string') return null;
  const resource = input['resource'];
  if (resource !== undefined && (typeof resource !== 'string' || resource.length === 0)) {
    return null;
  }
  const offset = input['offset'];
  if (
    offset !== undefined &&
    (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0)
  ) {
    return null;
  }
  const disabledNames = readDisabledNames(input);
  if (disabledNames === null) return null;
  return {
    name,
    ...(resource === undefined ? {} : { resource }),
    ...(offset === undefined ? {} : { offset }),
    ...(disabledNames === undefined ? {} : { disabledNames }),
  };
}

function invalidInput(field: string): JsonValue {
  return { ok: false, error: `Invalid ${field} input` };
}

function cancelled(): JsonValue {
  return { ok: false, error: 'cancelled' };
}

function asJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

function activateSkills(context: PluginContext, defaults: SkillFilesystemPluginOptions): void {
  const registry = new SkillFilesystemRegistry();
  context.effect(() => () => registry.clear());

  const methods: Record<string, CapabilityMethod> = {
    async scan(task, input) {
      const roots = readRoots(input, defaults);
      if (roots === null) return invalidInput('scan');
      if (task.signal.aborted) return cancelled();
      return { ok: true, catalog: asJson(await registry.scan(roots)) };
    },
    async catalog(task, input) {
      const disabledNames = readDisabledNames(input);
      if (disabledNames === null) return invalidInput('catalog');
      if (task.signal.aborted) return cancelled();
      return { ok: true, catalog: asJson(registry.catalog(disabledNames)) };
    },
    async prompt(task, input) {
      const disabledNames = readDisabledNames(input);
      if (disabledNames === null) return invalidInput('prompt');
      if (task.signal.aborted) return cancelled();
      return { ok: true, text: registry.formatCatalogPrompt(disabledNames) };
    },
    async read(task, input) {
      const request = readRequest(input);
      if (request === null) return invalidInput('read');
      if (task.signal.aborted) return cancelled();
      const options = {
        ...(request.disabledNames === undefined ? {} : { disabledNames: request.disabledNames }),
        ...(request.offset === undefined ? {} : { offset: request.offset }),
      };
      const result =
        request.resource === undefined
          ? registry.readSkillBody(request.name, options)
          : await registry.readSkillResource(request.name, request.resource, options);
      return asJson(result);
    },
  };
  context.provide('skills', methods);
}

export function createSkillFilesystemPlugin(
  options: SkillFilesystemPluginOptions = {},
): PluginDefinition {
  return definePlugin({
    activate(context) {
      activateSkills(context, options);
    },
  });
}

// Generic loading uses no directory defaults; the service passes the live roots
// to `scan` so a workspace switch never needs a plugin restart.
export default definePlugin({
  activate(context) {
    activateSkills(context, {});
  },
});
