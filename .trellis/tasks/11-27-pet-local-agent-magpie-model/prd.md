# Local Agent Magpie models

Owner: Backend. Implements R2 and the model authority for R4 in the [parent PRD](../11-27-magpie-agent-model-setup/prd.md).

Read the versioned handoff in the existing Magpie text connector. Project eligible IDs to the current local Agent's desktop bridge. Apply that candidate through the existing saved-model controller and verify through its explicit current-binding check. Keep the manual model path and previous profiles working. Publish the browser DTO early, and validate the parser against the real Architect fixture when available.

- [x] A current candidate applies and reloads through the existing configuration. Reads and saves produce zero inference, and explicit verification targets the applied binding.
- [x] Missing, empty, invalid, unavailable and changed catalog outcomes reach the caller with the intended semantics.
- [x] The contract omits credentials and fences settings and verification by the current Agent and catalog revision. The manual selection remains usable.
- [x] Share the renderer contract and verification with Frontend and QA.

See the [backend verification](progress.md#2026-11-27--backend-verification), [shared design](../11-27-magpie-agent-model-setup/design.md#service-and-renderer-seam) and [implementation sequence](../11-27-magpie-agent-model-setup/implement.md).
