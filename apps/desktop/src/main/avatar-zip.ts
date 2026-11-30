import { crc32, inflateRawSync } from 'node:zlib';
import { isAvatarRelativePath } from '@pet/contracts';

export const AVATAR_FILE_LIMIT = 2 * 1024 * 1024;
export const AVATAR_RIG_FILE_LIMIT = 8 * 1024 * 1024;
export const AVATAR_PACK_LIMIT = 16 * 1024 * 1024;
export const AVATAR_ZIP_LIMIT = AVATAR_PACK_LIMIT + AVATAR_FILE_LIMIT;
export const AVATAR_ENTRY_LIMIT = 1024;

export function avatarFileLimit(relative: string): number {
  return relative.endsWith('.obone') || relative.endsWith('.obonb')
    ? AVATAR_RIG_FILE_LIMIT
    : AVATAR_FILE_LIMIT;
}

const ZIP_END = 0x06054b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_LOCAL = 0x04034b50;
const ALLOWED_FLAGS = 0x080e; // UTF-8, data descriptor and DEFLATE level.

export class InvalidAvatarPack extends Error {}

interface ZipFile {
  name: string;
  size: number;
  compressedSize: number;
  offset: number;
  checksum: number;
  method: number;
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new InvalidAvatarPack('ZIP 结构、文件名或体积不符合要求');
}

/** Read regular files from a single-volume ZIP32 archive, with a hard output limit. */
export function* avatarZipFiles(archive: Buffer): Generator<{ name: string; bytes: Buffer }> {
  check(archive.length >= 22 && archive.length <= AVATAR_ZIP_LIMIT);
  let end = archive.length - 22;
  const earliest = Math.max(0, end - 0xffff);
  for (; end >= earliest; end -= 1) {
    if (
      archive.readUInt32LE(end) === ZIP_END &&
      end + 22 + archive.readUInt16LE(end + 20) === archive.length
    )
      break;
  }
  check(end >= earliest && archive.readUInt32LE(end + 4) === 0);
  const entries = archive.readUInt16LE(end + 10);
  const central = archive.readUInt32LE(end + 16);
  check(
    entries > 0 &&
      entries <= AVATAR_ENTRY_LIMIT &&
      entries === archive.readUInt16LE(end + 8) &&
      central + archive.readUInt32LE(end + 12) === end,
  );

  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const files: ZipFile[] = [];
  const paths = new Set<string>();
  let total = 0;
  let cursor = central;
  for (let index = 0; index < entries; index += 1) {
    check(cursor + 46 <= end && archive.readUInt32LE(cursor) === ZIP_CENTRAL);
    const nameLength = archive.readUInt16LE(cursor + 28);
    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLength;
    const next = nameEnd + archive.readUInt16LE(cursor + 30) + archive.readUInt16LE(cursor + 32);
    check(next <= end && archive.readUInt16LE(cursor + 34) === 0);
    const flags = archive.readUInt16LE(cursor + 8);
    const method = archive.readUInt16LE(cursor + 10);
    const size = archive.readUInt32LE(cursor + 24);
    const compressedSize = archive.readUInt32LE(cursor + 20);
    const checksum = archive.readUInt32LE(cursor + 16);
    const offset = archive.readUInt32LE(cursor + 42);
    const attributes = archive.readUInt32LE(cursor + 38);
    const unixType = (attributes >>> 16) & 0xf000;
    const rawName = archive.subarray(nameStart, nameEnd);
    let name: string;
    try {
      name = decoder.decode(rawName);
    } catch {
      throw new InvalidAvatarPack('ZIP 文件名必须使用 UTF-8');
    }
    const directory = name.endsWith('/');
    if (directory) name = name.slice(0, -1);
    const key = name.toLowerCase();
    total += size;
    check(
      isAvatarRelativePath(name) &&
        !paths.has(key) &&
        (flags & ~ALLOWED_FLAGS) === 0 &&
        (method === 0 || method === 8) &&
        size <= avatarFileLimit(name) &&
        total <= AVATAR_PACK_LIMIT &&
        (attributes & 0x400) === 0 && // Windows reparse point
        (unixType === 0 || unixType === (directory ? 0x4000 : 0x8000)),
    );
    paths.add(key);
    check(
      offset + 30 <= central &&
        archive.readUInt32LE(offset) === ZIP_LOCAL &&
        archive.readUInt16LE(offset + 6) === flags &&
        archive.readUInt16LE(offset + 8) === method &&
        archive.readUInt16LE(offset + 26) === nameLength,
    );
    const start = offset + 30 + nameLength + archive.readUInt16LE(offset + 28);
    check(
      start + compressedSize <= central &&
        archive.subarray(offset + 30, offset + 30 + nameLength).equals(rawName),
    );
    if ((flags & 8) === 0) {
      check(
        archive.readUInt32LE(offset + 14) === checksum &&
          archive.readUInt32LE(offset + 18) === compressedSize &&
          archive.readUInt32LE(offset + 22) === size,
      );
    }
    if (directory) check(size === 0);
    else files.push({ name, size, compressedSize, offset: start, checksum, method });
    cursor = next;
  }
  check(cursor === end);

  for (const file of files) {
    const compressed = archive.subarray(file.offset, file.offset + file.compressedSize);
    let bytes: Buffer;
    try {
      bytes =
        file.method === 0
          ? compressed
          : inflateRawSync(compressed, {
              maxOutputLength: Math.max(1, file.size),
            });
    } catch {
      throw new InvalidAvatarPack('ZIP 文件解压失败或超出声明体积');
    }
    check(bytes.length === file.size && crc32(bytes) === file.checksum);
    yield { name: file.name, bytes };
  }
}
