# Magpie model setup for the local Pet Agent

## Goal

After the desktop pet starts and connects to its local Agent, let the user choose, apply and verify a model that Magpie makes available to that Agent. Keep the entire Pet setup in the bubble. The same applied selection is available later in Settings.

## Requirements

- **R1 · Magpie Agent plugin.** Deliver a locally installable Pet Agent plugin for Magpie. The Pet row in Magpie can be connected and disconnected. A connection exports the gateway address and the eligible model catalog, including routing group IDs when offered. Changes in Magpie's Pet catalog are visible when Pet refreshes it. Provider credentials stay with Magpie.
- **R2 · Agent model configuration.** The built-in Pet model connector consumes the injected Pet catalog for discovery. Pet owns its selected model and sends requests through the injected Magpie binding. Reuse the Agent's saved and applied model state and explicit connection test. Preserve full model IDs, existing manually configured models and the current connected Agent's identity across the apply.
- **R3 · First use.** The local Agent must be running and connected before the model step appears. The sequence is local connection confirmation, model selection and verification, then the existing follow-up invitations. Provide loading, no link, empty catalog and failed test states, with retry in the bubble. A user who closes the app before completing this new step can resume it. Previously onboarded profiles keep their existing experience and can use the model settings.
- **R4 · Shared settings.** The bubble and Settings read the same effective catalog and configuration. The bubble lets a user select or change a candidate, save and explicitly test it. Only the current, applied and verified model advances the local setup. Reopening Settings shows the saved model. A missing or withdrawn choice is shown as unavailable and awaits a new user selection.

## Acceptance

- [x] **A1 / R1.** In an isolated Windows Magpie instance, install the actual plugin, connect the Pet row, verify a normal model and a routing group are exported for Pet, update visibility/catalog, then disconnect. Capture the managed handoff changes and removal of plugin-owned values.
- [x] **A2 / R2.** With a real Magpie gateway and controlled model upstream, list, save, explicitly test and send a text message using the exact selected route. Catalog reads and saves cause zero inference. Record selected IDs and request counts. Prove that the browser DTO and output evidence contain no credentials. Reject malformed or out-of-scope handoffs. See the [Windows service acceptance](../11-27-pet-magpie-model-acceptance/evidence/service-a2-2026-11-27.md).
- [x] **A3 / R3.** Two Explorer starts through the first-use entry had distinct empty profiles, the deployment prompt, and no Agent before selection. Native local runs verified connection before model setup, model verification before QQ, and a closed Settings window. See the [Windows acceptance](../11-27-pet-magpie-model-acceptance/progress.md#2026-11-28-native-acceptance).
- [x] **A4 / R2–R4.** Native runs verified missing and empty catalogs, test failure and retry, incomplete resume, Settings read-back and chat after restart. Service and dual-window tests covered withdrawal, stale results, and double activation. Deployment and remote UI tests covered compatibility. See the [Windows acceptance and coverage](../11-27-pet-magpie-model-acceptance/progress.md#2026-11-28-native-acceptance).

## Task map

- Architect owns the [Magpie Agent plugin](../11-27-magpie-pet-agent-plugin/prd.md).
- Backend owns the [local Agent catalog and configuration](../11-27-pet-local-agent-magpie-model/prd.md).
- Frontend owns the [model picker and Settings](../11-27-pet-first-use-model-picker/prd.md).
- QA owns [Windows end-to-end verification](../11-27-pet-magpie-model-acceptance/prd.md). Chief owns integration and final desktop verification.

## Scope

This increment covers the local Agent's text model and an installable local Magpie plugin. External Magpie hosts, remote Agent provisioning, voice modes, the QQ judge, and Magpie distribution or publishing are separate increments. Initial verification uses a real Magpie gateway and a controlled local upstream. A live vendor request is a separate evidence item when an allowed target is available.
