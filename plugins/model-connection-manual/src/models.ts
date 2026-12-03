import {
  makeError,
  type CompanionModelCatalogEntry,
  type KernelErrorCode,
  type ManualProviderProfile,
  type Result,
} from '@pet/contracts';
import { validateCompanionModelCatalogEntry } from '@pet/contracts/validation';
import { KernelFault, SecretRedactor } from '@pet/host-kernel';
import { manualBaseUrl } from './endpoint.js';

const maxCatalogBytes = 512 * 1024;
const maxModels = 256;
const catalogTimeoutMs = 10_000;

export interface ManualProviderModelsOptions {
  readonly baseUrl: string;
  readonly authMode?: ManualProviderProfile['authMode'];
  readonly apiKey?: string | null;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
}

export function isManualModelText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 256 &&
    value === value.trim() &&
    ![...value].some((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code < 32 || (code >= 0x7f && code <= 0x9f) || (code >= 0xd800 && code <= 0xdfff);
    })
  );
}

async function readCatalog(body: ReadableStream<Uint8Array>): Promise<unknown> {
  const reader = body.getReader();
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > maxCatalogBytes) throw new KernelFault('quota-exceeded');
      chunks.push(next.value);
    }
    try {
      return JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)),
      ) as unknown;
    } catch {
      throw new KernelFault('unavailable');
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function catalogModels(payload: unknown, redactor: SecretRedactor): CompanionModelCatalogEntry[] {
  const data = payload && typeof payload === 'object' && 'data' in payload ? payload.data : null;
  if (!Array.isArray(data)) throw new KernelFault('unavailable');
  if (data.length > maxModels) throw new KernelFault('quota-exceeded');
  const ids = new Set<string>();
  return (data as unknown[]).map((row) => {
    if (!row || typeof row !== 'object' || !('id' in row)) throw new KernelFault('unavailable');
    const id = row.id;
    if (!isManualModelText(id) || ids.has(id)) throw new KernelFault('unavailable');
    const name = 'display_name' in row ? row.display_name : undefined;
    const label = isManualModelText(name) ? name : id;
    const entry = validateCompanionModelCatalogEntry({ id, label });
    if (!entry.ok || redactor.containsValue(entry.value)) throw new KernelFault('unavailable');
    ids.add(id);
    return entry.value;
  });
}

function failure(code: KernelErrorCode): Result<never> {
  return { ok: false, error: makeError(code) };
}

export async function fetchManualProviderModels({
  baseUrl,
  apiKey,
  authMode = apiKey ? 'api-key' : 'none',
  signal,
  fetchImpl = fetch,
}: ManualProviderModelsOptions): Promise<Result<CompanionModelCatalogEntry[]>> {
  let url: string;
  const redactor = new SecretRedactor();
  try {
    url = `${manualBaseUrl(baseUrl, authMode)}/models`;
    if (authMode === 'api-key' && !apiKey) return failure('not-ready');
    if (authMode === 'none' && apiKey) return failure('invalid-input');
    if (apiKey) redactor.add(apiKey);
  } catch {
    return failure('invalid-input');
  }

  const deadline = AbortSignal.timeout(catalogTimeoutMs);
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    requestSignal.throwIfAborted();
    const response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'manual',
      signal: requestSignal,
      ...(apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : {}),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) return failure('auth-failed');
      if (response.status === 429) return failure('rate-limited');
      return failure('unavailable');
    }
    const payload = await readCatalog(response.body);
    requestSignal.throwIfAborted();
    return { ok: true, value: catalogModels(payload, redactor) };
  } catch (error) {
    if (signal?.aborted) return failure('cancelled');
    if (deadline.aborted) return failure('timeout');
    return failure(error instanceof KernelFault ? error.error.code : 'network');
  }
}
