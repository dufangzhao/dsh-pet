import {
  COMPANION_MAGPIE_CONNECTOR_ID,
  COMPANION_MANUAL_CONNECTOR_ID,
} from '../companion-model.js';
import type {
  CompanionModelBindingView,
  CompanionModelSaveCommand,
  CompanionModelTestCommand,
  CompanionModelView,
  CompanionImageCatalog,
  CompanionImageModelEntry,
  CompanionMagpieCatalog,
  CompanionMagpieModel,
  CompanionModelCatalogEntry,
  CompanionModelConnectorView,
  CompanionModelCredentialCommand,
  CompanionModelFetchCommand,
  CompanionModelFetchResult,
  ManualConnectionSettings,
  ManualProviderModelEntry,
  ManualProviderProfile,
  ModelCapabilitiesMeta,
} from '../companion-model.js';
import { COMPANION_RECORD_ID_SCHEMA } from '../companion-origin.js';
import { KERNEL_ERROR_CODES, makeError } from '../errors.js';
import { JSON_DANGEROUS_KEYS } from '../json.js';
import {
  NONNEGATIVE_INTEGER_SCHEMA,
  boundedString,
  closedObject,
  nullable,
  schemaValidator,
} from './contract-schema.js';
import { utf8ByteLength } from './json-preflight.js';

// AJV uses Unicode regexes, so the surrogate range matches only unpaired code units.
const modelText = (maxLength: number, minLength = 1) => ({
  ...boundedString(maxLength, minLength),
  pattern: '^[^\\uD800-\\uDFFF]*$',
});
const modelId = modelText(256);
const modelIdentity = { id: modelId, label: modelText(256) };
const manualTextPattern = '^(?!\\s)[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]+(?<!\\s)$';
const manualModelId = { ...modelId, pattern: manualTextPattern };
const modelCapabilities = {
  contextWindow: { type: 'integer', minimum: 1, maximum: 2_000_000 },
  maxOutputTokens: { type: 'integer', minimum: 1, maximum: 256_000 },
  supportsImages: { type: 'boolean' },
  supportsImageGeneration: { type: 'boolean' },
};
const providerId = { ...COMPANION_RECORD_ID_SCHEMA, not: { enum: [...JSON_DANGEROUS_KEYS] } };
const connectorId = boundedString(256);
const credentialVersion = boundedString(256);
const credentialView = closedObject({
  required: { type: 'boolean' },
  available: { type: 'boolean' },
  source: { enum: ['none', 'local-client-id', 'not-required', 'environment', 'memory', 'stored'] },
  version: credentialVersion,
  writable: { type: 'boolean' },
});
const commandId = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$' };
const commandRevision = { ...NONNEGATIVE_INTEGER_SCHEMA, minimum: 1 };
const saveCommand = closedObject(
  {
    commandId,
    connectorId,
    expectedProfileRevision: commandRevision,
    expectedConfigRevision: commandRevision,
    mode: { enum: ['scripted', 'model'] },
    config: { type: 'object' },
    magpie: closedObject(
      {
        catalogRevision: boundedString(128),
        modelId: modelText(128),
        source: { enum: ['handoff', 'local-gateway'] },
      },
      ['source'],
    ),
    activate: { type: 'boolean' },
  },
  ['config', 'magpie', 'activate'],
);
const testCommand = closedObject(
  {
    commandId,
    connectorId,
    expectedConfigRevision: commandRevision,
    expectedCredentialVersion: boundedString(128, 0),
    providerId,
    modelId: manualModelId,
  },
  ['providerId', 'modelId'],
);

export const validateCompanionModelSaveCommand = schemaValidator<CompanionModelSaveCommand>(
  saveCommand,
  ({ connectorId, mode, config, magpie, activate }) =>
    magpie
      ? connectorId === COMPANION_MAGPIE_CONNECTOR_ID &&
        mode === 'model' &&
        config === undefined &&
        activate !== false
      : connectorId !== COMPANION_MAGPIE_CONNECTOR_ID ||
        config === undefined ||
        (!Object.hasOwn(config, 'magpieManaged') && !Object.hasOwn(config, 'magpieSource')),
);

export const validateCompanionModelTestCommand = schemaValidator<CompanionModelTestCommand>(
  testCommand,
  ({ connectorId, providerId, modelId }) =>
    connectorId === COMPANION_MANUAL_CONNECTOR_ID ||
    (providerId === undefined && modelId === undefined),
);

const bindingView = closedObject(
  { connectorId, configRevision: commandRevision, credentialVersion, providerId, modelId },
  ['providerId', 'modelId'],
);
export const validateCompanionModelBindingView =
  schemaValidator<CompanionModelBindingView>(bindingView);

const maxManualProviders = 16;
const maxApiKeyBytes = 4096;
const baseUrl = boundedString(2048);
const catalogStatus = { enum: ['ready', 'unlinked', 'empty', 'invalid'] };
const magpieSource = { enum: ['handoff', 'local-gateway'] };

export const MODEL_CAPABILITIES_META_SCHEMA = closedObject(
  modelCapabilities,
  Object.keys(modelCapabilities),
);
export const MANUAL_PROVIDER_MODEL_ENTRY_SCHEMA = closedObject(
  {
    id: manualModelId,
    label: { ...modelIdentity.label, pattern: manualTextPattern },
    ...modelCapabilities,
  },
  ['supportsImageGeneration'],
);
export const MANUAL_PROVIDER_PROFILE_SCHEMA = closedObject({
  id: providerId,
  label: { ...boundedString(160), pattern: manualTextPattern },
  baseUrl: { ...baseUrl, pattern: '^https?://[^/ ?#@]+(?:/[^\\s?#]*)?$' },
  authMode: { enum: ['api-key', 'none'] },
  models: { type: 'array', maxItems: 64, items: MANUAL_PROVIDER_MODEL_ENTRY_SCHEMA },
});
export const MANUAL_CONNECTION_SETTINGS_SCHEMA = closedObject({
  providers: { type: 'array', maxItems: maxManualProviders, items: MANUAL_PROVIDER_PROFILE_SCHEMA },
  activeProviderId: nullable(providerId),
  activeModelId: nullable(manualModelId),
});

export const COMPANION_MODEL_CREDENTIAL_COMMAND_SCHEMA = closedObject(
  {
    connectorId,
    providerId,
    expectedConfigRevision: NONNEGATIVE_INTEGER_SCHEMA,
    expectedCredentialVersion: credentialVersion,
    apiKey: nullable({
      ...boundedString(maxApiKeyBytes),
      pattern: '^[^\\u0000-\\u001f\\u007f\\uD800-\\uDFFF]+$',
    }),
  },
  ['providerId'],
);
export const COMPANION_MODEL_FETCH_COMMAND_SCHEMA = closedObject({
  providerId,
  expectedConfigRevision: NONNEGATIVE_INTEGER_SCHEMA,
  expectedCredentialVersion: credentialVersion,
});
export const COMPANION_MODEL_CATALOG_ENTRY_SCHEMA = closedObject(
  { ...modelIdentity, capabilities: MODEL_CAPABILITIES_META_SCHEMA },
  ['capabilities'],
);
export const COMPANION_MODEL_FETCH_RESULT_SCHEMA = closedObject({
  providerId,
  models: { type: 'array', maxItems: 256, items: COMPANION_MODEL_CATALOG_ENTRY_SCHEMA },
});
export const COMPANION_IMAGE_MODEL_ENTRY_SCHEMA = closedObject(modelIdentity);
export const COMPANION_IMAGE_CATALOG_SCHEMA = closedObject({
  status: catalogStatus,
  connectorId: nullable(connectorId),
  models: { type: 'array', maxItems: 64, items: COMPANION_IMAGE_MODEL_ENTRY_SCHEMA },
  defaultModelId: nullable(modelId),
});

export const COMPANION_MAGPIE_MODEL_SCHEMA = closedObject(
  {
    id: modelText(128),
    label: modelText(160),
    capabilities: MODEL_CAPABILITIES_META_SCHEMA,
  },
  ['capabilities'],
);
export const COMPANION_MAGPIE_CATALOG_SCHEMA = closedObject(
  {
    status: catalogStatus,
    revision: nullable(boundedString(256)),
    models: { type: 'array', items: COMPANION_MAGPIE_MODEL_SCHEMA },
    source: magpieSource,
  },
  ['source'],
);
export const COMPANION_MODEL_CONNECTOR_VIEW_SCHEMA = closedObject(
  {
    id: connectorId,
    label: boundedString(256),
    synthetic: { type: 'boolean' },
    configRevision: NONNEGATIVE_INTEGER_SCHEMA,
    settings: nullable(
      closedObject({
        baseUrl,
        model: modelText(256, 0),
        authMode: { enum: ['local-client-id', 'gateway-key'] },
      }),
    ),
    model: nullable(modelText(256, 0)),
    credential: credentialView,
    providerCredentials: {
      type: 'object',
      propertyNames: providerId,
      additionalProperties: credentialView,
      maxProperties: maxManualProviders,
    },
    magpie: closedObject({ available: { type: 'boolean' }, source: magpieSource }, ['source']),
    manual: nullable(MANUAL_CONNECTION_SETTINGS_SCHEMA),
    capabilities: MODEL_CAPABILITIES_META_SCHEMA,
  },
  ['magpie', 'manual', 'capabilities', 'providerCredentials'],
);

const modelError = nullable(
  closedObject({
    code: { enum: [...KERNEL_ERROR_CODES] },
    messageKey: { enum: KERNEL_ERROR_CODES.map((code) => makeError(code).messageKey) },
    retryable: { type: 'boolean' },
  }),
);
const modelCheckView = closedObject({
  state: { enum: ['unconfigured', 'configured', 'validating', 'verified', 'failed'] },
  commandId: nullable(commandId),
  binding: nullable(bindingView),
  startedAt: nullable(NONNEGATIVE_INTEGER_SCHEMA),
  checkedAt: nullable(NONNEGATIVE_INTEGER_SCHEMA),
  elapsedMs: nullable(NONNEGATIVE_INTEGER_SCHEMA),
  evidence: nullable({ enum: ['network', 'synthetic'] }),
  error: modelError,
});
const modelView = closedObject(
  {
    profileRevision: NONNEGATIVE_INTEGER_SCHEMA,
    desired: closedObject({ mode: { enum: ['scripted', 'model'] }, connectorId }),
    applied: nullable(bindingView),
    enabled: { type: 'boolean' },
    connectors: { type: 'array', items: COMPANION_MODEL_CONNECTOR_VIEW_SCHEMA },
    check: modelCheckView,
    diagnosticCheck: nullable(modelCheckView),
    error: modelError,
  },
  ['diagnosticCheck'],
);

function uniqueIds(entries: readonly { readonly id: string }[]): boolean {
  return new Set(entries.map(({ id }) => id)).size === entries.length;
}

function validModelCapabilities({
  contextWindow,
  maxOutputTokens,
}: ModelCapabilitiesMeta): boolean {
  return (
    contextWindow === undefined || maxOutputTokens === undefined || maxOutputTokens <= contextWindow
  );
}

function validCatalogEntry({ capabilities }: CompanionModelCatalogEntry): boolean {
  return capabilities === undefined || validModelCapabilities(capabilities);
}

function validManualBaseUrl(baseUrl: string, authMode: ManualProviderProfile['authMode']): boolean {
  if (/[\s\\?#\uD800-\uDFFF]/u.test(baseUrl)) return false;
  try {
    const url = new URL(baseUrl);
    const loopback = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?(?:\/|$)/iu.test(
      baseUrl,
    );
    return loopback || (url.protocol === 'https:' && authMode === 'api-key');
  } catch {
    return false;
  }
}

function validManualProfile({ baseUrl, authMode, models }: ManualProviderProfile): boolean {
  return (
    validManualBaseUrl(baseUrl, authMode) &&
    uniqueIds(models) &&
    models.every(validModelCapabilities)
  );
}

function validManualSettings(settings: ManualConnectionSettings): boolean {
  const { providers, activeProviderId, activeModelId } = settings;
  if (!uniqueIds(providers) || !providers.every(validManualProfile)) return false;
  if (activeProviderId === null) return activeModelId === null;
  const activeProvider = providers.find(({ id }) => id === activeProviderId);
  return (
    activeProvider !== undefined &&
    (activeModelId === null || activeProvider.models.some(({ id }) => id === activeModelId))
  );
}

export const validateModelCapabilitiesMeta = schemaValidator<ModelCapabilitiesMeta>(
  MODEL_CAPABILITIES_META_SCHEMA,
  validModelCapabilities,
);
export const validateManualProviderModelEntry = schemaValidator<ManualProviderModelEntry>(
  MANUAL_PROVIDER_MODEL_ENTRY_SCHEMA,
  validModelCapabilities,
);
export const validateManualProviderProfile = schemaValidator<ManualProviderProfile>(
  MANUAL_PROVIDER_PROFILE_SCHEMA,
  validManualProfile,
);
export const validateManualConnectionSettings = schemaValidator<ManualConnectionSettings>(
  MANUAL_CONNECTION_SETTINGS_SCHEMA,
  validManualSettings,
);
export const validateCompanionModelCredentialCommand =
  schemaValidator<CompanionModelCredentialCommand>(
    COMPANION_MODEL_CREDENTIAL_COMMAND_SCHEMA,
    ({ apiKey }) => apiKey === null || utf8ByteLength(apiKey) <= maxApiKeyBytes,
  );
export const validateCompanionModelFetchCommand = schemaValidator<CompanionModelFetchCommand>(
  COMPANION_MODEL_FETCH_COMMAND_SCHEMA,
);
export const validateCompanionModelCatalogEntry = schemaValidator<CompanionModelCatalogEntry>(
  COMPANION_MODEL_CATALOG_ENTRY_SCHEMA,
  validCatalogEntry,
);
export const validateCompanionModelFetchResult = schemaValidator<CompanionModelFetchResult>(
  COMPANION_MODEL_FETCH_RESULT_SCHEMA,
  ({ models }) => uniqueIds(models) && models.every(validCatalogEntry),
);
export const validateCompanionImageModelEntry = schemaValidator<CompanionImageModelEntry>(
  COMPANION_IMAGE_MODEL_ENTRY_SCHEMA,
);
export const validateCompanionImageCatalog = schemaValidator<CompanionImageCatalog>(
  COMPANION_IMAGE_CATALOG_SCHEMA,
  ({ status, connectorId, models, defaultModelId }) =>
    status === 'ready'
      ? connectorId !== null &&
        models.length > 0 &&
        uniqueIds(models) &&
        (defaultModelId === null || models.some(({ id }) => id === defaultModelId))
      : models.length === 0 && defaultModelId === null,
);
export const validateCompanionMagpieModel = schemaValidator<CompanionMagpieModel>(
  COMPANION_MAGPIE_MODEL_SCHEMA,
  validCatalogEntry,
);
export const validateCompanionMagpieCatalog = schemaValidator<CompanionMagpieCatalog>(
  COMPANION_MAGPIE_CATALOG_SCHEMA,
  ({ models }) => uniqueIds(models) && models.every(validCatalogEntry),
);
function validConnector({ capabilities, manual }: CompanionModelConnectorView): boolean {
  return (
    (capabilities === undefined || validModelCapabilities(capabilities)) &&
    (manual == null || validManualSettings(manual))
  );
}

export const validateCompanionModelConnectorView = schemaValidator<CompanionModelConnectorView>(
  COMPANION_MODEL_CONNECTOR_VIEW_SCHEMA,
  validConnector,
);
export const validateCompanionModelView = schemaValidator<CompanionModelView>(
  modelView,
  ({ connectors, error, check, diagnosticCheck }) =>
    connectors.every(validConnector) &&
    [error, check.error, diagnosticCheck?.error].every(
      (entry) => !entry || entry.messageKey === makeError(entry.code).messageKey,
    ),
);
