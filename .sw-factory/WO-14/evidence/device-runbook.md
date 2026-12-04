# CRM Offline Mode: device runbook

The same journeys as the desktop Chrome run (`harness/run_device_scenarios.mjs`), done by hand on a phone or another browser. Record each step as **pass**, **fail** (with what was seen) or **not run** in `device-matrix.md`. A step that wasn't done stays "not run".

## Before you start

- **HTTPS is required.** Browsers allow service workers, and so offline launch, only on HTTPS or on `localhost`. A phone reaches the test server through an HTTPS address, for example a reverse proxy with a certificate the phone trusts, or an HTTPS tunnel to the test machine. Use the test database only (`wo14_e2e`), never real data.
- **Fresh data:** run `odoo-bin shell -d wo14_e2e < harness/prepare_data.py`. It creates:
  - `rep1` / `rep1` (Rita Rep) and `rep2` / `rep2` (Ray Rep);
  - the WO14 leads;
  - no offline enrollment.
- **To go offline**, use airplane mode (phones) or disconnect the network. To go online, reconnect. For "the office changes data", use another computer signed in as `admin`.
- **iPhone:** Safari tabs and a Home Screen app keep **separate** storage. Run J1 once in each, and set up offline access in each.

## J1 — First use, restart, the offline day, reconnect (rep1)

1. **Install** (AC-OFF-001.1):
   - Android Chrome: menu, then "Install app" or "Add to Home screen";
   - iPhone: Share, then "Add to Home Screen";
   - Edge: "Apps", then "Install this site as an app".

   Expected: the app opens like an app (no browser bar).
2. **Never set up, offline:** sign in as rep1 and open CRM. Close the app, go offline, reopen. Expected: "You are offline" with the line "To use the CRM without a connection, open it once online on this device and choose "Use offline" in its top bar." (AC-OFF-001.3)
3. **Set up:** online, tap **Use offline** in the top bar and choose PIN `482915`. Expected: "CRM is available offline on this device. Keep your PIN: it opens the CRM offline."
4. **Use the CRM online:** open the pipeline. Open "WO14 Acme viewed", and wait until its notes and the activity "Call back about the demo" show. Open "WO14 Initech conflict", "WO14 Umbrella deleted" and "WO14 Stark reassigned" the same way. Back to the pipeline.
5. **Restart offline:** close the app (swipe it away; on a phone, also restart the phone once), go offline, reopen. Expected: "Open the CRM offline" asks for the PIN; no CRM data is visible (AC-OFF-001.4).
6. **Wrong PIN** `000000`. Expected: "Wrong PIN. Attempts left before offline access is erased: 9".
7. **Right PIN.** Expected:
   - the pipeline as last loaded: New 80 cards, Qualified 5, Proposition 0 (AC-OFF-002.1);
   - the top bar says "CRM offline copy, saved … · reconnect for more" (AC-OFF-002.4/002.5);
   - "Load more" in New is unavailable.
8. **Unseen lead:** tap "WO14 Globex unseen". Expected: "This lead hasn't been opened on this device, so it isn't available offline."; the pipeline stays (AC-OFF-002.3).
9. **Viewed lead:** open "WO14 Acme viewed". Expected:
   - revenue 10,000;
   - the description;
   - the newest notes ("Asked for a demo next month." first);
   - the activity "Call back about the demo";
   - the older history's "Load More" unavailable (AC-OFF-002.2/002.5).
10. **Server-only features:** "New", "Won" and the cog menu's Archive are unavailable; "Offline: limited editing" is shown. Long-press or hover Salesperson: "Changing this needs a connection." (AC-OFF-006.1/006.2)
11. **The day's work on Acme** (each shows **Pending sync**; AC-OFF-003.1/003.3/003.5):
    - set revenue to 12,000 and save;
    - tap the stage "Proposition";
    - **Log note** "WO14 offline note after the meeting";
    - **Activity**: summary "WO14 send the quote", clear the date, Save. Expected: "Enter a valid due date." and the dialog stays (AC-OFF-003.2). Set the date to 2026-12-28 and Save;
    - edit that activity to "WO14 send the revised quote", then mark it **Done**;
    - mark "Call back about the demo" **Done**.
12. **Edits that will meet the office's changes:**
    - Initech revenue 31,000;
    - Umbrella revenue 41,000, plus an activity "WO14 visit Umbrella" (2026-12-29), then edit it to "WO14 visit Umbrella with the CTO";
    - Stark revenue 51,000.
13. **Kill the app** offline (force stop), reopen, PIN. Expected: every change still shows Pending sync (AC-OFF-003.4).
14. **At the office (admin, another computer):**
    - set Initech's revenue to 33,000;
    - delete "WO14 Umbrella deleted";
    - set "WO14 Stark reassigned"'s salesperson to Ray Rep.
15. **Reconnect** without tapping anything (AC-OFF-004.1). Expected:
    - "Offline changes need your review: 3." and "3 to review";
    - on the server: Acme 12,000, stage Proposition, the note once, both activities done;
    - Initech still 33,000;
    - Stark still 50,000.
16. **Review (tap "3 to review"):**
    - Initech conflict: When you viewed it 30,000, On the server now 33,000, Yours 31,000, with Server value / Mine / New value (AC-OFF-008.2/008.6);
    - Umbrella edit and Umbrella activity: "The lead was deleted on the server.";
    - the activity edit: "Waiting until … is reviewed." (AC-OFF-004.6);
    - Stark: "You no longer have access to this lead." (AC-OFF-005.1/005.2).

    Dismiss the failures and keep the conflict. Expected: Stark no longer appears anywhere offline (AC-OFF-007.3); "New" works again (AC-OFF-006.3).

## J2 — Login expiry and a lost reply (rep1)

1. **Login expiry:** offline, log a note "WO14 note while the login expired" on Acme. While offline, have the session expire (admin: log the user out of all devices, or wait for expiry). Reconnect. Expected: "Your session has expired. Sign in to sync your pending offline changes." and "Sign in to sync". Sign in. Expected: the note syncs once (AC-OFF-005.3).
2. **Lost reply:** this can't be caused by hand on a phone. It is covered by the desktop Chrome run and the WO-6/WO-13 tests. Record it as "not run" unless a proxy that drops one response is available.

## J3 — Two tabs, logout, another rep (same device)

1. Two tabs of the CRM, both unlocked (browser targets only). Log out in one. Expected: the other no longer shows offline data as unlocked (AC-OFF-007.4).
2. **Sign in as rep2:** "Use offline" is offered and nothing of rep1 shows. Set up PIN `731864`, then open "WO14 Wayne of rep2" (AC-OFF-007.1/007.2/007.5).
3. Restart offline. Expected: the unlock page offers only Ray Rep, and the pipeline shows only rep2's lead.
4. Online: log out rep2, sign in rep1. Expected: "Restore offline". Choose a new PIN `559371`. Expected: "1 to review", the Initech conflict (AC-OFF-007.6). Choose **New value** 32,000 and Apply. Expected: "All your offline changes are saved."; the server shows 32,000 (AC-OFF-004.5).

## J4 — Upgrade and password change while a change is pending

1. Offline, log the note "WO14 note across the upgrade", then close the app.
2. The administrator upgrades the CRM module (`-u crm`) and changes rep1's password.
3. Reopen online. Sign in with the new password, then unlock with the PIN if asked. Expected: the note syncs once (AC-OFF-003.4/004.1).
4. Close, go offline, reopen. Expected: the unlock page and the pipeline after the PIN.

## J5 — Storage full, site data deleted

1. **Storage full** can't be forced on a phone. It is covered by the desktop Chrome run (quota override) and the WO-3 / WO-8 tests. Record it as "not run" unless the device is genuinely full.
2. **Site data deleted** (a documented limit). Offline, make a change. Then clear the site's data (Android: Site settings, then Clear & reset; iPhone: Settings, Safari, Advanced, Website Data, then delete; Home Screen app: remove the app). Expected:
   - offline, the CRM no longer opens;
   - online, after signing in, the CRM offers "Use offline" again;
   - the unsynced change is gone and the server never received it.

## Known platform limits to note on the matrix

- **iPhone Safari (tab):** script-written storage can be deleted after about 7 days without visiting the site. A Home Screen app is not subject to this. Offline data and unsynced changes then behave as in J5 step 2.
- **Any browser:** under storage pressure the browser may evict the site's data unless persistence was granted. Setup asks for persistent storage. Record whether the browser granted it (desktop Chrome console: `await navigator.storage.persisted()`).
- **A lost or wiped device:** unsynced changes on it are lost. The administrator revokes its offline enrollment in the user's Offline Access list.
