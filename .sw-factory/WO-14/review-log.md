<!--lint disable strong-marker-->

# Review Log: WO-14

**Work Order:** WO-14 — Verify browser and device offline scenarios
**Initialized At (UTC):** 2026-12-04T15:56:56Z

This file records review and verification rounds. Append new rounds; do not overwrite prior rounds.

---

## Round 1

**Reviewer:** run inline on 2026-12-04 by the implementing agent; no review subagent was spawned.

**Change set:** branch `wo-14-device-scenarios`, built on `wo-11-offline-launch`.
- **Verification layer** (`.sw-factory/WO-14/evidence/`):
  - `harness/lib.mjs`, `harness/run_device_scenarios.mjs`, `harness/prepare_data.py`;
  - `results/chrome-desktop-scenarios.json`;
  - `device-matrix.md`, `device-runbook.md`.
- **Fixes returned to their owning work orders** (separate commits), with regression tests:
  - WO-7: `crm_offline_snapshots.js`, `crm_offline_reads.js`, `crm_offline_reads.test.js`;
  - WO-9: `crm_offline_mail.js`, `crm_offline_mail.test.js`;
  - WO-11: `crm_offline_launch.js`, `crm_offline_launch.test.js`.

### Requirements Alignment

**Blocking:** none open. Defects D1–D6 (`device-matrix.md`) were found by the device run and broke these criteria:
- AC-OFF-002.2 (D1, D2);
- AC-OFF-002.3 (D3);
- AC-OFF-003.1 (D2, D4, D5);
- AC-OFF-007.4 (D6).

Each was traced to its root cause in the owning work order, fixed there with a regression test, and the whole device run was repeated: 47 passed, 0 failed, 1 not run.

**Advisory:**
- **A1 (honest gaps):**
  - not run on any target: AC-OFF-003.8 (Chrome ignores the DevTools quota override), AC-OFF-004.12 (needs receipts past retention), AC-OFF-008.3 (no partial-conflict lead in the journeys). The lower-layer tests that cover them are named in the matrix; none is marked passed.
  - not run at all: every scenario on Edge, desktop Safari, Android Chrome, iPhone Safari (tab) and the iPhone Home Screen app. They need the devices (runbook provided).
- **A2 (O1, WO-12):** disabled server-only buttons have no hover text. AC-OFF-006.2 is met by the read-only fields' explanation and the archive and delete paths. Hover text on disabled controls would make it explicit. Recorded for the owner; nothing changed here.

### Blueprint Alignment

**Blocking:** none.

**Advisory:**
- The fixes stay inside the existing components:
  - snapshots (`#CrmOfflineAdapter` read side);
  - chatter adapter;
  - `#CrmOfflineBootstrap`.
- D5 adds the `crm.stage` list to the sealed boot data. The data is non-secret and owner-sealed, like the views (ADR-005).
- D6 uses the keyring's existing cross-tab lock contract ("tabs must drop their in-memory DEK and visible data on lock").

### Architecture And Conventions

**Blocking:** none.

**Advisory:**
- **A3 (fixed in this round):** the new cause-chain walk of the unavailable handler had no bound; a circular `cause` would loop forever. It now stops after 10 links.
- The snapshot lock uses the shared `withExclusiveLock`, one name per owner, as the queue and sync locks do. Locked callbacks call only the store, never the sync or queue locks, so no lock cycle is possible.
- `plainStoreData` drops only non-field values (functions, promises, live records, arrays of live records); relational fields are already plain references in `toData`.

### Tests And Build

**Commands run:**
- **Device run:** `node run_device_scenarios.mjs` against `wo14_e2e`, desktop Chrome 156. Result: 47 passed, 0 failed, 1 not run. Earlier runs failed on D1–D6 and on harness timing (recorded below).
- **`/web:WebSuite.test_unit_desktop[@crm]`:** 121 passed (117 before; 4 new tests, 2 extended).
- **The 12-chunk @web/@mail/@crm regression:**
  - @web: 6605 passed, 4 known failures;
  - @mail: 1643 passed, 6 known failures;
  - @crm: 121 passed.

  These are the known baselines exactly.
- **Prettier:** check on the changed JS files.

**Blocking:** none.

**Advisory:** harness issues found and fixed during the runs, none of them product behaviour:
- the headless 800×600 window collapsed the stage bar;
- visits left before the chatter loaded;
- a background tab doesn't render menus;
- DevTools calls had no timeout, so a missing answer stalled the run.

### User-Facing Verification

**Skipped:** no.

**Evidence:**
- The whole verification is the rep's real path in a real browser, with a real server, service worker and storage. Restarts, kills, server stops, an office server changing data, expired logins, a lost reply, a second tab, a second rep, a module upgrade and a password change, and site-data deletion.
- Each check carries its evidence in `results/chrome-desktop-scenarios.json`, summarized in `device-matrix.md`.

### Security, Privacy, And Data Safety

**Skipped:** no.

**Blocking:** none.

**Advisory:**
- **Storage scans:** run with rep1 locked, rep1 unlocked, and rep2. They found no PIN, no cache secret of either rep and no recovery secret.
- **Second rep:** rep2 saw none of rep1's data, online or offline, and couldn't list rep1's commands.
- **Site-data deletion:** it leaves the browser's enrollment active on the server until an administrator revokes it. This is documented as a limit.
- **Fixtures:** they use test users only.

### Round 1 Verdict

- Total blocking: 0 open (D1–D6 fixed in their owning work orders and verified by the repeated run)
- Total advisory: 3 (A1 gaps recorded, A2 for WO-12, A3 fixed)
- Files reviewed: 13
- **Verdict:** APPROVED

---

<!-- Subsequent rounds: copy the structure above and increment the round number. -->
