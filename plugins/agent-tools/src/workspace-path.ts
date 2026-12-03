import path from 'node:path';
import {
  resolveWorkspacePath,
  type AgentToolAssessment,
  type AgentToolExecutionContext,
  type AgentToolResult,
} from '@pet/companion-runtime';
import type { AgentPermissionPolicyView } from '@pet/contracts';
import { KernelFault } from '@pet/host-kernel';
import { failed, ioFailure } from './tool-helpers.js';

type PathEffect = 'read' | 'write' | 'exec';
export interface CheckedPath {
  readonly scope: 'workspace' | 'outside';
  readonly logical: string;
  readonly target: string;
  readonly root: string;
}
type InspectedPath =
  CheckedPath | { scope: 'outside'; logical: string; target: string; root: null };

const chooseWorkspace = 'Choose a workspace before using filesystem or shell tools.';

export function workspaceRequired(policy: AgentPermissionPolicyView): boolean {
  return policy.workspaceRoot === null && policy.scope !== 'full-access';
}

export function missingWorkspace(): Extract<AgentToolResult, { ok: false }> {
  return failed('not-ready', chooseWorkspace);
}

export function workspaceRequiredAssessment(): AgentToolAssessment {
  // The registry may return guidance under any preset because this path performs no I/O.
  return {
    riskTier: 'read-workspace',
    target: '',
    summary: chooseWorkspace,
    detail: chooseWorkspace,
  };
}

export function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export async function inspectPath(
  policy: AgentPermissionPolicyView,
  requested: string,
  allowMissingLeaf = false,
): Promise<InspectedPath> {
  if (workspaceRequired(policy)) throw new KernelFault('not-ready');
  const windows = process.platform === 'win32';
  if (!requested || Array.from(requested).some((char) => char < ' ' || char === '\x7f'))
    throw new KernelFault('invalid-input');
  if (requested.split(windows ? /[\\/]/u : '/').includes('..'))
    throw new KernelFault('permission-denied');
  if (windows && (/^[a-z]:(?![/\\])/iu.test(requested) || /^[/\\]{2}[?.][/\\]/u.test(requested)))
    throw new KernelFault('invalid-input');

  const workspace = policy.workspaceRoot;
  const logical = path.resolve(workspace ?? process.cwd(), requested);
  const within = workspace !== null && inside(workspace, logical);
  if (!within && policy.scope !== 'full-access')
    return { scope: 'outside', logical, target: logical, root: null };

  const root = within ? workspace : path.parse(logical).root;
  try {
    const target = await resolveWorkspacePath(root, within ? requested : logical, {
      allowMissingLeaf,
    });
    return { scope: within ? 'workspace' : 'outside', target, logical, root };
  } catch (error) {
    if (!(error instanceof KernelFault) || error.error.code !== 'permission-denied') throw error;
    // A workspace alias that escapes cannot be used as an explicit outside path.
    return { scope: 'outside', logical, target: logical, root: null };
  }
}

export async function classifyPath(
  context: AgentToolExecutionContext,
  requested: string,
  effect: PathEffect,
  summary: string,
  allowMissingLeaf = false,
): Promise<AgentToolAssessment> {
  if (workspaceRequired(context.policy)) return workspaceRequiredAssessment();
  const inspected = await inspectPath(context.policy, requested, allowMissingLeaf);
  return {
    riskTier: `${effect}-${inspected.scope}`,
    target: inspected.target,
    summary,
    detail: inspected.target,
  };
}

export async function withCheckedPath(
  context: AgentToolExecutionContext,
  assessment: AgentToolAssessment,
  requested: string,
  effect: PathEffect,
  allowMissingLeaf: boolean,
  run: (checked: CheckedPath) => Promise<AgentToolResult>,
): Promise<AgentToolResult> {
  if (workspaceRequired(context.policy)) return missingWorkspace();
  try {
    context.signal.throwIfAborted();
    const checked = await inspectPath(context.policy, requested, allowMissingLeaf);
    if (checked.root === null) return failed('permission-denied');
    if (
      checked.target !== assessment.target ||
      assessment.riskTier !== `${effect}-${checked.scope}`
    )
      return failed('conflict', 'The target changed before execution.');
    context.signal.throwIfAborted();
    return await run(checked);
  } catch (error) {
    return ioFailure(error, context.signal);
  }
}

export async function recheckPath(checked: CheckedPath, allowMissingLeaf = false): Promise<void> {
  const current = await resolveWorkspacePath(checked.root, checked.logical, { allowMissingLeaf });
  if (current !== checked.target) throw new KernelFault('conflict');
}
