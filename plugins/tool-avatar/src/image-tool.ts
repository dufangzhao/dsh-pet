import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fdatasync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFile,
  type BigIntStats,
} from 'node:fs';
import { link } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  makeError,
  type AgentPermissionPolicyView,
  type CompanionImageCatalog,
  type JsonObject,
} from '@pet/contracts';
import {
  resolveWorkspacePath,
  type AgentToolAssessment,
  type AgentToolDefinition,
  type AgentToolExecutionContext,
  type AgentToolResult,
  type ImageGenerationRequest,
  type ImageModelProvider,
} from '@pet/companion-runtime';
import { KernelFault } from '@pet/host-kernel';
import { checkEffect, failed, ioFailure, objectInput, tool } from './tool-helpers.js';

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
/** The requested suffix fixes the only names this tool may ever write. */
const IMAGE_EXTENSION_TYPES = new Map([
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
]);
const IMAGE_MEDIA_TYPES = new Set(IMAGE_EXTENSION_TYPES.values());
const chooseWorkspace = 'Choose a workspace before generating images.';
/** Never imply an image exists: state exactly what the model gateway is missing. */
const notReadyReason =
  '当前未在 Magpie 中配置可用的图像生成模型。请先在 Magpie 的「设置 → 模型 → 生图模型」中配置图像模型后重试。';

const writeBytes = promisify(writeFile);
const syncData = promisify(fdatasync);

interface GenerateArgs {
  readonly prompt: string;
  readonly outputPath: string;
  readonly overwrite?: boolean;
  readonly modelId?: string;
  readonly size?: string;
  readonly count?: number;
}

function unavailable(): AgentToolResult {
  return { ok: false, error: makeError('not-ready'), reason: notReadyReason };
}

function magicMatches(mediaType: string, bytes: Uint8Array): boolean {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mediaType === 'image/png')
    return view.length >= 8 && view.subarray(0, 8).equals(PNG_SIGNATURE);
  if (mediaType === 'image/jpeg')
    return view.length >= 3 && view[0] === 0xff && view[1] === 0xd8 && view[2] === 0xff;
  if (mediaType === 'image/webp')
    return (
      view.length >= 12 &&
      view.toString('latin1', 0, 4) === 'RIFF' &&
      view.toString('latin1', 8, 12) === 'WEBP'
    );
  return false;
}

function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

async function resolvePhysicalRoot(policy: AgentPermissionPolicyView): Promise<string> {
  const root = policy.workspaceRoot;
  if (root === null) throw new KernelFault('not-ready');
  return resolveWorkspacePath(root, '.');
}

function workspaceAssessment(): AgentToolAssessment {
  return {
    riskTier: 'read-workspace',
    target: '',
    summary: chooseWorkspace,
    detail: chooseWorkspace,
  };
}

/**
 * Resolve every final path before approval. The suffix and count decide the complete
 * set, so execution can only write these exact names - never a name derived later
 * from whatever media types the model happens to return.
 */
async function planTargets(
  policy: AgentPermissionPolicyView,
  outputPath: string,
  count: number,
): Promise<readonly string[]> {
  if (!Number.isInteger(count) || count < 1 || count > 4) throw new KernelFault('invalid-input');
  const extension = path.extname(outputPath);
  if (!IMAGE_EXTENSION_TYPES.has(extension.toLowerCase())) throw new KernelFault('invalid-input');
  const root = policy.workspaceRoot;
  if (root === null) throw new KernelFault('not-ready');
  const target = await resolveWorkspacePath(root, outputPath, { allowMissingLeaf: true });
  if (count === 1) return [target];
  const stem = target.slice(0, -extension.length);
  const targets: string[] = [];
  for (let index = 1; index <= count; index++)
    targets.push(
      await resolveWorkspacePath(root, `${stem}-${index}${extension}`, {
        allowMissingLeaf: true,
      }),
    );
  return targets;
}

function listed(targets: readonly string[]): string {
  return targets.join('\n');
}

function entryAt(name: string): BigIntStats | undefined {
  return lstatSync(name, { bigint: true, throwIfNoEntry: false });
}

function sameFile(first: BigIntStats, next: BigIntStats): boolean {
  return first.dev === next.dev && first.ino === next.ino;
}

interface DirectoryPin {
  readonly name: string;
  readonly fd: number;
  readonly identity: BigIntStats;
}

function pinDirectory(name: string, before: BigIntStats): DirectoryPin {
  // A real path that differs from the requested name means an alias moved the directory.
  if (realpathSync(name) !== name) throw new KernelFault('permission-denied');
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

function verifyOwned(name: string, identity: BigIntStats): void {
  const current = entryAt(name);
  if (!current?.isFile() || !sameFile(identity, current)) throw new KernelFault('conflict');
}

/** Walk every parent segment from the physical workspace root, rejecting links at each step. */
function pinWorkspaceDirectories(
  root: string,
  parent: string,
  context: AgentToolExecutionContext,
): DirectoryPin[] {
  const relative = path.relative(root, parent);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
    throw new KernelFault('permission-denied');
  const names = [root];
  const segments = relative === '' ? [] : relative.split(path.sep);
  for (let index = 0; index < segments.length; index++)
    names.push(path.join(root, ...segments.slice(0, index + 1)));
  const directories: DirectoryPin[] = [];
  try {
    for (const name of names) {
      let entry = entryAt(name);
      if (!entry) {
        if (name === root) throw new KernelFault('not-ready');
        checkEffect(context);
        const created = entryAt(path.dirname(name));
        if (!created?.isDirectory()) throw new KernelFault('conflict');
        mkdirSync(name);
        entry = entryAt(name);
        if (!entry?.isDirectory()) throw new KernelFault('conflict');
      }
      if (entry.isSymbolicLink() || !entry.isDirectory())
        throw new KernelFault('permission-denied');
      directories.push(pinDirectory(name, entry));
    }
    return directories;
  } catch (error) {
    for (const { fd } of directories.reverse()) closeSync(fd);
    throw error;
  }
}

/**
 * Stage in a hidden sibling, flush it, then publish it only while the grant, the parent
 * directory identity and the destination all still match what was checked.
 */
async function commitImage(
  root: string,
  target: string,
  bytes: Uint8Array,
  overwrite: boolean,
  context: AgentToolExecutionContext,
): Promise<void> {
  if (!inside(root, target)) throw new KernelFault('permission-denied');
  const parent = path.dirname(target);
  const directories = pinWorkspaceDirectories(root, parent, context);
  const staging = path.join(parent, '.avatar-image-' + randomUUID() + '.tmp');
  let identity: BigIntStats | undefined;
  try {
    verifyDirectories(directories);
    checkEffect(context);

    const fd = openSync(staging, 'wx', 0o600);
    try {
      identity = fstatSync(fd, { bigint: true });
      verifyOwned(staging, identity);
      await writeBytes(fd, bytes);
      await syncData(fd);
    } finally {
      closeSync(fd);
    }

    verifyDirectories(directories);
    verifyOwned(staging, identity);
    const current = entryAt(target);

    if (overwrite) {
      if (current?.isSymbolicLink()) throw new KernelFault('permission-denied');
      if (current && !current.isFile()) throw new KernelFault('invalid-input');
      checkEffect(context);
      // Node exposes only pathname-based link/rename, so the checks above and this single
      // syscall cannot be one atomic decision across processes. The same boundary is
      // documented in plugins/agent-tools/src/file-io.ts. Never retry a failed publish.
      renameSync(staging, target);
    } else {
      // An occupied destination is a conflict by contract, never a silent replacement.
      if (current !== undefined) throw new KernelFault('conflict');
      checkEffect(context);
      // The kernel refuses an occupied destination even after the absence check above.
      await link(staging, target);
    }

    verifyDirectories(directories);
    verifyOwned(target, identity);
  } finally {
    if (identity) {
      const staged = entryAt(staging);
      // link() leaves the staging name behind; rename() consumes it. Either way the
      // transient name must disappear, and only the file this call created may go.
      if (staged?.isFile() && sameFile(identity, staged)) unlinkSync(staging);
    }
    for (const { fd } of [...directories].reverse()) closeSync(fd);
  }
}

export function createImageGenerateTool(ports: {
  readonly imageProvider?: ImageModelProvider;
}): AgentToolDefinition {
  return tool<GenerateArgs>({
    name: 'image_generate',
    description:
      'Generate one to four images with the configured image model and write them into the workspace. Existing files are never replaced unless overwrite is true. Never claim success when no image model is ready.',
    inputSchema: objectInput(
      {
        prompt: { type: 'string', minLength: 1, maxLength: 4000 },
        outputPath: { type: 'string', minLength: 1, maxLength: 512 },
        overwrite: { type: 'boolean' },
        modelId: { type: 'string', minLength: 1, maxLength: 256 },
        size: { type: 'string', minLength: 1, maxLength: 32 },
        count: { type: 'integer', minimum: 1, maximum: 4 },
      },
      ['prompt', 'outputPath'],
    ),
    interruptible: true,
    async classify({ outputPath, overwrite, count }, context) {
      if (context.policy.workspaceRoot === null) return workspaceAssessment();
      const targets = await planTargets(context.policy, outputPath, count ?? 1);
      const plan = listed(targets);
      return {
        riskTier: 'write-workspace',
        destructive: overwrite === true,
        target: plan,
        summary: 'Generate an image into the workspace',
        detail: plan,
      };
    },
    async execute(args, context, assessment) {
      if (context.policy.workspaceRoot === null) return failed('not-ready', chooseWorkspace);
      checkEffect(context);
      const overwrite = args.overwrite === true;
      const count = args.count ?? 1;
      let targets: readonly string[];
      let root: string;
      try {
        targets = await planTargets(context.policy, args.outputPath, count);
        root = await resolvePhysicalRoot(context.policy);
      } catch (error) {
        return ioFailure(error, context.signal);
      }
      // The approved plan is the complete write set. A changed plan cannot be written
      // under this approval, and no later media type is allowed to invent a new name.
      if (listed(targets) !== assessment.target)
        return failed('conflict', 'The target changed before execution.');

      const provider = ports.imageProvider;
      if (!provider) return unavailable();
      let catalog: CompanionImageCatalog;
      try {
        catalog = await provider.catalog(context.signal);
      } catch (error) {
        return ioFailure(error, context.signal);
      }
      checkEffect(context);
      if (catalog.status !== 'ready' || catalog.models.length === 0) return unavailable();

      const request: ImageGenerationRequest = {
        prompt: args.prompt,
        count,
        ...(args.modelId === undefined ? {} : { modelId: args.modelId }),
        ...(args.size === undefined ? {} : { size: args.size }),
      };
      let generated: Awaited<ReturnType<ImageModelProvider['generate']>>;
      try {
        generated = await provider.generate(request, context.signal);
      } catch (error) {
        return ioFailure(error, context.signal);
      }
      checkEffect(context);
      if (!generated.ok) {
        if (generated.error.code === 'not-ready') return unavailable();
        return {
          ok: false,
          error: generated.error,
          ...(generated.reason === undefined ? {} : { reason: generated.reason }),
        };
      }
      const images = generated.value.images;
      if (images.length === 0) return unavailable();
      if (images.length > count)
        return failed('invalid-input', 'The image model returned more images than requested.');
      for (const [index, image] of images.entries()) {
        if (!IMAGE_MEDIA_TYPES.has(image.mediaType))
          return failed('invalid-input', 'The image model returned an unsupported media type.');
        if (!(image.bytes instanceof Uint8Array) || image.bytes.byteLength === 0)
          return failed('invalid-input', 'The image model returned empty bytes.');
        if (image.bytes.byteLength > MAX_IMAGE_BYTES)
          return failed('quota-exceeded', 'The generated image exceeds 8 MiB.');
        if (!magicMatches(image.mediaType, image.bytes))
          return failed(
            'invalid-input',
            'The generated bytes do not match the declared media type.',
          );
        const destination = targets[index]!;
        const expected = IMAGE_EXTENSION_TYPES.get(path.extname(destination).toLowerCase());
        if (image.mediaType !== expected)
          return failed(
            'invalid-input',
            'The generated image format does not match the approved target extension.',
          );
      }

      try {
        const files: JsonObject[] = [];
        for (const [index, image] of images.entries()) {
          const destination = targets[index]!;
          if (!inside(root, destination)) throw new KernelFault('permission-denied');
          checkEffect(context);
          await commitImage(root, destination, image.bytes, overwrite, context);
          files.push({
            path: destination,
            relativePath: path.relative(root, destination).split(path.sep).join('/'),
            mediaType: image.mediaType,
            sizeBytes: image.bytes.byteLength,
          });
        }
        return { ok: true, value: { modelId: generated.value.modelId, files } };
      } catch (error) {
        return ioFailure(error, context.signal);
      }
    },
  });
}
