# Implementation and verification order

1. **Architect** implements the installable Magpie Agent plugin first. In an isolated Magpie home confirm installer, Agent row, connect, injected loopback identification, catalog change and disconnect. Share sanitized sample JSON and precise install/enable/reload steps. Freeze the file contract with Backend promptly.
2. **Backend** owns the Agent-side model connector, service/controller API, shared contract and desktop Main/preload transport. Start with the handoff parser and controlled fixture, then validate against the real plugin sample. Publish the renderer DTO as soon as it is defined. Preserve existing model config/test semantics and add focused regression tests for source removal and stale catalog updates.
3. **Frontend** owns model bubble and model Settings interactions. Start from the projection and controlled fixtures in parallel with Backend. Integrate the real bridge when the DTO is ready. Reuse the current owner and UI plugin contribution; avoid overlap with Backend in Main, preload and shared contracts. Verify actual bubble controls and input behavior.
4. **QA** prepares the test matrix and isolated real-Magpie plus controlled-upstream harness in parallel. Run the actual native flow once the first candidate is integrated. Report versions, source revisions, call counts, observed UI and evidence. Include both current Windows profiles and one pre-upgrade regression profile.
5. **Chief** reviews functional seams and dependencies, coordinates fixes with the owning Bot and verifies the integrated Windows build from the first-use entry before promoting it. Keep work scoped to the touched paths and preserve the reviewed first-use baseline and other root working-tree edits.

## Checks

- Focused Agent plugin checks plus install, connection, catalog changes and disconnect against the installed Windows Magpie `0.1.4947` in an isolated profile.
- `pnpm --filter @pet/companion-service test`, affected `@pet` package tests and `pnpm --filter @pet/desktop test`. Run `pnpm check` on the integrated candidate and record independently confirmed baseline failures, if any.
- Real-gateway request count: read and save produce zero inference, one explicit test reaches the controlled upstream, and chat reaches the selected route. Retargeting, disconnect and a failed test produce the contracted user-visible state.
- Build a Windows x64 candidate with the existing portable build procedure. Verify the first-use script with a new profile per start and serial native UI use. Record the deployed build identifier before running native tests or redirecting the delivery launcher.

See the [shared design](design.md), [acceptance](prd.md#acceptance) and [progress record](progress.md).
