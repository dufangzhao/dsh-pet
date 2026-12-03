import { createHash } from 'node:crypto';
import { lstat, open } from 'node:fs/promises';
import {
  JSON_MAX_BYTES,
  type CompanionMagpieCatalog,
  type CompanionMagpieModel,
  type CompanionMagpieSource,
  type ModelCapabilitiesMeta,
} from '@pet/contracts';
import { validateModelCapabilitiesMeta } from '@pet/contracts/validation';

export const MAGPIE_LOCAL_CLIENT_ID = 'magpie-dsh-pet';

export interface MagpieCatalogFeed {
  readonly baseUrl: string | null;
  readonly catalog: CompanionMagpieCatalog;
}

export function responseObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function modelCapabilities(row: Record<string, unknown>): ModelCapabilitiesMeta | undefined {
  const contextWindow = row['context_window'];
  const maxOutputTokens = row['max_output_tokens'];
  const supportsImages = row['supports_images'];
  const supportsImageGeneration = row['supports_image_generation'];
  const capabilities = {
    ...(typeof contextWindow === 'number' ? { contextWindow } : {}),
    ...(typeof maxOutputTokens === 'number' ? { maxOutputTokens } : {}),
    ...(typeof supportsImages === 'boolean' ? { supportsImages } : {}),
    ...(typeof supportsImageGeneration === 'boolean' ? { supportsImageGeneration } : {}),
  };
  if (!Object.keys(capabilities).length) return undefined;
  const checked = validateModelCapabilitiesMeta(capabilities);
  return checked.ok ? checked.value : undefined;
}

export function noCatalog(
  status: 'unlinked' | 'empty' | 'invalid',
  source?: CompanionMagpieSource,
): MagpieCatalogFeed {
  return {
    baseUrl: null,
    catalog: { status, revision: null, models: [], ...(source ? { source } : {}) },
  };
}

export function catalogText(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value === value.trim() &&
    ![...value].some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    ) &&
    Buffer.from(value).toString() === value
  );
}

export function readyCatalog(
  baseUrl: string,
  models: readonly CompanionMagpieModel[],
  source?: CompanionMagpieSource,
): MagpieCatalogFeed {
  if (!models.length) return noCatalog('empty', source);
  const provenance = source ? { source } : {};
  const revision = createHash('sha256')
    .update(JSON.stringify({ baseUrl, models, ...provenance }))
    .digest('hex');
  const catalog: CompanionMagpieCatalog = { status: 'ready', revision, models, ...provenance };
  if (Buffer.byteLength(JSON.stringify({ ok: true, value: catalog })) > JSON_MAX_BYTES)
    return noCatalog('invalid', source);
  return { baseUrl, catalog };
}

/** Reads only the host-selected Magpie file and bounds the read even if it grows. */
export async function readMagpieJsonFile(filePath: string): Promise<unknown> {
  try {
    if (!(await lstat(filePath)).isFile()) throw new Error('invalid Magpie file');
    const file = await open(filePath, 'r');
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > JSON_MAX_BYTES) throw new Error('invalid Magpie file');
      const chunks: Buffer[] = [];
      for await (const chunk of file.createReadStream({ end: JSON_MAX_BYTES, autoClose: false }))
        chunks.push(chunk as Buffer);
      const contents = Buffer.concat(chunks);
      if (contents.length > JSON_MAX_BYTES) throw new Error('invalid Magpie file');
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(contents)) as unknown;
    } finally {
      await file.close();
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}
