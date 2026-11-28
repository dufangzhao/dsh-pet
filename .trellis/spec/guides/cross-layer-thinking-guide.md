# Cross-layer thinking guide

> **Purpose**: pre-implementation checklist for features that span multiple processes or packages.
>
> **Core principle**: thirty minutes of thinking saves three hours of debugging.

## When to use this guide

Use it when a feature:

- touches renderer, preload, Electron main, `host-kernel` and a plugin;
- crosses the browser-safe `packages/contracts` boundary;
- is read or written by both a desktop client and the companion service;
- receives data from external sources (network, files, another process);
- has event-driven or streaming components.

## Pre-implementation checklist

### 1. Layer identification

- [ ] Renderer (React 19 components, hooks, console or pet bubble)
- [ ] Frozen preload bridge (`packages/contracts` types only)
- [ ] Electron main / desktop host (`PluginManager`, `TaskSupervisor`, `ConfigService`)
- [ ] Plugin SDK capability ports (`packages/plugin-sdk`)
- [ ] Plugin implementation (desktop, local plugin host or companion service)
- [ ] Durable state (`FileConfigStore`, credential broker, `node:sqlite` state provider)
- [ ] File system or external process

### 2. Data flow direction

```
Read Flow:  durable state -> host -> preload -> renderer -> component -> UI
Write Flow: UI -> component -> preload -> host -> plugin -> durable state
Event Flow: plugin/host event -> main -> preload subscription -> renderer projection
```

- [ ] Read-only
- [ ] Write-only
- [ ] Bidirectional
- [ ] Event-driven

### 3. Data format at each boundary

| Layer                | Format                        | Example                                  |
| -------------------- | ----------------------------- | ---------------------------------------- |
| Durable state        | SQLite columns                | `TEXT`, `INTEGER`, Unix milliseconds      |
| Host/plugin          | TypeScript objects            | `{ id: string; createdAt: number }`      |
| Preload/IPC          | Serializable structured clone | `{ id: 'abc', createdAt: 1234567890 }`  |
| Renderer state       | React state and projections   | component props, hook state              |
| UI                   | Rendered output               | HTML and `@pet/ui-kit` components        |

### 3.1 Timestamp convention

Backend and contracts use Unix milliseconds as `number`; the renderer formats for display.

| Layer          | Format           | Code                            |
| -------------- | ---------------- | ------------------------------- |
| Durable state  | `INTEGER`        | stored Unix milliseconds        |
| Host           | Unix ms number   | `date.getTime()`                |
| IPC response   | Unix ms number   | `date.getTime()`                |
| Renderer state | Unix ms number   | pass through                    |
| UI display     | formatted string | `new Date(ms).toLocaleString()` |

```typescript
// BAD: an ISO string over IPC adds parsing and timezone ambiguity
createdAt: entity.createdAt.toISOString();

// GOOD: one number representation
createdAt: entity.createdAt.getTime();
```

### 4. Transformation points

| From           | To               | Owner                         | Location                        |
| -------------- | ---------------- | ----------------------------- | ------------------------------- |
| Stored integer | Unix ms          | state provider / host handler | `apps/companion-service` / main |
| Unix ms        | display string   | renderer component            | UI components                   |
| User input     | validated object | host request boundary         | main / service request handler  |

### 5. Boundary questions

**Preload ↔ Main:**

- Which exact bridge methods are exposed, and are their arguments frozen?
- Does Main check the current trusted frame URL and owner/generation?
- Is the payload structured-clone safe (no functions, no class instances)?
- What does the renderer do when the response is stale or fails?

**Host ↔ Plugin:**

- Which owner and task does the request belong to?
- Does the plugin receive only declared capabilities?
- Can the plugin be disabled while a request is in flight?

**Service ↔ Client:**

- Is this a snapshot, a delta or a command?
- Which side owns the saved revision, and what happens on CAS conflict?
- Does a reconnect replay an already committed effect?

### 6. Edge cases

- [ ] Empty or null data.
- [ ] The durable write fails.
- [ ] The bridge request times out or the window closes mid-operation.
- [ ] The plugin or service is disabled or restarted mid-operation.
- [ ] A referenced entity was deleted by another client.

### 7. Third-party library boundaries

- [ ] What does it export, and which process can load it?
- [ ] Does it require a DOM, Electron or Node-only API?
- [ ] Does it have defaults that silently change behavior when an option is omitted?
- [ ] How does it report errors, and does it swallow them?
- [ ] Does it need bundling or must it stay external?

## Common patterns

### Pattern A: Read flow

Layers: UI -> preload -> main -> host/service -> durable state.

1. Component calls a frozen bridge method.
2. Main resolves owner and generation, then calls the host.
3. Host reads the canonical state.
4. Main returns serialized JSON.
5. Component updates its projection and renders.

Watch for stale responses after navigation, large pages that need a cursor limit, and dates that arrive as numbers.

### Pattern B: Write flow

Layers: UI -> draft/validation -> preload -> main -> host -> durable state.

1. User edits a draft.
2. Renderer validates for UX only.
3. Main validates again and checks the expected revision.
4. Host commits through the single owner.
5. The result preserves the real saved/conflict state.

Never trust renderer validation, and never let a failed save look applied.

### Pattern C: Event-driven updates

Layers: plugin/service event -> main -> preload subscription -> renderer.

1. The owner publishes an event.
2. Main filters it to the authorized owner and generation.
3. Preload forwards it through a disposable subscription.
4. Renderer deduplicates by cursor and updates.

Watch for events arriving after unmount, out-of-order delivery and listeners that are never removed.

### Pattern D: File and media operations

Layers: UI -> preload -> main -> file system or native bridge.

Watch for path separation on Windows, explicit size bounds, permission decisions and cleanup of temporary files.

### Pattern E: Streaming responses

Layers: model/plugin -> service or main -> event stream -> renderer.

Watch for interrupted streams, partial output that must not be committed as complete, and UI that must show a real streaming state.

## Lessons from common bugs

| Bug                        | Root cause                                      | Prevention                              |
| -------------------------- | ----------------------------------------------- | --------------------------------------- |
| `Invalid Date` in UI       | seconds vs milliseconds mismatch                | use milliseconds everywhere             |
| Data not updating          | stale snapshot, no invalidation                 | version the projection, refetch on move |
| Listener leak              | preload subscription not disposed               | return and call the unsubscribe         |
| Type error after IPC       | assumed shape that the contract does not define | validate at the host, import the type   |
| Duplicate operation        | button clicked twice                            | disable while the intent is active      |
| Path errors on Windows     | `/` instead of `path.join()`                    | use the `path` module                   |
| Config appears saved       | draft written to local state only               | read back the committed revision        |

## Review mindset

Review the system state, not only the diff:

- Has every data outlet been checked: response, event, file write, log?
- Does the existing code match the documented contract, not just "the change looks right"?
- Could the checklist itself be missing a layer?

## When things go wrong

1. Identify the boundary where the value changes.
2. Log at both sides of that boundary.
3. Compare the expected and actual format, owner and revision.
4. Reproduce in isolation with a focused test.
5. Add the durable lesson to the relevant spec.

## Language

All documentation in this directory is written in English.
