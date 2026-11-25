<!--lint disable no-undefined-references strong-marker-->

# Work Order Execution Checklist: WO-2

**Work Order Number:** WO-2
**Work Order Title:** Verify CRM access and replay side effects
**Initialized At (UTC):** 2026-11-25T19:07:38Z

## Phase 1: Context Gathering

### Required Steps

- [x] Review work order description provided by MCP tool output
  Evidence: read_item WO-2 (2026-11-25): backend investigation only; ~5–10 backend/prototype files; no shipped replay, receipt model, access-rule changes or new dependencies. Blocks WO-4, WO-5, WO-7 (their scopes read to see what they need from WO-2).
- [x] Identify linked requirements and blueprints
  Evidence: requirement 220c8f5b… and blueprint 7cc32e79… (both "crm offline mode").
- [x] Review every connected requirements document
  Evidence: full requirement read 2026-11-25, including Confirmed First-Release Boundaries (field allowlist, activity choices, conflict choices).
- [x] Review every connected blueprint document
  Evidence: live blueprint read 2026-11-25: `#CrmOfflineReplayController`, `CrmOfflineCommand`, receipt contracts, ADR-002/003/004, open gates thread 0931f765…. Pending WO-1 suggestions don't touch replay.
- [x] Follow `@…` mentions **and links** to other blueprints in linked documents and read each referenced blueprint via MCP
  Evidence: the only other link is @Current State (requirements doc 4fc833ff…), read via MCP. It records that CRM security data was unreadable in the earlier review.
- [x] Review every referenced blueprint discovered that way; add them to **Referenced Blueprints** in `context.md`
  Evidence: no blueprint references exist; recorded in context.md.
- [x] Extract acceptance criteria from requirements
  Evidence: in WO scope: AC-OFF-003.6, 004.3, 004.4, 007.1, 007.3. They constrain: 005.1/005.2 (failure reasons), 008.x (conflicts) and 003.7 (rejected changes retained).
- [x] Identify architecture path from blueprints (components, contracts, composition)
  Evidence: `#CrmOfflineReplayController` (allowlist, ownership, current access, existing business methods, atomic receipts) and `#CrmOfflineSyncCoordinator`; ADR-004 says audit notifications/automations before claiming no duplicates.
- [x] `context.md` is filled or updated with `execution/scripts/update-context-index.sh` for Work Order, connected requirements, connected blueprints, referenced blueprints, and known delivery links
  Evidence: update-context-index.sh run; branch wo-2-crm-access-replay-investigation.

- [x] **Certification: Phase 1 complete. Proceeding to Phase 2.**

## Phase 2: Planning And Implementation

### Implementation Plan

(see `execution/writing-implementation-plans.md`)

- [x] Implementation plan documented in `implementation-plan.md`
  Evidence: implementation-plan.md (environment, reuse, probe module, steps).
- [x] Testing section documented in `implementation-plan.md`
  Evidence: Testing section (odoo-bin test command on the private cluster, plus existing CRM tests).

### Implementation

- [x] Implemented changes are scoped to the Work Order
  Evidence: tests-only probe module (8 files) under .sw-factory/WO-2/evidence/addons; no production module, access rule, endpoint or receipt model changed; no product dependencies. `phonenumbers`/`markdown2` were installed only in the local venv (`phonenumbers` is an existing optional Odoo dependency).
- [x] Tests added or updated for changed behavior
  Evidence: 23 probe tests (access matrix, operation mapping, side effects, retention), all passing on a reused and a fresh database; upstream CRM tests 34/34.
- [x] Documentation, generated files, fixtures, migrations, or config updated where relevant
  Evidence: findings.md; evidence/results/probe-findings.jsonl, probe-run-summary.txt, upstream-crm-tests.txt.

- [x] **Certification: Phase 2 complete. Proceeding to Phase 3.**

## Phase 3: Review And Verification

### Review

- [x] Review subagent spawned per `execution/review.md` and returned a verdict
  Evidence: review run inline (no subagent: this session spawns agents only at the user's explicit request); review-log Round 1 = APPROVED.
- [x] All acceptance criteria from the Work Order and linked requirements are satisfied
  Evidence: every WO-2 in-scope item is addressed in findings §1–§5. AC-OFF-003.6/004.3/004.4/007.1/007.3 are mapped to tested behaviour or proposed contracts; exactly-once limits are flagged for a product decision.
- [x] Architecture is aligned with linked blueprints, or documented drift is accepted
  Evidence: consistent with `#CrmOfflineReplayController` and ADR-004. The refinements (one command per transaction, server-built context, outcomes, retention floor) are proposed as blueprint updates after approval.
- [SKIP] Exploratory pass on user-visible or external behavior — not only automated tests; for browser apps, use browser-based testing if available. Brief notes in `review-log.md` or evidence.
  Skip reason: backend-only investigation with no UI; the externally observable effects (emails, webhooks, bus) are covered by the side-effect tests and the source audit.
- [x] Latest `review-log.md` verdict is `APPROVED`

- [x] **Certification: Phase 3 complete. Proceeding to Final Completion.**

## Final Completion Check

> 2026-11-25: the user approved everything. 14 blueprint suggestions submitted (pending review), WO-2 comment `b8444ade…`, reply on blueprint thread `0931f765…`.

- [x] All phase certifications above are complete
- [x] Checklist is fully filled out with evidence
- [x] Review log is complete (`review-log.md`)
  Evidence: Round 1 APPROVED (inline).
- [x] Implementation plan was followed (`implementation-plan.md`)
  Evidence: steps 1–6 done. Deviation: the sparse checkout became non-cone (all manifests plus the 51-module install set), because base needs every manifest for module categories.
- [x] All intended files are present in the working tree
  Evidence: probe module (8 files), findings.md and evidence/results/* under .sw-factory/WO-2 (git-ignored, not committed: no commit was requested).
- [x] Work order status updated to `in_review`
  Evidence: edit_item WO-2 status → In Review (2026-11-25).

## Closeout (2026-11-25, 8090 closeout prompt)

- [x] Requirements reconciled: 6 suggestions submitted; accepted by the assignee in Claude Code; **still pending in 8090** (7 suggestion threads).
- [x] Work orders aligned: WO-2, 4, 5, 6, 10, 13, 14 updated (23 edits); WO-3, 7, 8, 9, 11, 12 checked with no conflicts; WO-1 untouched.
- [ ] Evidence accessible to the project: committed locally on branch wo-2-crm-access-replay-investigation. **Push refused (403):** this Mac's stored GitHub credential is not the project account (pujol472-create).
- [x] Final review round 2 recorded: CHANGES_REQUESTED on blocker 1 (pending suggestions).
- [ ] WO-2 Completed: held In Review until the suggestions are accepted in 8090 and the branch is pushed and linked.
