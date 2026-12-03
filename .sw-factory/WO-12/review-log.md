<!--lint disable strong-marker-->

# Review Log: WO-12

**Work Order:** WO-12 — Gate server-only CRM actions
**Initialized At (UTC):** 2026-12-03T16:06:59Z

This file records review and verification rounds. Append new rounds; do not overwrite prior rounds.

---

## Round 1

**Reviewer:** run inline on 2026-12-03 by the implementing agent; no review subagent was spawned.
**Change set:** branch `wo-12-gate-server-only`, built on `wo-10-conflict-review`. 4 files.
- **New:**
  - `crm/static/src/offline/crm_offline_gating.js` / `.xml`;
  - `crm/static/tests/crm_offline_gating.test.js`.
- **Modified:** `crm/static/tests/crm_offline_leads.test.js` (one WO-8 test now types the email online, since the field is read-only offline).

### Requirements Alignment

**Blocking:** none.

**Evidence** (tests in `crm_offline_gating.test.js`: a real lead form, kanban and list with `mockOffline` and a store attached; views flagged as visited so that Odoo would otherwise offer New offline):
- **AC-OFF-006.1 (server-only features shown as unavailable):**
  - New is disabled in the form, kanban and list, along with the kanban quick create and quick-add;
  - Archive and Delete are greyed out in the form and list action menus;
  - lead fields outside the six offline fields are read-only (contact, email);
  - the six offline fields stay editable;
  - the form shows "Offline: limited editing".
- **AC-OFF-006.2 (explained, not an error):**
  - deleting, archiving or restoring a lead by any path gives "… needs a connection." as a warning notification, through the error handler, never an error dialog;
  - a card's Delete explains at once, with no confirmation dialog;
  - a read-only field says "Changing this needs a connection.";
  - nothing is queued and the record is kept.
- **AC-OFF-006.3 (available again on reconnect):** New, the fields, the menu items and the hint all come back when the connection returns.
- **Pending input kept:** a value typed before the connection dropped is shown read-only, refused at save offline with the input kept (WO-8), then saved after reconnecting.

**Advisory:**
- **Disabled buttons:** a click on a button Odoo disables offline (Won, Lost, Send message and so on) does nothing, since disabled buttons receive no click. The explanation for those is the form's "Offline: limited editing" hint and the offline systray.
- **Other server calls:** a server call outside these paths still gets Odoo's generic "connection lost" notification.

### Blueprint Alignment

**Blocking:** none.

**Evidence:**
- **`#CrmOfflineAdapter`:** unsupported operations are disabled.
- **ADR-002:** the allowlist is WO-8's `OFFLINE_LEAD_FIELDS` plus the WO-9 chatter opt-ins.
- **REQ-OFF-006:** reconnect restores normal availability.
- **No plaintext legacy queue for leads:** the WO-1 F3 / ADR-005 gap for delete, archive and unarchive is closed, and lead saves were already covered by WO-8.

### Architecture And Conventions

**Blocking:** none.

**Advisory:**
- **Patches in `crm` only:** `OfflinePlugin.scheduleORM`, `FormController` / `KanbanController` / `ListController` (`getStaticActionMenuItems`, `isNewButtonAvailableOffline`), `Field` (read-only and tooltip) and `KanbanRecord.triggerAction`. All are gated on `crm.lead` with CRM offline data attached.
- **One patch object per class:** a first version shared one patch object across the three controllers, which re-bound `super`. Tests caught it during implementation.
- **Formatting:** Prettier 2.8.8.

### Tests And Build

**Commands run:**
- **WO-12:** `[@crm/crm_offline_gating]` gives **6/6**. `[@crm]` gives **106/106** (`evidence/hoot-wo12-crm.log`).
- **Mutation check:** without the choke point, the field lock, the menu and New flags, and the card guard together, 5 of the 6 tests fail; only the "unchanged elsewhere" test passes, as it should. Reverted.
- **Regression** (`evidence/regression-summary.txt`):

```
@web   6605 passed / 4 failed (the same 4 pre-existing UI failures)
@crm   106 passed
@mail  1643 passed / 6 failed (the same 6 pre-existing failures)
```

**Blocking:** none.

### User-Facing Verification

**Skipped:** no.

**Evidence:** the lead form, pipeline and list in hoot, offline and back online. Device runs belong to WO-14.

### Security, Privacy, And Data Safety

**Skipped:** no.

**Blocking:** none.

**Advisory:** while CRM Offline Mode is active, no lead operation reaches Odoo's plaintext `orm-to-sync` queue. Edits are protected commands (WO-8); delete, archive and restore are refused.

### Round 1 Verdict

- Total blocking: 0
- Total advisory: 4
- Files reviewed: 4
- **Verdict:** APPROVED

---

<!-- Subsequent rounds: copy the structure above and increment the round number. -->
