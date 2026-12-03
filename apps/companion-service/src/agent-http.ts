import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  COMPANION_FULL_TEXT_MAX_BYTES,
  COMPANION_MATERIAL_FILE_MAX_BYTES,
  COMPANION_MATERIAL_IMAGE_MAX_BYTES,
  isCompanionRecordId,
  isSkillName,
  JSON_MAX_BYTES,
  type Result,
} from '@pet/contracts';
import {
  validateAgentApprovalDecisionCommand,
  validateDesktopAgentPromptAnswerCommand,
  validateAgentSkillToggleCommand,
} from '@pet/contracts/validation';
import { KernelFault } from '@pet/host-kernel';
import { SKILL_CATALOG_MAX_RESPONSE_BYTES } from '@pet/text-client/protocol';
import type { AgentController } from './agent-controller.js';
import type { HostMaterialStore } from './material-store.js';
import type { ModelConnectionController } from './model-controller.js';

interface AgentHttpOptions {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly url: URL;
  readonly writable: boolean;
  readonly agent?: AgentController;
  readonly materials?: HostMaterialStore;
  readonly models?: ModelConnectionController;
  readonly body: (request: IncomingMessage) => Promise<unknown>;
  send<T>(response: ServerResponse, status: number, result: Result<T>): void;
}

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new KernelFault(result.error.code);
  return result.value;
}

function record(input: unknown): Record<string, unknown> {
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    throw new KernelFault('invalid-input');
  return input as Record<string, unknown>;
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new KernelFault('invalid-input');
  }
}

async function uploadMaterial(
  request: IncomingMessage,
  response: ServerResponse,
  materials: HostMaterialStore,
) {
  const { headers } = request;
  const kind = headers['x-pet-material-kind'];
  if (kind !== 'image' && kind !== 'file' && kind !== 'text')
    throw new KernelFault('invalid-input');
  const encodedName = headers['x-pet-material-name'];
  const mediaType = headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase();
  if (
    typeof encodedName !== 'string' ||
    !mediaType ||
    mediaType.length > 128 ||
    !/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/u.test(mediaType)
  )
    throw new KernelFault('invalid-input');
  const name = decode(encodedName);
  if (
    !name.trim() ||
    name.length > 240 ||
    /[/\\]/u.test(name) ||
    [...name].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  )
    throw new KernelFault('invalid-input');
  const limit =
    kind === 'image'
      ? COMPANION_MATERIAL_IMAGE_MAX_BYTES
      : kind === 'text'
        ? COMPANION_FULL_TEXT_MAX_BYTES
        : COMPANION_MATERIAL_FILE_MAX_BYTES;
  if (headers['content-length'] && Number(headers['content-length']) > limit)
    throw new KernelFault('quota-exceeded');

  const controller = new AbortController();
  const stop = (): void => controller.abort();
  response.once('close', stop);
  request.once('aborted', stop);
  try {
    return await materials.putOwner(
      { kind, name, mediaType },
      request.iterator({ destroyOnReturn: false }) as AsyncIterable<Uint8Array>,
      {
        scope: { kind: 'management' },
        signal: controller.signal,
        check: async () => {
          if (controller.signal.aborted) throw new KernelFault('cancelled');
        },
      },
    );
  } finally {
    response.off('close', stop);
    request.off('aborted', stop);
  }
}

/** Called only after the common bearer and Origin checks. */
export async function agentHttp(options: AgentHttpOptions): Promise<boolean> {
  const { request, response, url, writable, agent, materials, models, body, send } = options;
  const route = url.pathname;
  const method = request.method;
  const reply = (result: unknown, maxBytes = JSON_MAX_BYTES): true => {
    if (Buffer.byteLength(JSON.stringify({ ok: true, value: result })) > maxBytes)
      throw new KernelFault('quota-exceeded');
    send(response, 200, { ok: true, value: result });
    return true;
  };
  if (method === 'POST' && route === '/api/materials') {
    if (!materials) throw new KernelFault('not-ready');
    if (url.searchParams.size) throw new KernelFault('invalid-input');
    try {
      return reply(await uploadMaterial(request, response, materials));
    } catch (error) {
      // Discard a rejected upload so the sender can receive the HTTP error while still writing.
      if (!request.complete) request.resume();
      throw error;
    }
  }
  if (method === 'POST' && route === '/api/model/fetch-models') {
    if (!writable) throw new KernelFault('permission-denied');
    if (!models) throw new KernelFault('not-ready');
    if (url.searchParams.size) throw new KernelFault('invalid-input');
    return reply(await models.fetchModels(await body(request)));
  }
  if (method === 'GET' && route === '/api/model/image-catalog') {
    if (!models) throw new KernelFault('not-ready');
    if (url.searchParams.size) throw new KernelFault('invalid-input');
    return reply(await models.readImageCatalog());
  }

  const approval = /^\/api\/approvals\/([^/]+)\/decision$/u.exec(route)?.[1];
  const prompt = /^\/api\/prompts\/([^/]+)\/answer$/u.exec(route)?.[1];
  const skill = /^\/api\/skills\/([^/]+)\/toggle$/u.exec(route)?.[1];
  if (
    !approval &&
    !prompt &&
    !skill &&
    ![
      '/api/agent-policy',
      '/api/approvals',
      '/api/audit',
      '/api/skills',
      '/api/skills/rescan',
    ].includes(route)
  )
    return false;
  if (!agent) throw new KernelFault('not-ready');
  if (route !== '/api/audit' && url.searchParams.size) throw new KernelFault('invalid-input');

  if (method === 'GET') {
    if (route === '/api/agent-policy') return reply(agent.policy.view());
    if (route === '/api/approvals') return reply(agent.pending());
    if (route === '/api/skills') return reply(agent.readSkills(), SKILL_CATALOG_MAX_RESPONSE_BYTES);
    if (route === '/api/audit') {
      const { searchParams } = url;
      const cursor = searchParams.get('cursor');
      const limit = searchParams.get('limit');
      if (
        searchParams.size !== Number(cursor !== null) + Number(limit !== null) ||
        (cursor !== null && !/^[A-Za-z0-9_-]{1,256}$/u.test(cursor)) ||
        (limit !== null && !/^[1-9][0-9]{0,2}$/u.test(limit))
      )
        throw new KernelFault('invalid-input');
      return reply(agent.audit.page(cursor, limit === null ? undefined : Number(limit)));
    }
    return false;
  }
  if (method !== 'POST') return false;
  if (route === '/api/agent-policy') {
    const { completePromptId, ...command } = record(await body(request));
    if (completePromptId !== undefined && !isCompanionRecordId(completePromptId))
      throw new KernelFault('invalid-input');
    return reply(await agent.updatePolicy(command, completePromptId));
  }
  if (approval) {
    const command = value(validateAgentApprovalDecisionCommand(await body(request)));
    if (decode(approval) !== command.approvalId) throw new KernelFault('invalid-input');
    return reply(value(agent.approvals.decideApproval(command)));
  }
  if (prompt) {
    const command = value(validateDesktopAgentPromptAnswerCommand(await body(request)));
    if (decode(prompt) !== command.promptId) throw new KernelFault('invalid-input');
    return reply(value(agent.approvals.answerPrompt(command)));
  }
  if (skill) {
    const name = decode(skill);
    if (!isSkillName(name)) throw new KernelFault('invalid-input');
    const input = record(await body(request));
    if (Object.hasOwn(input, 'name')) throw new KernelFault('invalid-input');
    const command = value(
      validateAgentSkillToggleCommand({
        expectedRevision: agent.readSkills().revision,
        ...input,
        name,
      }),
    );
    return reply(await agent.toggleSkill(command), SKILL_CATALOG_MAX_RESPONSE_BYTES);
  }
  if (route === '/api/skills/rescan') {
    if (request.headers['transfer-encoding'] || Number(request.headers['content-length'] ?? 0)) {
      if (Object.keys(record(await body(request))).length) throw new KernelFault('invalid-input');
    }
    return reply(await agent.rescanSkills(), SKILL_CATALOG_MAX_RESPONSE_BYTES);
  }
  return false;
}
