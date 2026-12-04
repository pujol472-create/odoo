<!--lint disable no-undefined-references strong-marker-->

# Implementation Plan: WO-14

**Work Order:** WO-14 — Verify browser and device offline scenarios
**Created At (UTC):** 2026-12-04T15:56:56Z

## Summary

The integrated CRM Offline Mode is verified in a real browser against a real Odoo server, the real service worker and real browser storage. Five scripted journeys, the way a sales rep works, run on desktop Chrome. Every check is recorded with its evidence, failures included. Targets that can't be driven from this machine (Android Chrome, iPhone Safari as a tab and as a Home Screen app, Edge, desktop Safari) are recorded as not run, with a runbook for running them on the devices. Defects found go back to their owning work orders as separate fixes. They are not folded into the verification.

## Code Reuse And Package Structure

**Reused:**
- The WO-11 end-to-end approach (`.sw-factory/WO-11/evidence/e2e/run_launch_chrome.mjs`):
  - Chrome over the DevTools protocol;
  - storage dumps and the secret scan;
  - server start and stop.

  It is generalized into a library.
- The existing frontend suites (`@crm`, `@mail`, `@web` hoot), run unchanged through the chunk runner.
- The WO-13 server tests stay the backend layer.

**Created (verification layer, `.sw-factory/WO-14/evidence/`):**
- `harness/lib.mjs`:
  - `Server`: an Odoo server on a port; a second instance on another port, same database, plays the office;
  - `Browser` / `Tab`: Chrome lifecycle (graceful close, kill), CDP helpers;
  - sign-in, unlock, prepared owners, the storage scan.
- `harness/prepare_data.py`: fixtures (two sales reps, their leads, chatter history longer than a page, an activity, a 90-card column), plus a reset of earlier enrollments.
- `harness/run_device_scenarios.mjs`: journeys J1–J5.
- `results/chrome-desktop-scenarios.json`: the recorded run.
- `device-matrix.md`: scenario × target, with results and gaps.
- `device-runbook.md`: how to run the same scenarios on phones, Edge and Safari.

**No new dependencies:** Node's built-in `fetch` and `WebSocket`, and the installed Chrome.

## Components And Flow

- **Network loss on the device** = the Odoo server stopping, plus the `offline` / `online` events a device fires when its network changes.
- **Restart** = the browser quits, or is killed, and relaunches with the same profile.
- **Login expiry** = the server's session files are deleted.
- **Lost reply** = the DevTools Fetch domain fails the first `/crm/offline/replay` response after the server processed it.
- **J1 (rep1):**
  - first use: installability, the never-set-up offline page, setup;
  - viewing online, preparation;
  - restart offline: unlock page, wrong then right PIN;
  - offline viewing: pipeline, stale and partial indicators, unseen lead, viewed lead, older history;
  - server-only gating; offline work (fields, stage, note, validation, schedule–edit–complete);
  - a dependency chain on a lead about to be deleted;
  - kill offline (pending kept), secret scan;
  - office changes (conflict, deletion, reassignment);
  - reconnect: automatic sync, order, server effects, review (values, reasons), lost-access copies removed, features back.
- **J2:** login expiry (sign-in prompt, resume) and a lost reply (applied exactly once).
- **J3:**
  - two tabs, logout in one;
  - rep2 on the same browser: nothing of rep1 visible, rep1's pending work unreadable;
  - rep2 offline restart lists only rep2;
  - rep1 back: restores with a new PIN, the kept conflict is resolved with a replacement value, "everything is saved".
- **J4:** a change pending across a module upgrade and a password change; offline launch after the upgrade.
- **J5:** storage quota exhausted during a save (DevTools quota override); site data deleted with a change pending (the documented limit).

## Steps

1. **Fixtures and harness library**: `prepare_data.py`, `lib.mjs`.
2. **Journeys J1–J5**: `run_device_scenarios.mjs`. Each check records `{journey, id, acs, result, evidence}`; a journey stops at its first harness error, and the error is recorded.
3. **Run on desktop Chrome**: on a failure, find the root cause:
   - harness or timing: fix the harness;
   - product: a defect for the owning work order, fixed separately with a regression test, then the run is repeated.
4. **Regression**: `@crm`, `@mail` and `@web` hoot suites unchanged (chunk runner), compared with the known baselines.
5. **Matrix and runbook**: record actual results and gaps; do not mark unexecuted cases passed.

## Testing

- **The device run:**

  ```
  ODOO_DIR=~/dev/odoo ODOO_PYTHON=~/dev/odoo-runtime/venv/bin/python ODOO_DB=wo14_e2e OUT=../results node run_device_scenarios.mjs
  ```

  Run it from `evidence/harness`, against a database prepared with `-i crm,base_automation`.
- **Frontend regression:**
  - `/web:WebSuite.test_unit_desktop[@crm]`;
  - the 12 `@web` / `@mail` chunks.

  Baselines: @web 6605 passed with 4 known failures, @mail 1643 passed with 6 known failures.
- **Fixes to owning work orders** come with their own hoot regression tests in the existing `@crm` test files.
