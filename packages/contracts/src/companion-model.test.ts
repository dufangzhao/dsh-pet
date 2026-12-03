import { expect, it } from 'vitest';
import {
  COMPANION_MAGPIE_CONNECTOR_ID,
  COMPANION_MANUAL_CONNECTOR_ID,
  makeError,
  type CompanionModelConnectorView,
} from './index.js';
import {
  validateCompanionImageCatalog,
  validateCompanionImageModelEntry,
  validateCompanionMagpieCatalog,
  validateCompanionMagpieModel,
  validateCompanionModelBindingView,
  validateCompanionModelCatalogEntry,
  validateCompanionModelConnectorView,
  validateCompanionModelCredentialCommand,
  validateCompanionModelFetchCommand,
  validateCompanionModelFetchResult,
  validateCompanionModelSaveCommand,
  validateCompanionModelTestCommand,
  validateCompanionModelView,
  validateManualConnectionSettings,
  validateManualProviderModelEntry,
  validateManualProviderProfile,
  validateModelCapabilitiesMeta,
} from './validation/index.js';

it('validates optional activation and precise manual test bindings', () => {
  const shared = {
    commandId: 'command',
    connectorId: COMPANION_MANUAL_CONNECTOR_ID,
    expectedConfigRevision: 1,
  };
  const selection = { ...shared, expectedProfileRevision: 1, mode: 'model' };
  expect(validateCompanionModelSaveCommand(selection).ok).toBe(true);
  expect(validateCompanionModelSaveCommand({ ...selection, activate: false }).ok).toBe(true);
  expect(validateCompanionModelSaveCommand({ ...selection, activate: 'false' }).ok).toBe(false);
  expect(
    validateCompanionModelSaveCommand({
      ...selection,
      connectorId: COMPANION_MAGPIE_CONNECTOR_ID,
      activate: false,
      magpie: { modelId: 'magpie-model', catalogRevision: 'catalog' },
    }).ok,
  ).toBe(false);
  const target = { providerId: 'saved-provider', modelId: 'saved-model' };
  const check = { ...shared, expectedCredentialVersion: 'slot', ...target };
  expect(validateCompanionModelTestCommand(check).ok).toBe(true);
  expect(validateCompanionModelTestCommand({ ...check, providerId: 'constructor' }).ok).toBe(false);
  expect(
    validateCompanionModelTestCommand({ ...check, connectorId: COMPANION_MAGPIE_CONNECTOR_ID }).ok,
  ).toBe(false);
  expect(
    validateCompanionModelBindingView({
      connectorId: shared.connectorId,
      configRevision: 1,
      credentialVersion: 'slot',
      ...target,
    }).ok,
  ).toBe(true);
});

const model = {
  id: 'vision-1',
  label: 'Vision',
  contextWindow: 32_768,
  maxOutputTokens: 4096,
  supportsImages: true,
};
const provider = {
  id: 'my-provider',
  label: 'My provider',
  baseUrl: 'https://example.com/v1',
  authMode: 'api-key',
  models: [model],
};
const manual = {
  providers: [provider],
  activeProviderId: provider.id,
  activeModelId: model.id,
};
const legacyConnector: CompanionModelConnectorView = {
  id: COMPANION_MAGPIE_CONNECTOR_ID,
  label: 'Magpie',
  synthetic: false,
  configRevision: 0,
  settings: { baseUrl: 'http://127.0.0.1:3425/v1', model: '', authMode: 'local-client-id' },
  model: null,
  credential: {
    required: false,
    available: true,
    source: 'local-client-id',
    version: 'initial',
    writable: false,
  },
};

it.each([
  ['bad\uD800id', false],
  ['bad\uDC00id', false],
  ['vision-🔑', true],
] as const)('validates UTF-16 model text %j across configuration and transport', (value, valid) => {
  const entry = { ...model, id: value };
  const profile = { ...provider, models: [entry] };
  const settings = { ...manual, activeModelId: value, providers: [profile] };
  const binding = {
    connectorId: COMPANION_MANUAL_CONNECTOR_ID,
    providerId: provider.id,
    modelId: value,
    configRevision: 1,
    credentialVersion: 'slot',
  };
  expect(validateManualProviderModelEntry(entry).ok).toBe(valid);
  expect(validateManualProviderModelEntry({ ...model, label: value }).ok).toBe(valid);
  expect(validateManualProviderProfile({ ...provider, label: value }).ok).toBe(valid);
  expect(validateManualConnectionSettings(settings).ok).toBe(valid);
  expect(validateCompanionModelCatalogEntry({ id: value, label: model.label }).ok).toBe(valid);
  expect(validateCompanionModelCatalogEntry({ id: model.id, label: value }).ok).toBe(valid);
  expect(
    validateCompanionModelTestCommand({
      commandId: 'check',
      connectorId: binding.connectorId,
      providerId: binding.providerId,
      modelId: value,
      expectedConfigRevision: 1,
      expectedCredentialVersion: 'slot',
    }).ok,
  ).toBe(valid);

  const view = {
    profileRevision: 1,
    desired: { mode: 'model', connectorId: binding.connectorId },
    applied: null,
    enabled: false,
    connectors: [],
    check: {
      state: 'configured',
      commandId: null,
      binding: null,
      startedAt: null,
      checkedAt: null,
      elapsedMs: null,
      evidence: null,
      error: null,
    },
    error: null,
  };
  expect(validateCompanionModelView({ ...view, applied: binding, enabled: true }).ok).toBe(valid);
  expect(
    validateCompanionModelView({
      ...view,
      connectors: [{ ...legacyConnector, id: binding.connectorId, manual: settings }],
    }).ok,
  ).toBe(valid);
  expect(
    validateCompanionModelView({ ...view, connectors: [{ ...legacyConnector, model: value }] }).ok,
  ).toBe(valid);
});

it('validates an optional diagnostic check with its own binding and result', () => {
  const check = {
    state: 'configured',
    commandId: null,
    binding: null,
    startedAt: null,
    checkedAt: null,
    elapsedMs: null,
    evidence: null,
    error: null,
  };
  const view = {
    profileRevision: 1,
    desired: { mode: 'model', connectorId: legacyConnector.id },
    applied: null,
    enabled: false,
    connectors: [legacyConnector],
    check,
    error: null,
  };
  const diagnosticCheck = {
    state: 'failed',
    commandId: 'diagnostic-1',
    binding: {
      connectorId: COMPANION_MANUAL_CONNECTOR_ID,
      configRevision: 1,
      credentialVersion: 'slot',
      providerId: provider.id,
      modelId: model.id,
    },
    startedAt: 1,
    checkedAt: 10,
    elapsedMs: 9,
    evidence: 'network',
    error: makeError('auth-failed'),
  };
  expect(validateCompanionModelView(view).ok).toBe(true);
  expect(validateCompanionModelView({ ...view, diagnosticCheck: null }).ok).toBe(true);
  expect(validateCompanionModelView({ ...view, diagnosticCheck }).ok).toBe(true);
  expect(
    validateCompanionModelView({ ...view, diagnosticCheck: { ...diagnosticCheck, elapsedMs: -1 } })
      .ok,
  ).toBe(false);
});

it('accepts legacy Magpie catalogs and connectors alongside optional capabilities', () => {
  const row = { id: 'chat-1', label: 'Chat' };
  const capabilities = { supportsImages: false, supportsImageGeneration: true };
  expect(validateModelCapabilitiesMeta(capabilities).ok).toBe(true);
  expect(validateModelCapabilitiesMeta({ contextWindow: 0.5 }).ok).toBe(false);
  expect(validateCompanionMagpieModel(row).ok).toBe(true);
  expect(validateCompanionMagpieModel({ ...row, capabilities }).ok).toBe(true);
  expect(
    validateCompanionMagpieCatalog({ status: 'ready', revision: 'legacy', models: [row] }).ok,
  ).toBe(true);
  expect(validateCompanionModelConnectorView(legacyConnector)).toEqual({
    ok: true,
    value: legacyConnector,
  });
  expect(
    validateCompanionModelConnectorView({
      ...legacyConnector,
      id: COMPANION_MANUAL_CONNECTOR_ID,
      label: 'Manual',
      settings: null,
      manual,
      capabilities,
    }).ok,
  ).toBe(true);
});

it('bounds manual settings and verifies the active provider/model reference', () => {
  expect(COMPANION_MANUAL_CONNECTOR_ID).toBe('pet.model-connection-manual/manual');
  expect(validateManualConnectionSettings(manual).ok).toBe(true);
  expect(validateManualConnectionSettings({ ...manual, activeModelId: 'missing' }).ok).toBe(false);
  expect(validateManualConnectionSettings({ ...manual, activeProviderId: null }).ok).toBe(false);
  expect(validateManualConnectionSettings({ ...manual, providers: [provider, provider] }).ok).toBe(
    false,
  );
  expect(validateManualProviderModelEntry(model).ok).toBe(true);
  expect(validateManualProviderModelEntry({ ...model, maxOutputTokens: 65_536 }).ok).toBe(false);
  expect(validateManualProviderProfile({ ...provider, apiKey: 'private' }).ok).toBe(false);

  for (const baseUrl of ['http://localhost/v1', 'http://127.0.0.1:3425/v1', 'http://[::1]/v1']) {
    expect(validateManualProviderProfile({ ...provider, baseUrl }).ok).toBe(true);
  }
  for (const baseUrl of [
    'http://example.com/v1',
    'http://127.1/v1',
    'https://user:private@example.com/v1',
    'https://example.com/v1?key=private',
    'https://example.com/v1\\other',
    'https://example.com:99999/v1',
  ]) {
    expect(validateManualProviderProfile({ ...provider, baseUrl }).ok).toBe(false);
  }
});

it.each([
  ' vision-1',
  'vision-1 ',
  '\u00a0vision-1',
  'vision-1\u2028',
  'vision\u001f-1',
  'vision\u007f-1',
  'vision\u0085-1',
  'vision\u009b-1',
])('rejects untrimmed or control-containing manual identities (%j)', (value) => {
  expect(
    validateManualConnectionSettings({
      ...manual,
      providers: [{ ...provider, models: [{ ...model, id: value }] }],
      activeModelId: value,
    }).ok,
  ).toBe(false);
  expect(validateManualProviderModelEntry({ ...model, id: value }).ok).toBe(false);
  expect(validateManualProviderModelEntry({ ...model, label: value }).ok).toBe(false);
  expect(validateManualProviderProfile({ ...provider, id: value }).ok).toBe(false);
  expect(validateManualProviderProfile({ ...provider, label: value }).ok).toBe(false);
});

it('allows credential-free manual providers only at the listed loopback hosts', () => {
  for (const baseUrl of ['http://localhost/v1', 'https://127.0.0.1:3425/v1', 'https://[::1]/v1']) {
    expect(validateManualProviderProfile({ ...provider, baseUrl, authMode: 'none' }).ok).toBe(true);
  }
  for (const baseUrl of [
    provider.baseUrl,
    'https://localhost.example.com/v1',
    'https://127.1/v1',
  ]) {
    expect(validateManualProviderProfile({ ...provider, baseUrl, authMode: 'none' }).ok).toBe(
      false,
    );
  }
  expect(
    validateManualConnectionSettings({ ...manual, providers: [{ ...provider, authMode: 'none' }] })
      .ok,
  ).toBe(false);
});

it('validates provider-scoped credential commands and preserves legacy Magpie commands', () => {
  const command = {
    connectorId: COMPANION_MAGPIE_CONNECTOR_ID,
    expectedConfigRevision: 1,
    expectedCredentialVersion: 'binding',
    apiKey: 'example-🔑',
  };
  expect(validateCompanionModelCredentialCommand(command)).toEqual({ ok: true, value: command });
  const manualCommand = {
    ...command,
    connectorId: COMPANION_MANUAL_CONNECTOR_ID,
    providerId: provider.id,
  };
  expect(validateCompanionModelCredentialCommand(manualCommand)).toEqual({
    ok: true,
    value: manualCommand,
  });
  expect(validateCompanionModelCredentialCommand({ ...manualCommand, apiKey: null }).ok).toBe(true);
  for (const providerId of [
    '',
    'my/provider',
    'my provider',
    'constructor',
    'prototype',
    'x'.repeat(129),
    null,
  ]) {
    expect(validateCompanionModelCredentialCommand({ ...manualCommand, providerId }).ok).toBe(
      false,
    );
  }
  expect(validateCompanionModelCredentialCommand({ ...command, apiKey: 'key\n' }).ok).toBe(false);
  expect(validateCompanionModelCredentialCommand({ ...command, apiKey: '\uD800' }).ok).toBe(false);
  expect(
    validateCompanionModelCredentialCommand({ ...command, apiKey: '🔑'.repeat(1025) }).ok,
  ).toBe(false);
});

it('validates independent provider credential versions and rejects secret fields', () => {
  const local = { ...provider, id: 'local', baseUrl: 'http://localhost/v1', authMode: 'none' };
  const remoteCredential = {
    required: true,
    available: false,
    source: 'none',
    version: 'remote-version',
    writable: true,
  };
  const localCredential = { ...legacyConnector.credential, version: 'local-version' };
  const connector = {
    ...legacyConnector,
    id: COMPANION_MANUAL_CONNECTOR_ID,
    manual: { ...manual, providers: [provider, local] },
    providerCredentials: { [provider.id]: remoteCredential, [local.id]: localCredential },
  };
  expect(validateCompanionModelConnectorView(connector)).toEqual({ ok: true, value: connector });
  expect(
    validateCompanionModelConnectorView({
      ...connector,
      providerCredentials: { [provider.id]: { ...remoteCredential, apiKey: 'example-key' } },
    }).ok,
  ).toBe(false);
  expect(
    validateCompanionModelConnectorView({
      ...connector,
      providerCredentials: { 'invalid/id': remoteCredential },
    }).ok,
  ).toBe(false);
});

it('uses a versioned saved-provider binding to fetch a credential-free catalog', () => {
  const command = {
    providerId: provider.id,
    expectedConfigRevision: 1,
    expectedCredentialVersion: 'binding',
  };
  const row = { id: model.id, label: model.label, capabilities: { supportsImages: true } };
  expect(validateCompanionModelFetchCommand(command).ok).toBe(true);
  expect(validateCompanionModelFetchCommand({ ...command, baseUrl: provider.baseUrl }).ok).toBe(
    false,
  );
  expect(validateCompanionModelCatalogEntry(row).ok).toBe(true);
  expect(validateCompanionModelFetchResult({ providerId: provider.id, models: [row] }).ok).toBe(
    true,
  );
  expect(
    validateCompanionModelFetchResult({ providerId: provider.id, models: [row, row] }).ok,
  ).toBe(false);
});

it('requires the default image model to exist in the ready catalog', () => {
  const image = { id: 'image-1', label: 'Image generator' };
  const catalog = {
    status: 'ready',
    connectorId: COMPANION_MAGPIE_CONNECTOR_ID,
    models: [image],
    defaultModelId: image.id,
  };
  expect(validateCompanionImageModelEntry(image).ok).toBe(true);
  expect(validateCompanionImageCatalog(catalog).ok).toBe(true);
  expect(validateCompanionImageCatalog({ ...catalog, defaultModelId: 'missing' }).ok).toBe(false);
  expect(validateCompanionImageCatalog({ ...catalog, status: 'empty' }).ok).toBe(false);
  expect(
    validateCompanionImageCatalog({
      status: 'unlinked',
      connectorId: null,
      models: [],
      defaultModelId: null,
    }).ok,
  ).toBe(true);
});

it('rejects lone UTF-16 surrogates in manual provider baseUrl', () => {
  expect(
    validateManualProviderProfile({
      ...provider,
      baseUrl: 'https://api.example.com/v1/\uD800',
    }).ok,
  ).toBe(false);
});
