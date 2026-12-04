<!--lint disable strong-marker-->

# Implementation Plan: WO-11

**Work Order:** WO-11 — Implement offline launch and local unlock
**Sources:**
- WO-11 description;
- blueprint `crm offline mode`:
  - `#CrmOfflineBootstrap`, `#OfflineKeyring`, `#OfflineRecoverySecretController`;
  - ADR-005 (owner keyring; the worker keeps only static assets and a **non-secret** owner descriptor; no authentication, session or cache secret persisted);
  - REQ-OFF-001/007 key contracts and Confirmed Design Boundaries;
- WO-1 `design-decision.md` and `pin-policy-and-recovery.md` (findings F2 and F6, cold launch, logout, recovery);
- WO-3 (`OfflineKeyring`, `ProtectedStore`, `CrmOfflineStore`), WO-15 (enroll, recover and status routes), WO-6 (`CrmOfflineSyncPlugin.attach`), WO-7 (`CrmOfflineSnapshots`).

## Scope

The browser and service-worker shell layer: keyring lifecycle in the web client, preparation, cold launch with local unlock, logout clearing, first-use guidance. Excluded: choosing the unlock mechanism (ADR-005), backend replay, CRM mutations, an unrelated shell redesign, new dependencies.

## Odoo 20 today

- **The worker** keeps the session info, including `browser_cache_secret`, in memory only (F2). After a browser restart offline, it serves only the offline page.
- **Menus and translations** are stored by Odoo in plain IndexedDB keyed by `registry_hash`, so they survive a restart.
- **Actions, views and group checks** (`/web/action/load`, `get_views`, `has_group`) are in the RPC disk cache, encrypted with `browser_cache_secret`. They are unreadable on a cold launch, because that secret is never persisted (ADR-005).
- **Nothing attaches** the owner's store to `CrmOfflineSyncPlugin` yet, so WO-6 to WO-10 are inactive in a real session.

## Design

**Online, in the web client (`crm_offline_launch.js`, plugin `CrmOfflineLaunch`, for sales users):**
- **Status:** not set up / locked / unlocked / needs recovery (after logout, the local unlock is gone). Shown in the CRM offline systray entry, separate from installation and from server sign-in.
- **Set up (first use):**
  1. Enter a PIN or passphrase, checked with the configured `OfflineUnlockPolicy`.
  2. Call `/web/offline/keyring/enroll`; Odoo's identity check asks for the password when needed.
  3. `keyring.provision`, then unlock.
- **Unlock:** with the PIN (`unlockWithPin`). If the worker still holds this owner's key from an unlock in this browser session, it is reused without a prompt.
- **Recover (same user after sign-in):** call `/web/offline/keyring/recover` (identity check), then `keyring.resetPin` with a new PIN, then unlock.
- **On unlock:**
  1. `CrmOfflineStore({owner, enrollmentKeyId})` is unlocked and `CrmOfflineSyncPlugin.attach(store)` runs.
  2. The key is handed to the worker's memory, so reloads and tabs in this browser session reuse it.
  3. Preparation runs.
- **Preparation** (online, while unlocked); readiness is signalled only after every write is durable:
  - the session info **without `browser_cache_secret`** is sealed in the owner's store (`boot/session`);
  - the responses of boot requests are recorded, sealed, keyed exactly as the RPC cache keys them (`boot/<table>/<hash>`): the CRM actions, the `crm.lead` views and `has_group`;
  - the worker gets the owner descriptor (db, uid, display name, prepared action ids, version) and the asset bundle URLs to precache, plus the unlock page.
- **Logout:**
  - `keyring.logout()` drops the PIN and PRF wraps, keeps the recovery wrap and the sealed commands, and locks every tab;
  - the visible snapshots are cleared (`store.logout()`);
  - the worker forgets the descriptor, the key and the session;
  - then Odoo's logout runs.
- **Revocation** (status route on attach and reconnect): if revoked, the signed-in owner's pending work is synced first, then the keyring and store are destroyed.

**The service worker (`web/static/src/service_worker.js`, extended, not replaced):**
- **Owner descriptors** are kept in the worker's cache as JSON. They are non-secret (db, uid, name).
- **Precaching:** the asset bundles and the unlock page are precached per descriptor and served cache-first offline. Old versions are pruned when a new preparation arrives.
- **Offline navigation without a session in memory:** if a prepared descriptor exists, the unlock page is served; otherwise Odoo's offline page, which explains that a first online session is required.
- **Memory:** it holds `{sessionInfo, dataKey}` for an owner after unlock, in memory only, and hands the key to the app on request. Logout or an `offline_launch_forget` message clears it.

**The unlock page (`/crm/offline/launch`, its own small bundle):**
1. Lists the prepared owners on this device and takes the PIN.
2. `unlockWithPin` gives the key, which opens the owner's store and reads `boot/session`.
3. Posts `{sessionInfo, dataKey}` to the worker and opens the CRM.

Errors are shown as: wrong PIN (attempts left), local unlock erased (sign in online to recover), not set up.

**Cold boot of the web client:**
- Odoo's worker injects the session info held in memory, which carries `crm_offline_cold`.
- `CrmOfflineLaunch` takes the key from the worker, unlocks and attaches the store, and installs a boot cache as `rpc.setCache`: it tries the network and, when offline, answers from the sealed boot snapshots.
- `OfflinePlugin.isAvailableOffline` is true for the prepared CRM actions and their views.
- Lead data comes from the WO-7 snapshots.

**First use offline:** Odoo's offline page gets a CRM line explaining that offline access needs one online session with offline set up (AC-OFF-001.3).

## Files

1. `web/static/src/service_worker.js` (shared web change):
   - owner descriptors;
   - precache, including the assets each page references;
   - unlock page served offline when no session is in memory;
   - the unlocked session and key held in memory only, cleared at logout;
   - versioned assets served cache-first.
2. `crm/static/src/offline/crm_offline_launch.js`:
   - `CrmOfflineLaunch` lifecycle;
   - the boot recorder (wraps `rpc._rpc` at module load, plus the shown CRM action);
   - preparation, the cold boot cache, logout, revocation, `isAvailableOffline`, the logout menu item.
3. `crm/static/src/offline/crm_offline_unlock_dialog.js` and 4. `.xml`: set up, unlock and recover.
5. `crm/static/src/offline/launch_page/crm_offline_launch_page.js` and `main.js`: the unlock page, in its own bundle.
6. `crm/controllers/offline.py`: `/crm/offline/launch` and `/crm/offline/config` (the unlock policy).
7. `crm/views/crm_offline_templates.xml`: the unlock page, and the first-use line on Odoo's offline page.
8. `crm/__manifest__.py`: the `crm.assets_offline_launch` bundle and the template.
9. `crm/static/src/offline/crm_offline_snapshots.js`: boot session and boot answers.
10. `crm/static/src/offline/crm_offline_sync_status.js` / `.xml`: "Use offline", "Unlock offline" and "Restore offline".
11. Tests:
    - `crm/static/tests/crm_offline_launch.test.js` (hoot);
    - `crm/tests/test_crm_offline_launch.py` (routes and pages);
    - the end-to-end desktop Chrome script in `evidence/e2e/`.

## Tests

- **Hoot (keyring with a fast policy-free PIN, fake worker messaging):**
  - set up (enroll, provision, attach);
  - unlock and lock;
  - key reuse from the worker;
  - recovery after logout (recover, reset PIN);
  - logout clears the visible snapshots, drops the local unlock, keeps the commands and tells the worker;
  - preparation seals the session without `browser_cache_secret` and records the boot requests;
  - the cold boot cache answers offline from the snapshots;
  - `isAvailableOffline` for prepared actions;
  - revocation;
  - another owner's data is never shown.
- **Desktop Chrome, end to end** (real Odoo, real worker):
  1. sign in, set up offline, open the pipeline;
  2. kill the browser and relaunch offline with the same profile;
  3. the unlock page appears, the PIN opens the pipeline, and a lead can be opened and edited (the command is stored);
  4. a wrong PIN is refused;
  5. after logout, the offline relaunch shows no data and needs online recovery;
  6. no session, cache or recovery secret is found in browser storage.
- **Safari desktop** if the harness can drive it. **Android Chrome, iPhone Safari and Edge** are pending device runs (WO-14).
