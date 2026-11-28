# Magpie Pet Agent plugin

Owner: Architect. Implements R1 and A1 in the [parent PRD](../11-27-magpie-agent-model-setup/prd.md).

Deliver the locally installable connect-only `dsh-pet` Agent plugin in `integrations/magpie-pet-agent/`. Use the Magpie Agent hooks to deliver a versioned, loopback-bound catalog for the Pet model connector. Pet owns model selection. Confirm the installed Magpie version's hook, public client identity, catalog update and managed disconnect in an isolated Windows profile. Supply a sanitized real handoff fixture and local install instructions. Coordinate any wire changes with Backend before implementing consumers.

- [x] Pet appears as an Agent in isolated Magpie and can connect.
- [x] The produced handoff contains exactly the eligible model IDs and labels, updates with Magpie and restores plugin-owned values on detach.
- [x] Provide the package path, actual version, fixture and verification output to Backend and QA.

Read the [shared design](../11-27-magpie-agent-model-setup/design.md#handoff) and [implementation sequence](../11-27-magpie-agent-model-setup/implement.md).
