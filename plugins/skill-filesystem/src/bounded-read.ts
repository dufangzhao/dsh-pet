/**
 * Bounded, link-free reads inside one resolved skill directory.
 *
 * Every path segment is checked with `lstat` before the final file is opened
 * once, and the opened handle must still be that same entry: bytes only ever
 * come from the handle, so a path swapped between the check and the open is
 * rejected instead of read. Pages stop at a byte and JSON budget instead of
 * loading the whole file.
 */

import { lstat, open, realpath } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';
import path from 'node:path';
import { isPathInside, isSamePath } from './paths.js';

/**
 * Serialized size of one skill-text result, which is also the raw byte ceiling
 * of a page. The host rejects JSON over 64 KiB (`JSON_MAX_BYTES`), and escaping
 * (`"` -> `\"`, control -> `\u0001`) can grow text sixfold, so a page is
 * measured after encoding rather than by its bytes alone.
 */
export const SKILL_READ_CHUNK_MAX_BYTES = 48 * 1024;

/** Room for a partial code point on both ends of a bounded window (4 + 3 bytes). */
const UTF8_ALIGNMENT_SLACK = 6;

/** Strict and BOM-preserving: a page that starts at U+FEFF must keep it. */
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export type BoundedReadCode =
  'missing' | 'link' | 'not-file' | 'too-large' | 'escape' | 'replaced' | 'utf8' | 'read';

export interface BoundedReadLimits {
  /** Whole-file ceiling; larger files are rejected instead of truncated. */
  readonly maxFileBytes: number;
  /** Raw bytes read at once, never split inside a UTF-8 code point. */
  readonly maxBytes: number;
  /** UTF-8 byte offset to continue from; mid-code-point offsets move forward. */
  readonly offset?: number;
}

/** One page of text plus the offset a truncated read continues from. */
export interface Utf8Page {
  readonly text: string;
  readonly truncated: boolean;
  readonly nextOffset?: number;
}

export interface BoundedFileChunk extends Utf8Page {
  readonly size: number;
  /** The aligned chunk `text` was cut from; the whole file when it fits. */
  readonly bytes: Buffer;
}

export interface BoundedReadFailure {
  readonly ok: false;
  readonly code: BoundedReadCode;
  readonly size?: number;
  readonly message?: string;
}

export type BoundedReadResult = ({ readonly ok: true } & BoundedFileChunk) | BoundedReadFailure;

interface Utf8Cut {
  readonly bytes: Buffer;
  readonly text: string;
  /** Absolute byte offset where `text` starts, aligned to a code point. */
  readonly start: number;
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function isMissing(error: unknown): boolean {
  const code = errorCode(error);
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function readFailure(error: unknown): BoundedReadFailure {
  if (isMissing(error)) return { ok: false, code: 'missing' };
  if (errorCode(error) === 'ELOOP') return { ok: false, code: 'link' };
  const message = error instanceof Error ? error.message.slice(0, 512) : 'file could not be read';
  return { ok: false, code: 'read', message };
}

/** Bytes one serialized `skill_read` result occupies on the wire. */
function serializedBytes(text: string, truncated: boolean, nextOffset: number | undefined): number {
  return Buffer.byteLength(JSON.stringify({ ok: true, text, truncated, nextOffset }), 'utf8');
}

function codePointWidth(lead: number): number {
  if (lead < 0x80) return 1;
  if (lead >= 0xf0) return 4;
  if (lead >= 0xe0) return 3;
  return 2;
}

function isContinuation(byte: number): boolean {
  return byte >= 0x80 && byte < 0xc0;
}

/**
 * Validates and skips past a mid-code-point start, then cuts one UTF-8 chunk
 * out of `raw`, which begins at `offset - lookback`.
 *
 * `lookback` holds up to three bytes before `offset`. A continuation byte at
 * `offset` is accepted only when those preceding bytes begin a valid, complete
 * code point that spans `offset`; stray continuation bytes or a code point
 * truncated at EOF fail decoding instead of being skipped. A code point split
 * by the `maxBytes` cut is completed by the next chunk; one split by the end of
 * the file reaches the decoder and fails.
 */
function cutUtf8(raw: Buffer, lookback: number, offset: number, maxBytes: number): Utf8Cut {
  let startIdx = lookback;
  if (startIdx < raw.length && isContinuation(raw[startIdx] ?? 0)) {
    if (lookback === 0) throw new TypeError('invalid utf-8 continuation at start');
    let leadIdx = lookback - 1;
    while (leadIdx > 0 && isContinuation(raw[leadIdx] ?? 0)) leadIdx -= 1;
    const lead = raw[leadIdx] ?? 0;
    if (isContinuation(lead)) throw new TypeError('invalid utf-8 continuation run');
    const width = codePointWidth(lead);
    if (leadIdx + width <= lookback || leadIdx + width > raw.length) {
      throw new TypeError('invalid or truncated utf-8 sequence at offset');
    }
    UTF8.decode(raw.subarray(leadIdx, leadIdx + width));
    startIdx = leadIdx + width;
  }

  const budget = Math.max(1, maxBytes);
  const limit = Math.min(raw.length, startIdx + budget);
  let end = limit;
  if (limit > startIdx && limit < raw.length) {
    let cursor = limit;
    while (cursor > startIdx && isContinuation(raw[cursor - 1] ?? 0)) cursor -= 1;
    if (cursor > startIdx && cursor - 1 + codePointWidth(raw[cursor - 1] ?? 0) > limit) {
      end = cursor - 1;
    }
    if (end === startIdx) {
      end = Math.min(raw.length, startIdx + codePointWidth(raw[startIdx] ?? 0));
    }
  }
  const bytes = raw.subarray(startIdx, end);
  return { bytes, text: UTF8.decode(bytes), start: offset - lookback + startIdx };
}

/**
 * Cuts `cut` down until one serialized `skill_read` result fits the transport
 * budget, so heavy escaping shortens the page instead of failing the preflight.
 * Shrinking stops on a code point boundary and always keeps one, which makes
 * `nextOffset` advance past `offset` for every truncated page.
 */
function pageOf(cut: Utf8Cut, size: number): Utf8Page {
  const nextOffsetOf = (text: string): number => cut.start + Buffer.byteLength(text, 'utf8');
  const fits = (text: string): boolean => {
    const nextOffset = nextOffsetOf(text);
    const truncated = nextOffset < size;
    return (
      serializedBytes(text, truncated, truncated ? nextOffset : undefined) <=
      SKILL_READ_CHUNK_MAX_BYTES
    );
  };
  const page = (text: string): Utf8Page => {
    const nextOffset = nextOffsetOf(text);
    return nextOffset < size ? { text, truncated: true, nextOffset } : { text, truncated: false };
  };

  if (fits(cut.text)) return page(cut.text);

  // One code point escapes to at most six bytes, far below the budget the
  // envelope leaves over, so the first one always fits and only the tail moves.
  const points = Array.from(cut.text);
  let low = 1;
  let high = points.length;
  while (low + 1 < high) {
    const middle = (low + high) >> 1;
    if (fits(points.slice(0, middle).join(''))) low = middle;
    else high = middle;
  }
  return page(points.slice(0, low).join(''));
}

/** Slices already-loaded UTF-8 text with the same offset and boundary rules. */
export function sliceUtf8Text(
  text: string,
  offset: number,
  maxBytes = SKILL_READ_CHUNK_MAX_BYTES,
): Utf8Page {
  const bytes = Buffer.from(text, 'utf8');
  const safeOffset = Math.max(0, offset);
  if (safeOffset >= bytes.length) return { text: '', truncated: false };
  const lookback = Math.min(3, safeOffset);
  const readStart = safeOffset - lookback;
  return pageOf(cutUtf8(bytes.subarray(readStart), lookback, safeOffset, maxBytes), bytes.length);
}

async function readBytes(handle: FileHandle, length: number, position: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let total = 0;
  while (total < length) {
    const { bytesRead } = await handle.read(buffer, total, length - total, position + total);
    if (bytesRead === 0) break;
    total += bytesRead;
  }
  return buffer.subarray(0, total);
}

/**
 * Reads one file below `root` after checking every segment. Each segment must be
 * a real entry whose resolved parent is the previous directory: a junction whose
 * target sits outside that chain is rejected even on Windows versions where
 * `lstat` reports it as a plain directory. The handle is the only read source,
 * must be the entry `lstat` inspected, and is closed before returning.
 */
export async function readFileWithin(
  root: string,
  segments: readonly string[],
  limits: BoundedReadLimits,
): Promise<BoundedReadResult> {
  if (segments.length === 0) return { ok: false, code: 'missing' };

  let current = root;
  let info: BigIntStats | undefined;
  for (let index = 0; index < segments.length; index += 1) {
    const parent = current;
    const next = path.join(parent, segments[index] ?? '');
    if (!isPathInside(root, next)) return { ok: false, code: 'escape' };
    try {
      info = await lstat(next, { bigint: true });
    } catch (error) {
      return readFailure(error);
    }
    if (info.isSymbolicLink()) return { ok: false, code: 'link' };
    const last = index === segments.length - 1;
    if (!last && !info.isDirectory()) return { ok: false, code: 'missing' };
    if (last && !info.isFile()) return { ok: false, code: 'not-file' };

    let resolved: string;
    try {
      resolved = await realpath(next);
    } catch (error) {
      return readFailure(error);
    }
    if (!isPathInside(root, resolved)) return { ok: false, code: 'escape' };
    if (!isSamePath(path.dirname(resolved), parent)) return { ok: false, code: 'link' };
    current = resolved;
  }
  if (info === undefined) return { ok: false, code: 'missing' };
  const checked = info;
  const maxFileBytes = BigInt(limits.maxFileBytes);
  if (checked.size > maxFileBytes) {
    return { ok: false, code: 'too-large', size: Number(checked.size) };
  }

  const offset = Math.max(0, limits.offset ?? 0);
  let handle: FileHandle | undefined;
  let size: number;
  let lookback = 0;
  let raw: Buffer = Buffer.alloc(0);
  try {
    handle = await open(current, 'r');
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile()) return { ok: false, code: 'not-file' };
    // The path can be replaced between `lstat` and `open`; reading a different
    // inode would serve a file that never passed the segment checks.
    if (opened.dev !== checked.dev || opened.ino !== checked.ino) {
      return { ok: false, code: 'replaced' };
    }
    if (opened.size > maxFileBytes) {
      return { ok: false, code: 'too-large', size: Number(opened.size) };
    }
    size = Number(opened.size);
    if (offset < size) {
      lookback = Math.min(3, offset);
      const readStart = offset - lookback;
      const requestedAfterOffset = Math.min(limits.maxBytes + UTF8_ALIGNMENT_SLACK, size - offset);
      const requestedTotal = lookback + requestedAfterOffset;
      raw = await readBytes(handle, requestedTotal, readStart);
      if (raw.length < requestedTotal) {
        // File shrank before `readBytes` finished; cap `size` to the observed
        // EOF so `pageOf` never returns `truncated: true` with a stalled cursor.
        // When `readBytes` hits EOF at `readStart`, re-stat to report the true
        // smaller size while still capping at `readStart` if the file regrew.
        if (raw.length === 0 && readStart > 0) {
          const currentStat = await handle.stat({ bigint: true });
          size = currentStat.size < BigInt(readStart) ? Number(currentStat.size) : readStart;
        } else {
          size = readStart + raw.length;
        }
      }
    }
  } catch (error) {
    return readFailure(error);
  } finally {
    // Closing only releases the handle; it must not replace a read result.
    await handle?.close().catch(() => undefined);
  }

  if (offset >= size || raw.length <= lookback) {
    return { ok: true, size, bytes: Buffer.alloc(0), text: '', truncated: false };
  }

  let cut: Utf8Cut;
  try {
    cut = cutUtf8(raw, lookback, offset, limits.maxBytes);
  } catch (_error) {
    return { ok: false, code: 'utf8' };
  }
  return { ok: true, size, bytes: cut.bytes, ...pageOf(cut, size) };
}
