import { readFile } from 'node:fs/promises';
import { makeError } from '@pet/contracts';
import { validateManifest } from '@pet/contracts/validation';
import { PostTurnControlQueue } from '@pet/companion-runtime';
import type { PluginContext } from '@pet/plugin-sdk';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  createHostTools,
  type AgentAvailableModel,
  type AgentModelBridgePort,
} from './host-tools.js';
import { createAgentTools, createAgentToolsPlugin, type AgentToolsPorts } from './index.js';
import { testRuntime } from './test-helpers.js';

const first = {
  connectorId: 'pet.model-connection-magpie/magpie',
  modelId: 'group/starter',
  label: 'Starter',
  source: 'handoff',
  catalogRevision: 'catalog-3',
  capabilities: { contextWindow: 100_000, maxOutputTokens: 4096, supportsImages: true },
} satisfies AgentAvailableModel;
const second = {
  connectorId: 'pet.model-connection-manual/manual',
  modelId: 'custom-model',
  label: 'Custom model',
  source: 'saved-provider',
  capabilities: { supportsImages: false, supportsImageGeneration: true },
} satisfies AgentAvailableModel;

function modelBridge() {
  return {
    listModels: vi
      .fn<AgentModelBridgePort['listModels']>()
      .mockResolvedValue({ ok: true, value: { active: first, models: [first, second] } }),
    validateSwitch: vi
      .fn<AgentModelBridgePort['validateSwitch']>()
      .mockImplementation(async (value) => ({
        ok: true,
        value,
      })),
    switchModel: vi
      .fn<AgentModelBridgePort['switchModel']>()
      .mockResolvedValue({ ok: true, value: null }),
  };
}

let runtime: Awaited<ReturnType<typeof testRuntime>>;
let model: ReturnType<typeof modelBridge>;
let controls: PostTurnControlQueue;

beforeEach(async () => {
  runtime = await testRuntime({ workspaceRoot: null });
  model = modelBridge();
  controls = new PostTurnControlQueue();
});

afterEach(() => runtime.close());

it('returns policy and catalog data without model gateway coupling', async () => {
  runtime.register(createHostTools(runtime.prompts, model, controls));
  expect(await runtime.invoke('workspace_info', {})).toEqual({
    ok: true,
    value: {
      workspaceRoot: null,
      preset: 'workspace-auto',
      scope: 'workspace-write',
      approval: 'auto-workspace',
      networkPolicy: 'allow',
    },
  });
  expect(await runtime.invoke('model_list', {})).toEqual({
    ok: true,
    value: { active: first, models: [first, second] },
  });
});

it('waits for an owner-confirmed workspace path and never applies a suggested path itself', async () => {
  runtime.register(createHostTools(runtime.prompts, model, controls));
  const pending = runtime.invoke('workspace_request_change', {
    reason: 'Work in the source directory',
    suggestedPath: '/suggested/source',
  });
  const prompt = await vi.waitFor(() => {
    expect(runtime.broker.listPrompts()).toHaveLength(1);
    return runtime.broker.listPrompts()[0]!;
  });
  expect(prompt).toMatchObject({
    kind: 'workspace-pick',
    question: 'Work in the source directory',
    suggestedPath: '/suggested/source',
  });
  expect(runtime.policy.view().workspaceRoot).toBeNull();
  expect(
    runtime.broker.answerPrompt({ promptId: prompt.promptId, workspacePath: '/owner/choice' }).ok,
  ).toBe(true);
  expect(await pending).toEqual({
    ok: true,
    value: { status: 'confirmed', workspacePath: '/owner/choice' },
  });
  expect(runtime.policy.view().workspaceRoot).toBeNull();
});

it('validates a switch now and only commits after draining the correct input', async () => {
  runtime.register(createHostTools(runtime.prompts, model, controls));
  const { connectorId, modelId, source, catalogRevision } = first;
  const request = { connectorId, modelId, source, catalogRevision };
  expect(await runtime.invoke('model_switch', request)).toEqual({
    ok: true,
    value: { status: 'scheduled', nextConnectorId: connectorId, nextModelId: modelId },
  });
  expect(model.validateSwitch).toHaveBeenCalledExactlyOnceWith(request);
  expect(model.switchModel).not.toHaveBeenCalled();
  await controls.drain('other-input');
  expect(model.switchModel).not.toHaveBeenCalled();
  await controls.drain(runtime.context.inputId);
  expect(model.switchModel).toHaveBeenCalledExactlyOnceWith(request);
});

it('does not enqueue an unavailable model and exposes failed deferred commits to the host', async () => {
  runtime.register(createHostTools(runtime.prompts, model, controls));
  const request = {
    connectorId: second.connectorId,
    modelId: second.modelId,
    source: second.source,
  };
  model.validateSwitch.mockResolvedValueOnce({ ok: false, error: makeError('model-missing') });
  expect(await runtime.invoke('model_switch', request)).toMatchObject({
    ok: false,
    error: { code: 'model-missing' },
  });
  await controls.drain(runtime.context.inputId);
  expect(model.switchModel).not.toHaveBeenCalled();

  model.switchModel.mockResolvedValueOnce({ ok: false, error: makeError('conflict') });
  expect(await runtime.invoke('model_switch', request)).toMatchObject({
    ok: true,
    value: { status: 'scheduled' },
  });
  await expect(controls.drain(runtime.context.inputId)).rejects.toThrow('errors.conflict');
});

it('rejects a scheduled model switch when the policy epoch changes before drain', async () => {
  const port = { enqueue: vi.fn(controls.enqueue.bind(controls)) };
  runtime.register(createHostTools(runtime.prompts, model, port));
  expect(
    await runtime.invoke('model_switch', {
      connectorId: second.connectorId,
      modelId: second.modelId,
    }),
  ).toMatchObject({ ok: true, value: { status: 'scheduled' } });
  const [, commit, isCurrent] = port.enqueue.mock.calls[0]!;
  expect(isCurrent).toEqual(expect.any(Function));
  const { workspaceRoot, scope, approval, revision } = runtime.policy.view();
  expect(
    await runtime.policy.update({
      workspaceRoot,
      scope,
      approval,
      networkPolicy: 'deny',
      expectedRevision: revision,
    }),
  ).toMatchObject({ ok: true });
  await expect(controls.drain(runtime.context.inputId)).rejects.toThrow('errors.cancelled');
  await expect(commit()).rejects.toThrow('errors.cancelled');
  expect(model.switchModel).not.toHaveBeenCalled();
});

it('publishes the manifest capability and registers definitions for the plugin lifetime', async () => {
  const manifest = JSON.parse(await readFile(new URL('../plugin.json', import.meta.url), 'utf8'));
  expect(validateManifest(manifest)).toMatchObject({
    ok: true,
    value: {
      id: 'pet.agent-tools',
      provides: [{ id: 'tools', capability: 'companion.agent.tools@1' }],
    },
  });
  const ports: AgentToolsPorts = {
    prompts: runtime.prompts,
    shell: {
      executionMode: 'local-host',
      background: { promote: () => ({ ok: false, error: makeError('not-ready') }) },
      spillDir: process.cwd(),
      redactor: runtime.redactor,
    },
    model,
    postTurnControls: controls,
  };
  const methods: Parameters<PluginContext['provide']>[1][] = [];
  const effects: ReturnType<Parameters<PluginContext['effect']>[0]>[] = [];
  const context = {
    provide(provider, handlers) {
      expect(provider).toBe('tools');
      methods.push(handlers);
    },
    effect(factory) {
      effects.push(factory());
    },
  } satisfies Pick<PluginContext, 'provide' | 'effect'>;
  await createAgentToolsPlugin(ports, runtime.registry).activate(context as PluginContext);
  expect(methods).toHaveLength(1);
  expect(Object.keys(methods[0]!)).toEqual(['describe']);
  expect(runtime.registry.listTools().map(({ name }) => name)).toEqual(
    createAgentTools(ports).map(({ name }) => name),
  );
  expect(runtime.registry.listTools()).toHaveLength(12);
  await effects[0]?.();
  expect(runtime.registry.listTools()).toEqual([]);
});
