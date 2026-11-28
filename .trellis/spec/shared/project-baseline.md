# Desktop pet project baseline

This guide records the accepted architecture and the actual boundaries of `dsh-pet` after the first-generation desktop demo was retired. It describes what the repository implements today; changing the architecture still needs an ADR.

## Unified companion architecture

One persistent Agent serves a desktop pet, an optional local plugin host and platform connectors. The product owns identity, accepted memory, logical work and cross-surface coordination. Cortico is the current Agent Harness behind the `harness-cortico` plugin, not the owner of the product contract.

- The desktop pet is the application entry. The settings console, the pet bubble and the plugin list all live in the same Electron application.
- The built-in Agent service plugin deploys and supervises a local Agent by default. Quitting the pet stops that instance. In remote mode the same plugin attaches to a server Agent and quitting only disconnects the desktop. See [ADR-0017](adr/0017-pet-entry-and-agent-lifecycle.md).
- A local plugin host can keep QQ protocol access alive after the desktop GUI exits. The remote Agent keeps persona, memory, State and work. See [the local host contracts](../backend/local-plugin-host.md).
- The companion service is independently deployable and cloud-capable; its kernel stays minimal and features are plugins. See [ADR-0015](adr/0015-independent-continuous-agent-runtime.md) and [ADR-0016](adr/0016-cloud-service-and-pluggable-features.md).

## Actual stack and boundaries

- pnpm workspace (`pnpm@11.24.0`, Node `>=26.13.0` for the companion service): `apps/desktop` is Electron 45 + React 19 + Vite 8 + TypeScript 6; `apps/companion-service` is the headless service; `packages/contracts` holds browser-safe contracts, `packages/host-kernel` owns lifecycle/tasks/config/permissions, `packages/plugin-sdk` exposes owner-bound plugin services, `packages/companion-runtime` holds the shared runtime, `packages/local-host` hosts local plugins, and `packages/ui-kit` provides UI primitives.
- Active service plugins: `asr-magpie`, `cloud-exec`, `harness-cortico`, `local-host-bridge`, `model-connection-magpie`, `qq-media-codec`, `qq-official`, `qq-onebot`, `qq-participation-magpie`, `shared-qq`, `shared-speech`, `shared-voice`, `state-sqlite`, `text-client`, `tts-magpie`.
- Active desktop/local plugins: `audio-capture`, `avatar-default`, `companion-client`, `local-agent-link`, `page-appearance`, `page-conversation`, `page-persona`, `page-qq`, `page-start`, `profile`, `speech-output`, `ui-settings`. The QQ protocol plugins can also be loaded by the local plugin host.
- Runtime storage is `ConfigService` with `FileConfigStore`, scoped plugin-data directories, and `FileCiphertextStore` through `CredentialBroker` (`apps/desktop/src/main/desktop-host.ts`). The companion service adds SQLite through its `state-sqlite` plugin. There is no ORM and no second database stack. Contracts use JSON Schema and AJV (`packages/contracts/package.json`).
- Console UI lives in `apps/desktop/src/renderer/console`; pet UI is the sibling `pet` directory. Existing styles are plain CSS/custom properties with `@pet/ui-kit`. Tailwind is installed, but its presence is not a reason to replace the console styling system.
- Main/preload/renderer are separate authority boundaries. Renderer imports contract types and fixed frozen bridges; do not import host-kernel, filesystem, validation runtime, Electron, or plaintext credentials into UI components. See `apps/desktop/src/preload/console-bridge.ts` and `apps/desktop/src/main/console-config-request.ts:34`.

## Reuse before extending

- Keep one plugin model. See [controlled UI contributions](adr/0001-controlled-ui-contributions.md), the [unified plugin model](adr/0010-unified-plugin-model.md), and [plugin-application-contracts.md](plugin-application-contracts.md). Builtin distribution does not imply blanket permission.
- Config storage identity is exactly `pluginId` + `instanceId`. Runtime authority also includes generation. Project `OwnerRef` explicitly when crossing into storage. Saves use `expectedRevision`; do not create shadow local persistence or silently overwrite conflicts.
- `PluginManager` owns lifecycle and contribution cleanup. `TaskSupervisor` owns intents, cancellation and capability work. Reuse these rather than adding a second manager or untracked background job.
- The shared voice capture owner lives in `plugins/audio-capture` and is coordinated by `apps/desktop/src/main/shared-voice-*`. Device setup, tail flush, ordered binary acknowledgments, `AbortSignal` cleanup and error preservation belong there. Keep capture ownership above page navigation; snapshot request ordering is not recording identity.
- Real reply generation is optional. Offline scripted replies are explicitly labeled; secret presence is not a successful connection test. Do not fabricate connected providers, hardware readiness, saved settings, or applied behavior.

## UI and error conventions

- User-facing controls describe useful outcomes; technical diagnostics and machine schemas are not daily UI. Source and permission decisions still show understandable requested effects.
- Use `Result<T>` / fixed `KernelError` from contracts at boundaries, as in the existing host request handlers. Preserve actual returned state even when an operation reports failure. No new HTTP error hierarchy or swallowed persistence errors.
- Existing shell navigation uses React state because the trusted bridge checks the exact loaded URL. Do not introduce URL/hash navigation without changing that contract deliberately.
- Use original local assets and system fonts. Coopanion is a design/reference source; its code, brand and character assets are not copied.

## Documentation and evidence

- Store task requirements in `prd.md`, task-specific research in `research/`, and work status, handoff notes, and open checks in `progress.md` inside the task directory. Link supporting files from the task record and archive completed tasks with the Trellis workflow.
- Save selected screenshots, reports, and reproduction notes under the current task's `evidence/`. Use `.cache/` or the existing ignored output location for raw runs, then keep the evidence needed to verify the outcome.
- Put durable development rules in `.trellis/spec/`, architecture decisions in [the ADR directory](adr/), and session journals in `.trellis/workspace/`. Link to the source record when a guide needs to reference it.
- Use [docs/](../../../docs/README.md) for current operating, deployment, and developer guides. Use `qa/` for runnable checks, fixtures, launchers, and their operating instructions.

## Verification

Run `pnpm check` for workspace types, tests, QA probes, lint, format and build. Use focused meaningful regressions while implementing. Native Electron acceptance scripts run serially under `qa/probes`; use isolated profiles and public WAV fake devices, with real permission decisions. Do not add the automatic media-consent flag when testing authority. Keep the shipped sandbox enabled for Windows portable acceptance. Native probes run with `--no-sandbox` only count as diagnostic evidence.

`pnpm check` is the Linux gate. On Windows it cannot pass: `plugins/cloud-exec`, `plugins/text-client` and `plugins/qq-media-codec` declare Linux-only platforms, `cloud-exec` needs Docker, and its suite also creates symlinks that a non-elevated Windows user cannot create. The desktop suite is load-sensitive too: at the default worker count two unrelated plugin-activation cases can exceed the deliberate 5s budget, so use `--maxWorkers=4` there. Neither is a Windows desktop regression; the Windows-specific gates are listed in [local-plugin-host](../backend/local-plugin-host.md).

Read [AGENTS.md](../../../AGENTS.md) for restraint/readability and the current task PRD/design/implementation plan for scope.
