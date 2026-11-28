# Code quality guidelines

> Mandatory engineering rules for the `dsh-pet` workspace.

## Package manager

Use `pnpm` (workspace root `packageManager: pnpm@11.24.0`). Do not run `npm install`, `yarn`, or a second lockfile. Every command runs from the repository root unless a package filter is explicit:

```sh
pnpm --filter @pet/desktop test -- --run
pnpm -r typecheck
```

## Formatting and linting

Prettier is the formatter and ESLint is the linter; `eslint-config-prettier` keeps them from fighting.

| Tool     | Configuration                                                        |
| -------- | -------------------------------------------------------------------- |
| Prettier | 100 columns, 2 spaces, single quotes, semicolons, trailing commas, LF |
| ESLint   | `@eslint/js` recommended + `typescript-eslint` recommended            |
| TS rules | `consistent-type-imports` error; unused vars error with `_` allowed   |

```sh
pnpm lint
pnpm format:check
pnpm format   # writes the fix
```

Do not add a per-package formatter or a second lint config. Do not disable a rule locally without a concrete reason in the same change.

## TypeScript strictness

The workspace inherits `tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noPropertyAccessFromIndexSignature`, `useUnknownInCatchVariables`, `isolatedModules` and `verbatimModuleSyntax`.

- Narrow `unknown` explicitly instead of casting it.
- A non-null assertion needs a locally proven invariant; prefer an early return or an explicit error.
- Handle the checked index case rather than assuming an array element exists.

## Naming conventions

| Item             | Convention                  | Example                          |
| ---------------- | --------------------------- | -------------------------------- |
| Source file      | kebab-case                  | `companion-client-controller.ts` |
| React component  | PascalCase file and export  | `PetBubble.tsx`                  |
| Hook             | camelCase with `use` prefix | `use-companion-snapshot.ts`      |
| Test file        | same name + `.test`         | `qq-setup.test.ts`               |
| Directory        | kebab-case                  | `local-plugin-host/`             |
| Constant         | SCREAMING_SNAKE_CASE        | `MAX_SNAPSHOT_BYTES`              |
| Type / interface | PascalCase                  | `ApplicationPreferences`         |

Booleans use an `is`, `has`, `should` or `can` prefix when the meaning would otherwise be ambiguous.

## Error handling

Boundaries return `Result<T>` with a fixed `KernelError` from `packages/contracts`. Do not add a second HTTP-style error hierarchy inside the host or a plugin.

```typescript
// Boundary: report the real failure
return { ok: false, error: { code: 'conflict', message: 'revision changed' } };
```

- Never swallow an exception or turn a failed write into a success response.
- Preserve the actual returned state when an operation fails.
- Do not retry silently or fabricate a connected provider, saved setting or completed action.
- A user-facing message states the outcome; technical detail goes to logs or diagnostics.

## Testing

Vitest is the test runner for workspace packages; QA probes under `qa/` use `node --test`.

- Co-locate focused tests as `<name>.test.ts`.
- Test the real behavior and its regression, not implementation details.
- Use the public entry point of a package; do not reach into private files.
- Desktop tests run with `--maxWorkers=4` because plugin activation has a deliberate 5 second budget and the default worker count is load-sensitive.

```sh
pnpm --filter @pet/desktop test -- --run --maxWorkers=4
pnpm --filter @pet/companion-service test -- --run
```

## Before every commit

```sh
pnpm typecheck
pnpm lint
pnpm format:check
```

Run the affected tests too. The complete Linux and Windows gates are listed in [project-baseline.md](./project-baseline.md#verification).

## Summary

| Rule                        | Reason                                   |
| --------------------------- | ---------------------------------------- |
| pnpm only                   | one lockfile and one dependency graph    |
| ESLint + Prettier           | one format and lint contract             |
| Strict TypeScript           | boundary errors surface at compile time  |
| JSON Schema + AJV           | runtime validation at the real boundary  |
| `Result<T>` / `KernelError` | consistent, honest boundary outcomes     |
| Focused tests               | regression protection without duplication |
