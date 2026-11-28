# dsh-pet development specs

These are the project-specific guidelines loaded by Trellis workers before coding in this repository. They describe the real `dsh-pet` stack — not a generic Electron template.

## Stack

| Area            | Reality                                                                                       |
| --------------- | --------------------------------------------------------------------------------------------- |
| Desktop         | Electron 45, React 19, Vite 8, TypeScript 6                                                   |
| Workspace       | pnpm 11 workspace monorepo; Node 26.13+ for the companion service                              |
| Agent runtime   | Project-owned `packages/host-kernel` + `packages/plugin-sdk`; Cortico 0.2.7 behind the harness plugin |
| Model gateway   | Magpie through the `model-connection-magpie` plugin                                            |
| Durable state   | `ConfigService` + `FileConfigStore` and a `node:sqlite` state provider; no ORM                 |
| Contract schema | JSON Schema validated with AJV in `packages/contracts`                                         |
| Quality         | ESLint 10 + Prettier 3 + Vitest; Conventional Commits                                          |

## Start here

1. [Project baseline](./shared/project-baseline.md) — architecture, real boundaries, documentation and verification conventions.
2. [Shared guidelines](./shared/index.md) — code quality, TypeScript, Git, the executable desktop contracts and the multi-agent workflow.
3. The layer index for the area you are changing:
   - [Backend](./backend/index.md) — desktop host, local plugin host and companion service.
   - [Frontend](./frontend/index.md) — console and pet renderer.
4. [Thinking guides](./guides/index.md) — cross-layer, reuse, semantic-change and bug analysis.

## Layout

### [Shared](./shared/index.md)

Cross-cutting rules and executable desktop contracts:

- [Project baseline](./shared/project-baseline.md)
- [Code quality](./shared/code-quality.md)
- [TypeScript](./shared/typescript.md)
- [Git conventions](./shared/git-conventions.md)
- [Plugin and application contracts](./shared/plugin-application-contracts.md)
- [Multi-agent workflow](./shared/multi-agent-workflow.md) — roles, effort tiers and the dispatch contract (Chinese)
- [Architecture decisions](./shared/adr/) — 17 accepted ADRs

### [Backend](./backend/index.md)

Host and service contracts:

- [Companion service](./backend/companion-service.md)
- [Desktop companion](./backend/desktop-companion.md)
- [Local plugin host](./backend/local-plugin-host.md)
- [Model connections](./backend/model-connections.md)
- [Persona and memory](./backend/persona-memory.md)
- [QQ platform entry](./backend/qq-platform-entry.md)
- [Shared speech output](./backend/shared-speech-output.md)
- [Shared voice input](./backend/shared-voice-input.md)

### [Frontend](./frontend/index.md)

Renderer contracts:

- [Project patterns](./frontend/project-patterns.md)
- [Model settings](./frontend/model-settings.md)
- [Persona and memory](./frontend/persona-memory.md)
- [QQ management](./frontend/qq-management.md)
- [Shared desktop entry](./frontend/shared-desktop-entry.md)

### [Guides](./guides/index.md)

Thinking guides:

- [Cross-layer thinking](./guides/cross-layer-thinking-guide.md)
- [Pre-implementation checklist](./guides/pre-implementation-checklist.md)
- [Code reuse thinking](./guides/code-reuse-thinking-guide.md)
- [Bug root-cause analysis](./guides/bug-root-cause-thinking-guide.md)
- [Semantic change checklist](./guides/semantic-change-checklist.md)

## Usage

- Read the project baseline and the layer index before writing code.
- Load the specific contract document for the feature you touch; task manifests usually name it.
- Run the verification listed in the baseline; report only what actually passed.
- Add a durable rule here only after the behavior is real. Task-specific findings belong in the task directory.

## Language

All documentation under `.trellis/spec/` is written in English, except accepted ADRs that were recorded in Chinese and [multi-agent-workflow.md](./shared/multi-agent-workflow.md), which is written in Chinese.
