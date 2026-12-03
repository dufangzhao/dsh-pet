import {
  VOICE_ASR_TIMEOUT_MS,
  VOICE_CATALOG_TIMEOUT_MS,
  VOICE_GATEWAY_CATALOG_MAX_BYTES,
  VOICE_GATEWAY_CATALOG_MAX_ROWS,
  VOICE_MIMO_MAX_REQUEST_BYTES,
  type VoiceAsrSettings,
} from '@pet/contracts';
import {
  CredentialBroker,
  CredentialError,
  credentialPermissionAuthorizer,
  KernelFault,
  MemoryCiphertextStore,
} from '@pet/host-kernel';
import {
  withSourceAuthority,
  type AuthorizedMagpieAsrTransport,
  type CompanionPluginHost,
} from '@pet/companion-runtime';
import { classifyVoiceModel, parseMagpieAsrSettings, resolveMiMoAsr } from '@pet/asr-magpie';

type ReadMagpieJson = (path: string) => Promise<unknown>;

function catalogObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Keep the gateway list authoritative and fill gaps from its native vendor routes. */
export async function discoverMagpieVoiceCatalog(
  read: ReadMagpieJson,
  signal: AbortSignal,
  maxRows: number,
  role: 'asr' | 'tts',
  resolveNative: (id: string) => unknown,
): Promise<unknown> {
  const base = await read('/models?kind=all');
  const catalog = catalogObject(base);
  const rows = catalog?.['data'];
  if (!Array.isArray(rows) || rows.length >= maxRows) return base;

  const ids = new Set<string>();
  const vendors = new Set<string>();
  const available = new Set<string>();
  for (const entry of rows) {
    const row = catalogObject(entry);
    const id = row?.['id'];
    if (typeof id !== 'string' || !row) continue;
    ids.add(id);
    const slash = id.indexOf('/');
    const vendor = slash > 0 ? id.slice(0, slash) : '';
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(vendor) || /^group$/i.test(vendor)) continue;
    if (!/mimo/i.test(id) && !/^xiaomi$/i.test(vendor) && row['owned_by'] !== 'xiaomi') continue;
    vendors.add(vendor);
    if (classifyVoiceModel(row).role !== role) continue;
    try {
      resolveNative(id);
      available.add(vendor);
    } catch {
      // Unsupported variants leave room for a selectable model from the native route.
    }
  }

  const merged: unknown[] = [...rows];
  for (const vendor of [...vendors].filter((id) => !available.has(id)).slice(0, 4)) {
    if (merged.length >= maxRows) break;
    const prefix = `${vendor}/`;
    let nativeRows: unknown;
    signal.throwIfAborted();
    try {
      const native = await read(`/magpie/native/${encodeURIComponent(vendor)}/v1/models`);
      nativeRows = catalogObject(native)?.['data'];
    } catch {
      // A vendor may not expose a native list. Cancellation still ends the catalog read.
    }
    signal.throwIfAborted();
    if (!Array.isArray(nativeRows)) continue;
    for (const entry of nativeRows) {
      const row = catalogObject(entry);
      const wireId = row?.['id'];
      if (typeof wireId !== 'string' || !wireId || /[\s\\\p{Cc}]/u.test(wireId)) continue;
      const id = wireId.startsWith(prefix) ? wireId : prefix + wireId;
      if (id === prefix || id.length > 128 || ids.has(id)) continue;
      ids.add(id);
      merged.push({ ...row, id });
      if (merged.length >= maxRows) break;
    }
  }
  return merged.length === rows.length ? base : { ...catalog, data: merged };
}

/** Fixed-purpose native HTTP, bound to this ordinary provider's own target/key. */
export function createAuthorizedAsrTransport(
  host: CompanionPluginHost,
  sourcePluginId: string,
  input: VoiceAsrSettings,
  apiKey: string | undefined,
): AuthorizedMagpieAsrTransport {
  const settings = parseMagpieAsrSettings(input);
  const broker = new CredentialBroker({
    store: new MemoryCiphertextStore(),
    cipher: {
      encrypt: async () => {
        throw new CredentialError('unavailable');
      },
      decrypt: async () => {
        throw new CredentialError('unavailable');
      },
    },
    authorize: credentialPermissionAuthorizer(host.permissions),
  });
  if (apiKey) broker.redactor.add(apiKey);
  let closed = false;
  const lifetime = new AbortController();
  const pending = new Set<Promise<unknown>>();
  async function request(
    operation: (read: ReadMagpieJson, signal: AbortSignal) => Promise<unknown>,
    method: 'GET' | 'POST',
    body: string | undefined,
    signal: AbortSignal,
    timeoutMs: number,
    maxBytes: number,
  ): Promise<unknown> {
    if (closed) throw new KernelFault('stale-owner');
    if (!apiKey) throw new KernelFault('not-ready');
    const timeout = AbortSignal.timeout(timeoutMs);
    if (!host.verifySource(sourcePluginId)) throw new KernelFault('package-changed');
    let value: unknown;
    let error: unknown;
    let actual: Promise<void> | undefined;
    await withSourceAuthority(
      host,
      sourcePluginId,
      [{ kind: 'files', scope: 'plugin-data', access: 'read' }],
      async (sourceSignal, context) => {
        try {
          await broker.withSecretForHost(
            context.owner,
            ['asr-api-key'],
            'asr-api-key',
            { taskId: context.taskId, signal: sourceSignal },
            async (secret, credentialSignal) => {
              actual = (async () => {
                const requestSignal = AbortSignal.any([credentialSignal, timeout, lifetime.signal]);
                const read: ReadMagpieJson = async (path) => {
                  requestSignal.throwIfAborted();
                  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
                  try {
                    if (closed || !host.verifySource(sourcePluginId))
                      throw new KernelFault('stale-owner');
                    const response = await fetch(`${settings.baseUrl}${path}`, {
                      method,
                      signal: requestSignal,
                      redirect: 'error',
                      credentials: 'omit',
                      cache: 'no-store',
                      headers: {
                        Authorization: `Bearer ${secret}`,
                        'User-Agent': 'dsh-pet-voice/1',
                        Accept: 'application/json',
                        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
                      },
                      ...(body === undefined ? {} : { body }),
                    });
                    if (!response.ok) {
                      await response.body?.cancel();
                      throw new KernelFault(
                        response.status === 401 || response.status === 403
                          ? 'auth-failed'
                          : response.status === 429
                            ? 'rate-limited'
                            : 'unavailable',
                      );
                    }
                    if (
                      !response.body ||
                      !/^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i.test(
                        response.headers.get('content-type') ?? '',
                      )
                    ) {
                      await response.body?.cancel();
                      throw new KernelFault('unavailable');
                    }
                    reader = response.body.getReader();
                    const chunks: Uint8Array[] = [];
                    let length = 0;
                    for (;;) {
                      const next = await reader.read();
                      if (next.done) break;
                      length += next.value.byteLength;
                      if (length > maxBytes) throw new KernelFault('quota-exceeded');
                      chunks.push(next.value);
                    }
                    const bytes = new Uint8Array(length);
                    let at = 0;
                    for (const chunk of chunks) {
                      bytes.set(chunk, at);
                      at += chunk.byteLength;
                    }
                    let json: unknown;
                    try {
                      json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
                    } catch {
                      throw new KernelFault('unavailable');
                    }
                    if (broker.redactor.containsValue(json))
                      throw new KernelFault('permission-denied');
                    return json;
                  } finally {
                    if (reader) {
                      await reader.cancel().catch(() => {});
                      reader.releaseLock();
                    }
                  }
                };
                try {
                  const result = await operation(read, requestSignal);
                  requestSignal.throwIfAborted();
                  if (
                    broker.redactor.containsValue(result) ||
                    closed ||
                    !host.verifySource(sourcePluginId)
                  )
                    throw new KernelFault('permission-denied');
                  value = result;
                } catch (caught) {
                  error =
                    caught instanceof KernelFault
                      ? caught
                      : new KernelFault(
                          timeout.aborted
                            ? 'timeout'
                            : requestSignal.aborted
                              ? 'cancelled'
                              : 'network',
                        );
                }
              })();
              await actual;
              return null;
            },
            apiKey,
          );
        } catch (caught) {
          if (error === undefined)
            error = timeout.aborted
              ? new KernelFault('timeout')
              : caught instanceof CredentialError
                ? new KernelFault(caught.code)
                : caught;
        } finally {
          await actual;
        }
        if (error !== undefined) throw error;
        if (value === undefined) throw new KernelFault('unavailable');
        return null;
      },
      { signal: AbortSignal.any([signal, timeout]), timeoutMs: timeoutMs + 1000 },
    );
    return value;
  }
  function tracked<T>(operation: () => Promise<T>): Promise<T> {
    const work = operation();
    pending.add(work);
    void work.then(
      () => pending.delete(work),
      () => pending.delete(work),
    );
    return work;
  }
  return {
    catalog: (signal) =>
      tracked(() =>
        request(
          (read, requestSignal) =>
            discoverMagpieVoiceCatalog(
              read,
              requestSignal,
              VOICE_GATEWAY_CATALOG_MAX_ROWS,
              'asr',
              resolveMiMoAsr,
            ),
          'GET',
          undefined,
          signal,
          VOICE_CATALOG_TIMEOUT_MS,
          VOICE_GATEWAY_CATALOG_MAX_BYTES,
        ),
      ),
    mimoAsr: async (selection, signal) => {
      if (!settings.modelRef) throw new KernelFault('not-ready');
      if (selection.modelRef !== settings.modelRef) throw new KernelFault('permission-denied');
      const { vendor, wireModel } = resolveMiMoAsr(settings.modelRef);
      if (!(selection.wav instanceof Uint8Array) || selection.wav.byteLength > 640044)
        throw new KernelFault('quota-exceeded');
      const body = JSON.stringify({
        model: wireModel,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'input_audio',
                input_audio: {
                  data: `data:audio/wav;base64,${Buffer.from(selection.wav).toString('base64')}`,
                },
              },
            ],
          },
        ],
        max_completion_tokens: 1024,
      });
      if (Buffer.byteLength(body) > VOICE_MIMO_MAX_REQUEST_BYTES)
        throw new KernelFault('quota-exceeded');
      return tracked(() =>
        request(
          (read) => read(`/magpie/native/${encodeURIComponent(vendor)}/v1/chat/completions`),
          'POST',
          body,
          signal,
          VOICE_ASR_TIMEOUT_MS,
          64 * 1024,
        ),
      );
    },
    async close() {
      closed = true;
      lifetime.abort();
      broker.dispose();
      await Promise.allSettled([...pending]);
      await broker.drainUses();
      await broker.drainWrites();
    },
  };
}
