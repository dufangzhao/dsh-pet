import { opendir, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import {
  COMPANION_FULL_TEXT_MAX_BYTES,
  COMPANION_MATERIAL_IMAGE_MAX_BYTES,
  type JsonObject,
} from '@pet/contracts';
import {
  resolveWorkspacePath,
  type AgentToolDefinition,
  type AgentToolImage,
} from '@pet/companion-runtime';
import { KernelFault } from '@pet/host-kernel';
import {
  fileBlocks,
  openFile,
  readUpTo,
  readWriteTarget,
  withWriteTarget,
  writeAtomic,
} from './file-io.js';
import { createSearchMatcher } from './search-matcher.js';
import {
  errno,
  failed,
  fitsJson,
  fitText,
  objectInput,
  pathInput,
  tool,
  withTruncation,
} from './tool-helpers.js';
import { classifyPath, withCheckedPath, type CheckedPath } from './workspace-path.js';

const writeChunkMaxBytes = 48 * 1024;
const writeMaxBytes = 256 * 1024;
const searchFileMaxBytes = 1024 * 1024;
const searchLineMaxBytes = 1024;
const listMaxEntries = 200;
const searchMaxResults = 100;
const skippedDirectories = new Set(['.git', 'node_modules']);
const lineInput = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const jpeg = Buffer.from([0xff, 0xd8, 0xff]);
const imageExtensions = new Map<string, AgentToolImage['mediaType']>([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
]);

function imageType(bytes: Buffer): AgentToolImage['mediaType'] | undefined {
  if (bytes.subarray(0, png.length).equals(png)) return 'image/png';
  if (bytes.subarray(0, jpeg.length).equals(jpeg)) return 'image/jpeg';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP')
    return 'image/webp';
  return undefined;
}

function utf8(bytes: Buffer, truncated = false): string {
  if (bytes.includes(0)) throw new KernelFault('invalid-input');
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes, {
      stream: truncated,
    });
  } catch {
    throw new KernelFault('invalid-input');
  }
}

async function readLines(
  file: FileHandle,
  startLine: number,
  endLine: number | undefined,
  signal: AbortSignal,
): Promise<{ text: string; truncated: boolean }> {
  const limit = COMPANION_FULL_TEXT_MAX_BYTES;
  const chunks: Buffer[] = [];
  let count = 0;
  let line = 1;
  let reachedEndLine = false;
  for await (const bytes of fileBlocks(file, signal)) {
    let offset = 0;
    while (offset < bytes.length && count <= limit) {
      const newline = bytes.indexOf(10, offset);
      const end = newline === -1 ? bytes.length : newline + 1;
      if (line >= startLine) {
        const piece = bytes.subarray(offset, Math.min(end, offset + limit + 1 - count));
        chunks.push(piece);
        count += piece.length;
      }
      offset = end;
      if (newline >= 0 && line++ === endLine) {
        reachedEndLine = true;
        break;
      }
    }
    if (reachedEndLine || count > limit) break;
  }
  let output = Buffer.concat(chunks, count);
  if (reachedEndLine && output.at(-1) === 10) {
    output = output.subarray(0, -1);
    if (output.at(-1) === 13) output = output.subarray(0, -1);
  }
  const truncated = output.length > limit;
  return { text: utf8(output.subarray(0, limit), truncated), truncated };
}

interface WalkEntry {
  readonly checked: CheckedPath;
  readonly relative: string;
  readonly kind: 'directory' | 'file';
}

async function* walk(
  base: CheckedPath,
  directory: string,
  signal: AbortSignal,
  depth: number,
  excludes: ReadonlySet<string>,
): AsyncGenerator<WalkEntry> {
  signal.throwIfAborted();
  const resolved = await resolveWorkspacePath(base.root, directory);
  if (resolved !== directory) throw new KernelFault('conflict');
  for await (const entry of await opendir(directory)) {
    signal.throwIfAborted();
    if (entry.isSymbolicLink() || excludes.has(entry.name)) continue;
    if (!entry.isDirectory() && !entry.isFile()) continue;
    const candidate = path.join(directory, entry.name);
    let target: string;
    try {
      target = await resolveWorkspacePath(base.root, candidate);
    } catch (error) {
      if (
        error instanceof KernelFault &&
        (error.error.code === 'permission-denied' || error.error.code === 'invalid-input')
      )
        continue;
      throw error;
    }
    if (target !== candidate) continue;
    const checked = { ...base, logical: candidate, target };
    const relative = path.relative(base.target, target).split(path.sep).join('/');
    const kind = entry.isDirectory() ? 'directory' : 'file';
    yield { checked, relative, kind };
    if (kind === 'directory' && depth > 1) yield* walk(base, target, signal, depth - 1, excludes);
  }
}

const readTool = tool<{ path: string; startLine?: number; endLine?: number }>({
  name: 'fs_read',
  description:
    'Read UTF-8 text with optional inclusive 1-based line bounds, or inspect a PNG, JPEG or WebP image.',
  inputSchema: objectInput({ path: pathInput, startLine: lineInput, endLine: lineInput }, ['path']),
  interruptible: true,
  classify: (args, context) => classifyPath(context, args.path, 'read', 'Read file'),
  execute: (args, context, assessment) =>
    withCheckedPath(context, assessment, args.path, 'read', false, async (checked) => {
      const startLine = args.startLine ?? 1;
      if (args.endLine !== undefined && args.endLine < startLine)
        return failed('invalid-input', 'endLine must be greater than or equal to startLine.');
      const { file, stat } = await openFile(checked);
      try {
        const mediaType = imageType(await readUpTo(file, 12, context.signal));
        const expected = imageExtensions.get(path.extname(checked.logical).toLowerCase());
        if (expected !== undefined && expected !== mediaType)
          return failed('invalid-input', 'The file signature does not match the image extension.');
        if (mediaType) {
          if (stat.size > COMPANION_MATERIAL_IMAGE_MAX_BYTES) return failed('quota-exceeded');
          const bytes = await readUpTo(
            file,
            COMPANION_MATERIAL_IMAGE_MAX_BYTES + 1,
            context.signal,
          );
          if (bytes.length > COMPANION_MATERIAL_IMAGE_MAX_BYTES) return failed('quota-exceeded');
          if (imageType(bytes) !== mediaType) return failed('conflict');
          return {
            ok: true,
            value: { path: checked.target, mediaType, sizeBytes: bytes.length },
            images: [{ mediaType, bytes }],
          };
        }
        const { text, truncated } = await readLines(file, startLine, args.endLine, context.signal);
        return {
          ok: true,
          value: fitText(text, truncated, (prefix, clipped) => ({
            path: checked.target,
            text: withTruncation(prefix, clipped),
            startLine,
            truncated: clipped,
          })),
        };
      } finally {
        await file.close();
      }
    }),
});

const listTool = tool<{ path?: string; depth?: number; limit?: number; exclude?: string[] }>({
  name: 'fs_list',
  description:
    'List directory entries to a bounded depth. Excludes .git, node_modules and symlinks.',
  inputSchema: objectInput({
    path: pathInput,
    depth: { type: 'integer', minimum: 1, maximum: 8 },
    limit: { type: 'integer', minimum: 1, maximum: listMaxEntries },
    exclude: {
      type: 'array',
      maxItems: 32,
      items: { type: 'string', minLength: 1, maxLength: 255 },
    },
  }),
  interruptible: true,
  classify: (args, context) => classifyPath(context, args.path ?? '.', 'read', 'List directory'),
  execute: (args, context, assessment) =>
    withCheckedPath(context, assessment, args.path ?? '.', 'read', false, async (checked) => {
      const excludes = new Set([...skippedDirectories, ...(args.exclude ?? [])]);
      const entries: JsonObject[] = [];
      const value = { path: checked.target, entries, truncated: false };
      for await (const entry of walk(
        checked,
        checked.target,
        context.signal,
        args.depth ?? 2,
        excludes,
      )) {
        if (entries.length === (args.limit ?? listMaxEntries)) {
          value.truncated = true;
          break;
        }
        entries.push({ path: entry.relative, kind: entry.kind });
        if (!fitsJson(value)) {
          entries.pop();
          value.truncated = true;
          break;
        }
      }
      return { ok: true, value };
    }),
});

async function readSearchFile(checked: CheckedPath, signal: AbortSignal): Promise<string | null> {
  const { file, stat } = await openFile(checked);
  try {
    if (stat.size > searchFileMaxBytes) return null;
    const bytes = await readUpTo(file, searchFileMaxBytes + 1, signal);
    if (bytes.length > searchFileMaxBytes || imageType(bytes)) return null;
    try {
      return utf8(bytes);
    } catch (error) {
      if (error instanceof KernelFault && error.error.code === 'invalid-input') return null;
      throw error;
    }
  } finally {
    await file.close();
  }
}

const searchTool = tool<{ query: string; path?: string; regex?: boolean; caseSensitive?: boolean }>(
  {
    name: 'fs_search',
    description:
      'Find text in files under a directory. Returns up to 100 matching lines and skips binary files and files above 1 MiB.',
    inputSchema: objectInput(
      {
        query: { type: 'string', minLength: 1, maxLength: 1024 },
        path: pathInput,
        regex: { type: 'boolean' },
        caseSensitive: { type: 'boolean' },
      },
      ['query'],
    ),
    interruptible: true,
    classify: (args, context) => classifyPath(context, args.path ?? '.', 'read', 'Search files'),
    execute: (args, context, assessment) =>
      withCheckedPath(context, assessment, args.path ?? '.', 'read', false, async (checked) => {
        const matcher = createSearchMatcher(
          args.query,
          args.regex === true,
          args.caseSensitive !== false,
        );
        const matches: JsonObject[] = [];
        const value = { path: checked.target, matches, truncated: false };
        try {
          for await (const entry of walk(
            checked,
            checked.target,
            context.signal,
            64,
            skippedDirectories,
          )) {
            if (entry.kind !== 'file') continue;
            let text: string | null;
            try {
              text = await readSearchFile(entry.checked, context.signal);
            } catch (error) {
              if (errno(error) === 'ENOENT') continue;
              throw error;
            }
            if (text === null || text.length === 0) continue;
            const lines = text.split(/\r?\n/u);
            for (const index of await matcher.find(
              lines,
              searchMaxResults + 1 - matches.length,
              context.signal,
            )) {
              if (matches.length === searchMaxResults) {
                value.truncated = true;
                return { ok: true, value };
              }
              const line = lines[index] ?? '';
              const bytes = Buffer.from(line);
              const clipped = bytes.length > searchLineMaxBytes;
              const prefix = new TextDecoder().decode(bytes.subarray(0, searchLineMaxBytes), {
                stream: clipped,
              });
              matches.push({
                path: entry.relative,
                line: index + 1,
                text: withTruncation(prefix, clipped),
              });
              if (!fitsJson(value)) {
                matches.pop();
                value.truncated = true;
                return { ok: true, value };
              }
            }
          }
          return { ok: true, value };
        } finally {
          await matcher.close();
        }
      }),
  },
);

const writeTool = tool<{ path: string; content: string; append?: boolean }>({
  name: 'fs_write',
  description:
    'Create or overwrite a UTF-8 text file. Set append to true to add content in chunks. Each call accepts up to 48 KiB of UTF-8 and the total file may be up to 256 KiB. Creates missing parent directories.',
  inputSchema: objectInput(
    {
      path: pathInput,
      content: {
        type: 'string',
        description: 'Up to 48 KiB (49,152 UTF-8 bytes). The escaped JSON request must fit 64 KiB.',
      },
      append: { type: 'boolean', description: 'Append to the file. Defaults to false.' },
    },
    ['path', 'content'],
  ),
  interruptible: true,
  classify: (args, context) => classifyPath(context, args.path, 'write', 'Write file', true),
  execute: (args, context, assessment) =>
    withCheckedPath(context, assessment, args.path, 'write', true, async (checked) => {
      const content = Buffer.from(args.content, 'utf8');
      const bytesWritten = content.length;
      if (bytesWritten > writeChunkMaxBytes) return failed('quota-exceeded');
      return withWriteTarget(checked, async (destination) => {
        let bytes = content;
        if (args.append === true && destination.prior) {
          const remaining = writeMaxBytes - bytesWritten;
          if (destination.prior.size > remaining) return failed('quota-exceeded');
          const existing = await readWriteTarget(destination, remaining + 1, context.signal);
          if (existing.length > remaining) return failed('quota-exceeded');
          bytes = Buffer.concat([existing, content]);
        }
        await writeAtomic(destination, bytes, context);
        return { ok: true, value: { path: checked.target, bytesWritten } };
      });
    }),
});

const editTool = tool<{ path: string; target: string; replacement: string; replaceAll?: boolean }>({
  name: 'fs_edit',
  description:
    'Atomically replace an exact text block. The target must appear once unless replaceAll is true.',
  inputSchema: objectInput(
    {
      path: pathInput,
      target: { type: 'string', minLength: 1 },
      replacement: { type: 'string' },
      replaceAll: { type: 'boolean' },
    },
    ['path', 'target', 'replacement'],
  ),
  interruptible: true,
  classify: (args, context) => classifyPath(context, args.path, 'write', 'Edit file'),
  execute: (args, context, assessment) =>
    withCheckedPath(context, assessment, args.path, 'write', false, (checked) =>
      withWriteTarget(checked, async (destination) => {
        const { prior } = destination;
        if (!prior) return failed('invalid-input', 'The file to edit does not exist.');
        if (prior.size > writeMaxBytes) return failed('quota-exceeded');
        const bytes = await readWriteTarget(destination, writeMaxBytes + 1, context.signal);
        if (bytes.length > writeMaxBytes) return failed('quota-exceeded');
        const original = utf8(bytes);
        const first = original.indexOf(args.target);
        if (first === -1) return failed('invalid-input', 'The exact target block was not found.');
        if (!args.replaceAll && original.indexOf(args.target, first + 1) !== -1)
          return failed('conflict', 'The target block occurs more than once.');

        let replacements = 1;
        if (args.replaceAll) {
          let next = first;
          while ((next = original.indexOf(args.target, next + args.target.length)) !== -1)
            replacements++;
        }
        const growth = Buffer.byteLength(args.replacement) - Buffer.byteLength(args.target);
        if (bytes.length + replacements * growth > writeMaxBytes) return failed('quota-exceeded');
        const edited = args.replaceAll
          ? original.replaceAll(args.target, () => args.replacement)
          : original.slice(0, first) +
            args.replacement +
            original.slice(first + args.target.length);
        await writeAtomic(destination, Buffer.from(edited, 'utf8'), context);
        return { ok: true, value: { path: checked.target, replacements } };
      }),
    ),
});

export function createFsTools(): readonly AgentToolDefinition[] {
  return [readTool, listTool, searchTool, writeTool, editTool];
}
