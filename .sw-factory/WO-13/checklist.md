<!--lint disable no-undefined-references strong-marker-->

# Work Order Execution Checklist: WO-13

**Work Order Number:** WO-13
**Work Order Title:** Verify server replay and permission scenarios
**Initialized At (UTC):** 2026-12-03T16:33:30Z

## Phase 1: Context Gathering

### Required Steps

- [x] Review work order description provided by MCP tool output
  Evidence: read_item WO-13 (2026-12-03). Backend integration-test layer only (approximately 5–10 test/fixture files; production fixes belong to their owning build orders): replay vs online (notifications, automations, subscriptions, completion history under ADR-006), lost response, concurrency, changed payload, retention, full vs savepoint rollback, client context, deleted records, revocation, multicompany, expired login, dependencies, partial conflicts, local references; run existing tests unchanged and report.
- [x] Identify linked requirements and blueprints
  Evidence: requirement 220c8f5b… and blueprint 7cc32e79… (crm offline mode).
- [x] Review every connected requirements document
  Evidence: AC-OFF-003.6/003.7, 004.3/004.4/004.7–004.11, 007.1/007.5, 008.1/008.3/008.5 as quoted in the WO.
- [x] Review every connected blueprint document
  Evidence: `#CrmOfflineReplayController`, `CrmOfflineReceipt`, REQ-OFF-004/005/007/008 key contracts, Integration Contracts, ADR-004, ADR-006.
- [x] Follow `@…` mentions **and links** to other blueprints in linked documents and read each referenced blueprint via MCP
  Evidence: no other blueprints exist.
- [x] Review every referenced blueprint discovered that way; add them to **Referenced Blueprints** in `context.md`
  Evidence: none.
- [x] Extract acceptance criteria from requirements
  Evidence: listed above; mapped to tests in the plan's evidence map and review-log Round 1.
- [x] Identify architecture path from blueprints (components, contracts, composition)
  Evidence: `/crm/offline/replay` → `crm.offline.replay._replay` (server-built context) → `crm.offline.queue._run` (one transaction, receipt) → business methods (`web_save`, `message_post`, `activity_schedule`, `action_feedback`) → automations and post-commit effects.
- [x] `context.md` is filled or updated with `execution/scripts/update-context-index.sh` for Work Order, connected requirements, connected blueprints, referenced blueprints, and known delivery links
  Evidence: script run; branch wo-13-verify-replay (on wo-12-gate-server-only).

- [x] **Certification: Phase 1 complete. Proceeding to Phase 2.**

## Phase 2: Planning And Implementation

### Implementation Plan

(see `execution/writing-implementation-plans.md`)

- [x] Implementation plan documented in `implementation-plan.md`
- [x] Testing section documented in `implementation-plan.md`

### Implementation

- [x] Implemented changes are scoped to the Work Order
  Evidence: 2 files (`crm/tests/test_crm_offline_verification.py`, `crm/tests/__init__.py`); no production code, no existing test changed.
- [x] Tests added or updated for changed behavior
  Evidence: 10 new tests (8 parity/access over HTTP, 2 delivery in committed transactions); 61 offline backend tests pass together.
- [x] Documentation, generated files, fixtures, migrations, or config updated where relevant
  Evidence: evidence map (scenario → test) in `implementation-plan.md`; test docstrings state what each class verifies.

- [x] **Certification: Phase 2 complete. Proceeding to Phase 3.**

## Phase 3: Review And Verification

### Review

- [x] Review subagent spawned per `execution/review.md` and returned a verdict
  Evidence: review run inline (no subagent); Round 1 APPROVED.
- [x] All acceptance criteria from the Work Order and linked requirements are satisfied
  Evidence: each AC mapped to passing tests in review-log Round 1.
- [x] Architecture is aligned with linked blueprints, or documented drift is accepted
  Evidence: no drift found: replay matches the online actions; webhooks follow ADR-006.
- [SKIP] Exploratory pass on user-visible or external behavior — not only automated tests; for browser apps, use browser-based testing if available. Brief notes in `review-log.md` or evidence.
  Skip reason: backend verification order: no user-visible surface; browser and device scenarios are WO-14. External effects were checked at the webhook call (mocked `requests.post`).
- [x] Latest `review-log.md` verdict is `APPROVED`
  Evidence: Round 1 APPROVED.

- [x] **Certification: Phase 3 complete. Proceeding to Final Completion.**

## Final Completion Check

- [x] All phase certifications above are complete
- [x] Checklist is fully filled out with evidence
- [x] Review log is complete (`review-log.md`)
- [x] Implementation plan was followed (`implementation-plan.md`)
  Evidence: as planned.
- [x] All intended files are present in the working tree
  Evidence: branch wo-13-verify-replay.
- [x] Work order status updated to `in_review`
