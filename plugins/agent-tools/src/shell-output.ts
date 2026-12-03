import type { BigIntStats } from 'node:fs';
import { lstat, mkdir, open, realpath, unlink, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { KernelFault, type SecretRedactor } from '@pet/host-kernel';
import { errno } from './tool-helpers.js';
import { inside } from './workspace-path.js';

export type ShellOutputRedactor = Pick<SecretRedactor, 'containsBytes' | 'maxPatternBytes'>;
export type OutputStream = 'stdout' | 'stderr';

const inlineBytes = 16 * 1024;

interface SpillPath {
  readonly name: string;
  readonly stat: BigIntStats;
}

async function spillDirectories(root: string, directory: string): Promise<SpillPath[]> {
  if (!inside(root, directory)) throw new KernelFault('permission-denied');
  const relative = path.relative(root, directory);
  const parts = relative ? relative.split(path.sep) : [];
  const directories: SpillPath[] = [];
  let name = root;
  for (const part of ['', ...parts]) {
    name = path.join(name, part);
    let stat;
    try {
      stat = await lstat(name, { bigint: true });
    } catch (error) {
      if (!part || errno(error) !== 'ENOENT') throw error;
      try {
        await mkdir(name, { mode: 0o700 });
      } catch (error) {
        if (errno(error) !== 'EEXIST') throw error;
      }
      stat = await lstat(name, { bigint: true });
    }
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      path.relative(name, await realpath(name)) !== ''
    )
      throw new KernelFault('permission-denied');
    directories.push({ name, stat });
  }
  return directories;
}

async function verifySpillPath(entry: SpillPath): Promise<void> {
  const { name, stat } = entry;
  const current = await lstat(name, { bigint: true });
  if (
    current.isSymbolicLink() ||
    current.dev !== stat.dev ||
    current.ino !== stat.ino ||
    path.relative(name, await realpath(name)) !== ''
  )
    throw new KernelFault('conflict');
}

export class ShellOutput {
  #preview: { stream: OutputStream; bytes: Buffer }[] = [];
  #seen = 0;
  #tails = { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  #file: FileHandle | undefined;
  #spillFile: SpillPath | undefined;
  #directories: SpillPath[] = [];
  #lastLoggedStream: OutputStream | undefined;
  #writes: Promise<void> = Promise.resolve();

  constructor(
    private readonly workspaceRoot: string | null,
    private readonly directory: string,
    private readonly callId: string,
    private readonly redactor: ShellOutputRedactor,
  ) {
    if (!path.isAbsolute(directory) || !/^[\w-]{1,128}$/u.test(callId))
      throw new KernelFault('invalid-input');
  }

  append(stream: OutputStream, bytes: Buffer): Promise<void> {
    this.#writes = this.#writes.then(async () => {
      const joined = Buffer.concat([this.#tails[stream], bytes]);
      if (this.redactor.containsBytes(joined)) throw new KernelFault('permission-denied');
      const held = Math.max(0, this.redactor.maxPatternBytes - 1);
      const split = Math.max(0, joined.length - held);
      this.#tails[stream] = Buffer.from(joined.subarray(split));
      await this.write(stream, joined.subarray(0, split));
    });
    return this.#writes;
  }

  async finish(): Promise<void> {
    await this.#writes;
    for (const stream of ['stdout', 'stderr'] as const) {
      await this.write(stream, this.#tails[stream]);
      this.#tails[stream] = Buffer.alloc(0);
    }
    await this.#file?.close();
  }

  async discard(): Promise<void> {
    try {
      await this.#file?.close();
    } finally {
      if (this.#spillFile) {
        for (const entry of this.#directories) await verifySpillPath(entry);
        await verifySpillPath(this.#spillFile);
        await unlink(this.#spillFile.name);
      }
    }
  }

  snapshot(): { stdout: string; stderr: string; spillFile?: string } {
    const decode = (stream: OutputStream) => {
      const bytes = Buffer.concat(
        this.#preview.filter((part) => part.stream === stream).map((part) => part.bytes),
      );
      return new TextDecoder().decode(bytes, { stream: this.#seen > inlineBytes });
    };
    return {
      stdout: decode('stdout'),
      stderr: decode('stderr'),
      ...(this.#spillFile === undefined ? {} : { spillFile: this.#spillFile.name }),
    };
  }

  private async write(stream: OutputStream, bytes: Buffer): Promise<void> {
    if (bytes.length === 0) return;
    const previewSize = Math.max(0, Math.min(bytes.length, inlineBytes - this.#seen));
    this.#seen += bytes.length;
    if (!this.#file && this.#seen > inlineBytes) {
      if (!this.workspaceRoot) throw new KernelFault('not-ready');
      this.#directories = await spillDirectories(this.workspaceRoot, this.directory);
      for (const entry of this.#directories) await verifySpillPath(entry);
      const name = path.join(this.directory, this.callId + '.log');
      this.#file = await open(name, 'wx', 0o600);
      const stat = await this.#file.stat({ bigint: true });
      if (!stat.isFile() || stat.nlink !== 1n) throw new KernelFault('permission-denied');
      for (const entry of this.#directories) await verifySpillPath(entry);
      const spillFile = { name, stat };
      await verifySpillPath(spillFile);
      this.#spillFile = spillFile;
      for (const part of this.#preview) await this.writeLog(this.#file, part.stream, part.bytes);
    }
    if (previewSize > 0)
      this.#preview.push({ stream, bytes: Buffer.from(bytes.subarray(0, previewSize)) });
    if (this.#file) await this.writeLog(this.#file, stream, bytes);
  }

  private async writeLog(file: FileHandle, stream: OutputStream, bytes: Buffer): Promise<void> {
    if (this.#lastLoggedStream && this.#lastLoggedStream !== stream)
      await file.writeFile('\n[' + stream + ']\n');
    this.#lastLoggedStream = stream;
    await file.writeFile(bytes);
  }
}
