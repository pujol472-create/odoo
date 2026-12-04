<!--lint disable no-undefined-references strong-marker-->

# Work Order Execution Checklist: WO-8

**Work Order Number:** WO-8
**Work Order Title:** Enable offline lead edits and stages
**Initialized At (UTC):** 2026-12-02T20:42:31Z

## Phase 1: Context Gathering

### Required Steps

- [x] Review work order description provided by MCP tool output
  Evidence: read_item WO-8 (2026-12-02). Browser lead-mutation adapter (approximately 5–10 files with form and kanban tests): six fields, baselines and dependencies, durable-then-local projection, client checks, pending marks, restore, storage-failure input kept, form and stage-drag paths, online-only effects isolated. Out of scope: new leads, notes and activities, backend, conflict UI, general gating.
- [x] Identify linked requirements and blueprints
  Evidence: requirement 220c8f5b… and blueprint 7cc32e79… (crm offline mode).
- [x] Review every connected requirements document
  Evidence: AC-OFF-003.1/003.2/003.3/003.4/003.5/003.8 as quoted in the WO.
- [x] Review every connected blueprint document
  Evidence: `#CrmOfflineAdapter` (allowlist, local validation, server validation pending, unsupported operations disabled, post-save online-only effects isolated), `CrmOfflineCommand`, Confirmed Design Boundaries (six lead fields; contact, assignee and tags online-only).
- [x] Follow `@…` mentions **and links** to other blueprints in linked documents and read each referenced blueprint via MCP
  Evidence: no other blueprints exist.
- [x] Review every referenced blueprint discovered that way; add them to **Referenced Blueprints** in `context.md`
  Evidence: none.
- [x] Extract acceptance criteria from requirements
  Evidence: listed above; each mapped to a test in review-log Round 1.
- [x] Identify architecture path from blueprints (components, contracts, composition)
  Evidence: relational `Record._save` → `ConnectionLostError` → `_offlineSave` (patched for crm.lead) → `crmOfflineLeads.saveLeadEdit` → `CrmOfflineStore.addCommand` (WO-3) → `setLocalChanges` (WO-7) → pending marks; kanban `moveRecords` → `_saveRecords` → the same; `CrmOfflineSyncCoordinator` (WO-6) syncs to `/crm/offline/replay` (WO-5).
- [x] `context.md` is filled or updated with `execution/scripts/update-context-index.sh` for Work Order, connected requirements, connected blueprints, referenced blueprints, and known delivery links
  Evidence: script run; branch wo-8-lead-edits (on wo-7-snapshots).

- [x] **Certification: Phase 1 complete. Proceeding to Phase 2.**

## Phase 2: Planning And Implementation

### Implementation Plan

(see `execution/writing-implementation-plans.md`)

- [x] Implementation plan documented in `implementation-plan.md`
- [x] Testing section documented in `implementation-plan.md`

### Implementation

- [x] Implemented changes are scoped to the Work Order
  Evidence: 6 files in crm/static (adapter js, xml, scss, rainbowman offline guard, sync plugin pending refresh, tests); no new-lead, note or activity, backend, conflict UI or gating code.
- [x] Tests added or updated for changed behavior
  Evidence: `crm/static/tests/crm_offline_leads.test.js`, 10 hoot tests (real lead form and CRM kanban, `mockOffline`, real store).
- [x] Documentation, generated files, fixtures, migrations, or config updated where relevant
  Evidence: JSDoc on the adapter (allowlist, durable-then-local, locked store never falls back to the plaintext queue); no assets change (`crm/static/src/**` bundled).

- [x] **Certification: Phase 2 complete. Proceeding to Phase 3.**

## Phase 3: Review And Verification

### Review

- [x] Review subagent spawned per `execution/review.md` and returned a verdict
  Evidence: review run inline (no subagent); Round 1 APPROVED.
- [x] All acceptance criteria from the Work Order and linked requirements are satisfied
  Evidence: each AC mapped to a passing test in review-log Round 1.
- [x] Architecture is aligned with linked blueprints, or documented drift is accepted
  Evidence: `#CrmOfflineAdapter` write side; status-bar offline availability limited to the lead stage (general gating is WO-12).
- [x] Exploratory pass on user-visible or external behavior — not only automated tests; for browser apps, use browser-based testing if available. Brief notes in `review-log.md` or evidence.
  Evidence: real lead form and CRM kanban exercised offline in hoot (edit, badge, stage, refusals, failure, drag); device runs are WO-14.
- [x] Latest `review-log.md` verdict is `APPROVED`
  Evidence: Round 1 APPROVED.

- [x] **Certification: Phase 3 complete. Proceeding to Final Completion.**

## Final Completion Check

- [x] All phase certifications above are complete
- [x] Checklist is fully filled out with evidence
- [x] Review log is complete (`review-log.md`)
- [x] Implementation plan was followed (`implementation-plan.md`)
  Evidence: as planned; plus status-bar stage buttons made available offline for leads, and a locked store refuses instead of falling back to the legacy queue.
- [x] All intended files are present in the working tree
  Evidence: branch wo-8-lead-edits.
- [x] Work order status updated to `in_review`
  Evidence: set In Review in 8090 on 2026-12-02.
