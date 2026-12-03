import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  avatarAssetPaths,
  inspectSafeAvatarSvg,
  isAvatarRelativePath,
  type AvatarClipSpec,
  type AvatarPackManifest,
} from '@pet/contracts';
import { validateAvatarPackManifest } from '@pet/contracts/validation';

export const AVATAR_PACK_MANIFEST_FILE = 'avatar.json';

const MAX_ENTRIES = 1024;
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_ASSET_BYTES = 2 * 1024 * 1024;
const MAX_RIG_BYTES = 8 * 1024 * 1024;
const MAX_ERRORS = 24;
const MAX_WARNINGS = 8;
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
const IMAGE_EXTENSIONS = new Set(['.png', '.webp', '.svg']);
const RIG_EXTENSIONS = new Set(['.obone', '.obonb']);

export interface AvatarPackValidation {
  readonly valid: boolean;
  readonly avatarId?: string;
  readonly renderer?: string;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  readonly fileCount: number;
  readonly totalBytes: number;
}

interface CollectedFile {
  readonly relativePath: string;
  readonly size: number;
  readonly dev: bigint;
  readonly ino: bigint;
}

interface ImageSize {
  readonly width: number;
  readonly height: number;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function extensionOf(relativePath: string): string {
  const name = relativePath.slice(relativePath.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot).toLowerCase();
}

function pngSize(bytes: Buffer): ImageSize | undefined {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return undefined;
  if (bytes.readUInt32BE(8) !== 13 || bytes.toString('latin1', 12, 16) !== 'IHDR') return undefined;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : undefined;
}

function webpSize(bytes: Buffer): ImageSize | undefined {
  if (
    bytes.length < 20 ||
    bytes.toString('latin1', 0, 4) !== 'RIFF' ||
    bytes.toString('latin1', 8, 12) !== 'WEBP'
  )
    return undefined;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const tag = bytes.toString('latin1', offset, offset + 4);
    const length = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = start + length;
    if (end > bytes.length) return undefined;
    if (tag === 'VP8X' && length >= 10)
      return {
        width: bytes.readUIntLE(start + 4, 3) + 1,
        height: bytes.readUIntLE(start + 7, 3) + 1,
      };
    if (tag === 'VP8L' && length >= 5 && bytes[start] === 0x2f) {
      const bits = bytes.readUInt32LE(start + 1);
      if (bits >>> 29 !== 0) return undefined;
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (tag === 'VP8 ' && length >= 10 && bytes.readUIntBE(start + 3, 3) === 0x9d012a)
      return {
        width: bytes.readUInt16LE(start + 6) & 0x3fff,
        height: bytes.readUInt16LE(start + 8) & 0x3fff,
      };
    offset = end + (length % 2);
  }
  return undefined;
}

function manifestClips(
  manifest: AvatarPackManifest,
): readonly { readonly label: string; readonly clip: AvatarClipSpec }[] {
  const clips: { label: string; clip: AvatarClipSpec }[] = [];
  for (const [key, clip] of Object.entries(manifest.states))
    if (clip) clips.push({ label: `states.${key}`, clip });
  for (const [key, clip] of Object.entries(manifest.expressions))
    if (clip) clips.push({ label: `expressions.${key}`, clip });
  for (const [key, action] of Object.entries(manifest.actions))
    if (action.clip) clips.push({ label: `actions.${key}.clip`, clip: action.clip });
  return clips;
}

/**
 * Read through the open handle so a replacement between the tree walk and the read
 * cannot swap in another file, and so a large file is rejected before allocation.
 */
async function readBounded(
  directory: string,
  file: CollectedFile,
  limit: number,
  signal: AbortSignal | undefined,
): Promise<Buffer> {
  const handle = await open(
    path.join(directory, file.relativePath),
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile() || info.nlink !== 1n || info.dev !== file.dev || info.ino !== file.ino)
      throw new Error('文件在读取前发生了变化');
    if (info.size > BigInt(limit)) throw new Error(`超过 ${limit} 字节上限`);
    const buffer = Buffer.alloc(limit + 1);
    let count = 0;
    while (count < buffer.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(buffer, count, buffer.length - count, count);
      if (bytesRead === 0) break;
      count += bytesRead;
    }
    if (count > limit) throw new Error(`超过 ${limit} 字节上限`);
    return buffer.subarray(0, count);
  } finally {
    await handle.close();
  }
}

/**
 * Validate an `avatar.pack@1` directory without Python or any host service.
 * Every entry is checked physically (no links, no hard links), and every declared
 * asset is verified by a bounded read from the same open handle.
 */
export async function validateAvatarPackDirectory(
  requested: string,
  signal?: AbortSignal,
): Promise<AvatarPackValidation> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const addError = (message: string): void => {
    if (errors.length < MAX_ERRORS) errors.push(message);
    else if (errors.length === MAX_ERRORS) errors.push(`其余错误已省略（超过 ${MAX_ERRORS} 项）`);
  };
  const addWarning = (message: string): void => {
    if (warnings.length < MAX_WARNINGS) warnings.push(message);
  };
  const files: CollectedFile[] = [];
  let totalBytes = 0;

  const finish = (avatarId?: string, renderer?: string): AvatarPackValidation => ({
    valid: errors.length === 0,
    ...(avatarId === undefined ? {} : { avatarId }),
    ...(renderer === undefined ? {} : { renderer }),
    errors,
    warnings,
    fileCount: files.length,
    totalBytes,
  });

  signal?.throwIfAborted();
  const packDir = path.resolve(requested);
  let directory: string;
  try {
    const info = await lstat(packDir, { bigint: true });
    if (info.isSymbolicLink()) {
      addError('形象包目录不能是符号链接或目录联接');
      return finish();
    }
    if (!info.isDirectory()) {
      addError('形象包路径不是普通目录');
      return finish();
    }
    directory = await realpath(packDir);
  } catch (error) {
    addError(`无法读取形象包目录: ${messageOf(error)}`);
    return finish();
  }
  if (directory !== packDir) {
    addError('形象包目录不能包含符号链接或目录联接');
    return finish();
  }

  const seen = new Set<string>();
  const pending: string[] = [directory];
  while (pending.length > 0) {
    const current = pending.pop()!;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch (error) {
      addError(`无法读取形象包目录: ${messageOf(error)}`);
      continue;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      signal?.throwIfAborted();
      const full = path.join(current, entry.name);
      const relativePath = path.relative(directory, full).split(path.sep).join('/');
      if (!isAvatarRelativePath(relativePath)) {
        addError(`形象包含不安全的路径: ${relativePath}`);
        continue;
      }
      const key = relativePath.toLowerCase();
      if (seen.has(key)) {
        addError(`形象包含大小写冲突的重复名称: ${relativePath}`);
        continue;
      }
      if (seen.size >= MAX_ENTRIES) {
        addError(`形象包文件或目录数量超过 ${MAX_ENTRIES} 上限`);
        pending.length = 0;
        break;
      }
      seen.add(key);
      let info: BigIntStats;
      let physical: string;
      try {
        info = await lstat(full, { bigint: true });
        physical = await realpath(full);
      } catch (error) {
        addError(`无法读取 ${relativePath}: ${messageOf(error)}`);
        continue;
      }
      if (info.isSymbolicLink() || physical !== full) {
        addError(`形象包不允许符号链接或目录联接: ${relativePath}`);
        continue;
      }
      if (info.isDirectory()) {
        pending.push(full);
        continue;
      }
      if (!info.isFile()) {
        addError(`形象包需要普通文件: ${relativePath}`);
        continue;
      }
      // A second name for the same file escapes the pack boundary just like a link.
      if (info.nlink !== 1n) {
        addError(`形象包不允许硬链接: ${relativePath}`);
        continue;
      }
      const size = Number(info.size);
      const limit = RIG_EXTENSIONS.has(extensionOf(relativePath)) ? MAX_RIG_BYTES : MAX_ASSET_BYTES;
      if (size > limit)
        addError(`${relativePath} 单文件 ${size} 字节，超过 ${limit / (1024 * 1024)} MB 上限`);
      totalBytes += size;
      files.push({ relativePath, size, dev: info.dev, ino: info.ino });
    }
  }
  if (totalBytes > MAX_TOTAL_BYTES) addError(`形象包合计 ${totalBytes} 字节，超过 16 MB 上限`);

  const manifestFile = files.find((file) => file.relativePath === AVATAR_PACK_MANIFEST_FILE);
  if (!manifestFile) {
    addError(`${AVATAR_PACK_MANIFEST_FILE} 不存在`);
    return finish();
  }
  let raw: Buffer;
  try {
    raw = await readBounded(directory, manifestFile, MAX_MANIFEST_BYTES, signal);
  } catch (error) {
    addError(`avatar.json 无法读取: ${messageOf(error)}`);
    return finish();
  }
  let parsed: unknown;
  try {
    // TextDecoder strips a leading BOM and rejects truncated UTF-8.
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch {
    addError('avatar.json 不是合法的 UTF-8 JSON');
    return finish();
  }
  const checked = validateAvatarPackManifest(parsed);
  if (!checked.ok) {
    addError('avatar.json 不符合 avatar.pack@1 规范');
    return finish();
  }
  const manifest = checked.value;

  const byPath = new Map(files.map((file) => [file.relativePath, file]));
  const referenced = new Set<string>();
  const sizes = new Map<string, ImageSize>();
  for (const relativePath of avatarAssetPaths(manifest)) {
    signal?.throwIfAborted();
    if (!isAvatarRelativePath(relativePath)) {
      addError(`清单引用了不安全的资源路径: ${relativePath}`);
      continue;
    }
    const file = byPath.get(relativePath);
    if (!file) {
      addError(`资源文件不存在: ${relativePath}`);
      continue;
    }
    referenced.add(relativePath);
    const extension = extensionOf(relativePath);
    if (RIG_EXTENSIONS.has(extension)) {
      try {
        await readBounded(directory, file, MAX_RIG_BYTES, signal);
      } catch (error) {
        addError(`无法读取 ${relativePath}: ${messageOf(error)}`);
      }
      continue;
    }
    if (!IMAGE_EXTENSIONS.has(extension)) {
      addError(`清单引用了不支持的文件类型: ${relativePath}`);
      continue;
    }
    // Oversized assets were already rejected during the tree walk.
    if (file.size > MAX_ASSET_BYTES) continue;
    let bytes: Buffer;
    try {
      bytes = await readBounded(directory, file, MAX_ASSET_BYTES, signal);
    } catch (error) {
      addError(`无法读取 ${relativePath}: ${messageOf(error)}`);
      continue;
    }
    signal?.throwIfAborted();
    if (extension === '.svg') {
      const svg = inspectSafeAvatarSvg(bytes);
      if (svg.error !== undefined) {
        addError(`SVG ${svg.error}: ${relativePath}`);
        continue;
      }
      if (svg.size === undefined) {
        addError(`SVG 缺少有效的 width/height 或 viewBox: ${relativePath}`);
        continue;
      }
      sizes.set(relativePath, svg.size);
      continue;
    }
    const size = extension === '.png' ? pngSize(bytes) : webpSize(bytes);
    if (!size) {
      addError(`${relativePath} 不是有效的 ${extension === '.png' ? 'PNG' : 'WEBP'} 图片`);
      continue;
    }
    sizes.set(relativePath, size);
  }

  for (const { label, clip } of manifestClips(manifest)) {
    const size = sizes.get(clip.src);
    if (!size) continue;
    const expectedWidth = clip.frameWidth * clip.frames;
    const expectedHeight = clip.frameHeight;
    if (
      size.width !== expectedWidth ||
      size.height !== expectedHeight ||
      size.width % clip.frames !== 0
    )
      addError(
        `${label}: ${clip.src} 实际 ${size.width}x${size.height}，应为 ${expectedWidth}x${expectedHeight}（frameWidth×frames × frameHeight）`,
      );
  }

  for (const file of files) {
    if (file.relativePath === AVATAR_PACK_MANIFEST_FILE || referenced.has(file.relativePath))
      continue;
    addWarning(`未在清单中引用: ${file.relativePath}`);
  }
  return finish(manifest.id, manifest.renderer);
}
