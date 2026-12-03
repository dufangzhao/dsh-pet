import { once } from 'node:events';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  COMPANION_MAGPIE_CONNECTOR_ID,
  COMPANION_MATERIAL_IMAGE_MAX_BYTES,
  makeError,
} from '@pet/contracts';
import { validateCompanionImageCatalog, validateManifest } from '@pet/contracts/validation';
import { SecretRedactor } from '@pet/host-kernel';
import { expect, it, vi } from 'vitest';
import manifest from '../plugin.json' with { type: 'json' };
import { MAGPIE_LOCAL_CLIENT_ID } from './catalog.js';
import {
  createMagpieImageProvider,
  readMagpieImageCatalog,
  readMagpieLocalGateway,
} from './index.js';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8r0AAAAASUVORK5CYII=',
  'base64',
);
const hello = { name: 'magpie', version: 'test' };
const imageModel = { id: 'provider/image', kind: 'image', display_name: 'Image' };
const notReady = {
  ok: false,
  error: makeError('not-ready'),
  reason: '请先在 Magpie 中配置可用的图像生成模型',
};
const baseUrl = 'https://gateway.test/account/v1/';
const apiKey = 'private-magpie-key';

function imageGateway(generation: () => Response, rows: unknown[] = [imageModel]) {
  return vi.fn<typeof fetch>(async (input) => {
    switch (String(input)) {
      case 'https://gateway.test/api/hello':
        return Response.json(hello);
      case 'https://gateway.test/account/v1/models?kind=image':
        return Response.json({ data: rows });
      case 'https://gateway.test/account/v1/models':
        return Response.json({ data: [] });
      case 'https://gateway.test/account/v1/images/generations':
        return generation();
      default:
        throw new Error('unexpected target');
    }
  });
}

it('declares only the catalog method and its plugin-data read permission', () => {
  expect(validateManifest(manifest)).toMatchObject({ ok: true });
  expect(manifest.provides).toContainEqual({
    id: 'image',
    capability: 'companion.model.image@1',
    features: {
      methodPermissions: { catalog: [{ kind: 'files', scope: 'plugin-data', access: 'read' }] },
    },
  });
});

it('returns the setup reason when disconnected or the image catalog is empty', async () => {
  const unreachable = vi.fn<typeof fetch>().mockRejectedValue(new Error('unreachable'));
  const disconnected = createMagpieImageProvider({ baseUrl, fetchImpl: unreachable });
  expect((await disconnected.catalog()).status).toBe('unlinked');
  await expect(disconnected.generate({ prompt: 'A pet' })).resolves.toEqual(notReady);

  const generate = vi.fn(() => Response.json({}));
  const fetchImpl = imageGateway(generate, [{ id: 'chat', supports_images: true }]);
  const empty = createMagpieImageProvider({ baseUrl, fetchImpl });
  expect((await empty.catalog()).status).toBe('empty');
  await expect(empty.generate({ prompt: 'A pet' })).resolves.toEqual(notReady);
  expect(generate).not.toHaveBeenCalled();
});

it('authenticates only the selected HTTPS gateway and returns validated private PNG bytes', async () => {
  const fetchImpl = imageGateway(() =>
    Response.json({
      data: [{ b64_json: png.toString('base64'), mime_type: 'image/png' }],
    }),
  );
  const provider = createMagpieImageProvider({ baseUrl, apiKey, fetchImpl });
  await expect(provider.generate({ prompt: 'A pet', size: '256x256' })).resolves.toEqual({
    ok: true,
    value: { modelId: imageModel.id, images: [{ mediaType: 'image/png', bytes: png }] },
  });
  expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
    'https://gateway.test/api/hello',
    'https://gateway.test/account/v1/models?kind=image',
    'https://gateway.test/account/v1/images/generations',
  ]);
  expect(fetchImpl.mock.calls.every(([, options]) => options?.redirect === 'manual')).toBe(true);
  expect(fetchImpl.mock.calls[0]?.[1]?.headers).toBeUndefined();
  expect(fetchImpl.mock.calls[1]?.[1]?.headers).toEqual({ Authorization: `Bearer ${apiKey}` });
  const post = fetchImpl.mock.calls[2]?.[1];
  expect(post).toMatchObject({ method: 'POST', headers: { Authorization: `Bearer ${apiKey}` } });
  expect(JSON.parse(String(post?.body))).toEqual({
    model: imageModel.id,
    prompt: 'A pet',
    size: '256x256',
    n: 1,
    response_format: 'b64_json',
  });
});

it.each([
  [{ b64_json: png.toString('base64'), mime_type: 'image/jpeg' }, 'unavailable'],
  [{ b64_json: Buffer.from('<svg/>').toString('base64'), mime_type: 'image/png' }, 'unavailable'],
  [{ b64_json: png.toString('base64') + '!' }, 'unavailable'],
  [{ url: 'http://169.254.169.254/private' }, 'unavailable'],
  [null, 'quota-exceeded'],
] as const)(
  'rejects invalid images and URL-only responses without follow-up requests %#',
  async (row, code) => {
    const fetchImpl = imageGateway(() =>
      Response.json({
        data: [
          row ?? {
            b64_json: Buffer.concat([png], COMPANION_MATERIAL_IMAGE_MAX_BYTES + 1).toString(
              'base64',
            ),
          },
        ],
      }),
    );
    const provider = createMagpieImageProvider({ baseUrl, fetchImpl });
    await expect(provider.generate({ prompt: 'A pet' })).resolves.toEqual({
      ok: false,
      error: makeError(code),
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  },
);

it.each([apiKey, 'another-host-credential'])(
  'rejects the entire result if any decoded image contains a known credential %#',
  async (knownKey) => {
    const redactor = new SecretRedactor();
    redactor.add('another-host-credential');
    const fetchImpl = imageGateway(() =>
      Response.json({
        data: [
          { b64_json: png.toString('base64') },
          { b64_json: Buffer.concat([png, Buffer.from(knownKey)]).toString('base64') },
        ],
      }),
    );
    await expect(
      createMagpieImageProvider({ baseUrl, apiKey, fetchImpl, redactor }).generate({
        prompt: 'A pet',
        count: 2,
      }),
    ).resolves.toEqual({
      ok: false,
      error: makeError('permission-denied'),
    });
  },
);

it('refuses invalid gateway identity, insecure endpoints and a generation redirect', async () => {
  const badIdentity = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ name: 'other', version: '1' }));
  const invalid = createMagpieImageProvider({ baseUrl, fetchImpl: badIdentity });
  expect((await invalid.catalog()).status).toBe('invalid');
  expect(badIdentity).toHaveBeenCalledOnce();

  const fetchImpl = imageGateway(() => Response.redirect('https://elsewhere.test'));
  const unsafe = createMagpieImageProvider({ baseUrl: 'http://gateway.test/v1', fetchImpl });
  await expect(unsafe.generate({ prompt: 'A pet' })).resolves.toEqual(notReady);
  expect(fetchImpl).not.toHaveBeenCalled();
  const provider = createMagpieImageProvider({ baseUrl, fetchImpl });
  await expect(provider.generate({ prompt: 'A pet' })).resolves.toEqual({
    ok: false,
    error: makeError('unavailable'),
  });
  expect(fetchImpl).toHaveBeenCalledTimes(3);
});

it.each(['image query', 'empty image query', 'unsupported image query'] as const)(
  'discovers separate catalogs through real loopback gateway settings (%s)',
  async (mode) => {
    const chatRows = [
      { id: 'untyped' },
      {
        id: 'provider/chat',
        kind: 'chat',
        display_name: 'Chat',
        context_window: 65536,
        max_output_tokens: 4096,
        supports_images: false,
      },
    ];
    const imageRows = [
      { ...imageModel, magpie_label: 'Image · Magpie' },
      { id: 'tagged', kind: 'media', tags: ['image-generation'] },
    ];
    const queryRows = [
      ...imageRows,
      { id: 'endpoint', supported_endpoint_types: ['image-generation'] },
      { id: 'flat', output_modalities: ['image'] },
      { id: 'nested', modalities: { output: ['image'] } },
    ];
    const requests: { url: string | undefined; auth: string | undefined }[] = [];
    const server = createServer((request, response) => {
      requests.push({ url: request.url, auth: request.headers.authorization });
      request.resume();
      response.setHeader('content-type', 'application/json');
      if (request.url === '/v1/models?kind=image' && mode === 'unsupported image query') {
        response.writeHead(404).end();
        return;
      }
      const endpoints = {
        '/api/hello': hello,
        '/v1/models': { data: mode === 'image query' ? chatRows : [...chatRows, ...imageRows] },
        '/v1/models?kind=image': { data: mode === 'image query' ? queryRows : [] },
        '/v1/images/generations': { data: [{ b64_json: png.toString('base64') }] },
      };
      response.end(JSON.stringify(endpoints[request.url as keyof typeof endpoints]));
    });
    const directory = await mkdtemp(join(tmpdir(), 'magpie-catalog-'));
    const settingsPath = join(directory, 'settings.json');
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('missing test listener');
      await writeFile(
        settingsPath,
        JSON.stringify({ port: address.port, baseUrl: 'https://ignored.test/v1' }),
      );
      const { catalog: text } = await readMagpieLocalGateway(settingsPath);
      expect(text).toMatchObject({
        status: 'ready',
        source: 'local-gateway',
        models: [
          { id: 'untyped', label: 'untyped' },
          {
            id: 'provider/chat',
            label: 'Chat',
            capabilities: { contextWindow: 65536, maxOutputTokens: 4096, supportsImages: false },
          },
        ],
      });
      expect(text.models[0]).not.toHaveProperty('capabilities');
      const image = await readMagpieImageCatalog(settingsPath);
      expect(validateCompanionImageCatalog(image)).toMatchObject({ ok: true });
      expect(image).toEqual({
        status: 'ready',
        connectorId: COMPANION_MAGPIE_CONNECTOR_ID,
        defaultModelId: imageModel.id,
        models: [
          { id: imageModel.id, label: 'Image · Magpie' },
          { id: 'tagged', label: 'tagged' },
          ...(mode === 'image query'
            ? ['endpoint', 'flat', 'nested'].map((id) => ({ id, label: id }))
            : []),
        ],
      });
      await expect(
        createMagpieImageProvider({ settingsPath }).generate({ prompt: 'A pet' }),
      ).resolves.toEqual({
        ok: true,
        value: { modelId: imageModel.id, images: [{ mediaType: 'image/png', bytes: png }] },
      });
      const imageRequests = [
        { url: '/api/hello', auth: undefined },
        { url: '/v1/models?kind=image', auth: `Bearer ${MAGPIE_LOCAL_CLIENT_ID}` },
        ...(mode === 'image query'
          ? []
          : [{ url: '/v1/models', auth: `Bearer ${MAGPIE_LOCAL_CLIENT_ID}` }]),
      ];
      expect(requests).toEqual([
        { url: '/api/hello', auth: undefined },
        { url: '/v1/models', auth: `Bearer ${MAGPIE_LOCAL_CLIENT_ID}` },
        ...imageRequests,
        ...imageRequests,
        { url: '/v1/images/generations', auth: `Bearer ${MAGPIE_LOCAL_CLIENT_ID}` },
      ]);
    } finally {
      server.close();
      server.closeAllConnections();
      await unlink(settingsPath);
      await rmdir(directory);
    }
  },
);
