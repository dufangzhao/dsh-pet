import { validateModelConnectionDescription } from '@pet/companion-runtime';
import { makeError, type JsonObject } from '@pet/contracts';
import { validateManifest, validateManualConnectionSettings } from '@pet/contracts/validation';
import { prepareConfigDefinition } from '@pet/host-kernel';
import type { PluginContext } from '@pet/plugin-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import manifest from '../plugin.json' with { type: 'json' };
import manualPlugin, {
  createManualConnectionPlugin,
  describeManualConfig,
  fetchManualProviderModels,
  manualProviderCredentialKey,
  parseManualConfig,
} from './index.js';
import { isManualModelText } from './models.js';

const remoteModel = {
  id: 'example/vision',
  label: 'Vision',
  contextWindow: 65536,
  maxOutputTokens: 4096,
  supportsImages: true,
  supportsImageGeneration: false,
};
const remote = {
  id: 'remote',
  label: 'Remote',
  baseUrl: 'https://PROVIDER.test/account/v1/',
  authMode: 'api-key',
  models: [remoteModel],
};
const local = {
  id: 'local',
  label: 'Local',
  baseUrl: 'http://127.0.0.1:4000/v1',
  authMode: 'none',
  models: [{ ...remoteModel, id: 'local-model', supportsImages: false }],
};
const config = {
  providers: [remote, local],
  activeProviderId: 'remote',
  activeModelId: remoteModel.id,
};

describe('manual connection configuration', () => {
  it('registers a valid manifest with a loadable default config', () => {
    expect(validateManifest(manifest)).toMatchObject({ ok: true });
    const prepared = prepareConfigDefinition(manifest.config, ['model-api-key']);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) throw new Error('invalid config schema');
    expect(prepared.value.validate(config).ok).toBe(true);
    expect(describeManualConfig(prepared.value.defaults)).toMatchObject({
      settings: null,
      model: null,
      credentialRequired: false,
      manual: { providers: [], activeProviderId: null, activeModelId: null },
    });
  });

  it('projects the active model metadata and the full nonsecret provider list', () => {
    const description = describeManualConfig(config);
    expect(validateModelConnectionDescription(description)).toEqual(description);
    expect(description).toMatchObject({
      settings: {
        baseUrl: 'https://provider.test/account/v1',
        model: 'example/vision',
        authMode: 'gateway-key',
      },
      model: 'example/vision',
      credentialRequired: true,
      credentialWritable: true,
      capabilities: {
        contextWindow: 65536,
        maxOutputTokens: 4096,
        supportsImages: true,
        supportsImageGeneration: false,
      },
      manual: {
        ...config,
        providers: [{ ...remote, baseUrl: 'https://provider.test/account/v1' }, local],
      },
    });
  });

  it('exposes credential-free loopback settings even before a model is selected', () => {
    const description = describeManualConfig({
      ...config,
      activeProviderId: 'local',
      activeModelId: null,
    });
    expect(description).toMatchObject({
      settings: { baseUrl: local.baseUrl, model: '', authMode: 'local-client-id' },
      model: null,
      credentialRequired: false,
      credentialWritable: false,
    });
    expect(description.capabilities).toBeUndefined();
  });

  it.each([
    ['http://localhost:4000/v1', 'none', true],
    ['https://[::1]:4000/v1', 'none', true],
    ['https://provider.test/v1', 'none', false],
    ['http://provider.test/v1', 'api-key', false],
    ['http://127.1/v1', 'none', false],
    ['https://provider.test/v1', 'api-key', true],
  ] as const)(
    'matches the shared authentication rule for %s with %s',
    (baseUrl, authMode, valid) => {
      const candidate = { ...config, providers: [{ ...remote, baseUrl, authMode }] };
      expect(validateManualConnectionSettings(candidate).ok).toBe(valid);
      if (valid) expect(parseManualConfig(candidate).providers[0]?.authMode).toBe(authMode);
      else expect(() => parseManualConfig(candidate)).toThrow('errors.invalid-input');
    },
  );

  it('produces independent, stable host credential keys for valid provider IDs', () => {
    const providerId = 'test:'.padEnd(128, 'a');
    const remoteSlot = manualProviderCredentialKey(providerId);
    const localSlot = manualProviderCredentialKey('test.local');
    expect(remoteSlot).toMatch(/^model-api-key-[0-9a-f]{64}$/u);
    expect(manualProviderCredentialKey(providerId)).toBe(remoteSlot);
    expect(localSlot).not.toBe(remoteSlot);
    for (const invalid of ['', 'not/valid', 'constructor', 'a'.repeat(129)])
      expect(() => manualProviderCredentialKey(invalid)).toThrow('errors.invalid-input');
  });

  it('supports a 256-unit manual model id across the description boundary', () => {
    const id = 'model-'.padEnd(256, 'x');
    const description = describeManualConfig({
      ...config,
      providers: [{ ...remote, models: [{ ...remoteModel, id }] }],
      activeModelId: id,
    });
    expect(validateModelConnectionDescription(description).settings?.model).toBe(id);
  });

  it('rejects isolated surrogates but accepts paired emoji in model text', () => {
    expect(isManualModelText('bad\uD800id')).toBe(false);
    expect(isManualModelText('bad\uDC00id')).toBe(false);
    expect(isManualModelText('vision-🔑')).toBe(true);
  });

  it('registers describe and binds only through the host ports', async () => {
    const provide = vi.fn<PluginContext['provide']>();
    const effect = vi.fn<PluginContext['effect']>();
    const context = { config, provide, effect } as unknown as PluginContext;
    const client = { respond: vi.fn() };
    const close = vi.fn(async () => {});
    const release = vi.fn(async () => {});
    const ports = {
      authorizedResponses: vi.fn(() => ({ client, close })),
      bind: vi.fn(() => release),
    };
    await createManualConnectionPlugin(() => ports).activate(context);
    expect(provide).toHaveBeenCalledWith('manual', { describe: expect.any(Function) });
    expect(ports.authorizedResponses).toHaveBeenCalledExactlyOnceWith(
      'https://provider.test/account/v1',
    );
    const disposers = effect.mock.calls.map(([register]) => register());
    expect(disposers).toEqual([expect.any(Function), release]);
    expect(ports.bind).toHaveBeenCalledExactlyOnceWith({ model: remoteModel.id, client });
    await disposers[0]?.();
    expect(close).toHaveBeenCalledOnce();
    expect(() => manualPlugin.activate(context)).toThrow('errors.not-ready');
  });

  it.each<JsonObject>([
    { activeProviderId: 'missing' },
    { activeProviderId: null },
    { activeModelId: 'local-model' },
    { providers: [{ ...remote, apiKey: 'secret-canary' }] },
    { providers: [{ ...remote, baseUrl: 'http://provider.test/v1' }] },
    { providers: [{ ...remote, baseUrl: 'https://user:pass@provider.test/v1' }] },
    { providers: [{ ...remote, baseUrl: 'https://provider.test/v1?secret=canary' }] },
    { providers: [{ ...remote, baseUrl: 'https://provider.test/v1#' }] },
    { providers: [{ ...remote, authMode: 'none' }] },
    { providers: [remote, { ...local, baseUrl: 'https://provider.test/v1' }] },
    { providers: [{ ...remote, label: 'Remote\u0085Name' }] },
    {
      providers: [{ ...remote, models: [{ ...remoteModel, id: 'vision\u0085-1' }] }],
      activeModelId: 'vision\u0085-1',
    },
    { providers: [{ ...remote, models: [{ ...remoteModel, label: 'Vision\u0085Label' }] }] },
  ])('rejects invalid config %# using fixed errors', (changes) => {
    expect(() => parseManualConfig({ ...config, ...changes })).toThrow('errors.invalid-input');
  });
});

describe('manual provider catalog', () => {
  const options = { baseUrl: remote.baseUrl, apiKey: 'private-provider-key' };
  afterEach(() => vi.restoreAllMocks());

  it('calls only the catalog endpoint and returns a minimal model projection', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        data: [{ id: 'one', display_name: 'First', owned_by: 'provider' }, { id: 'two' }],
      }),
    );
    await expect(fetchManualProviderModels({ ...options, fetchImpl })).resolves.toEqual({
      ok: true,
      value: [
        { id: 'one', label: 'First' },
        { id: 'two', label: 'two' },
      ],
    });
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(
      'https://provider.test/account/v1/models',
      expect.objectContaining({
        method: 'GET',
        redirect: 'manual',
        headers: { Authorization: 'Bearer private-provider-key' },
      }),
    );
  });

  it('omits authorization for a credential-free loopback provider', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [] }));
    await expect(fetchManualProviderModels({ baseUrl: local.baseUrl, fetchImpl })).resolves.toEqual(
      {
        ok: true,
        value: [],
      },
    );
    expect(fetchImpl.mock.calls[0]?.[1]?.headers).toBeUndefined();
  });

  it('requires the saved API-key slot before accessing a protected catalog', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    await expect(
      fetchManualProviderModels({ baseUrl: remote.baseUrl, authMode: 'api-key', fetchImpl }),
    ).resolves.toEqual({
      ok: false,
      error: makeError('not-ready'),
    });
    await expect(
      fetchManualProviderModels({ baseUrl: remote.baseUrl, authMode: 'none', fetchImpl }),
    ).resolves.toEqual({
      ok: false,
      error: makeError('invalid-input'),
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([401, 403])('maps HTTP %i without returning the response body', async (status) => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(options.apiKey, { status }));
    await expect(fetchManualProviderModels({ ...options, fetchImpl })).resolves.toEqual({
      ok: false,
      error: makeError('auth-failed'),
    });
  });

  it('applies a 10 second deadline to the request', async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
    const fetchImpl = vi.fn<typeof fetch>(
      (_url, request) =>
        new Promise((_resolve, reject) => {
          request?.signal?.addEventListener('abort', () => reject(request.signal?.reason), {
            once: true,
          });
        }),
    );
    const pending = fetchManualProviderModels({ ...options, fetchImpl });
    expect(fetchImpl.mock.calls[0]?.[1]?.signal).toBe(deadline.signal);
    deadline.abort(new DOMException('test deadline', 'TimeoutError'));
    await expect(pending).resolves.toEqual({
      ok: false,
      error: makeError('timeout'),
    });
    expect(timeout).toHaveBeenCalledExactlyOnceWith(10_000);
  });

  it('cancels a streaming response once its bytes exceed the maximum', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(512 * 1024 + 1));
      },
      cancel,
    });
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(body));
    await expect(fetchManualProviderModels({ ...options, fetchImpl })).resolves.toEqual({
      ok: false,
      error: makeError('quota-exceeded'),
    });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('rejects redirects without a second request', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.redirect('https://elsewhere.test'));
    await expect(fetchManualProviderModels({ ...options, fetchImpl })).resolves.toEqual({
      ok: false,
      error: makeError('unavailable'),
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(fetchImpl.mock.calls[0]?.[1]?.redirect).toBe('manual');
  });

  it('rejects unsafe URLs before transport and omits echoed credentials', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        data: [{ id: 'id', display_name: options.apiKey }],
      }),
    );
    await expect(
      fetchManualProviderModels({ ...options, baseUrl: 'http://127.1/v1', fetchImpl }),
    ).resolves.toEqual({ ok: false, error: makeError('invalid-input') });
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(fetchManualProviderModels({ ...options, fetchImpl })).resolves.toEqual({
      ok: false,
      error: makeError('unavailable'),
    });
  });

  it('rejects C1 control characters in fetched model IDs and falls back on unsafe display_name', async () => {
    const unsafeId = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ data: [{ id: 'bad\u0085model' }] }));
    await expect(fetchManualProviderModels({ ...options, fetchImpl: unsafeId })).resolves.toEqual({
      ok: false,
      error: makeError('unavailable'),
    });

    const unsafeLabel = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ data: [{ id: 'good-model', display_name: 'Good\u0085Label' }] }),
      );
    await expect(
      fetchManualProviderModels({ ...options, fetchImpl: unsafeLabel }),
    ).resolves.toEqual({
      ok: true,
      value: [{ id: 'good-model', label: 'good-model' }],
    });
  });

  it('rejects lone UTF-16 surrogates in baseUrl', async () => {
    await expect(
      fetchManualProviderModels({
        ...options,
        baseUrl: 'https://api.example.com/v1/\uD800',
      }),
    ).resolves.toEqual({
      ok: false,
      error: makeError('invalid-input', false),
    });
  });
});
