import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentPermissionPolicyView } from '@pet/contracts';
import {
  AgentApprovalBroker,
  AgentAuditLog,
  AgentPermissionPolicyManager,
  AgentToolRegistry,
  type AgentToolDefinition,
} from '@pet/companion-runtime';
import type { AgentInteractivePromptPort } from './interactive-tools.js';

export async function testDirectories() {
  const cache = fileURLToPath(new URL('../.cache', import.meta.url));
  await mkdir(cache, { recursive: true });
  const parent = await realpath(cache);
  const temporary = await mkdtemp(path.join(parent, 'test-'));
  const root = path.join(temporary, 'workspace');
  const outside = path.join(temporary, 'outside');
  await mkdir(root);
  await mkdir(outside);
  return {
    root,
    outside,
    async close() {
      const resolved = await realpath(temporary);
      if (path.dirname(resolved) !== parent)
        throw new Error('Refusing to remove a foreign directory.');
      await rm(resolved, { recursive: true });
    },
  };
}

type TestPolicy = Pick<AgentPermissionPolicyView, 'workspaceRoot'> &
  Partial<Pick<AgentPermissionPolicyView, 'scope' | 'approval' | 'networkPolicy'>>;

export async function testRuntime(policyView: TestPolicy, hasOwnerClient = () => true) {
  const policy = new AgentPermissionPolicyManager();
  const updated = await policy.update({
    workspaceRoot: policyView.workspaceRoot,
    scope: policyView.scope ?? 'workspace-write',
    approval: policyView.approval ?? 'auto-workspace',
    networkPolicy: policyView.networkPolicy ?? 'allow',
    expectedRevision: policy.view().revision,
    ...(policyView.scope === 'full-access' ? { confirmFullAccess: true } : {}),
  });
  if (!updated.ok) throw new Error(updated.error.code);
  const audit = new AgentAuditLog();
  const broker = new AgentApprovalBroker({ policy, audit, hasOwnerClient });
  const prompts: AgentInteractivePromptPort = {
    requestInteractivePrompt: (request, signal) => broker.requestPrompt(request, signal),
  };
  const registry = new AgentToolRegistry({ approvals: broker });
  const controller = new AbortController();
  const context = { taskId: 'test-task', inputId: 'test-input', signal: controller.signal };
  return {
    policy,
    audit,
    broker,
    prompts,
    redactor: audit.redactor,
    registry,
    controller,
    context: { ...context, callId: 'test-call', policy: policy.view() },
    register(tools: readonly AgentToolDefinition[]) {
      for (const definition of tools) registry.register(definition);
    },
    invoke(name: string, args: unknown) {
      return registry.invoke(name, args, context);
    },
    close() {
      controller.abort();
      broker.close();
    },
  };
}
