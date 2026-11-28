# Windows Magpie acceptance preparation

## Fixture verified on 2026-11-27

Windows Magpie `0.1.4947`, Pet Agent plugin `0.1.0`, and the controlled Chat Completions upstream ran in a fresh project-local fixture. Magpie's reported config and cache paths and the gateway PID matched the isolated process. The CLI installed the plugin and confirmed that Pet Agent was registered. The handoff file was absent before connecting. The Architect's existing [connected handoff](../11-27-magpie-pet-agent-plugin/evidence/magpie-agent.connected.json) and [switch results](../11-27-magpie-pet-agent-plugin/evidence/agent-switch-probe.json) cover actual connect, visibility updates and disconnect. This preparation run exercised direct Responses requests through Magpie. The Pet bubble and save checks await the integrated Windows candidate.

- `GET /v1/models` returned `group/pet-model`, `pet-qa/mock-alpha` and `pet-qa/mock-beta`, with **0 inference calls**.
- A streamed `/v1/responses` request for `pet-qa/mock-alpha` reached the controlled upstream once and returned HTTP 400. After releasing the failure, retry completed the stream with `magpie-pet-upstream-ok`. One streamed request for `group/pet-model` reached `mock-beta` and returned the same text. Both successful streams emitted `response.completed`.
- The local Magpie Web listener returned HTTP 401 before sign-in and wrote its browser entry in the private temporary log. On exit both spawned processes had stopped, the three fixture ports were closed, and the temporary root was removed. The separate listener at `127.0.0.1:3425` was reachable before and after. Only its TCP listener was checked.

See [sanitized run evidence](evidence/gateway-readiness.json).

## Reproduce and prepare a candidate run

Use native Python 3.9+ and Node on Windows. Run from the repository root. [The fixture launcher](qa-magpie.py) locates the installed Magpie CLI by default. Pass `--magpie-cli` with the absolute path to another installed `magpie.com` if needed. The controlled upstream is a [project-local copy](mock-upstream.mjs) of the existing QA mock. The launcher chooses free loopback ports and gives Magpie a fresh profile, config, cache and temporary directory. It installs the Pet Agent plugin from this checkout and configures a single synthetic provider and a single-member route group.

```powershell
python ./.trellis/tasks/archive/2026-11/11-27-pet-magpie-model-acceptance/qa-magpie.py
python ./.trellis/tasks/archive/2026-11/11-27-pet-magpie-model-acceptance/qa-magpie.py --hold-seconds 900
```

The first command runs the gateway preflight and exits. The second starts `magpie web --addr <loopback Web address> --no-open` for candidate tests. Copy the printed `PET_MAGPIE_HANDOFF_PATH`, `upstreamUrl` and `requestLog` for this run. Keep the fixture terminal open while using the candidate. Before expiry, save the counter projection and the handoff fields needed as evidence. Quit the Pet test instance first. On normal fixture expiry, wait for `fixtureProcessesAndDataRemoved: true`.

To generate the handoff, open the isolated Magpie browser entry from the printed `localWebLog` on that machine. Keep the local Web sign-in URL out of evidence. In **Agents**, enable **Pet Agent** with the fixture's configured visibility. Read the isolated handoff path and verify `version: 1`, the printed loopback `gatewayUrl`, the public `clientId` `magpie-dsh-pet`, and the three expected model IDs. Record only those fields and the labels. For the missing-link case, run Pet before enabling the switch. For a disconnect case, check the resulting handoff and read it again from Pet. Use the actual toggle for the connected baseline and withdrawal tests.

Freeze the candidate version, executable path, SHA-256, and source revision or worktree snapshot before clicking. Use the candidate's staged copy of the [first-use entrance](../../../../../qa/Start%20Pet%20First%20Use.cmd), with the same fresh-profile behavior and the frozen candidate as its target. At fixture preparation, the repository entry targeted `0.1.0-local-agent.20261127.2`. The final Explorer runs below used the updated entry. In a separate PowerShell process, set the handoff override only for the candidate runs and invoke the staged copy directly. Each invocation claims a new empty Pet profile. Keep the path printed by the script for the deliberate resume and configured-restart cases.

```powershell
$env:PET_MAGPIE_HANDOFF_PATH = '<absolute PET_MAGPIE_HANDOFF_PATH printed by the fixture>'
$candidateFirstUseEntry = '<absolute path to the staged Start Pet First Use.cmd>'
& $candidateFirstUseEntry
```

For a deliberate restart of a previously observed profile, keep the same shell and override. Use the frozen executable and the exact previously recorded profile. Use the first-use entry again when testing another new user. For final delivery, verify the promoted first-use entry via Explorer and record its initial state separately from the end-to-end result.

```powershell
$candidateExe = '<absolute frozen candidate Pet.exe>'
$petProfile = '<absolute user-data directory printed by its first-use entry>'
Remove-Item Env:ELECTRON_RUN_AS_NODE, Env:NODE_OPTIONS -ErrorAction SilentlyContinue
Start-Process -FilePath $candidateExe -WorkingDirectory (Split-Path -Parent $candidateExe) `
  -ArgumentList ('--user-data-dir="{0}"' -f $petProfile)
```

## Measure inference and drive failures

The preflight itself makes three inference calls. Reset the mock just before the first candidate case, then take a counter reading before and after each UI action. Follow the [first-use test startup and exit checks](../../../../../qa/first-use-entry/README.md) between cases. Count only `POST` requests to the mock's `/v1/chat/completions` or `/chat/completions`. The mock's `/stats` sequence also includes inspection requests.

```powershell
$mock = '<upstreamUrl printed by the fixture>'
$requestLog = '<requestLog printed by the fixture>'
Invoke-RestMethod -Method Post -Uri "$mock/reset" | Out-Null

$inference = @(Get-Content -LiteralPath $requestLog | ForEach-Object { ConvertFrom-Json $_ } |
  Where-Object { $_.method -eq 'POST' -and $_.path -in @('/v1/chat/completions', '/chat/completions') } |
  Select-Object path, model, stream)
$inference.Count
$inference
```

For the failure/retry case, select `pet-qa/mock-alpha`, turn on the deterministic HTTP 400 before clicking Test, then turn it off after the failure settles. For a delayed result, set `delayMs` to `1200` and restore `0` after the pending request has settled.

```powershell
Invoke-RestMethod -Method Post -Uri "$mock/control" -ContentType 'application/json' `
  -Body '{"fail":true,"failStatus":400}' | Out-Null
# Click Test and wait for the failure to settle.
Invoke-RestMethod -Method Post -Uri "$mock/control" -ContentType 'application/json' `
  -Body '{"fail":false}' | Out-Null
# Retry with the same applied model.
```

## Minimum candidate matrix

| Run | Action | Required evidence |
| --- | --- | --- |
| Fresh local profile 1 | Confirm the blank profile, choose local, refresh the Magpie catalog, select `pet-qa/mock-alpha` and save. Enable the mock failure, test, restore the mock, then retry and continue. | Initial deployment `unset` at revision 1, no owned Agent before selection, and model step after that Agent connects. Catalog reads and save each add 0 inference. Failed test and retry each add 1 `mock-alpha` call. Continue advances only after the current test passes. Settings stays closed throughout. |
| Fresh local profile 2, then incomplete resume | Start with Pet Agent disconnected, then connect, refresh and select `group/pet-model`. Exercise a valid empty catalog using only isolated handoff inputs. Quit before completing the model step, restore the connected catalog and reopen the exact profile. | Different fresh profile, missing and empty distinguished, resume waits for the current owned Agent connection, group ID survives save, a fresh group test calls `mock-beta` exactly once, and the bubble reaches the next invitation. |
| Configured restart | Open Settings after onboarding and check the saved route. Restart profile 2 and send one message. | Settings displays the same saved group. The first chat uses `mock-beta` and shows the synthetic reply. Capture exact route and count. |
| Catalog change and racing actions | Remove the selected model or turn off Pet Agent. Refresh and try the old selection. Exercise stale catalog revision, duplicate Test and a delayed older result while attempting a newer choice. | Saved route remains identifiable and unavailable. Stale save or withdrawn admission adds 0 inference. Duplicate action admits at most one request. The older completion cannot verify the newer choice or advance onboarding. Record any visible busy state that prevents the race. |
| Compatibility and boundary | Exercise an existing manually configured local profile and the established remote first-use route. Check invalid, missing and empty handoffs in isolated profiles and inspect the safe catalog projection. | Existing local/remote entry behavior, distinct safe errors, zero inference on rejected input, and no credential or raw filesystem path in the browser catalog DTO or captured output. |

## 2026-11-28 native acceptance

Windows x64 build `0.1.0-magpie.20261128.1` is under `dist/portable/windows-magpie-first-use-20261128`. `Pet.exe` SHA-256 is `8e84549b05d27d444da2957653200d1e0ac287eff0fc5722b92835b9e0821a59`. The [package report](../../../../../dist/portable/windows-magpie-first-use-20261128/package-report.json) records source content `bf4468892def954330a6274da6a1c5d37bf7154d995e37758a5f1e8197ff7542` from the integrated worktree based on `b9a3f64` plus local changes. Real Magpie `0.1.4969` ran against the controlled local upstream.

| Windows Explorer first-use run | Empty profile under `%TEMP%` | Observed result |
| --- | --- | --- |
| PID `34884` | `pet-first-use-241842781321476` | Deployment `unset` at revision `1`. No owned Agent before choosing local. Settings stayed hidden. Dismissing the connected bubble showed no early QQ invitation. The right-click menu did not respond in this run. The confirmed test process tree was stopped before the next start. [Initial bubble](evidence/magpie-final-entry-1-unset.png) · [After dismissal](evidence/magpie-final-entry-dismiss-no-qq.png) |
| PID `9452` | `pet-first-use-25236153916571` | Deployment `unset` at revision `1`, no owned Agent, Settings hidden. The remote address and token form opened within the bubble. The test instance exited before continuing. [Initial bubble](evidence/magpie-final-entry-2-unset.png) · [Remote form](evidence/magpie-final-entry-remote-form.png) |

The serial native gateway run used two additional fresh profiles. Each reached the local model picker after the owned Agent connected. Closing the connection confirmation or the picker remained resumable before QQ. The unlinked, empty and invalid states were distinct. Settings stayed closed during first use. The verified selections reached the QQ invitation. Restarting an incomplete group profile preserved its selection and Agent. Restarting it after completion showed the saved group in Settings and the expected chat reply.

| UI action | Model ID | Upstream inference calls |
| --- | --- | --- |
| Refresh, select and save | `pet-qa/mock-alpha` or `group/pet-model` | 0 each |
| Failed test, then successful retry | `pet-qa/mock-alpha` | 1 `mock-alpha` each |
| Successful group test | `group/pet-model` | 1 `mock-beta` |
| Chat after configured restart | `group/pet-model` | 1 `mock-beta` |

The [native run record](evidence/magpie-final-native-run.json) captures exact PIDs, profiles and call deltas. See the [failed ordinary test](evidence/magpie-final-native-ordinary-failed.png), [verified group](evidence/magpie-final-native-group-verified.png), [settings read-back](evidence/magpie-final-native-settings.png) and [chat after restart](evidence/magpie-final-native-chat.png). Last test PID `28080` used `%TEMP%/pet-magpie-native-v195i5` and exited via the pet menu with no remaining owned processes. The isolated Magpie gateway and mock upstream stopped after the runs.

The 43 final dual-window checks covered stale responses, duplicate test and completion clicks, and the existing remote form and continuation. The desktop deployment tests cover previously configured profiles. The [service acceptance](evidence/service-a2-2026-11-27.md) covers withdrawn routes, the public data projection and manual configuration. This run used a real gateway with a controlled upstream. Vendor-account inference remains outside this acceptance.

## 2026-11-28 test gateway cleanup

An older Magpie fixture was still running with PID `31052`, gateway port `3499`, and Web port `3599`. Its gateway record was under `.cache/qa-magpie-model-20261127/cfg/magpie`. The daily DSH desktop profile was observed with `3499/v1` and the fixture's `group/pet-model`. The fixture process was stopped after matching both listeners to its PID. The daily gateway at `3425` stayed online. For 65 seconds after cleanup, 207 checks of each daily DSH profile found all three Magpie providers on `3425`. The desktop patch was already read-only when checked. The `cc-tui` patch was writable.

Reuse the [fixture launcher](qa-magpie.py), which sets `USERPROFILE` and AppData paths for each run along with the separate Magpie config and cache. Check that the daily DSH profiles keep their Magpie endpoints and model IDs during the fixture run. On exit, verify that the fixture gateway and Web ports are closed.

## 2026-11-28 · QA conclusion

**PASS** for `0.1.0-magpie.20261128.1`. The first-use launcher `qa/Start Pet First Use.cmd` resolves to `dist/portable/windows-magpie-first-use-20261128/Pet.exe` (SHA-256 `8e84549b05d27d444da2957653200d1e0ac287eff0fc5722b92835b9e0821a59`).

- A1 passed on Magpie `0.1.4947` and `0.1.4969`; `0.1.4923` plugin installation remains unverified because Windows denied writes to its isolated profile.
- A2 passed: catalog reads and saves made zero inference calls; the normal model and routing group each reached the controlled upstream once for an explicit test; withdrawal preserved the saved route as unavailable; the manual model path stayed intact.
- A3 passed on two fresh profiles: deployment `unset` at revision `1`, no owned Agent before choosing local, model step only after the owned Agent connected, failed test and retry each made one `mock-alpha` call, group test and post-restart chat each made one `mock-beta` call, Settings stayed hidden during first use and showed the same `group/pet-model` afterwards, and every test instance exited with no owned process left.
- A4 passed: unlinked/empty/invalid catalogs were distinct; rejected input made zero inference calls; stale catalog and delayed test races, duplicate actions, incomplete resume and the existing remote flow are covered by the browser suite and service tests.
- Regression: desktop `1,209/1,209`, browser `43/43`, focused Agent model `34/34`, Magpie plugin `3/3`, six affected package type checks, scoped ESLint and portable assembly passed.
- Residual gaps: the full workspace check stops on four Cloud Exec tests, the independent full Agent run reports permission and timeout failures, an older first-use evidence script has eight undefined browser globals under workspace lint, and all gateway checks used the controlled local upstream rather than a vendor account. One first Explorer run (PID `34884`) showed a non-responsive right-click menu; it did not repeat in later runs and did not block the first-use flow.
