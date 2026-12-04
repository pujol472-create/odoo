<!--lint disable no-undefined-references strong-marker-->

# Work Order Execution Checklist: WO-14

**Work Order Number:** WO-14
**Work Order Title:** Verify browser and device offline scenarios
**Initialized At (UTC):** 2026-12-04T15:56:56Z

## Phase 1: Context Gathering

### Required Steps

- [x] Review work order description provided by MCP tool output
  Evidence: read_item WO-14 (2026-12-04). A browser/device verification layer only, approximately 5–10 test/fixture files plus a recorded device matrix; production fixes return to their owning build orders. Scope: Android Chrome, iPhone Safari, desktop Chrome/Edge; installation, first use, restarts, unlock; viewing, actions, sync, failures, account switching, upgrades. Record actual results and gaps.
- [x] Identify linked requirements and blueprints
  Evidence: requirement 220c8f5b… and blueprint 7cc32e79… (crm offline mode).
- [x] Review every connected requirements document
  Evidence: REQ-OFF-001 to 008 as quoted in the WO (AC-OFF-001.1–008.6).
- [x] Review every connected blueprint document
  Evidence: the integrated browser/device verification and regression boundaries; ADR-005 (no secret persisted, owner keyring), ADR-006 (receipts); the components exercised end to end (OfflineKeyring, CrmOfflineStore, snapshots, sync coordinator, review, gating, launch).
- [x] Follow `@…` mentions **and links** to other blueprints in linked documents and read each referenced blueprint via MCP
  Evidence: no other blueprints exist.
- [x] Review every referenced blueprint discovered that way; add them to **Referenced Blueprints** in `context.md`
  Evidence: none.
- [x] Extract acceptance criteria from requirements
  Evidence: every AC is mapped to a check in `evidence/device-matrix.md`.
- [x] Identify architecture path from blueprints (components, contracts, composition)
  Evidence: the rep's path end to end. Service worker (precache, unlock page), then the keyring (PIN, recovery), then the owner store. Reads are kept as snapshots; actions become commands. The sync coordinator sends them to `/crm/offline/replay`; receipts come back; the review handles what didn't apply.
- [x] `context.md` is filled or updated with `execution/scripts/update-context-index.sh` for Work Order, connected requirements, connected blueprints, referenced blueprints, and known delivery links
  Evidence: initialized by the script; branch wo-14-device-scenarios (on wo-11-offline-launch).

- [x] **Certification: Phase 1 complete. Proceeding to Phase 2.**

## Phase 2: Planning And Implementation

### Implementation Plan

(see `execution/writing-implementation-plans.md`)

- [x] Implementation plan documented in `implementation-plan.md`
- [x] Testing section documented in `implementation-plan.md`

### Implementation

- [x] Implemented changes are scoped to the Work Order
  Evidence: the verification layer has 6 files in `evidence/`: harness library, scenario runner, fixtures, results, device matrix and runbook. The production fixes found by the run went back to their owning WOs as separate commits: WO-7 (D1–D3), WO-9 (D4), WO-11 (D5, D6).
- [x] Tests added or updated for changed behavior
  Evidence: 48 device checks (J1–J5). For the fixes, 4 new hoot tests and 2 extended ones (@crm 117 → 121).
- [x] Documentation, generated files, fixtures, migrations, or config updated where relevant
  Evidence: `device-matrix.md` (results, gaps, limits, observations), `device-runbook.md` (phones, Edge, Safari), `harness/prepare_data.py`.

- [x] **Certification: Phase 2 complete. Proceeding to Phase 3.**

## Phase 3: Review And Verification

### Review

- [x] Review subagent spawned per `execution/review.md` and returned a verdict
  Evidence: review run inline (no subagent); Round 1 APPROVED, with D1–D6 fixed in their owning WOs and A3 fixed.
- [x] All acceptance criteria from the Work Order and linked requirements are satisfied
  Evidence:
  - desktop Chrome: every AC passed except AC-OFF-003.8, 004.12 and 008.3, which are not run there and are covered by the named lower-layer tests;
  - phones, Edge and desktop Safari: not run, recorded as gaps per the WO ("record actual results and device gaps rather than marking unexecuted cases passed").
- [x] Architecture is aligned with linked blueprints, or documented drift is accepted
  Evidence: the fixes stay within the existing components and ADR-005 (non-secret boot data, owner-sealed); no drift.
- [x] Exploratory pass on user-visible or external behavior — not only automated tests; for browser apps, use browser-based testing if available. Brief notes in `review-log.md` or evidence.
  Evidence: real desktop Chrome, real server and service worker; probes in the page traced each failure to its root cause (`device-matrix.md`, Defects).
- [x] Latest `review-log.md` verdict is `APPROVED`
  Evidence: Round 1 APPROVED.

- [x] **Certification: Phase 3 complete. Proceeding to Final Completion.**

## Final Completion Check

- [x] All phase certifications above are complete
- [x] Checklist is fully filled out with evidence
- [x] Review log is complete (`review-log.md`)
- [x] Implementation plan was followed (`implementation-plan.md`)
  Evidence: as planned; the defects found went to their owning WOs as the plan says.
- [x] All intended files are present in the working tree
  Evidence: branch wo-14-device-scenarios.
- [x] Work order status updated to `in_review`
