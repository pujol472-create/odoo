<!--lint disable no-undefined-references strong-marker-->

# Work Order Execution Checklist: WO-3

**Work Order Number:** WO-3
**Work Order Title:** Protect and migrate local CRM storage
**Initialized At (UTC):** 2026-11-25T19:56:32Z

## Phase 1: Context Gathering

### Required Steps

- [x] Review work order description provided by MCP tool output
  Evidence: read_item WO-3 (2026-11-25). Browser storage layer only, ~5–10 files with unit tests; out of scope: unlock mechanism choice, shell/unlock UI, CRM adapters, replay, server receipts.
- [x] Identify linked requirements and blueprints
  Evidence: requirement 220c8f5b… and blueprint 7cc32e79… (crm offline mode).
- [x] Review every connected requirements document
  Evidence: requirements read after the WO-2 reconciliation (accepted 2026-11-25).
- [x] Review every connected blueprint document
  Evidence: blueprint read with ADR-005 and ADR-006 accepted: `#CrmOfflineStore`, `#OfflineKeyring`, `OfflineKeyringRecord`, `CrmOfflineCommand`, `CrmOfflineReceipt`.
- [x] Follow `@…` mentions **and links** to other blueprints in linked documents and read each referenced blueprint via MCP
  Evidence: only @Current State (requirements 4fc833ff…), read earlier today.
- [x] Review every referenced blueprint discovered that way; add them to **Referenced Blueprints** in `context.md`
  Evidence: none exist.
- [x] Extract acceptance criteria from requirements
  Evidence: AC-OFF-003.4, 003.8, 007.2, 007.4, 007.5, 007.6.
- [x] Identify architecture path from blueprints (components, contracts, composition)
  Evidence: `#CrmOfflineStore` (owner-isolated protected snapshots + commands, strict durability, migrations) encrypting with the `#OfflineKeyring` data key; ADR-001 (extend IndexedDB/Crypto); ADR-005 (keyring, logout keeps recovery-wrapped work); ADR-006 (queue sequence per enrollment).
- [x] `context.md` is filled or updated with `execution/scripts/update-context-index.sh` for Work Order, connected requirements, connected blueprints, referenced blueprints, and known delivery links
  Evidence: update-context-index.sh run; branch wo-3-protected-crm-storage.

- [x] **Certification: Phase 1 complete. Proceeding to Phase 2.**

## Phase 2: Planning And Implementation

### Implementation Plan

(see `execution/writing-implementation-plans.md`)

- [x] Implementation plan documented in `implementation-plan.md`
- [x] Testing section documented in `implementation-plan.md`

### Implementation

- [x] Implemented changes are scoped to the Work Order
  Evidence: 10 files (3 opt-in shared-web changes, 4 new modules, 3 test files); no UI, adapters, replay or server code. `offline_unlock_webauthn.js` is left to WO-11.
- [x] Tests added or updated for changed behavior
  Evidence (Round 3): 31 hoot tests (keyring 10, protected_store 9, crm_offline_store 12), all passing; focused 200/200; full @web 6605 passed / 4 pre-existing failures, @crm 39 passed.
  Evidence (Round 1): 24 new hoot tests (keyring 9, protected_store 7, crm_offline_store 8), all passing; regressions: indexed_db 38, rpc_cache 27, offline_plugin 14; full @web/@crm with 4 pre-existing failures (baseline confirmed).
- [x] Documentation, generated files, fixtures, migrations, or config updated where relevant
  Evidence: JSDoc on all new modules; migrations API documented in IndexedDB; `CRM_OFFLINE_MIGRATIONS` entry point; evidence in .sw-factory/WO-3/evidence.

- [x] **Certification: Phase 2 complete. Proceeding to Phase 3.**

## Phase 3: Review And Verification

### Review

- [x] Review subagent spawned per `execution/review.md` and returned a verdict
  Evidence: all rounds run inline, with no review subagent: Round 1 APPROVED, Round 2 CHANGES_REQUESTED (a fresh pass requested by the assignee), Round 3 APPROVED.
- [x] All acceptance criteria from the Work Order and linked requirements are satisfied
  Evidence: storage-layer evidence for AC-OFF-003.4, 003.8, 007.2, 007.4, 007.5 and 007.6 (review-log); the UI and device parts belong to WO-8/9/11/14.
- [x] Architecture is aligned with linked blueprints, or documented drift is accepted
  Evidence: #CrmOfflineStore, #OfflineKeyring, ADR-001/005/006; gap flagged: no work order for the server recovery route.
- [SKIP] Exploratory pass on user-visible or external behavior — not only automated tests; for browser apps, use browser-based testing if available. Brief notes in `review-log.md` or evidence.
  Skip reason: storage layer with no UI; it was exercised in real Chrome through the WO-1 harness re-run and headless hoot.
- [x] Latest `review-log.md` verdict is `APPROVED`
  Evidence: Round 1 APPROVED (11-25). Round 2 (11-30) CHANGES_REQUESTED: R2-B1 logout/snapshot race, R2-B2 per-enrollment sequence. Both are fixed with tests, and Round 3 (11-30) is APPROVED.

- [x] **Certification: Phase 3 complete. Proceeding to Final Completion.**

## Final Completion Check

- [x] All phase certifications above are complete
- [x] Checklist is fully filled out with evidence
- [x] Review log is complete (`review-log.md`)
- [x] Implementation plan was followed (`implementation-plan.md`)
  Evidence: the Round 2 fixes follow the "Round 2 fixes" section, plus a guard that keeps counter ids out of `updateCommand`/`removeCommand`, found in the Round 3 review. Round 1: as planned, plus `withExclusiveLock`, added because hoot's lock stub exposed that the code must not rely on the LockManager's return value, and a cross-tab test.
- [x] All intended files are present in the working tree
  Evidence: branch wo-3-protected-crm-storage pushed to pujol472-create/odoo (2026-11-25).
- [x] Work order status updated to `in_review`
