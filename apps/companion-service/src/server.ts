import { timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  isKernelErrorCode,
  isCompanionRecordId,
  isCompanionMagpieSource,
  makeError,
  QQ_OFFICIAL_PLUGIN_ID,
  QQ_ONEBOT_PLUGIN_ID,
  LOCAL_HOST_BRIDGE_PLUGIN_ID,
  LOCAL_HOST_QQ_CONTROL_PATH,
  type CompanionModelView,
  type CompanionTaskCommand,
  type KernelError,
  type Result,
} from '@pet/contracts';
import { KernelFault } from '@pet/host-kernel';
import type {
  CompanionRuntime,
  CompanionPluginHost,
  RuntimeAgentChange,
} from '@pet/companion-runtime';
import type { ModelConnectionController } from './model-controller.js';
import type { VoiceController } from './voice-controller.js';
import { voiceHttp } from './voice-http.js';
import type { SpeechController } from './speech-controller.js';
import { speechHttp } from './speech-http.js';
import type { QQController } from './qq-controller.js';
import type { QQLocalHostController } from './qq-local-host.js';
import { qqHttp } from './qq-http.js';
import type { HostMaterialStore } from './material-store.js';
import type { AgentController } from './agent-controller.js';
import { agentHttp } from './agent-http.js';

const MAX_BODY = 64 * 1024;
const MAX_STREAMS = 16;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const errorFor = (error: unknown): KernelError =>
  error instanceof KernelFault ? error.error : makeError('internal', false);

async function body(request: IncomingMessage): Promise<unknown> {
  if (request.headers['content-type']?.split(';')[0]?.trim() !== 'application/json')
    throw new KernelFault('invalid-input');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += bytes.byteLength;
    if (size > MAX_BODY) throw new KernelFault('quota-exceeded');
    chunks.push(bytes);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new KernelFault('invalid-input');
  }
}

function commandId(value: Record<string, unknown>): string {
  const id = value['commandId'];
  if (typeof id !== 'string' || !ID.test(id)) throw new KernelFault('invalid-input');
  return id;
}

function send<T>(response: ServerResponse, status: number, result: Result<T>): void {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(result));
}

/** Forwarded TLS headers alone are not proof: this composition accepts only a local ingress. */
export function credentialIngressAllowed(ingress: {
  readonly remoteAddress: string | undefined;
  readonly host: string | undefined;
  readonly origin: string | undefined;
}): boolean {
  const remote = ingress.remoteAddress?.replace(/^::ffff:/, '');
  if (remote !== '127.0.0.1' && remote !== '::1') return false;
  let target: URL;
  try {
    target = new URL(`http://${ingress.host ?? ''}`);
  } catch {
    return false;
  }
  if (['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)) {
    if (!ingress.origin) return true;
    try {
      return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(ingress.origin).hostname);
    } catch {
      return false;
    }
  }
  return false;
}

function modelIngress(view: CompanionModelView, writable: boolean): CompanionModelView {
  return {
    ...view,
    connectors: view.connectors.map((connector) => ({
      ...connector,
      credential: { ...connector.credential, writable: connector.credential.writable && writable },
      ...(connector.providerCredentials
        ? {
            providerCredentials: Object.fromEntries(
              Object.entries(connector.providerCredentials).map(([id, credential]) => [
                id,
                { ...credential, writable: credential.writable && writable },
              ]),
            ),
          }
        : {}),
    })),
  };
}

function checkedRelative(root: string, relative: string): string {
  if (
    !relative ||
    relative.includes('\\') ||
    path.posix.isAbsolute(relative) ||
    relative.split('/').some((part) => !part || part === '.' || part === '..')
  )
    throw new KernelFault('permission-denied');
  const target = path.resolve(root, ...relative.split('/'));
  const inside = path.relative(root, target);
  if (!inside || inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside))
    throw new KernelFault('permission-denied');
  return target;
}

/** Reject symlink ancestors as well as a substituted final artifact. */
export async function openOwnedFile(
  root: string,
  relative: string,
): Promise<Awaited<ReturnType<typeof open>>> {
  const canonical = await realpath(root);
  const target = checkedRelative(canonical, relative);
  let current = canonical;
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    if ((await lstat(current)).isSymbolicLink()) throw new KernelFault('permission-denied');
  }
  const resolved = await realpath(target);
  if (resolved !== target) throw new KernelFault('permission-denied');
  const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  const stat = await handle.stat();
  if (!stat.isFile() || stat.nlink !== 1) {
    await handle.close();
    throw new KernelFault('permission-denied');
  }
  return handle;
}

export interface TextServiceOptions {
  readonly runtime: CompanionRuntime;
  readonly host: CompanionPluginHost;
  readonly models?: ModelConnectionController;
  readonly agent?: AgentController;
  readonly voice?: VoiceController;
  readonly speech?: SpeechController;
  readonly qq?: QQController;
  readonly localHost?: QQLocalHostController;
  readonly materials?: HostMaterialStore;
  readonly token: string;
  readonly hostname?: string;
  readonly port?: number;
  readonly publicOrigin?: string;
  readonly clientPluginId: string;
  readonly clientDirectory: string;
  readonly artifactRoots: ReadonlyMap<string, string>;
  readonly onError?: (error: unknown) => void;
}

export interface TextService {
  readonly url: string;
  close(): Promise<void>;
}

export async function serveText(options: TextServiceOptions): Promise<TextService> {
  if (
    Buffer.byteLength(options.token) < 24 ||
    Buffer.byteLength(options.token) > 512 ||
    /[\r\n]/.test(options.token)
  )
    throw new KernelFault('auth-failed');
  const expected = Buffer.from(`Bearer ${options.token}`);
  const streams = new Set<AbortController>();
  let ownerClients = 0;
  let closing = false;
  const allowedOrigins = new Set<string>();
  if (options.publicOrigin) allowedOrigins.add(new URL(options.publicOrigin).origin);

  const authorized = (request: IncomingMessage): boolean => {
    const authorization = request.headers.authorization;
    if (typeof authorization !== 'string') return false;
    const supplied = Buffer.from(authorization);
    return supplied.byteLength === expected.byteLength && timingSafeEqual(supplied, expected);
  };

  const sse = async (
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
  ): Promise<void> => {
    if (streams.size >= MAX_STREAMS) throw new KernelFault('quota-exceeded');
    const after = Number(url.searchParams.get('after') ?? '0');
    const epoch = url.searchParams.get('epoch');
    if (!Number.isSafeInteger(after) || after < 0 || !epoch) throw new KernelFault('invalid-input');
    let cursor = after;
    // Validate before committing SSE headers, so stale epochs remain ordinary 409 responses.
    await options.runtime.events(cursor, epoch);
    if (closing || response.destroyed) return;
    if (streams.size >= MAX_STREAMS) throw new KernelFault('quota-exceeded');
    const controller = new AbortController();
    streams.add(controller);
    response.once('close', () => controller.abort());
    request.once('error', () => controller.abort());
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    response.flushHeaders();
    let pumping = false;
    let dirty = false;
    const changes = new Set<RuntimeAgentChange>();
    const write = async (text: string): Promise<void> => {
      if (controller.signal.aborted) return;
      if (!response.write(text)) await once(response, 'drain', { signal: controller.signal });
    };
    const pump = async (): Promise<void> => {
      dirty = true;
      if (pumping || controller.signal.aborted) return;
      pumping = true;
      try {
        while (dirty && !controller.signal.aborted) {
          dirty = false;
          const page = await options.runtime.events(cursor, epoch);
          for (const event of page.events)
            await write(
              `id: ${event.sequence}\nevent: companion\ndata: ${JSON.stringify(event)}\n\n`,
            );
          cursor = page.cursor;
          if (page.hasMore) dirty = true;
          else {
            const data = changes.size ? { changes: [...changes] } : {};
            changes.clear();
            await write(`event: refresh\ndata: ${JSON.stringify(data)}\n\n`);
          }
        }
      } finally {
        pumping = false;
      }
    };
    const runPump = (change?: RuntimeAgentChange): void => {
      if (change) changes.add(change);
      void pump().catch((error: unknown) => {
        if (!controller.signal.aborted) options.onError?.(error);
        controller.abort();
      });
    };
    const off = options.runtime.onChanged(runPump);
    const heartbeat = setInterval(() => {
      if (!controller.signal.aborted && !response.writableNeedDrain)
        response.write(': keepalive\n\n');
    }, 15000);
    controller.signal.addEventListener(
      'abort',
      () => {
        off();
        clearInterval(heartbeat);
        streams.delete(controller);
        options.agent?.ownerClientsChanged(--ownerClients);
        response.end();
      },
      { once: true },
    );
    ownerClients++;
    options.agent?.ownerClientsChanged(ownerClients);
    runPump();
    if (!controller.signal.aborted) await once(controller.signal, 'abort');
  };

  const material = async (
    request: IncomingMessage,
    response: ServerResponse,
    id: string,
  ): Promise<void> => {
    if (!options.materials) throw new KernelFault('not-ready');
    if (streams.size >= MAX_STREAMS) throw new KernelFault('quota-exceeded');
    const controller = new AbortController();
    const stop = (): void => {
      if (!response.writableFinished) controller.abort();
    };
    request.once('aborted', stop);
    response.once('close', stop);
    streams.add(controller);
    try {
      await options.materials.withMaterial(
        id,
        {
          scope: { kind: 'management' },
          signal: controller.signal,
          check: async () => {
            if (closing || controller.signal.aborted || !authorized(request))
              throw new KernelFault('permission-denied');
          },
        },
        async (reference, chunks) => {
          response.writeHead(200, {
            'Content-Type':
              reference.kind === 'text' ? 'text/plain; charset=utf-8' : reference.mediaType,
            'Content-Length': reference.sizeBytes,
            'Content-Disposition': `attachment; filename="material"; filename*=UTF-8''${encodeURIComponent(reference.name)}`,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          });
          for await (const chunk of chunks) {
            controller.signal.throwIfAborted();
            if (!response.write(chunk))
              await once(response, 'drain', { signal: controller.signal });
          }
        },
      );
      response.end();
    } finally {
      streams.delete(controller);
      request.off('aborted', stop);
      response.off('close', stop);
    }
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (closing) throw new KernelFault('not-ready');
    const url = new URL(request.url ?? '/', 'http://service.invalid');
    const method = request.method ?? 'GET';
    const pathname = url.pathname;
    if (!pathname.startsWith('/api/')) {
      if (method !== 'GET' && method !== 'HEAD') {
        response.writeHead(405);
        response.end();
        return;
      }
      if (!options.host.isEnabled(options.clientPluginId)) {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('文字入口插件未启用。核心服务仍可通过已授权接口管理。');
        return;
      }
      if (!options.host.verifySource(options.clientPluginId))
        throw new KernelFault('package-changed');
      const names: Readonly<Record<string, string>> = {
        '/': 'index.html',
        '/index.html': 'index.html',
        '/client.js': 'client.js',
        '/client.css': 'client.css',
        '/voice-capture-worklet.js': 'voice-capture-worklet.js',
      };
      const name = names[pathname];
      if (!name) {
        response.writeHead(404);
        response.end();
        return;
      }
      const file = await openOwnedFile(options.clientDirectory, name);
      const types: Readonly<Record<string, string>> = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
      };
      response.writeHead(200, {
        'Content-Type': types[path.extname(name)] ?? 'application/octet-stream',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      });
      if (method === 'HEAD') {
        await file.close();
        response.end();
      } else await pipeline(file.createReadStream(), response);
      return;
    }
    if (!authorized(request)) throw new KernelFault('auth-failed');
    const origin = request.headers.origin;
    if (typeof origin === 'string' && !allowedOrigins.has(origin))
      throw new KernelFault('permission-denied');
    const writable = credentialIngressAllowed({
      remoteAddress: request.socket.remoteAddress,
      host: request.headers.host,
      origin: typeof origin === 'string' ? origin : undefined,
    });
    if (
      await agentHttp({
        request,
        response,
        url,
        writable,
        ...(options.agent ? { agent: options.agent } : {}),
        ...(options.models ? { models: options.models } : {}),
        ...(options.materials ? { materials: options.materials } : {}),
        body,
        send,
      })
    )
      return;
    if (pathname === LOCAL_HOST_QQ_CONTROL_PATH) {
      if (!options.localHost) throw new KernelFault('not-ready');
      if ([...url.searchParams].length) throw new KernelFault('invalid-input');
      if (method === 'GET')
        send(response, 200, { ok: true, value: await options.localHost.view() });
      else if (method === 'POST')
        send(response, 200, {
          ok: true,
          value: await options.localHost.select(await body(request)),
        });
      else throw new KernelFault('invalid-input');
      return;
    }
    const materialMatch = /^\/api\/materials\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && materialMatch?.[1]) {
      let id: string;
      try {
        id = decodeURIComponent(materialMatch[1]);
      } catch {
        throw new KernelFault('invalid-input');
      }
      if (!isCompanionRecordId(id)) throw new KernelFault('invalid-input');
      await material(request, response, id);
      return;
    }
    if (/^\/api\/qq(?:\/|$)/.test(pathname)) {
      if (!options.qq) throw new KernelFault('not-ready');
      if (
        await qqHttp({
          request,
          response,
          url,
          writable,
          qq: options.qq,
          ...(options.localHost ? { localHost: options.localHost } : {}),
          body,
          send,
        })
      )
        return;
    }
    if (/^\/api\/speech(?:\/|$)/.test(pathname)) {
      if (!options.speech) throw new KernelFault('not-ready');
      if (
        await speechHttp({ request, response, url, writable, speech: options.speech, body, send })
      )
        return;
    }
    if (pathname.startsWith('/api/voice')) {
      if (!options.voice) throw new KernelFault('not-ready');
      if (await voiceHttp({ request, response, url, writable, voice: options.voice, body, send }))
        return;
    }
    if (method === 'GET' && pathname === '/api/snapshot') {
      const snapshot = await options.runtime.snapshot();
      send(response, 200, {
        ok: true,
        value: snapshot.model
          ? { ...snapshot, model: modelIngress(snapshot.model, writable) }
          : snapshot,
      });
      return;
    }
    if (method === 'GET' && pathname === '/api/profile') {
      const value = await options.runtime.profileView();
      const snapshot = await options.runtime.snapshot();
      if (value.revision !== snapshot.agent.profileRevision || value.agentId !== snapshot.agent.id)
        throw new KernelFault('conflict');
      if (Buffer.byteLength(JSON.stringify({ ok: true, value })) > MAX_BODY)
        throw new KernelFault('quota-exceeded');
      send(response, 200, { ok: true, value });
      return;
    }
    if (method === 'GET' && pathname === '/api/memory') {
      send(response, 200, { ok: true, value: await options.runtime.memoryView() });
      return;
    }
    if (method === 'GET' && pathname === '/api/model/magpie-catalog') {
      if (!writable) throw new KernelFault('permission-denied');
      if (!options.models) throw new KernelFault('not-ready');
      const source = url.searchParams.get('source') ?? 'handoff';
      if (
        !isCompanionMagpieSource(source) ||
        [...url.searchParams].length !== (url.searchParams.has('source') ? 1 : 0)
      )
        throw new KernelFault('invalid-input');
      send(response, 200, { ok: true, value: await options.models.readMagpieCatalog(source) });
      return;
    }
    if (method === 'GET' && pathname === '/api/model') {
      if (!options.models) throw new KernelFault('not-ready');
      send(response, 200, { ok: true, value: modelIngress(await options.models.view(), writable) });
      return;
    }
    if (method === 'GET' && pathname === '/api/plugins') {
      send(response, 200, { ok: true, value: options.host.views() });
      return;
    }
    if (method === 'GET' && pathname === '/api/events') {
      await sse(request, response, url);
      return;
    }
    const artifactMatch = /^\/api\/artifacts\/([A-Za-z0-9._-]+)$/.exec(pathname);
    if (method === 'GET' && artifactMatch?.[1]) {
      const artifact = await options.runtime.state('getArtifact', { id: artifactMatch[1] });
      const root = options.artifactRoots.get(artifact.provider);
      if (!root) throw new KernelFault('unavailable');
      const file = await openOwnedFile(root, artifact.relativePath);
      const stat = await file.stat();
      if (stat.size !== artifact.sizeBytes) {
        await file.close();
        throw new KernelFault('conflict');
      }
      const filename = path.posix.basename(artifact.name);
      const mediaType = /^[\w.+-]+\/[\w.+-]+$/.test(artifact.mediaType)
        ? artifact.mediaType
        : 'application/octet-stream';
      response.writeHead(200, {
        'Content-Type': mediaType,
        'Content-Length': stat.size,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      await pipeline(file.createReadStream(), response);
      return;
    }
    const taskMatch = /^\/api\/tasks\/([A-Za-z0-9._-]+)$/.exec(pathname);
    if (method === 'GET' && taskMatch?.[1]) {
      send(response, 200, {
        ok: true,
        value: await options.runtime.state('getTask', { id: taskMatch[1] }),
      });
      return;
    }
    if (method !== 'POST') {
      send(response, 404, { ok: false, error: makeError('unavailable') });
      return;
    }
    const input = object(await body(request));
    if (!input) throw new KernelFault('invalid-input');
    if (pathname === '/api/profile') {
      send(response, 200, { ok: true, value: await options.runtime.savePersona(input) });
      return;
    }
    if (pathname === '/api/model/credential') {
      if (!options.models) throw new KernelFault('not-ready');
      if (!writable) throw new KernelFault('permission-denied');
      send(response, 200, {
        ok: true,
        value: modelIngress(await options.models.credential(input), writable),
      });
      return;
    }
    if (pathname === '/api/pet-interactions') {
      const value = await options.runtime.recordPetInteraction(
        input as unknown as Parameters<CompanionRuntime['recordPetInteraction']>[0],
      );
      send(response, 200, { ok: true, value });
      return;
    }
    const id = commandId(input);
    if (pathname === '/api/model' || pathname === '/api/model/test') {
      if (!options.models) throw new KernelFault('not-ready');
      if (pathname === '/api/model' && Object.hasOwn(input, 'magpie') && !writable)
        throw new KernelFault('permission-denied');
      const result =
        pathname === '/api/model'
          ? await options.models.save(input)
          : await options.models.test(input);
      send(response, pathname === '/api/model' ? 200 : 202, {
        ok: true,
        value: { ...result, view: modelIngress(result.view, writable) },
      });
      return;
    }
    if (pathname === '/api/messages') {
      const value = await options.runtime.message(
        input as unknown as Parameters<CompanionRuntime['message']>[0],
      );
      send(response, 202, { ok: true, value });
      return;
    }
    if (pathname === '/api/tasks') {
      const value = await options.runtime.startTask(input as unknown as CompanionTaskCommand);
      send(response, 202, { ok: true, value });
      return;
    }
    if (pathname === '/api/facts') {
      const value = await options.runtime.upsertFact(input);
      send(response, 200, { ok: true, value });
      return;
    }
    if (pathname === '/api/facts/forget') {
      send(response, 200, { ok: true, value: await options.runtime.forgetFact(input) });
      return;
    }
    const stopMatch = /^\/api\/tasks\/([A-Za-z0-9._-]+)\/stop$/.exec(pathname);
    if (stopMatch?.[1]) {
      send(response, 202, { ok: true, value: await options.runtime.stopTask(stopMatch[1], id) });
      return;
    }
    const pluginMatch = /^\/api\/plugins\/([a-z0-9.-]+)$/.exec(pathname);
    if (pluginMatch?.[1] && typeof input['enabled'] === 'boolean') {
      const pluginId = pluginMatch[1];
      const nativeQQ = [QQ_OFFICIAL_PLUGIN_ID, QQ_ONEBOT_PLUGIN_ID].includes(pluginId);
      if (
        nativeQQ &&
        input['enabled'] &&
        options.localHost &&
        (await options.localHost.view()).selection.mode === 'remote-host'
      )
        throw new KernelFault('permission-denied');
      const value =
        pluginId === LOCAL_HOST_BRIDGE_PLUGIN_ID && options.localHost
          ? await options.localHost.setPlugin(input['enabled'], id)
          : nativeQQ && options.qq
            ? await options.qq.setPlugin(pluginId, input['enabled'], id)
            : await options.runtime.setPlugin(pluginId, input['enabled'], id);
      send(response, 200, { ok: true, value });
      return;
    }
    if (pathname === '/api/harness' && typeof input['harness'] === 'string') {
      send(response, 200, {
        ok: true,
        value: await options.runtime.selectHarness(input['harness'], id),
      });
      return;
    }
    if (pathname === '/api/foreground/stop') {
      await options.runtime.stopForeground();
      send(response, 200, { ok: true, value: null });
      return;
    }
    throw new KernelFault('invalid-input');
  };

  const server = createServer(
    { maxHeaderSize: 16 * 1024, requestTimeout: 30000, headersTimeout: 10000 },
    (request, response) => {
      void handle(request, response).catch((error: unknown) => {
        options.onError?.(error);
        if (response.headersSent) {
          response.destroy();
          return;
        }
        const problem = errorFor(error);
        const code = isKernelErrorCode(problem.code) ? problem.code : 'internal';
        const statuses: Partial<Record<KernelError['code'], number>> = {
          'auth-failed': 401,
          'permission-denied': 403,
          'invalid-input': 400,
          conflict: 409,
          'quota-exceeded': 413,
          'rate-limited': 429,
          timeout: 504,
          'not-ready': 503,
          unavailable: 503,
        };
        send(response, statuses[code] ?? 500, { ok: false, error: problem });
      });
    },
  );
  await options.localHost?.attach(server, options.token);
  server.listen(options.port ?? 0, options.hostname ?? '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new KernelFault('internal');
  }
  const hostname = options.hostname ?? '127.0.0.1';
  const browserHost = hostname === '0.0.0.0' ? '127.0.0.1' : hostname === '::' ? '[::1]' : hostname;
  const serviceUrl = `http://${browserHost}:${address.port}`;
  allowedOrigins.add(serviceUrl);
  if (['127.0.0.1', 'localhost', '::1', '0.0.0.0', '::'].includes(hostname)) {
    allowedOrigins.add(`http://127.0.0.1:${address.port}`);
    allowedOrigins.add(`http://localhost:${address.port}`);
    allowedOrigins.add(`http://[::1]:${address.port}`);
  }
  return {
    url: serviceUrl,
    async close() {
      if (closing) return;
      closing = true;
      for (const stream of streams) stream.abort();
      const closed = new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      server.closeAllConnections();
      const results = await Promise.allSettled([closed, options.localHost?.close()]);
      const failed = results.find((result) => result.status === 'rejected');
      if (failed?.status === 'rejected') throw failed.reason;
    },
  };
}
