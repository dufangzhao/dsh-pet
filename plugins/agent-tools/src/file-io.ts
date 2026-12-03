import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fdatasync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFile,
  type BigIntStats,
} from 'node:fs';
import { link, lstat, open, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AgentToolExecutionContext } from '@pet/companion-runtime';
import { KernelFault } from '@pet/host-kernel';
import { checkEffect } from './tool-helpers.js';
import { inside, recheckPath, type CheckedPath } from './workspace-path.js';

const blockBytes = 64 * 1024;
const writeBytes = promisify(writeFile);
const syncData = promisify(fdatasync);

function sameFile(first: BigIntStats, next: BigIntStats): boolean {
  return first.dev === next.dev && first.ino === next.ino;
}

function sameRevision(first: BigIntStats, next: BigIntStats): boolean {
  return (
    sameFile(first, next) &&
    first.mtimeNs === next.mtimeNs &&
    first.ctimeNs === next.ctimeNs &&
    first.size === next.size
  );
}

export async function openFile(
  checked: CheckedPath,
): Promise<{ file: FileHandle; stat: BigIntStats }> {
  const before = await lstat(checked.target, { bigint: true });
  if (!before.isFile()) throw new KernelFault('invalid-input');
  const file = await open(
    checked.target,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = await file.stat({ bigint: true });
    await recheckPath(checked);
    const after = await lstat(checked.target, { bigint: true });
    if (!stat.isFile() || !after.isFile() || !sameFile(before, stat) || !sameFile(after, stat))
      throw new KernelFault('conflict');
    return { file, stat };
  } catch (error) {
    await file.close();
    throw error;
  }
}

export async function* fileBlocks(
  file: FileHandle,
  signal: AbortSignal,
  limit = Infinity,
): AsyncGenerator<Buffer> {
  let offset = 0;
  while (offset < limit) {
    signal.throwIfAborted();
    const buffer = Buffer.allocUnsafe(Math.min(blockBytes, limit - offset));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
    if (bytesRead === 0) return;
    offset += bytesRead;
    yield buffer.subarray(0, bytesRead);
  }
}

export async function readUpTo(
  file: FileHandle,
  limit: number,
  signal: AbortSignal,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of fileBlocks(file, signal, limit)) chunks.push(chunk);
  return Buffer.concat(chunks);
}

interface DirectoryPin {
  readonly name: string;
  readonly fd: number;
  readonly identity: BigIntStats;
}

interface WriteTarget {
  readonly checked: CheckedPath;
  readonly directories: DirectoryPin[];
  readonly missing: readonly string[];
  readonly prior: BigIntStats | undefined;
}

function entryAt(name: string): BigIntStats | undefined {
  return lstatSync(name, { bigint: true, throwIfNoEntry: false });
}

function pinDirectory(name: string, before: BigIntStats): DirectoryPin {
  const fd = openSync(
    name,
    constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const identity = fstatSync(fd, { bigint: true });
    if (!identity.isDirectory() || !sameFile(before, identity)) throw new KernelFault('conflict');
    return { name, fd, identity };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function verifyDirectories(directories: readonly DirectoryPin[]): void {
  for (const { name, identity } of directories) {
    const entry = entryAt(name);
    if (!entry?.isDirectory() || !sameFile(identity, entry)) throw new KernelFault('conflict');
  }
}

export async function withWriteTarget<T>(
  checked: CheckedPath,
  run: (target: WriteTarget) => Promise<T>,
): Promise<T> {
  const root = path.resolve(checked.root);
  const parent = path.dirname(checked.target);
  if (path.relative(root, checked.target) === '') throw new KernelFault('invalid-input');
  // Writes bind to physical directories. An alias in the requested path cannot move the write.
  if (!inside(root, parent) || path.relative(checked.logical, checked.target) !== '')
    throw new KernelFault('permission-denied');
  const names = [parent];
  for (let name = parent; path.dirname(name) !== name;) {
    name = path.dirname(name);
    names.push(name);
  }
  names.reverse();

  const directories: DirectoryPin[] = [];
  try {
    for (const name of names) {
      const before = entryAt(name);
      if (!before) {
        if (path.relative(root, name) === '' || !inside(root, name))
          throw new KernelFault('conflict');
        break;
      }
      if (before.isSymbolicLink()) throw new KernelFault('permission-denied');
      if (!before.isDirectory()) throw new KernelFault('invalid-input');
      directories.push(pinDirectory(name, before));
    }
    const missing = names.slice(directories.length);
    const prior = missing.length ? undefined : entryAt(checked.target);
    if (prior?.isSymbolicLink()) throw new KernelFault('permission-denied');
    if (prior && !prior.isFile()) throw new KernelFault('invalid-input');
    verifyDirectories(directories);
    return await run({ checked, directories, missing, prior });
  } finally {
    for (const { fd } of directories.reverse()) closeSync(fd);
  }
}

export async function readWriteTarget(
  { checked, prior, directories }: WriteTarget,
  limit: number,
  signal: AbortSignal,
): Promise<Buffer> {
  const { file, stat } = await openFile(checked);
  try {
    verifyDirectories(directories);
    if (!prior || !sameRevision(prior, stat)) throw new KernelFault('conflict');
    return await readUpTo(file, limit, signal);
  } finally {
    await file.close();
  }
}

function verifyOwned(name: string, identity: BigIntStats): void {
  const current = entryAt(name);
  if (!current?.isFile() || !sameFile(identity, current)) throw new KernelFault('conflict');
}

/** Stage beside the destination and publish only after rechecking the write grant. */
export async function writeAtomic(
  { checked, directories, missing, prior }: WriteTarget,
  bytes: Uint8Array,
  context: AgentToolExecutionContext,
): Promise<void> {
  for (const name of missing) {
    verifyDirectories(directories);
    checkEffect(context);
    mkdirSync(name);
    const created = entryAt(name);
    if (!created?.isDirectory()) throw new KernelFault('conflict');
    directories.push(pinDirectory(name, created));
    verifyDirectories(directories);
  }

  const target = checked.target;
  const staging = path.join(path.dirname(target), '.agent-write-' + randomUUID() + '.tmp');
  verifyDirectories(directories);
  checkEffect(context);
  const fd = openSync(staging, 'wx', prior ? Number(prior.mode & 0o777n) : 0o600);
  let identity: BigIntStats | undefined;
  let moved = false;

  try {
    try {
      identity = fstatSync(fd, { bigint: true });
      verifyDirectories(directories);
      verifyOwned(staging, identity);
      checkEffect(context);
      await writeBytes(fd, bytes);
      await syncData(fd);
    } finally {
      closeSync(fd);
    }

    // Read-only handles retain directory identity, but allow renames on NTFS and POSIX.
    // Node's pathname-based operations leave a cross-process race after these checks.
    verifyDirectories(directories);
    verifyOwned(staging, identity);
    const current = entryAt(target);
    if (prior ? !current?.isFile() || !sameRevision(prior, current) : current !== undefined)
      throw new KernelFault('conflict');

    checkEffect(context);
    if (prior) {
      renameSync(staging, target);
      moved = true;
    } else {
      // The kernel rejects an occupied destination, even after the absence check above.
      await link(staging, target);
    }
    verifyDirectories(directories);
    verifyOwned(target, identity);
  } finally {
    if (identity && !moved) {
      verifyDirectories(directories);
      if (entryAt(staging)) {
        verifyOwned(staging, identity);
        unlinkSync(staging);
      }
    }
  }
}
