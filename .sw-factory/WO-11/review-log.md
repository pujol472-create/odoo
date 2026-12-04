<!--lint disable strong-marker-->

# Review Log: WO-11

**Work Order:** WO-11 — Implement offline launch and local unlock
**Initialized At (UTC):** 2026-12-03T16:48:47Z

This file records review and verification rounds. Append new rounds; do not overwrite prior rounds.

---

## Round 1

**Reviewer:** run inline on 2026-12-03 by the implementing agent; no review subagent was spawned. This round includes the end-to-end verification in desktop Chrome against the local server (real service worker, browser killed, server stopped).
**Change set:** branch `wo-11-offline-launch`, built on `wo-13-verify-replay`, at the point where the hoot suite gave 9/9.

### Requirements Alignment

**Blocking:**
- **B1 (AC-OFF-001.2, never prepared):** the device was never marked ready to reopen offline.
  - Within a tab, Odoo restores the action from the tab's `sessionStorage`, so no `/web/action/load` is made on reloads.
  - The recorder was also installed after the web client's first requests.
  - So the CRM action was never sealed, and the offline relaunch showed Odoo's plain offline page.
- **B2 (AC-OFF-001.2, blank pipeline offline):** the CRM pipeline's team switcher (`crm.team.get_team_switcher_data`, a cached request) wasn't prepared. Offline, only the navbar rendered.
- **B3 (AC-OFF-001.4, unlock page dead offline):**
  - the unlock page's own bundle wasn't precached;
  - its script ran in `<head>` before the form existed.

**Advisory:**
- **A1 (misleading error):** at the server's 20-enrollment limit, setup reported "the server answered for another user". Fixed: the limit, and a revoked recovery, are now explained, and a revoked recovery forgets the local keyring as the blueprint says.

### Blueprint Alignment

**Blocking:**
- **B4 (ADR-005, no cache secret persisted):** preparation precached `/odoo` as served, so its HTML carried the session info with `browser_cache_secret`. The end-to-end storage scan found it.
- **B5 (worker):** pruning compared absolute request URLs with the owners file's relative path, so it deleted the owners file right after writing it. No owner was ever offered offline.

**Advisory:** none.

### Architecture And Conventions

**Blocking:**
- **B6 (other apps):** the launch plugin started for every user and app, with an extra `has_group` request at startup.

**Advisory:** none.

### Tests And Build

**Commands run:** `[@crm/crm_offline_launch]` gives 9/9. The end-to-end desktop Chrome run failed at "prepared" (B1, B5), then "cold launch page" (B3), then "pipeline" (B2). Its storage scan found the cache secret (B4).

**Blocking:** see above.

### User-Facing Verification

**Skipped:** no.

**Evidence:** the end-to-end run found every defect above.

### Security, Privacy, And Data Safety

**Skipped:** no.

**Blocking:** B4.

### Round 1 Verdict

- Total blocking: 6
- Total advisory: 1
- Files reviewed: 15
- **Verdict:** CHANGES_REQUESTED

**Fixes:**
- **B1:**
  - the boot recorder wraps `rpc._rpc` when the module is evaluated, before the web client starts, and records cached answers whether they come from the network or from Odoo's RPC cache;
  - the shown CRM action is taken from the action manager's `current_action` on `ACTION_MANAGER:UI-UPDATED`;
  - answers seen before the unlock are kept in memory, then sealed.
- **B2:** `get_team_switcher_data` for `crm.team` is a boot answer.
- **B3:**
  - the worker precaches every `/web/assets/` URL referenced by the pages it precaches;
  - the page script waits for `DOMContentLoaded`.
- **B4:** `/odoo` is not precached. The worker's own cached copy, with the session info stripped, serves the app. A secret scan runs at three points of the end-to-end test.
- **B5:** the owners file's absolute URL is kept.
- **B6:**
  - started at once only when offline access is set up in this browser, from the keyring in IndexedDB with no request;
  - otherwise on the first CRM screen;
  - tested: no `has_group` until the CRM is opened.

---

## Round 2

**Reviewer:** run inline on 2026-12-03 by the implementing agent; no review subagent was spawned.
**Change set:** branch `wo-11-offline-launch`, built on `wo-13-verify-replay`. 15 files.
- **New:**
  - `crm/static/src/offline/crm_offline_launch.js`;
  - `crm_offline_unlock_dialog.js` / `.xml`;
  - `launch_page/crm_offline_launch_page.js` and `main.js`;
  - `crm/views/crm_offline_templates.xml`;
  - `crm/static/tests/crm_offline_launch.test.js`;
  - `crm/tests/test_crm_offline_launch.py`.
- **Modified:**
  - `web/static/src/service_worker.js`;
  - `crm/controllers/offline.py`;
  - `crm/__manifest__.py`;
  - `crm_offline_snapshots.js`;
  - `crm_offline_sync_status.js` / `.xml`;
  - `crm/tests/__init__.py`.

### Requirements Alignment

**Blocking:** none. Round 1's B1, B2 and B3 are fixed.

**Evidence** (`evidence/e2e/chrome-desktop-launch.json`, desktop Chrome 156; hoot `crm_offline_launch.test.js` 11/11; Python `test_crm_offline_launch.py` 3/3):
- **AC-OFF-001.2 (reopen offline after a restart, pipeline shown):**
  - Chrome was killed with SIGKILL and the server stopped; the relaunch on `/odoo/crm` showed the unlock page;
  - after the PIN, the pipeline showed the 4 leads from the owner's encrypted copies, and a lead could be opened and edited (`lead_write`, "Pending sync");
  - back online, after signing in and unlocking, the edit synced (the server shows 55,000) and "All your offline changes are saved." was shown.
- **AC-OFF-001.3 (first use offline explained):**
  - with nothing prepared, Odoo's offline page now says what to do; this appeared after logout in the end-to-end run, and a route test covers it;
  - the unlock page says the same when no owner is prepared (hoot).
- **AC-OFF-001.4 (local unlock before cached data):**
  - the unlock page shows no CRM data;
  - a wrong PIN gives "Attempts left …: 9";
  - the data key is released only by the PIN.
- **AC-OFF-007.4 (logout clears visible copies):**
  - logout drops the PIN and PRF wraps and the visible snapshots, and tells the worker to forget the owner;
  - the unsynced commands stay sealed and are reopened by the same user's recovery with a new PIN (hoot);
  - the storage after logout went from 636 KB to 246 KB in the end-to-end run.
- **AC-OFF-007.2 (another user sees none):**
  - after logout, the offline relaunch offers no unlock and shows no data;
  - each owner has their own keyring and store (WO-3);
  - the unlock page lists only prepared owners.
- **AC-OFF-001.1 (install):** Odoo's existing PWA install is unchanged. Installation, preparation (the device is prepared) and server sign-in are distinct states in the systray.

**Advisory:**
- **Device gate:** Android Chrome, iPhone Safari (Home Screen app, restart) and Edge are not run here; that is WO-14. Desktop Safari was not automated either.
- **Passkey PRF unlock:** not offered in this UI; PIN or passphrase is the universal unlock (ADR-005). The WO-1 PRF helper stays untracked.
- **Open WO-1 gate #4:** while the worker lives, the unlocked session and key stay in its memory, so the app reopens offline without the PIN, as Odoo already does with its warm session (F2). An idle auto-lock is still undecided.

### Blueprint Alignment

**Blocking:** none. Round 1's B4 and B5 are fixed.

**Evidence:**
- **ADR-005:**
  - the worker keeps static assets, an unlock page with no user data, and a non-secret descriptor (db, uid, name, prepared action references);
  - the session info is sealed under the owner's data key without `browser_cache_secret`;
  - the key and the unlocked session are held in worker memory only;
  - the storage scans before unlock, after unlock and after logout found no cache secret, recovery secret or PIN.
- **`#CrmOfflineBootstrap`:**
  - the device is marked ready only after the session is sealed and the assets and unlock page are precached, and once the CRM action is known;
  - preparation runs again on each online unlock, so new asset versions replace old ones and are pruned.
- **`#OfflineKeyring`:**
  - set up (enroll with Odoo's identity check, then provision), unlock, recovery after logout (reset PIN), and revocation (sync, then forget);
  - the unlock policy comes from `web.offline_unlock_policy`;
  - `navigator.storage.persist()` is requested at setup (best effort).

**Advisory:**
- **Worker change** (justified in ADR-001 terms): offline cold launch can't be done from CRM views alone, because Odoo's worker serves only its offline page after a restart. The change only adds behaviour and leaves Odoo's warm path unchanged.

### Architecture And Conventions

**Blocking:** none. Round 1's B6 is fixed (users and apps without offline set up are untouched; tested).

**Advisory:**
- **File count:** 15 files, against the ~5–10 estimated.
- **Boot recorder:** wraps `rpc._rpc` at module load. Odoo's own RPC cache is off without its secret on a cold launch, so `CrmOfflineBootCache` answers cached requests from the owner's sealed copies, matching by key, then by action reference, then by view list.
- **Formatting:** Prettier 2.8.8 and ruff.

### Tests And Build

**Commands run:**
- `[@crm/crm_offline_launch]` gives **11/11**.
- `[@crm]` gives **117/117**.
- Python `TestCrmOfflineLaunch` / `Replay` / `Parity` gives **27/27**.
- End to end in desktop Chrome: passed every step.
- **Regression** (`evidence/regression-summary.txt`):

```
@web   6605 passed / 4 failed (the same 4 pre-existing UI failures)
@crm   117 passed
@mail  1643 passed / 6 failed (the same 6 pre-existing failures)
```

**Blocking:** none.

### User-Facing Verification

**Skipped:** no.

**Evidence:** the end-to-end run in desktop Chrome, step by step, in `evidence/e2e/`. Real phones are WO-14.

### Security, Privacy, And Data Safety

**Skipped:** no.

**Blocking:** none.

**Advisory:**
- **No secrets stored:** no authentication, session, cache or recovery secret is stored on the device (scans at three points). The PIN never leaves the device.
- **Cached app page:** Odoo's existing cached app HTML, kept by its worker as before, still contains Odoo's CSRF token. That behaviour is unchanged by this work.

### Round 2 Verdict

- Total blocking: 0
- Total advisory: 6
- Files reviewed: 15
- **Verdict:** APPROVED

---

<!-- Subsequent rounds: copy the structure above and increment the round number. -->
