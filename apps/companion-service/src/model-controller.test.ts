import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  JSON_MAX_BYTES,
  type CompanionCommandReceipt,
  type CompanionMagpieCatalog,
  type CompanionModelCommandResult,
  type CompanionModelFetchResult,
  type ManualConnectionSettings,
  type CompanionModelSaveCommand,
  type CompanionModelView,
  type CompanionSnapshot,
  type Result,
} from '@pet/contracts';
import { jsonPreflight } from '@pet/contracts/validation';
import {
  CredentialBroker,
  FileCiphertextStore,
  KernelFault,
  type SecretCipher,
} from '@pet/host-kernel';
import type { StateMethodOutputs } from '@pet/state-sqlite';
import {
  createFixtureModelClient,
  createFixtureModelPlugin,
  describeFixtureModel,
  fixtureModelManifest,
  FIXTURE_MODEL_CONNECTION,
  MAGPIE_CONNECTION,
  MANUAL_CONNECTION,
  type CompanionRuntime,
  type ModelConnectionDescription,
} from '@pet/companion-runtime';
import { createCompanionService } from './service.js';
import { credentialIngressAllowed } from './server.js';

const token = 'model-controller-test-operator-token-45c173';
const key = 'independent-gateway-key-canary-5d28490';
const cleanups: Array<() => Promise<void>> = [];
/** Single drain shared by afterEach and a suite afterAll; splice keeps repeated calls idempotent. */
async function drainCleanups(): Promise<void> {
  for (const close of cleanups.splice(0).reverse()) await close();
}
afterEach(drainCleanups);

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}
async function setup(
  publicOrigin?: string,
  withMagpieHandoff = false,
  desktopOwned = false,
  secretCipher?: SecretCipher,
) {
  const directory = await mkdtemp(path.join(tmpdir(), 'companion-model-http-'));
  const handoffPath = path.join(directory, 'magpie-agent.json');
  const calls: Array<{
    body: Record<string, unknown>;
    authorization: string | undefined;
    path: string | undefined;
  }> = [];
  let status = 200;
  let responseText = 'Gateway fixture OK';
  let protocolSettings: { eventType?: string; instructions?: string } = {};
  let hanging = false;
  let responseGate: Promise<void> | undefined;
  type FixtureToolCall = {
    callId: string;
    args(
      request: Record<string, unknown>,
    ): Record<string, unknown> | Promise<Record<string, unknown>>;
  };
  const nextToolCalls = new Map<'start_work' | 'say', FixtureToolCall>();
  let closedStreams = 0;
  const native = createFixtureModelClient();
  const gateway = createServer((incoming, outgoing) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
      const body = chunks.length
        ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>)
        : {};
      if (incoming.method === 'GET') {
        calls.push({ body, authorization: incoming.headers.authorization, path: incoming.url });
        outgoing.writeHead(200, { 'Content-Type': 'application/json' });
        outgoing.end(JSON.stringify({ data: [{ id: 'backup-model' }] }));
        return;
      }
      calls.push({ body, authorization: incoming.headers.authorization, path: incoming.url });
      if (hanging) {
        outgoing.on('close', () => {
          closedStreams++;
        });
        outgoing.writeHead(200, { 'Content-Type': 'text/event-stream' });
        outgoing.write(': controlled hanging stream\n\n');
        return;
      }
      if (responseGate) await responseGate;
      if (outgoing.destroyed) return;
      if (status !== 200) {
        outgoing.writeHead(status);
        outgoing.end(responseText);
        return;
      }
      const generation = await native.respond({ model: String(body['model']), input: [] });
      const item = generation.response.output[0];
      if (!item || item.type !== 'message') throw new Error('missing fixture output');
      const tools = body['tools'];
      const toolName =
        Array.isArray(tools) && tools.length === 1 && tools[0]?.name === 'say'
          ? 'say'
          : 'start_work';
      const call = nextToolCalls.get(toolName);
      nextToolCalls.delete(toolName);
      const output = call
        ? {
            type: 'function_call' as const,
            id: `fc_${call.callId}`,
            call_id: call.callId,
            name: toolName,
            arguments: JSON.stringify(await call.args(body)),
            status: 'completed',
          }
        : {
            ...item,
            content: [{ type: 'output_text', text: responseText, annotations: [], logprobs: [] }],
          };
      const completed = {
        ...generation.response,
        ...(protocolSettings.instructions !== undefined
          ? { instructions: protocolSettings.instructions }
          : {}),
        output: [output],
      };
      if (body['stream'] === true) {
        const events = [
          {
            type: 'response.created',
            response: { ...completed, status: 'in_progress', output: [] },
          },
          {
            type: 'response.output_item.added',
            output_index: 0,
            item:
              output.type === 'function_call'
                ? { ...output, status: 'in_progress', arguments: '' }
                : { ...output, status: 'in_progress', content: [] },
          },
          ...(output.type === 'function_call'
            ? [
                {
                  type: 'response.function_call_arguments.delta',
                  item_id: output.id,
                  output_index: 0,
                  delta: output.arguments,
                },
                {
                  type: 'response.function_call_arguments.done',
                  item_id: output.id,
                  output_index: 0,
                  arguments: output.arguments,
                },
              ]
            : []),
          {
            type: 'response.output_item.done',
            output_index: 0,
            item: output,
          },
          { type: 'response.completed', response: completed },
        ].map((event, sequence_number) => ({ ...event, sequence_number }));
        const prefix = protocolSettings.eventType ? [{ type: protocolSettings.eventType }] : [];
        outgoing.writeHead(200, { 'Content-Type': 'text/event-stream' });
        outgoing.end(
          [...prefix, ...events].map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
        );
      } else {
        outgoing.writeHead(200, { 'Content-Type': 'application/json' });
        outgoing.end(JSON.stringify(completed));
      }
    })().catch(() => outgoing.destroy());
  });
  await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  const address = gateway.address();
  if (!address || typeof address === 'string') throw new Error('missing gateway port');
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  const options = {
    dataDirectory: directory,
    token,
    port: 0,
    desktopOwned,
    ...(secretCipher ? { secretCipher } : {}),
    ...(publicOrigin ? { publicOrigin } : {}),
    ...(withMagpieHandoff ? { magpieHandoffPath: handoffPath } : {}),
  };
  let service = await createCompanionService(options);
  cleanups.push(async () => {
    await service.close();
    gateway.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      gateway.close((error) => (error ? reject(error) : resolve())),
    );
    const target = await realpath(directory);
    if (
      path.dirname(target) !== (await realpath(tmpdir())) ||
      !path.basename(target).startsWith('companion-model-http-')
    )
      throw new Error('unexpected cleanup target');
    await rm(target, { recursive: true });
  });
  const request = async <T>(
    route: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; result: Result<T> }> => {
    const response = await fetch(service.url + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, result: (await response.json()) as Result<T> };
  };
  const view = async (): Promise<CompanionModelView> =>
    value((await request<CompanionModelView>('/api/model')).result);
  const save = async (
    current: CompanionModelView,
    config?: Record<string, string>,
    connectorId = MAGPIE_CONNECTION,
    mode: 'scripted' | 'model' = 'scripted',
  ) => {
    const connector = current.connectors.find((entry) => entry.id === connectorId);
    if (!connector) throw new Error('missing connector');
    return request<CompanionModelCommandResult>('/api/model', {
      commandId: crypto.randomUUID(),
      expectedProfileRevision: current.profileRevision,
      connectorId,
      expectedConfigRevision: connector.configRevision,
      mode,
      ...(config ? { config } : {}),
    });
  };
  return {
    directory,
    baseUrl,
    calls,
    request,
    view,
    save,
    service: () => service,
    setResponse(code: number, text: string) {
      status = code;
      responseText = text;
    },
    setHanging() {
      hanging = true;
    },
    setProtocol(value: { eventType?: string; instructions?: string }) {
      protocolSettings = value;
    },
    closedStreams: () => closedStreams,
    holdResponse(gate: Promise<void>) {
      responseGate = gate;
    },
    completeNextWithTool(
      name: 'start_work' | 'say',
      callId: string,
      args: FixtureToolCall['args'],
    ) {
      nextToolCalls.set(name, { callId, args });
    },
    async writeHandoff(handoff: unknown) {
      await writeFile(handoffPath, JSON.stringify(handoff));
    },
    async restart() {
      await service.close();
      service = await createCompanionService(options);
    },
  };
}

function magpieSave(view: CompanionModelView, catalogRevision: string | null, modelId: string) {
  const connector = view.connectors.find(({ id }) => id === MAGPIE_CONNECTION);
  if (!connector || catalogRevision === null) throw new Error('missing Magpie selection');
  return {
    commandId: crypto.randomUUID(),
    expectedProfileRevision: view.profileRevision,
    connectorId: connector.id,
    expectedConfigRevision: connector.configRevision,
    mode: 'model',
    magpie: { catalogRevision, modelId },
  } satisfies CompanionModelSaveCommand;
}

function magpieTest(view: CompanionModelView) {
  if (!view.applied) throw new Error('missing applied binding');
  return {
    commandId: crypto.randomUUID(),
    connectorId: view.applied.connectorId,
    expectedConfigRevision: view.applied.configRevision,
    expectedCredentialVersion: view.applied.credentialVersion,
  };
}

function fixtureCipher(): SecretCipher {
  const encryptionKey = randomBytes(32);
  return {
    async encrypt(plaintext) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
      const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
    },
    async decrypt(ciphertext) {
      const encrypted = Buffer.from(ciphertext);
      const decipher = createDecipheriv('aes-256-gcm', encryptionKey, encrypted.subarray(0, 12));
      decipher.setAuthTag(encrypted.subarray(12, 28));
      const plaintext = Buffer.concat([
        decipher.update(encrypted.subarray(28)),
        decipher.final(),
      ]).toString('utf8');
      return { plaintext, shouldReEncrypt: false };
    },
  };
}

it('restores, borrows and removes sealed manual credentials across service restarts', async () => {
  const f = await setup(undefined, false, true, fixtureCipher());
  const vault = path.join(f.directory, 'vault');
  const primary = {
    id: 'primary',
    label: 'Primary',
    baseUrl: f.baseUrl,
    authMode: 'api-key',
    models: [
      {
        id: 'primary-model',
        label: 'Primary model',
        contextWindow: 8192,
        maxOutputTokens: 1024,
        supportsImages: false,
      },
    ],
  } as const;
  const backup = {
    ...primary,
    id: 'backup',
    label: 'Backup',
    baseUrl: f.baseUrl + '/backup',
    models: [{ ...primary.models[0], id: 'backup-model' }],
  };
  const backupKey = key + '-backup';
  const connector = (view: CompanionModelView) => {
    const manual = view.connectors.find(({ id }) => id === MANUAL_CONNECTION);
    if (!manual) throw new Error('missing manual connector');
    return manual;
  };
  const save = async (config: ManualConnectionSettings, activate?: boolean) => {
    const view = await f.view();
    const command = {
      commandId: crypto.randomUUID(),
      connectorId: MANUAL_CONNECTION,
      expectedProfileRevision: view.profileRevision,
      expectedConfigRevision: connector(view).configRevision,
      mode: 'model',
      config,
      ...(activate === undefined ? {} : { activate }),
    };
    return {
      command,
      saved: value((await f.request<CompanionModelCommandResult>('/api/model', command)).result)
        .view,
    };
  };
  const binding = async (providerId: string) => {
    const current = connector(await f.view());
    const credential = current.providerCredentials?.[providerId];
    if (!credential) throw new Error('missing provider credentials');
    return {
      providerId,
      expectedConfigRevision: current.configRevision,
      expectedCredentialVersion: credential.version,
    };
  };
  const write = async (providerId: string, apiKey: string | null) =>
    value(
      (
        await f.request<CompanionModelView>('/api/model/credential', {
          ...(await binding(providerId)),
          connectorId: MANUAL_CONNECTION,
          apiKey,
        })
      ).result,
    );
  const probe = async (
    providerId: string,
    modelId: string,
    field: 'check' | 'diagnosticCheck' = 'diagnosticCheck',
    state: 'verified' | 'failed' = 'verified',
  ) => {
    const command = {
      ...(await binding(providerId)),
      commandId: crypto.randomUUID(),
      connectorId: MANUAL_CONNECTION,
      modelId,
    };
    expect((await f.request('/api/model/test', command)).status).toBe(202);
    await vi.waitFor(async () =>
      expect((await f.view())[field]).toMatchObject({
        state,
        commandId: command.commandId,
        binding: {
          connectorId: MANUAL_CONNECTION,
          providerId,
          modelId,
          configRevision: command.expectedConfigRevision,
          credentialVersion: command.expectedCredentialVersion,
        },
      }),
    );
  };

  const magpie = value(
    (
      await f.save(
        await f.view(),
        {
          baseUrl: f.baseUrl,
          model: 'active-magpie',
          authMode: 'local-client-id',
        },
        MAGPIE_CONNECTION,
        'model',
      )
    ).result,
  ).view;
  const config = {
    providers: [primary, backup],
    activeProviderId: primary.id,
    activeModelId: primary.models[0].id,
  };
  const { command, saved } = await save(config, false);
  expect(saved.desired).toEqual(magpie.desired);
  expect(saved.applied).toEqual(magpie.applied);
  expect(saved.profileRevision).toBe(magpie.profileRevision);
  expect((await f.request('/api/model', { ...command, activate: true })).result).toMatchObject({
    ok: false,
    error: { code: 'conflict' },
  });
  const primaryView = await write(primary.id, key);
  expect(connector(primaryView).providerCredentials?.[primary.id]).toMatchObject({
    source: 'stored',
    available: true,
  });
  await write(backup.id, backupKey);
  const sealed = await readdir(vault);
  expect(sealed).toHaveLength(2);
  for (const file of sealed) {
    expect(await readFile(path.join(vault, file), 'utf8')).not.toContain(key);
  }

  const cleared = await write(backup.id, null);
  expect(connector(cleared).providerCredentials?.[backup.id]?.available).toBe(false);
  for (const target of [
    { ...config, activeProviderId: backup.id, activeModelId: backup.models[0]!.id },
    { ...config, providers: [{ ...primary, baseUrl: f.baseUrl + '/other' }, backup] },
    { ...config, activeModelId: null },
  ]) {
    const rejected = await f.request('/api/model', {
      ...command,
      commandId: crypto.randomUUID(),
      expectedConfigRevision: connector(cleared).configRevision,
      config: target,
      activate: true,
    });
    expect(rejected).toMatchObject({ result: { ok: false, error: { code: 'not-ready' } } });
    const current = await f.view();
    expect(magpie.applied?.connectorId).toBe(MAGPIE_CONNECTION);
    expect(current).toMatchObject({
      applied: magpie.applied,
      desired: magpie.desired,
      profileRevision: magpie.profileRevision,
      enabled: true,
      error: null,
    });
    expect(connector(current).configRevision).toBe(connector(cleared).configRevision);
  }
  await write(backup.id, backupKey);

  const fetched = value(
    (
      await f.request<CompanionModelFetchResult>(
        '/api/model/fetch-models',
        await binding(backup.id),
      )
    ).result,
  );
  expect(fetched.models).toEqual([{ id: 'backup-model', label: 'backup-model' }]);
  await probe(backup.id, 'backup-model');
  expect((await f.view()).applied).toEqual(magpie.applied);
  expect(f.calls).toMatchObject([
    { path: '/v1/backup/models', authorization: 'Bearer ' + backupKey },
    {
      path: '/v1/backup/responses',
      authorization: 'Bearer ' + backupKey,
      body: { model: 'backup-model' },
    },
  ]);

  const { saved: active } = await save(config);
  expect(active.applied).toMatchObject({ providerId: primary.id, modelId: primary.models[0].id });
  const oldVersion = active.applied?.credentialVersion;
  await f.restart();
  const recovered = await f.view();
  expect(recovered.applied).toMatchObject({
    providerId: primary.id,
    modelId: primary.models[0].id,
  });
  expect(recovered.applied?.credentialVersion).not.toBe(oldVersion);
  expect(recovered.enabled).toBe(true);
  const client = f.service().models.connections.clientFor(f.service().host.owner());
  const generation = await client.respond({
    model: primary.models[0].id,
    input: [{ type: 'message', role: 'user', content: 'Call after restart' }],
  });
  expect(generation.response.status).toBe('completed');
  expect(f.calls.at(-1)).toMatchObject({ path: '/v1/responses', authorization: 'Bearer ' + key });

  await probe(primary.id, primary.models[0].id, 'check');
  const verified = (await f.view()).check;
  f.setResponse(401, 'Backup refused the key');
  await probe(backup.id, 'backup-model', 'diagnosticCheck', 'failed');
  const failed = await f.view();
  expect(failed.check).toEqual(verified);
  expect(failed.diagnosticCheck?.error?.code).toBe('auth-failed');
  const rotated = await write(backup.id, backupKey);
  expect(rotated.check).toEqual(verified);
  expect(rotated.diagnosticCheck).toBeUndefined();
  f.setResponse(200, 'Gateway fixture OK');
  await probe(backup.id, 'backup-model');
  expect((await f.view()).applied).toEqual(recovered.applied);
  expect(f.calls.at(-1)).toMatchObject({
    path: '/v1/backup/responses',
    authorization: 'Bearer ' + backupKey,
  });
  const moved = { ...primary, baseUrl: f.baseUrl + '/new' };
  const changed = await save({ ...config, providers: [moved, backup] }, false);
  expect(changed.saved.applied).toBeNull();
  expect(changed.saved.diagnosticCheck).toBeUndefined();
  expect(connector(changed.saved).providerCredentials?.[primary.id]).toMatchObject({
    source: 'none',
    available: false,
  });
  expect(await readdir(vault)).toHaveLength(1);
  await write(backup.id, null);
  expect(await readdir(vault)).toHaveLength(0);
  await write(backup.id, backupKey);
  await save({ ...config, providers: [moved, { ...backup, authMode: 'none' }] }, false);
  expect(await readdir(vault)).toHaveLength(0);
  await write(primary.id, key);
  await save({ providers: [backup], activeProviderId: null, activeModelId: null }, false);
  expect(await readdir(vault)).toHaveLength(0);
}, 20_000);

it.each(['move', 'remove', 'disable-auth'] as const)(
  'recovers a retired vault key when the process stops before deletion (%s)',
  async (change) => {
    const cipher = fixtureCipher();
    const f = await setup(undefined, false, true, cipher);
    const primary = {
      id: 'primary',
      label: 'Primary',
      baseUrl: f.baseUrl,
      authMode: 'api-key',
      models: [],
    } as const;
    const backup = { ...primary, id: 'backup', baseUrl: f.baseUrl + '/backup' };
    const owner = { pluginId: 'pet.model-connection-manual', instanceId: 'default' };
    const vault = new CredentialBroker({
      cipher,
      store: new FileCiphertextStore(path.join(await realpath(f.directory), 'vault')),
    });
    cleanups.push(async () => vault.dispose());
    const keyFor = ({ id, baseUrl }: { id: string; baseUrl: string }) =>
      'manual-' + createHash('sha256').update(`${id}\0${baseUrl}`).digest('hex').slice(0, 32);
    const connector = (view: CompanionModelView) => {
      const manual = view.connectors.find(({ id }) => id === MANUAL_CONNECTION);
      if (!manual) throw new Error('missing manual connector');
      return manual;
    };
    const save = async (providers: ManualConnectionSettings['providers']) => {
      const view = await f.view();
      return f.request<CompanionModelCommandResult>('/api/model', {
        commandId: crypto.randomUUID(),
        connectorId: MANUAL_CONNECTION,
        expectedProfileRevision: view.profileRevision,
        expectedConfigRevision: connector(view).configRevision,
        mode: 'model',
        activate: false,
        config: { providers, activeProviderId: null, activeModelId: null },
      });
    };
    const configured = connector(value((await save([primary, backup])).result).view);
    value(
      (
        await f.request<CompanionModelView>('/api/model/credential', {
          connectorId: MANUAL_CONNECTION,
          providerId: backup.id,
          expectedConfigRevision: configured.configRevision,
          expectedCredentialVersion: configured.providerCredentials?.[backup.id]?.version,
          apiKey: key + '-backup',
        })
      ).result,
    );
    // The retiring key existed before the journal was introduced.
    await vault.setSecret(owner, keyFor(primary), key);

    const providers =
      change === 'remove'
        ? [backup]
        : [
            change === 'move'
              ? { ...primary, baseUrl: f.baseUrl + '/new' }
              : { ...primary, authMode: 'none' as const },
            backup,
          ];
    const deleteSecret = CredentialBroker.prototype.deleteSecret;
    const interrupted = vi
      .spyOn(CredentialBroker.prototype, 'deleteSecret')
      .mockImplementation(function (this: CredentialBroker, namespace, id) {
        if (id === keyFor(primary)) throw new KernelFault('unavailable');
        return deleteSecret.call(this, namespace, id);
      });
    try {
      expect((await save(providers)).result).toMatchObject({
        ok: false,
        error: { code: 'unavailable' },
      });
      expect(connector(await f.view()).manual?.providers).toEqual(providers);
      expect(await vault.hasSecret(owner, keyFor(primary))).toBe(true);
      expect(await vault.hasSecret(owner, keyFor(backup))).toBe(true);
    } finally {
      interrupted.mockRestore();
    }
    await f.restart();
    expect(await vault.hasSecret(owner, keyFor(primary))).toBe(false);
    expect(await vault.hasSecret(owner, keyFor(backup))).toBe(true);
    expect(connector(await f.view()).providerCredentials?.[backup.id]?.source).toBe('stored');
  },
);

describe('owned Magpie catalog over HTTP', () => {
  const catalogPath = '/api/model/magpie-catalog';
  // The sanitized Windows Magpie 0.1.4947 handoff, without its ephemeral URL.
  const group = { id: 'group/pet-fixture-route', label: 'Pet Fixture Route · routing group' };
  const ordinary = {
    id: 'pet-fixture/vendor/alpha-chat',
    label: 'vendor/alpha-chat · pet-fixture',
  };
  const handoff = { version: 1, clientId: 'magpie-dsh-pet', models: [group, ordinary] };

  it('projects the real handoff, rejects stale selections and manual provenance, and uses both full IDs', async () => {
    const f = await setup(undefined, true);
    const readCatalog = async () =>
      value((await f.request<CompanionMagpieCatalog>(catalogPath)).result);
    const connected = { ...handoff, baseUrl: f.baseUrl };
    const narrowed = { ...connected, models: [group] };
    expect(await readCatalog()).toEqual({ status: 'unlinked', revision: null, models: [] });
    await f.writeHandoff({ ...connected, models: [] });
    expect(await readCatalog()).toEqual({ status: 'empty', revision: null, models: [] });
    await f.writeHandoff({ ...connected, gatewayKey: key });
    expect(await readCatalog()).toEqual({ status: 'invalid', revision: null, models: [] });
    await f.writeHandoff(connected);
    const original = await readCatalog();
    expect(original).toEqual({
      status: 'ready',
      revision: expect.stringMatching(/^[a-f0-9]{64}$/),
      models: connected.models,
    });
    expect(await readCatalog()).toEqual(original);
    const remote = { Origin: 'https://pet.example' };
    expect((await f.request(catalogPath, undefined, remote)).status).toBe(403);
    expect(
      (await f.request(catalogPath, undefined, { Authorization: 'Bearer invalid' })).status,
    ).toBe(401);
    const initial = await f.view();
    const originalSelection = magpieSave(initial, original.revision, group.id);
    expect((await f.request('/api/model', originalSelection, remote)).status).toBe(403);
    expect((await f.request('/api/model', { ...originalSelection, config: {} })).status).toBe(400);
    const { magpie, ...manual } = originalSelection;
    expect(
      (
        await f.request('/api/model', {
          ...manual,
          config: {
            baseUrl: f.baseUrl,
            model: magpie.modelId,
            authMode: 'local-client-id',
            magpieManaged: true,
          },
        })
      ).status,
    ).toBe(400);
    expect(await f.view()).toEqual(initial);
    await f.writeHandoff(narrowed);
    const refreshed = await readCatalog();
    expect(refreshed.revision).not.toBe(original.revision);
    expect(refreshed.models).toEqual(narrowed.models);
    expect((await f.request('/api/model', originalSelection)).status).toBe(409);
    expect(
      (await f.request('/api/model', magpieSave(initial, refreshed.revision, ordinary.id))).status,
    ).toBe(409);

    await f.writeHandoff(connected);
    for (const [index, { id: modelId }] of handoff.models.entries()) {
      const before = f.calls.length;
      const selection = magpieSave(await f.view(), (await readCatalog()).revision, modelId);
      const saved = value(
        (await f.request<CompanionModelCommandResult>('/api/model', selection)).result,
      ).view;
      expect(f.calls).toHaveLength(before);
      expect(saved).toMatchObject({
        enabled: true,
        check: { state: 'configured' },
        applied: { connectorId: MAGPIE_CONNECTION },
      });
      expect(saved.connectors.find(({ id }) => id === MAGPIE_CONNECTION)).toMatchObject({
        model: modelId,
        settings: null,
        magpie: { available: true },
      });
      for (const privateValue of [f.baseUrl, 'magpie-dsh-pet', key, f.directory])
        expect(JSON.stringify(saved)).not.toContain(privateValue);
      const check = magpieTest(saved);
      expect((await f.request('/api/model/test', check)).status).toBe(202);
      await vi.waitFor(async () =>
        expect((await f.view()).check).toMatchObject({
          commandId: check.commandId,
          state: 'verified',
          evidence: 'network',
          binding: saved.applied,
        }),
      );
      expect(f.calls).toHaveLength(before + 1);
      expect(
        (
          await f.request('/api/messages', {
            commandId: crypto.randomUUID(),
            text: `Say hello using ${modelId}`,
          })
        ).status,
      ).toBe(202);
      await vi.waitFor(async () => {
        const snapshot = value((await f.request<CompanionSnapshot>('/api/snapshot')).result);
        expect(snapshot.messages.filter(({ role }) => role === 'assistant')).toHaveLength(
          index + 1,
        );
      });
      expect(f.calls).toHaveLength(before + 2);
      for (const call of f.calls.slice(before))
        expect(call).toMatchObject({ path: '/v1/responses', body: { model: modelId } });
    }

    await f.restart();
    const reopened = await f.view();
    expect(reopened).toMatchObject({ enabled: true, check: { state: 'configured' } });
    await f.writeHandoff(narrowed);
    const denied = await f.request('/api/messages', {
      commandId: crypto.randomUUID(),
      text: 'Withdrawn route',
    });
    expect(denied.result).toMatchObject({ ok: false, error: { code: 'not-ready' } });
    const withdrawn = await f.view();
    expect(withdrawn).toMatchObject({
      applied: null,
      enabled: false,
      check: { state: 'configured' },
    });
    expect(withdrawn.connectors.find(({ id }) => id === MAGPIE_CONNECTION)).toMatchObject({
      model: ordinary.id,
      magpie: { available: false },
    });
    expect((await f.request('/api/model/test', magpieTest(reopened))).result).toMatchObject({
      ok: false,
      error: { code: 'not-ready' },
    });
    expect(f.calls).toHaveLength(4);

    const manualConfig = {
      baseUrl: f.baseUrl,
      model: 'manual/fixture',
      authMode: 'local-client-id',
    };
    const manualView = value(
      (await f.save(withdrawn, manualConfig, MAGPIE_CONNECTION, 'model')).result,
    ).view;
    expect(manualView.applied?.connectorId).toBe(MAGPIE_CONNECTION);
    const connector = manualView.connectors.find(({ id }) => id === MAGPIE_CONNECTION);
    expect(connector?.settings).toEqual(manualConfig);
    expect(connector?.magpie).toBeUndefined();
    expect(f.calls).toHaveLength(4);
  }, 30_000);

  it.runIf(process.platform === 'win32' && process.arch === 'x64')(
    'runs owned document work through native model tools and keeps the artifact after restart',
    async () => {
      const f = await setup(undefined, true, true);
      const readSnapshot = async () =>
        value((await f.request<CompanionSnapshot>('/api/snapshot')).result);
      const initial = await f.view();
      expect(initial).toMatchObject({
        desired: { mode: 'model' },
        applied: null,
        enabled: false,
        check: { state: 'unconfigured' },
        error: { code: 'not-ready' },
      });
      expect((await f.save(initial)).result).toMatchObject({
        ok: false,
        error: { code: 'permission-denied' },
      });
      expect(
        (await f.request('/api/messages', { commandId: crypto.randomUUID(), text: 'Hello' }))
          .result,
      ).toMatchObject({ ok: false, error: { code: 'not-ready' } });
      expect((await readSnapshot()).messages).toEqual([]);
      expect(f.calls).toHaveLength(0);

      await f.writeHandoff({ ...handoff, baseUrl: f.baseUrl });
      const catalog = value((await f.request<CompanionMagpieCatalog>(catalogPath)).result);
      const model = ordinary.id;
      const saved = value(
        (
          await f.request<CompanionModelCommandResult>(
            '/api/model',
            magpieSave(initial, catalog.revision, model),
          )
        ).result,
      ).view;
      const check = magpieTest(saved);
      expect((await f.request('/api/model/test', check)).status).toBe(202);
      await vi.waitFor(async () =>
        expect((await f.view()).check).toMatchObject({
          commandId: check.commandId,
          state: 'verified',
          evidence: 'network',
        }),
      );
      expect(
        (
          await f.request('/api/tasks', {
            commandId: crypto.randomUUID(),
            title: 'JavaScript request',
            code: '1',
          })
        ).result,
      ).toMatchObject({ ok: false, error: { code: 'unavailable' } });

      const name = '交付清单.md';
      const content = '# 交付清单\n\n- 核对版本\n- 运行测试\n- 归档产物\n';
      const text =
        '请生成一份名为交付清单.md 的 Markdown 文件，标题是「交付清单」，列出核对版本、运行测试、归档产物三项，并把文件交给我。';
      const submitWork = async (title: string, path: string, callId: string) => {
        let resolveInput: (inputId: string | null) => void = () => {};
        const input = new Promise<string | null>((resolve) => {
          resolveInput = resolve;
        });
        f.completeNextWithTool('start_work', callId, async () => ({
          inputId: await input,
          title,
          document: { path, content },
        }));
        const response = await f.request<CompanionCommandReceipt>('/api/messages', {
          commandId: crypto.randomUUID(),
          text,
        });
        resolveInput(response.result.ok ? response.result.value.messageId : null);
        expect(response.status).toBe(202);
        const { messageId } = value(response.result);
        if (!messageId) throw new Error('Expected an admitted document input');
        return messageId;
      };
      const awaitSettledInput = (id: string) =>
        vi.waitFor(
          async () => {
            const input = await f.service().runtime.state('getInput', {
              id,
              scope: { kind: 'management' },
            });
            expect(input, `document input ${id}`).toMatchObject({
              phase: 'completed',
              cleanup: 'settled',
            });
          },
          { timeout: 10_000 },
        );
      const awaitTask = (title: string, status: 'completed' | 'failed') =>
        vi.waitFor(
          async () => {
            const task = (await readSnapshot()).tasks.find((entry) => entry.title === title);
            if (!task) throw new Error('Expected a durable document task');
            expect(task.status).toBe(status);
            return task;
          },
          { timeout: 10_000 },
        );

      const replyCallId = 'document-reply';
      const replyText = '交付清单已附上。';
      f.completeNextWithTool('say', replyCallId, (request) => {
        const artifactId = JSON.stringify(request['input']).match(/\bartifact-[a-f0-9]{48}\b/)?.[0];
        if (!artifactId) throw new Error('missing artifact ID in the work-result context');
        return { text: replyText, attachments: [{ kind: 'artifact', id: artifactId }] };
      });
      const requestInputId = await submitWork('交付清单', name, 'document-success');
      await vi.waitFor(() =>
        expect(f.calls[1]).toMatchObject({
          path: '/v1/responses',
          body: {
            model,
            tools: expect.arrayContaining([
              expect.objectContaining({
                name: 'start_work',
                type: 'function',
                parameters: expect.objectContaining({
                  required: ['inputId', 'title', 'document'],
                  additionalProperties: false,
                }),
              }),
            ]),
          },
        }),
      );
      const completed = await awaitTask('交付清单', 'completed');
      expect(completed.exitCode).toBe(0);
      const artifact = completed.artifacts[0];
      expect(completed.artifacts).toHaveLength(1);
      if (!artifact) throw new Error('Expected a durable document artifact');
      expect(artifact).toMatchObject({
        taskId: completed.id,
        name,
        mediaType: 'text/markdown',
        sizeBytes: Buffer.byteLength(content),
      });
      const replyReceipt = await vi.waitFor(
        () => {
          const receipt = f.calls
            .flatMap(({ body }) => (Array.isArray(body['input']) ? body['input'] : []))
            .find((item) => item?.type === 'function_call_output' && item.call_id === replyCallId);
          expect(receipt).toBeDefined();
          return receipt;
        },
        { timeout: 10_000 },
      );
      expect(replyReceipt).toMatchObject({ output: expect.stringContaining('Reply committed.') });
      const inputId = `work-event-${completed.executionId}`;
      await Promise.all([awaitSettledInput(requestInputId), awaitSettledInput(inputId)]);
      const taskReplies = ({ messages }: CompanionSnapshot) =>
        messages.filter(
          (message) => message.role === 'assistant' && message.taskId === completed.id,
        );
      const replies = taskReplies(await readSnapshot());
      expect(replies).toHaveLength(1);
      const [reply] = replies;
      expect(reply).toMatchObject({
        text: replyText,
        taskId: completed.id,
        inputId,
        audience: { kind: 'owner-private' },
        materials: [
          {
            kind: 'file',
            name,
            mediaType: 'application/octet-stream',
            sizeBytes: Buffer.byteLength(content),
            originInputIds: [inputId],
          },
        ],
      });
      const material = reply?.materials?.[0];
      if (!material) throw new Error('Expected the published document attachment');
      const route = `/api/artifacts/${artifact.id}`;
      const materialRoute = `/api/materials/${material.id}`;
      const download = (pathname: string) =>
        fetch(f.service().url + pathname, { headers: { Authorization: `Bearer ${token}` } });
      expect((await f.request(route, undefined, { Authorization: 'Bearer invalid' })).status).toBe(
        401,
      );
      const first = await download(route);
      expect(first.status).toBe(200);
      expect(first.headers.get('Content-Type')).toBe('text/markdown');
      expect(await first.text()).toBe(content);
      const attachment = await download(materialRoute);
      expect(attachment.status).toBe(200);
      expect(attachment.headers.get('Content-Type')).toBe('application/octet-stream');
      expect(await attachment.text()).toBe(content);

      const rejectedInputId = await submitWork('保留名校验', 'NUL.md', 'document-invalid-name');
      const failed = await awaitTask('保留名校验', 'failed');
      expect(failed).toMatchObject({ error: { code: 'invalid-input' }, artifacts: [] });
      await Promise.all([
        awaitSettledInput(rejectedInputId),
        awaitSettledInput(`work-event-${failed.executionId}`),
      ]);

      const modelRequests = f.calls.length;
      await f.restart();
      const restarted = await readSnapshot();
      expect(restarted.tasks).toContainEqual(completed);
      expect(taskReplies(restarted)).toEqual([reply]);
      expect(f.calls).toHaveLength(modelRequests);
      expect(await (await download(route)).text()).toBe(content);
      expect(await (await download(materialRoute)).text()).toBe(content);
      expect(await f.view()).toMatchObject({ desired: { mode: 'model' }, enabled: true });
    },
    30_000,
  );

  it('invalidates a delayed test when Magpie disconnects before the response completes', async () => {
    const f = await setup(undefined, true);
    const connected = { ...handoff, baseUrl: f.baseUrl };
    await f.writeHandoff(connected);
    const catalog = value((await f.request<CompanionMagpieCatalog>(catalogPath)).result);
    const command = magpieSave(await f.view(), catalog.revision, ordinary.id);
    const saved = value(
      (await f.request<CompanionModelCommandResult>('/api/model', command)).result,
    ).view;
    const check = magpieTest(saved);
    let release = () => {};
    f.holdResponse(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    try {
      expect((await f.request('/api/model/test', check)).status).toBe(202);
      await vi.waitFor(() => expect(f.calls).toHaveLength(1));
      // Magpie restores an otherwise empty handoff to {} on clean detach.
      await f.writeHandoff({});
      release();
      await vi.waitFor(() => expect(f.service().models.isChecking()).toBe(false));
      // Restore before any view read so projection cannot hide a stale successful check.
      await f.writeHandoff(connected);
      expect(await f.view()).toMatchObject({
        applied: saved.applied,
        check: { commandId: null, state: 'configured', binding: null, evidence: null },
      });
      await f.writeHandoff({});
      expect(value((await f.request<CompanionMagpieCatalog>(catalogPath)).result)).toEqual({
        status: 'unlinked',
        revision: null,
        models: [],
      });
      expect(await f.view()).toMatchObject({ applied: null, enabled: false });
      expect(f.calls).toHaveLength(1);
    } finally {
      release();
    }
  });
});

it('does not expose or select a participation source through foreground model controls', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'companion-model-purpose-'));
  const sourceDirectory = path.join(directory, 'judgment-source');
  const manifest = { ...fixtureModelManifest, id: 'pet.judgment-model-fixture' };
  const connectorId = `${manifest.id}/fixture`;
  await mkdir(sourceDirectory);
  await writeFile(path.join(sourceDirectory, 'plugin.json'), JSON.stringify(manifest));
  cleanups.push(async () => {
    const target = await realpath(directory);
    if (
      path.dirname(target) !== (await realpath(tmpdir())) ||
      !path.basename(target).startsWith('companion-model-purpose-')
    )
      throw new Error('unexpected cleanup target');
    await rm(target, { recursive: true });
  });
  const service = await createCompanionService({
    dataDirectory: path.join(directory, 'data'),
    token,
    port: 0,
    connectionPlugins: [
      (ports) => ({
        manifest,
        directory: sourceDirectory,
        definition: createFixtureModelPlugin(ports),
        enabled: false,
        preset: 'allow',
        connection: {
          providerId: 'fixture',
          purpose: 'qq-participation',
          describeConfig: describeFixtureModel,
        },
      }),
    ],
  });
  cleanups.push(() => service.close());
  const before = await service.models.view();
  expect(service.models.connections.list('qq-participation').map(([key]) => key)).toContain(
    connectorId,
  );
  expect(before.connectors.some((entry) => entry.id === connectorId)).toBe(false);
  await expect(
    service.models.save({
      commandId: crypto.randomUUID(),
      expectedProfileRevision: before.profileRevision,
      connectorId,
      expectedConfigRevision: 1,
      mode: 'model',
    }),
  ).rejects.toMatchObject({ error: { code: 'invalid-input' } });
  const after = await service.models.view();
  expect(after.profileRevision).toBe(before.profileRevision);
  expect(after.desired).toEqual(before.desired);
});

it('permits controlled loopback/SSH only, not a claimed remote TLS entry through a local proxy', () => {
  expect(
    credentialIngressAllowed({
      remoteAddress: '10.1.0.8',
      host: 'pet.example',
      origin: 'https://pet.example',
    }),
  ).toBe(false);
  expect(
    credentialIngressAllowed({
      remoteAddress: '127.0.0.1',
      host: 'pet.example',
      origin: 'https://pet.example',
    }),
  ).toBe(false);
  expect(
    credentialIngressAllowed({
      remoteAddress: '127.0.0.1',
      host: '10.1.0.7',
      origin: 'http://10.1.0.7',
    }),
  ).toBe(false);
  expect(
    credentialIngressAllowed({
      remoteAddress: '::ffff:127.0.0.1',
      host: 'localhost:4120',
      origin: undefined,
    }),
  ).toBe(true);
});

it('saves without calling, explicitly checks the same native SSE binding once, and labels replacement fixture', async () => {
  const f = await setup();
  const initial = await f.view();
  expect(initial.check.state).toBe('unconfigured');
  expect(initial.enabled).toBe(false);
  const saved = value(
    (
      await f.save(initial, {
        baseUrl: f.baseUrl,
        model: 'provider/fixture',
        authMode: 'local-client-id',
      })
    ).result,
  ).view;
  expect(f.calls).toHaveLength(0);
  expect(saved.applied?.connectorId).toBe(MAGPIE_CONNECTION);
  expect(saved.enabled).toBe(false);
  const test = {
    commandId: crypto.randomUUID(),
    connectorId: MAGPIE_CONNECTION,
    expectedConfigRevision: saved.applied?.configRevision,
    expectedCredentialVersion: saved.applied?.credentialVersion,
  };
  const accepted = await f.request<CompanionModelCommandResult>('/api/model/test', test);
  expect(accepted.status).toBe(202);
  await vi.waitFor(async () => expect((await f.view()).check.state).toBe('verified'));
  expect(f.calls).toHaveLength(1);
  expect(f.calls[0]).toMatchObject({
    path: '/v1/responses',
    authorization: 'Bearer magpie-dsh-pet',
    body: { model: 'provider/fixture', stream: true, store: false, max_output_tokens: 256 },
  });
  expect(JSON.stringify(f.calls[0]?.body)).not.toContain('Previously committed');
  expect(
    value((await f.request<CompanionModelCommandResult>('/api/model/test', test)).result).receipt
      .status,
  ).toBe('duplicate');
  expect(f.calls).toHaveLength(1);
  const before = value((await f.request<CompanionSnapshot>('/api/snapshot')).result);
  const alternate = value(
    (await f.save(await f.view(), undefined, FIXTURE_MODEL_CONNECTION, 'model')).result,
  ).view;
  expect(alternate.enabled).toBe(true);
  const fixtureTest = {
    commandId: crypto.randomUUID(),
    connectorId: FIXTURE_MODEL_CONNECTION,
    expectedConfigRevision: alternate.applied?.configRevision,
    expectedCredentialVersion: alternate.applied?.credentialVersion,
  };
  expect((await f.request('/api/model/test', fixtureTest)).status).toBe(202);
  await vi.waitFor(async () => expect((await f.view()).check.state).toBe('verified'));
  expect((await f.view()).check.evidence).toBe('synthetic');
  expect(f.calls).toHaveLength(1);
  const after = value((await f.request<CompanionSnapshot>('/api/snapshot')).result);
  expect(after.agent.id).toBe(before.agent.id);
  expect(after.agent.harness).toBe(before.agent.harness);
});

it('keeps independent gateway keys out of storage and binds availability to full target plus process generation', async () => {
  const f = await setup();
  const saved = value(
    (
      await f.save(await f.view(), {
        baseUrl: f.baseUrl,
        model: 'provider/fixture',
        authMode: 'gateway-key',
      })
    ).result,
  ).view;
  const connector = saved.connectors.find((entry) => entry.id === MAGPIE_CONNECTION);
  if (!connector) throw new Error('missing connector');
  expect(connector.credential).toMatchObject({ required: true, available: false, writable: true });
  const credential = {
    connectorId: connector.id,
    expectedConfigRevision: connector.configRevision,
    expectedCredentialVersion: connector.credential.version,
    apiKey: key,
  };
  const supplied = value(
    (await f.request<CompanionModelView>('/api/model/credential', credential)).result,
  );
  expect(supplied.applied).not.toBeNull();
  expect(JSON.stringify(supplied)).not.toContain(key);
  const old = supplied.connectors.find((entry) => entry.id === MAGPIE_CONNECTION);
  if (!old) throw new Error('missing connector');
  const form = { ...credential, expectedCredentialVersion: old.credential.version };
  await f.restart();
  const restarted = await f.view();
  expect(restarted.check.state).toBe('configured');
  const missing = restarted.connectors.find((entry) => entry.id === MAGPIE_CONNECTION);
  expect(missing?.credential.available).toBe(false);
  expect(missing?.credential.version).not.toBe(old.credential.version);
  expect((await f.request('/api/model/credential', form)).status).toBe(409);
  if (!missing) throw new Error('missing connector');
  value(
    (
      await f.request<CompanionModelView>('/api/model/credential', {
        ...form,
        expectedCredentialVersion: missing.credential.version,
      })
    ).result,
  );
  const changed = value(
    (
      await f.save(await f.view(), {
        baseUrl: f.baseUrl.replace('/v1', '/other/v1'),
        model: 'provider/fixture',
        authMode: 'gateway-key',
      })
    ).result,
  ).view;
  expect(
    changed.connectors.find((entry) => entry.id === MAGPIE_CONNECTION)?.credential.available,
  ).toBe(false);
  expect(changed.applied).toBeNull();
  expect(f.calls).toHaveLength(0);
  const scan = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) await scan(file);
      else expect((await readFile(file)).includes(Buffer.from(key))).toBe(false);
    }
  };
  await scan(f.directory);
});

it.each([false, true])(
  'uses the Magpie provider seam and classifies actual protocol errors separately from network; unknown=%s',
  async (unknown) => {
    const f = await setup();
    f.setProtocol({
      eventType: unknown ? 'vendor.unobserved' : 'codex.rate_limits',
      instructions: 'synthetic instruction '.repeat(1100),
    });
    const saved = value(
      (
        await f.save(await f.view(), {
          baseUrl: f.baseUrl,
          model: 'provider/fixture',
          authMode: 'local-client-id',
        })
      ).result,
    ).view;
    const command = {
      commandId: crypto.randomUUID(),
      connectorId: MAGPIE_CONNECTION,
      expectedConfigRevision: saved.applied?.configRevision,
      expectedCredentialVersion: saved.applied?.credentialVersion,
    };
    expect((await f.request('/api/model/test', command)).status).toBe(202);
    await vi.waitFor(async () =>
      expect((await f.view()).check.state).toBe(unknown ? 'failed' : 'verified'),
    );
    const result = await f.view();
    expect(result.check.error?.code ?? null).toBe(unknown ? 'unavailable' : null);
    if (unknown) expect(result.check.error?.retryable).toBe(false);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]?.body['max_output_tokens']).toBe(256);
    expect(f.calls[0]?.body['stream']).toBe(true);
  },
);

it('records wrong gateway-key failure without changing into scripted success or echoing provider text', async () => {
  const f = await setup();
  f.setResponse(401, `refused credential ${key}`);
  const saved = value(
    (
      await f.save(await f.view(), {
        baseUrl: f.baseUrl,
        model: 'provider/fixture',
        authMode: 'local-client-id',
      })
    ).result,
  ).view;
  const command = {
    commandId: crypto.randomUUID(),
    connectorId: MAGPIE_CONNECTION,
    expectedConfigRevision: saved.applied?.configRevision,
    expectedCredentialVersion: saved.applied?.credentialVersion,
  };
  expect((await f.request('/api/model/test', command)).status).toBe(202);
  await vi.waitFor(async () => expect((await f.view()).check.state).toBe('failed'));
  const failed = await f.view();
  expect(failed.check.error?.code).toBe('auth-failed');
  expect(JSON.stringify(failed)).not.toContain(key);
  expect(f.calls).toHaveLength(1);
});

it.each(['http://10.1.0.7:4120', 'https://pet.example'])(
  'makes writable false for remote entry %s and refuses the same private key write',
  async (origin) => {
    const f = await setup(origin);
    const saved = value(
      (
        await f.save(await f.view(), {
          baseUrl: f.baseUrl,
          model: 'provider/fixture',
          authMode: 'gateway-key',
        })
      ).result,
    ).view;
    const connector = saved.connectors.find((entry) => entry.id === MAGPIE_CONNECTION);
    if (!connector) throw new Error('missing connector');
    const headers = { Origin: origin, Host: new URL(origin).host };
    const unsafe = value(
      (await f.request<CompanionModelView>('/api/model', undefined, headers)).result,
    );
    expect(
      unsafe.connectors.find((entry) => entry.id === MAGPIE_CONNECTION)?.credential.writable,
    ).toBe(false);
    const rejected = await f.request(
      '/api/model/credential',
      {
        connectorId: connector.id,
        expectedConfigRevision: connector.configRevision,
        expectedCredentialVersion: connector.credential.version,
        apiKey: key,
      },
      headers,
    );
    expect(rejected.status).toBe(403);
    expect(
      (await f.view()).connectors.find((entry) => entry.id === MAGPIE_CONNECTION)?.credential
        .available,
    ).toBe(false);
    expect(f.calls).toHaveLength(0);
  },
);

it('revokes an admitted check through the real socket and retains a truthful failed outcome', async () => {
  const f = await setup();
  const saved = value(
    (
      await f.save(await f.view(), {
        baseUrl: f.baseUrl,
        model: 'provider/fixture',
        authMode: 'local-client-id',
      })
    ).result,
  ).view;
  f.setHanging();
  const command = {
    commandId: crypto.randomUUID(),
    connectorId: MAGPIE_CONNECTION,
    expectedConfigRevision: saved.applied?.configRevision,
    expectedCredentialVersion: saved.applied?.credentialVersion,
  };
  expect((await f.request('/api/model/test', command)).status).toBe(202);
  await vi.waitFor(() => expect(f.calls).toHaveLength(1));
  f.service().host.permissionControl.revoke({
    pluginId: 'pet.model-connection-magpie',
    instanceId: 'default',
  });
  await vi.waitFor(async () => expect((await f.view()).check.state).toBe('failed'));
  await vi.waitFor(() => expect(f.closedStreams()).toBe(1));
  expect((await f.view()).check.error?.code).toBe('permission-denied');
  expect(f.service().host.permissions.diagnostics().leases).toBe(0);
  expect(f.service().host.tasks.diagnostics().pendingWork).toBe(0);
});

it.each(['memory', 'environment'] as const)(
  'retires the %s key when switching away and requires explicit target-bound re-entry',
  async (source) => {
    const f = await setup();
    let current = value(
      (
        await f.save(await f.view(), {
          baseUrl: f.baseUrl,
          model: 'provider/fixture',
          authMode: 'gateway-key',
        })
      ).result,
    ).view;
    let connector = current.connectors.find((entry) => entry.id === MAGPIE_CONNECTION);
    if (!connector) throw new Error('missing connector');
    if (source === 'environment') {
      await f.service().models.seedEnvironment(MAGPIE_CONNECTION, key, f.baseUrl);
      current = value((await f.save(await f.view())).result).view;
    } else
      current = value(
        (
          await f.request<CompanionModelView>('/api/model/credential', {
            connectorId: MAGPIE_CONNECTION,
            expectedConfigRevision: connector.configRevision,
            expectedCredentialVersion: connector.credential.version,
            apiKey: key,
          })
        ).result,
      );
    connector = current.connectors.find((entry) => entry.id === MAGPIE_CONNECTION);
    if (!connector || !current.applied) throw new Error('key was not applied');
    const previous = connector;
    const away = value((await f.save(current, undefined, FIXTURE_MODEL_CONNECTION)).result).view;
    const retired = away.connectors.find((entry) => entry.id === MAGPIE_CONNECTION);
    expect(retired?.credential.available).toBe(false);
    expect(retired?.credential.version).not.toBe(previous.credential.version);
    const returned = value((await f.save(away, undefined, MAGPIE_CONNECTION)).result).view;
    expect(returned.applied).toBeNull();
    expect(
      returned.connectors.find((entry) => entry.id === MAGPIE_CONNECTION)?.credential.available,
    ).toBe(false);
    expect(
      (
        await f.request('/api/model/credential', {
          connectorId: MAGPIE_CONNECTION,
          expectedConfigRevision: previous.configRevision,
          expectedCredentialVersion: previous.credential.version,
          apiKey: key,
        })
      ).status,
    ).toBe(409);
    expect(f.calls).toHaveLength(0);
  },
);

it('retires the predecessor key after selection commit even when cleanup fails and the same intent retries', async () => {
  const f = await setup();
  const configured = value(
    (
      await f.save(await f.view(), {
        baseUrl: f.baseUrl,
        model: 'provider/fixture',
        authMode: 'gateway-key',
      })
    ).result,
  ).view;
  const connector = configured.connectors.find((entry) => entry.id === MAGPIE_CONNECTION);
  if (!connector) throw new Error('missing connector');
  const healthy = value(
    (
      await f.request<CompanionModelView>('/api/model/credential', {
        connectorId: MAGPIE_CONNECTION,
        expectedConfigRevision: connector.configRevision,
        expectedCredentialVersion: connector.credential.version,
        apiKey: key,
      })
    ).result,
  );
  const original = healthy.connectors.find((entry) => entry.id === MAGPIE_CONNECTION);
  const alternate = healthy.connectors.find((entry) => entry.id === FIXTURE_MODEL_CONNECTION);
  if (!original || !alternate) throw new Error('missing connectors');
  const command = {
    commandId: crypto.randomUUID(),
    connectorId: FIXTURE_MODEL_CONNECTION,
    expectedProfileRevision: healthy.profileRevision,
    expectedConfigRevision: alternate.configRevision,
    mode: 'scripted',
  };
  const rejected = await f.request('/api/model', {
    ...command,
    commandId: crypto.randomUUID(),
    expectedProfileRevision: healthy.profileRevision + 1,
  });
  expect(rejected.status).toBe(409);
  expect(
    (await f.view()).connectors.find((entry) => entry.id === MAGPIE_CONNECTION)?.credential,
  ).toEqual(original.credential);
  const retiring = vi
    .spyOn(f.service().runtime, 'retireForeground')
    .mockRejectedValueOnce(new KernelFault('unavailable'));
  try {
    expect((await f.request('/api/model', command)).status).toBe(503);
    const partial = await f.view();
    expect(partial.desired.connectorId).toBe(FIXTURE_MODEL_CONNECTION);
    expect(
      partial.connectors.find((entry) => entry.id === MAGPIE_CONNECTION)?.credential.available,
    ).toBe(false);
    expect(
      partial.connectors.find((entry) => entry.id === MAGPIE_CONNECTION)?.credential.version,
    ).not.toBe(original.credential.version);
    const retried = value(
      (await f.request<CompanionModelCommandResult>('/api/model', command)).result,
    );
    expect(retried.receipt.status).toBe('duplicate');
    const returned = value((await f.save(retried.view, undefined, MAGPIE_CONNECTION)).result).view;
    expect(returned.applied).toBeNull();
    expect(
      returned.connectors.find((entry) => entry.id === MAGPIE_CONNECTION)?.credential.available,
    ).toBe(false);
    expect(f.calls).toHaveLength(0);
  } finally {
    retiring.mockRestore();
  }
});

it('does not poison a healthy applied binding with stale save/key request errors', async () => {
  const f = await setup();
  const healthy = value(
    (await f.save(await f.view(), undefined, FIXTURE_MODEL_CONNECTION, 'model')).result,
  ).view;
  const connector = healthy.connectors.find((entry) => entry.id === FIXTURE_MODEL_CONNECTION);
  if (!connector) throw new Error('missing connector');
  expect(healthy.enabled).toBe(true);
  expect(healthy.error).toBeNull();
  expect(
    (
      await f.request('/api/model', {
        commandId: crypto.randomUUID(),
        connectorId: connector.id,
        expectedProfileRevision: healthy.profileRevision - 1,
        expectedConfigRevision: connector.configRevision,
        mode: 'model',
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await f.request('/api/model/credential', {
        connectorId: connector.id,
        expectedConfigRevision: connector.configRevision,
        expectedCredentialVersion: 'old-process:old-slot',
        apiKey: 'a',
      })
    ).status,
  ).toBe(409);
  const after = await f.view();
  expect(after.error).toBeNull();
  expect(after.applied).toEqual(healthy.applied);
  expect(after.enabled).toBe(true);
  expect(after.connectors).toEqual(healthy.connectors);
});

it('atomically prevents a second paid request when a pre-lock lookup races a completed identical check', async () => {
  const f = await setup();
  const saved = value(
    (
      await f.save(await f.view(), {
        baseUrl: f.baseUrl,
        model: 'provider/fixture',
        authMode: 'local-client-id',
      })
    ).result,
  ).view;
  const command = {
    commandId: crypto.randomUUID(),
    connectorId: MAGPIE_CONNECTION,
    expectedConfigRevision: saved.applied?.configRevision,
    expectedCredentialVersion: saved.applied?.credentialVersion,
  };
  const runtime = f.service().runtime;
  const original = runtime.state.bind(runtime);
  let release: () => void = () => {};
  let enter: () => void = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  let first = true;
  const spy = vi.spyOn(runtime, 'state').mockImplementation((async (method, input, ...rest) => {
    const result = await original(method, input, ...rest);
    if (
      first &&
      method === 'getCommand' &&
      (input as { commandId?: string }).commandId === command.commandId
    ) {
      first = false;
      enter();
      await released;
    }
    return result;
  }) as CompanionRuntime['state']);
  const delayed = f.request<CompanionModelCommandResult>('/api/model/test', command);
  await entered;
  try {
    expect((await f.request('/api/model/test', command)).status).toBe(202);
    await vi.waitFor(async () => expect((await f.view()).check.state).toBe('verified'));
    expect(f.calls).toHaveLength(1);
    release();
    expect(value((await delayed).result).receipt.status).toBe('duplicate');
    expect(f.calls).toHaveLength(1);
  } finally {
    release();
    await delayed;
    spy.mockRestore();
  }
});

it.each(['extra-field', 'oversized', 'bad-auth', 'bad-shape'] as const)(
  'rejects a custom projector %s without leaking settings or failing the history snapshot',
  async (mode) => {
    const f = await setup();
    const memory = await f.service().runtime.state('memorySnapshot', {});
    await f.service().runtime.state('rememberFact', {
      expectedMemoryRevision: memory.memoryRevision,
      expectedFactRevision: 0,
      origin: { kind: 'owner-form' },
      commandId: crypto.randomUUID(),
      key: 'preserved',
      value: 'authoritative',
    });
    const registration = f.service().models.connections.registration(MAGPIE_CONNECTION);
    const config = await f
      .service()
      .host.configs.get({ pluginId: registration.manifest.id, instanceId: 'default' });
    if (!config.ok) throw new Error('missing config');
    const valid = registration.connection.describeConfig(config.value.data);
    if (!valid.settings) throw new Error('missing settings');
    const settings =
      mode === 'extra-field'
        ? { ...valid.settings, apiKey: key }
        : mode === 'oversized'
          ? { ...valid.settings, baseUrl: 'https://example.test/' + 'p'.repeat(2048) }
          : mode === 'bad-auth'
            ? {
                ...valid.settings,
                baseUrl: 'https://remote.example/v1',
                authMode: 'local-client-id',
              }
            : [valid.settings];
    const spy = vi
      .spyOn(registration.connection, 'describeConfig')
      .mockReturnValue({ ...valid, settings } as unknown as ModelConnectionDescription);
    try {
      const view = await f.view();
      expect(view.error?.code).toBe('invalid-input');
      expect(view.connectors.find((entry) => entry.id === MAGPIE_CONNECTION)?.settings).toBeNull();
      expect(JSON.stringify(view)).not.toContain(key);
      const snapshot = await f.request<CompanionSnapshot>('/api/snapshot');
      expect(snapshot.status).toBe(200);
      expect(value(snapshot.result).facts).toContainEqual(
        expect.objectContaining({ key: 'preserved', value: 'authoritative' }),
      );
      expect(Buffer.byteLength(JSON.stringify(snapshot.result))).toBeLessThan(JSON_MAX_BYTES);
    } finally {
      spy.mockRestore();
    }
  },
);

describe('final snapshot budget over retained history', () => {
  type Fixture = Awaited<ReturnType<typeof setup>>;
  let f: Fixture;
  let raw: StateMethodOutputs['snapshot'];
  let maximum: CompanionModelView;
  // Retained history costs ~296 authorized capability round trips (~23s), so it is prepared once
  // outside the case budget; the final Result/snapshot boundary keeps its own 20s budget below.
  beforeAll(async () => {
    f = await setup();
    const runtime = f.service().runtime;
    for (let index = 0; index < 24; index++) {
      const accepted = await runtime.state('createTask', {
        commandId: `budget-task-${index}`,
        title: 'T'.repeat(160),
        code: 'fixture()',
      });
      await runtime.state('updateTask', {
        taskId: accepted.task.id,
        status: 'completed',
        exitCode: 0,
        stdout: 's'.repeat(12000),
        stderr: 'e'.repeat(12000),
      });
      const memory = await runtime.state('memorySnapshot', {});
      await runtime.state('rememberFact', {
        expectedMemoryRevision: memory.memoryRevision,
        expectedFactRevision: 0,
        origin: { kind: 'owner-form' },
        commandId: `budget-fact-${index}`,
        key: `fact-${index}`,
        value: 'f'.repeat(200),
      });
    }
    for (let index = 0; index < 100; index++) {
      const accepted = await runtime.state('acceptMessage', {
        commandId: `budget-message-${index}`,
        text: 'm'.repeat(8000),
      });
      // This fixture represents retained history, not one hundred live ready inputs.
      await runtime.state('updateInput', {
        id: accepted.message.id,
        phase: 'completed',
        cleanup: 'settled',
      });
    }
    raw = await runtime.state('snapshot', {});
    const initial = await f.view();
    const first = initial.connectors[0];
    if (!first) throw new Error('missing initial connector');
    const url = 'https://example.test/' + 'p'.repeat(2048 - 'https://example.test/'.length);
    maximum = {
      ...initial,
      connectors: Array.from({ length: 8 }, (_, index) => ({
        ...first,
        id: index === 0 ? MAGPIE_CONNECTION : `pet.connector-${index}/provider`,
        label: 'L'.repeat(80),
        model: 'M'.repeat(128),
        settings: { baseUrl: url, model: 'M'.repeat(128), authMode: 'gateway-key' },
        credential: {
          required: true,
          available: false,
          source: 'none',
          version: 'v'.repeat(128),
          writable: true,
        },
      })),
      check: { ...initial.check, state: 'configured' },
    };
  }, 60_000);
  // If the case is filtered out or fails before afterEach, still join the real HTTP/runtime work.
  afterAll(drainCleanups);

  it('budgets real SQLite history once at the final Result/snapshot boundary with maximum connector metadata', async () => {
    const runtime = f.service().runtime;
    expect(
      Buffer.byteLength(JSON.stringify(raw)) + Buffer.byteLength(JSON.stringify(maximum)),
    ).toBeGreaterThan(JSON_MAX_BYTES);
    runtime.setModelControls({
      view: async () => maximum,
      admitForeground: () => f.service().models.admitForeground(),
      isChecking: () => false,
      close: () => f.service().models.close(),
    });
    const response = await f.request<CompanionSnapshot>('/api/snapshot');
    expect(response.status).toBe(200);
    expect(Buffer.byteLength(JSON.stringify(response.result))).toBeLessThanOrEqual(JSON_MAX_BYTES);
    expect(jsonPreflight(response.result).ok).toBe(true);
    const snapshot = value(response.result);
    expect(snapshot.facts).toEqual(raw.facts);
    expect(snapshot.projection).toEqual({
      hasMoreMessages: true,
      hasMoreTasks: true,
      taskDetailsTruncated: true,
    });
    expect(snapshot.messages.length).toBeLessThan(raw.messages.length);
  }, 20000);
});
