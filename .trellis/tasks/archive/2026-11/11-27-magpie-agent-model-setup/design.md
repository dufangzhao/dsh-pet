# Magpie and Pet model configuration

## Ownership and setup

Magpie owns provider authentication, model visibility and routing groups. Its `magpie.agent` plugin adds a Pet row with a connection switch. Omitting the plugin's `model`/`startup` fields keeps the picker in Pet. Magpie invokes `connect({ gateway, models })` at connection and when its offered catalog changes, then owns restoration of its injected fields at disconnect. The Pet service reads the handoff and owns model selection, application and test state.

The isolated Windows test verified the connect-only plugin and froze the handoff fixture with Magpie `0.1.4947`. See the [plugin verification record](../11-27-magpie-pet-agent-plugin/progress.md). The [Agent plugin section](https://usemagpie.ai/docs/plugins#agent-plugins) and [Eta example](https://raw.githubusercontent.com/magpie-community/plugins/main/packages/eta/eta.agent.js) describe this plugin shape. The [integration overview](https://usemagpie.ai/docs/integrate) documents local `magpie-<app-id>` attribution and the gateway protocol.

## Handoff

Use agent ID `dsh-pet`, with an independent source package under `integrations/magpie-pet-agent/`. Start with `~/.config/dsh-pet/magpie-agent.json`, a Magpie-managed application handoff distinct from the Pet profile and Magpie's private settings. Resolve the same Windows user home on both sides. Test through an isolated home or an explicit test-profile path into the owned service. Keep the package usable via Magpie's local plugin installer.

The v1 handoff carries `version: 1`, `baseUrl` (Magpie's loopback `gateway.v1`), `clientId` (the documented public loopback ID `magpie-dsh-pet`) and `models` (`id` and `label` for eligible rows). Validate the actual `gateway.key` shape and connection/restore behavior on Windows. The file may carry only the public local ID. Unexpected key types require a visible setup error and coordination before the contract changes. The reader validates the handoff and loopback URL, preserves full route IDs and returns safe catalog data. Keep account credentials, arbitrary URLs and filesystem paths out of the browser contract.

The service reads on demand and derives an opaque catalog revision from the relevant validated data. Absence or removal, invalid data and an empty catalog have distinguishable outcomes. After an explicit refresh, a removed model cannot be submitted. Saved injected selections keep their identity when the source is unavailable. The next admission of a new managed request validates the source and selected route through the existing connector lifecycle. Existing manual connections continue to use the existing path. Persist the minimum provenance needed to make this distinction.

## Service and renderer seam

Return `status`, `revision` and `{id, label}[]` from a read-only service catalog query through the existing desktop Companion binding. Agree the precise shared types and endpoint with the first real fixture. Use the current connection ID and revision guards. Apply the exact eligible model through the existing model controller and CAS path. The server verifies the submitted catalog revision and model ID before it applies the injected base URL. Keep the existing save and explicit `testModel` as separate operations and reuse their receipts and snapshot reconciliation. Treat current applied configuration and current verified connection as separate states.

After existing local connection confirmation, the model plugin contributes the model step to the bubble through the UI contribution path. Use the same catalog, saved and verification state in Settings. A locally saved selection survives restart. A new-profile marker records that the local model step is pending so the introduction can resume if closed; old profiles never acquire a pending marker simply by upgrading. Reuse the current session and geometry handling. Gate advancement on the matching verified result and leave the remote flow on its original route.

## Rollout and recovery

Test with separate Windows Magpie and Pet profiles and a controlled upstream. A failed handoff is observable in Pet without changing its saved choice. Disconnect tests cover the consumer's next read and admission. Keep package and launcher testing isolated until Chief finishes integration verification. Preserve the previous package as the usable entry until the new one is accepted.
