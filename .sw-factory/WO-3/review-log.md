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
