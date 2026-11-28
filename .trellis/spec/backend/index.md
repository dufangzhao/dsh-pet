# Backend development guidelines

These are the executable contracts for `dsh-pet`'s main processes: the Electron desktop host, the local plugin host, and the headless companion service. Read [the shared project baseline](../shared/project-baseline.md) first.

The real stack is Electron 45 + TypeScript 6 with the project-owned `packages/host-kernel` and `packages/plugin-sdk`. Desktop configuration and credentials use `ConfigService`, scoped plugin-data directories and the credential broker. The companion service adds `node:sqlite` through its state-provider plugin. Contracts are JSON Schema validated with AJV. There is no ORM and no separate HTTP error framework.

## Documentation files

| File                                                       | Description                                                                                         | When to read                                              |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| [companion-service.md](./companion-service.md)             | Headless service, State 4, worker and Harness contracts, HTTP/SSE entry                             | Service behavior and feature plugins                      |
| [desktop-companion.md](./desktop-companion.md)             | Shared Main/preload client, source lifetime, saved facts and native publication                     | Desktop service entry and connection/lifecycle changes    |
| [local-plugin-host.md](./local-plugin-host.md)             | Independent local daemon, native console, remote task authority and portable runtime contracts      | Local-host bridge, desktop handoff and package lifecycle  |
| [model-connections.md](./model-connections.md)             | Native connector authority, model configuration/checks and snapshot budget                          | Model-connection plugins and owner APIs                   |
| [persona-memory.md](./persona-memory.md)                   | Canonical persona application, scoped fact authority, CAS/replay and cold migration                 | Persona/memory APIs, Harness context and format upgrades  |
| [qq-platform-entry.md](./qq-platform-entry.md)             | Scoped QQ admission, shared native sources, materials and State 4 delivery facts                    | QQ entry and cross-layer scope/authority changes          |
| [shared-speech-output.md](./shared-speech-output.md)       | Canonical TTS admission, Magpie streaming, bounded playback, real cleanup and settings ownership    | Speech sources, Main/Pet audio and speech configuration   |
| [shared-voice-input.md](./shared-voice-input.md)           | Shared ASR/capture authority, fixed bridge, bounded media, lifetime and UI state contracts          | Service voice sources and web/desktop voice consumers     |

Shared cross-layer rules live in [the shared guidelines](../shared/index.md) and [the desktop application contracts](../shared/plugin-application-contracts.md). Architecture decisions are in [the ADR directory](../shared/adr/).

## Real boundaries

- `packages/contracts` is browser-safe: it must not import Node, Electron, AJV or semver. Runtime validation stays on the host side.
- Main, preload and renderer are separate authority boundaries. Renderer code receives contract types and frozen bridge facades; it never imports `host-kernel`, filesystem APIs or plaintext credentials.
- `PluginManager` owns lifecycle and contribution cleanup. `TaskSupervisor` owns intents, cancellation and capability work. `ConfigService` with `FileConfigStore` owns configuration; `CredentialBroker` with `FileCiphertextStore` owns secrets.
- Configuration identity is `pluginId` + `instanceId`; saves carry `expectedRevision` and cross-owner writes are denied. There is no second persistence writer or silent conflict overwrite.
- `Result<T>` and fixed kernel errors are used at boundaries. Failures preserve the real returned state; persistence and data-integrity errors are reported, not swallowed.

## Verification

Use the workspace scripts from the repository root, not package-local ad-hoc commands:

```sh
pnpm typecheck
pnpm lint
pnpm format:check
pnpm --filter @pet/desktop test -- --run --maxWorkers=4
pnpm --filter @pet/companion-service test -- --run
```

`pnpm check` is the full Linux gate and cannot pass on Windows because several plugins declare Linux-only platforms and need Docker. The Windows-specific gates are listed in [local-plugin-host.md](./local-plugin-host.md).

## Language

All documentation in this directory is written in English.
