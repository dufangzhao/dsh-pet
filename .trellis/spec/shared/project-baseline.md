# Desktop pet project baseline

This source-backed guide describes the existing repository at `b9a803e`. Use it when a generic Trellis template assumes a different stack or directory layout. It does not authorize future architecture changes.

Current additive application contracts are in [plugin-application-contracts.md](plugin-application-contracts.md). The headless text service has its own [executable contracts](../backend/companion-service.md), including the actual `node:sqlite` plugin, plus [replaceable model connection contracts](../backend/model-connections.md). For the current shared Main/preload entry, use [desktop client contracts](../backend/desktop-companion.md). The following historical baseline remains the source for unchanged desktop/native services.

## Actual boundaries

- This is a pnpm workspace. `apps/desktop` is Electron45/React19/Vite; `packages/contracts` holds browser-safe shared contracts, `packages/host-kernel` owns lifecycle/tasks/config/permissions, and `packages/plugin-sdk` exposes owner-bound plugin services. See the root and package manifests.
- Console UI lives in `apps/desktop/src/renderer/console`; pet UI is the sibling `pet` directory. Existing console styles are plain CSS/custom properties with `@pet/ui-kit`. Tailwind is installed, but its presence is not a reason to replace the console styling system.
- Runtime storage is `ConfigService` with `FileConfigStore`, scoped plugin-data directories, and `FileCiphertextStore` through `CredentialBroker` (`apps/desktop/src/main/desktop-host.ts`). This desktop baseline has no SQLite/Drizzle database or Zod stack; the new standalone service adds SQLite through its state-provider plugin. Contracts use JSON Schema and AJV (`packages/contracts/package.json`).
- Main/preload/renderer are separate authority boundaries. Renderer imports contract types and fixed frozen bridges; do not import host-kernel, filesystem, validation runtime, Electron, or plaintext credentials into UI components. See `apps/desktop/src/preload/console-bridge.ts` and `demo-bridge.ts`.

## Reuse before extending

- Keep one plugin model. See [controlled UI contributions](adr/0001-controlled-ui-contributions.md), the [unified plugin model](adr/0010-unified-plugin-model.md), and the current contract, runtime, and SDK documents. Builtin distribution does not imply blanket permission.
- Config storage identity is exactly pluginId + instanceId. Runtime authority also includes generation. Project `OwnerRef` explicitly when crossing into storage (`apps/desktop/src/main/console-config-request.ts:34`). Saves use expectedRevision; do not create shadow local persistence or silently overwrite conflicts.
- `PluginManager` owns lifecycle and contribution cleanup. `TaskSupervisor` owns intents, cancellation and capability work. Reuse these rather than adding a second manager or untracked background job.
- The existing working recording owner is `use-demo.ts`. Device setup, tail flush, ordered binary acknowledgments, AbortSignal cleanup and error preservation live under `renderer/console/demo/`. Keep capture ownership above page navigation. Snapshot request ordering is not recording identity.
- Real reply generation is optional. Offline scripted replies are explicitly labeled; secret presence is not a successful connection test. Do not fabricate connected providers, hardware readiness, saved settings, or applied behavior.

## UI and error conventions

- User-facing controls describe useful outcomes; technical diagnostics and machine schemas are not daily UI. Source/permission decisions still show understandable requested effects.
- Use `Result<T>` / fixed `KernelError` from contracts at boundaries, as in the existing console handlers. Preserve actual returned state even when an operation reports failure. No new HTTP error hierarchy or swallowed persistence errors.
- Existing shell navigation uses React state because the trusted bridge checks the exact loaded URL. Do not introduce URL/hash navigation without changing that contract deliberately.
- Use original local assets and system fonts. Coopanion is a design/reference source; its code, brand and character assets are not copied.

## Documentation and evidence

- Store task requirements in `prd.md`, task-specific research in `research/`, and work status, handoff notes, and open checks in `progress.md` inside the task directory. Link supporting files from the task record and archive completed tasks with the Trellis workflow.
- Save selected screenshots, reports, and reproduction notes under the current task's `evidence/`. Use `.cache/` or the existing ignored output location for raw runs, then keep the evidence needed to verify the outcome.
- Put durable development rules in `.trellis/spec/`, architecture decisions in [the ADR directory](adr/), and session journals in `.trellis/workspace/`. Link to the source record when a guide needs to reference it.
- Use [docs/](../../../docs/README.md) for current operating, deployment, and developer guides. Use `qa/` for runnable checks, fixtures, launchers, and their operating instructions.

## Verification

Run `pnpm check` for workspace types/tests/QA/lint/format/build. Use focused meaningful regressions while implementing. Native Electron acceptance scripts run serially under `qa/probes`; use isolated profiles and public WAV fake devices, with real permission decisions. Do not add the automatic media-consent flag when testing authority. Keep the shipped sandbox enabled for Windows portable acceptance. Native probes run with `--no-sandbox` only count as diagnostic evidence.

`pnpm check` is a Linux gate. On Windows it cannot pass: `plugins/cloud-exec`, `plugins/text-client` and `plugins/qq-media-codec` declare Linux-only platforms, `cloud-exec` needs Docker, and its suite also creates symlinks that a non-elevated Windows user cannot create. The desktop suite is load-sensitive too — at the default worker count two unrelated plugin-activation cases can exceed the deliberate 5s budget, so use `--maxWorkers=4` there. Neither is a Windows desktop regression; the Windows-specific gates are listed in [local-plugin-host](../backend/local-plugin-host.md).

Read `AGENTS.md` for restraint/readability and the current task PRD/design/implementation plan for scope. The generic template files are references, not evidence of dependencies that exist in this repository.
