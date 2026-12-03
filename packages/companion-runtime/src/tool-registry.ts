import { createHash, randomUUID } from 'node:crypto';
import {
  AGENT_TOOL_RISK_TIERS,
  COMPANION_MATERIAL_IMAGE_MAX_BYTES,
  COMPANION_MATERIAL_IMAGE_TYPES,
  COMPANION_MATERIAL_MAX_PARTS,
  isCompanionRecordId,
  makeError,
  type AgentPermissionPolicyView,
  type AgentToolActivityView,
  type AgentToolRiskTier,
  type JsonObject,
  type JsonSchema,
  type JsonValue,
  type KernelError,
  type KernelErrorCode,
  type Result,
} from '@pet/contracts';
import { jsonPreflight, schemaValidator } from '@pet/contracts/validation';
import { KernelFault, type SecretRedactor } from '@pet/host-kernel';
import { evaluateAgentAction } from './agent-policy.js';
import type { AgentApprovalBroker, AgentAuditRecord } from './approval-broker.js';

export interface AgentToolInvocationContext {
  readonly taskId: string;
  readonly inputId: string;
  readonly signal: AbortSignal;
}

export interface AgentToolExecutionContext extends AgentToolInvocationContext {
  readonly callId: string;
  readonly policy: AgentPermissionPolicyView;
  /** Provided by the registry. Check synchronously before an external effect. */
  readonly isPolicyCurrent?: () => boolean;
}

export interface AgentToolAssessment {
  readonly riskTier: AgentToolRiskTier;
  readonly target: string;
  readonly summary: string;
  readonly detail: string;
  readonly destructive?: boolean;
  /** True only when a process sandbox enforces the workspace boundary. */
  readonly processIsolated?: boolean;
}

export interface AgentToolImage {
  readonly mediaType: (typeof COMPANION_MATERIAL_IMAGE_TYPES)[number];
  readonly bytes: Uint8Array;
}

export type AgentToolResult =
  | { readonly ok: true; readonly value: JsonValue; readonly images?: readonly AgentToolImage[] }
  | { readonly ok: false; readonly error: KernelError; readonly reason?: string };

export interface AgentToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  readonly interruptible: boolean;
}

export interface AgentToolDefinition<Args extends object = JsonObject> extends AgentToolDescriptor {
  /** The tool can succeed only after its effect has committed. Report that receipt even if audit degrades. */
  readonly commitsOnSuccess?: boolean;
  /** Classifiers only inspect. They can run again after an approval. */
  classify(
    args: Readonly<Args>,
    context: AgentToolExecutionContext,
  ): AgentToolAssessment | Promise<AgentToolAssessment>;
  /** Use the assessed target and the captured policy. Observe signal for interruptible work. */
  execute(
    args: Readonly<Args>,
    context: AgentToolExecutionContext,
    assessment: AgentToolAssessment,
  ): AgentToolResult | Promise<AgentToolResult>;
}

export interface AgentToolRegistryOptions {
  readonly approvals: AgentApprovalBroker;
  readonly onActivity?: (activity: AgentToolActivityView) => void;
}

interface RegisteredTool {
  readonly descriptor: AgentToolDescriptor;
  readonly lifetime: AbortController;
  readonly validate: (args: unknown) => Result<JsonObject>;
  readonly classify: AgentToolDefinition['classify'];
  readonly execute: AgentToolDefinition['execute'];
  readonly commitsOnSuccess: boolean;
}

type FailedToolResult = Extract<AgentToolResult, { ok: false }>;
const failed = (code: KernelErrorCode): FailedToolResult => ({ ok: false, error: makeError(code) });

function freezeArgs(args: object): void {
  for (const value of Object.values(args))
    if (value !== null && typeof value === 'object') freezeArgs(value);
  Object.freeze(args);
}

function captureAssessment(assessment: AgentToolAssessment): AgentToolAssessment {
  const {
    riskTier,
    target,
    summary,
    detail,
    destructive = false,
    processIsolated = false,
  } = assessment;
  if (
    !AGENT_TOOL_RISK_TIERS.includes(riskTier) ||
    typeof target !== 'string' ||
    typeof detail !== 'string' ||
    typeof summary !== 'string' ||
    !summary.trim() ||
    typeof destructive !== 'boolean' ||
    typeof processIsolated !== 'boolean'
  )
    throw new KernelFault('invalid-input');
  return Object.freeze({ riskTier, target, summary, detail, destructive, processIsolated });
}

function checkedOutput(output: AgentToolResult, redactor: SecretRedactor): AgentToolResult {
  if (!output.ok) {
    const error = makeError(output.error.code, output.error.retryable === true);
    const reason = output.reason;
    if (reason === undefined) return { ok: false, error };
    if (typeof reason !== 'string' || reason.length > 2048) return failed('invalid-input');
    if (redactor.contains(reason)) return failed('permission-denied');
    return { ok: false, error, reason };
  }

  const checked = jsonPreflight(output.value);
  if (!checked.ok)
    return failed(checked.code === 'bytes-exceeded' ? 'quota-exceeded' : 'invalid-input');
  if (redactor.containsValue(checked.value)) return failed('permission-denied');
  if (!output.images) return { ok: true, value: checked.value };
  if (output.images.length > COMPANION_MATERIAL_MAX_PARTS) return failed('quota-exceeded');
  const images: AgentToolImage[] = [];
  for (const { bytes, mediaType } of output.images) {
    if (
      !COMPANION_MATERIAL_IMAGE_TYPES.includes(mediaType) ||
      !(bytes instanceof Uint8Array) ||
      bytes.byteLength === 0
    )
      return failed('invalid-input');
    if (bytes.byteLength > COMPANION_MATERIAL_IMAGE_MAX_BYTES) return failed('quota-exceeded');
    const copy = new Uint8Array(bytes);
    if (redactor.containsBytes(copy)) return failed('permission-denied');
    images.push({ bytes: copy, mediaType });
  }
  return { ok: true, value: checked.value, images };
}

export class AgentToolRegistry {
  readonly #tools = new Map<string, RegisteredTool>();
  #observerFailures = 0;

  constructor(private readonly options: AgentToolRegistryOptions) {}

  register<Args extends object>(definition: AgentToolDefinition<Args>): () => void {
    const { name, description, interruptible } = definition;
    if (this.#tools.has(name)) throw new KernelFault('conflict');
    const schema = jsonPreflight(definition.inputSchema);
    if (
      !/^[A-Za-z0-9_-]{1,64}$/u.test(name) ||
      !description.trim() ||
      !schema.ok ||
      !schema.value ||
      typeof schema.value !== 'object' ||
      Array.isArray(schema.value) ||
      schema.value['type'] !== 'object' ||
      schema.value['$async'] !== undefined
    )
      throw new KernelFault('invalid-input');
    const descriptor = { name, description, interruptible, inputSchema: schema.value };
    if (this.options.approvals.audit.redactor.containsValue(descriptor))
      throw new KernelFault('permission-denied');
    const validate = schemaValidator<JsonObject>(schema.value);
    try {
      validate(null); // Compile at registration so unusable tools never enter the catalog.
    } catch {
      throw new KernelFault('invalid-input');
    }
    const classify = definition.classify.bind(definition);
    const execute = definition.execute.bind(definition);
    const entry: RegisteredTool = {
      descriptor,
      lifetime: new AbortController(),
      validate,
      classify: (args, ctx) => classify(args as Args, ctx),
      execute: (args, ctx, assessment) => execute(args as Args, ctx, assessment),
      commitsOnSuccess: definition.commitsOnSuccess === true,
    };
    this.#tools.set(name, entry);
    return () => {
      if (this.#tools.get(name) === entry) this.unregister(name);
    };
  }

  unregister(name: string): boolean {
    const entry = this.#tools.get(name);
    if (!entry) return false;
    this.#tools.delete(name);
    entry.lifetime.abort();
    return true;
  }

  listTools(): readonly AgentToolDescriptor[] {
    return [...this.#tools.values()].map(({ descriptor }) => structuredClone(descriptor));
  }

  get observerFailures(): number {
    return this.#observerFailures;
  }

  async invoke(
    name: string,
    rawArgs: unknown,
    invocation: AgentToolInvocationContext,
  ): Promise<AgentToolResult> {
    const tool = this.#tools.get(name);
    if (!tool) return failed('not-ready');
    const { taskId, inputId } = invocation;
    if (!isCompanionRecordId(taskId) || !isCompanionRecordId(inputId))
      return failed('invalid-input');
    const { approvals } = this.options;
    const { audit } = approvals;
    const callId = randomUUID();
    if (audit.redactor.containsValue({ taskId, inputId, callId, name }))
      return failed('permission-denied');
    const policy = approvals.policy.view();
    const isPolicyCurrent = () => policy.policyEpoch === approvals.policy.view().policyEpoch;
    const signal = AbortSignal.any([
      invocation.signal,
      tool.lifetime.signal,
      approvals.policy.epochSignal,
    ]);
    const context = Object.freeze({ taskId, inputId, callId, signal, policy, isPolicyCurrent });
    const stale = () => signal.aborted || !isPolicyCurrent();
    const startedAt = Date.now();
    let updatedAt = startedAt;
    let label = name;
    let subject: Omit<AgentAuditRecord, 'event' | 'errorCode'> | undefined;
    const emit = (status: AgentToolActivityView['status']) => {
      updatedAt = Math.max(updatedAt, Date.now());
      try {
        this.options.onActivity?.(
          Object.freeze({ callId, taskId, toolName: name, label, status, startedAt, updatedAt }),
        );
      } catch {
        this.#observerFailures++;
      }
    };
    const finish = (
      outcome: AgentToolResult,
      event?: AgentAuditRecord['event'],
    ): AgentToolResult => {
      if (event && subject) {
        const saved = audit.append({
          ...subject,
          event,
          ...(outcome.ok ? {} : { errorCode: outcome.error.code }),
        });
        if (!saved.ok && !(outcome.ok && tool.commitsOnSuccess)) {
          // The effect may have settled already. An audit failure cannot authorize a retry.
          outcome = { ok: false, error: makeError(saved.error.code, false) };
        }
      }
      emit(outcome.ok ? 'completed' : outcome.error.code === 'cancelled' ? 'cancelled' : 'failed');
      return outcome;
    };

    try {
      if (signal.aborted) return finish(failed('cancelled'));
      const checked = tool.validate(rawArgs);
      if (!checked.ok) return finish(checked);
      const args = checked.value;
      freezeArgs(args);
      const assess = async () => captureAssessment(await tool.classify(args, context));
      const assessment = await assess();
      const { riskTier, target, summary, detail } = assessment;
      subject = {
        callId,
        taskId,
        inputId,
        toolName: name,
        riskTier,
        target,
        policyEpoch: policy.policyEpoch,
      };
      const digest = (action: AgentToolAssessment) =>
        createHash('sha256')
          .update(JSON.stringify([callId, taskId, inputId, name, policy.policyEpoch, args, action]))
          .digest('hex');
      const actionDigest = digest(assessment);
      const hasSecret = audit.redactor.containsValue(assessment);
      if (!hasSecret) label = Array.from(summary).slice(0, 512).join('');
      const decision = evaluateAgentAction(policy, riskTier, assessment);

      if (decision !== 'ask' || hasSecret) {
        const requested = audit.append({ ...subject, event: 'requested' });
        if (!requested.ok) return finish(requested);
        if (hasSecret || decision === 'deny') return finish(failed('permission-denied'), 'denied');
      } else {
        emit('waiting-approval');
        const approved = await approvals.requestApproval(
          {
            callId,
            taskId,
            inputId,
            toolName: name,
            riskTier,
            target,
            summary,
            detail,
            actionDigest,
            policyEpoch: policy.policyEpoch,
          },
          signal,
        );
        if (!approved.ok) return finish(approved);
        if (stale()) return finish(failed('cancelled'), 'cancelled');
        if (digest(await assess()) !== actionDigest) return finish(failed('conflict'), 'failed');
      }

      if (stale()) return finish(failed('cancelled'), 'cancelled');
      const started = audit.append({ ...subject, event: 'started' });
      if (!started.ok) return finish(started);
      emit('running');
      if (stale()) return finish(failed('cancelled'), 'cancelled');
      const result = checkedOutput(await tool.execute(args, context, assessment), audit.redactor);
      return finish(
        result,
        result.ok ? 'completed' : result.error.code === 'cancelled' ? 'cancelled' : 'failed',
      );
    } catch (error) {
      const code = signal.aborted
        ? 'cancelled'
        : error instanceof KernelFault
          ? error.error.code
          : 'internal';
      return finish(failed(code), code === 'cancelled' ? 'cancelled' : 'failed');
    }
  }
}

export type PostTurnControlAction = () => void | Promise<void>;

export interface PostTurnControlEpochBinding {
  readonly expectedEpoch: number;
  readonly currentEpoch: () => number;
}

interface QueuedTurnControl {
  readonly action: PostTurnControlAction;
  readonly isCurrent: (() => boolean) | undefined;
}

interface TurnControls {
  readonly queued: QueuedTurnControl[];
  draining?: Promise<void>;
}

export class PostTurnControlQueue {
  readonly #turns = new Map<string, TurnControls>();

  hasPending(inputId?: string): boolean {
    return inputId === undefined ? this.#turns.size > 0 : this.#turns.has(inputId);
  }

  enqueue(
    inputId: string,
    action: PostTurnControlAction,
    binding?: PostTurnControlEpochBinding | (() => boolean),
  ): void {
    let isCurrent: (() => boolean) | undefined;
    if (typeof binding === 'function') isCurrent = binding;
    else if (binding) {
      const { expectedEpoch, currentEpoch } = binding;
      isCurrent = () => currentEpoch() === expectedEpoch;
    }
    const control = { action, isCurrent };
    const current = this.#turns.get(inputId);
    if (current) current.queued.push(control);
    else this.#turns.set(inputId, { queued: [control] });
  }

  /** Call after the reply is committed and the Harness has released the foreground turn. */
  drain(inputId: string): Promise<void> {
    const turn = this.#turns.get(inputId);
    if (!turn) return Promise.resolve();
    turn.draining ??= Promise.resolve().then(async () => {
      try {
        let control: QueuedTurnControl | undefined;
        while ((control = turn.queued.shift())) {
          if (control.isCurrent && !control.isCurrent()) throw new KernelFault('cancelled');
          await control.action();
        }
      } finally {
        this.#turns.delete(inputId);
      }
    });
    return turn.draining;
  }

  clear(inputId: string): void {
    const turn = this.#turns.get(inputId);
    if (turn?.draining) turn.queued.length = 0;
    else this.#turns.delete(inputId);
  }
}
