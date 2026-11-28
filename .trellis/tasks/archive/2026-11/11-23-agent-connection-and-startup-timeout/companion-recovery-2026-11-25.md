# Windows Companion service recovery

## Source launcher and isolation

On 2026-11-25, Windows Node `v26.13.0` started the Companion service through the [operator launcher](../../../../../apps/companion-service/local.mjs). The test instance listens on `http://127.0.0.1:4149` with PID `2340` and a fresh `.cache/qq-live-win/agent-recovery-LOuJQT` data root. Startup took 1.664 s. The service remains available for desktop attachment. Its bearer is read locally from that instance's `operator-token` file by the authorized caller.

The first attempt resolved the relative path under the system temporary directory. That instance stopped through the operator launcher before the workspace instance started with a verified absolute Windows path.

| Check | Observed result |
| --- | --- |
| TCP listener | `127.0.0.1:4149`, PID `2340` |
| `GET /` | HTTP 200, HTML |
| Missing and invalid bearer on `GET /api/snapshot` | HTTP 401, `auth-failed` in both cases |
| Valid bearer on `GET /api/snapshot` | HTTP 200, agent `ready` |
| Authenticated model view | `scripted`, foreground disabled, applied connection absent |
| Authenticated QQ view | Empty private allowlist, official and OneBot sources disabled |
| Operator status tests | 3 passed |

The original failure was `quota-exceeded` in [packageFingerprint](../../../../../packages/companion-runtime/src/plugin-host.ts#L56). All 16 physical registration roots in the [current service composition](../../../../../apps/companion-service/src/service.ts#L136) pass that function now. The largest current root by bytes is `plugins/state-sqlite` at 2,062,157 bytes. The largest current root by file count is `plugins/text-client` at 104 files. The historical overflowing directory remains unidentified. No budget or fingerprint change was needed.

## Compiled entry and desktop ownership

A second isolated child used the existing build through `node --import tsx dist/main.mjs` from `apps/companion-service`. With `COMPANION_PORT=0` and a fresh bearer passed in its environment, the runtime reported the assigned loopback port and returned an authenticated ready snapshot in 1,392 ms. Creating the dedicated stop file produced exit code 0 in 449 ms and the listener subsequently refused connections.

The desktop at `56a27b0` started the plugin host role and sent its [TCP management endpoint](../../../../../packages/local-host/src/management.ts) and management capability to the Companion HTTP client. The separately launched Companion above verified which HTTP endpoint and bearer the desktop needed.

The [lifecycle ADR](../../../../spec/shared/adr/0017-pet-entry-and-agent-lifecycle.md) defines desktop ownership and shutdown. The [delivery record](progress.md) covers the final package and the Windows desktop checks.
