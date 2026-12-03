/** Browser-safe model connection state. Credentials are request-only, never part of views. */
import type { CompanionCommandReceipt } from './companion.js';
import type { KernelError } from './errors.js';
import type { JsonObject } from './json.js';

export interface ResponsesConnectionSettings {
  readonly baseUrl: string;
  readonly model: string;
  readonly authMode: 'local-client-id' | 'gateway-key';
}
export interface CompanionModelCredentialView {
  readonly required: boolean;
  readonly available: boolean;
  readonly source:
    'none' | 'local-client-id' | 'not-required' | 'environment' | 'memory' | 'stored';
  readonly version: string;
  readonly writable: boolean;
}
export const COMPANION_MAGPIE_CONNECTOR_ID = 'pet.model-connection-magpie/magpie';
export const COMPANION_MANUAL_CONNECTOR_ID = 'pet.model-connection-manual/manual';

export interface ModelCapabilitiesMeta {
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
  readonly supportsImages?: boolean;
  readonly supportsImageGeneration?: boolean;
}

export interface ManualProviderModelEntry extends Required<
  Pick<ModelCapabilitiesMeta, 'contextWindow' | 'maxOutputTokens' | 'supportsImages'>
> {
  readonly id: string;
  readonly label: string;
  readonly supportsImageGeneration?: boolean;
}

export interface ManualProviderProfile {
  readonly id: string;
  readonly label: string;
  readonly baseUrl: string;
  readonly authMode: 'api-key' | 'none';
  readonly models: readonly ManualProviderModelEntry[];
}

export interface ManualConnectionSettings {
  readonly providers: readonly ManualProviderProfile[];
  readonly activeProviderId: string | null;
  readonly activeModelId: string | null;
}

export interface CompanionModelCatalogEntry {
  readonly id: string;
  readonly label: string;
  readonly capabilities?: ModelCapabilitiesMeta;
}

/** Fetches a saved provider's catalog using its current credential binding. */
export interface CompanionModelFetchCommand {
  readonly providerId: string;
  readonly expectedConfigRevision: number;
  readonly expectedCredentialVersion: string;
}

export interface CompanionModelFetchResult {
  readonly providerId: string;
  readonly models: readonly CompanionModelCatalogEntry[];
}

export type CompanionImageModelEntry = Pick<CompanionModelCatalogEntry, 'id' | 'label'>;

export interface CompanionImageCatalog {
  readonly status: 'ready' | 'unlinked' | 'empty' | 'invalid';
  readonly connectorId: string | null;
  readonly models: readonly CompanionImageModelEntry[];
  readonly defaultModelId: string | null;
}

export type CompanionMagpieSource = 'handoff' | 'local-gateway';
export function isCompanionMagpieSource(value: unknown): value is CompanionMagpieSource {
  return value === 'handoff' || value === 'local-gateway';
}

export interface CompanionMagpieModel {
  readonly id: string;
  readonly label: string;
  readonly capabilities?: ModelCapabilitiesMeta;
}
export interface CompanionMagpieCatalog {
  readonly status: 'ready' | 'unlinked' | 'empty' | 'invalid';
  readonly revision: string | null;
  readonly models: readonly CompanionMagpieModel[];
  /** Omitted by the original Pet Agent handoff. */
  readonly source?: CompanionMagpieSource;
}
export interface CompanionMagpieSelection {
  readonly catalogRevision: string;
  readonly modelId: string;
  readonly source?: CompanionMagpieSource;
}
export interface CompanionModelConnectorView {
  readonly id: string;
  readonly label: string;
  readonly synthetic: boolean;
  readonly configRevision: number;
  readonly settings: ResponsesConnectionSettings | null;
  readonly model: string | null;
  readonly credential: CompanionModelCredentialView;
  /** Credential availability and version for each saved manual provider. */
  readonly providerCredentials?: Readonly<Record<string, CompanionModelCredentialView>>;
  readonly capabilities?: ModelCapabilitiesMeta;
  readonly manual?: ManualConnectionSettings | null;
  /** Present when the saved model depends on the Magpie catalog. */
  readonly magpie?: { readonly available: boolean; readonly source?: CompanionMagpieSource };
}
export interface CompanionModelBindingView {
  readonly connectorId: string;
  readonly configRevision: number;
  readonly credentialVersion: string;
  readonly providerId?: string;
  readonly modelId?: string;
}
export interface CompanionModelCheckView {
  readonly state: 'unconfigured' | 'configured' | 'validating' | 'verified' | 'failed';
  readonly commandId: string | null;
  readonly binding: CompanionModelBindingView | null;
  readonly startedAt: number | null;
  readonly checkedAt: number | null;
  readonly elapsedMs: number | null;
  readonly evidence: 'network' | 'synthetic' | null;
  readonly error: KernelError | null;
}
export interface CompanionModelView {
  readonly profileRevision: number;
  readonly desired: { readonly mode: 'scripted' | 'model'; readonly connectorId: string };
  readonly applied: CompanionModelBindingView | null;
  readonly enabled: boolean;
  readonly connectors: readonly CompanionModelConnectorView[];
  readonly check: CompanionModelCheckView;
  /** Latest test of a saved model outside the applied binding. */
  readonly diagnosticCheck?: CompanionModelCheckView | null;
  readonly error: KernelError | null;
}
export interface CompanionModelSaveCommand {
  readonly activate?: boolean;
  readonly commandId: string;
  readonly expectedProfileRevision: number;
  readonly connectorId: string;
  readonly expectedConfigRevision: number;
  readonly mode: 'scripted' | 'model';
  readonly config?: JsonObject;
  /** A catalog selection and a manual config are mutually exclusive. */
  readonly magpie?: CompanionMagpieSelection;
}
export interface CompanionModelCredentialCommand {
  readonly connectorId: string;
  /** Selects the manual provider's credential slot. */
  readonly providerId?: string;
  readonly expectedConfigRevision: number;
  readonly expectedCredentialVersion: string;
  readonly apiKey: string | null;
}
export interface CompanionModelTestCommand {
  readonly providerId?: string;
  readonly modelId?: string;
  readonly commandId: string;
  readonly connectorId: string;
  readonly expectedConfigRevision: number;
  readonly expectedCredentialVersion: string;
}
export interface CompanionModelCommandResult {
  readonly receipt: CompanionCommandReceipt;
  readonly view: CompanionModelView;
}
