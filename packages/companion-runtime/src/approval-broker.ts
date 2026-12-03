import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import {
  makeError,
  type AgentApprovalDecisionCommand,
  type AgentApprovalPrompt,
  type AgentAuditEntry,
  type AgentAuditPage,
  type AgentInteractivePrompt,
  type AgentNetworkPolicy,
  type AgentPermissionPolicyView,
  type AgentPromptAnswerCommand,
  type KernelErrorCode,
  type Result,
} from '@pet/contracts';
import {
  validateAgentApprovalDecisionCommand,
  validateAgentApprovalPrompt,
  validateAgentAuditEntry,
  validateAgentInteractivePrompt,
  validateAgentPromptAnswerCommand,
} from '@pet/contracts/validation';
import { KernelFault, SecretRedactor } from '@pet/host-kernel';
import type { AgentPermissionPolicyManager } from './agent-policy.js';

export type AgentAuditRecord = Omit<AgentAuditEntry, 'id' | 'at' | 'targetHash'> & {
  readonly target?: string;
};

type AuditSubject = Omit<AgentAuditRecord, 'event' | 'errorCode'>;
type AuditEvent = AgentAuditEntry['event'];

export interface AgentAuditLogOptions {
  readonly capacity?: number;
  /** An append-only file in a host-controlled directory, independent of the workspace. */
  readonly jsonlPath?: string;
  readonly redactor?: SecretRedactor;
  readonly onPersistenceError?: (error: KernelFault) => void;
}

const auditReadBlockBytes = 16 * 1024;
const auditLineBytes = 2048;
const newline = 0x0a;
const failure = (code: KernelErrorCode): Extract<Result<never>, { ok: false }> => ({
  ok: false,
  error: makeError(code),
});

export class AgentAuditLog {
  readonly redactor: SecretRedactor;
  readonly #capacity: number;
  readonly #key = randomBytes(32);
  readonly #records: { entry: AgentAuditEntry; cursor: string }[] = [];
  #persistenceFailures = 0;
  #needsSeparator = false;

  constructor(private readonly options: AgentAuditLogOptions = {}) {
    this.#capacity = options.capacity ?? 1024;
    if (!Number.isSafeInteger(this.#capacity) || this.#capacity < 1 || this.#capacity > 10_000)
      throw new KernelFault('invalid-input');
    this.redactor = options.redactor ?? new SecretRedactor();
    if (options.jsonlPath !== undefined) this.load(options.jsonlPath);
  }

  get persistenceFailures(): number {
    return this.#persistenceFailures;
  }

  private persistenceFailed(): void {
    this.#persistenceFailures++;
    try {
      this.options.onPersistenceError?.(new KernelFault('unavailable'));
    } catch {
      // An observer cannot change whether a policy commit or audit write took effect.
    }
  }

  private load(file: string): void {
    let fd: number;
    try {
      fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.persistenceFailed();
      return;
    }
    const recent: AgentAuditEntry[] = [];
    const ids = new Set<string>();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let suffix: Buffer | null = Buffer.alloc(0);
    const collect = () => {
      if (!suffix?.length) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(decoder.decode(suffix)) as unknown;
      } catch {
        return;
      }
      const checked = validateAgentAuditEntry(parsed);
      if (!checked.ok || ids.has(checked.value.id) || this.redactor.containsValue(checked.value))
        return;
      ids.add(checked.value.id);
      recent.push(checked.value);
    };
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile()) throw new KernelFault('unavailable');
      let offset = stat.size;
      while (offset > 0 && recent.length < this.#capacity) {
        const block = Buffer.allocUnsafe(Math.min(auditReadBlockBytes, offset));
        offset -= block.length;
        if (readSync(fd, block, 0, block.length, offset) !== block.length)
          throw new KernelFault('unavailable');
        if (offset + block.length === stat.size) this.#needsSeparator = block.at(-1) !== newline;
        let end = block.length;
        while (recent.length < this.#capacity) {
          const split = end > 0 ? block.lastIndexOf(newline, end - 1) : -1;
          const fragment = block.subarray(split + 1, end);
          suffix =
            suffix && suffix.length + fragment.length <= auditLineBytes
              ? Buffer.concat([fragment, suffix])
              : null;
          if (split < 0) break;
          collect();
          suffix = Buffer.alloc(0);
          end = split;
        }
      }
      if (recent.length < this.#capacity) collect();
    } catch {
      this.persistenceFailed();
    } finally {
      closeSync(fd);
    }
    for (const entry of recent.reverse()) this.remember(entry);
  }

  private remember(entry: AgentAuditEntry): void {
    const cursor = createHmac('sha256', this.#key)
      .update('cursor\0')
      .update(entry.id)
      .digest('base64url');
    this.#records.push({ entry: Object.freeze(entry), cursor });
    if (this.#records.length > this.#capacity) this.#records.shift();
  }

  append(record: AgentAuditRecord): Result<AgentAuditEntry> {
    const { target, ...metadata } = record;
    const checked = validateAgentAuditEntry({
      ...metadata,
      id: randomUUID(),
      at: Date.now(),
      ...(target === undefined
        ? {}
        : {
            targetHash: createHmac('sha256', this.#key)
              .update('target\0')
              .update(target)
              .digest('hex'),
          }),
    });
    if (!checked.ok) return checked;
    const entry = checked.value;
    if (this.redactor.containsValue(entry)) return failure('permission-denied');
    if (this.options.jsonlPath !== undefined) {
      try {
        const separator = this.#needsSeparator ? '\n' : '';
        appendFileSync(this.options.jsonlPath, `${separator}${JSON.stringify(entry)}\n`, {
          mode: 0o600,
        });
        this.#needsSeparator = false;
      } catch {
        this.#needsSeparator = true;
        this.persistenceFailed();
        return failure('unavailable');
      }
    }
    this.remember(entry);
    return { ok: true, value: entry };
  }

  /** Page the recent entries, newest first. Cursors are scoped to the current process. */
  page(cursor: string | null = null, limit = 50): AgentAuditPage {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw new KernelFault('invalid-input');
    const end =
      cursor === null
        ? this.#records.length
        : this.#records.findIndex((record) => record.cursor === cursor);
    if (end < 0) throw new KernelFault('conflict');
    const start = Math.max(0, end - limit);
    return {
      entries: this.#records
        .slice(start, end)
        .reverse()
        .map(({ entry }) => entry),
      next: start > 0 ? this.#records[start]!.cursor : null,
    };
  }
}

export type AgentApprovalRequest = Omit<
  AgentApprovalPrompt,
  'approvalId' | 'createdAt' | 'expiresAt'
> & {
  readonly callId?: string;
};

export type AgentApprovalOutcome = Result<null> & { readonly reason?: string };

export type AgentInteractiveRequest = Pick<
  AgentInteractivePrompt,
  'taskId' | 'inputId' | 'question'
> & {
  readonly policyEpoch: number;
  readonly callId?: string;
} & (
    | {
        readonly kind: 'ask-user';
        readonly options?: readonly string[];
        readonly allowFreeText?: boolean;
      }
    | { readonly kind: 'workspace-pick'; readonly suggestedPath?: string }
  );

export type AgentPromptResponse =
  | { readonly answer: string }
  | { readonly selectedOption: string }
  | { readonly workspacePath: string };

export interface AgentApprovalBrokerOptions {
  readonly policy: AgentPermissionPolicyManager;
  readonly audit: AgentAuditLog;
  readonly hasOwnerClient: () => boolean;
  readonly timeoutMs?: number;
}

export interface CompleteWorkspacePickOptions {
  readonly promptId: string;
  readonly workspacePath: string;
  readonly expectedRevision: number;
  readonly policyManager: AgentPermissionPolicyManager;
  readonly networkPolicy?: AgentNetworkPolicy;
}

type Settle<T> = (
  outcome: Result<T>,
  event: AuditEvent,
  options?: { readonly notify?: boolean; readonly committed?: boolean },
) => Result<null>;

interface Waiting<P, T> {
  readonly prompt: P;
  readonly policyEpoch: number;
  expired(): boolean;
  claim(): Settle<T> | undefined;
  readonly finish: Settle<T>;
}

export class AgentApprovalBroker {
  readonly policy: AgentPermissionPolicyManager;
  readonly audit: AgentAuditLog;
  readonly #approvals = new Map<string, Waiting<AgentApprovalPrompt, null>>();
  readonly #prompts = new Map<string, Waiting<AgentInteractivePrompt, AgentPromptResponse>>();
  readonly #listeners = new Set<() => void>();
  readonly #timeout: number;
  readonly #unsubscribePolicy: () => void;
  #epoch: number;
  #closed = false;
  #observerFailures = 0;

  constructor(private readonly options: AgentApprovalBrokerOptions) {
    this.policy = options.policy;
    this.audit = options.audit;
    this.#epoch = this.policy.view().policyEpoch;
    this.#timeout = options.timeoutMs ?? 120_000;
    if (!Number.isSafeInteger(this.#timeout) || this.#timeout < 1 || this.#timeout > 2_147_483_647)
      throw new KernelFault('invalid-input');
    this.#unsubscribePolicy = this.policy.subscribe(({ policyEpoch }) =>
      this.invalidateEpoch(policyEpoch),
    );
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  get observerFailures(): number {
    return this.#observerFailures;
  }

  listApprovals(): readonly AgentApprovalPrompt[] {
    return [...this.#approvals.values()].map(({ prompt }) => prompt);
  }

  listPrompts(): readonly AgentInteractivePrompt[] {
    return [...this.#prompts.values()].map(({ prompt }) => prompt);
  }

  requestApproval(
    request: AgentApprovalRequest,
    signal?: AbortSignal,
  ): Promise<AgentApprovalOutcome> {
    const { callId, ...body } = request;
    const approvalId = randomUUID();
    const checked = validateAgentApprovalPrompt({ ...body, approvalId, ...this.lifetime() });
    if (!checked.ok) return Promise.resolve(checked);
    const { taskId, inputId, toolName, riskTier, policyEpoch, target } = checked.value;
    return this.wait(
      this.#approvals,
      approvalId,
      Object.freeze(checked.value),
      {
        taskId,
        inputId,
        toolName,
        riskTier,
        policyEpoch,
        target,
        approvalId,
        ...(callId === undefined ? {} : { callId }),
      },
      signal,
    );
  }

  requestPrompt(
    request: AgentInteractiveRequest,
    signal?: AbortSignal,
  ): Promise<Result<AgentPromptResponse>> {
    const { callId, policyEpoch, ...body } = request;
    const promptId = randomUUID();
    const checked = validateAgentInteractivePrompt({ ...body, promptId, ...this.lifetime() });
    if (!checked.ok) return Promise.resolve(checked);
    const { taskId, inputId, kind, options, suggestedPath, question } = checked.value;
    if (options) Object.freeze(options);
    return this.wait(
      this.#prompts,
      promptId,
      Object.freeze(checked.value),
      {
        taskId,
        inputId,
        policyEpoch,
        toolName: kind === 'ask-user' ? 'ask_user' : 'workspace_request_change',
        riskTier: kind === 'ask-user' ? 'read-workspace' : 'host-effect',
        target: suggestedPath ?? question,
        ...(callId === undefined ? {} : { callId }),
      },
      signal,
    );
  }

  decideApproval(command: AgentApprovalDecisionCommand): Result<null> {
    const checked = validateAgentApprovalDecisionCommand(command);
    if (!checked.ok) return checked;
    const { approvalId, actionDigest, policyEpoch, approved, reason } = checked.value;
    const pending = this.#approvals.get(approvalId);
    if (
      !pending ||
      pending.prompt.actionDigest !== actionDigest ||
      pending.policyEpoch !== policyEpoch
    )
      return failure('permission-denied');
    const error = this.decisionError(pending);
    if (error) return failure(error);
    if (this.audit.redactor.containsValue(pending.prompt)) return failure('permission-denied');
    if (approved) return pending.finish({ ok: true, value: null }, 'approved');
    const outcome: AgentApprovalOutcome = {
      ...failure('permission-denied'),
      ...(reason === undefined ? {} : { reason: this.audit.redactor.redact(reason) }),
    };
    return pending.finish(outcome, 'denied');
  }

  /** Only the trusted owner endpoint can submit a native picker receipt. */
  answerPrompt(command: AgentPromptAnswerCommand): Result<null> {
    const checked = validateAgentPromptAnswerCommand(command);
    if (!checked.ok) return checked;
    const { promptId, cancelled, workspacePath, answer, selectedOption } = checked.value;
    const pending = this.#prompts.get(promptId);
    if (!pending) return failure('permission-denied');
    const error = this.decisionError(pending);
    if (error) return failure(error);
    if (cancelled) return pending.finish(failure('cancelled'), 'cancelled');

    const prompt = pending.prompt;
    let value: AgentPromptResponse;
    if (prompt.kind === 'workspace-pick' && workspacePath !== undefined) value = { workspacePath };
    else if (
      prompt.kind === 'ask-user' &&
      selectedOption !== undefined &&
      prompt.options?.includes(selectedOption)
    )
      value = { selectedOption };
    else if (prompt.kind === 'ask-user' && answer !== undefined && prompt.allowFreeText !== false)
      value = { answer };
    else return failure('invalid-input');
    if (this.audit.redactor.containsValue(value)) return failure('permission-denied');
    return pending.finish({ ok: true, value }, 'approved');
  }

  /** Commit a trusted native picker selection and settle its prompt in the same policy update. */
  async completeWorkspacePick({
    promptId,
    workspacePath,
    expectedRevision,
    policyManager,
    networkPolicy,
  }: CompleteWorkspacePickOptions): Promise<Result<AgentPermissionPolicyView>> {
    if (policyManager !== this.policy) return failure('invalid-input');
    const checked = validateAgentPromptAnswerCommand({ promptId, workspacePath });
    if (!checked.ok) return checked;
    const pending = this.#prompts.get(promptId);
    if (pending?.prompt.kind !== 'workspace-pick') return failure('permission-denied');

    const value = { workspacePath };
    const current = policyManager.view();
    return policyManager.update(
      {
        scope: current.scope,
        approval: current.approval,
        networkPolicy: networkPolicy ?? current.networkPolicy,
        workspaceRoot: workspacePath,
        expectedRevision,
      },
      () => {
        if (this.#prompts.get(promptId) !== pending) return failure('cancelled');
        const error = this.decisionError(pending);
        if (error) return failure(error);
        if (this.audit.redactor.containsValue(value)) return failure('permission-denied');
        // An accepted owner decision is consumed once, including during an async save.
        const settle = pending.claim();
        if (!settle) return failure('permission-denied');
        return {
          ok: true,
          value: (result) => {
            if (!result.ok) {
              settle(result, 'failed');
              return;
            }
            this.invalidatePendingEpoch(result.value.policyEpoch, promptId);
            settle({ ok: true, value }, 'approved', { committed: true });
          },
        };
      },
    );
  }

  invalidateEpoch(nextEpoch: number, options?: { readonly preservePromptId?: string }): void {
    if (this.invalidatePendingEpoch(nextEpoch, options?.preservePromptId)) this.notify();
  }

  private invalidatePendingEpoch(nextEpoch: number, preservePromptId?: string): boolean {
    if (nextEpoch <= this.#epoch) return false;
    this.#epoch = nextEpoch;
    let changed = false;
    for (const pending of this.pending()) {
      if (pending.policyEpoch === nextEpoch) continue;
      const { prompt } = pending;
      if ('promptId' in prompt && prompt.promptId === preservePromptId) continue;
      pending.finish(failure('cancelled'), 'cancelled', { notify: false });
      changed = true;
    }
    return changed;
  }

  cancelTask(taskId: string): void {
    for (const pending of this.pending())
      if (pending.prompt.taskId === taskId) pending.finish(failure('cancelled'), 'cancelled');
  }

  /** The owner transport calls this on connection changes to withdraw an empty chair immediately. */
  ownerClientsChanged(): void {
    if (!this.hasOwner()) this.withdraw();
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#unsubscribePolicy();
    this.withdraw();
    this.#listeners.clear();
  }

  private lifetime(): Pick<AgentApprovalPrompt, 'createdAt' | 'expiresAt'> {
    const createdAt = Date.now();
    return { createdAt, expiresAt: createdAt + this.#timeout };
  }

  private pending() {
    return [...this.#approvals.values(), ...this.#prompts.values()];
  }

  private withdraw(): void {
    for (const pending of this.pending()) pending.finish(failure('unavailable'), 'denied');
  }

  private hasOwner(): boolean {
    try {
      return !this.#closed && this.options.hasOwnerClient() === true;
    } catch {
      return false;
    }
  }

  private current(epoch: number): boolean {
    return epoch === this.#epoch && epoch === this.policy.view().policyEpoch;
  }

  private decisionError(pending: {
    policyEpoch: number;
    expired(): boolean;
  }): KernelErrorCode | undefined {
    if (!this.current(pending.policyEpoch)) return 'permission-denied';
    if (pending.expired()) return 'timeout';
    if (!this.hasOwner()) {
      this.withdraw();
      return 'unavailable';
    }
    return undefined;
  }

  private notify(): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener();
      } catch {
        this.#observerFailures++;
      }
    }
  }

  private wait<P extends AgentApprovalPrompt | AgentInteractivePrompt, T>(
    queue: Map<string, Waiting<P, T>>,
    id: string,
    prompt: P,
    subject: AuditSubject,
    signal: AbortSignal | undefined,
  ): Promise<Result<T>> {
    const requested = this.audit.append({ ...subject, event: 'requested' });
    if (!requested.ok) return Promise.resolve(requested);
    const denied = (errorCode: KernelErrorCode, event: AuditEvent = 'denied'): Result<T> => {
      const saved = this.audit.append({ ...subject, event, errorCode });
      return saved.ok ? failure(errorCode) : saved;
    };
    if (!this.hasOwner()) return Promise.resolve(denied('unavailable'));
    if (signal?.aborted || !this.current(subject.policyEpoch))
      return Promise.resolve(denied('cancelled', 'cancelled'));
    if (this.audit.redactor.containsValue(prompt))
      return Promise.resolve(denied('permission-denied'));
    const remaining = prompt.expiresAt - Date.now();
    if (remaining <= 0) return Promise.resolve(denied('timeout', 'expired'));
    const deadline = performance.now() + remaining;

    return new Promise((resolve) => {
      let claimed = false;
      const settle: Settle<T> = (outcome, event, { notify = true, committed = false } = {}) => {
        queue.delete(id);
        const audited = this.audit.append({
          ...subject,
          event,
          ...(outcome.ok ? {} : { errorCode: outcome.error.code }),
        });
        resolve(audited.ok || committed ? outcome : audited);
        if (notify) this.notify();
        return audited.ok || committed ? { ok: true, value: null } : audited;
      };
      const claim = () => {
        if (claimed) return undefined;
        claimed = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        return settle;
      };
      const finish: Settle<T> = (outcome, event, options) =>
        claim()?.(outcome, event, options) ?? failure('permission-denied');
      const abort = () => finish(failure('cancelled'), 'cancelled');
      const timer = setTimeout(() => finish(failure('timeout'), 'expired'), remaining);
      queue.set(id, {
        prompt,
        policyEpoch: subject.policyEpoch,
        expired: () => performance.now() >= deadline || Date.now() >= prompt.expiresAt,
        claim,
        finish,
      });
      signal?.addEventListener('abort', abort, { once: true });
      this.notify();
    });
  }
}
