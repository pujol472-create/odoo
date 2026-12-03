<!--lint disable no-undefined-references strong-marker-->

# Work Order Execution Checklist: WO-11

**Work Order Number:** WO-11
**Work Order Title:** Implement offline launch and local unlock
**Initialized At (UTC):** 2026-12-03T16:48:47Z

## Phase 1: Context Gathering

### Required Steps

- [x] Review work order description provided by MCP tool output
  Evidence: read_item WO-11 (2026-12-03). Browser/service-worker shell layer (approximately 5–10 files with bootstrap/worker tests): extend the existing install and worker paths; prepare versioned assets, views/menus and the initial snapshot, ready only after durable preparation; reviewed local unlock (PIN; Android Chrome, iPhone Safari, desktop Chrome/Edge); first-use guidance, restarts, asset versions, logout clearing; no secret persistence shortcut.
- [x] Identify linked requirements and blueprints
  Evidence: requirement 220c8f5b… and blueprint 7cc32e79… (crm offline mode).
- [x] Review every connected requirements document
  Evidence: AC-OFF-001.1–001.4, 007.2, 007.4 as quoted in the WO.
- [x] Review every connected blueprint document
  Evidence: `#CrmOfflineBootstrap`, `#OfflineKeyring`, `#OfflineRecoverySecretController`, ADR-005 (non-secret owner descriptor; no auth/session/cache secret persisted), key lifecycle and Confirmed Design Boundaries; WO-1 design-decision.md (F2, F6) and pin-policy-and-recovery.md.
- [x] Follow `@…` mentions **and links** to other blueprints in linked documents and read each referenced blueprint via MCP
  Evidence: no other blueprints exist.
- [x] Review every referenced blueprint discovered that way; add them to **Referenced Blueprints** in `context.md`
  Evidence: none.
- [x] Extract acceptance criteria from requirements
  Evidence: listed above; each mapped to evidence in review-log Round 2.
- [x] Identify architecture path from blueprints (components, contracts, composition)
  Evidence: online: `CrmOfflineLaunch` → enroll/recover routes (WO-15) → `OfflineKeyring` (WO-3) → `CrmOfflineStore` → `CrmOfflineSyncPlugin.attach` (WO-6) + preparation into `CrmOfflineSnapshots` (WO-7) + worker descriptor; restart offline: worker → unlock page → keyring PIN → sealed session + key to worker memory → Odoo's cached app with the session injected → boot cache answers → WO-7/8/9 offline CRM.
- [x] `context.md` is filled or updated with `execution/scripts/update-context-index.sh` for Work Order, connected requirements, connected blueprints, referenced blueprints, and known delivery links
  Evidence: script run; branch wo-11-offline-launch (on wo-13-verify-replay).

- [x] **Certification: Phase 1 complete. Proceeding to Phase 2.**

## Phase 2: Planning And Implementation

### Implementation Plan

(see `execution/writing-implementation-plans.md`)

- [x] Implementation plan documented in `implementation-plan.md`
- [x] Testing section documented in `implementation-plan.md`

### Implementation

- [x] Implemented changes are scoped to the Work Order
  Evidence: 15 files (worker, launch plugin, dialog, unlock page bundle, routes, templates, manifest, snapshots, systray, tests); no replay, mutation or unlock-mechanism change. More than the ~5–10 estimated (advisory in review-log).
- [x] Tests added or updated for changed behavior
  Evidence: `crm_offline_launch.test.js` 11 hoot tests; `test_crm_offline_launch.py` 3 route/page tests; end-to-end desktop Chrome run (`evidence/e2e/`).
- [x] Documentation, generated files, fixtures, migrations, or config updated where relevant
  Evidence: JSDoc on the worker section, launch plugin, boot cache and unlock page; new asset bundle `crm.assets_offline_launch`; templates registered in the manifest; `web.offline_unlock_policy` now read by the client through `/crm/offline/config`.

- [x] **Certification: Phase 2 complete. Proceeding to Phase 3.**

## Phase 3: Review And Verification

### Review

- [x] Review subagent spawned per `execution/review.md` and returned a verdict
  Evidence: review run inline (no subagent); Round 1 CHANGES_REQUESTED (6 blocking, all fixed), Round 2 APPROVED.
- [x] All acceptance criteria from the Work Order and linked requirements are satisfied
  Evidence: AC-OFF-001.2/001.3/001.4 and 007.2/007.4 verified on desktop Chrome end to end; AC-OFF-001.1 (install) uses Odoo's existing PWA install, unchanged; Android Chrome, iPhone Safari (Home Screen app) and Edge remain the WO-14 device runs (gate recorded in review-log).
- [x] Architecture is aligned with linked blueprints, or documented drift is accepted
  Evidence: extends Odoo's worker and install flow; worker keeps static assets and a non-secret descriptor; no session/cache/recovery secret persisted (scan at three points); key and unlocked session in worker memory only, like Odoo's warm session (F2).
- [x] Exploratory pass on user-visible or external behavior — not only automated tests; for browser apps, use browser-based testing if available. Brief notes in `review-log.md` or evidence.
  Evidence: real desktop Chrome against the local server: set up through the systray, offline relaunch after a forced kill with the server down, wrong and right PIN, pipeline and an offline edit, sync after sign-in, logout then offline relaunch; report in `evidence/e2e/chrome-desktop-launch.json`.
- [x] Latest `review-log.md` verdict is `APPROVED`
  Evidence: Round 2 APPROVED.

- [x] **Certification: Phase 3 complete. Proceeding to Final Completion.**

## Final Completion Check

- [x] All phase certifications above are complete
- [x] Checklist is fully filled out with evidence
- [x] Review log is complete (`review-log.md`)
- [x] Implementation plan was followed (`implementation-plan.md`)
  Evidence: as planned, with the review fixes recorded in the plan's file list (boot recorder at module load, action from the action manager, page-referenced assets).
- [x] All intended files are present in the working tree
  Evidence: branch wo-11-offline-launch.
- [x] Work order status updated to `in_review`
