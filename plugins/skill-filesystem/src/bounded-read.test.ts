import { mkdtempSync, realpathSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import type { BigIntStats, StatOptions } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as FsPromises from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { readFileWithin } from './bounded-read.js';

/** Fault-injection hooks for `lstat`/`open` races in `readFileWithin`. */
const fault = vi.hoisted(() => ({
  replacement: '',
  handle: undefined as FileHandle | undefined,
  readCalls: 0,
  closeCalls: 0,
  lstatIno: undefined as bigint | undefined,
  openedIno: undefined as bigint | undefined,
  shrinkAfterStat: undefined as { path: string; size: number } | undefined,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return {
    ...actual,
    async lstat(file: string, options?: StatOptions) {
      const stats = await actual.lstat(file, options as { bigint: true });
      if (fault.lstatIno !== undefined && file.endsWith('bigint-ino.md')) {
        if (!options?.bigint) throw new Error('expected bigint lstat');
        return Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, {
          ino: fault.lstatIno,
        }) as BigIntStats;
      }
      return stats;
    },
    async open(file: string, flags: string) {
      if (fault.replacement.length > 0 && file.endsWith('checked.md')) {
        const handle = await actual.open(fault.replacement, 'r');
        fault.handle = handle;
        const originalRead = handle.read.bind(handle);
        const originalClose = handle.close.bind(handle);
        handle.read = ((...args: Parameters<FileHandle['read']>) => {
          fault.readCalls += 1;
          return originalRead(...args);
        }) as FileHandle['read'];
        handle.close = (() => {
          fault.closeCalls += 1;
          return originalClose();
        }) as FileHandle['close'];
        return handle;
      }
      const handle = await actual.open(file, flags);
      if (fault.openedIno !== undefined && file.endsWith('bigint-ino.md')) {
        fault.handle = handle;
        const originalStat = handle.stat.bind(handle);
        const originalRead = handle.read.bind(handle);
        const originalClose = handle.close.bind(handle);
        handle.stat = (async (options?: StatOptions) => {
          const stats = await originalStat(options as { bigint: true });
          if (!options?.bigint) throw new Error('expected bigint handle.stat');
          return Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, {
            ino: fault.openedIno,
          }) as BigIntStats;
        }) as FileHandle['stat'];
        handle.read = ((...args: Parameters<FileHandle['read']>) => {
          fault.readCalls += 1;
          return originalRead(...args);
        }) as FileHandle['read'];
        handle.close = (() => {
          fault.closeCalls += 1;
          return originalClose();
        }) as FileHandle['close'];
      } else if (fault.shrinkAfterStat !== undefined && file.endsWith('shrinking.md')) {
        const shrink = fault.shrinkAfterStat;
        let shrunkOnce = false;
        const originalStat = handle.stat.bind(handle);
        handle.stat = (async (options?: StatOptions) => {
          const stats = await originalStat(options as { bigint: true });
          if (!shrunkOnce) {
            shrunkOnce = true;
            truncateSync(shrink.path, shrink.size);
          }
          return stats;
        }) as FileHandle['stat'];
      }
      return handle;
    },
  };
});

const temporaryDirectories: string[] = [];

function temporaryDirectory(): string {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'pet-bounded-read-')));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    const directory = temporaryDirectories.pop();
    if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
  }
  fault.replacement = '';
  fault.handle = undefined;
  fault.readCalls = 0;
  fault.closeCalls = 0;
  fault.lstatIno = undefined;
  fault.openedIno = undefined;
  fault.shrinkAfterStat = undefined;
});

describe('readFileWithin', () => {
  it('reads the entry the handle actually refers to', async () => {
    const root = temporaryDirectory();
    writeFileSync(join(root, 'checked.md'), 'inspected');

    const result = await readFileWithin(root, ['checked.md'], {
      maxFileBytes: 1024,
      maxBytes: 1024,
    });
    expect(result).toMatchObject({ ok: true, text: 'inspected', truncated: false });
  });

  it('rejects a file replaced between lstat and open', async () => {
    const root = temporaryDirectory();
    writeFileSync(join(root, 'checked.md'), 'inspected');
    writeFileSync(join(root, 'decoy.md'), 'replacement');

    fault.replacement = join(root, 'decoy.md');
    const result = await readFileWithin(root, ['checked.md'], {
      maxFileBytes: 1024,
      maxBytes: 1024,
    });

    expect(result).toEqual({ ok: false, code: 'replaced' });
    expect(fault.readCalls).toBe(0);
    expect(fault.closeCalls).toBe(1);
    const handle = fault.handle;
    expect(handle).toBeDefined();
    if (handle !== undefined) await expect(handle.stat({ bigint: true })).rejects.toThrow();
  });

  it('compares 64-bit NTFS inodes with bigint precision above MAX_SAFE_INTEGER', async () => {
    const root = temporaryDirectory();
    writeFileSync(join(root, 'bigint-ino.md'), 'checked');

    // Distinct 64-bit values that collapse to the same IEEE-754 double.
    fault.lstatIno = 9_007_199_254_740_992n;
    fault.openedIno = 9_007_199_254_740_993n;
    expect(Number(fault.lstatIno)).toBe(Number(fault.openedIno));

    const result = await readFileWithin(root, ['bigint-ino.md'], {
      maxFileBytes: 1024,
      maxBytes: 1024,
    });

    expect(result).toEqual({ ok: false, code: 'replaced' });
    expect(fault.readCalls).toBe(0);
    expect(fault.closeCalls).toBe(1);
    const handle = fault.handle;
    expect(handle).toBeDefined();
    if (handle !== undefined) await expect(handle.stat({ bigint: true })).rejects.toThrow();
  });

  it('ends cleanly without a stalled cursor when a file shrinks after stat', async () => {
    const root = temporaryDirectory();
    const target = join(root, 'shrinking.md');
    writeFileSync(target, '0123456789abcdefghij');

    fault.shrinkAfterStat = { path: target, size: 5 };
    const pastEof = await readFileWithin(root, ['shrinking.md'], {
      maxFileBytes: 1024,
      maxBytes: 1024,
      offset: 10,
    });
    expect(pastEof).toMatchObject({ ok: true, size: 5, text: '', truncated: false });
    if (pastEof.ok) expect(pastEof.nextOffset).toBeUndefined();

    writeFileSync(target, '0123456789abcdefghij');
    fault.shrinkAfterStat = { path: target, size: 14 };
    const shorterTail = await readFileWithin(root, ['shrinking.md'], {
      maxFileBytes: 1024,
      maxBytes: 1024,
      offset: 10,
    });
    expect(shorterTail).toMatchObject({ ok: true, size: 14, text: 'abcd', truncated: false });
    if (shorterTail.ok) expect(shorterTail.nextOffset).toBeUndefined();
  });

  it('rejects continuation bytes at offset when they belong to invalid or truncated UTF-8', async () => {
    const root = temporaryDirectory();
    writeFileSync(join(root, 'truncated.md'), Buffer.from([0xe4, 0xbd]));
    writeFileSync(join(root, 'stray-mid.md'), Buffer.from([0x61, 0x80]));
    writeFileSync(join(root, 'stray-start.md'), Buffer.from([0x80, 0x61]));
    writeFileSync(join(root, 'valid.md'), '你好');

    await expect(
      readFileWithin(root, ['truncated.md'], { maxFileBytes: 1024, maxBytes: 1024, offset: 1 }),
    ).resolves.toEqual({ ok: false, code: 'utf8' });
    await expect(
      readFileWithin(root, ['stray-mid.md'], { maxFileBytes: 1024, maxBytes: 1024, offset: 1 }),
    ).resolves.toEqual({ ok: false, code: 'utf8' });
    await expect(
      readFileWithin(root, ['stray-start.md'], { maxFileBytes: 1024, maxBytes: 1024, offset: 0 }),
    ).resolves.toEqual({ ok: false, code: 'utf8' });
    await expect(
      readFileWithin(root, ['valid.md'], { maxFileBytes: 1024, maxBytes: 1024, offset: 1 }),
    ).resolves.toMatchObject({ ok: true, text: '好', truncated: false });
  });
});
