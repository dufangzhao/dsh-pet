# Shared development guidelines

> Read [the project baseline](./project-baseline.md) first. Architecture decisions are in [the ADR directory](./adr/) and executable desktop contracts are in [plugin-application-contracts.md](./plugin-application-contracts.md).

## Documentation files

| File                                                         | Description                                         | When to read                  |
| ------------------------------------------------------------ | --------------------------------------------------- | ----------------------------- |
| [project-baseline.md](./project-baseline.md)                 | Real repository boundaries, stack and conventions   | Always, before any code       |
| [code-quality.md](./code-quality.md)                         | Formatting, linting, type and error rules           | Always                        |
| [typescript.md](./typescript.md)                             | TypeScript 6 conventions for this workspace         | Type-related decisions        |
| [git-conventions.md](./git-conventions.md)                   | Conventional Commits, scopes and verification gates | Before committing             |
| [plugin-application-contracts.md](./plugin-application-contracts.md) | Executable plugin, bridge, profile and IPC contracts | Plugin or desktop IPC changes |
| [multi-agent-workflow.md](./multi-agent-workflow.md)         | Multi-agent roles and dispatch contract (Chinese)   | Commander or sub-agent entry  |
| [adr/](./adr/)                                               | Accepted architecture decisions                     | Before changing architecture  |

## Quick navigation

| Task                          | File                                                                   |
| ----------------------------- | ---------------------------------------------------------------------- |
| Real stack and boundaries     | [project-baseline.md](./project-baseline.md)                            |
| Format and lint               | [code-quality.md](./code-quality.md)                                    |
| Type annotations and strictness | [typescript.md](./typescript.md)                                      |
| Commit message format         | [git-conventions.md](./git-conventions.md)                              |
| Plugin and IPC contracts      | [plugin-application-contracts.md](./plugin-application-contracts.md)    |
| Multi-agent collaboration     | [multi-agent-workflow.md](./multi-agent-workflow.md)                    |
| Architecture decisions        | [adr/](./adr/)                                                          |

## Core rules

| Rule                                                            | File                                                                |
| --------------------------------------------------------------- | ------------------------------------------------------------------- |
| `pnpm` is the only package manager                              | [code-quality.md](./code-quality.md)                                |
| ESLint and Prettier are the format gate                         | [code-quality.md](./code-quality.md)                                |
| Strict TypeScript; no silent `any`                              | [typescript.md](./typescript.md)                                    |
| Validate external data with JSON Schema + AJV                   | [typescript.md](./typescript.md)                                    |
| Use `Result<T>` / `KernelError` at boundaries                   | [code-quality.md](./code-quality.md)                                |
| Single owner per durable fact; CAS saves                        | [project-baseline.md](./project-baseline.md)                        |
| Conventional Commits                                            | [git-conventions.md](./git-conventions.md)                          |

## Before every commit

```sh
pnpm typecheck
pnpm lint
pnpm format:check
```

Run the affected package tests as well; the full gates differ between Linux and Windows and are listed in [project-baseline.md](./project-baseline.md#verification).

## Code review checklist

- [ ] The change respects owner, preload and renderer authority.
- [ ] External data is validated at the boundary, not in every caller.
- [ ] Errors are reported, not swallowed or turned into fake success.
- [ ] No duplicate type, schema, config writer or utility was introduced.
- [ ] The verification actually run is reported honestly.

## Language

All documentation in this directory is written in English, except accepted ADRs that were recorded in Chinese and [multi-agent-workflow.md](./multi-agent-workflow.md), which is written in Chinese.
