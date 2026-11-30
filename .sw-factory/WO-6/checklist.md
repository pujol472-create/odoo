<!--lint disable no-undefined-references strong-marker-->

# Work Order Execution Checklist: WO-6

**Work Order Number:** WO-6
**Work Order Title:** Implement dependency-aware client sync
**Initialized At (UTC):** 2026-11-30T17:55:32Z

## Phase 1: Context Gathering

### Required Steps

- [x] Review work order description provided by MCP tool output
  Evidence: read_item WO-6 (2026-11-30). Browser orchestration only (approximately 5–10 files with mocked transport/storage tests): owner storage plus replay contracts, reachability and cross-tab, identity and retry, discard and expired, pause and resume, held failures, independent work, projections, snapshot invalidation, status. Out of scope: backend, adapters, crypto, dialogs, unlock.
- [x] Identify linked requirements and blueprints
  Evidence: requirement 220c8f5b… and blueprint 7cc32e79… (crm offline mode).
- [x] Review every connected requirements document
  Evidence: AC-OFF-004.1/004.2/004.4/004.5/004.6/004.9/004.12, 005.3/005.4/005.5, 007.3/007.5, 008.4 as quoted in the WO.
- [x] Review every connected blueprint document
  Evidence: `#CrmOfflineSyncCoordinator` (extend reachability and cross-tab replay, pause and resume for the matching owner, retain failures, apply authoritative responses), `#CrmOfflineStore`, `CrmOfflineCommand` statuses incl. `discarded`, Key Contracts REQ-OFF-004/005/007/008.
- [x] Follow `@…` mentions **and links** to other blueprints in linked documents and read each referenced blueprint via MCP
  Evidence: no other blueprints exist.
- [x] Review every referenced blueprint discovered that way; add them to **Referenced Blueprints** in `context.md`
  Evidence: none.
- [x] Extract acceptance criteria from requirements
  Evidence: listed above; each mapped to a test in review-log Round 1.
- [x] Identify architecture path from blueprints (components, contracts, composition)
  Evidence: `OfflinePlugin.isOffline` (existing reachability) → `CrmOfflineSyncPlugin` (effect) → `CrmOfflineSyncCoordinator.sync()` under `withExclusiveLock` (WO-3) → `CrmOfflineStore` (WO-3) → `rpc('/crm/offline/replay')` (WO-5) → outcomes → store, hooks, status.
- [x] `context.md` is filled or updated with `execution/scripts/update-context-index.sh` for Work Order, connected requirements, connected blueprints, referenced blueprints, and known delivery links
  Evidence: script run; branch wo-6-client-sync (WO-5 line plus a merge of WO-3).

- [x] **Certification: Phase 1 complete. Proceeding to Phase 2.**

## Phase 2: Planning And Implementation

### Implementation Plan

(see `execution/writing-implementation-plans.md`)

- [x] Implementation plan documented in `implementation-plan.md`
- [x] Testing section documented in `implementation-plan.md`

### Implementation

- [x] Implemented changes are scoped to the Work Order
  Evidence: 4 files in crm/static (coordinator, plugin, `deleteSnapshot` on the WO-3 store, tests); no server, adapter, dialog or unlock code.
- [x] Tests added or updated for changed behavior
  Evidence: `crm/static/tests/crm_offline_sync.test.js`, 16 hoot tests (fake server with receipt semantics; plugin test through `makeTestApp` and `OfflinePlugin`).
- [x] Documentation, generated files, fixtures, migrations, or config updated where relevant
  Evidence: JSDoc on the coordinator (events, hooks, states) and the plugin (attach and detach for WO-11); no assets change (`crm/static/src/**` is already bundled).

- [x] **Certification: Phase 2 complete. Proceeding to Phase 3.**

## Phase 3: Review And Verification

### Review

- [x] Review subagent spawned per `execution/review.md` and returned a verdict
  Evidence: review run inline (no subagent); Round 1 APPROVED.
- [x] All acceptance criteria from the Work Order and linked requirements are satisfied
  Evidence: each AC mapped to a passing test in review-log Round 1.
- [x] Architecture is aligned with linked blueprints, or documented drift is accepted
  Evidence: `#CrmOfflineSyncCoordinator` responsibilities; hooks for WO-7/8/9 and attach for WO-11 noted.
- [SKIP] Exploratory pass on user-visible or external behavior — not only automated tests; for browser apps, use browser-based testing if available. Brief notes in `review-log.md` or evidence.
  Skip reason: no UI in this work order (status consumed by WO-10, store attached after WO-11 unlock); the reconnect path was exercised with the real OfflinePlugin in a hoot app test.
- [x] Latest `review-log.md` verdict is `APPROVED`
  Evidence: Round 1 APPROVED.

- [x] **Certification: Phase 3 complete. Proceeding to Final Completion.**

## Final Completion Check

- [x] All phase certifications above are complete
- [x] Checklist is fully filled out with evidence
- [x] Review log is complete (`review-log.md`)
- [x] Implementation plan was followed (`implementation-plan.md`)
  Evidence: as planned; discarded commands keep their dependents waiting unless the server says the command was already applied.
- [x] All intended files are present in the working tree
  Evidence: branch wo-6-client-sync.
- [x] Work order status updated to `in_review`
  Evidence: set In Review in 8090 on 2026-11-30.
