import { lstat, readlink, realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  deriveAgentPermissionPreset,
  makeError,
  type AgentPermissionPolicyUpdateCommand,
  type AgentPermissionPolicyView,
  type AgentToolRiskTier,
  type Result,
} from '@pet/contracts';
import {
  validateAgentPermissionPolicyUpdateCommand,
  validateAgentPermissionPolicyView,
} from '@pet/contracts/validation';
import { KernelFault } from '@pet/host-kernel';

const initialPolicy: AgentPermissionPolicyView = Object.freeze({
  workspaceRoot: null,
  scope: 'workspace-write',
  approval: 'ask',
  preset: 'workspace-ask',
  networkPolicy: 'ask',
  policyEpoch: 1,
  revision: 1,
});

export interface AgentPermissionPolicyStore {
  read(): Promise<Result<AgentPermissionPolicyView | null>>;
  /** CAS against the policy revision. An absent record uses the initial revision (1). */
  write(next: AgentPermissionPolicyView, expectedRevision: number): Promise<Result<null>>;
}

type PreparePolicyUpdate = () => Result<(result: Result<AgentPermissionPolicyView>) => void>;

export class AgentPermissionPolicyManager {
  #policy = initialPolicy;
  #epochController = new AbortController();
  #store?: AgentPermissionPolicyStore;
  #updates: Promise<unknown> = Promise.resolve();
  #listeners = new Set<(policy: AgentPermissionPolicyView) => void>();
  #observerFailures = 0;

  static async open(store: AgentPermissionPolicyStore): Promise<AgentPermissionPolicyManager> {
    const manager = new AgentPermissionPolicyManager();
    let loaded: Awaited<ReturnType<AgentPermissionPolicyStore['read']>>;
    try {
      loaded = await store.read();
    } catch {
      throw new KernelFault('unavailable');
    }
    if (!loaded.ok) throw new KernelFault(loaded.error.code);
    if (loaded.value !== null) {
      const checked = validateAgentPermissionPolicyView(loaded.value);
      if (!checked.ok) throw new KernelFault(checked.error.code);
      manager.#policy = Object.freeze(checked.value);
    }
    manager.#store = store;
    return manager;
  }

  view(): AgentPermissionPolicyView {
    return this.#policy;
  }

  /** Capture alongside view() so promoted work keeps the original epoch's lifetime. */
  get epochSignal(): AbortSignal {
    return this.#epochController.signal;
  }

  subscribe(listener: (policy: AgentPermissionPolicyView) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  get observerFailures(): number {
    return this.#observerFailures;
  }

  async update(
    command: AgentPermissionPolicyUpdateCommand,
    prepare?: PreparePolicyUpdate,
  ): Promise<Result<AgentPermissionPolicyView>> {
    const checked = validateAgentPermissionPolicyUpdateCommand(command);
    if (!checked.ok) return checked;
    const updated = this.#updates.then(() => this.commit(checked.value, prepare));
    this.#updates = updated.then(
      () => undefined,
      () => undefined,
    );
    return updated;
  }

  private async commit(
    command: AgentPermissionPolicyUpdateCommand,
    prepare: PreparePolicyUpdate | undefined,
  ): Promise<Result<AgentPermissionPolicyView>> {
    const previous = this.#policy;
    const { workspaceRoot, scope, approval, networkPolicy, expectedRevision, confirmFullAccess } =
      command;
    if (expectedRevision !== previous.revision) return { ok: false, error: makeError('conflict') };
    if (
      confirmFullAccess !== true &&
      ((scope === 'full-access' && previous.scope !== scope) ||
        (approval === 'never' && previous.approval !== approval))
    )
      return { ok: false, error: makeError('permission-denied') };
    const changed =
      previous.workspaceRoot !== workspaceRoot ||
      previous.scope !== scope ||
      previous.approval !== approval ||
      previous.networkPolicy !== networkPolicy;
    if (
      changed &&
      (previous.policyEpoch === Number.MAX_SAFE_INTEGER ||
        previous.revision === Number.MAX_SAFE_INTEGER)
    )
      return { ok: false, error: makeError('quota-exceeded') };

    const prepared = prepare?.();
    if (prepared?.ok === false) return prepared;
    const next = changed
      ? Object.freeze({
          workspaceRoot,
          scope,
          approval,
          preset: deriveAgentPermissionPreset(scope, approval),
          networkPolicy,
          policyEpoch: previous.policyEpoch + 1,
          revision: previous.revision + 1,
        })
      : previous;
    let result: Result<AgentPermissionPolicyView> = { ok: true, value: next };
    if (changed && this.#store) {
      try {
        const saved = await this.#store.write(next, expectedRevision);
        if (!saved.ok) result = saved;
      } catch {
        result = { ok: false, error: makeError('unavailable') };
      }
    }
    const previousEpoch = this.#epochController;
    if (result.ok && changed) {
      this.#policy = next;
      this.#epochController = new AbortController();
    }
    // Settle the initiating receipt before observers revoke the previous epoch.
    try {
      prepared?.value(result);
    } catch {
      this.#observerFailures++;
    }
    if (!result.ok || !changed) return result;
    previousEpoch.abort();
    for (const listener of [...this.#listeners]) {
      try {
        listener(next);
      } catch {
        this.#observerFailures++;
      }
    }
    return result;
  }
}

export function evaluateAgentAction(
  policy: Pick<AgentPermissionPolicyView, 'scope' | 'approval' | 'networkPolicy'>,
  riskTier: AgentToolRiskTier,
  options?: { readonly destructive?: boolean; readonly processIsolated?: boolean },
): 'allow' | 'ask' | 'deny' {
  if (riskTier === 'network') return policy.networkPolicy;
  if (riskTier === 'read-workspace') return 'allow';
  if (policy.scope === 'read-only') return 'deny';

  const outside =
    riskTier === 'read-outside' || riskTier === 'write-outside' || riskTier === 'exec-outside';
  if (outside && policy.scope !== 'full-access') return 'deny';
  if (policy.approval === 'never') return 'allow';
  if (policy.approval === 'ask' || outside || options?.destructive) return 'ask';
  if (
    policy.scope === 'workspace-write' &&
    riskTier === 'exec-workspace' &&
    options?.processIsolated !== true
  )
    return 'ask';
  return 'allow';
}

const windows = process.platform === 'win32';

function checkPathSyntax(value: string): void {
  if (!value) throw new KernelFault('invalid-input');
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 31 || code === 127) throw new KernelFault('invalid-input');
  }
  const { root } = path.parse(value);
  if (windows && (root.endsWith(':') || /^[\\/]{2}[?.][\\/]/u.test(value)))
    throw new KernelFault('invalid-input');
  const segments = value.slice(root.length).split(windows ? /[\\/]/u : '/');
  for (const segment of segments) {
    if (segment === '..') throw new KernelFault('permission-denied');
    if (!windows || segment === '.') continue;
    // Win32 normalizes trailing dots/spaces and reserves device names and stream syntax.
    if (
      /[:<>"|?*]|[. ]$/u.test(segment) ||
      /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(?: *\.|$)/iu.test(segment)
    )
      throw new KernelFault('invalid-input');
  }
}

function relativeWithin(root: string, target: string): string {
  const relative = path.relative(root, target);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
    throw new KernelFault('permission-denied');
  return relative;
}

function fsErrorCode(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined;
}

/** Return a checked path for this operation. Callers use the returned path at the point of I/O. */
export async function resolveWorkspacePath(
  workspaceRoot: string,
  targetPath: string,
  options?: { readonly allowMissingLeaf?: boolean },
): Promise<string> {
  checkPathSyntax(workspaceRoot);
  checkPathSyntax(targetPath);
  if (!path.isAbsolute(workspaceRoot)) throw new KernelFault('invalid-input');

  const root = path.resolve(workspaceRoot);
  const relative = relativeWithin(root, path.resolve(root, targetPath));
  try {
    const stat = await lstat(root);
    const physicalRoot = await realpath(root);
    if (stat.isSymbolicLink() || path.relative(root, physicalRoot) !== '')
      throw new KernelFault('permission-denied');
    if (!stat.isDirectory()) throw new KernelFault('invalid-input');
    const prefix = physicalRoot.endsWith(path.sep) ? physicalRoot : physicalRoot + path.sep;

    const walk = async (suffix: string, allowMissing: boolean, links: number): Promise<string> => {
      let current = physicalRoot;
      const segments = suffix === '' ? [] : suffix.split(path.sep);
      for (const [index, segment] of segments.entries()) {
        const candidate = path.join(current, segment);
        let entry;
        try {
          entry = await lstat(candidate);
        } catch (error) {
          if (allowMissing && fsErrorCode(error) === 'ENOENT')
            return path.join(candidate, ...segments.slice(index + 1));
          throw error;
        }
        const resolved = await realpath(candidate);
        // Real paths have filesystem casing, including on Windows case-sensitive directories.
        if (resolved !== physicalRoot && !resolved.startsWith(prefix))
          throw new KernelFault('permission-denied');
        if (entry.isSymbolicLink()) {
          if (links >= 40) throw new KernelFault('permission-denied');
          const destination = path.resolve(current, await readlink(candidate));
          const traversed = await walk(relativeWithin(physicalRoot, destination), false, links + 1);
          if (traversed !== resolved) throw new KernelFault('permission-denied');
        }
        if (index + 1 < segments.length) {
          const parent = entry.isSymbolicLink() ? await lstat(resolved) : entry;
          if (!parent.isDirectory()) throw new KernelFault('invalid-input');
        }
        current = resolved;
      }
      return current;
    };
    return await walk(relative, options?.allowMissingLeaf === true, 0);
  } catch (error) {
    if (error instanceof KernelFault) throw error;
    const code = fsErrorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new KernelFault('invalid-input');
    throw new KernelFault(code === 'ELOOP' ? 'permission-denied' : 'unavailable');
  }
}
