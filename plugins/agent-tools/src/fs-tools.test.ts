import { lstat, mkdir, readFile, readdir, symlink, truncate, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { COMPANION_MATERIAL_IMAGE_MAX_BYTES, JSON_MAX_BYTES } from '@pet/contracts';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createFsTools } from './fs-tools.js';
import { testDirectories, testRuntime } from './test-helpers.js';

const tools = createFsTools();
const read = tools.find((entry) => entry.name === 'fs_read')!;
const write = tools.find((entry) => entry.name === 'fs_write')!;
let directories: Awaited<ReturnType<typeof testDirectories>>;
let runtime: Awaited<ReturnType<typeof testRuntime>>;

beforeEach(async () => {
  directories = await testDirectories();
  runtime = await testRuntime({ workspaceRoot: directories.root });
  runtime.register(tools);
});

afterEach(async () => {
  runtime.close();
  await directories.close();
});

it('reads inclusive UTF-8 line ranges and bounds escaped JSON output at 64 KiB', async () => {
  const file = path.join(directories.root, 'notes.txt');
  await writeFile(file, '第一行\r\nsecond\r\nthird\n');
  expect(await runtime.invoke('fs_read', { path: 'notes.txt', startLine: 2, endLine: 2 })).toEqual({
    ok: true,
    value: { path: file, text: 'second', startLine: 2, truncated: false },
  });
  await writeFile(file, '“\\\t”'.repeat(30_000));
  const large = await runtime.invoke('fs_read', { path: 'notes.txt' });
  expect(large).toMatchObject({ ok: true, value: { truncated: true } });
  if (!large.ok) throw new Error(large.error.code);
  expect(large.value).toHaveProperty('text', expect.stringMatching(/\[truncated\]$/u));
  expect(Buffer.byteLength(JSON.stringify(large.value))).toBeLessThanOrEqual(JSON_MAX_BYTES);
});

it('returns verified image bytes and rejects fake and oversized images', async () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/6X8Ly0AAAAASUVORK5CYII=',
    'base64',
  );
  const file = path.join(directories.root, 'image.png');
  await writeFile(file, png);
  expect(await runtime.invoke('fs_read', { path: 'image.png' })).toEqual({
    ok: true,
    value: { path: file, mediaType: 'image/png', sizeBytes: png.length },
    images: [{ mediaType: 'image/png', bytes: new Uint8Array(png) }],
  });
  await truncate(file, COMPANION_MATERIAL_IMAGE_MAX_BYTES + 1);
  expect(await runtime.invoke('fs_read', { path: 'image.png' })).toMatchObject({
    ok: false,
    error: { code: 'quota-exceeded' },
  });
  await writeFile(file, 'this file is text');
  expect(await runtime.invoke('fs_read', { path: 'image.png' })).toMatchObject({
    ok: false,
    error: { code: 'invalid-input' },
  });
});

it('classifies explicit outside paths and refuses traversal and symlink or junction escapes', async () => {
  const outside = path.join(directories.outside, 'private.txt');
  await writeFile(outside, 'outside');
  const link = path.join(directories.root, 'escape');
  await symlink(directories.outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  expect((await lstat(link)).isSymbolicLink()).toBe(true);
  expect(await read.classify({ path: outside }, runtime.context)).toMatchObject({
    riskTier: 'read-outside',
  });
  expect(
    await write.classify({ path: outside, content: 'changed' }, runtime.context),
  ).toMatchObject({
    riskTier: 'write-outside',
  });
  for (const request of [outside, '../outside/private.txt', 'escape/private.txt']) {
    expect(await runtime.invoke('fs_read', { path: request })).toMatchObject({
      ok: false,
      error: { code: 'permission-denied' },
    });
    expect(await runtime.invoke('fs_write', { path: request, content: 'changed' })).toMatchObject({
      ok: false,
      error: { code: 'permission-denied' },
    });
  }
  const full = await testRuntime({
    workspaceRoot: directories.root,
    scope: 'full-access',
    approval: 'never',
  });
  full.register(tools);
  try {
    expect(await full.invoke('fs_read', { path: outside })).toMatchObject({
      ok: true,
      value: { text: 'outside' },
    });
    expect(await full.invoke('fs_read', { path: 'escape/private.txt' })).toMatchObject({
      ok: false,
      error: { code: 'permission-denied' },
    });
  } finally {
    full.close();
  }
  expect(await readFile(outside, 'utf8')).toBe('outside');
});

it('returns workspace guidance before any filesystem action when a workspace is required', async () => {
  const empty = await testRuntime({ workspaceRoot: null, scope: 'read-only', approval: 'ask' });
  empty.register(tools);
  try {
    const args = { path: directories.outside, content: 'test' };
    const assessment = await write.classify(args, empty.context);
    expect(assessment).toHaveProperty('summary', expect.stringMatching(/choose a workspace/iu));
    for (const result of [
      await write.execute(args, empty.context, assessment),
      await empty.invoke('fs_write', args),
    ])
      expect(result).toMatchObject({
        ok: false,
        error: { code: 'not-ready' },
        reason: expect.stringMatching(/choose a workspace/iu),
      });
  } finally {
    empty.close();
  }
});

it('lists a bounded depth and excludes default and caller-selected directory names', async () => {
  for (const directory of ['nested/deeper', 'node_modules', '.git', 'ignored'])
    await mkdir(path.join(directories.root, directory), { recursive: true });
  await writeFile(path.join(directories.root, 'nested', 'item.txt'), 'inside');
  await writeFile(path.join(directories.root, 'nested', 'deeper', 'hidden.txt'), 'too deep');
  expect(await runtime.invoke('fs_list', { exclude: ['ignored'] })).toMatchObject({
    ok: true,
    value: {
      entries: expect.arrayContaining([
        { path: 'nested', kind: 'directory' },
        { path: 'nested/deeper', kind: 'directory' },
        { path: 'nested/item.txt', kind: 'file' },
      ]),
      truncated: false,
    },
  });
  const listing = await runtime.invoke('fs_list', { exclude: ['ignored'] });
  expect(listing).toHaveProperty('value.entries.length', 3);
  expect(await runtime.invoke('fs_list', { limit: 1 })).toMatchObject({
    ok: true,
    value: { truncated: true },
  });
});

it('finds literal and regex matches, skips binary and large files, and truncates long lines', async () => {
  await writeFile(
    path.join(directories.root, 'text.md'),
    'first\nToken-42 ' + '×'.repeat(800) + '\nlast',
  );
  await writeFile(
    path.join(directories.root, 'binary'),
    Buffer.from([0, ...Buffer.from('Token-42')]),
  );
  const large = path.join(directories.root, 'oversized');
  await writeFile(large, 'Token-42');
  await truncate(large, 1024 * 1024 + 1);
  for (const args of [
    { query: 'Token-42' },
    { query: 'token-[0-9]+', regex: true, caseSensitive: false },
  ]) {
    expect(await runtime.invoke('fs_search', args)).toMatchObject({
      ok: true,
      value: {
        matches: [
          {
            path: 'text.md',
            line: 2,
            text: expect.stringMatching(/^Token-42 .*?\n\[truncated\]$/su),
          },
        ],
        truncated: false,
      },
    });
  }
  await writeFile(path.join(directories.root, 'many.txt'), 'match\n'.repeat(110));
  const matches = await runtime.invoke('fs_search', { query: 'match' });
  expect(matches).toMatchObject({ ok: true, value: { truncated: true } });
  expect(matches).toHaveProperty('value.matches.length', 100);
});

it('can cancel a backtracking search while the main thread stays responsive', async () => {
  await writeFile(path.join(directories.root, 'text.txt'), 'a'.repeat(40_000) + '!');
  const result = runtime.invoke('fs_search', { query: '^(a+)+$', regex: true });
  const timer = setTimeout(() => runtime.controller.abort(), 150);
  try {
    expect(await result).toMatchObject({ ok: false, error: { code: 'cancelled' } });
  } finally {
    clearTimeout(timer);
  }
});

it('creates parent directories and atomically applies exact edits with literal replacements', async () => {
  const request = { path: 'nested/deeper/note.txt', content: 'a\r\nrepeat repeat' };
  expect(await runtime.invoke('fs_write', request)).toMatchObject({
    ok: true,
    value: { bytesWritten: 16 },
  });
  const file = path.join(directories.root, request.path);
  expect(await readFile(file, 'utf8')).toBe(request.content);
  expect(
    await runtime.invoke('fs_edit', { path: request.path, target: 'none', replacement: 'x' }),
  ).toMatchObject({ ok: false, error: { code: 'invalid-input' } });
  const edit = { path: request.path, target: 'repeat', replacement: '$&' };
  expect(await runtime.invoke('fs_edit', edit)).toMatchObject({
    ok: false,
    error: { code: 'conflict' },
  });
  expect(await readFile(file, 'utf8')).toBe(request.content);
  expect(await runtime.invoke('fs_edit', { ...edit, replaceAll: true })).toMatchObject({
    ok: true,
    value: { replacements: 2 },
  });
  expect(await readFile(file, 'utf8')).toBe('a\r\n$& $&');
  expect(await readdir(path.dirname(file))).toEqual(['note.txt']);
});

it('accepts 48 KiB of UTF-8 through the registry and refuses a 50 KiB chunk', async () => {
  const content = '雪'.repeat(16 * 1024);
  expect(await runtime.invoke('fs_write', { path: 'write.txt', content })).toMatchObject({
    ok: true,
    value: { bytesWritten: 48 * 1024 },
  });
  expect(
    await runtime.invoke('fs_write', { path: 'large.txt', content: 'x'.repeat(50 * 1024) }),
  ).toMatchObject({
    ok: false,
    error: { code: 'quota-exceeded' },
  });
  expect(await readdir(directories.root)).toEqual(['write.txt']);
  expect(await readFile(path.join(directories.root, 'write.txt'), 'utf8')).toBe(content);
});

it('appends chunks up to the 256 KiB file limit', async () => {
  const append = (content: string) =>
    runtime.invoke('fs_write', { path: 'chunks.txt', content, append: true });
  const expected = [];
  for (const character of '12345') {
    const chunk = character.repeat(48 * 1024);
    expect(await append(chunk)).toMatchObject({ ok: true, value: { bytesWritten: 48 * 1024 } });
    expected.push(chunk);
  }
  const tail = 'x'.repeat(16 * 1024);
  expect(await append(tail)).toMatchObject({ ok: true });
  expected.push(tail);
  expect(await append('y')).toMatchObject({ ok: false, error: { code: 'quota-exceeded' } });
  expect(await readFile(path.join(directories.root, 'chunks.txt'), 'utf8')).toBe(expected.join(''));
});

it('refuses an inside symbolic link or junction leaf on writes', async () => {
  const link = path.join(directories.root, 'link.txt');
  const file = path.join(directories.root, 'inside.txt');
  await writeFile(file, 'original');
  if (process.platform === 'win32') {
    const inside = path.join(directories.root, 'nested');
    await mkdir(inside);
    await symlink(inside, link, 'junction');
  } else {
    await symlink(file, link, 'file');
    expect(await runtime.invoke('fs_read', { path: 'link.txt' })).toMatchObject({ ok: true });
  }
  expect(await runtime.invoke('fs_write', { path: 'link.txt', content: 'new' })).toMatchObject({
    ok: false,
    error: { code: 'permission-denied' },
  });
  expect(await readFile(file, 'utf8')).toBe('original');
});
