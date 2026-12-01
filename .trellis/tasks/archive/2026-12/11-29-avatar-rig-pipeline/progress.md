# Progress & Verification Evidence: `11-29-avatar-rig-pipeline`

## 1. Delivered Scope

- **Soft-lined v3 `dafeiyu` OpenBone Rig** (`apps/desktop/assets/avatars/dafeiyu/rig.obonb`, 1.26 MiB, `640×640`, `footBaselineY: 0.9437`, 1 atlas page, 47 bones, 54 slots, 19 physics constraints, 0 validation issues):
  - 10 standard expressions (`neutral`, calm smiling `happy` without bounce/ear-flap, `blush`, `surprised`, `thinking`, `sad`, `sleepy`, spinning `@ @` `dizzy`, `wink`, `pat`) + `grab`, `fall`, `land`, `error`, `talk`.
  - Watercolor-matched soft cocoa-violet eye lines and coral-terracotta mouth lines; borderless soft-coral open mouths (`o`, `happy`, `talk`, `yawn`).
  - 3-layer `pet` state machine (`expression` → `body` → `blink`) + additive `gazeX`/`gazeY` sliders, with 0ms front↔side split cuts (`turn_f2sl`/`turn_f2sr`/`turn_sl2f`/`turn_sr2f`/`act_spin`) and full front-facial slot masking on side views.
- **`avatar.pack@1` `puppet` Runtime & Security Boundaries**:
  - Contracts & validation (`packages/contracts/`), `readRig(id)` frozen IPC (`pet` & `console` roles only, TOCTOU `sameFile` check, `pet-avatar://` refuses rig files, `connect-src 'none'` preserved), 8 MiB rig / 2 MiB image / 16 MiB total pack limits, `@openbone/core/lite` alias in `apps/desktop/build.mjs`, `.obone`/`.obonb` portable packaging + `--deleted` worktree filtering in `package-layout.mjs`, and Python `validate_avatar.py`.
  - Full-screen 33ms/0.02-step `PET_IPC.gaze` channel independent of window-local `onCursor`, pausing and sending `null` on drag/walk/fall/hide/`reducedMotion`.
  - `PuppetAvatar.tsx` (transparent WebGL2 canvas, `gazeRef` rAF reads, `preview: null` visible SVG placeholder, idempotent failure & `webglcontextlost` cleanup in both load and runtime phases), `AvatarStage.tsx` 3-way routing (`puppet` / `sprite` / `svg`), and Settings Console `PreviewCard` pointer gaze.

## 2. Independent Read-Only Codex Review Chain

- **WP-R** → `REQUEST_CHANGES` (3 P1, 3 P2): front/side turn overlap, dizzy→fall mouth priority, `preview: null` invisible fallback, failure cleanup deferral, guide vs validator wording, `sourceFiles()` deleted WebPs. All fixed.
- **WP-R2** → `REQUEST_CHANGES` (1 P1, 2 P2): frame-0 fall/land mouth flash & `expr_land` 420ms mouth switch, `webglcontextlost` during pending `readRig` + post-failure `reducedMotion` toggle, guide line 124 wording. All fixed.
- **WP-R3** → `REQUEST_CHANGES` (0 P0, 0 P1, 1 P2): mid-`land` re-grab 1-frame expression lag in `faceFor`. Fixed by ordering `dragging` / `falling` before `land` in `faceFor`.
- **WP-R4** → **`APPROVE`** (0 P0, 0 P1, 0 P2).

## 3. Verification Gates (Windows)

| Gate | Result |
| --- | --- |
| `pnpm typecheck` | PASS (36/36 packages) |
| `pnpm lint` | PASS |
| `pnpm format:check` | PASS |
| `pnpm --filter @pet/contracts test` | PASS (436 tests) |
| `pnpm --filter @pet/desktop test -- --maxWorkers=4` | PASS (99 files, 1,296 tests) |
| `pnpm avatar:validate apps/desktop/assets/avatars/dafeiyu` | PASS (`[OK] dafeiyu（puppet，2 个资源，1.28 MB）校验通过`) |
| `python -m unittest discover -s tools/avatar-pack -p "test_*.py"` | PASS (20/20 tests) |
| `sourceFiles('.')` deleted-file check | PASS (`staleCount: 0, hasRig: true`) |
| `pnpm build` | PASS |

## 4. Real Windows Electron Desktop E2E Acceptance (`chromiumSandbox: true`, isolated profile)

- Report: `evidence/e2e-live/report.json` (`status: "passed"`, `consoleErrors: []`, `pageErrors: []`, `expectedCspProbeBlockedLogs: 2`).
- Verified by visual inspection of captured PNGs under `evidence/e2e-live/`:
  - `01-pet-idle.png`: transparent WebGL2 `dafeiyu`, `152×152` canvas, `bottomGap: -9` (feet planted flush on taskbar).
  - `02-pet-head-pat.png` & `03-pet-body-poke.png`: head ellipse triggers `pat` (`◠ ◠`), body ellipse triggers `blush` (`ω`).
  - `04-pet-walk-left.png`, `04b-pet-walk-right.png`, `05-pet-after-walk-front.png`: sustained 2-leg side walk left (`dx=87px`) & mirrored right with zero front facial bleed, clean return to front idle.
  - `06-pet-grab.png`, `07-pet-fall.png`, `08-pet-land.png`: drag grab (`><` + `〰` + level arms), airborne fall (`o` mouth), taskbar landing knee cushion (`o` mouth).
  - `09-console-pet-preview-gaze.png`, `11-console-pose-replying.png`, `13-pet-switched-back-dafeiyu.png`: Settings Console WebGL2 preview, pointer gaze, pose buttons, `reducedMotion` gaze reset (`null`), and figure switch `dafeiyu ↔ minimal ↔ round ↔ dafeiyu`.
- Expression & rig visual sheets: `evidence/expr-v3-preview.png`, `evidence/rig-v3-contact-sheet.png`.

## 5. Post-Review Polish & Skill Solidification

- **WP12 (`sleepy` eyelid polish, included in `6eef00b`)**: Replaced harsh flat dark cap & thick parallel crease line with a thinner gradient skin-sampled lid (`face.png`), eyeball-clipped soft shadow, and slimmed `eyelash-r/l`, re-verified with live Electron screenshot (`1.32 MB` total pack in `pnpm avatar:validate`).
- **WP13 (`pet-avatar-creator` dual-track skill)**: Updated `.agents/skills/pet-avatar-creator/SKILL.md` and `references/schema.md` (`rig` contract, `<= 8 MB` rig limit), added `references/puppet-rig.md` (5-stage 2D rigged puppet roadmap, open-source project recommendations, OpenBone `pet` 3-layer state machine rules, and 3-stage acceptance), and linked it from `docs/43-avatar-pack-guide.md`.
- **Post-edit checks**: `quick_validate.py` (`PYTHONUTF8=1`) PASS; 37 relative links (`missing=0`); `pnpm avatar:validate apps/desktop/assets/avatars/dafeiyu` PASS (`1.32 MB`); `pnpm typecheck`, `pnpm format:check`, `pnpm lint`, and desktop `builtin-manifests` + `pet-page` tests (40/40) PASS.
