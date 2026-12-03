import * as fs from 'node:fs';
import type * as fsPromises from 'node:fs/promises';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createFsTools } from './fs-tools.js';
import { testDirectories, testRuntime } from './test-helpers.js';

const afterExclusiveOpen = vi.hoisted(() => vi.fn<(name: string) => void>());
const afterDirectoryOpen = vi.hoisted(() => vi.fn<(name: string) => void>());
const afterWrite = vi.hoisted(() => vi.fn<() => Promise<void>>());
const beforeLink = vi.hoisted(() => vi.fn<(source: fs.PathLike, target: fs.PathLike) => void>());

vi.mock('node:fs', async (original) => {
  const actual = await original<typeof fs>();
  const openSync: typeof fs.openSync = (name, flags, mode) => {
    if (typeof name !== 'string') return actual.openSync(name, flags, mode);
    const fd = actual.openSync(name, flags, mode);
    try {
      if (flags === 'wx') afterExclusiveOpen(name);
      else afterDirectoryOpen(name);
      return fd;
    } catch (error) {
      actual.closeSync(fd);
      throw error;
    }
  };
  return {
    ...actual,
    openSync,
    writeFile(fd: number, bytes: Uint8Array, done: (error: unknown) => void) {
      actual.writeFile(fd, bytes, (error) => {
        if (error) done(error);
        else void Promise.resolve(afterWrite()).then(() => done(null), done);
      });
    },
  };
});

vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof fsPromises>();
  const link: typeof actual.link = (source, target) => {
    beforeLink(source, target);
    return actual.link(source, target);
  };
  return { ...actual, link };
});

let directories: Awaited<ReturnType<typeof testDirectories>>;
let runtime: Awaited<ReturnType<typeof testRuntime>>;

beforeEach(async () => {
  afterExclusiveOpen.mockReset();
  afterDirectoryOpen.mockReset();
  afterWrite.mockReset();
  beforeLink.mockReset();
  directories = await testDirectories();
  runtime = await testRuntime({ workspaceRoot: directories.root });
  runtime.register(createFsTools());
});

afterEach(async () => {
  runtime.close();
  await directories.close();
});

it('preserves a competing creation between the absence check and the hard link', async () => {
  const file = path.join(directories.root, 'note.txt');
  beforeLink.mockImplementationOnce((source, target) => {
    expect(target).toBe(file);
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.readFileSync(source, 'utf8')).toBe('agent');
    fs.writeFileSync(file, 'concurrent', { flag: 'wx' });
  });
  expect(await runtime.invoke('fs_write', { path: 'note.txt', content: 'agent' })).toMatchObject({
    ok: false,
    error: { code: 'conflict' },
  });
  expect(await readFile(file, 'utf8')).toBe('concurrent');
  expect(await readdir(directories.root)).toEqual(['note.txt']);
});

it.each(['directory', 'link'] as const)(
  'rejects replacement of a pinned ancestor by a %s',
  async (kind) => {
    const parent = path.join(directories.root, 'parent');
    const nested = path.join(parent, 'nested');
    const relative = path.join('parent', 'nested', 'note.txt');
    await mkdir(nested, { recursive: true });
    await writeFile(path.join(nested, 'note.txt'), 'original');
    const different = kind === 'directory' ? parent : directories.outside;
    afterDirectoryOpen.mockImplementation((name) => {
      if (name !== parent) return;
      fs.renameSync(parent, path.join(directories.root, 'moved'));
      fs.mkdirSync(path.join(different, 'nested'), { recursive: true });
      fs.writeFileSync(path.join(different, 'nested', 'note.txt'), 'replacement');
      if (kind === 'link')
        fs.symlinkSync(different, parent, process.platform === 'win32' ? 'junction' : 'dir');
    });
    expect(
      await runtime.invoke('fs_write', { path: relative, content: 'agent', append: true }),
    ).toMatchObject({
      ok: false,
      error: { code: 'conflict' },
    });
    expect(afterExclusiveOpen).not.toHaveBeenCalled();
    expect(await readdir(path.join(different, 'nested'))).toEqual(['note.txt']);
    expect(await readFile(path.join(different, 'nested', 'note.txt'), 'utf8')).toBe('replacement');
    expect(await readFile(path.join(directories.root, 'moved', 'nested', 'note.txt'), 'utf8')).toBe(
      'original',
    );
  },
);

it('preserves a replaced edit target and removes its own staging file', async () => {
  const original = path.join(directories.root, 'note.txt');
  const moved = path.join(directories.root, 'moved.txt');
  await writeFile(original, 'original');
  afterExclusiveOpen.mockImplementationOnce(() => {
    fs.renameSync(original, moved);
    fs.writeFileSync(original, 'concurrent');
  });
  expect(
    await runtime.invoke('fs_edit', { path: 'note.txt', target: 'original', replacement: 'edit' }),
  ).toMatchObject({
    ok: false,
    error: { code: 'conflict' },
  });
  expect(await readFile(moved, 'utf8')).toBe('original');
  expect(await readFile(original, 'utf8')).toBe('concurrent');
  expect((await readdir(directories.root)).sort()).toEqual(['moved.txt', 'note.txt']);
});

it('leaves a replacement at the staging path intact during failed cleanup', async () => {
  const original = path.join(directories.root, 'note.txt');
  const displaced = path.join(directories.root, 'displaced.tmp');
  await writeFile(original, 'original');
  let replacement: string | undefined;
  afterExclusiveOpen.mockImplementationOnce((name) => {
    replacement = name;
    fs.renameSync(name, displaced);
    fs.writeFileSync(name, 'replacement');
  });
  expect(await runtime.invoke('fs_write', { path: 'note.txt', content: 'agent' })).toMatchObject({
    ok: false,
    error: { code: 'conflict' },
  });
  expect(replacement).toBeDefined();
  expect(await readFile(replacement!, 'utf8')).toBe('replacement');
  expect(await readFile(displaced, 'utf8')).toBe('');
  expect(await readFile(original, 'utf8')).toBe('original');
});

it.each(['create', 'replace'] as const)(
  'does not %s the destination when policy changes during staging',
  async (operation) => {
    const file = path.join(directories.root, 'note.txt');
    const existing = operation === 'replace';
    if (existing) await writeFile(file, 'original');
    afterWrite.mockImplementationOnce(async () => {
      const entries = await readdir(directories.root);
      expect(entries.includes('note.txt')).toBe(existing);
      const temporary = entries.filter((name) => name !== 'note.txt');
      expect(temporary).toEqual([expect.stringMatching(/^\.agent-write-.*\.tmp$/u)]);
      expect(await readFile(path.join(directories.root, temporary[0]!), 'utf8')).toBe('agent');

      const { workspaceRoot, scope, approval, revision, policyEpoch } = runtime.policy.view();
      expect(
        await runtime.policy.update({
          workspaceRoot,
          scope,
          approval,
          networkPolicy: 'deny',
          expectedRevision: revision,
        }),
      ).toMatchObject({ ok: true });
      expect(runtime.policy.view().policyEpoch).toBe(policyEpoch + 1);
    });
    expect(await runtime.invoke('fs_write', { path: 'note.txt', content: 'agent' })).toMatchObject({
      ok: false,
      error: { code: 'cancelled' },
    });
    expect(beforeLink).not.toHaveBeenCalled();
    if (existing) expect(await readFile(file, 'utf8')).toBe('original');
    expect(await readdir(directories.root)).toEqual(existing ? ['note.txt'] : []);
  },
);
