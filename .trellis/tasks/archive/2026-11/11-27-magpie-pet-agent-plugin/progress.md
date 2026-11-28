# Magpie Pet Agent verification

The local plugin [magpie-pet-agent 0.1.0](../../../../../integrations/magpie-pet-agent/README.md) passed CLI installation on Windows Magpie `0.1.4947` and connection and disconnect through its Web UI. Pet's first-use and settings flow is tracked in the [Windows acceptance task](../11-27-pet-magpie-model-acceptance/prd.md).

## Windows `0.1.4947`

- Started from a separate Windows user home and Magpie config directory. `magpie.com data` confirmed the isolated paths. The gateway used `127.0.0.1:43525`, the synthetic upstream used `127.0.0.1:43526`, and the Magpie Web UI used `127.0.0.1:43527`. The test set `MAGPIE_NO_ACCOUNTS=1`.
- Installed with `magpie.com plugin add "<absolute path to integrations/magpie-pet-agent>"`. On connection, the embedded hook accepted `gateway.key === 'magpie-dsh-pet'` and wrote a valid v1 handoff, initially with `models: []`. The hook exported only the four agreed fields. The [connected fixture](evidence/magpie-agent.connected.json) is the file emitted by Magpie from the synthetic catalog.
- Created `pet-fixture/vendor/alpha-chat`, `pet-unlisted/vendor/beta-chat`, and `group/pet-fixture-route` routing to alpha. Set `magpie.com visible dsh-pet pet-fixture,pet-fixture-route`. Both the handoff and `GET /v1/models` with the public Pet client ID returned the full IDs for alpha and the route. The model in `pet-unlisted` was excluded. The catalog read caused zero inference requests. An explicit `POST /v1/chat/completions` for each exported ID returned HTTP 200 and caused one request to the synthetic `vendor/alpha-chat`. [Gateway results](evidence/gateway-probe.json)
- In the real Web UI, opened **Agent**, expanded the remaining rows when needed, and switched **Pet Agent** on. While it was connected, `magpie.com visible dsh-pet pet-fixture-route` changed the handoff to the routing group alone. Restoring the original scope brought alpha back while the switch stayed on. [Connected row](evidence/pet-agent-connected.png) · [Group-only catalog](evidence/magpie-agent.group-only.json)
- Turned the switch off and confirmed **断开并还原**. With no prior values, Magpie left a file containing `{}`. The Pet reader classifies that result as `unlinked`. With synthetic pre-existing `version` and `baseUrl` values and an unrelated sibling, Magpie restored the two previous values and kept the sibling. [Disconnected row](evidence/pet-agent-disconnected.png) · [Actual disconnected handoff](evidence/magpie-agent.disconnected.json) · [Switch results](evidence/agent-switch-probe.json)

The connected fixture SHA-256 is `682e1901354fc49f1254e36a6cd6ca22a83d4abf2ae0fe464801da7b1612cd53`. The tested plugin entry SHA-256 is `60902baa2d288d1330f7427b0811deaf28d6dc56c2f22cc19da39610ec52ba96`.

## Windows `0.1.4923`

The standalone Windows x64 CLI reported `magpie 0.1.4923` and matched the release SHA-256 `070c12e6860e25938804a19fa7412b1c799e059ccbaad52d0c9999372815d14d`. `magpie data` resolved the isolated roots in both the workspace cache and AppData. Plugin installation stopped at `Access is denied.` when the executable tried to create Magpie's config directory and, after folder initialization, when it tried to create the temporary `plugins.yml` and `plugins.json` files. Installation and runtime compatibility for `0.1.4923` remain unverified. [Official release](https://github.com/yetone/magpie/releases/tag/v0.1.4923)

## Plugin checks

`node --check`, `node --test integrations/magpie-pet-agent/dsh-pet.agent.test.js` (3 passed), ESLint and Prettier passed for the plugin directory. The tests cover the full route IDs, empty catalog, loopback address validation and rejection of an unrecognized client ID. Running Pet’s `readMagpieHandoff` against the three captured files returned `ready` for the connected and group-only catalogs and `unlinked` for the disconnected file.
