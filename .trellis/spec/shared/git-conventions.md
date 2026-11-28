# Git conventions

> Conventional Commits, module-scoped history and honest verification.

## Commit message format

```
type(scope): description

[optional body]

[optional footer]
```

### Types

| Type       | Use                                                       |
| ---------- | --------------------------------------------------------- |
| `feat`     | New user-visible capability                               |
| `fix`      | Bug fix                                                   |
| `refactor` | Code change that neither fixes a bug nor adds a feature   |
| `docs`     | Documentation, specs or task records                      |
| `test`     | Adding or updating tests                                  |
| `chore`    | Build, dependencies, tooling or repository maintenance    |
| `perf`     | Performance improvement                                   |
| `style`    | Formatting only                                           |

### Scopes

Use a real workspace area, not a template placeholder:

| Scope              | Area                                             |
| ------------------ | ------------------------------------------------ |
| `desktop`          | `apps/desktop`                                   |
| `companion-service`| `apps/companion-service`                         |
| `contracts`        | `packages/contracts`                             |
| `kernel`           | `packages/host-kernel` or `packages/plugin-sdk`  |
| `plugins`          | `plugins/*`                                      |
| `qa`               | `qa/` probes, fixtures and launchers             |
| `docs`             | `README.md` and `docs/`                          |
| `trellis`          | `.trellis/` specs, tasks and workspace records   |

### Examples

```bash
feat(desktop): add the QQ onboarding bubble step
fix(companion-service): preserve the saved revision on a failed reset
refactor(plugins): retire the first-generation local demo plugins
docs(trellis): purge generic spec templates and archive stale tasks
chore(desktop): refresh the Windows portable package
```

## Branch and history

- The local main branch is `main`.
- Do not rewrite already pushed history.
- Do not push or open a pull request unless the task explicitly authorizes it.
- Keep commits module-scoped so a review can follow one area at a time. A mixed "cleanup everything" commit is a last resort.
- Use a branch named `type/description` when a task asks for one, for example `feat/qq-onboarding`.

## Pre-commit checklist

- [ ] `pnpm typecheck` passes.
- [ ] `pnpm lint` passes.
- [ ] `pnpm format:check` passes.
- [ ] The affected package tests pass.
- [ ] The commit contains only the intended area.
- [ ] No secret, personal chat, recording, model weight, dependency directory or temporary screenshot is staged.

The full gate depends on the platform: `pnpm check` is the Linux gate, while Windows uses the per-package gates in [project-baseline.md](./project-baseline.md#verification).

## Pull request title

Same format as the commit message. The body states the outcome, the verification actually run, and any remaining limitation once.

## Language

All documentation in this directory is written in English.
