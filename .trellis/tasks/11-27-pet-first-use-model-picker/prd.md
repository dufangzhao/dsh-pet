# Pet first-use model picker

Owner: Frontend. Implements R3 and R4 in the [parent PRD](../11-27-magpie-agent-model-setup/prd.md).

Continue the current first-use bubble after the local Agent's connected confirmation. Offer the Magpie catalog with read, select, save, test and retry states. Advance to the existing next invitation only after verified current selection. Provide the same saved state in the Agent's model Settings and keep the flow in the bubble. Build interaction states from a bridge fixture in parallel, then integrate Backend's actual contract.

- [ ] The bubble visibly follows Agent connected → choose model → save/test → next step, including keyboard and native hit targets.
- [ ] Retry handles missing link, empty catalog, failed check and changed model without confirming old results or repeating a submission.
- [ ] A newly incomplete local setup resumes. Previously completed and remote configurations follow their established paths.
- [ ] After restart or explicit Settings open, the same saved model is visible, with an honest availability and verification state.

Read the [shared design](../11-27-magpie-agent-model-setup/design.md#service-and-renderer-seam) and [implementation sequence](../11-27-magpie-agent-model-setup/implement.md).
