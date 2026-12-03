import { makeError, type JsonObject, type KernelErrorCode } from '@pet/contracts';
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

export function failed(
  code: KernelErrorCode,
  reason?: string,
): Extract<AgentToolResult, { ok: false }> {
  return { ok: false, error: makeError(code, false), ...(reason === undefined ? {} : { reason }) };
}

/** Cancel before any external effect: the user aborted or the policy epoch moved on. */
export function checkEffect(context: AgentToolExecutionContext): void {
  if (context.signal.aborted || context.isPolicyCurrent?.() === false)
    throw new KernelFault('cancelled');
}

function errno(error: unknown): unknown {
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
