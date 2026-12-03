import type { JsonObject, ModelCapabilitiesMeta, Result } from '@pet/contracts';
import type { AgentToolDefinition, PostTurnControlQueue } from '@pet/companion-runtime';
import { KernelFault } from '@pet/host-kernel';
import { promptContext, type AgentInteractivePromptPort } from './interactive-tools.js';
import { checkEffect, failed, fitsJson, objectInput, pathInput, tool } from './tool-helpers.js';

export interface AgentModelSelection {
  readonly connectorId: string;
  readonly modelId: string;
  /** Provider identity or connector-specific catalog source. */
  readonly source?: string;
  readonly catalogRevision?: string;
}

export interface AgentAvailableModel extends AgentModelSelection {
  readonly label: string;
  readonly capabilities?: ModelCapabilitiesMeta;
}

export interface AgentModelCatalog {
  readonly active: AgentAvailableModel | null;
  readonly models: readonly AgentAvailableModel[];
}

export interface AgentModelBridgePort {
  listModels(): Promise<Result<AgentModelCatalog>>;
  /** Resolve the requested catalog entry against current availability without changing state. */
  validateSwitch(selection: AgentModelSelection): Promise<Result<AgentModelSelection>>;
  /** Revalidate the binding and commit it after the reply and foreground lock have settled. */
  switchModel(selection: AgentModelSelection): Promise<Result<null>>;
}

export type AgentPostTurnPort = Pick<PostTurnControlQueue, 'enqueue'>;

function modelValue(model: AgentAvailableModel): JsonObject {
  const { connectorId, modelId, source, catalogRevision, label, capabilities } = model;
  const metadata: JsonObject = {};
  if (capabilities) {
    for (const key of [
      'contextWindow',
      'maxOutputTokens',
      'supportsImages',
      'supportsImageGeneration',
    ] as const) {
      const value = capabilities[key];
      if (value !== undefined) metadata[key] = value;
    }
  }
  return {
    connectorId,
    modelId,
    label,
    ...(source === undefined ? {} : { source }),
    ...(catalogRevision === undefined ? {} : { catalogRevision }),
    ...(capabilities === undefined ? {} : { capabilities: metadata }),
  };
}

const workspaceInfo: AgentToolDefinition = {
  name: 'workspace_info',
  description: 'Report the active workspace and permission settings.',
  inputSchema: objectInput(),
  interruptible: false,
  classify: () => ({
    riskTier: 'read-workspace',
    target: 'workspace',
    summary: 'Inspect workspace',
    detail: 'Read the active workspace and permission settings.',
  }),
  execute(_args, { policy: { workspaceRoot, preset, scope, approval, networkPolicy } }) {
    return { ok: true, value: { workspaceRoot, preset, scope, approval, networkPolicy } };
  },
};

function workspaceChange(prompts: AgentInteractivePromptPort): AgentToolDefinition {
  return tool<{ reason: string; suggestedPath?: string }>({
    name: 'workspace_request_change',
    commitsOnSuccess: true,
    description: 'Ask the owner to choose a workspace with the host’s native directory picker.',
    inputSchema: objectInput(
      {
        reason: { type: 'string', minLength: 1, maxLength: 2048 },
        suggestedPath: pathInput,
      },
      ['reason'],
    ),
    interruptible: true,
    classify: ({ reason, suggestedPath }) => ({
      riskTier: 'host-effect',
      target: suggestedPath ?? 'workspace',
      summary: 'Request a workspace change',
      detail: reason,
    }),
    async execute({ reason, suggestedPath }, context) {
      if (!reason.trim()) return failed('invalid-input');
      if (context.signal.aborted) return failed('cancelled');
      const result = await prompts.requestInteractivePrompt(
        {
          ...promptContext(context),
          kind: 'workspace-pick',
          question: reason,
          ...(suggestedPath === undefined ? {} : { suggestedPath }),
        },
        context.signal,
      );
      if (!result.ok) return result;
      if (!('workspacePath' in result.value)) return failed('unavailable');
      return {
        ok: true,
        value: { status: 'confirmed', workspacePath: result.value.workspacePath },
      };
    },
  });
}

function modelList(models: AgentModelBridgePort): AgentToolDefinition {
  return tool<{ offset?: number }>({
    name: 'model_list',
    description:
      'List the active model and available models. Pass the returned nextOffset if the catalog spans multiple pages.',
    inputSchema: objectInput({
      offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    }),
    interruptible: true,
    classify: () => ({
      riskTier: 'read-workspace',
      target: 'models',
      summary: 'List available models',
      detail: 'Read the active model and available connectors’ catalogs.',
    }),
    async execute({ offset = 0 }, context) {
      const result = await models.listModels();
      if (context.signal.aborted) return failed('cancelled');
      if (!result.ok) return result;
      const active = result.value.active === null ? null : modelValue(result.value.active);
      const items: JsonObject[] = [];
      for (const model of result.value.models.slice(offset)) {
        items.push(modelValue(model));
        if (!fitsJson({ active, models: items, nextOffset: Number.MAX_SAFE_INTEGER })) {
          items.pop();
          break;
        }
      }
      const nextOffset = offset + items.length;
      if (nextOffset < result.value.models.length && items.length === 0)
        return failed('quota-exceeded');
      return {
        ok: true,
        value: {
          active,
          models: items,
          ...(nextOffset < result.value.models.length ? { nextOffset } : {}),
        },
      };
    },
  });
}

function modelSwitch(
  models: AgentModelBridgePort,
  controls: AgentPostTurnPort,
): AgentToolDefinition {
  const modelId = { type: 'string', minLength: 1, maxLength: 256 };
  return tool<AgentModelSelection>({
    name: 'model_switch',
    description:
      'Validate an available model and schedule a switch after the current reply is committed.',
    inputSchema: objectInput(
      {
        connectorId: pathInput,
        modelId,
        source: modelId,
        catalogRevision: modelId,
      },
      ['connectorId', 'modelId'],
    ),
    interruptible: true,
    classify: ({ connectorId, modelId, source, catalogRevision }) => ({
      riskTier: 'host-effect',
      target: connectorId + ' / ' + modelId,
      summary: 'Switch model after this reply',
      detail: [source, catalogRevision].filter((part) => part !== undefined).join(' / '),
    }),
    async execute(args, context) {
      checkEffect(context);
      const checked = await models.validateSwitch(args);
      checkEffect(context);
      if (!checked.ok) return checked;
      const binding = Object.freeze({ ...checked.value });
      controls.enqueue(
        context.inputId,
        async () => {
          checkEffect(context);
          const saved = await models.switchModel(binding);
          if (!saved.ok) throw new KernelFault(saved.error.code);
        },
        context.isPolicyCurrent,
      );
      return {
        ok: true,
        value: {
          status: 'scheduled',
          nextConnectorId: binding.connectorId,
          nextModelId: binding.modelId,
        },
      };
    },
  });
}

export function createHostTools(
  prompts: AgentInteractivePromptPort,
  models: AgentModelBridgePort,
  controls: AgentPostTurnPort,
): readonly AgentToolDefinition[] {
  return [
    workspaceInfo,
    workspaceChange(prompts),
    modelList(models),
    modelSwitch(models, controls),
  ];
}
