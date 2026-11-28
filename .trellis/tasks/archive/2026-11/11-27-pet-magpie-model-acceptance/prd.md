# Windows Magpie and Pet model acceptance

Owner: QA. Verifies A1–A4 in the [parent PRD](../11-27-magpie-agent-model-setup/prd.md).

Prepare test inputs and cases while the plugin and UI are under development. Use an actual isolated Windows Magpie and a controlled model upstream. Freeze the integrated Windows candidate and run the first-use entry with freshly claimed profiles, then test a configured restart separately. Record visible states, exact selected ID and model call counts, source/package versions, and sanitized evidence.

- [x] Verified plugin installation, connection, catalog change and disconnect with the actual Magpie executable.
- [x] Verified first use, model test recovery and gateway-backed chat in the final Windows package. Settings stayed closed during first use and displayed the shared choice when opened later.
- [x] Verified missing and empty catalogs and quit/resume in the native package. Service and desktop regression tests covered stale and removed selections, repeat click, and existing local and remote behavior.
- [x] Attached results and gaps to the [progress record](../11-27-magpie-agent-model-setup/progress.md). The final run used real Magpie with a controlled upstream.

Read the [verification sequence](../11-27-magpie-agent-model-setup/implement.md#checks) and use the `pet-first-use-entry` skill for the actual Windows launch. The [QA progress record](progress.md) contains the fixture commands, inference counters, and candidate acceptance matrix.
