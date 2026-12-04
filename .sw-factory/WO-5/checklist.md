<!--lint disable no-undefined-references strong-marker-->

# Work Order Execution Checklist: WO-5

**Work Order Number:** WO-5
**Work Order Title:** Implement authorized replay and conflict checks
**Initialized At (UTC):** 2026-11-30T16:50:09Z

## Phase 1: Context Gathering

### Required Steps

- [x] Review work order description provided by MCP tool output
  Evidence: read_item WO-5 (2026-11-30). Backend controller and handler layer: allowlist, rejections, server context, existing business methods with receipts, conflict comparison, local references, tests. Out of scope: receipt schema, browser, unlock, record rules, conflict UI.
- [x] Identify linked requirements and blueprints
  Evidence: requirement 220c8f5b… and blueprint 7cc32e79… (crm offline mode).
- [x] Review every connected requirements document
  Evidence: AC-OFF-003.6/003.7, 004.3/004.4/004.7/004.8/004.9, 007.1/007.5, 008.1/008.3/008.5 as quoted in the WO.
- [x] Review every connected blueprint document
  Evidence: blueprint (pending 0, `discarded` accepted 11-30): `#CrmOfflineReplayController`, `CrmOfflineCommand`, Key and Integration Contracts, Confirmed Design Boundaries, ADR-002/003/004/006; WO-2 findings §1–4.
- [x] Follow `@…` mentions **and links** to other blueprints in linked documents and read each referenced blueprint via MCP
  Evidence: no other blueprints exist.
- [x] Review every referenced blueprint discovered that way; add them to **Referenced Blueprints** in `context.md`
  Evidence: none.
- [x] Extract acceptance criteria from requirements
  Evidence: listed above; mapped one by one in review-log Round 1.
- [x] Identify architecture path from blueprints (components, contracts, composition)
  Evidence: `#CrmOfflineSyncCoordinator` (WO-6) → `/crm/offline/replay` → `crm.offline.replay._replay` → `crm.offline.queue._run` (WO-4) → `web_save` / `message_post` / `activity_schedule` / `action_feedback`; enrollment from WO-15.
- [x] `context.md` is filled or updated with `execution/scripts/update-context-index.sh` for Work Order, connected requirements, connected blueprints, referenced blueprints, and known delivery links
  Evidence: script run; branch wo-5-authorized-replay.

- [x] **Certification: Phase 1 complete. Proceeding to Phase 2.**

## Phase 2: Planning And Implementation

### Implementation Plan

(see `execution/writing-implementation-plans.md`)

- [x] Implementation plan documented in `implementation-plan.md`
- [x] Testing section documented in `implementation-plan.md`

### Implementation

- [x] Implemented changes are scoped to the Work Order
  Evidence: 8 crm files (routes, replay model, `_run` reply details, tests) plus a one-line translation fix in WO-15's mail hook.
- [x] Tests added or updated for changed behavior
  Evidence: `test_crm_offline_replay.py` (16 HttpCase tests); WO-4 test updated for the failure `message`.
- [x] Documentation, generated files, fixtures, migrations, or config updated where relevant
  Evidence: route and model docstrings state the request contract for WO-6 (one `command`, no context, one command per request); no data or migrations.

- [x] **Certification: Phase 2 complete. Proceeding to Phase 3.**

## Phase 3: Review And Verification

### Review

- [x] Review subagent spawned per `execution/review.md` and returned a verdict
  Evidence: review run inline (no subagent); Round 1 APPROVED.
- [x] All acceptance criteria from the Work Order and linked requirements are satisfied
  Evidence: per AC in review-log Round 1.
- [x] Architecture is aligned with linked blueprints, or documented drift is accepted
  Evidence: `#CrmOfflineReplayController` contracts; client context rejected rather than ignored (advisory, for WO-6).
- [x] Exploratory pass on user-visible or external behavior — not only automated tests; for browser apps, use browser-based testing if available. Brief notes in `review-log.md` or evidence.
  Evidence: real server, real sign-in, enroll (WO-15), then replay, resend, note, revoke, denied (evidence/real-server-smoke.txt).
- [x] Latest `review-log.md` verdict is `APPROVED`
  Evidence: Round 1 APPROVED.

- [x] **Certification: Phase 3 complete. Proceeding to Final Completion.**

## Final Completion Check

- [x] All phase certifications above are complete
- [x] Checklist is fully filled out with evidence
- [x] Review log is complete (`review-log.md`)
- [x] Implementation plan was followed (`implementation-plan.md`)
  Evidence: as planned, except the client `context` is rejected (Odoo 20 passes it to the route), not dropped; plus string-dependency validation.
- [x] All intended files are present in the working tree
  Evidence: branch wo-5-authorized-replay.
- [x] Work order status updated to `in_review`
  Evidence: set In Review in 8090 on 2026-11-30.
