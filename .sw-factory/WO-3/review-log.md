<!--lint disable strong-marker-->

# Review Log: WO-3

**Work Order:** WO-3 — Protect and migrate local CRM storage
**Initialized At (UTC):** 2026-11-25T19:56:32Z

This file records review and verification rounds. Append new rounds; do not overwrite prior rounds.

---

## Round 1

**Reviewer:** run inline by the implementing agent on 2026-11-25. No review subagent was spawned: this session only spawns agents at the user's explicit request.
**Change set** (branch `wo-3-protected-crm-storage` against `20.0`):
- **Modified:** `web/.../core/crypto.js`, `web/.../core/utils/indexed_db.js`, `web/static/tests/_framework/mock_indexed_db.hoot.js`.
- **New:** `web/.../core/offline/offline_keyring.js`, `offline_unlock_policy.js`, `protected_store.js`; `crm/static/src/offline/crm_offline_store.js`; tests `web/.../core/offline/offline_keyring.test.js`, `protected_store.test.js`, `crm/static/tests/crm_offline_store.test.js`.
- 10 files, against the WO's "approximately 5–10".
- `offline_unlock_webauthn.js` (passkey PRF) stays with WO-11 and is not part of this change.

### Requirements Alignment

**Blocking:** none.

**Evidence per acceptance criterion:**
- **AC-OFF-003.4 (pending changes survive close/restart):** commands are durable (strict durability) and survive reopening the store; tested on mock and real IndexedDB. A device restart is WO-14.
- **AC-OFF-003.8 (failed local save identified):** `LocalSaveError`, with `quotaExceeded`, and no sequence consumed (tested). The UI marking is WO-8/WO-9.
- **AC-OFF-007.2 / 007.5 (another user sees and replays nothing):** listing is owner-prefixed, and records are bound to owner, table and id by AES-GCM additional data. Another key gets `OperationError` (tested).
- **AC-OFF-007.4 (logout clears visible snapshots):** `logout()` clears replaceable tables and locks; a logout broadcast from another tab locks only that owner (tested).
- **AC-OFF-007.6 (same-user recovery):** after keyring logout, the same user's recovery secret reopens the commands, and the snapshots stay cleared (tested end to end with the real keyring and WebCrypto).

**Advisory:**
- The legacy `orm-to-sync` queue (WO-1 finding F3: plaintext, no owner, replayed under the next user) is unchanged. CRM operations move off it in WO-8/WO-9, and replay changes belong to WO-6.

### Blueprint Alignment

**Blocking:** none.

**Advisory:**
- Matches `#CrmOfflineStore` (owner-isolated, protected, durable acknowledgment, migrations rather than registry-hash deletion), `#OfflineKeyring` and `OfflineKeyringRecord` (ADR-005), `CrmOfflineCommand` (stable identity and payload are frozen; the sequence is per queue, i.e. per enrollment, ADR-006), and ADR-001 (extends `IndexedDB`/`Crypto`; no parallel queue).
- **Gap outside WO-3:** no work order owns `#OfflineRecoverySecretController` or the `res.users.offline.keyring` model. WO-3 takes the recovery secret as an input.

### Architecture And Conventions

**Blocking:** none.

**Advisory:**
- The shared-web changes are opt-in and backward compatible:
  - `Crypto` accepts a key or a hex secret, plus optional `additionalData`;
  - `IndexedDB` takes `{ strict, migrations }`;
  - the mock mirrors both.
- A first version of the mock made its version check `async`, which shifted microtask timing and broke `rpc_cache` "invalidate multiple tables". The version check is synchronous again; `rpc_cache` passes 27/27.
- Formatted with Prettier 2.8.8 using Odoo's eslint/prettier settings (4 spaces, 100 columns). The only remaining line over 100 characters is pre-existing upstream.
- The keyring keeps its own small IndexedDB code, because the attempt counter needs read-modify-write in one transaction.
- `withExclusiveLock` serializes within a tab (promise chain) and across tabs (Web Locks) without relying on the LockManager's return value.

### Tests And Build

**Commands run:**
- Focused: `odoo-bin ... -d wo3_test --test-enable --test-tags '/web:WebSuite.test_unit_desktop[@web/core/offline,@web/core/utils/indexed_db,@crm/crm_offline_store,@web/core/network,@web/core/l10n]'` gives 193/193:
  - keyring 9, protected_store 7, crm_offline_store 8, offline_plugin 14, offline_error 1, indexed_db 38, rpc_cache 27;
  - plus the network and l10n suites.
- Full: `[@web,@crm]` gives @web 6602 passed / 4 failed, @crm 34 passed. The same 4 UI/layout tests also fail on upstream code with the WO-3 shared-file changes stashed, so they are pre-existing in this environment (headless Chrome 156): code_editor undo, sortable scrolling, daterange width, barcode crop overlay.
- Real browser: the WO-1 Chrome harness (real Web Locks, BroadcastChannel, WebCrypto) re-run against the changed keyring gives 34/34.

**Blocking:** none.

**Advisory:**
- Hoot stubs `window.crypto` and `navigator.locks`.
  - The crypto-dependent tests use real WebCrypto from an unpatched same-origin iframe.
  - Cross-tab lock exclusion cannot be verified under hoot's lock stub; it is covered by the real-Chrome harness (concurrent attempts, cross-tab lock).
- No target-phone or Edge runs (WO-14, and the WO-1 device gate).

### User-Facing Verification

**Skipped:** yes. A storage layer with no UI; the CRM screens are not wired (WO-8/WO-9/WO-11).

### Security, Privacy, And Data Safety

**Skipped:** no.

**Blocking:** none.

**Advisory:**
- **At rest:** records hold only `{ iv, ciphertext }`. Record keys contain the owner (database, user id) and record ids, which are non-secret by design (ADR-005).
- **Reading another owner's data:** a key copied from another owner fails authentication.
- **Fail-closed listing:** `listCommands` rejects as a whole if a record can't be decrypted. WO-6 may want per-record handling.
- **Forensic limits:** a copied browser profile combined with a weak PIN is still subject to the WO-1 limits recorded in ADR-005.

### Round 1 Verdict

- Total blocking: 0
- Total advisory: 8
- Files reviewed: 10
- **Verdict:** APPROVED

---

## Round 2

**Reviewer:** a fresh review pass on 2026-11-30, requested by the assignee while WO-3 was In Review. It ran inline: no separate review delegate was spawned.
**Change set:** unchanged since Round 1, code commit `47dc690` on `wo-3-protected-crm-storage` against `20.0`, 10 files. The WO, requirements and blueprint were re-read from 8090; none had changed since 2026-11-25.
**Evidence:**
- `evidence/round2-review-probe.test.js`: a temporary hoot probe. It is not part of the change.
- `evidence/hoot-round2-focused-and-probe.log`: the test run.

### Requirements Alignment

**Blocking:**
- **R2-B1: logout can leave a visible snapshot behind** (AC-OFF-007.4; WO scope "clear visible snapshots on logout … handle cross-tab state"). Area: `crm_offline_store.js` `logout()`, `protected_store.js` `_clear()`.
  - `logout()` clears the replaceable tables first and only locks afterwards.
  - Snapshot writes are not serialized with logout, so a save in flight when logout starts, or issued while it is clearing, resolves and survives (probes 1a and 1b, real IndexedDB and WebCrypto). It is readable again after the same user recovers.
  - `_clear()` also deletes one key per strict transaction, opening a connection each time. An interrupted logout therefore leaves a partial set.
  - Another user still can't decrypt any of it, so this is not a cross-user leak.
  - Fix:
    1. Lock before clearing.
    2. Run logout and snapshot writes under the owner's exclusive lock.
    3. Clear each table for the owner in one transaction with a key range (`IDBKeyRange.bound(prefix, prefix + "￿")`).
    4. Add a race test.

**Advisory:**
- **R2-A1: not every failed save is a `LocalSaveError`** (AC-OFF-003.8).
  - A locked store rejects with `StoreLockedError`. A queue record that no longer decrypts rejects with `OperationError`, on every later `addCommand` (probe 4: the data key changed without `destroy()`).
  - The `addCommand` docstring promises `LocalSaveError`. Either wrap every failure as `LocalSaveError` (keeping the cause), or document both errors.
  - WO-11 must `destroy()` the CRM store whenever the keyring is replaced.

### Blueprint Alignment

**Blocking:**
- **R2-B2: the command sequence is not scoped to the enrollment.** The blueprint (`CrmOfflineCommand.sequence`, `CrmOfflineReceipt` floor, ADR-006) defines one queue per owner and `OfflineKeyringEnrollment`. Area: `crm_offline_store.js` (`QUEUE_ID`, `addCommand`, `destroy`).
  - **Within one enrollment, the sequence restarts after `destroy()`** (probe 2: back to 1 for `k1`). The server answers a reused sequence at or below its floor as `expired` and never executes it, so new offline work would be dropped silently.
  - **A new enrollment continues the old counter** (probe 3: `k2` starts at 3). The server's new queue would see a permanent gap at 1–2 that pins the floor, so its receipts are never compacted.
  - **A command with no enrollment is accepted** (default `enrollmentKeyId = null`, probe 3). The server rejects unknown enrollments.
  - Fix:
    - key the counter by enrollment key id;
    - keep it through `destroy()` for as long as that enrollment is active;
    - require an enrollment id in `addCommand`.

**Advisory:**
- **R2-A2: frozen fields.**
  - `enrollment_key_id`, `companies` and `dependencies` can still change through `updateCommand`, although they are sent with the command and covered by the server fingerprint.
  - `target` is frozen, while the blueprint has local activity references resolved before dependent commands. That resolution must therefore happen at send time (WO-6).
- **R2-A3:** the `discarded` status is not in the blueprint's `CrmOfflineCommand` status list. It matches the receipt outcome and ADR-006, so add it to the blueprint.

### Architecture And Conventions

**Blocking:** none.

**Advisory:**
- **R2-A4:** `encryptWithDek` and `decryptWithDek` (keyring) are exported but have no callers. They duplicate `ProtectedStore` with a different additional-data scheme. Remove them, or have the store use them.
- **R2-A5:** `Crypto` now treats any non-string as a `CryptoKey`. An `undefined` secret fails at `encrypt()` instead of in the constructor. Existing callers guard against a missing secret, so nothing regresses.
- **R2-A6:** IndexedDB migration steps run in separate transactions and the version is written last. A crash mid-migration re-runs the steps, so steps must be idempotent. Document this next to `migrations`.

### Tests And Build

**Commands run:**
- `odoo-bin … -d wo3_test --test-enable --test-tags '/web:WebSuite.test_unit_desktop[@web/core/offline,@web/core/utils/indexed_db,@crm/crm_offline_store,@crm/wo3_review_probe,@web/core/network,@web/core/l10n]'`
  - **Existing suites:** all pass, the same 193 as Round 1 (keyring 9, protected_store 7, crm_offline_store 8, offline_plugin 14, indexed_db 38, rpc_cache 27, plus the network and l10n suites).
  - **Probe:** 5/5 reproduce the defects above.
- The full @web/@crm run was not repeated, because the code is unchanged since Round 1.

**Blocking:** none beyond R2-B1 and R2-B2. Their fixes need regression tests: the logout race and per-enrollment sequences.

**Advisory:**
- The cross-tab test ("concurrent adds from two tabs") runs both "tabs" in one JavaScript context. It therefore exercises the in-tab promise chain, not Web Locks. Real cross-tab locking is covered only by the WO-1 Chrome harness (as noted in Round 1).

### User-Facing Verification

**Skipped:** yes. This is a storage layer with no UI.

### Security, Privacy, And Data Safety

**Skipped:** no.

**Blocking:** none on their own. R2-B1 affects only the same user's data.

**Advisory:**
- **R2-A7: the unlock policy is opt-in.**
  - The keyring enforces `OfflineUnlockPolicy` only when the caller passes `checkSecret`. Without it, `provision({ pin: "1" })` succeeds.
  - The blueprint requires enforcement whenever a PIN is set or changed, so make Standard the default and let tests opt out.
  - No production caller exists yet (WO-11).
- **R2-A8: personal-info false positives.** Tokens come from every part of the login and the database name, including the email domain. For `jdoe@example.com` on database `prod`:
  - "welcome home company", "copper kettle comet" and "my product roadmap" are rejected as `personal_info`.
  - Fix: use the email local part and the name. Ignore domain labels, or require a longer token.
- `hexToBytes("")` throws `TypeError` instead of `KeyringError`, and short recovery secrets are accepted. The server issues 64-hex-character secrets, so check that length.
- **Re-verified from Round 1:**
  - values at rest are `{ iv, ciphertext }` only;
  - additional data binds owner, table and id;
  - owner prefixes are prefix-free (JSON array plus `/`);
  - the PIN attempt is counted before the check, and after 10 failures the local wraps are erased;
  - the data key is non-extractable and raw key bytes are zeroed.

### Round 2 Verdict

- Total blocking: 2 (R2-B1, R2-B2)
- Total advisory: 8 (R2-A1 to R2-A8), plus the Round 1 carry-overs:
  - the legacy `orm-to-sync` queue (WO-6, WO-8, WO-9);
  - device runs (WO-14 and the WO-1 gate);
  - the server recovery route (WO-15);
  - fail-closed `listCommands`.
- Files reviewed: 10
- **Verdict:** CHANGES_REQUESTED

---

## Round 3

**Reviewer:** run inline on 2026-11-30, after the Round 2 fixes. The assignee asked for the fixes and the WO completion.
**Change set:** branch `wo-3-protected-crm-storage` against `20.0`.
- The same 10 files as Round 1; no new files.
- The fixes follow the "Round 2 fixes" plan in `implementation-plan.md`.

### Requirements Alignment

**Blocking:** none.

**Evidence:**
- **R2-B1 fixed (AC-OFF-007.4):** `ProtectedStore.logout()` works in this order:
  1. lock this tab;
  2. under an owner-scoped exclusive lock, record a new session generation, flagged `clearPending`;
  3. delete the owner's keys in each replaceable table with one `IDBKeyRange` delete;
  4. clear the flag.

  The new tests cover it:
  - **Same-tab and other-tab race:** a write in flight, a write issued during logout, and a write from another store instance that never received a broadcast. None survives (real IndexedDB and WebCrypto), and the other instance is locked at its next access.
  - **Interrupted logout:** the clear is completed by the next `unlock()`.
- **R2-A1 fixed (AC-OFF-003.8):** `addCommand` rejects only with `StoreLockedError` or `LocalSaveError`. A counter sealed under a replaced key gives a `LocalSaveError` whose cause is `OperationError` (tested).
- **Unchanged and still passing:** AC-OFF-003.4, 007.2, 007.5, 007.6.

### Blueprint Alignment

**Blocking:** none.

**Evidence:**
- **R2-B2 fixed (ADR-006, `CrmOfflineCommand.sequence`, receipt floor):**
  - one counter per enrollment (`__queue__/<keyId>`), written in the same transaction as the command;
  - a new enrollment starts at 1;
  - `destroy()` keeps the counters, so an active enrollment continues at 3;
  - `addCommand` requires an enrollment;
  - counters can't be edited or removed through the command API (tested).
- **R2-A2 fixed:** the fields sent to the server are frozen (tested). The comment states that local `target` references are resolved at send time (WO-6).
- **R2-A3:** blueprint suggestion submitted to add `discarded` to the `CrmOfflineCommand` statuses. It is pending the assignee's review in 8090.

### Architecture And Conventions

**Blocking:** none.

**Advisory:**
- **Shared-web changes stay opt-in:**
  - `IndexedDB.delete` accepts a key range (native IndexedDB behaviour, now documented, and mirrored in the mock);
  - migrations are documented as idempotent;
  - `Crypto` takes the key path only for objects (R2-A5).
- **R2-A4 resolved without a code change:** `encryptWithDek`/`decryptWithDek` are used by the WO-1 harness and the keyring tests, so they stay, with a comment.
- **Keyring import:** the keyring now imports the dependency-free policy module (`./offline_unlock_policy.js`; Odoo's transpiler strips the `.js`), so the harness can still load it.
- **New `ProtectedStore` internals:** a plaintext `__owner_state__` table (generation counter only, no secret) and one extra state read per access. Every IndexedDB call already opens a connection, so the cost is small.
- Prettier 2.8.8 with Odoo's settings: clean.

### Tests And Build

**Commands run:**
- **Focused:** `odoo-bin … -d wo3_test --test-enable --test-tags '/web:WebSuite.test_unit_desktop[@web/core/offline,@web/core/utils/indexed_db,@crm/crm_offline_store,@web/core/network,@web/core/l10n]'` gives **200/200**: keyring 10, protected_store 9, crm_offline_store 12, offline_plugin 14, indexed_db 38, rpc_cache 27, plus the network and l10n suites.
- **Full:** `[@web,@crm]` gives @web 6605 passed / 4 failed and @crm 39 passed. The 4 failures are the same pre-existing UI/layout tests as Round 1 (`hoot-round3-full-web-crm-summary.txt`).
- **WO-1 real-Chrome harness against the fixed keyring:**
  - **Pass 1:** lifecycle 21/21, cold launch offline 5/5, PRF 4/4, and no secret in storage.
  - **Pass 2:** main 34/34, copied-profile checks 3/3.
  - **Offline crack:** still reproduces the known ADR-005 residual risk (a 4-digit PIN is found from a copied profile).
- **Harness adjustments** (local WO-1 copy, which is not tracked in git):
  - its service worker precache gained `offline_unlock_policy.js`, which `harness.js` has imported since pass 2; without it the offline cold launch hung;
  - the two deliberate weak-PIN attack checks pass `checkSecret: null`, because the Standard policy is now the default;
  - the temporary-profile cleanup retries.

**Blocking:** none.

**Advisory:**
- Cross-tab exclusion under real Web Locks is still covered only by the WO-1 harness. hoot's lock stub doesn't serialize. The new other-tab test relies on the durable session generation, which doesn't depend on Web Locks.

### User-Facing Verification

**Skipped:** yes. This is a storage layer with no UI; the CRM screens are wired in WO-8/9/11.

### Security, Privacy, And Data Safety

**Skipped:** no.

**Blocking:** none.

**Advisory:**
- **R2-A7 fixed:** the Standard policy is the default (`checkSecret: null` opts out; tested), and recovery secrets must be at least 32 bytes.
- **R2-A8 fixed:** personal-info checks use the login's local part, the name and the database, without email-domain labels. Other tokens match as whole words (tested both ways).
- **Logout state:** the logout generation is stored in plaintext. It reveals only how often an owner logged out on the device, next to record keys that already name the owner.
- **Interrupted `destroy()`:** it resumes as a logout, so snapshots are cleared, but some sealed commands may remain until the next `destroy()`. They stay unreadable to any other owner.

**Carried over (owned elsewhere):**
- the server recovery route (WO-15);
- the legacy `orm-to-sync` queue (WO-6, WO-8, WO-9);
- device runs (WO-14 and the WO-1 gate);
- fail-closed `listCommands` (WO-6).

### Round 3 Verdict

- Total blocking: 0
- Total advisory: 4 (above), plus the carry-overs
- Files reviewed: 10
- **Verdict:** APPROVED

---

<!-- template below kept for subsequent rounds -->
## Round 1 (template)

### Requirements Alignment

**Blocking:**

**Advisory:**

### Blueprint Alignment

**Blocking:**

**Advisory:**

### Architecture And Conventions

**Blocking:**

**Advisory:**

### Tests And Build

**Commands run:**

**Blocking:**

**Advisory:**

### User-Facing Verification

**Skipped:** _yes/no_ - _reason if yes_

**Evidence:**

**Blocking:**

**Advisory:**

### Security, Privacy, And Data Safety

**Skipped:** _yes/no_ - _reason if yes_

**Blocking:**

**Advisory:**

### Round 1 Verdict

- Total blocking:
- Total advisory:
- Files reviewed:
- **Verdict:** _APPROVED or CHANGES_REQUESTED_

---

<!-- Subsequent rounds: copy the structure above and increment the round number. -->
