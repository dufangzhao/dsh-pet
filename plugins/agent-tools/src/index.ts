import { makeError } from '@pet/contracts';
import type { AgentToolDefinition, AgentToolRegistry } from '@pet/companion-runtime';
import { definePlugin, type PluginDefinition } from '@pet/plugin-sdk';
import { createFsTools } from './fs-tools.js';
import {
  createHostTools,
  type AgentModelBridgePort,
  type AgentPostTurnPort,
} from './host-tools.js';
import {
  createInteractiveTools,
  type AgentInteractivePromptPort,
  type AgentWebFetchOptions,
} from './interactive-tools.js';
import { createShellTool, type AgentShellOptions } from './shell-tool.js';

export type {
  AgentAvailableModel,
  AgentModelBridgePort,
  AgentModelCatalog,
  AgentModelSelection,
  AgentPostTurnPort,
} from './host-tools.js';
export type { AgentInteractivePromptPort, AgentWebFetchOptions } from './interactive-tools.js';
export type { ShellOutputRedactor } from './shell-output.js';
export type {
  AgentShellOptions,
  ShellSandboxExecutor,
  ShellBackgroundJob,
  ShellBackgroundPort,
  ShellCompleted,
} from './shell-tool.js';

export interface AgentToolsPorts {
  readonly prompts: AgentInteractivePromptPort;
  readonly shell: AgentShellOptions;
  readonly model: AgentModelBridgePort;
  readonly postTurnControls: AgentPostTurnPort;
  readonly web?: AgentWebFetchOptions;
}

export function createAgentTools(ports: AgentToolsPorts): readonly AgentToolDefinition[] {
  return [
    ...createFsTools(),
    createShellTool(ports.shell),
    ...createInteractiveTools(ports.prompts, ports.web),
    ...createHostTools(ports.prompts, ports.model, ports.postTurnControls),
  ];
}

export function createAgentToolsPlugin(
  ports?: AgentToolsPorts,
  registry?: Pick<AgentToolRegistry, 'register'>,
): PluginDefinition {
  return definePlugin({
    activate(context) {
      const tools = ports && createAgentTools(ports);
      context.provide('tools', {
        async describe() {
          if (!tools) return { ok: false, error: { ...makeError('not-ready', false) } };
          const catalog = tools.map(({ name, description, inputSchema, interruptible }) => ({
            name,
            description,
            inputSchema,
            interruptible,
          }));
          return { ok: true, tools: catalog };
        },
      });
      if (!registry || !tools) return;
      context.effect(() => {
        const unregister: Array<() => void> = [];
        try {
          for (const definition of tools) unregister.push(registry.register(definition));
        } catch (error) {
          for (const remove of unregister.reverse()) remove();
          throw error;
        }
        return () => {
          for (const remove of unregister.reverse()) remove();
        };
      });
    },
  });
}

export default createAgentToolsPlugin();
