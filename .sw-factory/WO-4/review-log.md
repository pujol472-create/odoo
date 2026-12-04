<!--lint disable strong-marker-->

# Review Log: WO-4

**Work Order:** WO-4 — Implement server command receipts
**Initialized At (UTC):** 2026-11-30T16:33:51Z

This file records review and verification rounds. Append new rounds; do not overwrite prior rounds.

---

## Round 1

**Reviewer:** run inline on 2026-11-30 by the implementing agent; no review subagent was spawned.
**Change set:** branch `wo-4-command-receipts`, built on `wo-15-offline-recovery-route` (WO-4 is blocked by WO-15). 5 files.
- **New:** `crm/models/crm_offline_receipt.py`, `crm/tests/test_crm_offline_receipt.py`.
- **Modified:** `crm/models/__init__.py`, `crm/tests/__init__.py`, `crm/security/ir.access.csv`.

### Requirements Alignment

**Blocking:** none.

**Evidence:**
- **AC-OFF-004.4 and 004.9 (exactly once; a resubmission gets the original result):**
  - a receipt is written in the same transaction as the effect;
  - a retry returns the stored outcome with `replayed`;
  - concurrent submissions of one command execute once (real transactions).
- **AC-OFF-004.10 (kept at least 30 days after the command and every earlier one are processed):**
  - only receipts at or below the floor are compacted, and only after the retention period (default 30, `crm.offline_receipt_retention_days`);
  - receipts above the floor are never compacted (tested).
- **AC-OFF-004.11 (an expired change is not applied again):** at or below the floor with no receipt, the reply is `expired` and the command is never executed. The randomized schedules check that `expired` only ever concerns commands that were already final.
- **AC-OFF-007.5 (no replay by another user):** a queue is found only through the session user's own enrollment, so another user, an unknown key or a revoked key is `denied` and never executed.

### Blueprint Alignment

**Blocking:** none.

**Evidence:**
- **`CrmOfflineReceipt`:**
  - queue (user plus enrollment), sequence, command id, fingerprint, outcome and record ids;
  - unique per queue;
  - no field values stored;
  - non-final outcomes store nothing;
  - the floor only grows;
  - discards are receipts that are never executed;
  - queues of revoked enrollments are deleted.
- **ADR-006, one command per transaction:**
  - business failures get a full rollback (post-commit callbacks dropped, tested), then the failure receipt is written in a new transaction;
  - no savepoints;
  - transient errors (`LockError`, `AccessDenied`, concurrency) propagate without a receipt.

**Advisory:**
- **Single-command contract for WO-5:** `_run` performs a full rollback on failure, so it must be the only work of its transaction (one command per request, or commit between commands). This is stated in the docstring.
- **Fingerprint:** covers `operation`, `target`, `payload`, `baseline`, `dependencies` and `companies`, the content WO-3 freezes. WO-5 computes it from the received command, and WO-3's client must not change those fields between retries (it can't: they are frozen).

### Architecture And Conventions

**Blocking:** none.

**Advisory:**
- **Placement:** `crm`, next to the CRM offline feature. It uses WO-15's enrollment model from `web`.
- **Raw SQL** for the locking statements (`INSERT … ON CONFLICT`, `UPDATE … RETURNING`, `SELECT … FOR SHARE`), with the relevant fields flushed first. Found in review: the first version read the enrollment without a flush, and a revocation earlier in the same transaction was missed (a test caught it).
- **Access:** system read only; all writes go through the service in sudo.
- **ruff:** clean.

### Tests And Build

**Commands run:**
- `odoo-bin -d wo4_test -u crm --test-enable --test-tags '/crm:TestCrmOfflineReceipt,/crm:TestCrmOfflineReceiptTransactions'` gives **19/19**.
  - 14 unit tests: applied and replayed; mismatches; non-final; final failures; transient errors; discard; compaction and expired; retention parameter; enrollment and owner checks; per-enrollment queues; no field values; fingerprint; invalid sequences; 150 randomized schedules.
  - 5 real-transaction tests: a failure rolls back everything (business row, post-commit callback); effect and receipt commit together; concurrent submissions of one command (lock wait, serialization failure, replayed); concurrent commands of one queue (floor 2); revocation racing a command.
  - Nothing is left in the database afterwards.
- **Full `/crm` suite:** 156/156. It ran before the final share-lock change, which is local to `_acquire` and covered by the 19 tests.

**Blocking:** none.

### User-Facing Verification

**Skipped:** yes. This is a server persistence layer with no route or UI; WO-5 adds the HTTP replay.

### Security, Privacy, And Data Safety

**Skipped:** no.

**Blocking:** none.

**Advisory:**
- **Receipts and replies:** receipts hold only outcome and record ids, so a replayed reply can't disclose data after a permission change. WO-5 must read current data under current access.
- **Ownership** comes only from the session user's enrollment, and revocation is honoured under concurrency (share lock).
- **Retention:** a client offline for longer than the retention window may get `expired` for a command whose result it never saw. This is the known residual from WO-2.

**Found during WO-4, fixed in WO-15:** the `mail` alert hook failed for an enrollment without a device label. It was fixed on the WO-15 branch (`8391fe2`, WO-15 review Round 2) and this branch includes the fix.

### Round 1 Verdict

- Total blocking: 0
- Total advisory: 5
- Files reviewed: 5
- **Verdict:** APPROVED

---

<!-- Subsequent rounds: copy the structure above and increment the round number. -->
