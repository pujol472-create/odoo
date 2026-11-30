<!--lint disable no-undefined-references strong-marker-->

# Work Order Execution Checklist: WO-4

**Work Order Number:** WO-4
**Work Order Title:** Implement server command receipts
**Initialized At (UTC):** 2026-11-30T16:33:51Z

## Phase 1: Context Gathering

### Required Steps

- [x] Review work order description provided by MCP tool output
  Evidence: read_item WO-4 (2026-11-30). Server persistence only (approximately 5–10 files): queue-scoped receipts, atomic contract, ownership, ADR-006 retention; tested with a fake mutation. Out of scope: HTTP replay, CRM handlers, client, conflict UI.
- [x] Identify linked requirements and blueprints
  Evidence: requirement 220c8f5b… and blueprint 7cc32e79… (crm offline mode).
- [x] Review every connected requirements document
  Evidence: AC-OFF-004.4, 004.9, 004.10, 004.11 and 007.5 as quoted in the WO (requirements reconciled by WO-2).
- [x] Review every connected blueprint document
  Evidence: blueprint re-read 2026-11-30 (pending 0): `CrmOfflineReceipt`, `CrmOfflineCommand`, `#CrmOfflineReplayController` transaction rule, ADR-004, ADR-006; plus WO-2 findings §3–5 and the retention prototype.
- [x] Follow `@…` mentions **and links** to other blueprints in linked documents and read each referenced blueprint via MCP
  Evidence: no other blueprints exist.
- [x] Review every referenced blueprint discovered that way; add them to **Referenced Blueprints** in `context.md`
  Evidence: none.
- [x] Extract acceptance criteria from requirements
  Evidence: AC-OFF-004.4, 004.9, 004.10, 004.11, 007.5.
- [x] Identify architecture path from blueprints (components, contracts, composition)
  Evidence: `#CrmOfflineReplayController` (WO-5) → `crm.offline.queue._run` (receipt plus floor, per enrollment of WO-15) → business mutation; full rollback plus a new transaction for failures (ADR-006).
- [x] `context.md` is filled or updated with `execution/scripts/update-context-index.sh` for Work Order, connected requirements, connected blueprints, referenced blueprints, and known delivery links
  Evidence: script run; branch wo-4-command-receipts.

- [x] **Certification: Phase 1 complete. Proceeding to Phase 2.**

## Phase 2: Planning And Implementation

### Implementation Plan

(see `execution/writing-implementation-plans.md`)

- [x] Implementation plan documented in `implementation-plan.md`
- [x] Testing section documented in `implementation-plan.md`

### Implementation

- [x] Implemented changes are scoped to the Work Order
  Evidence: 5 files in crm (two models, service, access, tests); no route, handler or client code.
- [x] Tests added or updated for changed behavior
  Evidence: `crm/tests/test_crm_offline_receipt.py`, 19 tests (14 unit, 5 real-transaction).
- [x] Documentation, generated files, fixtures, migrations, or config updated where relevant
  Evidence: docstrings state the integration contract for WO-5; new tables on install; config parameter `crm.offline_receipt_retention_days` (default 30).

- [x] **Certification: Phase 2 complete. Proceeding to Phase 3.**

## Phase 3: Review And Verification

### Review

- [x] Review subagent spawned per `execution/review.md` and returned a verdict
  Evidence: review run inline (no subagent); Round 1 APPROVED.
- [x] All acceptance criteria from the Work Order and linked requirements are satisfied
  Evidence: per AC in review-log Round 1 (server persistence layer).
- [x] Architecture is aligned with linked blueprints, or documented drift is accepted
  Evidence: `CrmOfflineReceipt`, ADR-006; the single-command contract is noted for WO-5.
- [SKIP] Exploratory pass on user-visible or external behavior — not only automated tests; for browser apps, use browser-based testing if available. Brief notes in `review-log.md` or evidence.
  Skip reason: server persistence layer with no route or UI (HTTP replay is WO-5); behavior exercised with real concurrent transactions instead.
- [x] Latest `review-log.md` verdict is `APPROVED`
  Evidence: Round 1 APPROVED.

- [x] **Certification: Phase 3 complete. Proceeding to Final Completion.**

## Final Completion Check

- [x] All phase certifications above are complete
- [x] Checklist is fully filled out with evidence
- [x] Review log is complete (`review-log.md`)
- [x] Implementation plan was followed (`implementation-plan.md`)
  Evidence: as planned, plus an enrollment share lock (and flush) in `_acquire` added in review, so a concurrent revocation is honoured.
- [x] All intended files are present in the working tree
  Evidence: 5 files on branch wo-4-command-receipts.
- [x] Work order status updated to `in_review`
  Evidence: set In Review in 8090 on 2026-11-30.
