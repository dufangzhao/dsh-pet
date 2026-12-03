import { makeError, type JsonObject, type Result } from '@pet/contracts';
import {
  resolveWorkspacePath,
  type AgentToolAssessment,
  type AgentToolDefinition,
  type AgentToolExecutionContext,
  type AgentToolRegistry,
  type ImageModelProvider,
} from '@pet/companion-runtime';
import { KernelFault } from '@pet/host-kernel';
import { definePlugin, type PluginDefinition } from '@pet/plugin-sdk';
import { createImageGenerateTool } from './image-tool.js';
import { checkEffect, failed, ioFailure, objectInput, tool } from './tool-helpers.js';
import { validateAvatarPackDirectory, type AvatarPackValidation } from './validate-pack.js';

const chooseWorkspace = 'Choose a workspace before validating or installing avatars.';
const installUnavailable = '当前宿主未提供形象安装端口，无法安装形象包。';

/** A port supplied by the desktop host: it owns AvatarRegistry and `userData/avatars/`. */
export interface AvatarInstallRequest {
  /** Verified physical directory inside the active workspace. */
  readonly packDir: string;
  readonly activate: boolean;
}

export interface AvatarInstallOutcome {
  readonly avatarId: string;
  readonly activated: boolean;
}

export type AvatarInstallPort = (
  request: AvatarInstallRequest,
  signal: AbortSignal,
) => Promise<Result<AvatarInstallOutcome>>;

export interface AvatarToolsPorts {
  readonly imageProvider?: ImageModelProvider;
  readonly installAvatar?: AvatarInstallPort;
}

function workspaceAssessment(): AgentToolAssessment {
  return {
    riskTier: 'read-workspace',
    target: '',
    summary: chooseWorkspace,
    detail: chooseWorkspace,
  };
}

async function resolvePackDir(
  policy: AgentToolExecutionContext['policy'],
  requested: string,
): Promise<string> {
  const root = policy.workspaceRoot;
  if (root === null) throw new KernelFault('not-ready');
  return resolveWorkspacePath(root, requested);
}

function validationValue(validation: AvatarPackValidation): JsonObject {
  return {
    valid: validation.valid,
    ...(validation.avatarId === undefined ? {} : { avatarId: validation.avatarId }),
    ...(validation.renderer === undefined ? {} : { renderer: validation.renderer }),
    errors: [...validation.errors],
    warnings: [...validation.warnings],
    fileCount: validation.fileCount,
    totalBytes: validation.totalBytes,
  };
}

/** Keep the honest first failures inside the tool-result reason budget. */
function rejectionReason(errors: readonly string[]): string {
  const text = '形象包校验未通过：' + errors.slice(0, 6).join('；');
  return text.length > 2000 ? text.slice(0, 1999) + '…' : text;
}

const avatarValidate: AgentToolDefinition = tool<{ packDir: string }>({
  name: 'avatar_validate',
  description:
    'Validate an avatar.pack@1 directory inside the workspace: manifest schema, file tree, image headers, sprite grid sizes and SVG safety.',
  inputSchema: objectInput({ packDir: { type: 'string', minLength: 1, maxLength: 512 } }, [
    'packDir',
  ]),
  interruptible: true,
  async classify({ packDir }, context) {
    if (context.policy.workspaceRoot === null) return workspaceAssessment();
    return {
      riskTier: 'read-workspace',
      target: await resolvePackDir(context.policy, packDir),
      summary: 'Validate an avatar pack',
      detail: packDir,
    };
  },
  async execute({ packDir }, context, assessment) {
    if (context.policy.workspaceRoot === null) return failed('not-ready', chooseWorkspace);
    checkEffect(context);
    let resolved: string;
    try {
      resolved = await resolvePackDir(context.policy, packDir);
    } catch (error) {
      return ioFailure(error, context.signal);
    }
    if (resolved !== assessment.target)
      return failed('conflict', 'The target changed before execution.');
    let validation: AvatarPackValidation;
    try {
      validation = await validateAvatarPackDirectory(resolved, context.signal);
    } catch (error) {
      return ioFailure(error, context.signal);
    }
    return { ok: true, value: validationValue(validation) };
  },
});

function avatarInstall(ports: AvatarToolsPorts): AgentToolDefinition {
  return tool<{ packDir: string; activate?: boolean }>({
    name: 'avatar_install',
    description:
      'Validate an avatar pack again and install it through the desktop host. Installing is a destructive host effect and always asks the owner under workspace-write.',
    inputSchema: objectInput(
      {
        packDir: { type: 'string', minLength: 1, maxLength: 512 },
        activate: { type: 'boolean' },
      },
      ['packDir'],
    ),
    interruptible: true,
    async classify({ packDir }, context) {
      if (context.policy.workspaceRoot === null) return workspaceAssessment();
      return {
        riskTier: 'host-effect',
        destructive: true,
        target: await resolvePackDir(context.policy, packDir),
        summary: 'Install an avatar pack',
        detail: packDir,
      };
    },
    async execute(args, context, assessment) {
      if (context.policy.workspaceRoot === null) return failed('not-ready', chooseWorkspace);
      checkEffect(context);
      let resolved: string;
      try {
        resolved = await resolvePackDir(context.policy, args.packDir);
      } catch (error) {
        return ioFailure(error, context.signal);
      }
      if (resolved !== assessment.target)
        return failed('conflict', 'The target changed before execution.');

      // Revalidate the exact directory that will cross the host boundary.
      let validation: AvatarPackValidation;
      try {
        validation = await validateAvatarPackDirectory(resolved, context.signal);
      } catch (error) {
        return ioFailure(error, context.signal);
      }
      checkEffect(context);
      if (!validation.valid) return failed('invalid-input', rejectionReason(validation.errors));

      const installAvatar = ports.installAvatar;
      if (!installAvatar) return failed('not-ready', installUnavailable);
      checkEffect(context);
      let installed: Result<AvatarInstallOutcome>;
      try {
        installed = await installAvatar(
          { packDir: resolved, activate: args.activate !== false },
          context.signal,
        );
      } catch (error) {
        return ioFailure(error, context.signal);
      }
      if (!installed.ok) return installed;
      return {
        ok: true,
        value: { avatarId: installed.value.avatarId, activated: installed.value.activated },
      };
    },
  });
}

export function createAvatarTools(ports: AvatarToolsPorts): readonly AgentToolDefinition[] {
  return [createImageGenerateTool(ports), avatarValidate, avatarInstall(ports)];
}

export function createAvatarToolsPlugin(
  ports?: AvatarToolsPorts,
  registry?: Pick<AgentToolRegistry, 'register'>,
): PluginDefinition {
  return definePlugin({
    activate(context) {
      const tools = ports && createAvatarTools(ports);
      context.provide('avatar-tools', {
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

export default createAvatarToolsPlugin();
