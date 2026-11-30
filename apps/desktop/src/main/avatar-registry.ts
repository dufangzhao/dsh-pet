import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import type { Stats } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  AVATAR_PACK_SCHEMA_VERSION,
  AVATAR_PROCEDURAL_PRESETS,
  AVATAR_STANDARD_VOCAB,
  BUILTIN_SVG_FIGURES,
  JSON_MAX_BYTES,
  avatarAssetPaths,
  avatarClips,
  isAvatarId,
  isAvatarRelativePath,
  makeError,
  type AvatarPackDescriptor,
  type BuiltinSvgFigure,
  type DesktopAvatarCatalog,
  type Result,
} from '@pet/contracts';
import { isRecord, validateAvatarPackManifest } from '@pet/contracts/validation';
import {
  pngSize,
  webpImage,
  type DecodeWebp,
  type ImageSize,
  type WebpFrame,
} from './avatar-image.js';
import {
  AVATAR_ENTRY_LIMIT,
  AVATAR_FILE_LIMIT,
  AVATAR_PACK_LIMIT,
  AVATAR_RIG_FILE_LIMIT,
  AVATAR_ZIP_LIMIT,
  InvalidAvatarPack,
  avatarFileLimit,
  avatarZipFiles,
} from './avatar-zip.js';

export const AVATAR_SCHEME = 'pet-avatar';
const MIME = new Map([
  ['.webp', 'image/webp'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
]);

interface AvatarFile {
  absolute: string;
  stats: Stats;
}

interface DirectoryPack {
  descriptor: AvatarPackDescriptor;
  files: ReadonlyMap<string, AvatarFile>;
}

interface DirectoryIdentity {
  absolute: string;
  stats: Stats;
  parent?: DirectoryIdentity;
}

type AvatarMutation = 'mkdir' | 'write' | 'move' | 'unlink' | 'rmdir';

interface AvatarMutationFs extends Pick<
  typeof fs,
  | 'lstatSync'
  | 'realpathSync'
  | 'mkdirSync'
  | 'openSync'
  | 'fstatSync'
  | 'writeFileSync'
  | 'closeSync'
  | 'renameSync'
  | 'opendirSync'
  | 'unlinkSync'
  | 'rmdirSync'
> {
  beforeMutation?(operation: AvatarMutation, absolute: string): void;
}

interface AvatarRegistryOptions {
  decodeWebp?: DecodeWebp;
  mutationFs?: AvatarMutationFs;
}

class InvalidAvatarAsset extends InvalidAvatarPack {
  constructor(
    readonly id: string,
    reason: string,
  ) {
    super(reason);
  }
}

function missing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function sameFile(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

function sameFileVersion(a: Stats, b: Stats): boolean {
  return sameFile(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

function assertDirectPath(absolute: string, info: Stats, resolved: string): void {
  if (info.isSymbolicLink() || path.relative(absolute, resolved) !== '')
    throw new InvalidAvatarPack('形象目录或文件包含链接');
}

async function inspectPath(absolute: string): Promise<Stats> {
  const info = await lstat(absolute);
  assertDirectPath(absolute, info, info.isSymbolicLink() ? absolute : await realpath(absolute));
  return info;
}

function checkFile(stats: Stats, limit: number): void {
  if (!stats.isFile() || stats.nlink !== 1 || stats.size > limit)
    throw new InvalidAvatarPack('形象文件必须是单一普通文件且符合体积上限');
}

class AvatarMutationPaths {
  constructor(private readonly io: AvatarMutationFs) {}

  inspect(absolute: string, expected?: Stats): Stats {
    const info = this.io.lstatSync(absolute);
    assertDirectPath(
      absolute,
      info,
      info.isSymbolicLink() ? absolute : this.io.realpathSync(absolute),
    );
    if (expected && !sameFile(info, expected))
      throw new InvalidAvatarPack('形象目录或文件已被替换');
    return info;
  }

  present(absolute: string): Stats | undefined {
    try {
      return this.inspect(absolute);
    } catch (error) {
      if (!missing(error)) throw error;
      return undefined;
    }
  }

  directory(absolute: string, stats: Stats, parent?: DirectoryIdentity): DirectoryIdentity {
    if (!stats.isDirectory()) throw new InvalidAvatarPack('形象包需要目录');
    return parent ? { absolute, stats, parent } : { absolute, stats };
  }

  verify(directory: DirectoryIdentity): void {
    for (let current: DirectoryIdentity | undefined = directory; current; current = current.parent)
      this.inspect(current.absolute, current.stats);
  }

  ensure(absolute: string): DirectoryIdentity {
    const existing = this.present(absolute);
    if (existing) return this.directory(absolute, existing);
    const parent = this.ensure(path.dirname(absolute));
    return this.create(parent, path.basename(absolute));
  }

  create(parent: DirectoryIdentity, name: string): DirectoryIdentity {
    const absolute = path.join(parent.absolute, name);
    this.io.beforeMutation?.('mkdir', absolute);
    this.verify(parent);
    this.io.mkdirSync(absolute, { mode: 0o700 });
    this.verify(parent);
    return this.directory(absolute, this.inspect(absolute), parent);
  }

  writer(stage: DirectoryIdentity): (relative: string, bytes: Buffer) => void {
    const directories = new Map([[stage.absolute, stage]]);
    return (relative, bytes) => {
      this.verify(stage);
      let parent = stage;
      for (const name of relative.split('/').slice(0, -1)) {
        const absolute = path.join(parent.absolute, name);
        const known = directories.get(absolute);
        parent = known ?? this.create(parent, name);
        directories.set(absolute, parent);
        this.verify(parent);
      }
      const absolute = path.join(stage.absolute, relative);
      const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW } = fs.constants;
      this.io.beforeMutation?.('write', absolute);
      this.verify(parent);
      const fd = this.io.openSync(absolute, O_WRONLY | O_CREAT | O_EXCL | (O_NOFOLLOW ?? 0), 0o600);
      try {
        const info = this.io.fstatSync(fd);
        checkFile(info, 0);
        this.verify(parent);
        this.inspect(absolute, info);
        this.io.writeFileSync(fd, bytes);
        this.verify(parent);
        this.inspect(absolute, this.io.fstatSync(fd));
      } finally {
        this.io.closeSync(fd);
      }
    };
  }

  move(source: DirectoryIdentity, parent: DirectoryIdentity, target: string): DirectoryIdentity {
    this.io.beforeMutation?.('move', target);
    this.verify(source);
    this.verify(parent);
    if (this.present(target)) throw new InvalidAvatarPack('形象目标目录已存在');
    this.io.renameSync(source.absolute, target);
    const moved = this.directory(target, source.stats, parent);
    this.verify(moved);
    return moved;
  }

  clean(directory: DirectoryIdentity): void {
    this.verify(directory);
    const entries = this.io.opendirSync(directory.absolute);
    try {
      this.verify(directory);
      for (let entry = entries.readSync(); entry !== null; entry = entries.readSync()) {
        const absolute = path.join(directory.absolute, entry.name);
        this.verify(directory);
        const info = this.inspect(absolute);
        if (info.isDirectory()) {
          this.clean(this.directory(absolute, info, directory));
        } else {
          checkFile(info, avatarFileLimit(entry.name));
          this.io.beforeMutation?.('unlink', absolute);
          this.verify(directory);
          this.inspect(absolute, info);
          this.io.unlinkSync(absolute);
        }
      }
    } finally {
      entries.closeSync();
    }
    this.io.beforeMutation?.('rmdir', directory.absolute);
    this.verify(directory);
    this.io.rmdirSync(directory.absolute);
  }
}

async function readFile(
  absolute: string,
  limit: number,
  expected?: Stats,
): Promise<Buffer<ArrayBuffer>> {
  const before = await inspectPath(absolute);
  checkFile(before, limit);
  const file = await open(
    absolute,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | fs.constants.O_NONBLOCK,
  );
  try {
    const current = await file.stat();
    checkFile(current, limit);
    if (
      !sameFile(current, before) ||
      (expected && !sameFileVersion(current, expected)) ||
      !sameFile(current, await inspectPath(absolute))
    ) {
      throw new InvalidAvatarPack('形象文件在读取前发生了变化');
    }
    const bytes = Buffer.alloc(current.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== current.size) throw new InvalidAvatarPack('形象文件在读取时发生了变化');
    return bytes.subarray(0, offset);
  } finally {
    await file.close();
  }
}

async function collectFiles(directory: string): Promise<ReadonlyMap<string, AvatarFile>> {
  const files = new Map<string, AvatarFile>();
  const paths = new Set<string>();
  let size = 0;
  async function visit(absolute: string, prefix: string): Promise<void> {
    if (!(await inspectPath(absolute)).isDirectory()) throw new InvalidAvatarPack('形象包需要目录');
    for (const name of await readdir(absolute)) {
      const relative = prefix + name;
      const key = relative.toLowerCase();
      if (!isAvatarRelativePath(relative) || paths.has(key) || paths.size >= AVATAR_ENTRY_LIMIT)
        throw new InvalidAvatarPack('形象包有不安全的路径、重复的文件名或过多的文件');
      paths.add(key);
      const child = path.join(absolute, name);
      const stats = await inspectPath(child);
      if (stats.isDirectory()) {
        await visit(child, relative + '/');
      } else {
        checkFile(stats, avatarFileLimit(relative));
        size += stats.size;
        if (size > AVATAR_PACK_LIMIT) throw new InvalidAvatarPack('形象包总计超过 16 MB');
        files.set(relative, { absolute: child, stats });
      }
    }
  }
  await visit(directory, '');
  return files;
}

function avatarUrl(id: string, relative: string): string {
  return (
    AVATAR_SCHEME + '://pack/' + id + '/' + relative.split('/').map(encodeURIComponent).join('/')
  );
}

function isRigFile(relative: string, bytes: Buffer): boolean {
  if (relative.endsWith('.obonb')) {
    return bytes.length >= 6 && bytes.readUInt32BE(0) === 0x4f424e42 && bytes.readUInt8(4) <= 1;
  }
  try {
    const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return isRecord(data) && isRecord(data['skeleton']) && Array.isArray(data['stateMachines']);
  } catch {
    return false;
  }
}

function svgSize(bytes: Buffer): ImageSize | undefined {
  const text = bytes
    .toString('utf8')
    .trim()
    .replace(/^<\?xml\s[^?]*\?>\s*/u, '')
    .replace(/^(?:<!--[\s\S]*?-->\s*)*/u, '');
  const root =
    /^<((?:[\w.-]+:)?svg)(?=\s|\/?>)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/u.exec(
      text,
    );
  const name = root?.[1];
  if (!root || !name) return;
  const close = text.lastIndexOf(`</${name}`);
  const tail = root[3] === '/' ? text.slice(root[0].length) : text.slice(close + name.length + 2);
  if (root[3] !== '/' && close < root[0].length) return;
  const afterClose = root[3] === '/' ? tail : tail.replace(/^\s*>/u, '');
  if ((root[3] !== '/' && tail === afterClose) || !/^(?:\s*<!--[\s\S]*?-->)*\s*$/u.test(afterClose))
    return;
  const attributes = new Map<string, string>();
  for (const match of (root[2] ?? '').matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) {
    const [, key, doubleQuoted, singleQuoted] = match;
    if (!key || attributes.has(key)) return;
    attributes.set(key, doubleQuoted ?? singleQuoted ?? '');
  }
  const prefix = name.split(':')[0];
  if (
    attributes.get(name.includes(':') ? `xmlns:${prefix}` : 'xmlns') !==
    'http://www.w3.org/2000/svg'
  )
    return;
  const [, , boxWidth, boxHeight] =
    attributes
      .get('viewBox')
      ?.trim()
      .split(/[\s,]+/u) ?? [];
  const pixels = (value: string | undefined) => value?.trim().replace(/px$/u, '');
  const width = pixels(attributes.get('width'));
  const height = pixels(attributes.get('height'));
  return {
    width: Number(width === undefined || width.endsWith('%') ? (boxWidth ?? 300) : width),
    height: Number(height === undefined || height.endsWith('%') ? (boxHeight ?? 150) : height),
  };
}

async function loadPack(
  directory: string,
  origin: AvatarPackDescriptor['origin'],
  expectedId?: string,
  decodeWebp?: DecodeWebp,
): Promise<DirectoryPack> {
  const files = await collectFiles(directory);
  const manifestFile = files.get('avatar.json');
  if (!manifestFile) throw new InvalidAvatarPack('形象包缺少 avatar.json');
  const bytes = await readFile(manifestFile.absolute, JSON_MAX_BYTES, manifestFile.stats);
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new InvalidAvatarPack('avatar.json 不是有效的 JSON');
  }
  const validated = validateAvatarPackManifest(raw);
  if (!validated.ok) throw new InvalidAvatarPack('avatar.json 不符合形象包 v1 规范');
  const manifest = validated.value;
  if (expectedId !== undefined && manifest.id !== expectedId)
    throw new InvalidAvatarPack('形象目录名必须与 avatar.json 的 id 一致');
  const paths = avatarAssetPaths(manifest);
  const sizes = new Map<string, ImageSize>();
  const webpFrames: WebpFrame[] = [];
  for (const relative of paths) {
    const file = files.get(relative);
    if (!file) throw new InvalidAvatarAsset(manifest.id, `形象资源缺失：${relative}`);
    const bytes = await readFile(file.absolute, avatarFileLimit(relative), file.stats);
    if (relative === manifest.rig?.src) {
      if (!isRigFile(relative, bytes))
        throw new InvalidAvatarAsset(manifest.id, `形象骨骼资源格式无效：${relative}`);
      continue;
    }
    const extension = path.extname(relative);
    const webp = extension === '.webp' ? webpImage(bytes) : undefined;
    const actual =
      extension === '.png' ? pngSize(bytes) : extension === '.svg' ? svgSize(bytes) : webp?.size;
    if (
      !actual ||
      !Number.isFinite(actual.width) ||
      !Number.isFinite(actual.height) ||
      actual.width <= 0 ||
      actual.height <= 0
    )
      throw new InvalidAvatarAsset(manifest.id, `形象资源不是有效图片：${relative}`);
    sizes.set(relative, actual);
    if (webp) for (const frame of webp.frames) webpFrames.push(frame);
  }
  for (const clip of avatarClips(manifest)) {
    const actual = sizes.get(clip.src);
    const width = clip.frameWidth * clip.frames;
    if (actual?.width !== width || actual.height !== clip.frameHeight)
      throw new InvalidAvatarAsset(
        manifest.id,
        `形象资源尺寸不符：${clip.src} 应为 ${width} × ${clip.frameHeight}`,
      );
  }
  if (webpFrames.length && !(await decodeWebp?.(webpFrames)))
    throw new InvalidAvatarAsset(manifest.id, 'WebP 资源必须可解码且含透明像素和可见内容');
  return {
    descriptor: {
      origin,
      manifest,
      assetUrls: Object.fromEntries(
        Array.from(sizes.keys(), (relative) => [relative, avatarUrl(manifest.id, relative)]),
      ),
      previewUrl: manifest.preview === null ? null : avatarUrl(manifest.id, manifest.preview),
    },
    files,
  };
}

function builtinSvg(id: BuiltinSvgFigure): AvatarPackDescriptor {
  return {
    origin: 'builtin',
    assetUrls: {},
    previewUrl: null,
    manifest: {
      schemaVersion: AVATAR_PACK_SCHEMA_VERSION,
      id,
      name: id === 'minimal' ? '简约' : '圆头',
      version: '1.0.0',
      author: 'dsh-pet',
      license: 'MIT',
      description: '',
      renderer: 'svg',
      preview: null,
      canvas: { width: 320, height: 320 },
      anchors: { footBaselineY: 1 },
      hitRegions: { head: [], body: [] },
      physics: {
        idleBreathAmp: 0,
        idleBreathPeriodMs: 3500,
        grabSwingStiffness: 0,
        grabSwingDamping: 0,
        grabMaxTiltDeg: 0,
        landSquashAmp: 0,
        walkSpeedPxPerSec: 120,
      },
      states: {},
      expressions: {},
      actions: {
        ...Object.fromEntries(
          AVATAR_PROCEDURAL_PRESETS.map((procedural) => [
            procedural,
            { procedural, durationMs: 520 },
          ]),
        ),
        walk_left: { locomotion: 'left', durationMs: 720 },
        walk_right: { locomotion: 'right', durationMs: 720 },
      },
      vocab: AVATAR_STANDARD_VOCAB,
    },
  };
}

export class AvatarRegistry {
  private catalog: DesktopAvatarCatalog;
  private routes: ReadonlyMap<string, AvatarFile> = new Map();
  private pending: Promise<unknown> = Promise.resolve();
  private readonly paths: AvatarMutationPaths;

  constructor(
    private readonly userDirectory: string,
    private readonly builtinDirectories: readonly string[],
    private readonly onChanged: () => void = () => {},
    private readonly options: AvatarRegistryOptions = {},
  ) {
    this.paths = new AvatarMutationPaths(options.mutationFs ?? fs);
    this.catalog = {
      version: 1,
      packs: BUILTIN_SVG_FIGURES.map(builtinSvg),
      userDirectory,
      issues: [],
    };
  }

  list(): DesktopAvatarCatalog {
    return this.catalog;
  }

  refresh(): Promise<Result<DesktopAvatarCatalog>> {
    return this.serialize(() => this.scan());
  }

  importFolder(directory: string): Promise<Result<DesktopAvatarCatalog>> {
    return this.install(async (stage, write) => {
      const files = await collectFiles(directory);
      for (const [relative, file] of files)
        write(relative, await readFile(file.absolute, file.stats.size, file.stats));
      return stage;
    });
  }

  importZip(archivePath: string): Promise<Result<DesktopAvatarCatalog>> {
    return this.install(async (stage, write) => {
      const archive = await readFile(archivePath, AVATAR_ZIP_LIMIT);
      for (const file of avatarZipFiles(archive)) write(file.name, file.bytes);
      const entries = await readdir(stage, { withFileTypes: true });
      const wrapper = entries[0];
      return entries.length === 1 && wrapper?.isDirectory()
        ? path.join(stage, wrapper.name)
        : stage;
    });
  }

  async ensureUserDirectory(): Promise<string> {
    return this.paths.ensure(this.userDirectory).absolute;
  }

  remove(id: string): Promise<Result<DesktopAvatarCatalog>> {
    return this.serialize(async () => {
      const pack = this.catalog.packs.find(({ manifest }) => manifest.id === id);
      if (!isAvatarId(id) || pack?.origin !== 'user')
        return { ok: false, error: makeError('invalid-input') };
      const parent = this.paths.ensure(this.userDirectory);
      const absolute = path.join(parent.absolute, id);
      const directory = this.paths.directory(absolute, this.paths.inspect(absolute), parent);
      const tombstone = this.paths.move(
        directory,
        parent,
        path.join(parent.absolute, `.removed-${randomUUID()}`),
      );
      try {
        this.paths.clean(tombstone);
      } finally {
        await this.scan();
      }
      return { ok: true, value: this.catalog };
    });
  }

  async readRig(id: string): Promise<Result<Uint8Array>> {
    const manifest = this.catalog.packs.find((pack) => pack.manifest.id === id)?.manifest;
    if (!isAvatarId(id) || manifest?.renderer !== 'puppet' || !manifest.rig)
      return { ok: false, error: makeError('invalid-input') };
    const key = id + '/' + manifest.rig.src;
    const file = this.routes.get(key);
    if (!file) return { ok: false, error: makeError('unavailable') };
    try {
      const bytes = await readFile(file.absolute, AVATAR_RIG_FILE_LIMIT, file.stats);
      const current = await inspectPath(file.absolute);
      const latest = this.routes.get(key);
      if (
        !latest ||
        !sameFileVersion(current, file.stats) ||
        !sameFileVersion(latest.stats, file.stats)
      )
        return { ok: false, error: makeError('unavailable') };
      return { ok: true, value: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) };
    } catch {
      return { ok: false, error: makeError('unavailable') };
    }
  }

  async serve(url: string, method = 'GET'): Promise<Response> {
    const notFound = () => new Response(null, { status: 404 });
    const match = /^pet-avatar:\/\/pack\/([a-z0-9][a-z0-9_-]{0,63})\/([^?#]+)$/.exec(url);
    const id = match?.[1];
    const encoded = match?.[2];
    if (method !== 'GET' || id === undefined || encoded === undefined) return notFound();
    try {
      const segments = encoded.split('/').map(decodeURIComponent);
      if (segments.some((segment) => segment.includes('/'))) return notFound();
      const relative = segments.join('/');
      const contentType = MIME.get(path.extname(relative));
      const key = id + '/' + relative;
      const file = this.routes.get(key);
      if (!contentType || !file) return notFound();
      const bytes = await readFile(file.absolute, AVATAR_FILE_LIMIT, file.stats);
      const latest = this.routes.get(key);
      if (!latest || !sameFile(latest.stats, file.stats)) return notFound();
      return new Response(bytes, {
        headers: {
          'Content-Type': contentType,
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        },
      });
    } catch {
      return notFound();
    }
  }

  private serialize(
    operation: () => Promise<Result<DesktopAvatarCatalog>>,
  ): Promise<Result<DesktopAvatarCatalog>> {
    const next = this.pending.then(operation).catch((error: unknown) => ({
      ok: false as const,
      error: makeError(error instanceof InvalidAvatarPack ? 'invalid-input' : 'unavailable'),
    }));
    this.pending = next;
    return next;
  }

  private install(
    populate: (stage: string, write: (relative: string, bytes: Buffer) => void) => Promise<string>,
  ): Promise<Result<DesktopAvatarCatalog>> {
    return this.serialize(async () => {
      const parent = this.paths.ensure(this.userDirectory);
      const stage = this.paths.create(parent, `.stage-${randomUUID()}`);
      let stageMoved = false;
      try {
        const directory = await populate(stage.absolute, this.paths.writer(stage));
        this.paths.verify(stage);
        const source =
          directory === stage.absolute
            ? stage
            : this.paths.directory(directory, this.paths.inspect(directory), stage);
        const { descriptor } = await loadPack(
          directory,
          'user',
          undefined,
          this.options.decodeWebp,
        );
        const id = descriptor.manifest.id;
        const destination = path.join(parent.absolute, id);
        if (
          this.catalog.packs.some(
            ({ manifest, origin }) => origin === 'builtin' && manifest.id === id,
          )
        )
          return { ok: false, error: makeError('conflict') };
        this.paths.verify(parent);
        const existing = this.paths.present(destination);
        const tombstone =
          existing &&
          this.paths.move(
            this.paths.directory(destination, existing, parent),
            parent,
            path.join(parent.absolute, `.removed-${randomUUID()}`),
          );
        try {
          this.paths.move(source, parent, destination);
          stageMoved = source === stage;
        } catch (error) {
          if (tombstone) {
            try {
              this.paths.move(tombstone, parent, destination);
            } finally {
              await this.scan();
            }
          }
          throw error;
        }
        try {
          if (tombstone) this.paths.clean(tombstone);
        } finally {
          await this.scan();
        }
        return { ok: true, value: this.catalog };
      } catch (error) {
        if (error instanceof InvalidAvatarAsset) {
          const issues = this.catalog.issues.filter(({ id }) => id !== error.id);
          this.catalog = {
            ...this.catalog,
            issues: [...issues, { id: error.id, reason: error.message }],
          };
          this.onChanged();
        }
        throw error;
      } finally {
        if (!stageMoved) this.paths.clean(stage);
      }
    });
  }

  private async scan(): Promise<Result<DesktopAvatarCatalog>> {
    const packs = BUILTIN_SVG_FIGURES.map(builtinSvg);
    const issues: Array<DesktopAvatarCatalog['issues'][number]> = [];
    const routes = new Map<string, AvatarFile>();
    const ids = new Set<string>(BUILTIN_SVG_FIGURES);
    const addDirectory = async (directory: string, origin: AvatarPackDescriptor['origin']) => {
      let names: string[];
      try {
        if (!(await inspectPath(directory)).isDirectory())
          throw new InvalidAvatarPack('需要形象目录');
        names = await readdir(directory);
      } catch (error) {
        if (missing(error)) return false;
        issues.push({ id: origin, reason: '无法读取形象目录' });
        return true;
      }
      for (const id of names.sort()) {
        if (!isAvatarId(id)) continue;
        try {
          const { descriptor, files } = await loadPack(
            path.join(directory, id),
            origin,
            id,
            this.options.decodeWebp,
          );
          if (ids.has(id)) throw new InvalidAvatarPack('形象 ID 已被使用');
          ids.add(id);
          packs.push(descriptor);
          for (const relative of avatarAssetPaths(descriptor.manifest)) {
            const file = files.get(relative);
            if (file) routes.set(id + '/' + relative, file);
          }
        } catch (error) {
          issues.push({
            id,
            reason: error instanceof InvalidAvatarPack ? error.message : '无法读取形象包',
          });
        }
      }
      return true;
    };
    for (const directory of this.builtinDirectories) {
      if (await addDirectory(directory, 'builtin')) break;
    }
    await addDirectory(this.userDirectory, 'user');
    this.catalog = { ...this.catalog, packs, issues };
    this.routes = routes;
    this.onChanged();
    return { ok: true, value: this.catalog };
  }
}
