# Code reuse thinking guide

> **Purpose**: find the existing pattern before writing another copy of it.

## Why think about reuse

- The pattern already exists somewhere in `packages/` or another plugin.
- The shared abstraction is already there; copying it with small edits creates two sources of truth.
- The same type is already declared in `packages/contracts`.
- A later change now needs five edits instead of one.

## Pre-modification checklist

> **Before modifying a shared value or contract, search first.**

```sh
rg "the_value_to_change" --type ts
rg "contractOrSettingName" --type ts
```

- [ ] How many files define this value?
- [ ] If two or more, extract a shared constant first, then modify.
- [ ] After the change, are all call sites updated?

## Pre-coding checklist

### 1. Does this pattern already exist?

- [ ] Search for similar function names.
- [ ] Check `packages/contracts`, `packages/plugin-sdk` and `packages/host-kernel` for an existing helper.
- [ ] Look for an existing hook or controller in `apps/desktop/src/renderer` and `apps/desktop/src/main`.
- [ ] Check whether a plugin already provides the capability.

```sh
# Before creating a utility
rg "isDirectory|checkDirectory" --type ts

# Before creating another request handler
rg "createHostRequest|requestHandler" apps packages plugins --type ts
```

If you find existing code, reuse it, extend it, or move it to the correct shared package. Do not create a duplicate.

### 2. Am I defining a type that exists?

- [ ] Browser-safe shared types belong in `packages/contracts`.
- [ ] Plugin-facing ports belong in `packages/plugin-sdk`.
- [ ] Host lifecycle and task types belong in `packages/host-kernel`.
- [ ] Renderer code imports contract types; it does not redefine them.

```typescript
// BAD: a second declaration of a shared shape
interface ApplicationPreferences {
  persona: string;
}

// GOOD: import the source of truth
import type { ApplicationPreferences } from '@pet/contracts';
```

### 3. Is this a repeated pattern?

| Count | Action                                       |
| ----- | -------------------------------------------- |
| 1     | Write it directly.                           |
| 2     | Consider extraction, but waiting is allowed. |
| 3+    | Extract to the correct shared location.      |

### 4. Where does shared code belong?

| Code type                          | Location                                          |
| ---------------------------------- | ------------------------------------------------- |
| Browser-safe types and schemas     | `packages/contracts/src/`                         |
| Plugin SDK ports and owners        | `packages/plugin-sdk/src/`                        |
| Host lifecycle, tasks, permissions | `packages/host-kernel/src/`                       |
| Shared UI primitives and tokens    | `packages/ui-kit/src/`                            |
| Desktop main-process helpers       | `apps/desktop/src/main/` beside their real owner  |
| Desktop renderer hooks/components  | `apps/desktop/src/renderer/`                      |
| Plugin behavior                    | the owning `plugins/<plugin-id>/` package         |
| Companion service contracts        | `apps/companion-service/src/`                     |

Do not invent a new `shared/` or `utils/` bucket when an owned package already exists.

## Common reuse patterns

### Pattern 1: JSON Schema plus TypeScript type

The repository validates external data with JSON Schema and AJV. Keep the schema and the inferred type together in the owning package.

```typescript
// packages/contracts/src/application.ts
import type { JSONSchema7 } from 'json-schema';

export const APPLICATION_PROFILE_SCHEMA: JSONSchema7 = {
  type: 'object',
  additionalProperties: false,
  properties: {
    persona: { type: 'string' },
  },
};

export interface ApplicationPreferences {
  persona: string;
}
```

Do not add a second runtime validator or a parallel hand-written parser for the same shape.

### Pattern 2: Result values at boundaries

```typescript
// packages/contracts
export type Result<T> = { ok: true; value: T } | { ok: false; error: KernelError };
```

Reuse the fixed `Result<T>` / `KernelError` instead of inventing a per-module success shape.

### Pattern 3: Request builders

Host request handlers share one validation and authorization entry. Extend the existing request helper instead of adding another `ipcMain.handle` wrapper.

### Pattern 4: Capability ports

When two features need the same device capability, define or reuse a `plugin-sdk` port. Do not import one plugin's implementation from another plugin.

## Red flags

| Red flag                               | What it means                                   |
| -------------------------------------- | ----------------------------------------------- |
| Copy-pasting a function                | Extract it to its real owner.                   |
| Same schema in two packages            | Consolidate into `packages/contracts`.          |
| Similar request validation             | Reuse the host request helper.                  |
| Repeated date or path formatting       | Reuse the existing utility.                     |
| A plugin importing another plugin      | Define a capability port instead.               |
| A renderer importing `host-kernel`     | Move the logic behind the preload contract.     |

## Refactoring decision

```
Is it duplicated three or more times?
|-- Yes -> Extract now.
+-- No -> Will it be needed again in the same area soon?
    |-- Yes -> Extract now.
    +-- No -> Leave it local and keep it obvious.
```

## Lessons learned

### Case 1: A second persistence writer

**Problem**: a feature kept its own local copy of saved settings and wrote it back independently.

**Rule**: configuration identity is `pluginId` + `instanceId` and `ConfigService` is the only writer. Drafts live in the renderer; they do not become a second store.

### Case 2: Contract drift across the preload boundary

**Problem**: the renderer defined its own response type and drifted from the main-process result.

**Rule**: import the type from `packages/contracts`. Run the affected typecheck before claiming the boundary is consistent.

### Case 3: Duplicate utility discovered after implementation

**Problem**: `isDirectory()` was written in a new file while another package already exported it.

**Rule**: search before creating any utility. The search belongs at the start of implementation, not during review.

## Quick reference

```sh
# 1. Search for an existing pattern
rg "keyword" apps packages plugins

# 2. Check the shared packages
rg --files packages/contracts packages/plugin-sdk packages/host-kernel

# 3. Check existing renderer hooks
rg --files apps/desktop/src/renderer -g "use-*.ts*"
```

**Core principle**: if you are about to copy-paste, stop and find the existing owner.
