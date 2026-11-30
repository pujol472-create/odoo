<!--lint disable strong-marker-->

# Review Log: WO-15

**Work Order:** WO-15 — Implement offline recovery-secret route and enrollment model
**Initialized At (UTC):** 2026-11-30T16:13:21Z

This file records review and verification rounds. Append new rounds; do not overwrite prior rounds.

---

## Round 1

**Reviewer:** run inline on 2026-11-30 by the implementing agent; no review subagent was spawned.
**Change set** (branch `wo-15-offline-recovery-route` against `20.0`): 11 files.
- **New:** `web/models/res_users_offline_keyring.py`, `web/controllers/offline_keyring.py`, `web/views/res_users_views.xml`, `web/tests/test_offline_keyring.py`.
- **Modified:** `web/models/__init__.py`, `web/controllers/__init__.py`, `web/tests/__init__.py`, `web/security/ir.access.csv`, `web/__manifest__.py`, `mail/models/res_users.py`, `mail/tests/test_res_users.py`.

### Requirements Alignment

**Blocking:** none.

**Evidence:**
- **AC-OFF-007.5 (another user can't read or replay):**
  - the owner comes only from the session;
  - another user's key is `unknown` and gets no secret;
  - the secret is per user, per database and per key (all tested).
- **AC-OFF-007.6 (same-user recovery):**
  - `recover` returns the enrollment's secret to its owner after sign-in (tested);
  - the client side (WO-3 `OfflineKeyring.recover`) consumes `{secret}` as 64 hex characters.

### Blueprint Alignment

**Blocking:** none.

**Evidence:**
- **`OfflineKeyringEnrollment` fields and constraints:**
  - no secret is stored;
  - users read only their own rows, admins read all;
  - rows are created only by enrollment;
  - the 20-enrollment limit is enforced under a user-row lock.
- **Revocation:** needs an identity check, keeps the row, and logs the actor but never the secret.
- **Derivation:** HMAC(database.secret, `offline_recovery_key`, (1, db, uid, key_id)).
- **`#OfflineRecoverySecretController` routes:**
  - names, parameters and results as in the Integration Contracts;
  - `no-store`;
  - a 10-minute credential window (login or identity check);
  - a security alert on enroll and revoke.

**Advisory:**
- Recovery errors are returned as results (`{error: 'revoked' | 'unknown' | 'limit'}`), not as JSON-RPC errors, so the client can handle them without an error dialog. WO-11 must read `error`.

### Architecture And Conventions

**Blocking:** none.

**Advisory:**
- **Placement:** `web` (generic offline infrastructure), with `mail` overriding a no-op hook for the alert, because `web` doesn't depend on `mail`.
- **Patterns followed:**
  - `res.users.apikeys` for access and logging;
  - `check_identity` for the actions;
  - `res.device`'s user-agent parser for the device label;
  - Odoo's own Security-tab layout.
- **`user_writeable` dropped:** it was first set on `offline_keyring_ids` and removed during review. It only matters for writes, and a user doesn't need to write the field. A test now checks that a user can't un-revoke, delete or create rows through their own record.
- **Lint:** ruff is clean on the new files. The findings in `mail/models/res_users.py` and its test file (import order, trailing commas) are pre-existing: the same 15 appear without this change.

### Tests And Build

**Commands run:**
- `odoo-bin -d wo15_test -u web,mail --test-enable --test-tags '/web:TestOfflineKeyring,/mail:TestNotifySecurityUpdate,/mail:TestUserTours'` gives **22/22**. That is 16 keyring tests, 5 security-alert tests including the new one, and the own-profile tour (`evidence/tests-wo15-final.log`).
- **Regression:** `/web` Python tests, the mobile hoot suite and the `res_users`-tagged tests give 158 tests with 6 failures. All 6 are pre-existing or environmental (`evidence/regression-summary.txt`):
  - 3 report tests (PDF rendering) and 1 router subtest fail identically on unmodified 20.0;
  - the own-profile tour failed only because the copied database had no filestore, and passes after the copy;
  - the mobile suite's 2 hoot failures are among the 4 known UI failures, and this change touches no JS.
- **Concurrency:** revoke against recover is tested with real committed transactions:
  - while a revocation is in progress, recovery can't pass the row lock;
  - if the revocation commits after recovery's snapshot, recovery hits a serialization failure, which Odoo retries;
  - the retry sees `revoked`.

**Blocking:** none.

### User-Facing Verification

**Skipped:** no.

**Evidence:**
- Real server, real sign-in via `/web/session/authenticate`: enrolled two devices (Chrome desktop and iPhone Safari user agents) with no identity prompt, because sign-in counts as a fresh credential. One was then revoked.
- Headless Chrome screenshots of the Security tab: `evidence/wo15-user-form.png` (admin) and `evidence/wo15-preferences.png` (Preferences dialog). Both show the device, enrollment and revocation dates, a Revoke button on the active row, and "Revoke all offline access".
- Two adjustments made during this check:
  - the section heading now uses the same style as the neighbouring sections;
  - the Revoke button sits before the optional columns, so it is visible next to the chatter.

### Security, Privacy, And Data Safety

**Skipped:** no.

**Blocking:** none.

**Advisory:**
- **No leakage (tested):**
  - the secret is never logged, and neither is the full key id (only an 8-character prefix);
  - responses are `no-store`;
  - `status` returns no secrets;
  - bearer API keys, portal and public callers are rejected;
  - extra identity parameters give `BadRequest`.
- **Residual risks, as stated in ADR-005:**
  - administrators can derive any secret;
  - revocation is not a remote wipe;
  - a secret already delivered still opens its wrap;
  - rotating `database.secret` invalidates every wrap (tested).
- **Sign-in counts as a fresh credential.** The window is the approved 10 minutes; Odoo's `identity-check-last` behaviour itself is unchanged.

### Round 1 Verdict

- Total blocking: 0
- Total advisory: 6
- Files reviewed: 11
- **Verdict:** APPROVED

---

<!-- Subsequent rounds: copy the structure above and increment the round number. -->

## Round 2

**Reviewer:** run inline on 2026-11-30. WO-4's tests exercised this code from another module.
**Finding (blocking, fixed):** the `mail` alert hook built the device list with `", ".join(enrollments.mapped('name'))`. That raises `TypeError` for an enrollment without a device label. `_enroll` always sets a label, but rows created any other way, such as in WO-4's tests, have none. The hook now falls back to "Unknown device", and a test covers it.
**Tests:** `/mail:TestNotifySecurityUpdate` 5/5 on `wo15_test`.
**Verdict:** APPROVED
