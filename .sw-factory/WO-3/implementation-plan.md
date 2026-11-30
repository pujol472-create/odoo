<!--lint disable no-undefined-references strong-marker-->

# Implementation Plan: WO-3

**Work Order:** WO-3 — Protect and migrate local CRM storage
**Created At (UTC):** 2026-11-25T20:05:00Z

## Summary

WO-3 adds protected, owner-isolated browser storage for CRM Offline Mode.

- **Snapshots:** replaceable, cleared at logout.
- **Pending commands:** durable, kept at logout for same-user recovery.
- **Encryption:** both are encrypted with the owner's data key from `#OfflineKeyring` (ADR-005).
- **Durability:** a local save is acknowledged only after a strict-durability transaction completes, and failures surface as "not saved locally".
- **Upgrades:** the schema is upgraded by migrations, never by the registry-hash database reset.

The code isn't wired into CRM screens: CRM adapters, unlock UI and replay belong to other work orders.

**Context:** WO-1 was marked Completed by the assignee on 2026-11-25 with the phone and Edge device runs still not done, and the assignee chose to start WO-3 anyway (recorded on WO-3).

## Code Reuse And Package Structure

Existing infrastructure is extended (ADR-001), not paralleled.

- **`addons/web/static/src/core/crypto.js`** (modify, backward compatible):
  - `Crypto` also accepts a `CryptoKey`, i.e. the non-extractable data key.
  - `encrypt`/`decrypt` take optional `additionalData`.
  - Existing callers (RPC cache, offline plugin) are unchanged.
- **`addons/web/static/src/core/utils/indexed_db.js`** (modify, opt-in):
  - New third argument `{ strict, migrations }`.
  - `strict` writes with `durability: "strict"` and rejects when the database can't be opened. Today open errors resolve silently.
  - `migrations` (integer schema version) runs the migration steps on a version change instead of deleting the database.
  - Without options, behaviour is unchanged for the RPC cache, offline plugin, menus and mail.
- **`addons/web/static/tests/_framework/mock_indexed_db.hoot.js`** (modify): the in-memory test double accepts the same options and runs migrations.
- **`addons/web/static/src/core/offline/offline_keyring.js`** (new; the WO-1 prototype, unchanged).
  - Production keyring: owner-bound wraps, count-first PIN attempts, logout, recovery wrap with `keyId`, `rewrapRecovery`, cross-tab lock.
  - It keeps its own small IndexedDB code, because the attempt counter needs read-modify-write in one transaction, which the `IndexedDB` class doesn't offer.
- **`addons/web/static/src/core/offline/offline_unlock_policy.js`** (new; the approved WO-1 policy). WO-11's unlock UI consumes it.
- **`addons/web/static/src/core/offline/protected_store.js`** (new): `ProtectedStore` and `LocalSaveError`.
  - One `IndexedDB(strict, migrations)` database per store name.
  - Records are keyed `<owner>/<id>` and stored only as `{ iv, ciphertext }`.
  - AES-GCM additional data binds each record to its owner, table and id.
  - Replaceable vs durable tables; `lock()`/`unlock(dek)`; `clearReplaceable()` (logout) and `destroy()`.
- **`addons/crm/static/src/offline/crm_offline_store.js`** (new): `CrmOfflineStore`.
  - `snapshots` (replaceable) and `commands` (durable `CrmOfflineCommand`).
  - The queue sequence counter is stored in the commands table and written in the **same transaction** as the command, under a per-owner Web Lock, so a crash can't leave a sequence gap.
  - `addCommand`, `updateCommand`, `listCommands`, `discardCommand`, `removeCommand`, `logout`; cross-tab lock through `listenForLock`.

Not changed here:
- The legacy plaintext `orm-to-sync` queue (WO-1 finding F3): CRM operations move off it in WO-8/WO-9 through `CrmOfflineStore`, and replay changes belong to WO-6.
- `offline_unlock_webauthn.js` (passkey PRF) stays with WO-11.
- The server recovery route is unowned by any work order (flagged to the assignee).

## Tests (hoot, run headless through `odoo-bin --test-tags '/web:WebSuite.test_unit_desktop[<suite>]'`)

- **`addons/web/static/tests/core/offline/offline_keyring.test.js`:**
  - provision/unlock, wrong PIN, owner binding, logout, same-user recovery, other user rejected;
  - count-first attempts, lockout erase, policy enforcement, recovery re-wrap, schema upgrade;
  - the PIN policy rules.
- **`addons/web/static/tests/core/offline/protected_store.test.js`:**
  - encryption at rest, owner isolation, record binding (swapped ids fail);
  - locked store refuses; logout clears only replaceable tables;
  - write failure surfaces `LocalSaveError`;
  - migrations keep data on the real browser IndexedDB, and a registry-hash change doesn't delete it.
- **`addons/crm/static/tests/crm_offline_store.test.js`:**
  - sequences are contiguous and survive reopen;
  - concurrent adds from two store instances get unique sequences;
  - logout keeps commands and clears snapshots; another owner sees nothing;
  - a failed save leaves no sequence gap; discard status; migration keeps commands.
- **Regression:** the existing `@web/core/utils/indexed_db` and `@web/core/offline` suites run unchanged.

## Steps

1. The crypto and IndexedDB extensions, plus the mock (needed by all the rest).
2. Keyring and policy (from WO-1) with tests.
3. `ProtectedStore` with tests.
4. `CrmOfflineStore` with tests.
5. Regression runs, review, record.

## Round 2 fixes (2026-11-30)

This section covers the review findings in `review-log.md` Round 2.

**Blocking**
- **R2-B1, logout and snapshot race.**
  - `ProtectedStore` gets a per-owner session generation in an internal plaintext state table. The table holds only `{ generation, clearPending }`, which is not secret.
  - `logout()` works in this order:
    1. lock this tab;
    2. under an owner-scoped exclusive lock, bump the generation with `clearPending`;
    3. clear each replaceable table with one key-range delete;
    4. clear the flag.
  - Writes run under the same lock and re-check the generation. Reads check it too. A store in any tab that unlocked before a logout then rejects with `StoreLockedError`, even if the broadcast never reached that tab.
  - `unlock()` finishes an interrupted clear before any read or write.
- **R2-B2, per-enrollment sequence.**
  - The counter becomes `__queue__/<enrollmentKeyId>` in the `commands` table, so it is still committed in the same transaction as the command.
  - `addCommand` requires an enrollment.
  - `destroy()` keeps the counters.
  - `list()` gets an id filter, so counters (possibly sealed under an old key) are never decrypted.

**Advisories**
- R2-A1: `addCommand` rejects only with `StoreLockedError` or `LocalSaveError`. Other causes, such as an unreadable counter, are wrapped in `LocalSaveError`.
- R2-A2: `enrollment_key_id`, `companies`, `dependencies` and `created_at` are frozen.
- R2-A3: blueprint suggestion to add `discarded` to the `CrmOfflineCommand` statuses.
- R2-A4: `encryptWithDek`/`decryptWithDek` are kept, because the WO-1 harness and the keyring tests use them. They are documented as such.
- R2-A5: `Crypto` takes the key path only for objects; anything else keeps the original hex path and its early failure.
- R2-A6: the IndexedDB doc states that migration steps must be idempotent, and that `delete` accepts an `IDBKeyRange`. The mock supports ranges.
- R2-A7: the keyring enforces the Standard policy by default; `checkSecret: null` opts out. Recovery secrets must be at least 32 bytes of hex.
- R2-A8: personal-info matching changes:
  - tokens come from the login's local part, the name and the database;
  - the login's local part is matched as a substring;
  - other tokens are matched against whole words, after stripping trailing digits.

**Tests added:** the logout race (same tab and other tab), an interrupted logout finished at unlock, per-enrollment sequences, `destroy()` keeping counters, error wrapping, frozen fields, the default policy, and the personal-info cases.
