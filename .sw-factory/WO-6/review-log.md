<!--lint disable strong-marker-->

# Review Log: WO-6

**Work Order:** WO-6 — Implement dependency-aware client sync
**Initialized At (UTC):** 2026-11-30T17:55:32Z

This file records review and verification rounds. Append new rounds; do not overwrite prior rounds.

---

## Round 1

**Reviewer:** run inline on 2026-11-30 by the implementing agent; no review subagent was spawned.
**Change set:** branch `wo-6-client-sync` (the WO-5 line plus a merge of WO-3's client storage). 4 files.
- **New:** `crm/static/src/offline/crm_offline_sync.js`, `crm/static/src/offline/crm_offline_sync_plugin.js`, `crm/static/tests/crm_offline_sync.test.js`.
- **Modified:** `crm/static/src/offline/crm_offline_store.js` (`deleteSnapshot`).

### Requirements Alignment

**Blocking:** none.

**Evidence** (tests in `crm_offline_sync.test.js`):
- **AC-OFF-004.1 (sync without the rep acting):** "the web client syncs when the connection comes back". The real `OfflinePlugin` goes offline and back online, and the plugin's effect syncs the attached store.
- **AC-OFF-004.2 (in order):** "pending changes sync in order". Commands are sent in sequence order, whatever order their records were created in.
- **AC-OFF-004.4 and 004.9 (exactly once after a lost response):** "a lost response pauses sync; the resend gets the original result once". A fake server keeps receipts as WO-4 does.
- **AC-OFF-004.5 (everything saved):** `SAVED` is emitted only when nothing is pending, blocked, held or failed.
- **AC-OFF-004.6, 005.4 and 005.5 (dependents wait, failures kept, independent work continues):**
  - "a failed change is kept and blocks its dependents";
  - "dependent activity work waits";
  - "a server error keeps the change and continues".
- **AC-OFF-004.12 (expired):** the command is dropped, its record refreshed through `onRefresh`, and a notice exposed.
- **AC-OFF-005.3 (expired login):** sync pauses (`paused_auth`) and resumes on the next sync after sign-in.
- **AC-OFF-007.3 (lost access):** a `denied` (or `missing`) outcome deletes the target's snapshot.
- **AC-OFF-007.5 (another user):** nothing is read or sent while another user is signed in. The server's owner check also pauses.
- **AC-OFF-008.4 (conflict held, independent work syncs):** the conflict is kept with conflicts, applied fields and server values, and `onResult` runs for the applied part.

### Blueprint Alignment

**Blocking:** none.

**Evidence:**
- **`#CrmOfflineSyncCoordinator`:**
  - extends the existing reachability (`OfflinePlugin.isOffline`) and cross-tab control (Web Locks through `withExclusiveLock`);
  - stable identity and payload, so retries resend the same command;
  - pauses on lost connection or expired login and resumes only for the matching owner;
  - retains failed and conflicting commands while independent ones proceed;
  - applies authoritative responses through hooks.
- **`CrmOfflineCommand`:** statuses used are `pending`, `blocked`, `conflict`, `failed` and `discarded`. Applied commands are removed once their result is handled.

**Advisory:**
- **Hooks for later work orders:** projections (`onResult`, `onRefresh`) and snapshot keys (`snapshotKeys`, default `lead/<id>`) are hooks for WO-7/8/9. The snapshot key convention must match WO-7's.
- **`attach(store)` contract for WO-11:** the plugin stays idle until WO-11 attaches an unlocked store; `detach()` on logout.

### Architecture And Conventions

**Blocking:** none.

**Advisory:**
- **Testable core:** the coordinator is plain JavaScript with its collaborators injected. The plugin is a thin Odoo 20 `Plugin` (`usePlugin(OfflinePlugin)`, `effect`, `signal`), registered with `services` and idle until a store is attached.
- **Formatting:** Prettier 2.8.8 with Odoo's settings.
- **Branch:** merges WO-3 (client) into the WO-5 line (server). The merge was clean.

### Tests And Build

**Commands run:**
- **Focused:** `odoo-bin -d wo5_test --test-enable --test-tags '/web:WebSuite.test_unit_desktop[@crm/crm_offline_sync,@crm/crm_offline_store]'` gives **28/28** (sync 16, store 12).
- **Full:** `[@web,@crm]` gives @web 6605 passed / 4 failed and @crm 55 passed. The 4 failures are the known pre-existing UI failures, so the globally registered plugin causes no regression (`evidence/hoot-full-web-crm-summary.txt`).

**Blocking:** none.

**Advisory:**
- **Cross-tab exclusion:** the two-tab test runs in one JavaScript context, so it exercises the in-tab lock chain. Real Web Locks were verified by the WO-1 harness, which uses the same `withExclusiveLock`.

### User-Facing Verification

**Skipped:** yes. No UI: the status signal is consumed by WO-10's recovery UI, and the store is attached after WO-11's unlock. Behaviour was exercised through the real `OfflinePlugin` in the plugin test.

### Security, Privacy, And Data Safety

**Skipped:** no.

**Blocking:** none.

**Advisory:**
- **Owner checks:** the client never syncs for anyone but the store's owner (`session.db` plus `user.userId`), and the server enforces the same (WO-5).
- **What is sent:** commands go without their local review state (`status`, `result`, `error`), and no context is sent (WO-5 rejects one).
- **Snapshot deletion:** a denial deletes only the target's snapshot. Re-validating the whole cache on reconnect is WO-7's job.

### Round 1 Verdict

- Total blocking: 0
- Total advisory: 6
- Files reviewed: 4
- **Verdict:** APPROVED

---

<!-- Subsequent rounds: copy the structure above and increment the round number. -->
