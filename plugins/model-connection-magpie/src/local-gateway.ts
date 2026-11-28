import { type CompanionMagpieModel } from '@pet/contracts';
import {
  catalogText,
  MAGPIE_LOCAL_CLIENT_ID,
  noCatalog,
  readMagpieJsonFile,
  readyCatalog,
  type MagpieCatalogFeed,
} from './catalog.js';

const source = 'local-gateway';
const defaultPort = 3425;
const catalogLimit = 512 * 1024;

function object(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

async function readResponse(response: Response, limit: number): Promise<unknown> {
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
      if (size > limit) return null;
      chunks.push(next.value);
    }
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)),
    );
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** The desktop supplies the Magpie settings path. Only its port can affect these requests. */
export async function readMagpieLocalGateway(settingsPath?: string): Promise<MagpieCatalogFeed> {
  if (!settingsPath) return noCatalog('unlinked', source);
  let port: unknown = defaultPort;
  try {
    const settings = await readMagpieJsonFile(settingsPath);
    if (settings !== undefined) {
      const config = object(settings);
      if (!config) return noCatalog('invalid', source);
      if (Object.hasOwn(config, 'port')) port = config['port'];
    }
  } catch {
    return noCatalog('invalid', source);
  }
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535)
    return noCatalog('invalid', source);

  const origin = new URL(`http://127.0.0.1:${port}`).origin;
  const options = { signal: AbortSignal.timeout(2_000), redirect: 'manual' } as const;
  let hello: Response;
  try {
    hello = await fetch(`${origin}/api/hello`, options);
  } catch {
    return noCatalog('unlinked', source);
  }
  try {
    const identity = object(await readResponse(hello, 4096));
    if (identity?.['name'] !== 'magpie' || !catalogText(identity['version'], 128))
      return noCatalog('invalid', source);
    const baseUrl = `${origin}/v1`;
    const response = await fetch(`${baseUrl}/models`, {
      ...options,
      headers: { Authorization: `Bearer ${MAGPIE_LOCAL_CLIENT_ID}` },
    });
    const rows = object(await readResponse(response, catalogLimit))?.['data'];
    if (!Array.isArray(rows)) return noCatalog('invalid', source);

    const models: CompanionMagpieModel[] = [];
    const ids = new Set<string>();
    for (const entry of rows as unknown[]) {
      const row = object(entry);
      if (!row) return noCatalog('invalid', source);
      const { id, kind } = row;
      // The default catalog is for chat. Ignore explicitly marked non-text entries.
      if (kind !== undefined && kind !== 'chat' && kind !== 'text') continue;
      if (!catalogText(id, 128) || ids.has(id)) return noCatalog('invalid', source);
      const label = catalogText(row['display_name'], 160) ? row['display_name'] : id;
      ids.add(id);
      models.push({ id, label });
    }
    return readyCatalog(baseUrl, models, source);
  } catch {
    return noCatalog('invalid', source);
  }
}
