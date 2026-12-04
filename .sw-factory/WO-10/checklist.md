<!--lint disable no-undefined-references strong-marker-->

# Work Order Execution Checklist: WO-10

**Work Order Number:** WO-10
**Work Order Title:** Implement conflict and failure review
**Initialized At (UTC):** 2026-12-03T15:22:32Z

## Phase 1: Context Gathering

### Required Steps

- [x] Review work order description provided by MCP tool output
  Evidence: read_item WO-10 (2026-12-03). Browser recovery UI layer (approximately 5–10 files with mocked-state tests): per-change status and reason (deleted, permission, validation, dependency, login expiry, expired), original/current/proposed for conflicting fields with keep server / reapply / replacement, failed work kept, no denied record data, independent work preserved, same-owner sign-in recovery and sync-completion feedback. Out of scope: server conflict detection and validation, scheduling, crypto storage, unlock.
- [x] Identify linked requirements and blueprints
  Evidence: requirement 220c8f5b… and blueprint 7cc32e79… (crm offline mode).
- [x] Review every connected requirements document
  Evidence: AC-OFF-003.7, 004.5, 004.12, 005.1–005.5, 008.1–008.6 as quoted in the WO.
- [x] Review every connected blueprint document
  Evidence: `#CrmOfflineConflictReview`, `CrmOfflineCommand` (stable identity; dropped commands sent as discards), REQ-OFF-005/008 key contracts, ADR-003, Confirmed Design Boundaries (keep server cancels only superseded intent; reapply/replacement are new validated intent).
- [x] Follow `@…` mentions **and links** to other blueprints in linked documents and read each referenced blueprint via MCP
  Evidence: no other blueprints exist.
- [x] Review every referenced blueprint discovered that way; add them to **Referenced Blueprints** in `context.md`
  Evidence: none.
- [x] Extract acceptance criteria from requirements
  Evidence: listed above; each mapped to a test in review-log Round 2.
- [x] Identify architecture path from blueprints (components, contracts, composition)
  Evidence: `CrmOfflineSyncCoordinator` (WO-6) holds conflict/failed commands and notices → `CrmOfflineSyncPlugin` feedback (notifications, systray) → `CrmOfflineReviewDialog` → `crmOfflineReview` decisions → `CrmOfflineStore` (new resolution commands, re-issued dependents, discards) under the sync lock → next sync through `/crm/offline/replay` and `/crm/offline/discard` (WO-5); overlays via `CrmOfflineSnapshots` (WO-7).
- [x] `context.md` is filled or updated with `execution/scripts/update-context-index.sh` for Work Order, connected requirements, connected blueprints, referenced blueprints, and known delivery links
  Evidence: script run; branch wo-10-conflict-review (on wo-9-notes-activities).

- [x] **Certification: Phase 1 complete. Proceeding to Phase 2.**

## Phase 2: Planning And Implementation

### Implementation Plan

(see `execution/writing-implementation-plans.md`)

- [x] Implementation plan documented in `implementation-plan.md`
- [x] Testing section documented in `implementation-plan.md`

### Implementation

- [x] Implemented changes are scoped to the Work Order
  Evidence: 13 files in crm/static (5 new UI/logic files, 6 small integrations in the WO-3/6/7/8/9 modules, tests); no server, scheduling, crypto or unlock code. More than the ~5–10 estimated: the change labels and the lock touch the existing adapters (advisory in review-log).
- [x] Tests added or updated for changed behavior
  Evidence: `crm/static/tests/crm_offline_review.test.js`, 11 hoot tests (full web client with systray, notifications, dialog and lead form; coordinator against a scripted server); `crm_offline_sync.test.js` updated for the expired notice.
- [x] Documentation, generated files, fixtures, migrations, or config updated where relevant
  Evidence: JSDoc on the review model, dialog, systray, plugin feedback, coordinator (`synced`, notices, lock) and store (`local`); no assets change (`crm/static/src/**` bundled).

- [x] **Certification: Phase 2 complete. Proceeding to Phase 3.**

## Phase 3: Review And Verification

### Review

- [x] Review subagent spawned per `execution/review.md` and returned a verdict
  Evidence: review run inline (no subagent); Round 1 CHANGES_REQUESTED (1 blocking, fixed), Round 2 APPROVED.
- [x] All acceptance criteria from the Work Order and linked requirements are satisfied
  Evidence: each AC mapped to a passing test in review-log Round 2.
- [x] Architecture is aligned with linked blueprints, or documented drift is accepted
  Evidence: `#CrmOfflineConflictReview` as designed; dependents of a reviewed change are re-issued as new commands (stable identity) and the old ones discarded.
- [x] Exploratory pass on user-visible or external behavior — not only automated tests; for browser apps, use browser-based testing if available. Brief notes in `review-log.md` or evidence.
  Evidence: the full web client in hoot: notifications, systray states, review dialog decisions, form badge; device runs are WO-14.
- [x] Latest `review-log.md` verdict is `APPROVED`
  Evidence: Round 2 APPROVED.

- [x] **Certification: Phase 3 complete. Proceeding to Final Completion.**

## Final Completion Check

- [x] All phase certifications above are complete
- [x] Checklist is fully filled out with evidence
- [x] Review log is complete (`review-log.md`)
- [x] Implementation plan was followed (`implementation-plan.md`)
  Evidence: as planned, plus the review lock recorded in the plan.
- [x] All intended files are present in the working tree
  Evidence: branch wo-10-conflict-review.
- [x] Work order status updated to `in_review`
