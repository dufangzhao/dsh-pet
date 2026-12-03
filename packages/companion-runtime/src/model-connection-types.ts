import {
  COMPANION_MAGPIE_CONNECTOR_ID,
  COMPANION_MANUAL_CONNECTOR_ID,
  type JsonObject,
  type ManualConnectionSettings,
  type ModelCapabilitiesMeta,
  type ResponsesConnectionSettings,
} from '@pet/contracts';
import type { PluginContext, PluginDefinition } from '@pet/plugin-sdk';
import type { ResponseClient } from '@pet/harness-cortico';
import type { ServicePluginRegistration } from './plugin-host.js';

export type { ResponseClient } from '@pet/harness-cortico';
export const MODEL_CONNECTION_CAPABILITY = 'companion.model.connection@1';
export const MAGPIE_CONNECTION = COMPANION_MAGPIE_CONNECTOR_ID;
export const MANUAL_CONNECTION = COMPANION_MANUAL_CONNECTOR_ID;
export type ModelConnectionPurpose = 'foreground' | 'qq-participation';

export interface TextModelBinding {
  readonly model: string;
  readonly client: ResponseClient;
}
export interface AuthorizedResponseTransport {
  readonly client: ResponseClient;
  close(): Promise<void>;
}
export interface ModelConnectionPorts {
  bind(binding: TextModelBinding): () => Promise<void>;
  authorizedResponses(baseUrl: string): AuthorizedResponseTransport;
}
export type ModelConnectionPortsFor = (context: PluginContext) => ModelConnectionPorts;
export interface ModelConnectionDescription {
  readonly label: string;
  readonly synthetic: boolean;
  readonly settings: ResponsesConnectionSettings | null;
  readonly model: string | null;
  readonly credentialRequired: boolean;
  readonly credentialWritable: boolean;
  readonly capabilities?: ModelCapabilitiesMeta;
  readonly manual?: ManualConnectionSettings | null;
}
export type NativeResponseProviderFactory = (baseUrl: string, apiKey: string) => ResponseClient;

export interface ModelConnectionRegistration extends ServicePluginRegistration {
  readonly connection: {
    readonly providerId: string;
    /** One source/config lifetime belongs to one model purpose. */
    readonly purpose?: ModelConnectionPurpose;
    describeConfig(config: JsonObject): ModelConnectionDescription;
    /** Invoked inside this connector's authorized credential borrow; never a browser hook. */
    readonly nativeProvider?: NativeResponseProviderFactory;
  };
}
export type ModelConnectionFactory = (portsFor: ModelConnectionPortsFor) => PluginDefinition;
