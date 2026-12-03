import { definePlugin, type PluginDefinition } from '@pet/plugin-sdk';
import type { JsonObject, JsonValue } from '@pet/contracts';
import {
  parseResponsesConnectionSettings,
  type ImageModelProvider,
  type ModelConnectionDescription,
  type ModelConnectionPortsFor,
} from '@pet/companion-runtime';
import { KernelFault } from '@pet/host-kernel';
import { createMagpieImageProvider } from './image-provider.js';

export { createMagpieNativeProvider } from './native-provider.mjs';
export { MAGPIE_LOCAL_CLIENT_ID, type MagpieCatalogFeed } from './catalog.js';
export { readMagpieHandoff } from './handoff.js';
export { readMagpieImageCatalog, readMagpieLocalGateway } from './local-gateway.js';
export { createMagpieImageProvider, type MagpieImageProviderOptions } from './image-provider.js';

export function parseMagpieConfig(config: JsonObject) {
  const { magpieManaged, magpieSource, ...connection } = config;
  const settings = parseResponsesConnectionSettings(connection);
  if (
    magpieManaged !== undefined &&
    (magpieManaged !== true || settings.authMode !== 'local-client-id')
  )
    throw new KernelFault('invalid-input');
  if (magpieSource !== undefined) {
    const url = new URL(settings.baseUrl);
    if (
      magpieManaged !== true ||
      magpieSource !== 'local-gateway' ||
      url.protocol !== 'http:' ||
      url.hostname !== '127.0.0.1' ||
      url.pathname !== '/v1'
    )
      throw new KernelFault('invalid-input');
  }
  return settings;
}

export function describeMagpieConfig(config: JsonObject): ModelConnectionDescription {
  const settings = parseMagpieConfig(config);
  return {
    label: 'Magpie',
    synthetic: false,
    settings,
    model: settings.model || null,
    credentialRequired: settings.authMode === 'gateway-key',
    credentialWritable: settings.authMode === 'gateway-key',
  };
}

/** Ordinary plugin; the host binds credentials/native references, never a gateway process. */
export function createMagpieConnectionPlugin(
  portsFor: ModelConnectionPortsFor,
  imageProvider: ImageModelProvider = createMagpieImageProvider(),
): PluginDefinition {
  return definePlugin({
    activate(context) {
      const description = describeMagpieConfig(context.config);
      context.provide('magpie', {
        describe: async () => ({ ...description }) as unknown as JsonValue,
      });
      // The QQ participation plugin reuses the text factory under its own manifest.
      if (context.owner.pluginId === 'pet.model-connection-magpie') {
        context.provide('image', {
          catalog: async ({ signal }) =>
            (await imageProvider.catalog(signal)) as unknown as JsonValue,
        });
      }
      if (!description.model || !description.settings) return;
      const ports = portsFor(context);
      const transport = ports.authorizedResponses(description.settings.baseUrl);
      context.effect(() => () => transport.close());
      context.effect(() =>
        ports.bind({ model: description.model ?? '', client: transport.client }),
      );
    },
  });
}

// Generic loading cannot manufacture a host-native port or gateway credential.
export default definePlugin({
  activate() {
    throw new KernelFault('not-ready');
  },
});
