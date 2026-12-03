import { createHash } from 'node:crypto';
import {
  type ModelConnectionDescription,
  type ModelConnectionPortsFor,
} from '@pet/companion-runtime';
import {
  isCompanionRecordId,
  JSON_DANGEROUS_KEYS,
  type JsonObject,
  type JsonValue,
  type ManualConnectionSettings,
} from '@pet/contracts';
import { validateManualConnectionSettings } from '@pet/contracts/validation';
import { KernelFault } from '@pet/host-kernel';
import { definePlugin, type PluginDefinition } from '@pet/plugin-sdk';
import { connectionAuthMode, manualBaseUrl } from './endpoint.js';
import { isManualModelText } from './models.js';

export { fetchManualProviderModels, type ManualProviderModelsOptions } from './models.js';

/** Private slot identity. Bind its credential version separately to the normalized URL and auth mode. */
export function manualProviderCredentialKey(providerId: string): string {
  if (!isCompanionRecordId(providerId) || JSON_DANGEROUS_KEYS.some((key) => key === providerId))
    throw new KernelFault('invalid-input');
  // Provider IDs may contain colons or use all 128 characters. The key must fit the host ID grammar.
  return 'model-api-key-' + createHash('sha256').update(providerId).digest('hex');
}

export function parseManualConfig(config: JsonObject): ManualConnectionSettings {
  const checked = validateManualConnectionSettings(config);
  if (!checked.ok) throw new KernelFault('invalid-input');
  const providers = checked.value.providers.map((provider) => {
    const baseUrl = manualBaseUrl(provider.baseUrl, provider.authMode);
    if (provider.models.some(({ id }) => !isManualModelText(id)))
      throw new KernelFault('invalid-input');
    return { ...provider, baseUrl };
  });
  return { ...checked.value, providers };
}

export function describeManualConfig(config: JsonObject): ModelConnectionDescription {
  const manual = parseManualConfig(config);
  const provider = manual.providers.find(({ id }) => id === manual.activeProviderId);
  const model = provider?.models.find(({ id }) => id === manual.activeModelId);
  const credentialRequired = provider?.authMode === 'api-key';
  const settings = provider
    ? {
        baseUrl: provider.baseUrl,
        model: model?.id ?? '',
        authMode: connectionAuthMode(provider.authMode),
      }
    : null;
  const capabilities = model && {
    contextWindow: model.contextWindow,
    maxOutputTokens: model.maxOutputTokens,
    supportsImages: model.supportsImages,
    ...(model.supportsImageGeneration === undefined
      ? {}
      : { supportsImageGeneration: model.supportsImageGeneration }),
  };
  return {
    label: 'Manual',
    synthetic: false,
    settings,
    model: model?.id ?? null,
    credentialRequired,
    credentialWritable: credentialRequired,
    ...(capabilities ? { capabilities } : {}),
    manual,
  };
}

export function createManualConnectionPlugin(portsFor: ModelConnectionPortsFor): PluginDefinition {
  return definePlugin({
    activate(context) {
      const description = describeManualConfig(context.config);
      context.provide('manual', {
        describe: async () => ({ ...description }) as unknown as JsonValue,
      });
      const { model, settings } = description;
      if (!model || !settings) return;
      const ports = portsFor(context);
      const transport = ports.authorizedResponses(settings.baseUrl);
      context.effect(() => () => transport.close());
      context.effect(() => ports.bind({ model, client: transport.client }));
    },
  });
}

export default definePlugin({
  activate() {
    throw new KernelFault('not-ready');
  },
});
