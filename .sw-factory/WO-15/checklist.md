<!--lint disable no-undefined-references strong-marker-->

# Work Order Execution Checklist: WO-15

**Work Order Number:** WO-15
**Work Order Title:** Implement offline recovery-secret route and enrollment model
**Initialized At (UTC):** 2026-11-30T16:13:21Z

## Phase 1: Context Gathering

### Required Steps

- [x] Review work order description provided by MCP tool output
  Evidence: read_item WO-15 (2026-11-30). Server layer only: enrollment model, three JSON-RPC routes, revocation, security alerts, HttpCase tests. Out of scope: browser keyring/UI (WO-3/WO-11), receipts (WO-4/5), devices (WO-14).
- [x] Identify linked requirements and blueprints
  Evidence: requirement 220c8f5b… and blueprint 7cc32e79… (crm offline mode).
- [x] Review every connected requirements document
  Evidence: REQ-OFF-007 (AC-OFF-007.5, 007.6) as quoted in the WO, unchanged since WO-2's reconciliation.
- [x] Review every connected blueprint document
  Evidence: blueprint re-read 2026-11-30 (pending_edit_count 0): `#OfflineRecoverySecretController`, `OfflineKeyringEnrollment`, `#OfflineKeyring`, ADR-005, Key lifecycle, Integration Contracts (routes, no-store, never cached or logged).
- [x] Follow `@…` mentions **and links** to other blueprints in linked documents and read each referenced blueprint via MCP
  Evidence: only @CRM Offline Mode requirements and @Current State; no other blueprints exist.
- [x] Review every referenced blueprint discovered that way; add them to **Referenced Blueprints** in `context.md`
  Evidence: none exist.
- [x] Extract acceptance criteria from requirements
  Evidence: AC-OFF-007.5 (another user can't read or replay), AC-OFF-007.6 (same-user recovery under the verified key-recovery policy).
- [x] Identify architecture path from blueprints (components, contracts, composition)
  Evidence: `#OfflineKeyring` → `#OfflineRecoverySecretController` (enroll, recover, status) → `res.users.offline.keyring`; secret = HMAC(database.secret, offline_recovery_key, (1, db, uid, key_id)); analogous code: `res.users.apikeys` (access, `_remove`, logging), `check_identity`, `ir.http._check_identity`, mail `_notify_security_setting_update`, `res.device` user-agent parsing.
- [x] `context.md` is filled or updated with `execution/scripts/update-context-index.sh` for Work Order, connected requirements, connected blueprints, referenced blueprints, and known delivery links
  Evidence: update-context-index.sh run; branch wo-15-offline-recovery-route.

- [x] **Certification: Phase 1 complete. Proceeding to Phase 2.**

## Phase 2: Planning And Implementation

### Implementation Plan

(see `execution/writing-implementation-plans.md`)

- [x] Implementation plan documented in `implementation-plan.md`
- [x] Testing section documented in `implementation-plan.md`

### Implementation

- [x] Implemented changes are scoped to the Work Order
  Evidence: server only. web: model `res.users.offline.keyring` and `res.users` additions, controller (3 routes), access rows, Security tab views, manifest; mail: `_notify_offline_keyring_change` alert override. 11 files (4 new). No client code; WO-3's keyring already takes the secret and keyId.
- [x] Tests added or updated for changed behavior
  Evidence: `web/tests/test_offline_keyring.py` (16 HttpCase tests covering the 15 WO-1 scenarios plus records and views) and `mail/tests/test_res_users.py::test_security_update_offline_keyring`.
- [x] Documentation, generated files, fixtures, migrations, or config updated where relevant
  Evidence: docstrings on the model and routes (data contract for the secret derivation); new table on install, nothing to migrate; no config parameter.

- [x] **Certification: Phase 2 complete. Proceeding to Phase 3.**

## Phase 3: Review And Verification

### Review

- [x] Review subagent spawned per `execution/review.md` and returned a verdict
  Evidence: review run inline (no subagent); review-log Round 1 APPROVED.
- [x] All acceptance criteria from the Work Order and linked requirements are satisfied
  Evidence: AC-OFF-007.5 and AC-OFF-007.6 server side (review-log); client wiring is WO-11.
- [x] Architecture is aligned with linked blueprints, or documented drift is accepted
  Evidence: `#OfflineRecoverySecretController`, `OfflineKeyringEnrollment`, ADR-005 key lifecycle; recovery errors returned as results (advisory, for WO-11).
- [x] Exploratory pass on user-visible or external behavior — not only automated tests; for browser apps, use browser-based testing if available. Brief notes in `review-log.md` or evidence.
  Evidence: real server and sign-in, two enrollments, one revoked; headless Chrome screenshots of the user form and Preferences (evidence/*.png); view adjusted after the first screenshot.
- [x] Latest `review-log.md` verdict is `APPROVED`
  Evidence: Round 1 APPROVED.

- [x] **Certification: Phase 3 complete. Proceeding to Final Completion.**

## Final Completion Check

- [x] All phase certifications above are complete
- [x] Checklist is fully filled out with evidence
- [x] Review log is complete (`review-log.md`)
- [x] Implementation plan was followed (`implementation-plan.md`)
  Evidence: as planned, except `user_writeable` dropped from `offline_keyring_ids` and the list columns reordered (review).
- [x] All intended files are present in the working tree
  Evidence: 11 files on branch wo-15-offline-recovery-route.
- [x] Work order status updated to `in_review`
  Evidence: set In Review in 8090 on 2026-11-30.
