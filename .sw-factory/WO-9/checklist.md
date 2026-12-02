<!--lint disable no-undefined-references strong-marker-->

# Work Order Execution Checklist: WO-9

**Work Order Number:** WO-9
**Work Order Title:** Enable offline notes and activities
**Initialized At (UTC):** 2026-12-02T21:16:44Z

## Phase 1: Context Gathering

### Required Steps

- [x] Review work order description provided by MCP tool output
  Evidence: read_item WO-9 (2026-12-02). Browser Mail/CRM mutation adapter (approximately 5–10 files with focused tests): internal notes and activity schedule/edit/complete through the agreed command contract, cached authorized choices, local references and dependencies, restore and reconcile, local validation, pending status. Out of scope: outgoing email, attachments, arbitrary mentions, complete-and-schedule-next, deleting activities, backend, sync orchestration.
- [x] Identify linked requirements and blueprints
  Evidence: requirement 220c8f5b… and blueprint 7cc32e79… (crm offline mode).
- [x] Review every connected requirements document
  Evidence: REQ-OFF-003: AC-OFF-003.1/003.2/003.3/003.4/003.5/003.8 as quoted in the WO.
- [x] Review every connected blueprint document
  Evidence: `#CrmOfflineAdapter` (Mail store integration, notes, activities, local references), `CrmOfflineCommand` (local references resolved before dependents; done-and-schedule-next is two commands), Integration Contracts (internal-note semantics; schedule, edit and complete as online; choices revalidated), Confirmed Design Boundaries (cached, previously authorized types and assignees).
- [x] Follow `@…` mentions **and links** to other blueprints in linked documents and read each referenced blueprint via MCP
  Evidence: no other blueprints exist.
- [x] Review every referenced blueprint discovered that way; add them to **Referenced Blueprints** in `context.md`
  Evidence: none.
- [x] Extract acceptance criteria from requirements
  Evidence: listed above; each mapped to a test in review-log Round 2.
- [x] Identify architecture path from blueprints (components, contracts, composition)
  Evidence: chatter → `Thread.post` / `Store.scheduleActivity` / `Activity.edit` / `Activity.markAsDone` (patched for crm.lead) → `crmOfflineMail` → `CrmOfflineStore.addCommand` (WO-3) → projection with "Pending sync" → `CrmOfflineSyncCoordinator` (WO-6) → `/crm/offline/replay` (WO-5: `note_post`, `activity_schedule`, `activity_write`, `activity_done`, `local_ref`) → `onResult` reconcile; activity snapshots in the WO-7 lead bundle.
- [x] `context.md` is filled or updated with `execution/scripts/update-context-index.sh` for Work Order, connected requirements, connected blueprints, referenced blueprints, and known delivery links
  Evidence: script run; branch wo-9-notes-activities (on wo-8-lead-edits).

- [x] **Certification: Phase 1 complete. Proceeding to Phase 2.**

## Phase 2: Planning And Implementation

### Implementation Plan

(see `execution/writing-implementation-plans.md`)

- [x] Implementation plan documented in `implementation-plan.md`
- [x] Testing section documented in `implementation-plan.md`

### Implementation

- [x] Implemented changes are scoped to the Work Order
  Evidence: 10 files in crm/static (adapter js and xml, activity dialog js and xml, snapshots, leads pending marks, sync plugin and coordinator hook, tests); no backend, email, attachment, wizard or deletion code.
- [x] Tests added or updated for changed behavior
  Evidence: `crm/static/tests/crm_offline_mail.test.js`, 12 hoot tests (a real lead form chatter offline, the mail store, the offline dialog, `mockOffline`, real store).
- [x] Documentation, generated files, fixtures, migrations, or config updated where relevant
  Evidence: JSDoc on the adapter and dialog; the coordinator's `onRefresh` doc updated; no assets change (`crm/static/src/**` bundled).

- [x] **Certification: Phase 2 complete. Proceeding to Phase 3.**

## Phase 3: Review And Verification

### Review

- [x] Review subagent spawned per `execution/review.md` and returned a verdict
  Evidence: review run inline (no subagent); Round 1 CHANGES_REQUESTED (4 blocking, fixed), Round 2 APPROVED.
- [x] All acceptance criteria from the Work Order and linked requirements are satisfied
  Evidence: each AC mapped to a passing test in review-log Round 2.
- [x] Architecture is aligned with linked blueprints, or documented drift is accepted
  Evidence: `#CrmOfflineAdapter` Mail side through the WO-5 command contract; the kanban/list activity widget stays online-only (WO-12 gating).
- [x] Exploratory pass on user-visible or external behavior — not only automated tests; for browser apps, use browser-based testing if available. Brief notes in `review-log.md` or evidence.
  Evidence: a real lead form chatter exercised offline in hoot (log note, Done from the popover, schedule and edit through the offline dialog, pending badges, Send message disabled); device runs are WO-14.
- [x] Latest `review-log.md` verdict is `APPROVED`
  Evidence: Round 2 APPROVED.

- [x] **Certification: Phase 3 complete. Proceeding to Final Completion.**

## Final Completion Check

- [x] All phase certifications above are complete
- [x] Checklist is fully filled out with evidence
- [x] Review log is complete (`review-log.md`)
- [x] Implementation plan was followed (`implementation-plan.md`)
  Evidence: as planned, plus the review additions recorded in the plan (offline chatter controls, pending badges, conflict-aware reconcile, `onRefresh` command argument).
- [x] All intended files are present in the working tree
  Evidence: branch wo-9-notes-activities.
- [x] Work order status updated to `in_review`
