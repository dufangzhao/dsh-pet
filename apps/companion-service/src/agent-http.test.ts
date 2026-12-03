import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { createFixtureModelClient, MANUAL_CONNECTION } from '@pet/companion-runtime';
import {
  COMPANION_MATERIAL_IMAGE_MAX_BYTES,
  JSON_MAX_BYTES,
  makeError,
  type AgentApprovalPrompt,
  type CompanionModelConnectorView,
  type JsonObject,
  type ManualProviderProfile,
  type Result,
} from '@pet/contracts';
import type { ResponseClient } from '@pet/harness-cortico';
import type { ShellCompleted } from '@pet/agent-tools';
import {
  answerAgentPrompt,
  decideAgentApproval,
  fetchManualModels,
  getAgentApprovals,
  getAgentAudit,
  getAgentPolicy,
  getImageCatalog,
  getSkills,
  getSnapshot,
  readModel,
  rescanSkills,
  saveModel,
  sendMessage,
  stopTask,
  streamEvents,
  testModel,
  toggleSkill,
  updateAgentPolicy,
  uploadMaterial,
  writeModelCredential,
  type AgentChange,
} from '@pet/text-client/protocol';
import { createCompanionService, type CompanionServiceOptions } from './service.js';
import { AgentShellJobs } from './agent-shell.js';

const token = 'agent-integration-owner-token-416f2875';
const remoteOrigin = 'https://companion.fixture';
const image = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const toolImage = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yWZkAAAAASUVORK5CYII=',
  'base64',
);
const generationModule = 'cortico/core/generation.ts';
const { unknownMeters } = (await import(generationModule)) as { unknownMeters(): unknown };
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  let failure: unknown;
  for (const close of cleanups.splice(0).reverse()) {
    try {
      await close();
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure !== undefined) throw failure;
});

function ok<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function fixtureDirectory() {
  const temporary = await realpath(tmpdir());
  const directory = await realpath(await mkdtemp(path.join(temporary, 'agent-service-test-')));
  if (
    path.dirname(directory) !== temporary ||
    !path.basename(directory).startsWith('agent-service-test-')
  )
    throw new Error('Invalid fixture directory');
  return directory;
}

async function fixture(directory: string, options: Partial<CompanionServiceOptions> = {}) {
  const settings = {
    token,
    mode: 'model' as const,
    dataDirectory: path.join(directory, 'data'),
    publicOrigin: remoteOrigin,
    ...options,
  };
  let service = await createCompanionService(settings);
  const transport: { baseUrl: string; token: string } = { baseUrl: service.url, token };
  cleanups.push(async () => {
    await service.close();
    await rm(directory, { recursive: true });
  });
  const snapshot = async () => ok(await getSnapshot(transport, AbortSignal.timeout(5000)));
  const request = (route: string, init: RequestInit = {}) =>
    fetch(transport.baseUrl + route, {
      signal: AbortSignal.timeout(8000),
      ...init,
      headers: { Authorization: `Bearer ${token}`, ...init.headers },
    });
  const post = (route: string, data: unknown, headers = {}) =>
    request(route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(data),
    });
  const send = async (text: string, materialIds?: string[], skillHint?: string) =>
    ok(
      await sendMessage(transport, {
        commandId: randomUUID(),
        text,
        ...(materialIds ? { materialIds } : {}),
        ...(skillHint ? { skillHint } : {}),
      }),
    );
  const idle = () =>
    vi.waitFor(
      async () => {
        expect((await snapshot()).agent.status).toBe('ready');
      },
      { timeout: 15000, interval: 40 },
    );
  return {
    get service() {
      return service;
    },
    transport,
    snapshot,
    request,
    post,
    send,
    idle,
    async restart() {
      await service.close();
      service = await createCompanionService(settings);
      transport.baseUrl = service.url;
    },
  };
}

type NativeRequest = Parameters<ResponseClient['respond']>[0];
type Plan = { name: string; args: JsonObject | ((request: NativeRequest) => JsonObject) };

function userEvent(request: NativeRequest): { id: string; text: string } | undefined {
  if (!Array.isArray(request.input)) return undefined;
  for (const item of request.input) {
    if (item.type !== 'message' || !Array.isArray(item.content)) continue;
    for (const part of item.content)
      if (
        part.type === 'input_text' &&
        part.text.startsWith('{') &&
        part.text.includes('"source":"companion.service"')
      )
        return JSON.parse(part.text) as { id: string; text: string };
  }
  return undefined;
}

function toolModel(plans: Record<string, Plan[]>) {
  const base = createFixtureModelClient();
  const requests: NativeRequest[] = [];
  const offsets = new Map<string, number>();
  const client: ResponseClient = {
    async respond(request, options) {
      requests.push(request);
      const mock = await base.respond(request, options);
      const generation = {
        ...mock,
        attempts: [
          {
            id: 'attempt-' + randomUUID(),
            generationId: mock.response.id,
            ordinal: 1,
            origin: mock.origin,
            startedAt: new Date().toISOString(),
            elapsedMs: 0,
            requestId: null,
            responseId: mock.response.id,
            outcome: 'completed',
            status: 200,
            serviceTier: null,
            meters: unknownMeters(),
            charges: [],
          },
        ],
      };
      const user = userEvent(request);
      if (!user) return generation;
      const index = offsets.get(user.id) ?? 0;
      const call = plans[user.text]?.[index];
      if (!call) return generation;
      if (!request.tools?.some((tool) => tool.type === 'function' && tool.name === call.name))
        throw new Error('Tool unavailable in fixture: ' + call.name);
      offsets.set(user.id, index + 1);
      return {
        ...generation,
        response: {
          ...generation.response,
          output: [
            {
              type: 'function_call',
              status: 'completed',
              name: call.name,
              id: 'item-' + user.id + '-' + index,
              call_id: 'call-' + user.id + '-' + index,
              arguments: JSON.stringify(
                typeof call.args === 'function' ? call.args(request) : call.args,
              ),
            },
          ],
        },
      };
    },
  };
  function toolOutputs(text: string) {
    const outputs = new Map<string, unknown>();
    for (const request of requests) {
      if (userEvent(request)?.text !== text || !Array.isArray(request.input)) continue;
      for (const item of request.input) {
        if (item.type === 'function_call_output' && typeof item.output === 'string')
          outputs.set(item.call_id, JSON.parse(item.output) as unknown);
      }
    }
    return [...outputs.values()];
  }
  return { client, requests, toolOutputs };
}

async function withWorkspace(
  f: Awaited<ReturnType<typeof fixture>>,
  directory: string,
  approval: 'ask' | 'auto-workspace' | 'never' = 'ask',
) {
  const policy = ok(await getAgentPolicy(f.transport));
  return ok(
    await updateAgentPolicy(f.transport, {
      expectedRevision: policy.revision,
      workspaceRoot: directory,
      scope: approval === 'never' ? 'full-access' : 'workspace-write',
      approval,
      networkPolicy: 'deny',
      ...(approval === 'never' ? { confirmFullAccess: true } : {}),
    }),
  );
}

async function startEvents(f: Awaited<ReturnType<typeof fixture>>) {
  const { epoch, cursor } = await f.snapshot();
  const controller = new AbortController();
  const changes = new Set<AgentChange>();
  let ready = false;
  const stream = streamEvents(
    f.transport,
    { epoch, after: cursor, signal: controller.signal },
    (event) => {
      if (event.kind !== 'refresh') return;
      ready = true;
      for (const kind of event.changes ?? []) changes.add(kind);
    },
  );
  const close = async () => {
    controller.abort();
    await stream;
  };
  cleanups.push(close);
  await vi.waitFor(() => expect(ready).toBe(true));
  return { changes, close };
}

async function skill(root: string, name: string, description: string, body = 'Skill body') {
  const directory = path.join(root, name);
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`,
  );
}

const imageUpload = {
  kind: 'image' as const,
  name: '参考图.gif',
  mediaType: 'image/gif',
  bytes: image,
};

it('uploads and reuses owner material, injects a skill hint and reads the paged three-tier catalog', async () => {
  const root = await fixtureDirectory();
  const builtinSkillsDir = path.join(root, 'builtin');
  const userSkillsDir = path.join(root, 'user');
  const workspace = path.join(root, 'workspace');
  const largeBody = 'A'.repeat(52_000);
  await Promise.all([
    skill(builtinSkillsDir, 'shared', 'Builtin version'),
    skill(builtinSkillsDir, 'builtin-only', 'Builtin only'),
    skill(userSkillsDir, 'shared', 'User version'),
    skill(userSkillsDir, 'user-only', 'User only'),
    skill(path.join(workspace, '.dsh/skills'), 'legacy', 'Workspace legacy'),
    skill(path.join(workspace, '.agents/skills'), 'shared', 'Workspace version', largeBody),
  ]);
  const model = toolModel({
    'Use the skill': [
      { name: 'skill_read', args: { name: 'shared' } },
      {
        name: 'skill_read',
        args: (request) => {
          const result = Array.isArray(request.input)
            ? request.input.find((item) => item.type === 'function_call_output')
            : undefined;
          if (result?.type !== 'function_call_output' || typeof result.output !== 'string')
            throw new Error('Missing skill page');
          const { nextOffset } = JSON.parse(result.output) as { nextOffset: number };
          return { name: 'shared', offset: nextOffset };
        },
      },
    ],
    'Disabled skill': [{ name: 'skill_read', args: { name: 'shared' } }],
  });
  const f = await fixture(root, { client: model.client, builtinSkillsDir, userSkillsDir });
  await withWorkspace(f, workspace);
  const catalog = ok(await getSkills(f.transport));
  expect(catalog.skills.map(({ name, sourceTier }) => [name, sourceTier])).toEqual([
    ['builtin-only', 'builtin'],
    ['legacy', 'workspace'],
    ['shared', 'workspace'],
    ['shared', 'user'],
    ['shared', 'builtin'],
    ['user-only', 'user'],
  ]);
  expect(catalog.skills.find(({ name }) => name === 'shared')?.description).toBe(
    'Workspace version',
  );
  expect((await f.snapshot()).skills).toEqual(catalog.skills);
  expect(
    await uploadMaterial(f.transport, { ...imageUpload, bytes: new Uint8Array([0, 1, 2]) }),
  ).toMatchObject({ ok: false, error: { code: 'invalid-input' } });
  const headers = {
    'Content-Type': 'image/gif',
    'X-Pet-Material-Name': 'large.gif',
    'X-Pet-Material-Kind': 'image',
  };
  expect(
    (
      await f.request('/api/materials', {
        method: 'POST',
        headers,
        body: new Uint8Array(COMPANION_MATERIAL_IMAGE_MAX_BYTES + 1),
      })
    ).status,
  ).toBe(413);
  const reference = ok(await uploadMaterial(f.transport, imageUpload));
  expect(reference).toMatchObject({
    audience: { kind: 'owner-private' },
    originInputIds: [],
    name: imageUpload.name,
  });
  expect(
    Buffer.from(await (await f.request('/api/materials/' + reference.id)).arrayBuffer()),
  ).toEqual(image);

  const first = await f.send('Use the skill', [reference.id], 'shared');
  const second = await f.send('Reuse the image', [reference.id]);
  await f.idle();
  for (const text of ['Use the skill', 'Reuse the image']) {
    const request = model.requests.find((request) => userEvent(request)?.text === text);
    expect(JSON.stringify(request)).toContain('data:image/gif;base64,');
    expect(JSON.stringify(request?.tools)).toContain('avatar_install');
  }
  const firstRequest = model.requests.find((request) => userEvent(request)?.id === first.messageId);
  expect(JSON.stringify(firstRequest)).toContain('The owner requested the shared skill');
  expect(JSON.stringify(firstRequest)).toContain('Workspace version');
  expect(JSON.stringify(firstRequest)).not.toContain('Builtin version');
  expect(JSON.stringify(firstRequest)).not.toContain(largeBody.slice(0, 300));
  const pages = model.toolOutputs('Use the skill') as { text: string; nextOffset?: number }[];
  expect(pages).toMatchObject([
    { ok: true, truncated: true, nextOffset: expect.any(Number) },
    { ok: true, truncated: false },
  ]);
  expect(pages.map(({ text }) => text).join('') === largeBody + '\n').toBe(true);
  expect(
    (await f.snapshot()).messages.find(({ id }) => id === second.messageId)?.materials?.[0]
      ?.originInputIds,
  ).toEqual([first.messageId, second.messageId]);
  const disabled = ok(
    await toggleSkill(f.transport, {
      name: 'shared',
      enabled: false,
      expectedRevision: catalog.revision,
    }),
  );
  expect(disabled.skills.find(({ name }) => name === 'shared')?.enabled).toBe(false);
  const events = await startEvents(f);
  await skill(path.join(workspace, '.agents/skills'), 'added-later', 'Added on disk');
  expect(ok(await getSkills(f.transport)).skills.some(({ name }) => name === 'added-later')).toBe(
    false,
  );
  const rescanned = ok(await rescanSkills(f.transport));
  expect(rescanned.revision).toBe(disabled.revision + 1);
  expect(rescanned.skills).toContainEqual(
    expect.objectContaining({ name: 'added-later', sourceTier: 'workspace' }),
  );
  expect((await f.snapshot()).skills).toEqual(rescanned.skills);
  await vi.waitFor(() => expect(events.changes.has('skill')).toBe(true));
  await events.close();
  await f.send('Disabled skill', undefined, 'shared');
  await f.idle();
  expect(model.toolOutputs('Disabled skill')).toMatchObject([
    { ok: false, reason: 'Skill is disabled: shared' },
  ]);
  const audit = ok(await getAgentAudit(f.transport, { limit: 2 }));
  expect(audit.entries).toHaveLength(2);
  expect(audit.next).toBeTruthy();
  const more = ok(await getAgentAudit(f.transport, { cursor: audit.next, limit: 2 }));
  expect(more.entries.every(({ id }) => !audit.entries.some((entry) => entry.id === id))).toBe(
    true,
  );
  await f.restart();
  expect(
    ok(await getSkills(f.transport)).skills.find(({ name }) => name === 'shared')?.enabled,
  ).toBe(false);
  expect(ok(await getAgentPolicy(f.transport)).workspaceRoot).toBe(workspace);
}, 35_000);

async function gatewayFixture(
  client: ResponseClient,
  intercept?: (request: IncomingMessage, response: ServerResponse) => boolean,
) {
  const requests: Array<{
    route: string;
    authorization: string | undefined;
    body?: NativeRequest;
  }> = [];
  const server = createServer((request, response) => {
    if (intercept?.(request, response)) return;
    void (async () => {
      const route = request.url ?? '';
      const requestInfo = { route, authorization: request.headers.authorization };
      if (!route.endsWith('/responses')) {
        requests.push(requestInfo);
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(
          JSON.stringify(
            route === '/api/hello'
              ? { name: 'magpie', version: 'fixture' }
              : {
                  data:
                    route === '/v1/models'
                      ? [{ id: 'magpie/chat' }, { id: 'magpie/art', kind: 'image' }]
                      : [{ id: route.startsWith('/vendor-a') ? 'from-a' : 'from-b' }],
                },
          ),
        );
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array));
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as NativeRequest & {
        readonly stream?: boolean;
      };
      requests.push({ ...requestInfo, body });
      const { response: completed } = await client.respond(body);
      if (!body.stream) {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(completed));
        return;
      }
      const events: Record<string, unknown>[] = [
        {
          type: 'response.created',
          response: { ...completed, status: 'in_progress', output: [] },
        },
      ];
      for (const [output_index, item] of completed.output.entries()) {
        const added =
          item.type === 'function_call'
            ? { ...item, arguments: '', status: 'in_progress' }
            : item.type === 'message'
              ? { ...item, content: [], status: 'in_progress' }
              : item;
        events.push({ type: 'response.output_item.added', output_index, item: added });
        if (item.type === 'function_call') {
          events.push(
            {
              type: 'response.function_call_arguments.delta',
              item_id: item.id,
              output_index,
              delta: item.arguments,
            },
            {
              type: 'response.function_call_arguments.done',
              item_id: item.id,
              output_index,
              arguments: item.arguments,
            },
          );
        }
        events.push({ type: 'response.output_item.done', output_index, item });
      }
      events.push({ type: 'response.completed', response: completed });
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(
        events
          .map(
            (event, sequence_number) =>
              `data: ${JSON.stringify({ ...event, sequence_number })}\n\n`,
          )
          .join(''),
      );
    })().catch(() => response.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Invalid fixture gateway');
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
  return { baseUrl: 'http://127.0.0.1:' + address.port, port: address.port, requests };
}

it('binds isolated manual credentials, fences the next input through a switch and clears a zero-reply switch', async () => {
  const root = await fixtureDirectory();
  const longId = 'provider-model-' + 'x'.repeat(140);
  const queued = deferred();
  const releaseReply = deferred();
  const model = toolModel({
    'Switch after reply': [
      { name: 'model_list', args: {} },
      {
        name: 'model_switch',
        args: { connectorId: MANUAL_CONNECTION, source: 'key-a', modelId: longId },
      },
    ],
    'Reply using selected model': [{ name: 'fs_read', args: { path: 'picture.png' } }],
    'Switch without a reply': [
      {
        name: 'model_switch',
        args: { connectorId: MANUAL_CONNECTION, source: 'local', modelId: 'local-chat' },
      },
    ],
  });
  const gateway = await gatewayFixture({
    async respond(request, options) {
      const result = await model.client.respond(request, options);
      if (
        Array.isArray(request.input) &&
        request.input.some(
          (item) =>
            item.type === 'function_call_output' &&
            typeof item.output === 'string' &&
            item.output.includes('"status":"scheduled"'),
        )
      ) {
        const text = userEvent(request)?.text;
        if (text === 'Switch after reply') {
          queued.resolve();
          await releaseReply.promise;
        } else if (text === 'Switch without a reply') {
          return { ...result, response: { ...result.response, output: [] } };
        }
      }
      return result;
    },
  });
  const magpieSettingsPath = path.join(root, 'magpie.json');
  await writeFile(magpieSettingsPath, JSON.stringify({ port: gateway.port }));
  const f = await fixture(root, { magpieSettingsPath });
  await withWorkspace(f, root, 'auto-workspace');
  const snapshot = await f.snapshot();
  const catalog = ok(await getImageCatalog(f.transport));
  expect(catalog).toMatchObject({
    status: 'ready',
    models: [{ id: 'magpie/art' }],
    defaultModelId: 'magpie/art',
  });
  expect(snapshot.imageModels).toEqual(catalog);

  const manualConnector = (view: { connectors: readonly CompanionModelConnectorView[] }) =>
    view.connectors.find(({ id }) => id === MANUAL_CONNECTION)!;
  const baseline = ok(await readModel(f.transport, AbortSignal.timeout(5000)));
  const modelEntry = (id: string, supportsImages = false) => ({
    id,
    label: id,
    contextWindow: 8000,
    maxOutputTokens: 1000,
    supportsImages,
  });
  const providers = [
    {
      id: 'local',
      label: 'Local',
      baseUrl: gateway.baseUrl + '/local',
      authMode: 'none',
      models: [modelEntry('local-chat')],
    },
    {
      id: 'key-a',
      label: 'Provider A',
      baseUrl: gateway.baseUrl + '/vendor-a',
      authMode: 'api-key',
      models: [modelEntry(longId, true)],
    },
    {
      id: 'key-b',
      label: 'Provider B',
      baseUrl: gateway.baseUrl + '/vendor-b',
      authMode: 'api-key',
      models: [],
    },
  ] satisfies ManualProviderProfile[];
  const command = {
    commandId: randomUUID(),
    connectorId: MANUAL_CONNECTION,
    expectedProfileRevision: baseline.profileRevision,
    expectedConfigRevision: manualConnector(baseline).configRevision,
    mode: 'model' as const,
    config: { providers, activeProviderId: 'local', activeModelId: 'local-chat' },
  };
  expect(
    (
      await f.post('/api/model', {
        ...command,
        config: {
          ...command.config,
          providers: [{ ...providers[0], baseUrl: 'https://remote.invalid/v1' }],
        },
      })
    ).status,
  ).toBe(400);
  let view = ok(await saveModel(f.transport, command));
  expect(view.enabled).toBe(true);
  expect(manualConnector(view)).toMatchObject({
    credential: { source: 'local-client-id', required: false, available: true, writable: false },
    capabilities: { supportsImages: false },
    manual: { activeProviderId: 'local', activeModelId: 'local-chat' },
  });
  const keys = { 'key-a': 'only-vendor-a-key-7a2e', 'key-b': 'only-vendor-b-key-dfaf' };
  const auth = (providerId: keyof typeof keys) => ({
    connectorId: MANUAL_CONNECTION,
    providerId,
    expectedConfigRevision: manualConnector(view).configRevision,
    expectedCredentialVersion: manualConnector(view).providerCredentials![providerId]!.version,
  });
  const original = auth('key-a');
  for (const provider of ['key-a', 'key-b'] as const)
    view = ok(
      await writeModelCredential(f.transport, { ...auth(provider), apiKey: keys[provider] }),
    );
  expect(await writeModelCredential(f.transport, { ...original, apiKey: null })).toMatchObject({
    ok: false,
    error: { code: 'conflict' },
  });
  const remote = await f.request('/api/model', { headers: { Origin: remoteOrigin } });
  const projected = manualConnector(ok((await remote.json()) as Result<typeof view>));
  expect(
    Object.values(projected.providerCredentials ?? {}).every(({ writable }) => !writable),
  ).toBe(true);
  expect(projected.credential.writable).toBe(false);
  expect(
    (await f.post('/api/model/fetch-models', auth('key-a'), { Origin: remoteOrigin })).status,
  ).toBe(403);
  for (const provider of ['key-a', 'key-b'] as const) {
    const { providerId, expectedCredentialVersion, expectedConfigRevision } = auth(provider);
    expect(
      ok(
        await fetchManualModels(f.transport, {
          providerId,
          expectedCredentialVersion,
          expectedConfigRevision,
        }),
      ),
    ).toMatchObject({ providerId, models: [{ id: provider === 'key-a' ? 'from-a' : 'from-b' }] });
  }
  view = ok(await writeModelCredential(f.transport, { ...auth('key-b'), apiKey: null }));
  expect(manualConnector(view).providerCredentials?.['key-a']?.available).toBe(true);
  expect(manualConnector(view).providerCredentials?.['key-b']?.available).toBe(false);
  const connector = manualConnector(view);
  const checked = ok(
    await testModel(f.transport, {
      commandId: randomUUID(),
      connectorId: MANUAL_CONNECTION,
      expectedConfigRevision: connector.configRevision,
      expectedCredentialVersion: connector.credential.version,
    }),
  );
  expect(['validating', 'verified']).toContain(checked.check.state);
  await vi.waitFor(async () => expect((await f.snapshot()).model?.check.state).toBe('verified'));
  expect(
    gateway.requests.find(({ route }) => route === '/local/responses')?.authorization,
  ).toBeUndefined();

  const attachment = ok(await uploadMaterial(f.transport, imageUpload));
  await writeFile(path.join(root, 'picture.png'), toolImage);
  const accepted = await f.send('Switch after reply', [attachment.id]);
  let following: Promise<Awaited<ReturnType<typeof f.send>>> | undefined;
  try {
    await queued.promise;
    const admission = vi.spyOn(f.service.runtime, 'message');
    try {
      following = f.send('Reply using selected model', [attachment.id]);
      const pending = vi.fn();
      void following.then(pending, pending);
      await vi.waitFor(() =>
        expect(admission).toHaveBeenCalledWith(
          expect.objectContaining({ text: 'Reply using selected model' }),
        ),
      );
      await delay(100);
      expect(pending).not.toHaveBeenCalled();
    } finally {
      admission.mockRestore();
    }
  } finally {
    releaseReply.resolve();
  }
  await following;
  await vi.waitFor(
    async () => {
      const current = await f.snapshot();
      expect(
        current.messages,
        JSON.stringify({
          status: current.agent.status,
          requests: gateway.requests
            .filter(({ body }) => body)
            .map(({ route, body }) => ({
              route,
              model: body?.model,
              text: body && userEvent(body)?.text,
            })),
        }),
      ).toContainEqual(expect.objectContaining({ role: 'assistant', inputId: accepted.messageId }));
      expect(manualConnector(current.model!).model).toBe(longId);
      expect(current.model?.enabled).toBe(true);
    },
    { timeout: 10_000, interval: 45 },
  );
  const before = gateway.requests.filter(
    ({ body }) => body && userEvent(body)?.text === 'Switch after reply',
  );
  expect(before.length).toBeGreaterThanOrEqual(3);
  expect(
    before.every(
      ({ route, authorization }) => route === '/local/responses' && authorization === undefined,
    ),
  ).toBe(true);
  expect(JSON.stringify(before[0]?.body)).toContain(
    'omitted because the current model does not support image input',
  );
  expect(JSON.stringify(before[0]?.body)).not.toContain('data:image/gif;base64,');
  expect(model.toolOutputs('Switch after reply')).toMatchObject([
    {
      active: { modelId: 'local-chat' },
      models: expect.arrayContaining([
        {
          connectorId: expect.any(String),
          modelId: 'magpie/chat',
          label: expect.any(String),
          source: 'local-gateway',
          catalogRevision: expect.any(String),
        },
      ]),
    },
    { status: 'scheduled', nextConnectorId: MANUAL_CONNECTION, nextModelId: longId },
  ]);
  await f.idle();
  const after = gateway.requests.find(
    ({ body }) => body && userEvent(body)?.text === 'Reply using selected model',
  );
  expect(after).toMatchObject({
    route: '/vendor-a/responses',
    authorization: 'Bearer ' + keys['key-a'],
    body: { model: longId },
  });
  expect(JSON.stringify(after?.body)).toContain('data:image/gif;base64,');
  expect(
    gateway.requests
      .filter(({ body }) => body && userEvent(body)?.text === 'Reply using selected model')
      .flatMap(({ body }) => (Array.isArray(body?.input) ? body.input : [])),
  ).toContainEqual(
    expect.objectContaining({
      type: 'function_call_output',
      output: expect.arrayContaining([
        {
          type: 'input_image',
          image_url: 'data:image/png;base64,' + toolImage.toString('base64'),
        },
      ]),
    }),
  );

  const silent = await f.send('Switch without a reply');
  await f.idle();
  expect(
    await f.service.runtime.state('getInput', {
      id: silent.messageId!,
      scope: { kind: 'management' },
    }),
  ).toMatchObject({ phase: 'completed', cleanup: 'settled' });
  expect(model.toolOutputs('Switch without a reply')).toMatchObject([{ status: 'scheduled' }]);
  expect(f.service.agent.hasTurnControls()).toBe(false);
  const afterSilent = await f.snapshot();
  expect(afterSilent.messages).not.toContainEqual(
    expect.objectContaining({ role: 'assistant', inputId: silent.messageId }),
  );
  expect(manualConnector(afterSilent.model!).model).toBe(longId);
  expect(
    gateway.requests.filter(
      ({ route }) => route.startsWith('/vendor-') && route.endsWith('/models'),
    ),
  ).toEqual([
    { route: '/vendor-a/models', authorization: 'Bearer ' + keys['key-a'] },
    { route: '/vendor-b/models', authorization: 'Bearer ' + keys['key-b'] },
  ]);
  expect(JSON.stringify(await f.snapshot())).not.toContain(keys['key-a']);
}, 30_000);

it('keeps promoted shell work alive after foreground settlement and waits for a real stop', async () => {
  const root = await fixtureDirectory();
  const command = process.platform === 'win32' ? 'Start-Sleep -Seconds 60' : 'sleep 60';
  const model = toolModel({ 'Run shell': [{ name: 'shell_exec', args: { command } }] });
  const f = await fixture(root, { client: model.client, desktopOwned: true });
  await withWorkspace(f, root);
  await startEvents(f);
  await f.send('Run shell');
  await vi.waitFor(
    async () => {
      expect(ok(await getAgentApprovals(f.transport)).pendingApprovals).toHaveLength(1);
    },
    { timeout: 5000 },
  );
  const [{ approvalId, actionDigest, policyEpoch } = {} as AgentApprovalPrompt] = ok(
    await getAgentApprovals(f.transport),
  ).pendingApprovals;
  ok(
    await decideAgentApproval(f.transport, {
      approvalId,
      actionDigest,
      policyEpoch,
      approved: true,
    }),
  );
  await f.idle();
  const shell = (await f.snapshot()).toolActivity?.find(
    ({ toolName }) => toolName === 'shell_exec',
  );
  expect(shell?.status).toBe('running');
  const commandId = randomUUID();
  expect(ok(await stopTask(f.transport, shell!.taskId, { commandId }))).toMatchObject({
    status: 'accepted',
    taskId: shell!.taskId,
  });
  expect(
    (await f.snapshot()).toolActivity?.find(({ toolName }) => toolName === 'shell_exec')?.status,
  ).toBe('cancelled');
  expect(ok(await stopTask(f.transport, shell!.taskId, { commandId })).status).toBe('duplicate');
}, 40_000);

it('refuses remote shell commands without cloud-exec even under full access', async () => {
  const root = await fixtureDirectory();
  const marker = path.join(root, 'host-marker');
  const command =
    process.platform === 'win32' ? 'Set-Content host-marker ran' : 'printf ran > host-marker';
  const model = toolModel({ 'Remote shell': [{ name: 'shell_exec', args: { command } }] });
  const f = await fixture(root, { client: model.client, desktopOwned: false });
  await withWorkspace(f, root, 'never');
  await f.send('Remote shell');
  await f.idle();
  expect(model.toolOutputs('Remote shell')).toEqual([
    {
      ok: false,
      error: makeError('not-ready'),
      reason:
        '远端服务禁止直接在宿主机执行 Shell；请配置并启用受控容器执行（cloud-exec）或使用受控任务。',
    },
  ]);
  await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await f.snapshot()).tasks).toEqual([]);
}, 15_000);

it('retains an unconfirmed shell stop for policy changes and service cleanup', async () => {
  const root = await fixtureDirectory();
  const f = await fixture(root);
  const tracker = new AgentShellJobs(f.service.host, f.service.agent.policy, vi.fn());
  cleanups.push(() => tracker.close());
  const unavailable = { ok: false, error: makeError('unavailable') } as const;
  const completion = deferred<Result<ShellCompleted>>();
  const stop = vi
    .fn()
    .mockImplementationOnce(async () => {
      completion.resolve(unavailable);
      return unavailable;
    })
    .mockResolvedValueOnce(unavailable)
    .mockResolvedValue({ ok: true, value: null });
  const { taskId } = ok(
    tracker.promote({
      callId: 'stop-call',
      taskId: 'original-task',
      inputId: 'original-input',
      cwd: root,
      completion: completion.promise,
      stop,
    }),
  );
  await expect(tracker.stop(taskId)).rejects.toMatchObject({ error: { code: 'unavailable' } });
  expect(stop).toHaveBeenCalledTimes(1);
  await withWorkspace(f, root);
  expect(stop).toHaveBeenCalledTimes(2);
  await tracker.close();
  expect(stop).toHaveBeenCalledTimes(3);
  expect(await tracker.stop(taskId)).toBe(false);
}, 15_000);

it('keeps state and pending interactions in a snapshot when 58 valid skills exceed 64 KiB', async () => {
  const root = await fixtureDirectory();
  const builtinSkillsDir = path.join(root, 'many-skills');
  await Promise.all(
    Array.from({ length: 58 }, (_, index) =>
      skill(builtinSkillsDir, 'skill-' + index, '纵'.repeat(400)),
    ),
  );
  const model = toolModel({
    'Hold approval': [{ name: 'fs_write', args: { path: 'held.txt', content: 'held' } }],
    'Hold answer': [{ name: 'ask_user', args: { question: 'Continue?' } }],
  });
  const f = await fixture(root, { client: model.client, builtinSkillsDir });
  await withWorkspace(f, root);
  await f.service.runtime.state('createTask', {
    commandId: 'snapshot-task-command',
    title: 'Snapshot task',
    executionId: 'snapshot-task-execution',
    code: 'console.log("snapshot")',
  });
  await startEvents(f);
  await f.send('Hold approval');
  await f.send('Hold answer');
  await vi.waitFor(
    () => {
      expect(f.service.agent.pending().pendingApprovals).toHaveLength(1);
      expect(
        f.service.agent.pending().pendingPrompts,
        JSON.stringify(model.toolOutputs('Hold answer')),
      ).toHaveLength(1);
    },
    { timeout: 5000 },
  );
  const catalog = ok(await getSkills(f.transport));
  expect(catalog.skills).toHaveLength(58);
  expect(catalog.skills.every(({ valid }) => valid)).toBe(true);
  expect(Buffer.byteLength(JSON.stringify(catalog))).toBeGreaterThan(JSON_MAX_BYTES);
  const response = await f.request('/api/snapshot');
  expect(response.status).toBe(200);
  const snapshot = await f.snapshot();
  expect(snapshot.skills).toBeUndefined();
  expect(snapshot.messages.map(({ text }) => text)).toContain('Hold approval');
  expect(snapshot.tasks).toContainEqual(expect.objectContaining({ title: 'Snapshot task' }));
  expect(snapshot.pendingApprovals).toHaveLength(1);
  expect(snapshot.pendingPrompts).toHaveLength(1);
  expect(snapshot.toolActivity).toHaveLength(2);
}, 15_000);

it.each(['disabled', 'blocked', 'reloaded'] as const)(
  'cancels both native image requests when the Magpie source is %s',
  async (change) => {
    const root = await fixtureDirectory();
    const arrivals = { catalog: deferred(), generate: deferred() };
    const closed = { catalog: deferred(), generate: deferred() };
    let holdCatalog = false;
    const gateway = await gatewayFixture(createFixtureModelClient(), (request, response) => {
      const route = request.url;
      const kind =
        holdCatalog && route === '/v1/models'
          ? 'catalog'
          : route === '/v1/images/generations'
            ? 'generate'
            : null;
      if (!kind) return false;
      response.once('close', () => closed[kind].resolve());
      arrivals[kind].resolve();
      return true;
    });
    const magpieSettingsPath = path.join(root, 'magpie.json');
    await writeFile(magpieSettingsPath, JSON.stringify({ port: gateway.port }));
    const f = await fixture(root, { magpieSettingsPath });
    const provider = f.service.models.imageProvider!;
    const source = { pluginId: 'pet.model-connection-magpie', instanceId: 'default' };
    const generation = { prompt: 'Draw a blue circle' };
    expect((await provider.catalog()).status).toBe('ready');
    const interrupted = { error: { code: 'cancelled' } };
    const generating = expect(provider.generate(generation)).rejects.toMatchObject(interrupted);
    await arrivals.generate.promise;
    holdCatalog = true;
    const cataloging = expect(provider.catalog()).rejects.toMatchObject(interrupted);
    await arrivals.catalog.promise;
    const stopping = performance.now();
    if (change === 'blocked') f.service.host.permissionControl.revoke(source);
    else await f.service.host.setEnabled(source.pluginId, false);
    await Promise.all([generating, cataloging, closed.catalog.promise, closed.generate.promise]);
    expect(performance.now() - stopping).toBeLessThan(1500);
    const error = { error: { code: change === 'blocked' ? 'permission-denied' : 'not-ready' } };
    await expect(provider.catalog()).rejects.toMatchObject(error);
    await expect(provider.generate(generation)).rejects.toMatchObject(error);
    if (change === 'reloaded') {
      holdCatalog = false;
      await f.service.host.setEnabled(source.pluginId, true);
      expect((await provider.catalog()).status).toBe('ready');
    }
  },
  15_000,
);

it('confirms a committed workspace after audit degradation and reopens its CAS and audit history', async () => {
  const root = await fixtureDirectory();
  const selected = path.join(root, 'selected');
  await mkdir(selected);
  const data = path.join(root, 'data');
  const auditFile = path.join(data, 'agent-audit.jsonl');
  const backup = path.join(data, 'audit-backup.jsonl');
  const errors: unknown[] = [];
  const model = toolModel({
    'Pick workspace': [
      { name: 'workspace_request_change', args: { reason: 'Choose a workspace' } },
    ],
  });
  const f = await fixture(root, { client: model.client, onError: (error) => errors.push(error) });
  const policy = await withWorkspace(f, root, 'auto-workspace');
  const events = await startEvents(f);
  await f.send('Pick workspace');
  await vi.waitFor(() => expect(f.service.agent.pending().pendingPrompts).toHaveLength(1));
  const { promptId } = f.service.agent.pending().pendingPrompts[0]!;
  const history = ok(await getAgentAudit(f.transport)).entries;
  await rename(auditFile, backup);
  await mkdir(auditFile);
  const response = await f.post('/api/agent-policy', {
    workspaceRoot: selected,
    expectedRevision: policy.revision,
    scope: policy.scope,
    approval: policy.approval,
    networkPolicy: policy.networkPolicy,
    completePromptId: promptId,
  });
  expect(response.status).toBe(200);
  const persisted = ok(await getAgentPolicy(f.transport));
  expect(persisted).toMatchObject({ workspaceRoot: selected, revision: policy.revision + 1 });
  expect(await response.json()).toEqual({ ok: true, value: persisted });
  await f.idle();
  expect(model.toolOutputs('Pick workspace')).toMatchObject([
    { status: 'confirmed', workspacePath: selected },
  ]);
  expect(f.service.agent.pending().pendingPrompts).toEqual([]);
  expect(f.service.agent.audit.persistenceFailures).toBeGreaterThanOrEqual(2);
  expect(errors).toContainEqual(
    expect.objectContaining({ error: makeError('unavailable', false) }),
  );

  await events.close();
  await rmdir(auditFile);
  await rename(backup, auditFile);
  await appendFile(auditFile, '\n{"incomplete":');
  const store = path.join(data, 'agent-policy');
  const config = (await readdir(store)).find((name) => name.endsWith('.config.json'))!;
  const staleLock = path.join(store, config.replace(/\.config\.json$/u, '.lock'));
  await writeFile(staleLock, '', { flag: 'wx' });
  await f.restart();
  expect(ok(await getAgentPolicy(f.transport))).toEqual(persisted);
  expect(ok(await getAgentAudit(f.transport)).entries).toEqual(history);
  await expect(readFile(staleLock)).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await withWorkspace(f, root)).revision).toBe(policy.revision + 2);
}, 20_000);

it('settles allow-once, denial, questions and workspace picks, then fails closed on the last SSE disconnect', async () => {
  const root = await fixtureDirectory();
  const workspace = path.join(root, 'workspace');
  const nextWorkspace = path.join(root, 'next');
  await mkdir(workspace);
  await skill(path.join(nextWorkspace, '.agents/skills'), 'new-root', 'New workspace skill');
  const write = (file: string): Plan => ({
    name: 'fs_write',
    args: { path: file, content: 'approved bytes' },
  });
  const ask: Plan = {
    name: 'ask_user',
    args: { question: 'Pick a colour', options: ['blue', 'red'], allowFreeText: false },
  };
  const model = toolModel({
    'Allow write': [write('allowed.txt')],
    'Deny write': [write('denied.txt')],
    'Ask me': [ask],
    'Change workspace': [
      { name: 'workspace_request_change', args: { reason: 'Use the second folder' } },
    ],
    'Disconnect write': [write('offline.txt')],
    'Disconnect prompt': [ask],
  });
  const f = await fixture(root, { client: model.client });
  const policy = await withWorkspace(f, workspace);
  expect(
    await updateAgentPolicy(f.transport, {
      workspaceRoot: workspace,
      scope: 'full-access',
      approval: 'ask',
      networkPolicy: 'deny',
      expectedRevision: policy.revision,
    }),
  ).toMatchObject({ ok: false, error: { code: 'permission-denied' } });
  expect(
    (await f.request('/api/agent-policy', { headers: { Origin: 'https://foreign.invalid' } }))
      .status,
  ).toBe(403);

  const first = await startEvents(f);
  const last = await startEvents(f);
  const pending = async () => ok(await getAgentApprovals(f.transport));
  const approval = async (text: string) => {
    await vi.waitFor(
      async () => {
        const { pendingApprovals } = await pending();
        expect(
          pendingApprovals,
          text + ': ' + JSON.stringify(model.toolOutputs(text)),
        ).toHaveLength(1);
      },
      { timeout: 5000 },
    );
    return (await pending()).pendingApprovals[0]!;
  };
  function decision(
    { approvalId, actionDigest, policyEpoch }: AgentApprovalPrompt,
    approved: boolean,
  ) {
    return { approvalId, actionDigest, policyEpoch, approved };
  }
  const prompt = async (text: string) => {
    await vi.waitFor(
      async () => {
        expect(
          (await pending()).pendingPrompts,
          text + ': ' + JSON.stringify(model.toolOutputs(text)),
        ).toHaveLength(1);
      },
      { timeout: 5000 },
    );
    return (await pending()).pendingPrompts[0]!;
  };

  await f.send('Allow write');
  const allow = await approval('Allow write');
  expect(allow).toMatchObject({
    toolName: 'fs_write',
    riskTier: 'write-workspace',
    target: path.join(workspace, 'allowed.txt'),
  });
  expect((await f.post('/api/approvals/wrong-id/decision', decision(allow, true))).status).toBe(
    400,
  );
  expect(
    await decideAgentApproval(f.transport, {
      ...decision(allow, true),
      actionDigest: '0'.repeat(64),
    }),
  ).toMatchObject({ ok: false, error: { code: 'permission-denied' } });
  expect(
    (
      await f.post(`/api/approvals/${allow.approvalId}/decision`, decision(allow, true), {
        Origin: remoteOrigin,
      })
    ).status,
  ).toBe(200);
  await f.idle();
  expect(await readFile(path.join(workspace, 'allowed.txt'), 'utf8')).toBe('approved bytes');
  expect(await decideAgentApproval(f.transport, decision(allow, true))).toMatchObject({
    ok: false,
    error: { code: 'permission-denied' },
  });

  await f.send('Deny write');
  const deny = await approval('Deny write');
  ok(
    await decideAgentApproval(f.transport, {
      ...decision(deny, false),
      reason: 'Leave this file untouched',
    }),
  );
  await f.idle();
  await expect(readFile(path.join(workspace, 'denied.txt'))).rejects.toMatchObject({
    code: 'ENOENT',
  });
  expect(model.toolOutputs('Deny write')).toMatchObject([
    { ok: false, reason: 'Leave this file untouched' },
  ]);

  await f.send('Ask me');
  const question = await prompt('Ask me');
  expect(question).toMatchObject({ kind: 'ask-user', options: ['blue', 'red'] });
  expect(
    (
      await f.post('/api/prompts/wrong-id/answer', {
        promptId: question.promptId,
        selectedOption: 'blue',
      })
    ).status,
  ).toBe(400);
  ok(await answerAgentPrompt(f.transport, { promptId: question.promptId, selectedOption: 'blue' }));
  await f.idle();
  expect(model.toolOutputs('Ask me')).toMatchObject([{ selectedOption: 'blue' }]);

  await f.send('Change workspace');
  ok(await decideAgentApproval(f.transport, decision(await approval('Change workspace'), true)));
  const pick = await prompt('Change workspace');
  expect(pick.kind).toBe('workspace-pick');
  expect(
    (
      await f.post(`/api/prompts/${pick.promptId}/answer`, {
        promptId: pick.promptId,
        workspacePath: nextWorkspace,
      })
    ).status,
  ).toBe(400);
  const saved = ok(
    await updateAgentPolicy(f.transport, {
      workspaceRoot: nextWorkspace,
      expectedRevision: policy.revision,
      approval: policy.approval,
      scope: policy.scope,
      networkPolicy: policy.networkPolicy,
      completePromptId: pick.promptId,
    }),
  );
  expect(saved).toMatchObject({
    workspaceRoot: nextWorkspace,
    policyEpoch: policy.policyEpoch + 1,
  });
  await f.idle();
  expect(model.toolOutputs('Change workspace')).toMatchObject([
    { status: 'confirmed', workspacePath: nextWorkspace },
  ]);
  expect(ok(await getSkills(f.transport)).skills).toContainEqual(
    expect.objectContaining({ name: 'new-root' }),
  );
  await vi.waitFor(() =>
    expect(last.changes).toEqual(new Set(['approval', 'prompt', 'tool', 'policy', 'skill'])),
  );

  await f.send('Disconnect write');
  const offline = await approval('Disconnect write');
  await f.send('Disconnect prompt');
  await prompt('Disconnect prompt');
  await first.close();
  expect((await pending()).pendingApprovals).toHaveLength(1);
  await last.close();
  await vi.waitFor(async () =>
    expect(await pending()).toEqual({ pendingApprovals: [], pendingPrompts: [] }),
  );
  await f.idle();
  expect(await decideAgentApproval(f.transport, decision(offline, true))).toMatchObject({
    ok: false,
    error: { code: 'permission-denied' },
  });
  await expect(readFile(path.join(nextWorkspace, 'offline.txt'))).rejects.toMatchObject({
    code: 'ENOENT',
  });
  expect(ok(await getAgentAudit(f.transport)).entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        toolName: 'fs_write',
        event: 'denied',
        approvalId: offline.approvalId,
      }),
      expect.objectContaining({ toolName: 'ask_user', event: 'denied', errorCode: 'unavailable' }),
    ]),
  );
}, 90_000);
