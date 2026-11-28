# Backend continuation

## 2026-11-27 · Codex dispatch blocked

Backend's partial work remains in the shared main worktree. The starting diff already contained the contracts, runtime, Magpie connector, service, and desktop Main changes. Its tracked backend diff still shows 19 files, 493 insertions, and 81 deletions. The existing untracked connector handoff is `plugins/model-connection-magpie/src/handoff.ts`.

Codex CLI 0.151.0 reported `Logged in using ChatGPT`. The non-interactive dispatcher started with workspace-write permissions and the existing configuration. Its first model request returned HTTP 400, `invalid_request_error`, code `model_not_found`, subreason `model_not_in_accessible_catalog`.

> The 'gpt-6.1-terra' model is not supported when using Codex with a ChatGPT account.

Job `bash-d4a18d6127e54bf4` exited with code 1. Dispatcher thread `01a21d47-59b7-76e0-81d5-141f27546721` failed before native subagent dispatch. The run made no source changes. Focused tests, type checking, and desktop integration are pending.

Resume the work from the existing diff and the [child PRD](prd.md). Complete the service and Main/preload paths for `readMagpieCatalog`, injected `saveModel` and `testModel`, `pendingLocalModel`, and `completeAgentSetup`, then run focused regression tests and package type checks. The [isolated Magpie 0.1.4947 evidence](../11-27-magpie-pet-agent-plugin/evidence/agent-switch-probe.json) confirms `{}` on clean disconnect. The [connected fixture](../11-27-magpie-pet-agent-plugin/evidence/magpie-agent.connected.json) has the full ordinary model and routing-group IDs.

## 2026-11-27 · Backend paths wired

The local catalog read, revision-checked save, explicit test, and completion guard are wired through the shared contract, service, protocol client, and desktop Main. Preload generates both new methods from the shared IPC map. The Magpie connector targets Windows x64. The manual service API rejects `config.magpieManaged`, and withdrawn selections keep their ID while losing application and verification. Fresh deployment choice now persists the local model gate until Main verifies completion.

The existing service model suite passed 20 tests and the existing desktop Main model/deployment suites passed 33 tests on Windows before the new regressions were added.

## 2026-11-27 · Backend verification

The [isolated Windows Magpie run](../11-27-pet-magpie-model-acceptance/evidence/service-a2-2026-11-27.md) verified zero inference on catalog reads and saves, exact ordinary-model and routing-group requests, and zero further requests after withdrawal. A separate service regression verifies that a pending test cannot reestablish verification after Magpie disconnects. The desktop controller regression verifies that the persisted first-use marker clears only for the current verified link, binding and test command.

Chief reran the service model suites (34), desktop Main controller and deployment suites (34), runtime model connection suite (17), Magpie connector suite (24), and shared text client suite (323). The six affected packages passed type checking. Targeted ESLint and Prettier passed, including the corrected handoff control-character check. The [renderer handoff](../11-27-magpie-agent-model-setup/design.md#service-and-renderer-seam) is available in the shared contracts. Native window and bundled-process verification belongs to the [candidate acceptance](../11-27-pet-magpie-model-acceptance/progress.md#minimum-candidate-matrix).
