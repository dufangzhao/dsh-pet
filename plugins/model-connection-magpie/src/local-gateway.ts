import {
  COMPANION_MAGPIE_CONNECTOR_ID,
  type CompanionImageCatalog,
  type CompanionMagpieModel,
} from '@pet/contracts';
import { parseResponsesConnectionSettings } from '@pet/companion-runtime';
import { KernelFault, SecretRedactor } from '@pet/host-kernel';
import {
  catalogText,
  MAGPIE_LOCAL_CLIENT_ID,
  modelCapabilities,
  noCatalog,
  readMagpieJsonFile,
  readyCatalog,
  responseObject,
  type MagpieCatalogFeed,
} from './catalog.js';

const source = 'local-gateway';
const defaultPort = 3425;
const catalogLimit = 512 * 1024;

export interface MagpieGatewayOptions {
  readonly settingsPath?: string;
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly fetchImpl?: typeof fetch;
}

type Discovery =
  { status: 'unlinked' | 'invalid' } | { status: 'ready'; baseUrl: string; rows: unknown[] };

export async function readMagpieResponse(response: Response, limit: number): Promise<unknown> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader();
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > limit) throw new KernelFault('quota-exceeded');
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

async function gatewayBaseUrl({
  baseUrl,
  settingsPath,
}: MagpieGatewayOptions): Promise<string | null> {
  if (baseUrl !== undefined) {
    if (!/^https?:\/\/[^/?#@]+(?:\/[^?#]*)?$/u.test(baseUrl) || /[\s\\]/u.test(baseUrl))
      throw new KernelFault('invalid-input');
    return parseResponsesConnectionSettings({ baseUrl, model: '', authMode: 'gateway-key' })
      .baseUrl;
  }
  if (!settingsPath) return null;
  const settings = await readMagpieJsonFile(settingsPath);
  const config = responseObject(settings);
  if (settings !== undefined && !config) throw new KernelFault('invalid-input');
  const port = config && Object.hasOwn(config, 'port') ? config['port'] : defaultPort;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new KernelFault('invalid-input');
  return `http://127.0.0.1:${port}/v1`;
}

export function magpieAuthorization(baseUrl: string, apiKey?: string): Record<string, string> {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseUrl).hostname);
  const key = apiKey ?? (local ? MAGPIE_LOCAL_CLIENT_ID : undefined);
  return key ? { Authorization: `Bearer ${key}` } : {};
}

async function discover(
  options: MagpieGatewayOptions,
  signal?: AbortSignal,
  query?: 'kind=image',
): Promise<Discovery> {
  let baseUrl: string | null;
  try {
    baseUrl = await gatewayBaseUrl(options);
  } catch {
    return { status: 'invalid' };
  }
  if (!baseUrl || signal?.aborted) return { status: 'unlinked' };

  const fetchImpl = options.fetchImpl ?? fetch;
  const deadline = AbortSignal.timeout(2_000);
  const request = {
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    redirect: 'manual',
  } as const;
  const { origin } = new URL(baseUrl);
  let hello: Response;
  try {
    hello = await fetchImpl(`${origin}/api/hello`, request);
  } catch {
    return { status: 'unlinked' };
  }
  try {
    const identity = responseObject(await readMagpieResponse(hello, 4096));
    if (identity?.['name'] !== 'magpie' || !catalogText(identity['version'], 128))
      return { status: 'invalid' };
    request.signal.throwIfAborted();
    const fetchModels = (suffix: string) =>
      fetchImpl(`${baseUrl}/models${suffix}`, {
        ...request,
        headers: magpieAuthorization(baseUrl, options.apiKey),
      });
    const response = await fetchModels(query ? `?${query}` : '');
    let rows = responseObject(await readMagpieResponse(response, catalogLimit))?.['data'];
    // Earlier gateways can lack the filter or return their default chat catalog.
    if (
      query &&
      (response.status === 404 ||
        (Array.isArray(rows) &&
          rows.every((entry) => {
            const row = responseObject(entry);
            return row !== null && !generatesImages(row);
          })))
    ) {
      request.signal.throwIfAborted();
      rows = responseObject(await readMagpieResponse(await fetchModels(''), catalogLimit))?.[
        'data'
      ];
    }
    request.signal.throwIfAborted();
    return Array.isArray(rows) ? { status: 'ready', baseUrl, rows } : { status: 'invalid' };
  } catch {
    return { status: 'invalid' };
  }
}

/** The desktop supplies the Magpie settings path. Only its port can affect these requests. */
export async function readMagpieLocalGateway(settingsPath?: string): Promise<MagpieCatalogFeed> {
  const feed = await discover(settingsPath === undefined ? {} : { settingsPath });
  if (feed.status !== 'ready') return noCatalog(feed.status, source);
  const models: CompanionMagpieModel[] = [];
  const ids = new Set<string>();
  for (const entry of feed.rows) {
    const row = responseObject(entry);
    if (!row) return noCatalog('invalid', source);
    const { id, kind } = row;
    // The default catalog is for chat. Ignore explicitly marked non-text entries.
    if (kind !== undefined && kind !== 'chat' && kind !== 'text') continue;
    if (!catalogText(id, 128) || ids.has(id)) return noCatalog('invalid', source);
    const label = catalogText(row['display_name'], 160) ? row['display_name'] : id;
    const capabilities = modelCapabilities(row);
    ids.add(id);
    models.push({ id, label, ...(capabilities ? { capabilities } : {}) });
  }
  return readyCatalog(feed.baseUrl, models, source);
}

interface MagpieImageFeed {
  readonly baseUrl: string | null;
  readonly catalog: CompanionImageCatalog;
}

function noImageCatalog(status: 'invalid' | 'unlinked' | 'empty'): MagpieImageFeed {
  return {
    baseUrl: null,
    catalog: { status, connectorId: null, models: [], defaultModelId: null },
  };
}

function generatesImages(row: Record<string, unknown>): boolean {
  const tags = row['tags'];
  const endpoints = row['supported_endpoint_types'];
  const outputs = row['output_modalities'];
  const nestedOutputs = responseObject(row['modalities'])?.['output'];
  return (
    row['kind'] === 'image' ||
    row['supports_image_generation'] === true ||
    (Array.isArray(tags) &&
      (tags.includes('image-generation') || tags.includes('image_generation'))) ||
    (Array.isArray(endpoints) && endpoints.includes('image-generation')) ||
    (Array.isArray(outputs) && outputs.includes('image')) ||
    (Array.isArray(nestedOutputs) && nestedOutputs.includes('image'))
  );
}

export async function readMagpieImageFeed(
  options: MagpieGatewayOptions,
  signal?: AbortSignal,
): Promise<MagpieImageFeed> {
  const feed = await discover(options, signal, 'kind=image');
  if (feed.status !== 'ready') return noImageCatalog(feed.status);
  const models: { id: string; label: string }[] = [];
  const ids = new Set<string>();
  const redactor = new SecretRedactor();
  if (options.apiKey) {
    try {
      redactor.add(options.apiKey);
    } catch {
      return noImageCatalog('invalid');
    }
  }
  for (const entry of feed.rows) {
    const row = responseObject(entry);
    if (!row) return noImageCatalog('invalid');
    if (!generatesImages(row)) continue;
    const id = row['id'];
    if (!catalogText(id, 256) || ids.has(id) || models.length === 64)
      return noImageCatalog('invalid');
    const label =
      [row['magpie_label'], row['display_name']].find((text) => catalogText(text, 256)) ?? id;
    if (redactor.contains(id) || redactor.contains(label)) return noImageCatalog('invalid');
    ids.add(id);
    models.push({ id, label });
  }
  const first = models[0];
  if (!first) return noImageCatalog('empty');
  return {
    baseUrl: feed.baseUrl,
    catalog: {
      status: 'ready',
      connectorId: COMPANION_MAGPIE_CONNECTOR_ID,
      models,
      defaultModelId: first.id,
    },
  };
}

export async function readMagpieImageCatalog(
  settingsPath?: string,
  signal?: AbortSignal,
): Promise<CompanionImageCatalog> {
  const { catalog } = await readMagpieImageFeed(
    settingsPath === undefined ? {} : { settingsPath },
    signal,
  );
  return catalog;
}
