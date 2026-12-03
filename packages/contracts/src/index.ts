/**
 * `@pet/contracts` root entry.
 *
 * Browser-safe by construction: this entry exports only types, pure constants,
 * fixed error copy and JSON Schema *data*. It must never import Node, Electron,
 * Ajv or semver, and must not run code generation on import — the executable
 * validators live in `@pet/contracts/validation`.
 *
 * The desktop pet bridge is defined in `pet-prototype.ts`.
 */

export * from './pet-prototype.js';

export * from './json.js';
export * from './ids.js';
export * from './errors.js';
export * from './patterns.js';
export * from './shared-schemas.js';
export * from './manifest.js';
export * from './permission.js';
export * from './contribution.js';
export * from './resource.js';
export * from './lifecycle.js';
export * from './capability.js';
export * from './task.js';
export * from './media.js';
export * from './control.js';
export * from './host-status.js';
export * from './console.js';
export * from './plugin-settings.js';
export * from './config.js';
export * from './security.js';
export * from './application.js';
export * from './avatar-pack.js';
export * from './avatar-svg.js';
export * from './avatar-script.js';
export * from './pet-preferences.js';
export * from './presentation.js';
export * from './agent-policy.js';
export * from './agent-approval.js';
export * from './agent-skill.js';
export * from './companion.js';
export * from './companion-profile.js';
export * from './companion-memory.js';
export * from './desktop-companion.js';
export * from './audio-capture.js';
export * from './companion-voice.js';
export * from './desktop-voice.js';
export * from './companion-speech.js';
export * from './desktop-speech.js';
export * from './companion-origin.js';
export * from './companion-material.js';
export * from './companion-qq.js';
export * from './local-host.js';
export * from './local-host-process.js';
export * from './local-host-qq.js';
export * from './local-host-console.js';
export * from './desktop-local-host.js';
export * from './qq-setup.js';
export {
  COMPANION_MAGPIE_CONNECTOR_ID,
  COMPANION_MANUAL_CONNECTOR_ID,
  isCompanionMagpieSource,
} from './companion-model.js';
export type {
  ModelCapabilitiesMeta,
  ManualProviderModelEntry,
  ManualProviderProfile,
  ManualConnectionSettings,
  CompanionModelCatalogEntry,
  CompanionModelFetchCommand,
  CompanionModelFetchResult,
  CompanionImageModelEntry,
  CompanionImageCatalog,
  CompanionMagpieCatalog,
  CompanionMagpieModel,
  CompanionMagpieSelection,
  CompanionMagpieSource,
  ResponsesConnectionSettings,
  CompanionModelCredentialView,
  CompanionModelConnectorView,
  CompanionModelBindingView,
  CompanionModelCheckView,
  CompanionModelView,
  CompanionModelSaveCommand,
  CompanionModelCredentialCommand,
  CompanionModelTestCommand,
  CompanionModelCommandResult,
} from './companion-model.js';
