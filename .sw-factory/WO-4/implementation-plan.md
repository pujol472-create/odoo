<!--lint disable strong-marker-->

# Implementation Plan: WO-4

**Work Order:** WO-4 — Implement server command receipts
**Sources:**
- WO-4 description;
- blueprint `crm offline mode` (`CrmOfflineReceipt`, `CrmOfflineCommand`, `#CrmOfflineReplayController` transaction rule, ADR-004, ADR-006, Integration Contracts);
- WO-2 findings §3–5 and the retention prototype (`.sw-factory/WO-2/evidence/.../test_receipt_retention.py`);
- WO-15: the enrollment model `res.users.offline.keyring`. WO-4 is blocked by WO-15 and built on its branch.

## Scope

Server persistence only, in `crm`. There is no HTTP route, no CRM business handler, no client code, and no exactly-once claim for external delivery. WO-5 calls this layer from the replay controller.

## Design

**Models** (`crm/models/crm_offline_receipt.py`):
- **`crm.offline.queue`:** one per (user, enrollment).
  - Fields: `user_id`, `enrollment_id` (both cascade), `floor`, `last_command_date`.
  - Constraint: unique `enrollment_id`.
- **`crm.offline.receipt`** (`CrmOfflineReceipt`):
  - Fields: `queue_id`, `sequence`, `command_id`, `fingerprint`, `outcome`, `record_ids` (Json), `create_date`.
  - Constraints: unique (queue, sequence) and (queue, command_id).
  - It stores no field values.
- **Access:** neither model is exposed to users. System administrators get read access for support. All writes go through the service methods, in sudo.

**Service on `crm.offline.queue`** (the owner is always `env.user`):
- **`_fingerprint(command)`:** SHA-256 of canonical JSON over `operation`, `target`, `payload`, `baseline`, `dependencies` and `companies`. These are the fields WO-3 freezes; command id and sequence are the keys.
- **`_acquire(key_id, sequence, command_id, fingerprint)`:**
  1. Resolve the user's active enrollment. If it is revoked or unknown, return `denied` (`reason`). No receipt is written, and the queue can be deleted.
  2. Get or create the queue and lock it (`INSERT … ON CONFLICT DO NOTHING`, then `SELECT … FOR UPDATE`).
  3. Touch the queue row. A concurrent submission to the same queue then waits, and once the first commits it gets a serialization failure, which Odoo's `retrying()` re-runs.
  4. Classify the command. Any receipt matching the sequence or the command id: if sequence, id and fingerprint all match, return the stored outcome with `replayed: True` and the record ids only; otherwise `mismatch`. Sequence at or below the floor with no receipt: `expired`. Otherwise `None`, meaning execute now.
- **`_store(...)`:** write a final receipt in the current transaction and advance the floor over contiguous receipts.
- **`_run(key_id, sequence, command_id, fingerprint, mutation)`** (the atomic integration contract, ADR-006):
  1. Call `_acquire`; if it returns a reply, return that.
  2. Run `mutation()` in this transaction. It returns `(outcome, record_ids)`.
  3. A final outcome gets its receipt in the same transaction; a non-final outcome stores nothing.
  4. If the mutation raises a business failure (`ValidationError` or `UserError` → `invalid`, `AccessError` → `denied`, `MissingError` → `missing`):
     - **full rollback** with `cr.rollback()`, which also drops post-commit callbacks such as webhooks and mail sends;
     - then, in a fresh transaction, `_acquire` again (a concurrent attempt may have finished meanwhile) and store the failure receipt.
  5. Never a savepoint. Other exceptions (concurrency, bugs) propagate: there is no receipt and the command stays retryable.
- **`_discard(...)`:** a final `discarded` receipt without execution, so the floor can pass a dropped command.
- **`_gc_receipts()`** (`@api.autovacuum`):
  - deletes receipts at or below their queue's floor once they are older than `crm.offline_receipt_retention_days` (default 30; configurable);
  - never deletes receipts above the floor;
  - deletes the queues (and their receipts) of revoked enrollments.

## Files

1. `addons/crm/models/crm_offline_receipt.py` (new).
2. `addons/crm/models/__init__.py`.
3. `addons/crm/security/ir.access.csv`: system read on both models.
4. `addons/crm/tests/test_crm_offline_receipt.py` (new).
5. `addons/crm/tests/__init__.py`.

## Tests

A fake business mutation creates a uniquely named `res.partner` and may register a post-commit callback.

**Unit tests** (`TransactionCase`, test cursor):
- applied once; a retry gets the stored outcome and isn't executed;
- mismatch when the payload, command id or sequence is altered;
- non-final outcomes store nothing and can be retried;
- discard lets the floor pass a gap;
- expired at or below the floor after compaction; receipts above the floor are kept;
- revoked or unknown enrollments are denied, and so is another user's key (AC-OFF-007.5);
- stored replies carry no field values;
- the autovacuum honours the retention parameter and deletes the queues of revoked enrollments;
- randomized schedules (port of the WO-2 prototype, run against the models): no double execution, and `expired` only for commands that reached a final outcome.

**Real committed transactions** (cleaned up afterwards):
- **Failure:** full rollback, so the partner is not committed, the post-commit callback never runs, and an `invalid` receipt is committed.
- **Two concurrent submissions of one command:** one execution. The second waits on the queue lock, then gets a serialization failure, then on retry gets the stored outcome.
- **Concurrent different commands on one queue:** serialized, and the floor is correct.

## Steps

1. Models and access.
2. Service methods.
3. Tests, run, fix.
4. Review, records, handoff.

## As landed

The plan was followed, plus three changes found in review:
- `_acquire` share-locks the enrollment, after flushing, so a concurrent revocation is honoured;
- `LockError` and `AccessDenied` stay retryable instead of becoming `invalid`;
- the single-command contract is stated in the `_run` docstring.
