# TypeScript conventions

> TypeScript 6 with the strict workspace base configuration.

## Compiler baseline

`tsconfig.base.json` sets `target`/`lib` ES2023, `module`/`moduleResolution` NodeNext, and:

```
strict, noUncheckedIndexedAccess, exactOptionalPropertyTypes, noImplicitOverride,
noImplicitReturns, noFallthroughCasesInSwitch, noPropertyAccessFromIndexSignature,
useUnknownInCatchVariables, isolatedModules, verbatimModuleSyntax, noEmit
```

Packages extend this file; do not weaken a flag locally to make an error disappear.

## Explicit return types

Exported functions state their return type. This documents the contract at the package boundary and catches accidental shape changes.

```typescript
// BAD: the exported contract is inferred
export function getSnapshot(id: string) {
  return store.read(id);
}

// GOOD
export function getSnapshot(id: string): Snapshot | undefined {
  return store.read(id);
}
```

## Type imports

`verbatimModuleSyntax` is enabled, so type-only imports must be marked:

```typescript
import type { ApplicationPreferences } from '@pet/contracts';
import { APPLICATION_PROFILE_SCHEMA } from '@pet/contracts';
```

## Runtime validation: JSON Schema + AJV

External data is validated with JSON Schema and AJV in the owning host package. There is no runtime schema library layered on top.

```typescript
import { Ajv } from 'ajv';
import type { JSONSchema7 } from 'json-schema';

const validate = new Ajv({ allErrors: true }).compile(APPLICATION_PROFILE_SCHEMA);

export function readProfile(value: unknown): ApplicationPreferences | undefined {
  if (!validate(value)) {
    return undefined;
  }
  return value as ApplicationPreferences;
}
```

- Keep the schema next to the type it describes, in `packages/contracts` when it is browser-safe.
- Validate at the entry point; do not re-validate the same object in every internal function.
- A validation failure returns a real error; it never silently substitutes defaults.

## Discriminated unions

Narrow with the discriminant instead of truthiness when both branches carry data:

```typescript
type LoadState =
  | { status: 'ready'; value: Snapshot }
  | { status: 'failed'; error: string };

const state: LoadState = load();

if (state.status === 'ready') {
  console.log(state.value);
} else {
  console.log(state.error);
}
```

## Unknown over any

```typescript
// BAD
function parse(input: any) {}

// GOOD
function parse(input: unknown): ParsedValue | undefined {}
```

Use `unknown` plus a type guard or a schema parse. Do not add `// @ts-ignore` or `@ts-expect-error` to pass a broken call site.

## Optional and undefined

`exactOptionalPropertyTypes` is on, so `{ value?: string }` does not accept an explicit `undefined`. Write the type you mean and omit absent properties instead of assigning `undefined`.

## Imports across packages

- `packages/contracts` is browser-safe. It must not import Node built-ins, Electron, AJV or semver.
- Renderer code imports `@pet/contracts` and the frozen preload bridge only.
- Main-process and plugin code import `@pet/host-kernel` and `@pet/plugin-sdk` as needed.
- Do not create path aliases that bypass the package exports map.

## Browser safety

`packages/contracts` is loaded by the renderer. Even a type-only import can pull a value into the bundle, so keep runtime code out of it and use `import type` for types.

## Summary

| Practice                              | Reason                               |
| ------------------------------------- | ------------------------------------ |
| Explicit return types on exports      | stable package contract              |
| `import type`                         | required by `verbatimModuleSyntax`   |
| JSON Schema + AJV at boundaries       | one runtime validation mechanism     |
| Discriminant narrowing                | correct union handling               |
| `unknown`, not `any`                  | forces an explicit decision          |
| No relaxation of the base tsconfig    | one strictness level across packages |
