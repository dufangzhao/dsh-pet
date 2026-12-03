import * as fs from 'node:fs';
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  rm,
  symlink,
  link,
  rename,
  truncate,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { crc32, deflateRawSync, deflateSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type AvatarPackManifest } from '@pet/contracts';
import { KernelFault } from '@pet/host-kernel';
import { AvatarRegistry } from './avatar-registry.js';
import { AVATAR_RIG_FILE_LIMIT, InvalidAvatarPack, avatarZipFiles } from './avatar-zip.js';

let root: string;
let user: string;
let builtin: string;
let assets: string;
let registry: AvatarRegistry;
const changed = vi.fn();
const image = png(320, 320);

function png(
  width: number,
  height: number,
  {
    filter = 0,
    rgb = false,
    alpha = 'mixed',
  }: {
    filter?: number;
    rgb?: boolean;
    alpha?: 'mixed' | 'transparent' | 'opaque';
  } = {},
): Buffer {
  const chunk = (name: string, data: Buffer) => {
    const bytes = Buffer.alloc(12 + data.length);
    bytes.writeUInt32BE(data.length);
    bytes.write(name, 4);
    data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, 8 + data.length)), 8 + data.length);
    return bytes;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = rgb ? 2 : 6;
  const channels = rgb ? 3 : 4;
  const stride = width * channels + 1;
  const rows = Buffer.alloc(stride * height);
  rows[0] = filter;
  if (!rgb && alpha === 'mixed') rows[4] = 255;
  if (!rgb && alpha === 'opaque') {
    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) rows[row * stride + col * channels + 4] = 255;
    }
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function manifest(id: string): AvatarPackManifest {
  const base = registry.list().packs.find((pack) => pack.manifest.id === 'minimal');
  if (!base) throw new Error('Missing built-in avatar');
  return {
    ...base.manifest,
    id,
    renderer: 'sprite',
    preview: 'assets/预览.png',
    states: {
      idle: {
        src: 'assets/预览.png',
        frameWidth: 320,
        frameHeight: 320,
        frames: 1,
        fps: 1,
        loop: true,
      },
    },
  };
}

async function fixture(directory: string, id: string): Promise<void> {
  await mkdir(path.join(directory, 'assets'), { recursive: true });
  await writeFile(path.join(directory, 'avatar.json'), JSON.stringify(manifest(id)));
  await writeFile(path.join(directory, 'assets', '预览.png'), image);
}

it('installs only a strict workspace descendant and checks authority before publishing', async () => {
  const workspace = path.join(root, 'workspace');
  const pack = path.join(workspace, 'pack');
  const outside = path.join(root, 'workspace-other', 'pack');
  await fixture(pack, 'workspace-pack');
  await fixture(outside, 'outside-pack');
  const current = async () => {};
  const denied = { ok: false, error: { code: 'permission-denied' } };
  expect(await registry.importDirectory(workspace, workspace, current)).toMatchObject(denied);
  expect(await registry.importDirectory(outside, workspace, current)).toMatchObject(denied);
  const link = path.join(workspace, 'linked-pack');
  await symlink(outside, link, 'junction');
  expect(await registry.importDirectory(link, workspace, current)).toMatchObject(denied);
  const check = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new KernelFault('stale-owner'));
  expect(await registry.importDirectory(pack, workspace, check)).toMatchObject({
    ok: false,
    error: { code: 'stale-owner' },
  });
  expect(registry.list().packs.map(({ manifest }) => manifest.id)).not.toContain('workspace-pack');
  expect(await registry.importDirectory(pack, workspace, current)).toEqual({
    ok: true,
    value: 'workspace-pack',
  });
  expect(
    registry.list().packs.find(({ manifest }) => manifest.id === 'workspace-pack')?.origin,
  ).toBe('user');
});

function puppetManifest(id: string, src: string): AvatarPackManifest {
  return { ...manifest(id), renderer: 'puppet', states: {}, rig: { src, stateMachine: 'pet' } };
}

const rigHeader = Buffer.from([0x4f, 0x42, 0x4e, 0x42, 1, 0]);

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'pet-avatars-'));
  user = path.join(root, 'userdata', 'avatars');
  builtin = path.join(root, 'dist', 'avatars');
  assets = path.join(root, 'assets', 'avatars');
  changed.mockClear();
  registry = new AvatarRegistry(user, [builtin, assets], changed);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('desktop avatar registry', () => {
  it('keeps both SVG figures and uses assets only if the built directory is absent', async () => {
    await fixture(path.join(assets, 'dafeiyu'), 'dafeiyu');
    await registry.refresh();
    expect(registry.list().packs.map(({ manifest, origin }) => [manifest.id, origin])).toEqual([
      ['minimal', 'builtin'],
      ['round', 'builtin'],
      ['dafeiyu', 'builtin'],
    ]);
    await fixture(path.join(builtin, 'dist-pack'), 'dist-pack');
    await registry.refresh();
    expect(registry.list().packs.map(({ manifest }) => manifest.id)).toEqual([
      'minimal',
      'round',
      'dist-pack',
    ]);
    expect(changed).toHaveBeenCalledTimes(2);
    expect(await registry.remove('dist-pack')).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
  });

  it('whitelists only validated referenced files and revokes the URLs after removal', async () => {
    const selection = path.join(root, 'selected-folder');
    await fixture(selection, 'custom');
    await writeFile(path.join(selection, 'notes.png'), 'not a referenced asset');
    await expect(registry.importFolder(selection)).resolves.toMatchObject({ ok: true });
    const pack = registry.list().packs.find(({ manifest }) => manifest.id === 'custom');
    expect(pack).toMatchObject({
      origin: 'user',
      previewUrl: 'pet-avatar://pack/custom/assets/%E9%A2%84%E8%A7%88.png',
    });
    const url = pack?.previewUrl ?? '';
    const response = await registry.serve(url);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/png');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(image);
    expect(await readFile(path.join(user, 'custom', 'assets', '预览.png'))).toEqual(image);
    for (const value of [
      'pet-avatar://pack/custom/notes.png',
      'pet-avatar://pack/custom/avatar.json',
      'pet-avatar://pack/custom/assets/../notes.png',
      'pet-avatar://pack/custom/%2e%2e/notes.png',
      'pet-avatar://pack/custom/assets%2f%E9%A2%84%E8%A7%88.png',
      url + '?ignored=1',
      url.replace('//pack/', '//other/'),
    ])
      expect((await registry.serve(value)).status).toBe(404);
    expect((await registry.serve(url, 'POST')).status).toBe(404);
    await writeFile(path.join(selection, 'notes.png'), 'updated');
    await expect(registry.importFolder(selection)).resolves.toMatchObject({ ok: true });
    expect(await readFile(path.join(user, 'custom', 'notes.png'), 'utf8')).toBe('updated');
    expect(await readdir(user)).toEqual(['custom']);
    await expect(registry.remove('custom')).resolves.toMatchObject({ ok: true });
    expect((await registry.serve(url)).status).toBe(404);
    expect(await readFile(path.join(selection, 'assets', '预览.png'))).toEqual(image);
  });

  it('reports missing, symlinked, hardlinked, oversized and duplicate installed packs', async () => {
    const broken = path.join(user, 'broken');
    const large = path.join(user, 'large');
    const total = path.join(user, 'total');
    const linked = path.join(user, 'linked');
    const hardlinked = path.join(user, 'hardlinked');
    for (const id of ['broken', 'large', 'total', 'hardlinked', 'minimal'])
      await fixture(path.join(user, id), id);
    await rm(path.join(broken, 'assets', '预览.png'));
    await truncate(path.join(large, 'assets', '预览.png'), 2 * 1024 * 1024 + 1);
    for (let index = 0; index < 8; index++) {
      const file = path.join(total, 'extra-' + index);
      await writeFile(file, '');
      await truncate(file, 2 * 1024 * 1024);
    }
    await symlink(broken, linked, 'junction');
    await link(
      path.join(hardlinked, 'assets', '预览.png'),
      path.join(root, 'hard-link-outside-pack.png'),
    );
    await registry.refresh();
    expect(registry.list().issues.map(({ id }) => id)).toEqual([
      'broken',
      'hardlinked',
      'large',
      'linked',
      'minimal',
      'total',
    ]);
    expect(registry.list().packs.map(({ manifest }) => manifest.id)).toEqual(['minimal', 'round']);
  });

  it('imports a JSON rig and revokes the read when the installed file changes', async () => {
    const selection = path.join(root, 'selected-rig');
    await fixture(selection, 'puppet');
    const relative = 'assets/pet.obone';
    const data = Buffer.from(JSON.stringify({ skeleton: {}, stateMachines: [] }));
    await writeFile(
      path.join(selection, 'avatar.json'),
      JSON.stringify(puppetManifest('puppet', relative)),
    );
    await writeFile(path.join(selection, relative), data);
    await expect(registry.importFolder(selection)).resolves.toMatchObject({ ok: true });
    await expect(registry.readRig('puppet')).resolves.toEqual({
      ok: true,
      value: Uint8Array.from(data),
    });
    const pack = registry.list().packs.find(({ manifest }) => manifest.id === 'puppet');
    expect(Object.keys(pack?.assetUrls ?? {})).toEqual(['assets/预览.png']);
    expect((await registry.serve('pet-avatar://pack/puppet/' + relative)).status).toBe(404);
    expect((await registry.serve(pack?.previewUrl ?? '')).status).toBe(200);
    await expect(registry.readRig('minimal')).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });

    const installed = path.join(user, 'puppet', relative);
    await rename(installed, installed + '.old');
    await writeFile(installed, data);
    await expect(registry.readRig('puppet')).resolves.toMatchObject({
      ok: false,
      error: { code: 'unavailable' },
    });
  });

  it.each([
    ['pet.obonb', Buffer.from('other data')],
    ['pet.obonb', rigHeader.subarray(0, 5)],
    ['pet.obonb', Buffer.from([0x4f, 0x42, 0x4e, 0x42, 2, 0])],
    ['pet.obone', Buffer.from('{"skeleton":{},"stateMachines":{}}')],
    ['pet.obone', Buffer.from('{"stateMachines":[]}')],
    ['pet.obone', Buffer.from('{invalid JSON')],
  ] as const)('rejects malformed rig %s (%j)', async (name, data) => {
    const selection = path.join(root, 'selected-rig');
    await fixture(selection, 'puppet');
    await writeFile(
      path.join(selection, 'avatar.json'),
      JSON.stringify(puppetManifest('puppet', name)),
    );
    await writeFile(path.join(selection, name), data);
    await expect(registry.importFolder(selection)).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    expect(registry.list().issues).toEqual([
      { id: 'puppet', reason: `形象骨骼资源格式无效：${name}` },
    ]);
  });

  it('rechecks links when serving previously approved assets', async () => {
    const directory = path.join(user, 'custom');
    await fixture(directory, 'custom');
    await registry.refresh();
    const url =
      registry.list().packs.find(({ manifest }) => manifest.id === 'custom')?.previewUrl ?? '';
    const external = path.join(root, 'external');
    await mkdir(external);
    await writeFile(path.join(external, '预览.png'), 'outside');
    await rm(path.join(directory, 'assets'), { recursive: true });
    await symlink(external, path.join(directory, 'assets'), 'junction');
    expect((await registry.serve(url)).status).toBe(404);
  });

  it.each([
    { bytes: Buffer.from('preview'), reason: '不是有效图片' },
    { bytes: image.subarray(0, -13), reason: '不是有效图片' },
    { bytes: png(320, 320, { filter: 5 }), reason: '不是有效图片' },
    { bytes: png(319, 320), reason: '尺寸不符' },
  ])(
    'rejects an invalid referenced image during refresh, folder import and ZIP import',
    async ({ bytes, reason }) => {
      const selection = path.join(root, 'selected');
      await fixture(selection, 'invalid');
      await writeFile(path.join(selection, 'assets', '预览.png'), bytes);
      const invalid = { ok: false, error: { code: 'invalid-input' } };
      expect(await registry.importFolder(selection)).toMatchObject(invalid);
      expect(registry.list().issues).toEqual([
        { id: 'invalid', reason: expect.stringContaining(reason) },
      ]);
      const archive = path.join(root, 'invalid.zip');
      await writeFile(
        archive,
        zip([
          ['avatar.json', Buffer.from(JSON.stringify(manifest('invalid')))],
          ['assets/预览.png', bytes],
        ]),
      );
      expect(await registry.importZip(archive)).toMatchObject(invalid);
      expect(await readdir(user)).toEqual([]);

      await rename(selection, path.join(user, 'invalid'));
      expect(await registry.refresh()).toMatchObject({ ok: true });
      expect(registry.list().issues).toEqual([
        { id: 'invalid', reason: expect.stringContaining(reason) },
      ]);
      expect(registry.list().packs.map((pack) => pack.manifest.id)).toEqual(['minimal', 'round']);
    },
  );

  it.each([
    ['RGB without tRNS', png(320, 320, { rgb: true })],
    ['fully opaque RGBA', png(320, 320, { alpha: 'opaque' })],
    ['fully transparent RGBA', png(320, 320, { alpha: 'transparent' })],
  ])('rejects a PNG with %s at the folder import boundary', async (_format, bytes) => {
    const selection = path.join(root, 'selected');
    await fixture(selection, 'invalid');
    await writeFile(path.join(selection, 'assets', '预览.png'), bytes);
    expect(await registry.importFolder(selection)).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    expect(await readdir(user)).toEqual([]);
  });

  it('rejects PNG data with a CRC mismatch or damaged compressed pixels', async () => {
    const selection = path.join(root, 'selected');
    await fixture(selection, 'custom');
    const filename = path.join(selection, 'assets', '预览.png');
    const broken = Buffer.from(image);
    const idatCrc = 41 + broken.readUInt32BE(33);
    broken.writeUInt8(broken.readUInt8(41) ^ 0xff, 41);
    await writeFile(filename, broken);
    expect(await registry.importFolder(selection)).toMatchObject({ ok: false });

    broken.writeUInt32BE(crc32(broken.subarray(37, idatCrc)), idatCrc);
    await writeFile(filename, broken);
    expect(await registry.importFolder(selection)).toMatchObject({ ok: false });
    expect(await readdir(user)).toEqual([]);
  });

  it('rejects truncated WebP containers and defers plausible frame headers to the pixel decoder', async () => {
    const selection = path.join(root, 'selected');
    await fixture(selection, 'custom');
    const source = manifest('custom');
    source.preview = 'preview.webp';
    source.states = {
      idle: { src: source.preview, frameWidth: 16, frameHeight: 16, frames: 1, fps: 1, loop: true },
    };
    await writeFile(path.join(selection, 'avatar.json'), JSON.stringify(source));
    const filename = path.join(selection, source.preview);
    const valid = Buffer.from(
      'UklGRiQAAABXRUJQVlA4TBcAAAAvD8ADEA8wZCMwFgMf8BiEiP4HQAAAAAA=',
      'base64',
    );
    const decodeWebp = vi.fn(async (frames: readonly { bytes: Buffer }[]) =>
      frames.every(({ bytes }) => bytes.equals(valid)),
    );
    registry = new AvatarRegistry(user, [], changed, { decodeWebp });

    await writeFile(filename, valid.subarray(0, -2));
    expect(await registry.importFolder(selection)).toMatchObject({ ok: false });
    expect(decodeWebp).not.toHaveBeenCalled();

    const broken = Buffer.from(valid);
    broken.fill(0xff, 25, 43);
    await writeFile(filename, broken);
    expect(await registry.importFolder(selection)).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    expect(decodeWebp).toHaveBeenCalledWith([{ bytes: broken, width: 16, height: 16 }]);
    expect(await readdir(user)).toEqual([]);

    await writeFile(filename, valid);
    registry = new AvatarRegistry(user, []);
    expect(await registry.importFolder(selection)).toMatchObject({ ok: false });
    registry = new AvatarRegistry(user, [], changed, { decodeWebp });
    expect(await registry.importFolder(selection)).toMatchObject({ ok: true });
  });

  it('refuses a staging parent replaced by a junction just before opening the output file', async () => {
    const selection = path.join(root, 'selected');
    const external = path.join(root, 'external');
    await fixture(selection, 'custom');
    await mkdir(external);
    await writeFile(path.join(external, 'keep.txt'), 'untouched');
    let swapped = false;
    registry = new AvatarRegistry(user, [], changed, {
      mutationFs: {
        ...fs,
        beforeMutation(operation, absolute) {
          if (operation !== 'write' || path.basename(absolute) !== '预览.png') return;
          const parent = path.dirname(absolute);
          fs.renameSync(parent, path.join(root, 'staged-assets'));
          fs.symlinkSync(external, parent, 'junction');
          swapped = true;
        },
      },
    });
    expect(await registry.importFolder(selection)).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    expect(swapped).toBe(true);
    expect(await readdir(external)).toEqual(['keep.txt']);
    expect(await readFile(path.join(external, 'keep.txt'), 'utf8')).toBe('untouched');
  });

  it('refuses a replacement when the install destination becomes a junction after tombstoning', async () => {
    const selection = path.join(root, 'selected');
    const external = path.join(root, 'external');
    const destination = path.join(user, 'custom');
    await fixture(selection, 'custom');
    await fixture(destination, 'custom');
    await mkdir(external);
    await writeFile(path.join(external, 'keep.txt'), 'untouched');
    let swapped = false;
    registry = new AvatarRegistry(user, [], changed, {
      mutationFs: {
        ...fs,
        beforeMutation(operation, absolute) {
          if (operation !== 'move' || absolute !== destination || swapped) return;
          fs.symlinkSync(external, destination, 'junction');
          swapped = true;
        },
      },
    });
    expect(await registry.importFolder(selection)).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    expect(swapped).toBe(true);
    const tombstone = (await readdir(user)).find((name) => name.startsWith('.removed-'));
    expect(tombstone).toBeDefined();
    expect(await readFile(path.join(user, tombstone ?? '', 'assets', '预览.png'))).toEqual(image);
    expect(await readdir(external)).toEqual(['keep.txt']);
    expect(await readFile(path.join(external, 'keep.txt'), 'utf8')).toBe('untouched');
  });

  it('restores the tombstoned pack if moving the replacement fails and the destination is free', async () => {
    const selection = path.join(root, 'selected');
    const installed = path.join(user, 'custom');
    await fixture(selection, 'custom');
    await fixture(installed, 'custom');
    await writeFile(path.join(installed, 'original.txt'), 'original');
    let interrupted = false;
    registry = new AvatarRegistry(user, [], changed, {
      mutationFs: {
        ...fs,
        beforeMutation(operation, absolute) {
          if (operation !== 'move' || absolute !== installed || interrupted) return;
          interrupted = true;
          throw new Error('Fixture interrupted the move');
        },
      },
    });
    expect(await registry.importFolder(selection)).toMatchObject({ ok: false });
    expect(interrupted).toBe(true);
    expect(await readdir(user)).toEqual(['custom']);
    expect(await readFile(path.join(installed, 'original.txt'), 'utf8')).toBe('original');
  });

  it('stops tombstone cleanup if a confirmed child directory is swapped for a junction', async () => {
    const external = path.join(root, 'external');
    await fixture(path.join(user, 'custom'), 'custom');
    await mkdir(external);
    await writeFile(path.join(external, '预览.png'), 'untouched');
    let swapped = false;
    registry = new AvatarRegistry(user, [], changed, {
      mutationFs: {
        ...fs,
        beforeMutation(operation, absolute) {
          if (operation !== 'unlink' || path.basename(absolute) !== '预览.png') return;
          const parent = path.dirname(absolute);
          fs.renameSync(parent, path.join(root, 'original-assets'));
          fs.symlinkSync(external, parent, 'junction');
          swapped = true;
        },
      },
    });
    await registry.refresh();
    expect(await registry.remove('custom')).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    expect(swapped).toBe(true);
    expect(await readdir(user)).toEqual([expect.stringMatching(/^\.removed-/)]);
    expect(await readdir(external)).toEqual(['预览.png']);
    expect(await readFile(path.join(external, '预览.png'), 'utf8')).toBe('untouched');
  });

  it('rejects junctions in import sources and replaced installed paths without touching their targets', async () => {
    const outside = path.join(root, 'outside');
    await fixture(outside, 'custom');
    const selectLink = path.join(root, 'link');
    await symlink(outside, selectLink, 'junction');
    const invalid = { ok: false, error: { code: 'invalid-input' } };
    expect(await registry.importFolder(selectLink)).toMatchObject(invalid);

    expect(await registry.importFolder(outside)).toMatchObject({ ok: true });
    const installed = path.join(user, 'custom');
    await rename(installed, path.join(root, 'original'));
    await symlink(outside, installed, 'junction');
    expect(await registry.remove('custom')).toMatchObject(invalid);
    expect(await registry.importFolder(outside)).toMatchObject(invalid);
    expect(await readFile(path.join(outside, 'assets', '预览.png'))).toEqual(image);
    expect(await readdir(user)).toEqual(['custom']);
  });

  it('refuses a redirected profile parent before creating a staging directory', async () => {
    const outside = path.join(root, 'outside');
    const selection = path.join(root, 'selected');
    await mkdir(outside);
    await fixture(selection, 'custom');
    await symlink(outside, path.dirname(user), 'junction');
    expect(await registry.importFolder(selection)).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    expect(await readdir(outside)).toEqual([]);
  });

  it.each([
    [
      'filtered RGBA PNG',
      'sprite.png',
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAFklEQVR4nGNkYGD4AMQCTAxQwAJjAAAXPgEIyUOJSAAAAABJRU5ErkJggg==',
        'base64',
      ),
    ],
    [
      'PNG RGB with tRNS',
      'sprite.png',
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAABnRSTlMAoACwAMBAu6SnAAAAEklEQVR4nGNYsOGAopIyAwoFAFSxB2NMEvvnAAAAAElFTkSuQmCC',
        'base64',
      ),
    ],
    [
      'PNG RGBA with 16-bit alpha 0 and 1',
      'sprite.png',
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADEAYAAADpegLCAAAAEklEQVR4nGNggIL/EIqRgaAAAEseAwFQPMW3AAAAAElFTkSuQmCC',
        'base64',
      ),
    ],
    [
      'VP8L',
      'sprite.webp',
      Buffer.from('UklGRiIAAABXRUJQVlA4TBUAAAAvAYAAEA8Q8x/zHwyFAAKgoInof/QA', 'base64'),
    ],
    [
      'VP8X',
      'sprite.webp',
      Buffer.from(
        'UklGRl4AAABXRUJQVlA4WAoAAAAQAAAAAQAAAgAAQUxQSAcAAAAAAP//////AFZQOCAwAAAA0AEAnQEqAgADAAFAJiWgAnS6AfgAA7AA/vLrf/zYFc1z7/f/0uD9Lg/S4P/SkAAA',
        'base64',
      ),
    ],
    [
      'SVG',
      'sprite.svg',
      Buffer.from(
        '<?xml version="1.0"?>\n<!-- preview -->\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 3"><path d="M0,0h2v3z"/></svg>',
      ),
    ],
  ] as const)('reads dimensions for a referenced %s asset', async (_format, src, bytes) => {
    const decodeWebp = vi.fn(async () => true);
    registry = new AvatarRegistry(user, [], changed, { decodeWebp });
    const selection = path.join(root, 'selected');
    await mkdir(selection);
    const data: AvatarPackManifest = {
      ...manifest('custom'),
      preview: src,
      states: { idle: { src, frameWidth: 2, frameHeight: 3, frames: 1, fps: 1, loop: true } },
    };
    await writeFile(path.join(selection, src), bytes);
    await writeFile(path.join(selection, 'avatar.json'), JSON.stringify(data));
    expect(await registry.importFolder(selection)).toMatchObject({ ok: true });
    expect(decodeWebp.mock.calls.length > 0).toBe(src.endsWith('.webp'));
  });

  it.each([
    [
      'external href',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 3"><image href="//example.com/a.png"/></svg>',
    ],
    [
      'split style CDATA @import',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 3"><style>@imp<![CDATA[ort "//example.com/a.css";]]></style></svg>',
    ],
    [
      'uppercase XMLNS script URL',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 3"><rect XMLNS="javascript:alert(1)"/></svg>',
    ],
    [
      'escaped CSS presentation attribute URL',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 3"><rect fill="\\75 rl(sibling.svg#gradient)"/></svg>',
    ],
    [
      'CSS-commented presentation attribute URL',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 3"><rect filter="/*x*/url(sibling.svg#f)"/></svg>',
    ],
    ['missing dimensions', '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0,0h2v3z"/></svg>'],
  ])('rejects unsafe or sizeless SVG pack on import (%s)', async (_label, markup) => {
    registry = new AvatarRegistry(user, [], changed);
    const selection = path.join(root, 'unsafe-svg');
    await mkdir(selection);
    const data: AvatarPackManifest = {
      ...manifest('custom'),
      preview: 'sprite.svg',
      states: {
        idle: { src: 'sprite.svg', frameWidth: 2, frameHeight: 3, frames: 1, fps: 1, loop: true },
      },
    };
    await writeFile(path.join(selection, 'sprite.svg'), Buffer.from(markup, 'utf8'));
    await writeFile(path.join(selection, 'avatar.json'), JSON.stringify(data));
    expect(await registry.importFolder(selection)).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
  });

  it('refuses to follow a nested junction while cleaning a renamed pack', async () => {
    const directory = path.join(user, 'custom');
    const outside = path.join(root, 'outside');
    await fixture(directory, 'custom');
    await fixture(outside, 'outside');
    await registry.refresh();
    await symlink(outside, path.join(directory, 'linked'), 'junction');
    expect(await registry.remove('custom')).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    expect(await readFile(path.join(outside, 'assets', '预览.png'))).toEqual(image);
    expect(registry.list().packs.map((pack) => pack.manifest.id)).toEqual(['minimal', 'round']);
  });

  it('installs a deflated ZIP with one wrapper directory and leaves no staging directory', async () => {
    const filename = path.join(root, 'avatar.zip');
    await writeFile(
      filename,
      zip([
        ['wrapper/avatar.json', Buffer.from(JSON.stringify(manifest('from-zip')))],
        ['wrapper/assets/预览.png', image],
      ]),
    );
    await expect(registry.importZip(filename)).resolves.toMatchObject({ ok: true });
    const pack = registry.list().packs.find(({ manifest }) => manifest.id === 'from-zip');
    expect(pack?.origin).toBe('user');
    expect(await readdir(user)).toEqual(['from-zip']);
  });

  it('installs and removes a ZIP with a binary rig at the 8 MB limit', async () => {
    const filename = path.join(root, 'rig.zip');
    const bytes = Buffer.alloc(AVATAR_RIG_FILE_LIMIT);
    rigHeader.copy(bytes);
    await writeFile(
      filename,
      zip([
        ['avatar.json', Buffer.from(JSON.stringify(puppetManifest('puppet', 'pet.obonb')))],
        ['assets/预览.png', image],
        ['pet.obonb', bytes],
      ]),
    );
    await expect(registry.importZip(filename)).resolves.toMatchObject({ ok: true });
    const result = await registry.readRig('puppet');
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value).toBeInstanceOf(Uint8Array);
    expect(Buffer.from(result.value).equals(bytes)).toBe(true);
    expect((await registry.serve('pet-avatar://pack/puppet/pet.obonb')).status).toBe(404);
    await expect(registry.remove('puppet')).resolves.toMatchObject({ ok: true });
    expect(await readdir(user)).toEqual([]);
  });

  it('keeps the ZIP total at 16 MB even when the entries are rigs', () => {
    const bytes = Buffer.alloc(AVATAR_RIG_FILE_LIMIT);
    const archive = zip([
      ['padded.obonb', bytes],
      ['padded.obone', bytes],
      ['avatar.json', Buffer.from('{}')],
    ]);
    expect(() => avatarZipFiles(archive).next()).toThrow(InvalidAvatarPack);
  });

  it.each([
    { entry: ['../escape.png', image] },
    { entry: ['C:/escape.png', image] },
    { entry: ['nested\\escape.png', image] },
    { entry: ['too-big.png', image, 2 * 1024 * 1024 + 1] },
    { entry: ['too-big.obonb', rigHeader, AVATAR_RIG_FILE_LIMIT + 1] },
    { entry: ['underdeclared.png', Buffer.alloc(150_000), 2] },
    { entry: ['link.png', image, image.length, 0xa000] },
  ] satisfies readonly { entry: ZipEntry }[])(
    'rejects unsafe archive entries %j before installation',
    async ({ entry }) => {
      const filename = path.join(root, 'avatar.zip');
      await writeFile(filename, zip([entry]));
      await expect(registry.importZip(filename)).resolves.toMatchObject({
        ok: false,
        error: { code: 'invalid-input' },
      });
      expect(await readdir(user)).toEqual([]);
    },
  );
});

type ZipEntry = [name: string, bytes: Buffer, declaredSize?: number, unixType?: number];

function zip(entries: readonly ZipEntry[]): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, bytes, size = bytes.length, unixType = 0x8000] of entries) {
    const filename = Buffer.from(name);
    const compressed = deflateRawSync(bytes);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(crc32(bytes), 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(size, 22);
    header.writeUInt16LE(filename.length, 26);
    local.push(header, filename, compressed);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(0x314, 4);
    header.copy(record, 6, 4, 28);
    record.writeUInt32LE(unixType * 0x10000, 38);
    record.writeUInt32LE(offset, 42);
    central.push(record, filename);
    offset += header.length + filename.length + compressed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(
    central.reduce((size, bytes) => size + bytes.length, 0),
    12,
  );
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}
