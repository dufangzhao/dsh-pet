import { mkdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  errorMessage,
  isSkillName,
  makeError,
  type AgentPermissionPolicyView,
  type AgentSkillCatalogView,
  type AgentSkillToggleCommand,
  type AgentToolActivityView,
} from '@pet/contracts';
import {
  validateAgentPermissionPolicyUpdateCommand,
  validateAgentSkillCatalogEntry,
} from '@pet/contracts/validation';
import {
  AgentApprovalBroker,
  AgentAuditLog,
  AgentPermissionPolicyManager,
  AgentToolRegistry,
  PostTurnControlQueue,
  type CompanionPluginHost,
  type CompanionRuntime,
  type RuntimeAgentHost,
  type RuntimeAgentTurnOutcome,
} from '@pet/companion-runtime';
import { KernelFault, type SecretRedactor } from '@pet/host-kernel';
import type { AgentToolsPorts, ShellSandboxExecutor } from '@pet/agent-tools';
import {
  SKILL_READ_TOOL_NAME,
  SKILL_READ_TOOL_SCHEMA,
  SkillFilesystemRegistry,
} from '@pet/skill-filesystem';
import type { HarnessAgentTool } from '@pet/harness-cortico';
import type { ModelConnectionController } from './model-controller.js';
import { openAgentPolicyStore, readAgentFile, writeAgentFile } from './agent-files.js';
import { AgentShellJobs } from './agent-shell.js';

interface AgentControllerOptions {
  readonly root: string;
  readonly data: string;
  readonly host: CompanionPluginHost;
  readonly runtime: CompanionRuntime;
  readonly models: ModelConnectionController;
  readonly redactor: SecretRedactor;
  readonly desktopOwned: boolean;
  readonly shellSandbox: ShellSandboxExecutor;
  readonly builtinSkillsDir?: string;
  readonly userSkillsDir?: string;
  readonly onError?: (error: unknown) => void;
}

async function workspaceRoot(value: string | null): Promise<string | null> {
  if (value === null) return null;
  if (!path.isAbsolute(value)) throw new KernelFault('invalid-input');
  try {
    const directory = await realpath(value);
    if ((await stat(directory)).isDirectory()) return directory;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EACCES' || code === 'EPERM') throw new KernelFault('permission-denied');
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
  }
  throw new KernelFault('invalid-input');
}

async function builtinSkills(root: string): Promise<string> {
  for (const directory of ['skills', 'apps/desktop/dist/skills', '.agents/skills']) {
    const candidate = path.join(root, directory);
    if ((await stat(candidate, { throwIfNoEntry: false }))?.isDirectory()) return candidate;
  }
  return path.join(root, 'skills');
}

export class AgentController implements RuntimeAgentHost {
  readonly audit: AgentAuditLog;
  readonly approvals: AgentApprovalBroker;
  readonly tools: AgentToolRegistry;
  readonly toolPorts: AgentToolsPorts;
  private readonly controls: PostTurnControlQueue = new PostTurnControlQueue();
  private readonly shell: AgentShellJobs;
  private readonly activity = new Map<string, AgentToolActivityView>();
  private ownerClients = 0;
  private registry = new SkillFilesystemRegistry();
  private scannedWorkspace: string | null = null;
  private skillRevision = 0;
  private skillWork: Promise<void> = Promise.resolve();
  private readonly policyWrites = new Set<Promise<AgentPermissionPolicyView>>();
  private readonly off: Array<() => void> = [];
  private closed = false;

  static async open(options: AgentControllerOptions): Promise<AgentController> {
    const disabledFile = path.join(options.data, 'disabled-skills.json');
    const disabled = await readAgentFile(disabledFile);
    if (disabled !== undefined && (!Array.isArray(disabled) || !disabled.every(isSkillName)))
      throw new KernelFault('invalid-input');
    const policy = await AgentPermissionPolicyManager.open(
      await openAgentPolicyStore(options.data),
    );
    const userSkillsDir = options.userSkillsDir ?? path.join(options.data, 'skills');
    await mkdir(userSkillsDir, { recursive: true, mode: 0o700 });
    const controller = new AgentController(
      options,
      policy,
      new Set(disabled ?? []),
      disabledFile,
      userSkillsDir,
      options.builtinSkillsDir ?? (await builtinSkills(options.root)),
    );
    try {
      await controller.rescanSkills();
      return controller;
    } catch (error) {
      await controller.close();
      throw error;
    }
  }

  private constructor(
    private readonly options: AgentControllerOptions,
    readonly policy: AgentPermissionPolicyManager,
    private disabled: Set<string>,
    private readonly disabledFile: string,
    readonly userSkillsDir: string,
    readonly builtinSkillsDir: string,
  ) {
    this.audit = new AgentAuditLog({
      jsonlPath: path.join(options.data, 'agent-audit.jsonl'),
      redactor: options.redactor,
      ...(options.onError ? { onPersistenceError: options.onError } : {}),
    });
    this.approvals = new AgentApprovalBroker({
      policy,
      audit: this.audit,
      hasOwnerClient: () => this.ownerClients > 0,
    });
    let approvals = 0;
    let prompts = 0;
    this.off.push(
      this.approvals.subscribe(() => {
        const nextApprovals = this.approvals.listApprovals().length;
        const nextPrompts = this.approvals.listPrompts().length;
        if (nextApprovals !== approvals) options.runtime.notify('approval');
        if (nextPrompts !== prompts) options.runtime.notify('prompt');
        approvals = nextApprovals;
        prompts = nextPrompts;
      }),
    );
    this.off.push(
      policy.subscribe((next) => {
        options.runtime.notify('policy');
        if (next.workspaceRoot !== this.scannedWorkspace) {
          options.runtime.notify('skill');
          void this.rescanSkills().catch((error: unknown) => options.onError?.(error));
        }
      }),
    );
    this.tools = new AgentToolRegistry({
      approvals: this.approvals,
      onActivity: (activity) => {
        const prior = this.activity.get(activity.callId);
        // A promoted shell's physical completion now owns this activity row.
        if (!prior || prior.taskId === activity.taskId) this.publishActivity(activity);
      },
    });
    this.shell = new AgentShellJobs(options.host, policy, (callId, taskId, status) => {
      const prior = this.activity.get(callId);
      if (prior)
        this.publishActivity({
          ...prior,
          taskId,
          status,
          updatedAt: Math.max(prior.updatedAt, Date.now()),
        });
    });
    this.toolPorts = {
      prompts: {
        requestInteractivePrompt: (request, signal) => {
          const previous = request.callId && this.activity.get(request.callId);
          if (previous)
            this.publishActivity({
              ...previous,
              status: 'waiting-user',
              updatedAt: Math.max(previous.updatedAt, Date.now()),
            });
          return this.approvals.requestPrompt(request, signal);
        },
      },
      shell: options.desktopOwned
        ? {
            executionMode: 'local-host',
            background: this.shell,
            redactor: options.redactor,
            spillDir: ({ policy: { workspaceRoot } }) => {
              if (!workspaceRoot) throw new KernelFault('not-ready');
              return path.join(workspaceRoot, '.pet-tmp', 'shell');
            },
          }
        : { executionMode: 'sandbox-only', sandboxExecutor: options.shellSandbox },
      model: {
        listModels: () => options.models.listModels(),
        validateSwitch: (selection) => options.models.validateSwitch(selection),
        switchModel: (selection) => options.models.switchModel(selection, policy.epochSignal),
      },
      postTurnControls: this.controls,
    };
  }

  private publishActivity(activity: AgentToolActivityView): void {
    this.activity.set(activity.callId, activity);
    if (this.activity.size > 24) {
      const first = [...this.activity.values()].find(
        ({ status }) => status === 'completed' || status === 'failed' || status === 'cancelled',
      );
      if (first) this.activity.delete(first.callId);
    }
    this.options.runtime.notify('tool');
  }

  ownerClientsChanged(count: number): void {
    this.ownerClients = count;
    this.approvals.ownerClientsChanged();
  }

  pending() {
    return {
      pendingApprovals: this.approvals.listApprovals(),
      pendingPrompts: this.approvals.listPrompts(),
    };
  }

  snapshot(): ReturnType<NonNullable<RuntimeAgentHost['snapshot']>> {
    return {
      agentPolicy: this.policy.view(),
      ...this.pending(),
      toolActivity: [...this.activity.values()],
      skills: this.readSkills().skills,
      imageModels: this.options.models.imageCatalogView(),
    };
  }

  updatePolicy(input: unknown, completePromptId?: string): Promise<AgentPermissionPolicyView> {
    const update = this.savePolicy(input, completePromptId);
    this.policyWrites.add(update);
    const settled = () => this.policyWrites.delete(update);
    void update.then(settled, settled);
    return update;
  }

  private async savePolicy(
    input: unknown,
    completePromptId?: string,
  ): Promise<AgentPermissionPolicyView> {
    const checked = validateAgentPermissionPolicyUpdateCommand(input);
    if (!checked.ok) throw new KernelFault(checked.error.code);
    if (this.options.redactor.containsValue(checked.value))
      throw new KernelFault('permission-denied');
    const command = {
      ...checked.value,
      workspaceRoot: await workspaceRoot(checked.value.workspaceRoot),
    };
    if (this.closed) throw new KernelFault('not-ready');
    if (this.options.redactor.containsValue(command)) throw new KernelFault('permission-denied');
    const active = this.policy.view();
    if (command.expectedRevision !== active.revision) throw new KernelFault('conflict');
    let result;
    if (completePromptId === undefined) result = await this.policy.update(command);
    else {
      if (
        !command.workspaceRoot ||
        command.scope !== active.scope ||
        command.approval !== active.approval
      )
        throw new KernelFault('invalid-input');
      result = await this.approvals.completeWorkspacePick({
        promptId: completePromptId,
        workspacePath: command.workspaceRoot,
        expectedRevision: command.expectedRevision,
        policyManager: this.policy,
        networkPolicy: command.networkPolicy,
      });
    }
    if (!result.ok) throw new KernelFault(result.error.code);
    await this.skillWork;
    return result.value;
  }

  private withSkills<T>(run: () => Promise<T>): Promise<T> {
    const pending = this.skillWork.then(() => {
      if (this.closed) throw new KernelFault('not-ready');
      return run();
    });
    this.skillWork = pending.then(
      () => {},
      () => {},
    );
    return pending;
  }

  readSkills(): AgentSkillCatalogView {
    const skills =
      this.scannedWorkspace === this.policy.view().workspaceRoot
        ? this.registry.catalog(this.disabled).skills
        : [];
    return {
      skills: skills.filter((skill) => !this.options.redactor.containsValue(skill)),
      revision: this.skillRevision,
    };
  }

  rescanSkills(): Promise<AgentSkillCatalogView> {
    return this.withSkills(async () => {
      const { workspaceRoot } = this.policy.view();
      const registry = new SkillFilesystemRegistry();
      const { skills } = await registry.scan({
        ...(workspaceRoot ? { workspaceRoot } : {}),
        userSkillsDir: this.userSkillsDir,
        builtinSkillsDir: this.builtinSkillsDir,
      });
      if (workspaceRoot !== this.policy.view().workspaceRoot) throw new KernelFault('conflict');
      const revision = this.skillRevision + 1;
      // The catalog endpoint has its own envelope budget. Validate each bounded entry.
      if (skills.length > 128 || skills.some((entry) => !validateAgentSkillCatalogEntry(entry).ok))
        throw new KernelFault('quota-exceeded');
      this.scannedWorkspace = workspaceRoot;
      this.registry = registry;
      this.skillRevision = revision;
      this.options.runtime.notify('skill');
      return this.readSkills();
    });
  }

  toggleSkill({
    name,
    enabled,
    expectedRevision,
  }: AgentSkillToggleCommand): Promise<AgentSkillCatalogView> {
    return this.withSkills(async () => {
      const current = this.readSkills();
      if (expectedRevision !== current.revision) throw new KernelFault('conflict');
      const skill = current.skills.find((entry) => entry.name === name);
      if (!skill) throw new KernelFault('unavailable');
      if (skill.enabled === enabled) return current;
      const next = new Set(this.disabled);
      if (enabled) next.delete(name);
      else next.add(name);
      await writeAgentFile(this.disabledFile, [...next].sort());
      this.disabled = next;
      this.skillRevision++;
      this.options.runtime.notify('skill');
      return this.readSkills();
    });
  }

  registerSkillRead(): () => void {
    return this.tools.register<{ name: string; resource?: string; offset?: number }>({
      name: SKILL_READ_TOOL_NAME,
      description: 'Read a skill body or a resource. Continue a truncated read using nextOffset.',
      inputSchema: SKILL_READ_TOOL_SCHEMA,
      interruptible: true,
      classify: ({ name, resource }) => ({
        riskTier: 'read-workspace',
        target: resource ? name + '/' + resource : name,
        summary: 'Read skill ' + name,
        detail: resource ?? '',
      }),
      execute: async ({ name, resource, offset }, { signal, policy }) => {
        if (this.scannedWorkspace !== policy.workspaceRoot)
          return { ok: false, error: makeError('not-ready') };
        const options = {
          disabledNames: this.disabled,
          ...(offset === undefined ? {} : { offset }),
        };
        const result =
          resource === undefined
            ? this.registry.readSkillBody(name, options)
            : await this.registry.readSkillResource(name, resource, options);
        signal.throwIfAborted();
        return result.ok
          ? { ok: true, value: { ...result } }
          : { ok: false, error: makeError('unavailable'), reason: result.error };
      },
    });
  }

  bindOwnerInput({
    inputId,
    signal,
    skillHint,
  }: Parameters<NonNullable<RuntimeAgentHost['bindOwnerInput']>>[0]) {
    const descriptors = this.tools.listTools();
    const skillReader = descriptors.some(({ name }) => name === SKILL_READ_TOOL_NAME);
    const extraSystemSegments: { title: string; text: string }[] = [];
    if (skillReader && this.scannedWorkspace === this.policy.view().workspaceRoot) {
      const catalog = this.registry.formatCatalogPrompt(this.disabled);
      if (catalog && !this.options.redactor.contains(catalog)) {
        const title = 'Available skills';
        let text = '';
        for (const line of catalog.split('\n')) {
          if (text.length + line.length + 1 > 32768) {
            extraSystemSegments.push({ title, text });
            text = '';
          }
          text += (text ? '\n' : '') + line;
        }
        if (text) extraSystemSegments.push({ title, text });
      }
      if (skillHint) {
        const available = this.readSkills().skills.some(
          ({ name, enabled, valid }) => name === skillHint && enabled && valid,
        );
        extraSystemSegments.push({
          title: 'Requested skill',
          text: available
            ? `The owner requested the ${skillHint} skill. Load its body using skill_read.`
            : `The owner requested the ${skillHint} skill. It is unavailable. Explain this before proceeding.`,
        });
      }
    }
    const agentTools: HarnessAgentTool[] = descriptors.map((tool) => ({
      ...tool,
      invoke: async (args, invocation) => {
        const foreground = AbortSignal.any([signal, invocation.signal]);
        foreground.throwIfAborted();
        // These operations may outlive normal retirement. Until they return, interruption still aborts them.
        const continuing = tool.name === 'shell_exec' || tool.name === 'model_switch';
        const operation = continuing ? new AbortController() : undefined;
        const interrupt = () => operation?.abort();
        if (operation) foreground.addEventListener('abort', interrupt, { once: true });
        try {
          const result = await this.tools.invoke(tool.name, args, {
            taskId: inputId,
            inputId,
            signal: operation?.signal ?? foreground,
          });
          return {
            text: JSON.stringify(result.ok ? result.value : result),
            ...(result.ok && result.images ? { images: result.images } : {}),
          };
        } finally {
          if (operation) foreground.removeEventListener('abort', interrupt);
        }
      },
    }));
    return { extraSystemSegments, agentTools };
  }

  hasTurnControls(inputId?: string): boolean {
    return this.controls.hasPending(inputId);
  }

  async onTurnSettled(
    inputId: string,
    { status, replied }: RuntimeAgentTurnOutcome,
  ): Promise<void> {
    if (this.closed || status !== 'completed' || !replied) {
      this.controls.clear(inputId);
      return;
    }
    try {
      await this.controls.drain(inputId);
    } catch (cause) {
      const error = cause instanceof KernelFault ? cause.error : makeError('internal', false);
      this.options.onError?.(new KernelFault(error.code));
      await this.options.runtime.state('appendMessage', {
        id: 'agent-control-' + inputId,
        role: 'notice',
        text: '回合结束后的模型切换未能应用。' + errorMessage(error),
        inputId,
      });
    }
  }

  stopShell(taskId: string): Promise<boolean> {
    return this.shell.stop(taskId);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.approvals.close();
    for (const off of this.off) off();
    const [shell] = await Promise.allSettled([
      this.shell.close(),
      this.skillWork,
      Promise.allSettled(this.policyWrites),
    ]);
    if (shell?.status === 'rejected') throw shell.reason;
  }
}
