import { JSON_MAX_BYTES, makeError, type JsonObject, type KernelErrorCode } from '@pet/contracts';
import type {
  AgentToolDefinition,
  AgentToolExecutionContext,
  AgentToolResult,
} from '@pet/companion-runtime';
import { KernelFault } from '@pet/host-kernel';

export function tool<Args extends object>(
  definition: AgentToolDefinition<Args>,
): AgentToolDefinition {
  return {
    ...definition,
    classify: (args, context) => definition.classify(args as Args, context),
    execute: (args, context, assessment) => definition.execute(args as Args, context, assessment),
  };
}

export function objectInput(properties: JsonObject = {}, required: string[] = []): JsonObject {
  return { type: 'object', additionalProperties: false, properties, required };
}

export const pathInput = { type: 'string', minLength: 1, maxLength: 4096 };

export function failed(
  code: KernelErrorCode,
  reason?: string,
): Extract<AgentToolResult, { ok: false }> {
  return { ok: false, error: makeError(code, false), ...(reason === undefined ? {} : { reason }) };
}

export function checkEffect(context: AgentToolExecutionContext): void {
  if (context.signal.aborted || context.isPolicyCurrent?.() === false)
    throw new KernelFault('cancelled');
}

export function errno(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined;
}

export function ioFailure(error: unknown, signal: AbortSignal): AgentToolResult {
  if (signal.aborted) return failed('cancelled');
  if (error instanceof KernelFault) return { ok: false, error: error.error };
  switch (errno(error)) {
    case 'ENOENT':
    case 'ENOTDIR':
      return failed('invalid-input', 'The requested path does not exist.');
    case 'EACCES':
    case 'EPERM':
    case 'ELOOP':
      return failed('permission-denied');
    case 'EEXIST':
      return failed('conflict');
    case 'ENOSPC':
      return failed('quota-exceeded');
    default:
      return failed('unavailable');
  }
}

export function fitsJson(value: JsonObject): boolean {
  return Buffer.byteLength(JSON.stringify(value)) <= JSON_MAX_BYTES;
}

/** Account for JSON escaping and the rest of the result as well as the UTF-8 text. */
export function fitText(
  text: string,
  truncated: boolean,
  value: (prefix: string, truncated: boolean) => JsonObject,
): JsonObject {
  const result = value(text, truncated);
  if (fitsJson(result)) return result;
  const chars = Array.from(text);
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fitsJson(value(chars.slice(0, middle).join(''), true))) low = middle;
    else high = middle - 1;
  }
  return value(chars.slice(0, low).join(''), true);
}

export function withTruncation(text: string, truncated: boolean): string {
  return truncated ? text + '\n[truncated]' : text;
}
