# Continuous companion service contracts

## 1. Scope / trigger

Use this spec for `packages/companion-runtime`, `apps/companion-service`, and the state/execution/Harness/text-client plugins. Read [model connection contracts](model-connections.md) for replaceable model plugins, native authority and owner configuration/checks. Local desktop presentation remains separate; canonical persona/memory edits follow [persona and memory contracts](persona-memory.md). [project baseline](../shared/project-baseline.md) records unchanged kernel/SDK behavior and [the service guide](../../../docs/35-text-agent-foundation.md) covers operation.

## 2. Signatures

- `node apps/companion-service/local.mjs status` checks for a live PID before reading `operator-token`. Keep `ensureToken()` in `start()` so a query never initializes the data root or replaces a missing credential. See the [CLI output and exit codes](../../../docs/42-windows-agent-service.md#run) and the [isolated CLI regression tests](../../../qa/probes/companion-service-local-status.test.mjs).
- `createCompanionService(options): Promise<CompanionService>` returns `{url,runtime,host,models,close()}` with an explicit data root/operator token; `models` follows the [model connection contract](model-connections.md).
- `CompanionPluginHost.create({dataDirectory,plugins})` mounts ordinary `PluginDefinition`s under existing `PluginManager`, `TaskSupervisor`, `PermissionKernel` and `ConfigService`.
- `runtime.message(command)`, `startTask(command, signal?)`, `stopTask(taskId,commandId)` return `CompanionCommandReceipt`. Persona/memory owner methods, private projection ports and legacy readonly retry semantics are maintained in [persona-memory.md](persona-memory.md#2-signatures); `remember(command)` is not a new blind-write API.
- `runtime.state<M>(method: M, input: StateMethodInputs[M], signal?)` unwraps a **provider payload Result** separately from the host transport Result.
- `withSourceAuthority(host, sourcePluginId, permissions, operation, options?)` creates a tracked source-owner task, acquires leases, preserves private return/error objects, and awaits actual settlement.
- State capability `companion.state@1` / provider `sqlite`: the exact method/input/output catalog is [types.ts](../../../plugins/state-sqlite/src/types.ts). [QQ contracts](qq-platform-entry.md) cover scoped reads, input-owned contexts/work, materials, native sources and State4 execution facts; serialized metadata never substitutes for private host authority.
- Execution capability `execution.javascript@1` / provider `docker`: `execute(task,input)` and `reconcile(task,{after?,limit?})`.
- Desktop-owned Windows x64 services select `execution.document@1` / provider `document`. Cortico exposes `start_work({inputId,title,document:{path,content}})` for the owner. The runtime calls `execute(task,{executionId,document})` and `reconcile(task,{after?})`. Existing task receipts, authenticated artifact downloads and desktop save dialogs consume the same public fields.
- Harness capability `companion.harness@1`: `accept`, `status`, `stopForeground`. The Cortico factory binds product ports; its generic unbound default is deliberately unavailable.
- `replyArtifactMaterialFormat(mediaType: string): Pick<CompanionMaterialRef, 'kind' | 'mediaType'>` supplies the reply material format for both the service copier and the runtime publication check.

## 3. Contracts

### Wire and identity

Browser-safe DTOs are maintained in [companion.ts](../../../packages/contracts/src/companion.ts). `/api/*` uses `Authorization: Bearer`; never put credentials in event or download URLs. GET snapshot, fetch SSE, JSON commands and authenticated artifact bytes are the reference transport.

A command ID identifies one submitted intent. Reuse it for an uncertain retry of the same payload; changed payload conflicts. Product task ID, durable execution ID, supervisor task ID and native Session ID are different identities. The frontend needs no Session selection.

`CompanionEvent.sequence` is a committed durable cursor. Conversation scope filtering occurs before pagination and can skip sequences; a page's scanned cursor advances over an invisible tail without revealing payloads. Do not infer lost data from a missing `+1`. SSE `companion` frames carry events; `refresh` has no ID and only prompts a coalesced snapshot refresh. Snapshot/event reads are bounded and indicate omitted history/details. A stale epoch or future cursor is a conflict requiring a new snapshot.

### Storage

`FileConfigStore` remains the only configuration CAS owner. Storage identity is **only** `{pluginId,instanceId}`: do not pass an `OwnerRef` containing generation into exact storage-identity validation or source-trust lookups.

The state provider uses `node:sqlite`, current `user_version=4`; formats1/2/3 require explicit stopped, verified full-root backup and cold migration. [QQ scope and migration](qq-platform-entry.md#canonical-identity-visibility-and-migration) owns the scoped records and nullable private execution binding. DELETE journal + EXCLUSIVE locking + synchronous FULL still establishes one writer. State, dedup receipt and event commit in the same synchronous transaction; no network/tool work runs inside it. Legacy absent-execution fingerprints remain unchanged; normal open never upgrades an old root.

Task `execution_id` is unique. The runtime reserves its deterministic execution identity **before** SQL can expose the accepted task, so a stop racing the transaction can mark the pending admission. It writes running state before launching external execution. Every launched handle is captured and awaited even on error.

### Physical work and recovery

Docker 29 may omit `Config.Volumes` when an image declares no volumes. Read it with `index .Config "Volumes"` in the inspection template and require `null` or `{}` before creating a worker. The [QQ codec image check](../../../plugins/qq-media-codec/src/job.ts) applies the same rule.

`TaskHandle.result` can resolve cancellation before work returns. Observe the provider's actual return inside its handler, then await `TaskHandle.settled` before publishing physical outcome. A logical cancellation alone cannot erase an already completed effect.

The execution provider persists protected `.records/<jobId>.json` outside container mounts: full owner token, execution/job/task IDs, exact container identity and mounts, request hash, outputs/config and terminal receipt. Reconcile pages use lexical job UUID cursors, default4/max8 records and 48KiB payload budget. Inspect every outstanding record before new admission. Cleanup requires exact full IDs, labels and mounts; never delete by name prefix.

A recovered `unknown` task may receive verified exit status, logs or an artifact while retaining its uncertainty. The state provider must accept same-status enrichment and remain idempotent. Completion requires real exitCode0. Repeated reconciliation keeps the cursor stable and produces one file and one receipt per effect.

`createCompanionService({ desktopOwned: true, ... })` uses model mode and reports `not-ready` until a model binding is available. On Windows x64 it accepts document work from an approved owner input. `document.path` is a single Windows basename of up to 80 UTF-16 units with a `.md` or `.txt` extension. `document.content` is nonempty UTF-8 up to 24 KiB. The provider writes to a fresh, service-owned execution directory and atomically renames the staged bytes. The task exposes the resulting artifact ID after the supervised provider returns. On restart, a published regular file can enrich its interrupted outcome with verified artifact metadata. Reconciliation reads existing bytes and preserves the task ID. `GET /api/artifacts/:id` and the desktop save dialog use the existing artifact contract.

QQ remote attempts use the separate [terminal fact-enrichment contract](qq-platform-entry.md#frozen-delivery-quota-and-audio). A later authenticated receipt may refine the same bound attempt; it never authorizes another claim, peer selection or voice execution. Original process identity is captured once with task binding, never first-filled from a later report. Verified OS/resource recovery uses the cleanup-only transaction, which preserves current effect facts instead of writing back a stale read.

### Reply publication

An awaited, successful Cortico `say` is a formal reply for its claimed input. Subsequent plain assistant text from that input stays in the native transcript. The output tap may publish plain assistant text when no `say` has committed, including after a failed attachment publication. Multiple explicit `say` calls retain their existing message identities.

### Work result attachments

Cortico `say` selects a published artifact with `{ kind: 'artifact', id }`. The host supplies the current work result's `inputId`, original `taskId` and audience. The service verifies the artifact on that successful task under the captured principal and provider grants, then copies the checked bytes to the reply's material store. The material carries `originInputIds: [inputId]`. The runtime checks the canonical material format, size, scope and ready State reference before committing the reply.

`/api/artifacts/:id` serves the artifact with its execution MIME. `/api/materials/:id` serves the canonical reply copy. Image copies retain the MIME verified by the store. Other artifact copies use `kind: 'file'` and `mediaType: 'application/octet-stream'`. [Protected material contracts](qq-platform-entry.md#material-and-complete-semantic-text) govern the copy and content checks.

### Authority and lifetime

Provider `features.methodPermissions` covers every exposed state/execution/Harness method. Omitting it checks only the consumer and bypasses provider file/process policy. Source Harness ports use source leases rather than unrestricted core authority. Cortico consumes the selected model capability; the connection plugin owns its source/config-read and credential leases under its actual generation. Explicit owner checks use the companion-host consumer. Native private dispatch acquires both sides directly, preserving opaque values/errors and actual drain; a JSON describe lease is insufficient. Provisioning, callback/config fences and credential retirement are maintained once in [model connection contracts](model-connections.md).

An activating Harness can receive a read-only owner bootstrap only through the host's checked bootstrap grant (trusted source, declared capability, allowed policy epoch, same owner). [M6 input-owned bindings](qq-platform-entry.md#admission-context-and-physical-work) replace global context authority for admitted inputs; retiring bootstrap withdraws its applied claim. Normal work requires an active source task/private captured grant. Old owner callbacks cannot update a replacement.

`manager.enable/disable` can return `ok:true` with `unready` or `pending_restart`. The host checks actual target state. Do not activate a replacement until cleanup is confirmed. Lifecycle commands converge on desired state even if an earlier receipt existed; accepted is not applied.

## 4. Validation & error matrix

| Condition | Required behavior |
| --- | --- |
| Missing/wrong token | HTTP401 / `auth-failed`, no state mutation |
| Foreign browser origin | HTTP403 / `permission-denied` |
| Reused command with changed payload | `conflict`, no repeated effect |
| Unsupported protocol/broken response DTO | Client rejects fixed error; no partial snapshot or fabricated empty facts |
| Wrong command ID in a receipt | Keep the local intent uncertain; do not confirm another submission |
| Provider/source deny, revoke, changed fingerprint | Explicit revoke aborts live leases; source fingerprints reject/fence at observed admission/event/return boundaries, without a filesystem watcher |
| Missing image/backend | `unavailable`; no pull and no host execution fallback |
| Windows desktop document supplied as code, a direct task, or a third-party chat action | Rejected at runtime admission |
| Windows document with a reserved or invalid name, empty content, or more than 24 KiB of UTF-8 | `invalid-input`; rejected before staging any bytes |
| Invalid path/symlink/hardlink or artifact containment failure | Reject; no read/export outside assigned namespace |
| Reply copy with mismatched canonical kind, MIME, size, audience or input | `invalid-input` before assistant message publication |
| Unconfirmed cleanup | `unknown` / `pending_restart`; not clean cancellation |
| Service crash without terminal evidence | Recover uncertainty and verified evidence; never rerun old code |
| Format1/2/3 normal open or unverified migration backup | Refuse; use the stopped full-root migration to4, never patch a live store |
| Projection/Harness unavailable after completed work | Keep committed work result; report projection failure separately |

Inputs and provider results respect the existing 64KiB JSON boundary. State defaults to 60KiB; final snapshot aggregation reserves its actual model/agent/plugin/Result envelope before passing optional `snapshot.byteBudget` to the same state projector (see [single-budget rules](model-connections.md)). Facts and omission markers remain authoritative. Declared artifact names accept the execution provider's 240-character path budget. Times are Unix milliseconds; monotonic supervisor deadlines are not persisted across processes.

## 5. Good / base / bad cases

- **Base:** unauthenticated client is rejected; authorized text input reaches real Core and an explicitly labeled scripted response is stored.
- **Good:** A starts real code, B is handled at the next inference step, only the requested task stops, and reconnect retrieves the same artifact.
- **Good:** A completed Markdown task yields a `text/markdown` artifact and a downloadable `application/octet-stream` reply attachment with identical bytes.
- **Good:** SIGKILL leaves a running container; fresh service verifies/stops it and enriches the same unknown task with its partial file, without repeating an append.
- **Good:** an owner requests a Markdown file. Cortico submits the final text and name, the supervised provider publishes the file, and the desktop artifact action passes its ID to the existing save dialog.
- **Bad:** a read-only-looking snapshot uses a provider without method permissions, or a duplicate lifecycle receipt is treated as proof that a failed operation finished.

## 6. Required tests

- [Service recovery probes](../../../qa/probes/companion-service-recovery.test.mjs): commit/running-stop fences, failed persistence, same-ID retry, rejecting disposer, actual running/exited SIGKILL recovery, cursor stability and real HTTP/Core next-step ordering with live Docker.
- [Windows document probe](../../../qa/probes/companion-service-windows-document.test.mjs) starts the desktop Agent role with a fresh profile, checks model setup gating and script rejection, and disconnects its IPC to verify clean shutdown. It also checks reserved filenames, recovery of exact artifact bytes after a failed State4 outcome update, and cursor stability on repeated reconciliation.
- [Service protocol probes](../../../qa/probes/companion-service.test.mjs): authentication, SSE, restart/facts, alternate Harness, view withdrawal and authenticated artifact download.
- [Native work reply regression](../../../apps/companion-service/src/model-controller.test.ts) drives Cortico `start_work`, work-result `say` and a concluding plain assistant response through a controlled model stream on Windows. Assert the tool receipt, one scoped persisted assistant reply for that task, exact bytes from both authenticated download routes, and the same reply after restart with no new model request. [Harness tool tests](../../../plugins/harness-cortico/tests/harness.test.mjs) cover multiple explicit replies and plain text after a failed `say`.
- [Source authority tests](../../../packages/companion-runtime/src/source-authority.test.ts) and [model transport tests](../../../apps/companion-service/src/model-client.test.ts): missing grants, revoke/fingerprint changes, actual socket cancellation/native partials/private options, no credential persistence.
- [State recovery test](../../../plugins/state-sqlite/src/recovery.test.ts): unknown-to-unknown enrichment and duplicate idempotence. State package tests also cover transaction rollback and real cross-process writer exclusion.
- [State4 cold migration](../../../apps/companion-service/src/migrate-v4.test.ts), alongside the [format1](../../../apps/companion-service/src/migrate.test.ts) and [format2](../../../apps/companion-service/src/migrate-v3.test.ts) fixtures: verified full-root backup, old IDs/fingerprints/receipts unchanged, legacy private binding remains NULL, no historical replay, and transactional column/version rollback.
- Cloud plugin Docker tests verify actual process/files/resources/ownership and crash windows. Offline tests must explicitly skip Docker rather than silently fake it.
- Client tests cover damaged/unsupported DTOs, uncertain retry and actual stream-liveness cleanup. Ordinary JSON requests have a20s abort deadline. Any failed refresh keeps the last snapshot but transitions offline; a failed/ended stream also leaves live state before awaiting reconciliation. Any stream byte, including a heartbeat comment, renews the 45s watchdog; expiry aborts/cancels/releases the reader without polling, and explicit close does not report a timeout. Connected-browser checks cover keyboard, responsive layout, target stop, download and offline/reconnect truth.
- Run the complete root quality gate; Linux portability fixes must retain Windows/security assertions, not skip them.

## 7. Wrong vs correct

Windows document work uses `start_work({ inputId, title, document: { path: '验收.md', content } })`. The acceptance receipt identifies the job. The published artifact comes from the task outcome or the later recovery read of its committed file. Treating acceptance as a completed download or turning `content` into an executable script violates this contract.

```ts
// Wrong: externally visible task exists, but no cancellation owner has been retained.
const accepted = await store.createTask(command);
await store.updateTask({ taskId: accepted.task.id, status: 'running' });
work.set(accepted.task.id, startDetachedWork());
```

```ts
// Ordering excerpt from CompanionRuntime; see runtime.ts for complete ownership/cleanup.
const pending = this.work.get(executionId) ?? admission();
this.work.set(executionId, pending);
pending.callers++;
const accepted = await this.state('createTask', { ...safe, executionId });
// Only a new accepted task enters executeTask; duplicates retain the existing execution.
```

```ts
// Wrong: ignores unknown-to-unknown evidence after crash recovery.
if (terminal(current) && !settled(next.status)) return current;
// Correct: prevent regression, but allow same-status verified enrichment.
if (terminal(current) && !settled(next.status) && next.status !== current.status) return current;
```

```ts
// Wrong: the execution MIME rejects the canonical copy of a Markdown artifact.
const expected = { sizeBytes: artifact.sizeBytes, mediaType: artifact.mediaType };
```

```ts
const expected = {
  sizeBytes: artifact.sizeBytes,
  ...replyArtifactMaterialFormat(artifact.mediaType),
};
```
