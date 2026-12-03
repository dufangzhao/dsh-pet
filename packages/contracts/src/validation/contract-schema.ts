import type { ValidateFunction } from 'ajv';
import { makeError, type Result } from '../errors.js';
import type { JsonSchema } from '../json.js';
import { jsonPreflight } from './json-preflight.js';
import { contractAjv } from './registry.js';

export function closedObject(
  properties: Record<string, JsonSchema>,
  optional: readonly string[] = [],
): JsonSchema {
  return {
    type: 'object',
    additionalProperties: false,
    required: Object.keys(properties).filter((key) => !optional.includes(key)),
    properties,
  };
}

export function boundedString(maxLength: number, minLength = 1): JsonSchema {
  return { type: 'string', minLength, maxLength };
}

export const NONNEGATIVE_INTEGER_SCHEMA: JsonSchema = {
  type: 'integer',
  minimum: 0,
  maximum: Number.MAX_SAFE_INTEGER,
};

export const WORKSPACE_PATH_SCHEMA: JsonSchema = {
  ...boundedString(4096),
  pattern: '^[^\\u0000-\\u001f\\u007f]+$',
};

export function nullable(schema: JsonSchema): JsonSchema {
  return { anyOf: [{ type: 'null' }, schema] };
}

/** Apply the standard JSON budget before AJV and return only fixed error copy. */
export function schemaValidator<T>(
  schema: JsonSchema,
  semantics?: (value: T) => boolean,
): (input: unknown) => Result<T> {
  let validate: ValidateFunction<T> | undefined;
  return (input) => {
    const checked = jsonPreflight(input);
    if (checked.ok) {
      validate ??= contractAjv().compile<T>(schema);
      if (validate(checked.value) && (!semantics || semantics(checked.value)))
        return { ok: true, value: checked.value };
    }
    return { ok: false, error: makeError('invalid-input', false) };
  };
}
