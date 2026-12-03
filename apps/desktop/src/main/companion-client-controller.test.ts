import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type ServerResponse, type IncomingMessage } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  DesktopCompanionController,
  companionEndpoint,
  initialDesktopCompanionState,
  desktopPersonalSnapshot,
} from './companion-client-controller.js';
import {
  COMPANION_MAGPIE_CONNECTOR_ID,
  COMPANION_MANUAL_CONNECTOR_ID,
  DESKTOP_COMPANION_IPC,
  DESKTOP_COMPANION_AGENT_IPC,
  COMPANION_MATERIAL_IMAGE_MAX_BYTES,
  makeError,
  SPEECH_AUDIO_HEADER,
  SPEECH_FORMAT,
  type CompanionMagpieCatalog,
  type CompanionModelView,
  type AgentPermissionPolicyView,
  type ManualConnectionSettings,
  type CompanionSnapshot,
  type Result,
  type SpeechSegmentKey,
} from '@pet/contracts';
import { KernelFault } from '@pet/host-kernel';
import type { SpeechConnectionEvent } from './companion-speech-service.js';
import type {
  DesktopAgentDirectories,
  DesktopCompanionHostPort,
  DesktopCompanionSource,
} from './companion-client-types.js';
import { handleDesktopCompanionRequest } from './companion-client-request.js';
import { DeploymentChoiceController } from './deployment-choice.js';
import { handleDeploymentRequest } from './deployment-request.js';
import { LocalAgentLifecycle } from './local-agent-lifecycle.js';
import { createDesktopCompanionBridge } from '../preload/companion-bridge.js';
const close: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const stop of close.splice(0).reverse()) await stop();
});
const snapshot: CompanionSnapshot = {
  protocolVersion: 1,
  epoch: 'epoch',
  cursor: 0,
  now: 1,
  agent: {
    id: 'agent',
    name: 'same',
    profileRevision: 1,
    harness: 'fixture',
    mode: 'scripted',
    status: 'ready',
    error: null,
  },
  messages: [],
  tasks: [],
  facts: [],
  plugins: [],
};
const agentPolicy = {
  workspaceRoot: null,
  revision: 1,
  policyEpoch: 1,
  scope: 'workspace-write',
  approval: 'ask',
  networkPolicy: 'ask',
  preset: 'workspace-ask',
} satisfies AgentPermissionPolicyView;

async function fixture(
  projected: CompanionSnapshot = snapshot,
  openExternal?: (url: string) => Promise<void>,
  directories?: DesktopAgentDirectories,
) {
  const responses = new Set<ServerResponse>();
  const messages: string[] = [];
  const messageCommands: unknown[] = [];
  const petInteractions: unknown[] = [];
  let failReads = false;
  let rejectsAvatarVocab = false;
  let streamsOpened = 0;
  let snapshotReads = 0;
  let receiptGate: Promise<void> | null = null;
  let dropReceipt = false;
  let admitted = 0;
  let speechRoute: ((request: IncomingMessage, response: ServerResponse) => boolean) | null = null;
  const server = createServer((request, response) => {
    if (request.headers.authorization !== `Bearer ${'t'.repeat(24)}`) {
      response
        .writeHead(401)
        .end(JSON.stringify({ ok: false, error: makeError('auth-failed', false) }));
      return;
    }
    if (speechRoute?.(request, response)) return;
    if (request.url?.startsWith('/api/events')) {
      streamsOpened++;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(': keepalive\n\n');
      responses.add(response);
      response.on('close', () => responses.delete(response));
      return;
    }
    if (request.url === '/api/snapshot') {
      snapshotReads++;
      if (failReads) {
        response.writeHead(503).end('{}');
        return;
      }
      response.end(JSON.stringify({ ok: true, value: projected }));
      return;
    }
    if (
      request.url === '/api/messages' ||
      request.url === '/api/tasks/task/stop' ||
      request.url === '/api/pet-interactions'
    ) {
      let body = '';
      request.on('data', (data) => {
        body += data;
      });
      request.on('end', () => {
        const command = JSON.parse(body);
        const isPetInteraction = request.url === '/api/pet-interactions';
        if (isPetInteraction) petInteractions.push(command);
        if (request.url === '/api/messages') {
          messages.push(command.text);
          messageCommands.push(command);
          if (rejectsAvatarVocab && Object.hasOwn(command, 'avatarVocab')) {
            response.statusCode = 400;
            response.end(JSON.stringify({ ok: false, error: makeError('invalid-input') }));
            return;
          }
        }
        const serialized = JSON.stringify({
          ok: true,
          value: isPetInteraction
            ? null
            : {
                commandId: command.commandId,
                status: 'accepted',
                messageId: request.url === '/api/messages' ? 'm' : null,
                taskId: request.url === '/api/messages' ? null : 'task',
              },
        });
        admitted++;
        void Promise.resolve(receiptGate).then(() => {
          if (dropReceipt) response.destroy();
          else response.end(serialized);
        });
      });
      return;
    }
    response.writeHead(404).end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  let revision = 1;
  const abort = new AbortController();
  const source = (): DesktopCompanionSource => ({
    owner: { pluginId: 'pet.companion-client', instanceId: 'default', generation: 1 },
    digest: 'digest',
    policyEpoch: 1,
    configRevision: revision,
    baseUrl,
    signal: abort.signal,
  });
  let listener = (_revision: number, _baseUrl: string) => {};
  const host: DesktopCompanionHostPort = {
    readEndpoint: async () => ({ ok: true, value: { baseUrl, revision } }),
    readSource: async () => ({ ok: true, value: source() }),
    saveEndpoint: async (_url, expected) => {
      if (expected !== revision) return { ok: false, error: makeError('conflict', false) };
      revision++;
      listener(revision, baseUrl);
      return {
        ok: true,
        value: { baseUrl, configRevision: revision, source: { ok: true, value: source() } },
      };
    },
    onConfigurationCommit: (next) => {
      listener = next;
      return () => {};
    },
    isCurrent: async (entry) => entry.configRevision === revision && !abort.signal.aborted,
    withToken: async (_source, token, signal, operation) => operation(token, signal),
  };
  const controller = new DesktopCompanionController(
    host,
    { choose: async () => null },
    () => {},
    openExternal,
    directories,
  );
  await controller.initialize();
  close.push(async () => {
    for (const response of responses) response.end();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  close.push(() => controller.close());
  return {
    controller,
    host,
    messages,
    messageCommands,
    petInteractions,
    rejectAvatarVocab: () => {
      rejectsAvatarVocab = true;
    },
    baseUrl,
    abort,
    streamsOpened: () => streamsOpened,
    reads: () => snapshotReads,
    admitted: () => admitted,
    setProjection: (value: CompanionSnapshot) => {
      projected = value;
    },
    holdReceipt: (gate: Promise<void>, drop: boolean) => {
      receiptGate = gate;
      dropReceipt = drop;
    },
    emitRaw: (raw: string | Uint8Array) => {
      for (const response of responses) response.write(raw);
    },
    speechRoute: (route: (request: IncomingMessage, response: ServerResponse) => boolean) => {
      speechRoute = route;
    },
    emitRefresh: () => {
      for (const response of responses) response.write('event: refresh\ndata: {}\n\n');
    },
    failReads: (value: boolean) => {
      failReads = value;
    },
    endStreams: () => {
      for (const response of responses) response.end();
    },
  };
}
describe('shared desktop contract seam', () => {
  it('publishes local failure stages after switching from a failed remote connection', async () => {
    const f = await fixture();
    let failReadiness = true;
    const start = vi.fn(async () => {
      let exit = () => {};
      const exited = new Promise<number>((resolve) => {
        exit = () => resolve(0);
      });
      return {
        ready: failReadiness
          ? Promise.reject(new KernelFault('unavailable'))
          : Promise.resolve({ baseUrl: f.baseUrl, token: 't'.repeat(24) }),
        exited,
        close: async () => {
          exit();
          return 0;
        },
      };
    });
    const lifecycle = new LocalAgentLifecycle(f.controller, start);
    close.push(() => lifecycle.close());
    const failed = { phase: 'failed', error: { code: 'unavailable' } };

    lifecycle.select('remote');
    expect(
      await f.controller.connect({
        baseUrl: f.baseUrl,
        token: 'x'.repeat(24),
        expectedRevision: 1,
      }),
    ).toMatchObject({
      ok: true,
      value: { mode: 'remote', phase: 'offline', error: { code: 'auth-failed' } },
    });

    lifecycle.select('local');
    await vi.waitFor(async () =>
      expect(await f.controller.getState()).toMatchObject({
        value: {
          mode: 'remote',
          baseUrl: f.baseUrl,
          localAgent: { ...failed, failureStage: 'start' },
        },
      }),
    );
    expect(f.reads()).toBe(0);

    failReadiness = false;
    f.failReads(true);
    lifecycle.select('local', true);
    await vi.waitFor(async () =>
      expect(await f.controller.getState()).toMatchObject({
        value: { localAgent: { ...failed, failureStage: 'connect' } },
      }),
    );
    expect(f.reads()).toBe(1);

    f.failReads(false);
    lifecycle.select('local', true);
    expect(await f.controller.getState()).toHaveProperty('value.localAgent', {
      phase: 'starting',
      error: null,
    });
    await vi.waitFor(async () => {
      const state = await f.controller.getState();
      expect(state).toHaveProperty('value.phase', 'live');
      expect(state).toHaveProperty('value.localAgent', { phase: 'running', error: null });
    });
    expect(start).toHaveBeenCalledTimes(3);
  });

  it('restores a saved remote endpoint and publishes a new mode as soon as its write commits', async () => {
    const { controller, host, baseUrl } = await fixture();
    expect(await controller.getState()).toMatchObject({
      value: { source: 'ready', mode: 'remote', baseUrl, configRevision: 1, phase: 'idle' },
    });
    host.readEndpoint = async () => ({ ok: true, value: { baseUrl: '', revision: 1 } });
    await controller.initialize();
    expect(await controller.getState()).toMatchObject({
      value: { source: 'ready', mode: 'local-host', baseUrl: '', configRevision: 1 },
    });
    const saveEndpoint = host.saveEndpoint;
    let release = () => {};
    const afterCommit = new Promise<void>((resolve) => {
      release = resolve;
    });
    host.saveEndpoint = async (url, expected) => {
      const saved = await saveEndpoint(url, expected);
      await afterCommit;
      return saved;
    };
    const connecting = controller.connect({ baseUrl, token: 't'.repeat(24), expectedRevision: 1 });
    try {
      await vi.waitFor(async () =>
        expect(await controller.getState()).toMatchObject({
          value: { source: 'ready', mode: 'remote', baseUrl, configRevision: 2, phase: 'idle' },
        }),
      );
    } finally {
      release();
      await connecting;
    }
    expect(await connecting).toMatchObject({ ok: true, value: { mode: 'remote', phase: 'live' } });
  });

  it('hands the selected Agent to one native callback under the real current token lifetime', async () => {
    const f = await fixture();
    const connected = await f.controller.connect({
      baseUrl: f.baseUrl,
      token: 't'.repeat(24),
      expectedRevision: 1,
    });
    if (!connected.ok || !connected.value.connectionId) throw new Error('connect failed');
    const target = { connectionId: connected.value.connectionId };
    const rejected = vi.fn(async () => ({ ok: true as const, value: null }));
    expect((await f.controller.handoffCurrentAgent({ connectionId: 'retired' }, rejected)).ok).toBe(
      false,
    );
    expect(rejected).not.toHaveBeenCalled();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let capturedSignal: AbortSignal | undefined;
    const entered = vi.fn();
    const handoff = f.controller.handoffCurrentAgent(target, async (agent, signal) => {
      entered(agent);
      capturedSignal = signal;
      await gate;
      return { ok: true, value: null };
    });
    await vi.waitFor(() =>
      expect(entered).toHaveBeenCalledWith({
        baseUrl: f.baseUrl,
        agentId: 'agent',
        agentEpoch: 'epoch',
        token: 't'.repeat(24),
      }),
    );
    let retired = false;
    const disconnect = f.controller.disconnect(target).then(() => {
      retired = true;
    });
    await vi.waitFor(() => expect(capturedSignal?.aborted).toBe(true));
    expect(retired).toBe(false);
    release();
    expect((await handoff).ok).toBe(false);
    await disconnect;
    expect(retired).toBe(true);
    expect(JSON.stringify(await f.controller.getState())).not.toContain('t'.repeat(24));
  });
  it('delivers formal events synchronously and observes malformed events without disrupting text', async () => {
    const f = await fixture();
    const observed: SpeechConnectionEvent[] = [];
    f.controller.onSpeechEvent((event) => observed.push(event));
    await f.controller.connect({ baseUrl: f.baseUrl, token: 't'.repeat(24), expectedRevision: 1 });
    await vi.waitFor(() => expect(f.streamsOpened()).toBe(1));
    const reads = f.reads();
    f.emitRaw(
      [1, 2]
        .map((sequence) => {
          const event = {
            id: `epoch:${sequence}`,
            epoch: 'epoch',
            sequence,
            time: 1,
            kind: 'message',
            data: { messageId: `say-${sequence}`, role: 'assistant', inputId: null, taskId: null },
          };
          return `event: companion\nid: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`;
        })
        .join(''),
    );
    await vi.waitFor(() =>
      expect(observed.filter((event) => event.kind === 'event')).toHaveLength(2),
    );
    expect(
      observed.filter((event) => event.kind === 'event').map((event) => event.event.sequence),
    ).toEqual([1, 2]);
    expect(f.reads()).toBe(reads);
    f.emitRaw('event: companion\ndata: {bad JSON}\n\n');
    await vi.waitFor(() => expect(observed.some((event) => event.kind === 'invalid')).toBe(true));
    f.emitRaw(new Uint8Array([58, 32, 0xc3, 0x28, 10, 10]));
    await vi.waitFor(() =>
      expect(observed.filter((event) => event.kind === 'invalid')).toHaveLength(2),
    );
    await vi.waitFor(async () =>
      expect(await f.controller.getState()).toMatchObject({
        ok: true,
        value: { phase: 'live' },
      }),
    );
    expect(f.streamsOpened()).toBe(1);
  });
  it('retains the captured token borrow through the complete speech PCM callback and refuses retired sessions', async () => {
    const f = await fixture();
    let scopes = 0,
      gets = 0;
    const withToken = f.host.withToken;
    f.host.withToken = async (source, token, signal, operation, commit) => {
      scopes++;
      try {
        return await withToken(source, token, signal, operation, commit);
      } finally {
        scopes--;
      }
    };
    const connected = await f.controller.connect({
      baseUrl: f.baseUrl,
      token: 't'.repeat(24),
      expectedRevision: 1,
    });
    if (!connected.ok || !connected.value.connectionId) throw new Error('not connected');
    await vi.waitFor(() => expect(f.streamsOpened()).toBe(1));
    const session = f.controller.speechSession({ connectionId: connected.value.connectionId });
    const key: SpeechSegmentKey = {
      utteranceId: 'utterance',
      clientId: session.clientId,
      agentId: session.agentId,
      serviceEpoch: session.serviceEpoch,
      utteranceBindingId: 'whole',
      segmentIndex: 0,
      requestId: 'request',
    };
    const binding = { providerRef: 'pet.tts-magpie/magpie', bindingId: 'binding' };
    f.speechRoute((request, response) => {
      if (!request.url?.includes('/segments/0/audio')) return false;
      gets++;
      response.writeHead(200, {
        'content-type': 'application/octet-stream',
        [SPEECH_AUDIO_HEADER]: JSON.stringify({
          ...key,
          ...binding,
          version: 1,
          format: SPEECH_FORMAT,
        }),
      });
      response.end(new Uint8Array([1, 0, 2, 0]));
      return true;
    });
    let release = () => {},
      callbackEntered = false;
    const drained = new Promise<void>((resolve) => {
      release = resolve;
    });
    const before = scopes;
    const consumption = session.consumeAudio(
      key,
      binding,
      new AbortController().signal,
      async (_header, pcm) => {
        let bytes = 0;
        for await (const chunk of pcm) bytes += chunk.byteLength;
        expect(bytes).toBe(4);
        callbackEntered = true;
        await drained;
      },
    );
    await vi.waitFor(() => expect(callbackEntered).toBe(true));
    expect(scopes).toBe(before + 1);
    release();
    expect(await consumption).toEqual({ ok: true, value: null });
    expect(scopes).toBe(before);
    expect(gets).toBe(1);
    await f.controller.disconnect({ connectionId: connected.value.connectionId });
    expect(
      await session.consumeAudio(key, binding, new AbortController().signal, async () => {}),
    ).toMatchObject({ ok: false, error: { code: 'stale-owner' } });
    expect(gets).toBe(1);
  });
  it('preserves distinct text/voice command IDs and refuses the seventeenth entry with zero HTTP and no overwrite', async () => {
    const f = await fixture();
    const connected = await f.controller.connect({
      baseUrl: f.baseUrl,
      token: 't'.repeat(24),
      expectedRevision: 1,
    });
    if (!connected.ok || !connected.value.connectionId) throw new Error('connect failed');
    const target = { connectionId: connected.value.connectionId };
    let release = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    f.holdReceipt(gate, false);
    const pending = Array.from({ length: 16 }, (_, index) =>
      f.controller.sendMessage({
        ...target,
        commandId: `command-${index}`,
        text: index === 1 ? 'distinct voice intent' : `text-${index}`,
      }),
    );
    try {
      await vi.waitFor(() => expect(f.admitted()).toBe(16));
      expect(
        await f.controller.sendMessage({ ...target, commandId: 'command-0', text: 'changed' }),
      ).toMatchObject({ ok: false, error: { code: 'conflict' } });
      expect(
        await f.controller.sendMessage({
          ...target,
          commandId: 'new-voice',
          text: 'retained locally',
        }),
      ).toMatchObject({ ok: false, error: { code: 'quota-exceeded' } });
      expect(f.admitted()).toBe(16);
      expect(f.messages).not.toContain('changed');
      expect(f.messages).not.toContain('retained locally');
      const state = await f.controller.getState();
      expect(state.ok && state.value.pending).toHaveLength(16);
    } finally {
      release();
      await Promise.all(pending);
    }
  });
  it('an already-aborted source returned after a gated admission never claims connecting or sends HTTP', async () => {
    const f = await fixture();
    let release = () => {};
    let entered = false;
    let calls = 0;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = f.host.readSource.bind(f.host);
    vi.spyOn(f.host, 'readSource').mockImplementation(async () => {
      const result = await original();
      if (++calls === 2) {
        entered = true;
        await gate;
      }
      return result;
    });
    const connect = f.controller.connect({
      baseUrl: f.baseUrl,
      token: 't'.repeat(24),
      expectedRevision: 1,
    });
    await vi.waitFor(() => expect(entered).toBe(true));
    f.abort.abort();
    release();
    expect(await connect).toMatchObject({
      ok: true,
      value: {
        phase: 'offline',
        source: 'unavailable',
        baseUrl: f.baseUrl,
        configRevision: 2,
        connectionId: null,
        snapshot: null,
      },
    });
    expect(f.reads()).toBe(0);
    expect(f.streamsOpened()).toBe(0);
  });
  it.each(['false', 'true', 'error'] as const)(
    'detached old SSE validity %s cannot retire or publish into a replacement',
    async (outcome) => {
      const f = await fixture();
      const connected = await f.controller.connect({
        baseUrl: f.baseUrl,
        token: 't'.repeat(24),
        expectedRevision: 1,
      });
      if (!connected.ok || !connected.value.connectionId) throw new Error('connect failed');
      await vi.waitFor(() => expect(f.streamsOpened()).toBe(1));
      let release = () => {};
      let entered = false;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const original = f.host.isCurrent.bind(f.host);
      vi.spyOn(f.host, 'isCurrent').mockImplementation(async (source) => {
        if (source.configRevision === connected.value.configRevision && !entered) {
          entered = true;
          await gate;
          if (outcome === 'error') throw new Error('old source check failed');
          return outcome === 'true';
        }
        return original(source);
      });
      f.emitRefresh();
      await vi.waitFor(() => expect(entered).toBe(true));
      const replacement = await f.controller.connect({
        baseUrl: f.baseUrl,
        token: 't'.repeat(24),
        expectedRevision: connected.value.configRevision,
      });
      if (!replacement.ok || !replacement.value.connectionId) throw new Error('replacement failed');
      expect(replacement.value.connectionId).not.toBe(connected.value.connectionId);
      release();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(await f.controller.getState()).toMatchObject({
        value: {
          connectionId: replacement.value.connectionId,
          phase: 'live',
          source: 'ready',
          error: null,
          revision: replacement.value.revision,
        },
      });
      expect(
        await f.controller.refresh({ connectionId: replacement.value.connectionId }),
      ).toMatchObject({ ok: true, value: { phase: 'live' } });
    },
  );
  it.each([
    { kind: 'message', drop: false },
    { kind: 'message', drop: true },
    { kind: 'stop', drop: false },
    { kind: 'stop', drop: true },
  ])('canonical confirmation wins over late $kind receipt (drop=$drop)', async ({ kind, drop }) => {
    const f = await fixture();
    const connected = await f.controller.connect({
      baseUrl: f.baseUrl,
      token: 't'.repeat(24),
      expectedRevision: 1,
    });
    if (!connected.ok || !connected.value.connectionId) throw new Error('connect failed');
    const target = { connectionId: connected.value.connectionId };
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.holdReceipt(gate, drop);
    const command =
      kind === 'message'
        ? f.controller.sendMessage({ ...target, commandId: 'cmd', text: 'hello' })
        : f.controller.stopTask({ ...target, commandId: 'cmd', taskId: 'task' });
    await vi.waitFor(() => expect(f.admitted()).toBe(1));
    const canonical: CompanionSnapshot =
      kind === 'message'
        ? {
            ...snapshot,
            cursor: 1,
            messages: [
              {
                id: 'm',
                role: 'user',
                audience: { kind: 'owner-private' },
                text: 'hello',
                createdAt: 1,
                inputId: 'cmd',
                taskId: null,
              },
            ],
          }
        : {
            ...snapshot,
            cursor: 1,
            tasks: [
              {
                id: 'task',
                origin: {
                  inputId: null,
                  principalId: 'owner',
                  audience: { kind: 'owner-private' },
                  route: { kind: 'owner-private' },
                  origins: [],
                  materialIds: [],
                },
                executionId: 'execution',
                title: 'work',
                status: 'completed',
                createdAt: 1,
                updatedAt: 2,
                exitCode: 0,
                stdout: '',
                stderr: '',
                logsTruncated: false,
                artifacts: [],
                error: null,
              },
            ],
          };
    f.setProjection(canonical);
    expect(await f.controller.refresh(target)).toMatchObject({
      ok: true,
      value: { pending: [], snapshot: { cursor: 1 } },
    });
    release();
    expect((await command).ok).toBe(!drop);
    expect(await f.controller.getState()).toMatchObject({
      value: { pending: [], snapshot: { cursor: 1 } },
    });
  });
  it('an uncertain receipt triggers one snapshot reconciliation without resending', async () => {
    const f = await fixture();
    const connected = await f.controller.connect({
      baseUrl: f.baseUrl,
      token: 't'.repeat(24),
      expectedRevision: 1,
    });
    if (!connected.ok || !connected.value.connectionId) throw new Error('connect failed');
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.holdReceipt(gate, true);
    const command = f.controller.sendMessage({
      connectionId: connected.value.connectionId,
      commandId: 'cmd',
      text: 'hello',
    });
    await vi.waitFor(() => expect(f.admitted()).toBe(1));
    f.setProjection({
      ...snapshot,
      cursor: 1,
      messages: [
        {
          id: 'm',
          role: 'user',
          audience: { kind: 'owner-private' },
          text: 'hello',
          createdAt: 1,
          inputId: 'cmd',
          taskId: null,
        },
      ],
    });
    const reads = f.reads();
    release();
    expect((await command).ok).toBe(false);
    await vi.waitFor(async () =>
      expect(await f.controller.getState()).toMatchObject({
        value: { pending: [], snapshot: { cursor: 1 } },
      }),
    );
    expect(f.reads()).toBe(reads + 1);
    expect(f.admitted()).toBe(1);
  });
  it('manual reconnect keeps one live SSE reader and an ordinary refresh cannot fake reconnection', async () => {
    const fixture_ = await fixture();
    const result = await fixture_.controller.connect({
      baseUrl: fixture_.baseUrl,
      expectedRevision: 1,
      token: 't'.repeat(24),
    });
    if (!result.ok || !result.value.connectionId) throw new Error('connect failed');
    const target = { connectionId: result.value.connectionId };
    await vi.waitFor(() => expect(fixture_.streamsOpened()).toBe(1));
    fixture_.failReads(true);
    expect(await fixture_.controller.refresh(target)).toMatchObject({
      ok: true,
      value: { phase: 'offline' },
    });
    fixture_.failReads(false);
    expect(await fixture_.controller.reconnect(target)).toMatchObject({
      ok: true,
      value: { phase: 'live' },
    });
    expect(fixture_.streamsOpened()).toBe(1);
    fixture_.endStreams();
    await vi.waitFor(async () =>
      expect(await fixture_.controller.getState()).toMatchObject({ value: { phase: 'offline' } }),
    );
    expect(await fixture_.controller.refresh(target)).toMatchObject({
      ok: false,
      error: { code: 'not-ready' },
    });
    expect(await fixture_.controller.reconnect(target)).toMatchObject({
      ok: true,
      value: { phase: 'live' },
    });
    await vi.waitFor(() => expect(fixture_.streamsOpened()).toBe(2));
  });
  it.each(['agentId', 'epoch'])(
    'aborts a pending Magpie catalog HTTP request when the same connection adopts a new %s',
    async (changed) => {
      const f = await fixture();
      const route = '/api/model/magpie-catalog';
      const requested = vi.fn();
      f.speechRoute((request) => {
        if (request.url !== route) return false;
        requested();
        return true;
      });
      await f.controller.selectDeployment('local');
      const connected = await f.controller.connectOwnedAgent(
        { baseUrl: f.baseUrl, token: 't'.repeat(24) },
        new AbortController().signal,
      );
      if (!connected.ok || !connected.value.connectionId) throw new Error('connect failed');
      const target = { connectionId: connected.value.connectionId };
      await vi.waitFor(() => expect(f.streamsOpened()).toBe(1));
      const fetches = vi.spyOn(globalThis, 'fetch');
      close.push(async () => fetches.mockRestore());

      const reading = f.controller.readMagpieCatalog(target);
      await vi.waitFor(() => expect(requested).toHaveBeenCalledOnce());
      const signal = fetches.mock.calls.find(([url]) => url === `${f.baseUrl}${route}`)?.[1]
        ?.signal;
      expect(signal?.aborted).toBe(false);

      await f.controller.refresh(target);
      expect(signal?.aborted).toBe(false);

      const replacement = {
        ...snapshot,
        agent: { ...snapshot.agent, id: changed === 'agentId' ? 'agent-b' : snapshot.agent.id },
        epoch: changed === 'epoch' ? 'epoch-b' : snapshot.epoch,
      };
      f.setProjection(replacement);
      f.endStreams();
      await vi.waitFor(async () =>
        expect(await f.controller.getState()).toMatchObject({
          ok: true,
          value: { ...target, phase: 'live', snapshot: replacement },
        }),
      );
      expect(signal?.aborted).toBe(true);
      expect(await reading).toMatchObject({ ok: false, error: { code: 'stale-owner' } });
    },
  );

  it.each(['agentId', 'epoch'])(
    'rejects old policy confirmation after reconnect on the same URL with a new %s',
    async (changed) => {
      const f = await fixture({ ...snapshot, agentPolicy });
      const write = vi.fn();
      f.speechRoute((request, response) => {
        if (request.url !== '/api/agent-policy' || request.method !== 'POST') return false;
        write();
        response.end(JSON.stringify({ ok: true, value: agentPolicy }));
        return true;
      });
      const connected = await f.controller.connect({
        baseUrl: f.baseUrl,
        token: 't'.repeat(24),
        expectedRevision: 1,
      });
      if (!connected.ok || !connected.value.connectionId) throw new Error('connect failed');
      const target = { connectionId: connected.value.connectionId };
      await vi.waitFor(() => expect(f.streamsOpened()).toBe(1));
      f.endStreams();
      await vi.waitFor(async () =>
        expect(await f.controller.getState()).toMatchObject({ value: { phase: 'offline' } }),
      );
      const replacement = {
        ...snapshot,
        agent: { ...snapshot.agent, id: changed === 'agentId' ? 'agent-b' : snapshot.agent.id },
        epoch: changed === 'epoch' ? 'epoch-b' : snapshot.epoch,
        agentPolicy,
      };
      f.setProjection(replacement);
      expect(await f.controller.reconnect(target)).toMatchObject({
        ok: true,
        value: { ...target, phase: 'live', snapshot: replacement },
      });
      const source = {
        role: 'console' as const,
        senderId: 1,
        expectedId: 1,
        mainFrame: true,
        frameUrl: 'file:///app/console.html',
        expectedUrl: 'file:///app/console.html',
      };
      const request = {
        ...target,
        expectedAgentId: snapshot.agent.id,
        expectedEpoch: snapshot.epoch,
        command: {
          scope: 'full-access',
          approval: 'ask',
          networkPolicy: 'ask',
          expectedRevision: agentPolicy.revision,
          confirmFullAccess: true,
        },
      };
      const submit = (body: unknown) =>
        handleDesktopCompanionRequest(source, 'updateAgentPolicy', [body], f.controller);
      expect(await submit(request)).toMatchObject({ ok: false, error: { code: 'stale-owner' } });
      expect(await submit({ ...request, expectedEpoch: 2 })).toMatchObject({
        ok: false,
        error: { code: 'invalid-input' },
      });
      expect(write).not.toHaveBeenCalled();
      expect(
        await submit({
          ...request,
          expectedAgentId: replacement.agent.id,
          expectedEpoch: replacement.epoch,
        }),
      ).toMatchObject({ ok: true });
      expect(write).toHaveBeenCalledOnce();
    },
  );

  it('carries a legal near64KiB wire snapshot in the separate80KiB Main aggregate', async () => {
    const messages = Array.from({ length: 9 }, (_, i) => ({
      id: `m-${i}`,
      role: 'assistant' as const,
      audience: { kind: 'owner-private' as const },
      text: '',
      createdAt: 1,
      inputId: null,
      taskId: null,
    }));
    const projected: CompanionSnapshot = { ...snapshot, messages };
    let remaining = 65490 - Buffer.byteLength(JSON.stringify({ ok: true, value: projected }));
    for (const message of messages) {
      const length = Math.min(8000, remaining);
      message.text = 'x'.repeat(length);
      remaining -= length;
    }
    expect(remaining).toBe(0);
    const { controller, baseUrl } = await fixture(projected);
    const result = await controller.connect({
      baseUrl,
      expectedRevision: 1,
      token: 't'.repeat(24),
    });
    expect(result).toMatchObject({ ok: true, value: { phase: 'live' } });
    const bytes = Buffer.byteLength(JSON.stringify(result));
    expect(bytes).toBeGreaterThan(65536);
    expect(bytes).toBeLessThanOrEqual(81920);
  });
  it('starts honest/unconnected and normalizes only explicit service roots', () => {
    expect(initialDesktopCompanionState()).toMatchObject({
      phase: 'idle',
      snapshot: null,
      connectionId: null,
    });
    expect(companionEndpoint('http://10.1.0.7:4120/')).toBe('http://10.1.0.7:4120');
    for (const input of [
      'file:///tmp/a',
      'https://u:p@example.test/',
      'http://localhost/api',
      'https://example.test/?token=t',
      'https://example.test/#x',
    ])
      expect(() => companionEndpoint(input)).toThrow();
  });
  it('preserves live auth on stale Config CAS and uses service UTF16 message bounds', async () => {
    const { controller, baseUrl, messages } = await fixture();
    const result = await controller.connect({
      baseUrl,
      expectedRevision: 1,
      token: 't'.repeat(24),
    });
    expect(result.ok).toBe(true);
    const state = result.ok ? result.value : null;
    if (!state?.connectionId) throw new Error('not connected');
    expect(state.phase).toBe('live');
    expect(
      await controller.connect({ baseUrl, expectedRevision: 1, token: 'x'.repeat(24) }),
    ).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await controller.getState()).toMatchObject({
      value: { phase: 'live', connectionId: state.connectionId },
    });
    const target = { connectionId: state.connectionId };
    expect(
      await controller.sendMessage({ ...target, commandId: 'too-long', text: '😀'.repeat(4001) }),
    ).toMatchObject({ ok: false, error: { code: 'invalid-input' } });
    expect(
      await controller.sendMessage({ ...target, commandId: 'boundary', text: '😀'.repeat(4000) }),
    ).toMatchObject({ ok: true });
    expect(messages).toHaveLength(1);
    await controller.disconnect(target);
    expect(await controller.getState()).toMatchObject({
      value: { phase: 'idle', connectionId: null, snapshot: { agent: { id: 'agent' } } },
    });
  });
  it('keeps QQ status on the one personal projection while excluding foreign or unknown messages and work', async () => {
    const ownerMessage = {
      id: 'owner',
      role: 'assistant' as const,
      text: 'personal',
      createdAt: 1,
      inputId: null,
      taskId: null,
      audience: { kind: 'owner-private' as const },
    };
    const account = {
      protocol: 'official' as const,
      sourcePluginId: 'pet.qq-official',
      instanceId: 'default' as const,
      accountId: 'app',
    };
    const audience = { kind: 'qq-group' as const, account, groupId: 'group-A' };
    const route = {
      kind: 'qq' as const,
      account,
      scene: 'group' as const,
      targetId: 'group-A',
      reference: { eventId: null, messageId: 'native-1', occurredAt: 1, displayReference: null },
    };
    const origin = {
      kind: 'qq' as const,
      inputId: 'qq-input',
      principalId: 'person-1',
      audience,
      route,
      policyRevision: 1,
      actor: { account, scene: 'group' as const, groupId: 'group-A', senderId: 'person-openid' },
      eventKey: 'normalized-1',
      messageId: 'native-1',
      trigger: 'mention' as const,
      quote: null,
    };
    const ownerTask = {
      id: 'owner-task',
      executionId: 'execution',
      title: 'personal',
      status: 'running' as const,
      createdAt: 1,
      updatedAt: 1,
      exitCode: null,
      stdout: '',
      stderr: '',
      logsTruncated: false,
      artifacts: [],
      error: null,
      origin: {
        inputId: null,
        principalId: 'owner',
        audience: { kind: 'owner-private' as const },
        route: { kind: 'owner-private' as const },
        origins: [],
        materialIds: [],
      },
    };
    const qq: NonNullable<CompanionSnapshot['qq']> = {
      version: 1,
      sources: [
        {
          protocol: 'official',
          sourcePluginId: 'pet.qq-official',
          desiredEnabled: false,
          source: 'disabled',
          phase: 'disabled',
          account: null,
          cleanup: 'settled',
          error: null,
        },
        {
          protocol: 'onebot-v11',
          sourcePluginId: 'pet.qq-onebot',
          desiredEnabled: true,
          source: 'unavailable',
          phase: 'retiring',
          account: null,
          cleanup: 'pending',
          error: null,
        },
      ],
    };
    const fact = { key: 'same-key', value: 'value', revision: 1, updatedAt: 1 };
    const incoming: CompanionSnapshot = {
      ...snapshot,
      qq,
      messages: [
        ownerMessage,
        {
          ...ownerMessage,
          id: 'qq-private',
          audience: { kind: 'person-private', principalId: 'person-1' },
        },
        { ...ownerMessage, id: 'group', audience },
        {
          id: 'unknown',
          role: 'assistant',
          text: 'unclassified',
          createdAt: 1,
          inputId: null,
          taskId: null,
        },
      ],
      tasks: [
        ownerTask,
        {
          ...ownerTask,
          id: 'qq-task',
          origin: {
            inputId: origin.inputId,
            principalId: origin.principalId,
            audience,
            route,
            origins: [origin],
            materialIds: [],
          },
        },
      ],
      facts: [
        { ...fact, audience: { kind: 'owner-private' } },
        { ...fact, audience: { kind: 'public' } },
        { ...fact, audience },
      ],
    };
    const projected = desktopPersonalSnapshot(incoming);
    expect(projected.messages.map((message) => message.id)).toEqual(['owner']);
    expect(projected.tasks.map((task) => task.id)).toEqual(['owner-task']);
    expect(projected.facts).toHaveLength(2);
    expect(projected.qq).toEqual(qq);
    const f = await fixture(incoming);
    const connected = await f.controller.connect({
      baseUrl: f.baseUrl,
      token: 't'.repeat(24),
      expectedRevision: 1,
    });
    expect(connected).toMatchObject({ ok: true, value: { snapshot: projected } });
    expect(await f.controller.getState()).toMatchObject({ value: { snapshot: projected } });
    const invalid = { ...snapshot, qq: { ...qq, policy: { secret: 'not-for-desktop' } } };
    expect(() => desktopPersonalSnapshot(invalid)).toThrow();
  });
  it('opens only the captured current Web root after exact trusted-frame and target validation', async () => {
    const opened = vi.fn(async (_url: string) => {});
    const f = await fixture(snapshot, opened);
    const connected = await f.controller.connect({
      baseUrl: f.baseUrl,
      token: 't'.repeat(24),
      expectedRevision: 1,
    });
    if (!connected.ok || !connected.value.connectionId) throw new Error('not connected');
    const target = { connectionId: connected.value.connectionId };
    const trusted = {
      role: 'console' as const,
      senderId: 1,
      expectedId: 1,
      mainFrame: true,
      frameUrl: 'file:///app/console.html',
      expectedUrl: 'file:///app/console.html',
    };
    expect(
      await handleDesktopCompanionRequest(
        { ...trusted, mainFrame: false },
        'openWeb',
        [target],
        f.controller,
      ),
    ).toMatchObject({ ok: false });
    expect(
      await handleDesktopCompanionRequest(
        trusted,
        'openWeb',
        [{ ...target, url: 'https://attacker.example/?token=private' }],
        f.controller,
      ),
    ).toMatchObject({ ok: false, error: { code: 'invalid-input' } });
    expect(await f.controller.openWeb({ connectionId: 'old-target' })).toMatchObject({ ok: false });
    expect(opened).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(f.streamsOpened()).toBe(1));
    const reads = f.reads();
    expect(await handleDesktopCompanionRequest(trusted, 'openWeb', [target], f.controller)).toEqual(
      { ok: true, value: null },
    );
    expect(opened).toHaveBeenCalledExactlyOnceWith(f.baseUrl);
    expect(f.reads()).toBe(reads);
    expect(f.streamsOpened()).toBe(1);
    const invoke = vi.fn(async () => ({ ok: true, value: null }));
    const bridge = createDesktopCompanionBridge(
      invoke,
      () => () => {},
      () => () => {},
    );
    expect(await bridge.openWeb(target)).toEqual({ ok: true, value: null });
    expect(invoke).toHaveBeenCalledExactlyOnceWith('companion:desktop:v1:openWeb', target);
    expect(await Reflect.apply(bridge.openWeb, bridge, [target, 'extra'])).toMatchObject({
      ok: false,
    });
    expect(invoke).toHaveBeenCalledTimes(1);
  });
  it('does not open a retired target after an asynchronous source-current check', async () => {
    const opened = vi.fn(async (_url: string) => {}),
      f = await fixture(snapshot, opened);
    const connected = await f.controller.connect({
      baseUrl: f.baseUrl,
      token: 't'.repeat(24),
      expectedRevision: 1,
    });
    if (!connected.ok || !connected.value.connectionId) throw new Error('not connected');
    const target = { connectionId: connected.value.connectionId };
    let release = (_value: boolean) => {};
    const gate = new Promise<boolean>((resolve) => {
      release = resolve;
    });
    const current = vi.spyOn(f.host, 'isCurrent').mockImplementationOnce(() => gate);
    const opening = f.controller.openWeb(target);
    const retiring = f.controller.disconnect(target);
    release(true);
    expect(await opening).toMatchObject({ ok: false });
    await retiring;
    current.mockRestore();
    expect(opened).not.toHaveBeenCalled();
    expect(await f.controller.getState()).toMatchObject({ value: { phase: 'idle' } });
  });
  it('forwards explicit fact audience without deduplicating same-key scopes or adding an absent scope', async () => {
    const f = await fixture();
    const trusted = {
      role: 'console' as const,
      senderId: 1,
      expectedId: 1,
      mainFrame: true,
      frameUrl: 'file:///app/console.html',
      expectedUrl: 'file:///app/console.html',
    };
    const forget = vi
      .spyOn(f.controller, 'forgetFact')
      .mockResolvedValue({ ok: false, error: makeError('not-ready', false) });
    const command = {
      commandId: 'forget',
      expectedMemoryRevision: 1,
      expectedFactRevision: 1,
      key: 'same-key',
    };
    await handleDesktopCompanionRequest(
      trusted,
      'forgetFact',
      [{ connectionId: 'target', command }],
      f.controller,
    );
    expect(forget).toHaveBeenLastCalledWith({ connectionId: 'target', command });
    await handleDesktopCompanionRequest(
      trusted,
      'forgetFact',
      [{ connectionId: 'target', command: { ...command, audience: { kind: 'public' } } }],
      f.controller,
    );
    expect(forget).toHaveBeenLastCalledWith({
      connectionId: 'target',
      command: { ...command, audience: { kind: 'public' } },
    });
    forget.mockRestore();
  });
  it('freezes the preload bridge and validates arity', async () => {
    let invokes = 0;
    const bridge = createDesktopCompanionBridge(
      async () => {
        invokes++;
        return { ok: true, value: null };
      },
      () => () => {},
      () => () => {},
    );
    expect(Object.isFrozen(bridge)).toBe(true);
    expect(
      await (bridge.getState as (...args: unknown[]) => Promise<Result<unknown>>)('extra'),
    ).toMatchObject({ ok: false });
    expect(invokes).toBe(0);
  });

  const petSource = {
    role: 'pet' as const,
    senderId: 1,
    expectedId: 1,
    mainFrame: true,
    frameUrl: 'file:///pet.html',
    expectedUrl: 'file:///pet.html',
  };

  it('only sends validated pet interactions from the trusted pet frame to the captured Agent', async () => {
    const f = await fixture();
    const endpoint = { baseUrl: f.baseUrl, token: 't'.repeat(24), expectedRevision: 1 };
    const started = await f.controller.connect(endpoint);
    if (!started.ok || !started.value.connectionId) throw new Error('connect failed');
    const input = {
      connectionId: started.value.connectionId,
      command: { commandId: 'pet-action', kind: 'move' as const, x: -20.4, y: 50.2 },
    };
    const pet = createDesktopCompanionBridge(
      async (channel, ...args) => {
        expect(channel).toBe(DESKTOP_COMPANION_IPC.recordPetInteraction);
        return handleDesktopCompanionRequest(petSource, 'recordPetInteraction', args, f.controller);
      },
      () => () => {},
      () => () => {},
    );
    for (const source of [
      { ...petSource, mainFrame: false },
      { ...petSource, role: 'console' as const },
    ]) {
      expect(
        await handleDesktopCompanionRequest(source, 'recordPetInteraction', [input], f.controller),
      ).toMatchObject({ ok: false, error: { code: 'permission-denied' } });
    }
    expect(
      await pet.recordPetInteraction({ ...input, command: { commandId: 'invalid', kind: 'move' } }),
    ).toMatchObject({ ok: false, error: { code: 'invalid-input' } });
    expect(f.petInteractions).toEqual([]);
    expect(await pet.recordPetInteraction(input)).toEqual({ ok: true, value: null });
    expect(f.petInteractions).toEqual([input.command]);

    const rebound = await f.controller.connect({
      ...endpoint,
      expectedRevision: started.value.configRevision,
    });
    expect(rebound).toMatchObject({ ok: true });
    expect(await pet.recordPetInteraction(input)).toMatchObject({
      ok: false,
      error: { code: 'stale-owner' },
    });
    expect(f.petInteractions).toEqual([input.command]);
    if (!rebound.ok || !rebound.value.connectionId) throw new Error('rebind failed');
    f.holdReceipt(Promise.resolve(), true);
    expect(
      await pet.recordPetInteraction({ ...input, connectionId: rebound.value.connectionId }),
    ).toMatchObject({ ok: false, error: { code: 'network' } });
  });

  it('passes optional avatar words from the pet bridge to HTTP and rejects invalid vocab', async () => {
    const { controller, baseUrl, messageCommands } = await fixture();
    const connected = await controller.connect({
      baseUrl,
      token: 't'.repeat(24),
      expectedRevision: 1,
    });
    if (!connected.ok || !connected.value.connectionId) throw new Error('connect failed');
    const pet = createDesktopCompanionBridge(
      async (channel, ...args) => {
        expect(channel).toBe(DESKTOP_COMPANION_IPC.sendMessage);
        return handleDesktopCompanionRequest(petSource, 'sendMessage', args, controller);
      },
      () => () => {},
      () => () => {},
    );
    const target = { connectionId: connected.value.connectionId };
    const command = { ...target, commandId: 'tagged', text: ' 你好 ' };
    const avatarVocab = { actions: ['跳跃'], expressions: ['开心'] };
    expect(await pet.sendMessage({ ...command, avatarVocab })).toMatchObject({ ok: true });
    expect(await pet.sendMessage({ ...command, commandId: 'plain' })).toMatchObject({ ok: true });
    const invalid = {
      ...command,
      commandId: 'invalid',
      avatarVocab: { ...avatarVocab, actions: ['\n'] },
    };
    const rejected = { ok: false, error: { code: 'invalid-input' } };
    expect(await pet.sendMessage(invalid)).toMatchObject(rejected);
    expect(await controller.sendMessage(invalid)).toMatchObject(rejected);
    expect(messageCommands).toEqual([
      { commandId: 'tagged', text: '你好', avatarVocab },
      { commandId: 'plain', text: '你好' },
    ]);
  });

  it('retries a legacy remote once with the same command ID and omits vocab for that connection', async () => {
    const { controller, baseUrl, messageCommands, rejectAvatarVocab } = await fixture();
    rejectAvatarVocab();
    const connected = await controller.connect({
      baseUrl,
      token: 't'.repeat(24),
      expectedRevision: 1,
    });
    if (!connected.ok || !connected.value.connectionId) throw new Error('connect failed');
    const { connectionId } = connected.value;
    const avatarVocab = { actions: ['跳跃'], expressions: ['开心'] };
    const text = '你好';
    for (const commandId of ['first', 'second']) {
      expect(
        await controller.sendMessage({ connectionId, commandId, text, avatarVocab }),
      ).toMatchObject({
        ok: true,
        value: { commandId },
      });
    }
    const reconnected = await controller.connect({
      baseUrl,
      token: 't'.repeat(24),
      expectedRevision: connected.value.configRevision,
    });
    if (!reconnected.ok || !reconnected.value.connectionId) throw new Error('reconnect failed');
    expect(reconnected.value.connectionId).not.toBe(connectionId);
    expect(
      await controller.sendMessage({
        connectionId: reconnected.value.connectionId,
        commandId: 'third',
        text,
        avatarVocab,
      }),
    ).toMatchObject({ ok: true });
    expect(messageCommands).toEqual([
      { commandId: 'first', text, avatarVocab },
      { commandId: 'first', text },
      { commandId: 'second', text },
      { commandId: 'third', text, avatarVocab },
      { commandId: 'third', text },
    ]);
  });

  it('requires remote deployment and a trusted pet frame, with credential management reserved for settings', async () => {
    const { controller, baseUrl, host } = await fixture();
    const save = vi.spyOn(host, 'saveEndpoint');
    const credentials = { expectedRevision: 1, baseUrl, token: 't'.repeat(24) };
    const denied = { ok: false, error: { code: 'permission-denied' } };
    for (const mode of ['unset', 'local'] as const) {
      await controller.selectDeployment(mode);
      expect(
        await handleDesktopCompanionRequest(petSource, 'connect', [credentials], controller),
      ).toMatchObject(denied);
    }

    await controller.selectDeployment('remote');
    for (const source of [
      { ...petSource, mainFrame: false },
      { ...petSource, senderId: 2 },
      { ...petSource, frameUrl: 'file:///other.html' },
    ]) {
      expect(
        await handleDesktopCompanionRequest(source, 'connect', [credentials], controller),
      ).toMatchObject(denied);
    }
    for (const action of [
      'reconnect',
      'disconnect',
      'saveModel',
      'testModel',
      'saveProfile',
      'upsertFact',
      'forgetFact',
    ] as const) {
      expect(
        await handleDesktopCompanionRequest(
          petSource,
          action,
          [{ connectionId: 'old' }],
          controller,
        ),
      ).toMatchObject(denied);
    }
    expect(save).not.toHaveBeenCalled();
  });

  it('saves only a reply material this connection already carries, and never as an artifact id', async () => {
    const material = {
      id: 'reply-artifact-1',
      kind: 'file' as const,
      name: '验收清单.md',
      mediaType: 'text/markdown',
      sizeBytes: 6,
      sha256: 'a'.repeat(64),
      durationMs: null,
      audience: { kind: 'owner-private' as const },
      originInputIds: ['input-1'],
    };
    const document = {
      ...material,
      id: 'reply-material-2',
      kind: 'text' as const,
      name: '长回复.md',
      mediaType: 'text/plain',
    };
    const f = await fixture({
      ...snapshot,
      messages: [
        {
          id: 'reply',
          role: 'assistant',
          text: '文件在这。',
          createdAt: 1,
          inputId: null,
          taskId: null,
          audience: { kind: 'owner-private' },
          materials: [material],
          content: { kind: 'text-document', material: document },
        },
      ],
    });
    const connected = await f.controller.connect({
      baseUrl: f.baseUrl,
      token: 't'.repeat(24),
      expectedRevision: 1,
    });
    if (!connected.ok || !connected.value.connectionId) throw new Error('not connected');
    const state = await f.controller.getState();
    if (!state.ok || state.value.phase !== 'live') throw new Error(JSON.stringify(state));
    const target = { connectionId: connected.value.connectionId };
    const sent = vi.spyOn(globalThis, 'fetch');
    // 材料与文本文档都只按回复里真实存在的 id 认，取消发生在取数之前。
    expect(await f.controller.saveMaterial({ ...target, materialId: material.id }, 1)).toEqual({
      ok: true,
      value: { status: 'cancelled', name: '验收清单.md', sizeBytes: 0 },
    });
    expect(
      await f.controller.saveMaterial({ ...target, materialId: document.id }, 1),
    ).toMatchObject({ ok: true, value: { status: 'cancelled', name: '长回复.md' } });
    // 两边标识不通用：材料 id 当产物 id、产物 id 当材料 id 都是当场拒绝。
    expect(await f.controller.saveMaterial({ ...target, materialId: 'artifact' }, 1)).toMatchObject(
      { ok: false, error: { code: 'invalid-input' } },
    );
    expect(
      await f.controller.saveArtifact({ ...target, artifactId: material.id }, 1),
    ).toMatchObject({ ok: false, error: { code: 'invalid-input' } });
    expect(sent).not.toHaveBeenCalled();
    sent.mockRestore();
  });

  it.each([COMPANION_MAGPIE_CONNECTOR_ID, COMPANION_MANUAL_CONNECTOR_ID])(
    'resumes local workspace and voice setup across restart after network proof from %s',
    async (connectorId) => {
      const f = await fixture();
      const profile = await mkdtemp(path.join(tmpdir(), 'pet-owned-model-'));
      close.push(() => rm(profile, { recursive: true, force: true }));
      const options = { apply: () => {}, changed: vi.fn() };
      const deployment = await DeploymentChoiceController.create(profile, '', options);
      const chosen = await deployment.set('local');
      if (!chosen.ok) throw new Error('cannot choose local');
      expect(chosen.value.pendingLocalModel).toBe(true);
      let reopened = await DeploymentChoiceController.create(profile, '', options);
      expect(reopened.get()).toEqual(chosen);
      await f.controller.selectDeployment('local');
      const connected = await f.controller.connectOwnedAgent(
        { baseUrl: f.baseUrl, token: 't'.repeat(24) },
        new AbortController().signal,
      );
      if (!connected.ok || !connected.value.connectionId) throw new Error('connect failed');
      const { connectionId } = connected.value;
      const magpie = connectorId === COMPANION_MAGPIE_CONNECTOR_ID;
      const model = 'group/pet-fixture-route';
      const catalog = {
        status: 'ready',
        revision: 'a'.repeat(64),
        models: [{ id: model, label: 'Fixture route' }],
      } satisfies CompanionMagpieCatalog;
      const applied = {
        connectorId,
        configRevision: 2,
        credentialVersion: 'fixture:slot',
        ...(magpie ? {} : { providerId: 'selected-provider', modelId: model }),
      };
      let view: CompanionModelView = {
        profileRevision: 2,
        desired: { mode: 'model', connectorId },
        applied,
        enabled: true,
        error: null,
        connectors: [
          {
            id: connectorId,
            label: 'Magpie',
            synthetic: false,
            configRevision: applied.configRevision,
            model,
            settings: null,
            ...(magpie ? { magpie: { available: true } } : {}),
            credential: {
              required: false,
              available: true,
              source: 'local-client-id',
              version: applied.credentialVersion,
              writable: false,
            },
          },
        ],
        check: {
          state: 'configured',
          commandId: null,
          binding: null,
          startedAt: null,
          checkedAt: null,
          elapsedMs: null,
          evidence: null,
          error: null,
        },
      };
      let workspaceRoot: string | null = null;
      f.speechRoute((request, response) => {
        if (request.url === '/api/agent-policy') {
          response.end(JSON.stringify({ ok: true, value: { ...agentPolicy, workspaceRoot } }));
          return true;
        }
        if (request.url === '/api/model/magpie-catalog') {
          expect(request.method).toBe('GET');
          response.end(JSON.stringify({ ok: true, value: { ...catalog, privatePath: profile } }));
          return true;
        }
        if (request.url !== '/api/model') return false;
        response.end(JSON.stringify({ ok: true, value: view }));
        return true;
      });
      const bridge = createDesktopCompanionBridge(
        async (channel, ...args) => {
          if (channel === DESKTOP_COMPANION_IPC.readMagpieCatalog)
            return handleDesktopCompanionRequest(
              petSource,
              'readMagpieCatalog',
              args,
              f.controller,
            );
          if (channel === DESKTOP_COMPANION_IPC.completeLocalWorkspaceSetup)
            return handleDeploymentRequest(
              petSource,
              'completeLocalWorkspaceSetup',
              args,
              reopened,
              f.controller,
            );
          if (channel === DESKTOP_COMPANION_IPC.completeLocalVoiceSetup)
            return handleDeploymentRequest(
              petSource,
              'completeLocalVoiceSetup',
              args,
              reopened,
              f.controller,
            );
          expect(channel).toBe(DESKTOP_COMPANION_IPC.completeAgentSetup);
          return handleDeploymentRequest(
            petSource,
            'completeAgentSetup',
            args,
            reopened,
            f.controller,
          );
        },
        () => () => {},
        () => () => {},
      );
      expect(await bridge.readMagpieCatalog({ connectionId })).toEqual({
        ok: true,
        value: catalog,
      });
      expect(await bridge.readMagpieCatalog({ connectionId: 'stale-connection' })).toMatchObject({
        ok: false,
        error: { code: 'stale-owner' },
      });
      const proof = { connectionId, commandId: 'explicit-test' };
      const pending = { ok: false, error: { code: 'not-ready' } };
      expect(await bridge.completeLocalWorkspaceSetup!({ connectionId })).toMatchObject(pending);
      expect(await bridge.completeLocalVoiceSetup({ connectionId })).toMatchObject(pending);
      expect(await bridge.completeAgentSetup({ connectionId })).toMatchObject(pending);
      expect(await bridge.completeAgentSetup(proof)).toMatchObject(pending);
      view = {
        ...view,
        check: {
          state: 'verified',
          commandId: proof.commandId,
          binding: { ...applied, credentialVersion: 'old:slot' },
          startedAt: 1,
          checkedAt: 2,
          elapsedMs: 1,
          evidence: 'network',
          error: null,
        },
      };
      expect(await bridge.completeAgentSetup(proof)).toMatchObject(pending);
      expect(reopened.get()).toEqual(chosen);
      if (!magpie) {
        for (const binding of [
          { ...applied, providerId: 'another-provider' },
          { ...applied, modelId: 'another-model' },
        ]) {
          view = { ...view, check: { ...view.check, binding } };
          expect(await bridge.completeAgentSetup(proof)).toMatchObject(pending);
        }
      }
      view = { ...view, check: { ...view.check, binding: applied } };
      expect(await bridge.completeAgentSetup({ ...proof, commandId: 'old-test' })).toMatchObject(
        pending,
      );
      const complete = { ok: true, value: { mode: 'local', timestamp: chosen.value.timestamp } };
      const workspacePending = {
        ok: true,
        value: { ...complete.value, pendingLocalWorkspace: true },
      };
      const voicePending = { ok: true, value: { ...complete.value, pendingLocalVoice: true } };
      expect(await bridge.completeAgentSetup(proof)).toEqual(workspacePending);
      expect(await bridge.completeLocalWorkspaceSetup!({ connectionId })).toMatchObject(pending);
      expect(options.changed).toHaveBeenCalledTimes(2);

      await f.controller.retireOwnedAgent();
      reopened = await DeploymentChoiceController.create(profile, '', options);
      expect(reopened.get()).toEqual(workspacePending);
      const resumed = await f.controller.connectOwnedAgent(
        { baseUrl: f.baseUrl, token: 't'.repeat(24) },
        new AbortController().signal,
      );
      if (!resumed.ok || !resumed.value.connectionId) throw new Error('reconnect failed');
      const stale = { ok: false, error: { code: 'stale-owner' } };
      expect(await bridge.completeLocalWorkspaceSetup!({ connectionId })).toMatchObject(stale);
      expect(reopened.get()).toEqual(workspacePending);

      const target = { connectionId: resumed.value.connectionId };
      expect(await bridge.completeLocalVoiceSetup(target)).toMatchObject(pending);
      workspaceRoot = profile;
      expect(
        await bridge.completeLocalWorkspaceSetup!({ ...target, expectedWorkspaceRoot: '' }),
      ).toMatchObject({
        ok: false,
        error: { code: 'invalid-input' },
      });
      expect(
        await bridge.completeLocalWorkspaceSetup!({
          ...target,
          expectedWorkspaceRoot: profile + '/old',
        }),
      ).toMatchObject({
        ok: false,
        error: { code: 'conflict' },
      });
      expect(reopened.get()).toEqual(workspacePending);
      expect(
        await bridge.completeLocalWorkspaceSetup!({ ...target, expectedWorkspaceRoot: profile }),
      ).toEqual(voicePending);
      const trust = vi.spyOn(f.host, 'isCurrent').mockResolvedValue(false);
      expect(await bridge.completeLocalVoiceSetup(target)).toMatchObject(stale);
      expect(reopened.get()).toEqual(voicePending);
      trust.mockRestore();

      expect(await bridge.completeLocalVoiceSetup(target)).toEqual(complete);
      expect(await bridge.completeLocalVoiceSetup(target)).toEqual(complete);
      expect((await DeploymentChoiceController.create(profile, '', options)).get()).toEqual(
        complete,
      );
      expect(options.changed).toHaveBeenCalledTimes(4);
    },
  );

  it('fences native workspace changes and preserves policy dials and the pending prompt ID', async () => {
    const profile = await mkdtemp(path.join(tmpdir(), 'pet-workspace-'));
    close.push(() => rm(profile, { recursive: true, force: true }));
    const defaultWorkspace = path.join(profile, 'workspace');
    const userSkills = path.join(profile, 'skills');
    const directories = {
      defaultWorkspace,
      userSkills,
      pickWorkspace: vi.fn<(senderId: number) => Promise<string | null>>().mockResolvedValue(null),
      openDirectory: vi.fn<(directory: string) => Promise<string>>().mockResolvedValue(''),
    };
    const f = await fixture({ ...snapshot, agentPolicy }, undefined, directories);
    const submitted: unknown[] = [];
    f.speechRoute((request, response) => {
      if (request.url !== '/api/agent-policy' || request.method !== 'POST') return false;
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        const values = JSON.parse(body);
        submitted.push(values);
        const { scope, approval, networkPolicy, workspaceRoot } = values;
        const value = {
          ...agentPolicy,
          scope,
          approval,
          networkPolicy,
          workspaceRoot,
          revision: 2,
        };
        f.setProjection({ ...snapshot, agentPolicy: value });
        response.end(JSON.stringify({ ok: true, value }));
      });
      return true;
    });
    await f.controller.selectDeployment('local');
    const connected = await f.controller.connectOwnedAgent(
      { baseUrl: f.baseUrl, token: 't'.repeat(24) },
      new AbortController().signal,
    );
    if (!connected.ok || !connected.value.connectionId) throw new Error('connect failed');
    expect(connected.value.defaultWorkspacePath).toBe(defaultWorkspace);
    const target = { connectionId: connected.value.connectionId };
    const pick = { ...target, expectedRevision: 1, promptId: 'workspace-prompt' };
    const submit = (
      action: keyof typeof DESKTOP_COMPANION_AGENT_IPC,
      body: unknown,
      source = petSource,
      stillTrusted?: () => boolean,
    ) => handleDesktopCompanionRequest(source, action, [body], f.controller, stillTrusted);
    const denied = { ok: false, error: { code: 'permission-denied' } };
    for (const action of Object.keys(
      DESKTOP_COMPANION_AGENT_IPC,
    ) as (keyof typeof DESKTOP_COMPANION_AGENT_IPC)[])
      expect(await submit(action, target, { ...petSource, mainFrame: false })).toMatchObject(
        denied,
      );
    expect(await submit('fetchModels', target)).toMatchObject(denied);
    expect(await submit('writeModelCredential', target)).toMatchObject(denied);
    expect(
      await submit('pickWorkspaceDirectory', { ...pick, connectionId: 'stale' }),
    ).toMatchObject({ ok: false, error: { code: 'stale-owner' } });
    expect(await submit('pickWorkspaceDirectory', pick)).toEqual({ ok: true, value: null });
    expect(await submit('pickWorkspaceDirectory', pick, petSource, () => false)).toMatchObject(
      denied,
    );
    expect(submitted).toEqual([]);
    const { scope, approval, networkPolicy } = agentPolicy;
    const invalid = { ok: false, error: { code: 'invalid-input' } };
    expect(
      await submit('updateAgentPolicy', {
        ...target,
        command: { scope, approval, networkPolicy, expectedRevision: 1, workspaceRoot: profile },
      }),
    ).toMatchObject(invalid);
    for (const command of [
      { promptId: 'prompt', workspacePath: profile },
      { promptId: 'prompt', answer: 'a', selectedOption: 'b' },
      { promptId: 'prompt', answer: 'a', cancelled: false },
    ])
      expect(await submit('answerAgentPrompt', { ...target, command })).toMatchObject(invalid);
    expect(
      await submit('uploadMaterial', {
        ...target,
        name: 'over-limit.png',
        mediaType: 'image/png',
        bytes: new Uint8Array(COMPANION_MATERIAL_IMAGE_MAX_BYTES + 1),
      }),
    ).toMatchObject({ ok: false, error: { code: 'quota-exceeded' } });
    expect(await submit('openUserSkillsDirectory', { ...target, path: profile })).toMatchObject(
      invalid,
    );
    expect(await submit('openUserSkillsDirectory', target)).toEqual({ ok: true, value: null });
    expect(directories.openDirectory).toHaveBeenCalledExactlyOnceWith(userSkills);
    expect((await stat(userSkills)).isDirectory()).toBe(true);

    directories.pickWorkspace.mockResolvedValueOnce(profile);
    expect(await submit('pickWorkspaceDirectory', pick)).toMatchObject({
      ok: true,
      value: { workspaceRoot: profile },
    });
    expect(submitted).toEqual([
      {
        scope,
        approval,
        networkPolicy,
        expectedRevision: 1,
        workspaceRoot: profile,
        completePromptId: 'workspace-prompt',
      },
    ]);
    await vi.waitFor(async () =>
      expect(await f.controller.getState()).toMatchObject({
        value: { snapshot: { agentPolicy: { workspaceRoot: profile, revision: 2 } } },
      }),
    );
    expect(await submit('useDefaultWorkspace', { ...target, expectedRevision: 2 })).toMatchObject({
      ok: true,
      value: { workspaceRoot: defaultWorkspace },
    });
    expect((await stat(defaultWorkspace)).isDirectory()).toBe(true);
  });

  it('forwards material and Skill inputs without reusing a command ID for different payloads', async () => {
    const f = await fixture();
    const connected = await f.controller.connect({
      baseUrl: f.baseUrl,
      token: 't'.repeat(24),
      expectedRevision: 1,
    });
    if (!connected.ok || !connected.value.connectionId) throw new Error('connect failed');
    const input = {
      connectionId: connected.value.connectionId,
      commandId: 'with-material',
      text: 'hello',
      materialIds: ['material-1'],
      skillHint: 'pet-avatar-creator',
    };
    const send = (body: unknown) =>
      handleDesktopCompanionRequest(petSource, 'sendMessage', [body], f.controller);
    for (const bad of [{ materialIds: ['material-1', 'material-1'] }, { skillHint: '../skill' }])
      expect(await send({ ...input, ...bad })).toMatchObject({
        ok: false,
        error: { code: 'invalid-input' },
      });
    expect(await send(input)).toMatchObject({ ok: true });
    expect(f.messageCommands).toEqual([
      {
        commandId: input.commandId,
        text: input.text,
        materialIds: input.materialIds,
        skillHint: input.skillHint,
      },
    ]);
    expect(await send({ ...input, materialIds: ['material-2'] })).toMatchObject({
      ok: false,
      error: { code: 'conflict' },
    });
    expect(f.admitted()).toBe(1);
  });

  it('preserves manual credential permissions for the owned console and restricts the pet to model selection', async () => {
    const provider = {
      id: 'provider',
      label: 'Provider',
      baseUrl: 'http://127.0.0.1:9437/v1',
      authMode: 'api-key',
      models: ['one', 'two'].map((id) => ({
        id,
        label: id,
        contextWindow: 8192,
        maxOutputTokens: 1024,
        supportsImages: false,
      })),
    } as const;
    const config = {
      providers: [provider],
      activeProviderId: 'provider',
      activeModelId: 'one',
    } satisfies ManualConnectionSettings;
    const connectorId = COMPANION_MANUAL_CONNECTOR_ID;
    const credential = {
      required: true,
      available: true,
      source: 'memory' as const,
      version: 'fixture:slot',
      writable: true,
    };
    const model = {
      profileRevision: 1,
      desired: { mode: 'model', connectorId },
      applied: null,
      enabled: false,
      error: null,
      connectors: [
        {
          id: connectorId,
          label: 'Manual',
          synthetic: false,
          configRevision: 1,
          settings: null,
          model: 'one',
          manual: config,
          credential,
          providerCredentials: { provider: credential },
        },
      ],
      check: {
        state: 'configured',
        binding: null,
        commandId: null,
        startedAt: null,
        checkedAt: null,
        evidence: null,
        elapsedMs: null,
        error: null,
      },
    } satisfies CompanionModelView;
    const f = await fixture({ ...snapshot, model });
    const modelWrites = vi.fn();
    f.speechRoute((request, response) => {
      if (request.url !== '/api/model') return false;
      if (request.method === 'GET') response.end(JSON.stringify({ ok: true, value: model }));
      else {
        let body = '';
        request.on('data', (chunk) => {
          body += chunk;
        });
        request.on('end', () => {
          const command = JSON.parse(body);
          modelWrites(command);
          response.end(
            JSON.stringify({
              ok: true,
              value: {
                view: model,
                receipt: {
                  commandId: command.commandId,
                  status: 'accepted',
                  messageId: null,
                  taskId: null,
                },
              },
            }),
          );
        });
      }
      return true;
    });
    await f.controller.selectDeployment('local');
    const connected = await f.controller.connectOwnedAgent(
      { baseUrl: f.baseUrl, token: 't'.repeat(24) },
      new AbortController().signal,
    );
    if (!connected.ok || !connected.value.connectionId) throw new Error('connect failed');
    const canWrite = (writable: boolean) => ({
      credential: { writable },
      providerCredentials: { provider: { writable } },
    });
    expect(
      await handleDesktopCompanionRequest(
        { ...petSource, role: 'console' },
        'getState',
        [],
        f.controller,
      ),
    ).toMatchObject({ value: { snapshot: { model: { connectors: [canWrite(true)] } } } });
    expect(
      await handleDesktopCompanionRequest(petSource, 'getState', [], f.controller),
    ).toMatchObject({ value: { snapshot: { model: { connectors: [canWrite(false)] } } } });
    const selection = { ...config, activeModelId: 'two' };
    const save = (candidate: unknown, activate = true) =>
      handleDesktopCompanionRequest(
        petSource,
        'saveModel',
        [
          {
            connectionId: connected.value.connectionId,
            command: {
              commandId: 'select-model',
              connectorId,
              expectedConfigRevision: 1,
              expectedProfileRevision: 1,
              mode: 'model',
              config: candidate,
              activate,
            },
          },
        ],
        f.controller,
      );
    expect(
      await save({
        ...selection,
        providers: [{ ...provider, baseUrl: 'http://127.0.0.1:9438/v1' }],
      }),
    ).toMatchObject({ ok: false, error: { code: 'permission-denied' } });
    expect(await save(selection, false)).toMatchObject({
      ok: false,
      error: { code: 'permission-denied' },
    });
    for (const candidate of [
      { ...selection, activeProviderId: 'missing' },
      { ...selection, activeModelId: 'missing' },
    ]) {
      expect(
        await f.controller.saveModel(
          {
            connectionId: connected.value.connectionId,
            command: {
              commandId: 'select-missing',
              connectorId,
              expectedConfigRevision: 1,
              expectedProfileRevision: 1,
              mode: 'model',
              config: candidate,
            },
          },
          true,
        ),
      ).toMatchObject({ ok: false, error: { code: 'not-ready' } });
    }
    credential.available = false;
    expect(await save(selection)).toMatchObject({ ok: false, error: { code: 'not-ready' } });
    expect(modelWrites).not.toHaveBeenCalled();
    credential.available = true;
    expect(await save(selection)).toMatchObject({
      ok: true,
      value: { connectors: [canWrite(false)] },
    });
    expect(modelWrites).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ config: selection }),
    );
  });

  it('retries one offline owned connection through the pet deployment choice', async () => {
    const f = await fixture();
    const profile = await mkdtemp(path.join(tmpdir(), 'pet-owned-retry-'));
    close.push(() => rm(profile, { recursive: true, force: true }));
    let exit = () => {};
    const exited = new Promise<number>((resolve) => {
      exit = () => resolve(0);
    });
    const stop = vi.fn(async () => {
      exit();
      return 0;
    });
    const start = vi.fn(async () => ({
      ready: Promise.resolve({ baseUrl: f.baseUrl, token: 't'.repeat(24) }),
      exited,
      close: stop,
    }));
    const lifecycle = new LocalAgentLifecycle(f.controller, start);
    close.push(() => lifecycle.close());
    const deployment = await DeploymentChoiceController.create(profile, '', {
      apply: (mode) => lifecycle.select(mode, true),
      changed: () => {},
    });
    const chooseLocal = () =>
      handleDeploymentRequest(petSource, 'setDeploymentChoice', ['local'], deployment);

    expect(await chooseLocal()).toMatchObject({ ok: true, value: { mode: 'local' } });
    await vi.waitFor(() => expect(f.streamsOpened()).toBe(1));
    const connected = await f.controller.getState();
    if (!connected.ok || !connected.value.connectionId) throw new Error('connect failed');
    const { connectionId } = connected.value;
    const running = { mode: 'local-host', connectionId, localAgent: { phase: 'running' } };
    expect(connected.value).toMatchObject({ ...running, phase: 'live' });

    // Hold the automatic snapshot read after SSE closes and the snapshot read from manual retry.
    const heldReads: ServerResponse[] = [];
    f.speechRoute((request, response) => {
      if (request.url !== '/api/snapshot') return false;
      heldReads.push(response);
      return true;
    });
    f.endStreams();
    await vi.waitFor(() => expect(heldReads).toHaveLength(1));
    expect(await f.controller.getState()).toMatchObject({
      value: { ...running, phase: 'offline' },
    });

    const retries = await Promise.all([chooseLocal(), chooseLocal()]);
    for (const retry of retries)
      expect(retry).toMatchObject({ ok: true, value: { mode: 'local' } });
    await vi.waitFor(() => expect(heldReads).toHaveLength(2));
    expect(await f.controller.getState()).toMatchObject({
      value: { ...running, phase: 'connecting', error: null },
    });
    const [previousRead, retryRead] = heldReads;
    if (!previousRead || !retryRead) throw new Error('expected both snapshot reads');
    retryRead.end(JSON.stringify({ ok: true, value: snapshot }));
    await vi.waitFor(async () =>
      expect(await f.controller.getState()).toMatchObject({ value: { ...running, phase: 'live' } }),
    );

    previousRead.writeHead(503).end('{}');
    await vi.waitFor(() => expect(f.streamsOpened()).toBe(2));
    expect(await f.controller.getState()).toMatchObject({ value: { ...running, phase: 'live' } });
    expect(heldReads).toHaveLength(2);
    expect(start).toHaveBeenCalledOnce();
    expect(stop).not.toHaveBeenCalled();
  });

  it('uses the same saved endpoint and authenticated state for pet onboarding and settings', async () => {
    const { controller, baseUrl, host } = await fixture();
    const save = vi.spyOn(host, 'saveEndpoint');
    const pet = createDesktopCompanionBridge(
      async (channel, ...args) => {
        expect(channel).toBe(DESKTOP_COMPANION_IPC.connect);
        return handleDesktopCompanionRequest(petSource, 'connect', args, controller);
      },
      () => () => {},
      () => () => {},
    );
    const settingsState = () =>
      handleDesktopCompanionRequest(
        {
          role: 'console',
          senderId: 2,
          expectedId: 2,
          mainFrame: true,
          frameUrl: 'file:///console.html',
          expectedUrl: 'file:///console.html',
        },
        'getState',
        [],
        controller,
      );
    await controller.selectDeployment('remote');

    const credentials = { expectedRevision: 1, baseUrl: `${baseUrl}/`, token: 't'.repeat(24) };
    const invalid = { ok: false, error: { code: 'invalid-input' } };
    expect(await pet.connect({ ...credentials, baseUrl: `${baseUrl}/nested` })).toMatchObject(
      invalid,
    );
    const extraField = { ...credentials, owned: true };
    expect(await pet.connect(extraField)).toMatchObject(invalid);
    expect(save).not.toHaveBeenCalled();

    const rejected = await pet.connect({ ...credentials, token: 'x'.repeat(24) });
    expect(rejected).toMatchObject({
      ok: true,
      value: { baseUrl, configRevision: 2, phase: 'offline', error: { code: 'auth-failed' } },
    });
    expect(await settingsState()).toEqual(rejected);
    expect(await pet.connect(credentials)).toMatchObject({
      ok: false,
      error: { code: 'conflict' },
    });
    expect(await settingsState()).toEqual(rejected);

    const connected = await pet.connect({ ...credentials, expectedRevision: 2 });
    expect(connected).toMatchObject({
      ok: true,
      value: { baseUrl, configRevision: 3, mode: 'remote', phase: 'live', error: null },
    });
    expect(await settingsState()).toEqual(connected);
    if (!connected.ok || !connected.value.connectionId) throw new Error('connect failed');
    const target = { connectionId: connected.value.connectionId };
    expect(await controller.verifyAgentSetup(target, 'remote')).toEqual({ ok: true, value: null });
    expect(
      await controller.verifyAgentSetup({ ...target, commandId: 'unrelated-test' }, 'remote'),
    ).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    const blocked = { ok: false, error: { code: 'permission-denied' } };
    const connectorId = COMPANION_MANUAL_CONNECTOR_ID;
    const binding = {
      providerId: 'remote-provider',
      expectedConfigRevision: 1,
      expectedCredentialVersion: 'slot',
    };
    expect(
      await controller.saveModel({
        ...target,
        command: {
          connectorId,
          commandId: 'remote-manual',
          mode: 'model',
          activate: false,
          expectedConfigRevision: 1,
          expectedProfileRevision: 1,
        },
      }),
    ).toMatchObject(blocked);
    expect(await controller.fetchModels({ ...target, command: binding })).toMatchObject(blocked);
    expect(
      await controller.writeModelCredential({
        ...target,
        command: { ...binding, connectorId, apiKey: 'test-only-api-key' },
      }),
    ).toMatchObject(blocked);
    expect(await controller.readMagpieCatalog(target)).toMatchObject({
      ok: false,
      error: { code: 'permission-denied' },
    });
    expect(save.mock.calls).toEqual([
      [baseUrl, 1],
      [baseUrl, 1],
      [baseUrl, 2],
    ]);
    expect(JSON.stringify(connected)).not.toContain(credentials.token);
  });
});
