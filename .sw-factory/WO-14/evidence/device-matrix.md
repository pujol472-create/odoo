# CRM Offline Mode: device matrix (WO-14)

**Recorded run:** desktop Chrome 156.0.8078.80 (headless, DevTools protocol), macOS, 2026-12-04 13:46–13:48 EST. Real Odoo server, real service worker, real browser storage. Database `wo14_e2e` with the `harness/prepare_data.py` fixtures. Raw results: `results/chrome-desktop-scenarios.json`.

**Result on desktop Chrome:** 47 checks **passed**, 0 failed, 1 **not run**. The run before the fixes below had failures. Each was traced to its root cause and fixed in its owning work order, and the whole run was repeated.

**Other targets:** Edge, desktop Safari, Android Chrome, iPhone Safari (tab) and the iPhone Home Screen app are **not run**. They need the devices, or browser automation this machine doesn't offer: no Edge, no Android tooling, and Safari remote automation not enabled. `device-runbook.md` describes the same journeys for running by hand.

## Defects found and fixed (owning work orders)

| # | Owning WO | What the rep saw | Root cause | Fix and regression test |
|---|---|---|---|---|
| D1 | WO-7 | A viewed lead opened offline without its history. | The form, chatter and activities save their parts of the lead's offline copy at the same moment. Each one read, changed and wrote the same entry, so the last writer dropped the others' parts. | Every read-modify-write of a lead copy, and of the pending values, runs under one lock (Web Locks, so across tabs too). `crm_offline_reads.test.js`: "a lead's form, chatter and activities saved together are all kept". |
| D2 | WO-7 | On some leads the history was missing offline, and Log note and Activity were disabled there. | Mail's `toData` also copies non-field properties (lists of live records, promises). The data was circular, so the copy was never stored, and the error was swallowed. | Chatter and activities are kept as plain field values (`plainStoreData`). Test: "chatter history is kept even when mail records carry live data". |
| D3 | WO-7 | Tapping a lead never opened on the device did nothing, with no message. | Odoo gives error handlers the deepest cause (the lost connection), so the CRM handler never matched. | The handler searches the whole cause chain. The existing test now calls it the way Odoo does. |
| D4 | WO-9 | After an offline restart, Log on a note did nothing. | Mail loads emoji data on first use and waits for it forever when it can't be fetched. | Offline, emoji data is used if present; otherwise the text is kept as typed. Test: "a note offline is stored even when the emoji data can't be loaded". |
| D5 | WO-11 | After an offline restart, the lead form's status bar showed only the current stage. | Its stage list comes from Odoo's RPC cache, which is unreadable after a restart (ADR-005). | The `crm.stage` list is kept with the boot data. The launch test checks that it is recorded, and that only the CRM's stages are. |
| D6 | WO-11 | After a logout in one tab, another tab still showed offline access as unlocked and stayed attached to the sync (its key was already dropped). | The launch plugin didn't follow the cross-tab lock. | The plugin now listens for the owner's lock: it detaches and offers "Restore offline". Test: "a logout in another tab locks the offline data in this one too". |

## Matrix

Legend:
- **P**: passed, with the check id from the results file;
- **NR**: not run;
- **L**: a lower-layer test covers it (named), and the device step was not run.

| Requirement | Desktop Chrome | Edge | Desktop Safari | Android Chrome | iPhone Safari tab | iPhone Home Screen |
|---|---|---|---|---|---|---|
| AC-OFF-001.1 install | P: install-criteria (Chrome reports no installability errors; manifest found) | NR | NR | NR | NR | NR |
| AC-OFF-001.2 reopen offline shows the pipeline | P: prepared, offline-pipeline, offline-launch-after-upgrade | NR | NR | NR | NR | NR |
| AC-OFF-001.3 first online session needed | P: first-use-offer, offline-first-use-page | NR | NR | NR | NR | NR |
| AC-OFF-001.4 local unlock after restart | P: unlock-before-data, wrong-pin, setup | NR | NR | NR | NR | NR |
| AC-OFF-002.1 pipeline as last loaded | P: offline-pipeline (80/5/0/0 cards, empty column included) | NR | NR | NR | NR | NR |
| AC-OFF-002.2 viewed lead: fields, history, notes, activities | P: viewed-lead | NR | NR | NR | NR | NR |
| AC-OFF-002.3 unseen lead unavailable | P: unseen-lead | NR | NR | NR | NR | NR |
| AC-OFF-002.4 may be out of date | P: stale-indicator | NR | NR | NR | NR | NR |
| AC-OFF-002.5 more pages need a connection | P: pipeline-more-needs-connection, history-more-needs-connection | NR | NR | NR | NR | NR |
| AC-OFF-003.1 daily actions pending and shown | P: edit-pending, stage-pending, note-pending, activity-schedule-edit-complete | NR | NR | NR | NR | NR |
| AC-OFF-003.2 local validation | P: local-validation | NR | NR | NR | NR | NR |
| AC-OFF-003.3 marked not yet synced | P: edit-pending, note-pending | NR | NR | NR | NR | NR |
| AC-OFF-003.4 kept across close and restart | P: pending-survive-kill, pending-survives-upgrade | NR | NR | NR | NR | NR |
| AC-OFF-003.5 pending, not saved on the server | P: edit-pending ("Pending sync") | NR | NR | NR | NR | NR |
| AC-OFF-003.8 local save failure | **NR**: Chrome ignores the DevTools quota override. L: LocalSaveError tests (WO-3 protected store, WO-8 lead edit, WO-9 note) | NR | NR | NR | NR | NR |
| AC-OFF-004.1 sync without the rep acting | P: synced-automatically, pending-survives-upgrade | NR | NR | NR | NR | NR |
| AC-OFF-004.2 in order | P: applied-in-order (receipts 1–10, 12 in sequence), notes-and-activities-on-server | NR | NR | NR | NR | NR |
| AC-OFF-004.4 lost reply, exactly once | P: lost-reply-applied-once (first reply failed after the server applied it; one note on the server) | NR | NR | NR | NR | NR |
| AC-OFF-004.5 everything saved | P: conflict-replaced-all-saved | NR | NR | NR | NR | NR |
| AC-OFF-004.6 dependents of a blocked change wait | P: dependent-of-blocked-waits ("Waiting until … is reviewed.") | NR | NR | NR | NR | NR |
| AC-OFF-004.12 expired change | **NR** (needs receipts past retention). L: WO-6 coordinator and WO-10 review tests ("already processed"), WO-13 retention tests | NR | NR | NR | NR | NR |
| AC-OFF-005.1 deleted lead: which and why | P: review-notified, failures-kept-with-reason ("The lead was deleted on the server.") | NR | NR | NR | NR | NR |
| AC-OFF-005.2 permission lost: which and why | P: denied-not-applied, failures-kept-with-reason ("You no longer have access to this lead.") | NR | NR | NR | NR | NR |
| AC-OFF-005.3 login expired: sign in, resume | P: login-expired-asks-sign-in, resumed-after-sign-in | NR | NR | NR | NR | NR |
| AC-OFF-005.4 failed change kept | P: failures-kept-with-reason | NR | NR | NR | NR | NR |
| AC-OFF-005.5 independent changes continue | P: failures-kept-with-reason, synced-automatically (rep1's other lead applied) | NR | NR | NR | NR | NR |
| AC-OFF-006.1 server-only shown unavailable | P: server-only-unavailable (New, Won and Archive disabled; "Offline: limited editing") | NR | NR | NR | NR | NR |
| AC-OFF-006.2 explained when tried | P: server-only-explained (read-only field: "Changing this needs a connection."). See observation O1 | NR | NR | NR | NR | NR |
| AC-OFF-006.3 available again | P: server-only-back | NR | NR | NR | NR | NR |
| AC-OFF-007.1 never more than online | P: switch-user-sees-nothing | NR | NR | NR | NR | NR |
| AC-OFF-007.2 next user sees none of the first's data | P: switch-user-sees-nothing, switch-user-offline | NR | NR | NR | NR | NR |
| AC-OFF-007.3 lost access drops the copy | P: lost-access-copy-removed | NR | NR | NR | NR | NR |
| AC-OFF-007.4 logout clears visible copies | P: cross-tab-logout (after D6) | NR | NR | NR | NR | NR |
| AC-OFF-007.5 other user can't read or replay | P: other-user-pending-unreadable | NR | NR | NR | NR | NR |
| AC-OFF-007.6 same user recovers retained work | P: same-user-recovers-work | NR | NR | NR | NR | NR |
| AC-OFF-008.1 conflict retained | P: conflict-not-overwritten | NR | NR | NR | NR | NR |
| AC-OFF-008.2 viewed, server and proposed values | P: conflict-review-values (30,000 / 33,000 / 31,000) | NR | NR | NR | NR | NR |
| AC-OFF-008.3 non-conflicting fields sync | **NR** on the device (no partial-conflict lead in the journeys). L: WO-13 partial-conflict tests, WO-10 review tests | NR | NR | NR | NR | NR |
| AC-OFF-008.4 independent changes sync | P: synced-automatically while the conflict was held | NR | NR | NR | NR | NR |
| AC-OFF-008.5 no silent overwrite | P: conflict-not-overwritten | NR | NR | NR | NR | NR |
| AC-OFF-008.6 server, mine or replacement | P: conflict-review-values (all three offered), conflict-replaced-all-saved (replacement 32,000 saved) | NR | NR | NR | NR | NR |
| ADR-005 no session, cache or recovery secret stored | P: storage-scan-locked, storage-scan-unlocked, storage-scan-rep2 (PINs, both reps' cache secrets, recovery secrets) | NR | NR | NR | NR | NR |
| Upgrade: module upgrade and password change | P: pending-survives-upgrade (registry hash changed, signed in with the new password, PIN unlock, note synced), offline-launch-after-upgrade | NR | NR | NR | NR | NR |

## Limits (documented, not defects)

- **Site data deleted, eviction, device lost.** Unsynced changes on that browser are gone. Measured by site-data-deletion-limit:
  - after the deletion, offline launch gives the browser's own "This site can't be reached";
  - online, the CRM offers "Use offline" again;
  - the pending change (12,600) never reached the server (still 12,000);
  - the browser's enrollment stays active on the server until an administrator revokes it in the user's Offline Access list.
- **iPhone Safari tab:** script-written storage may be deleted after about 7 days without a visit; the Home Screen app isn't affected. Each has its own storage and its own setup.
- **HTTPS:** service workers, and so offline launch, need HTTPS (or `localhost`). Phones must reach the server over HTTPS.
- **A brand-new device** that never opened Odoo has no service worker, so offline it shows the browser's own error page, not Odoo's offline page. AC-OFF-001.3 applies from the first Odoo visit.

## Observations for follow-up (no requirement failed)

- **O1 (WO-12):**
  - disabled server-only buttons (Won, Lost, cog items) have no hover text;
  - the explanation appears on read-only fields, and when a delete or archive is attempted (managers);
  - adding "Needs a connection" hover text to disabled controls would make AC-OFF-006.2 explicit everywhere.
- **O2 (Odoo core):** in an offline session after a restart, the page's inline `reloadMenus` script logs "Failed to fetch". Nothing visible breaks.
- **O3:** offline, "Load more" (pipeline) and "Load More" (history) are disabled by Odoo's offline mode. The explanation is the systray "· reconnect for more" and its tooltip.
- **O4 (harness):** a background tab in headless Chrome doesn't render (no animation frames), so menus open only in the foreground tab. Its state is read directly instead.

## Regression (existing frontend tests, unchanged)

The 12-chunk hoot runner, with the fixes in place. Results match the known baselines; no new failure:

- **@web:** 6605 passed. 4 known failures (code_editor undo, sortable per-axis scrolling, barcode crop overlay, daterange width).
- **@mail:** 1643 passed. 6 known failures (5 WebRTC call tests, html_mail_field icon).
- **@crm:** 121 passed, 117 before WO-14. The regression tests of D1–D6 are 4 new tests (D1, D2, D4, D6) and 2 extended ones (D3, D5).

No new dependency: the harness uses Node's built-in `fetch` and `WebSocket` and the installed Chrome.
