import {
  JSON_DANGEROUS_KEYS,
  isCompanionRecordId,
  type CompanionImageCatalog,
  type CompanionModelCatalogEntry,
  type CompanionModelFetchResult,
  type ManualConnectionSettings,
  type ManualProviderModelEntry,
  type ManualProviderProfile,
  type ModelCapabilitiesMeta,
} from '@pet/contracts';
import {
  boundedText,
  hasControl,
  isFlag,
  isInteger,
  isRecord,
  parseUniqueList,
} from './guard-values.js';

const validNumber = (value: unknown, max: number): value is number =>
  isInteger(value) && value > 0 && value <= max;

export function parseModelCapabilities(value: unknown): ModelCapabilitiesMeta | null {
  if (!isRecord(value)) return null;
  const { contextWindow, maxOutputTokens, supportsImages, supportsImageGeneration } = value;
  if (
    (contextWindow !== undefined && !validNumber(contextWindow, 2_000_000)) ||
    (maxOutputTokens !== undefined && !validNumber(maxOutputTokens, 256_000)) ||
    (contextWindow !== undefined &&
      maxOutputTokens !== undefined &&
      maxOutputTokens > contextWindow) ||
    (supportsImages !== undefined && !isFlag(supportsImages)) ||
    (supportsImageGeneration !== undefined && !isFlag(supportsImageGeneration))
  )
    return null;
  return {
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    ...(supportsImages === undefined ? {} : { supportsImages }),
    ...(supportsImageGeneration === undefined ? {} : { supportsImageGeneration }),
  };
}

export const isManualProviderId = (value: unknown): value is string =>
  isCompanionRecordId(value) && !JSON_DANGEROUS_KEYS.some((key) => value === key);

function manualText(value: unknown, max: number): value is string {
  return boundedText(value, max) && value === value.trim() && !hasControl(value, 159);
}

function manualBaseUrl(
  value: unknown,
  authMode: ManualProviderProfile['authMode'],
): value is string {
  if (
    !boundedText(value, 2048) ||
    !/^https?:\/\/[^/?#@]+(?:\/[^?#]*)?$/u.test(value) ||
    /[\s\\]/u.test(value)
  )
    return false;
  try {
    const url = new URL(value);
    const loopback = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?(?:\/|$)/iu.test(
      value,
    );
    return (
      !url.username &&
      !url.password &&
      (loopback || (url.protocol === 'https:' && authMode === 'api-key'))
    );
  } catch {
    return false;
  }
}

function parseManualModel(value: unknown): ManualProviderModelEntry | null {
  if (!isRecord(value)) return null;
  const { id, label } = value;
  const capabilities = parseModelCapabilities(value);
  if (!manualText(id, 256) || !manualText(label, 256) || !capabilities) return null;
  const { contextWindow, maxOutputTokens, supportsImages } = capabilities;
  if (contextWindow === undefined || maxOutputTokens === undefined || supportsImages === undefined)
    return null;
  return { id, label, ...capabilities, contextWindow, maxOutputTokens, supportsImages };
}

function parseProvider(value: unknown): ManualProviderProfile | null {
  if (!isRecord(value)) return null;
  const { id, label, baseUrl, authMode, models } = value;
  if (
    !isManualProviderId(id) ||
    !manualText(label, 160) ||
    (authMode !== 'api-key' && authMode !== 'none') ||
    !manualBaseUrl(baseUrl, authMode)
  )
    return null;
  const configured = parseUniqueList(models, parseManualModel, ({ id }) => id, 64);
  return configured ? { id, label, baseUrl, authMode, models: configured } : null;
}

export function parseManualSettings(value: unknown): ManualConnectionSettings | null {
  if (!isRecord(value)) return null;
  const { providers, activeProviderId, activeModelId } = value;
  if (
    (activeProviderId !== null && !isManualProviderId(activeProviderId)) ||
    (activeModelId !== null && !manualText(activeModelId, 256))
  )
    return null;
  const entries = parseUniqueList(providers, parseProvider, ({ id }) => id, 16);
  if (!entries) return null;
  if (activeProviderId === null) {
    if (activeModelId !== null) return null;
  } else {
    const provider = entries.find(({ id }) => id === activeProviderId);
    if (
      !provider ||
      (activeModelId !== null && !provider.models.some(({ id }) => id === activeModelId))
    )
      return null;
  }
  return { providers: entries, activeProviderId, activeModelId };
}

function catalogIdentity(value: unknown): Pick<CompanionModelCatalogEntry, 'id' | 'label'> | null {
  if (!isRecord(value)) return null;
  const { id, label } = value;
  return boundedText(id, 256) && boundedText(label, 256) ? { id, label } : null;
}

function parseCatalogEntry(value: unknown): CompanionModelCatalogEntry | null {
  if (!isRecord(value)) return null;
  const identity = catalogIdentity(value);
  if (!identity || value['capabilities'] === undefined) return identity;
  const capabilities = parseModelCapabilities(value['capabilities']);
  return capabilities ? { ...identity, capabilities } : null;
}

export function parseManualModelFetch(value: unknown): CompanionModelFetchResult | null {
  if (!isRecord(value) || !isManualProviderId(value['providerId'])) return null;
  const models = parseUniqueList(value['models'], parseCatalogEntry, ({ id }) => id, 256);
  return models ? { providerId: value['providerId'], models } : null;
}

export function parseImageCatalog(value: unknown): CompanionImageCatalog | null {
  if (!isRecord(value)) return null;
  const { status, connectorId, models, defaultModelId } = value;
  if (
    (status !== 'ready' && status !== 'unlinked' && status !== 'empty' && status !== 'invalid') ||
    (connectorId !== null && !boundedText(connectorId, 256)) ||
    (defaultModelId !== null && !boundedText(defaultModelId, 256))
  )
    return null;
  const entries = parseUniqueList(models, catalogIdentity, ({ id }) => id, 64);
  if (!entries) return null;
  if (status === 'ready') {
    if (
      !connectorId ||
      !entries.length ||
      (defaultModelId !== null && !entries.some(({ id }) => id === defaultModelId))
    )
      return null;
  } else if (entries.length || defaultModelId !== null) return null;
  return { status, connectorId, models: entries, defaultModelId };
}
