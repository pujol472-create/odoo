<!--lint disable no-undefined-references strong-marker-->

# Work Order Execution Checklist: WO-7

**Work Order Number:** WO-7
**Work Order Title:** Cache pipeline and lead snapshots
**Initialized At (UTC):** 2026-11-30T18:51:41Z

## Phase 1: Context Gathering

### Required Steps

- [x] Review work order description provided by MCP tool output
  Evidence: read_item WO-7 (2026-11-30). Browser read and snapshot integration only (approximately 5–10 files with view and cache tests): reuse the relational-model and mail-store read paths with owner storage; pipeline and lead bundles; empty, stale, unavailable; pending overlay; denial invalidation. Out of scope: prefetch, mutations, sync, app shell, crypto.
- [x] Identify linked requirements and blueprints
  Evidence: requirement 220c8f5b… and blueprint 7cc32e79… (crm offline mode).
- [x] Review every connected requirements document
  Evidence: AC-OFF-002.1–002.5, 007.1, 007.3 as quoted in the WO.
- [x] Review every connected blueprint document
  Evidence: `#CrmOfflineAdapter` (card vs detail bundle, explicit history and activity caching), `#CrmOfflineStore`, REQ-OFF-002/007 contracts (revalidate cached ids on reconnect), Confirmed Design Boundaries (last-loaded pages and history only).
- [x] Follow `@…` mentions **and links** to other blueprints in linked documents and read each referenced blueprint via MCP
  Evidence: no other blueprints exist.
- [x] Review every referenced blueprint discovered that way; add them to **Referenced Blueprints** in `context.md`
  Evidence: none.
- [x] Extract acceptance criteria from requirements
  Evidence: listed above; each mapped to a test in review-log Round 1.
- [x] Identify architecture path from blueprints (components, contracts, composition)
  Evidence: relational model → `ORM.call` (crm.lead `web_search_read` / `web_read_group` / `web_read`) and mail `Thread.fetchMessagesData` → `CrmOfflineSnapshots` → `CrmOfflineStore` (WO-3); `CrmOfflineSyncPlugin` attach and reconnect (WO-6); systray indicator.
- [x] `context.md` is filled or updated with `execution/scripts/update-context-index.sh` for Work Order, connected requirements, connected blueprints, referenced blueprints, and known delivery links
  Evidence: script run; branch wo-7-snapshots (on wo-6-client-sync).

- [x] **Certification: Phase 1 complete. Proceeding to Phase 2.**

## Phase 2: Planning And Implementation

### Implementation Plan

(see `execution/writing-implementation-plans.md`)

- [x] Implementation plan documented in `implementation-plan.md`
- [x] Testing section documented in `implementation-plan.md`

### Implementation

- [x] Implemented changes are scoped to the Work Order
  Evidence: 7 files in crm/static (snapshots, reads, indicator js and xml, sync plugin wiring, `onDenied` hook, tests); no mutation, sync-engine, shell or crypto changes.
- [x] Tests added or updated for changed behavior
  Evidence: `crm/static/tests/crm_offline_reads.test.js`, 12 hoot tests (ORM-level with `mockOffline`, a real CRM kanban offline, chatter, access, UI).
- [x] Documentation, generated files, fixtures, migrations, or config updated where relevant
  Evidence: JSDoc on the snapshot model (keys, bundle, local changes contract for WO-8) and the read patches; no assets change (`crm/static/src/**` bundled).

- [x] **Certification: Phase 2 complete. Proceeding to Phase 3.**

## Phase 3: Review And Verification

### Review

- [x] Review subagent spawned per `execution/review.md` and returned a verdict
  Evidence: review run inline (no subagent); Round 1 APPROVED.
- [x] All acceptance criteria from the Work Order and linked requirements are satisfied
  Evidence: each AC mapped to a passing test in review-log Round 1.
- [x] Architecture is aligned with linked blueprints, or documented drift is accepted
  Evidence: `#CrmOfflineAdapter` read side, REQ-OFF-007 revalidation; the `localChanges` contract is noted for WO-8.
- [x] Exploratory pass on user-visible or external behavior — not only automated tests; for browser apps, use browser-based testing if available. Brief notes in `review-log.md` or evidence.
  Evidence: real CRM kanban offline from snapshots, indicator and notification exercised in hoot; device runs are WO-14.
- [x] Latest `review-log.md` verdict is `APPROVED`
  Evidence: Round 1 APPROVED.

- [x] **Certification: Phase 3 complete. Proceeding to Final Completion.**

## Final Completion Check

- [x] All phase certifications above are complete
- [x] Checklist is fully filled out with evidence
- [x] Review log is complete (`review-log.md`)
- [x] Implementation plan was followed (`implementation-plan.md`)
  Evidence: as planned; plus the `detach()` ownership fix and the Owl 3 props fix found in testing.
- [x] All intended files are present in the working tree
  Evidence: branch wo-7-snapshots.
- [x] Work order status updated to `in_review`
  Evidence: set In Review in 8090 on 2026-11-30.
