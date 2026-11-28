# Thinking guides

> **Purpose**: systematic pre-coding questions that catch boundary, reuse and semantic bugs before they ship.
>
> **Core philosophy**: thirty minutes of thinking saves three hours of debugging.

## Why thinking guides

Most defects and tech debt come from questions nobody asked, not from missing skill:

- What happens at the renderer → preload → main → plugin boundary?
- Does this pattern already exist in `packages/` or another plugin?
- What does this field mean now, and who else reads it?
- Will the next maintainer understand why this exists?

## Available guides

| Guide                                                             | Purpose                                                      | When to use                                          |
| ----------------------------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------- |
| [Cross-Layer Thinking](./cross-layer-thinking-guide.md)           | Trace data and authority across process boundaries           | Features spanning three or more layers               |
| [Pre-Implementation Checklist](./pre-implementation-checklist.md) | Verify readiness before coding                               | Before starting any feature implementation           |
| [Bug Root Cause Analysis](./bug-root-cause-thinking-guide.md)     | Classify a bug and decide whether it was preventable         | After fixing any non-trivial bug                     |
| [Code Reuse Thinking](./code-reuse-thinking-guide.md)             | Find existing patterns and avoid duplication                 | When similar code appears again                      |
| [Semantic Change Checklist](./semantic-change-checklist.md)       | Update every consumer when data interpretation changes       | When changing how a field or type is interpreted     |

## When to use which guide

### Cross-layer issues

Use [Cross-Layer Thinking](./cross-layer-thinking-guide.md) when:

- [ ] The feature touches renderer, preload, main, host-kernel and a plugin.
- [ ] A contract crosses the `packages/contracts` boundary.
- [ ] The companion service and a desktop client both read the same fact.
- [ ] You are not sure which process owns the authority.

### Before writing code

Use [Pre-Implementation Checklist](./pre-implementation-checklist.md) when:

- [ ] About to add a constant or config value.
- [ ] About to implement new logic.
- [ ] About to define a type.
- [ ] About to create a component.
- [ ] It feels like you have seen similar code before.

### After fixing bugs

Use [Bug Root Cause Analysis](./bug-root-cause-thinking-guide.md) when:

- [ ] The bug took more than thirty minutes to debug.
- [ ] It involved unexpected library behavior.
- [ ] It involved an assumption about function or process behavior.
- [ ] Similar bugs have occurred before.

### Code organization

Use [Code Reuse Thinking](./code-reuse-thinking-guide.md) when:

- [ ] You are writing similar code to something that exists.
- [ ] The same pattern appears three or more times.
- [ ] You are adding a new field in multiple places.
- [ ] You are creating a new utility or helper function.

### Semantic changes

Use [Semantic Change Checklist](./semantic-change-checklist.md) when:

- [ ] Changing what a field value **means**, not just adding a value.
- [ ] Changing timestamp units or another stored representation.
- [ ] Removing or redefining enum values.
- [ ] Changing how null, undefined or a default is interpreted.

## The pre-modification rule

> **Before changing any value, search first.**

```sh
rg "value_to_change" --type ts
rg "CONFIG_NAME" --type ts -c
```

This single habit prevents most "forgot to update the other caller" bugs.

## Real layers in this repository

```
Renderer (React 19, console or pet bubble)
        |
        v
Frozen preload bridge (packages/contracts types only)
        |
        v
Electron main host (PluginManager, TaskSupervisor, ConfigService)
        |
        v
Plugin SDK capability ports
        |
        v
Plugins (desktop/local plugin host/companion service)
        |
        v
Durable state (FileConfigStore, credential broker, node:sqlite state provider)
```

Each boundary can change representation or ownership: serialization restricts what may cross, async timing reorders responses, and a plugin generation can change while a request is in flight. Check the actual contract in `packages/contracts` and the relevant backend spec rather than assuming a layer behaves like the renderer.

## Core principles

1. **Search before writing** — reuse or extend an existing pattern.
2. **Think before code** — five minutes of checklist saves fifty minutes of debugging.
3. **Write assumptions down** — make implicit contracts explicit.
4. **Verify every layer** — a change often needs a contract, host and UI update.
5. **Learn from bugs** — record the durable lesson in the right spec, not in chat.

## Contributing

1. A general thinking pattern belongs in an existing guide or a new guide here.
2. A bug lesson belongs in the "Lessons Learned" section of the relevant guide.
3. A project-specific executable rule belongs in `.trellis/spec/backend`, `.trellis/spec/frontend` or `.trellis/spec/shared`.

## Language

All documentation in this directory is written in English.
