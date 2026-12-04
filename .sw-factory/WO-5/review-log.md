<!--lint disable strong-marker-->

# Review Log: WO-5

**Work Order:** WO-5 — Implement authorized replay and conflict checks
**Initialized At (UTC):** 2026-11-30T16:50:09Z

This file records review and verification rounds. Append new rounds; do not overwrite prior rounds.

---

## Round 1

**Reviewer:** run inline on 2026-11-30 by the implementing agent; no review subagent was spawned.
**Change set:** branch `wo-5-authorized-replay`, built on `wo-4-command-receipts` (WO-4 and WO-15 Completed). 8 files.
- **New:** `crm/controllers/offline.py`, `crm/models/crm_offline_replay.py`, `crm/tests/test_crm_offline_replay.py`.
- **Modified:** `crm/controllers/__init__.py`, `crm/models/__init__.py`, `crm/tests/__init__.py`, `crm/models/crm_offline_receipt.py` (reply details and failure message), `crm/tests/test_crm_offline_receipt.py`.
- **Plus** a one-line fix in `mail/models/res_users.py` (WO-15's alert label, now translated through `env._`; it logged a warning).

### Requirements Alignment

**Blocking:** none.

**Evidence** (tests in `test_crm_offline_replay.py`):
- **AC-OFF-003.6 (server validation):** the existing methods run under the user's rights. Cached activity types and assignees are revalidated (archived type, portal assignee, missing type → `invalid`).
- **AC-OFF-003.7 (rejected change kept for review):** `invalid`, `denied` and `missing` are final receipts with a `message`. The client keeps the command (WO-6), and a retry returns the same outcome.
- **AC-OFF-004.3 (same server result as online):**
  - `web_save`, the chatter's posting rule plus `message_post` (note subtype, author, mentions), `activity_schedule(automated=False)` and `action_feedback`;
  - tracking happens;
  - write automations run (tested with `base_automation`).
- **AC-OFF-004.4 and 004.9 (exactly once):** WO-4 receipts. Resending a lead edit, a note or a completion returns `replayed` and adds no second tracking or message.
- **AC-OFF-004.7:** an "On UI change" automation does not run (tested).
- **AC-OFF-004.8 (online delivery guarantees for external effects):** effects go through the same methods; a failure's post-commit effects are dropped by the full rollback (WO-4).
- **AC-OFF-007.1 and 007.5:**
  - `server_values` are read under current access only;
  - another user's session can't use this queue (`denied`);
  - an owner mismatch gives `auth_required`;
  - mentions are limited to readable contacts.
- **AC-OFF-008.1, 008.3 and 008.5:**
  - a conflicting field is held and not written, while nonconflicting fields are applied;
  - an equal value is not a conflict;
  - html is compared as text.

### Blueprint Alignment

**Blocking:** none.

**Evidence:**
- **`#CrmOfflineReplayController`:** allowlisted operations only, with no model or method dispatch. Execution context is built on the server (language, time zone, the command's companies ∩ the user's).
- **The `outcome` vocabulary:** `applied`, `conflict`, `invalid`, `denied`, `missing`, `dependency_blocked`, `auth_required`, plus `expired` and `mismatch` from WO-4.
- **Dependencies and local activity references:** resolved through prior `applied` receipts. A pending or failed dependency gives `dependency_blocked` (non-final, no receipt), with each blocker's state.
- **One command per request** (ADR-006).

**Advisory:**
- **Client context is rejected, not ignored.** In Odoo 20 the JSON-RPC dispatcher passes `context` to the route as a normal parameter, and the routes accept only `command`. WO-6 must call `rpc('/crm/offline/replay', {command})` without a context.
- **Partial apply needs no coupling check.** The six allowlisted lead fields have no coupling invariant, so applying the nonconflicting subset is safe. Adding a coupled field later requires grouping (documented in code).
- **Endpoints chosen:** `/crm/offline/replay` and `/crm/offline/discard` (the blueprint left the endpoint to implementation).

### Architecture And Conventions

**Blocking:** none.

**Advisory:**
- **Placement:** an AbstractModel holds the logic and the controller does only shape checks, matching Odoo's controller and model split.
- **Mirrored, not called:** the chatter's posting rule (`_mail_get_operation_for_mail_message_operation('create')` plus `_get_thread_with_access`) is mirrored rather than calling the controller.
- **Found and fixed in review:** a `dependencies` sent as a string would have been split into characters. It is now `invalid` (tested).
- **ruff:** clean.

### Tests And Build

**Commands run:**
- `odoo-bin -d wo5_test -u crm --test-enable --test-tags '/crm:TestCrmOfflineReplay,/crm:TestCrmOfflineReceipt,/crm:TestCrmOfflineReceiptTransactions'` gives **35/35** (16 replay, 19 receipt).
- **Regression:** `/crm` plus `/mail:TestNotifySecurityUpdate` plus `/web:TestOfflineKeyring` on a database with `base_automation`: **196/196**.

**Blocking:** none.

### User-Facing Verification

**Skipped:** no (there is no UI, but the external behaviour was exercised).

**Evidence** (`evidence/real-server-smoke.txt`), on a real server:
1. real sign-in, then WO-15 enroll;
2. lead edit `applied` with server values;
3. resend: `replayed`;
4. note `applied`;
5. the enrollment revoked, then the next command `denied` (`revoked_enrollment`), with the lead unchanged.

### Security, Privacy, And Data Safety

**Skipped:** no.

**Blocking:** none.

**Advisory:**
- **No arbitrary dispatch:** model, method and fields are fixed per operation.
- **The owner comes from the session**, and the enrollment is share-locked (WO-4).
- **Failure messages:** access and missing failures return generic text that never names unreadable records (tested: the colleague's lead name is absent).
- **Mentions** are limited to contacts the author can read.
- **Notes are posted in sudo** after the chatter's write check, exactly as online. Activities may be assigned to users without access to the lead, as online (WO-2 finding).

### Round 1 Verdict

- Total blocking: 0
- Total advisory: 7
- Files reviewed: 8 (+1 one-line fix)
- **Verdict:** APPROVED

---

<!-- Subsequent rounds: copy the structure above and increment the round number. -->
