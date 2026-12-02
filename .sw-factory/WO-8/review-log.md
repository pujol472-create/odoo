<!--lint disable strong-marker-->

# Review Log: WO-8

**Work Order:** WO-8 — Enable offline lead edits and stages
**Initialized At (UTC):** 2026-12-02T20:42:31Z

This file records review and verification rounds. Append new rounds; do not overwrite prior rounds.

---

## Round 1

**Reviewer:** run inline on 2026-12-02 by the implementing agent; no review subagent was spawned.
**Change set:** branch `wo-8-lead-edits`, built on `wo-7-snapshots`. 6 files.
- **New:**
  - `crm/static/src/offline/crm_offline_leads.js` / `.xml` / `.scss`;
  - `crm/static/tests/crm_offline_leads.test.js`.
- **Modified:**
  - `crm/static/src/views/check_rainbowman_message.js` (offline guard);
  - `crm/static/src/offline/crm_offline_sync_plugin.js` (pending-mark refresh).

### Requirements Alignment

**Blocking:** none.

**Evidence** (tests in `crm_offline_leads.test.js`, real lead form and CRM kanban, `mockOffline`, real store):
- **AC-OFF-003.1 (recorded as pending and shown at once):**
  - a form save offline creates a `lead_write` command (payload, baseline, companies);
  - the field shows the new value and the record is no longer dirty;
  - a kanban drag to another stage creates one command, and the card stays in its new column.
- **AC-OFF-003.2 (offline validation before accepting):**
  - the relational model's checks (required fields, parsing) run first;
  - the adapter refuses new leads and fields outside the six offline fields, and keeps the input.
- **AC-OFF-003.3 and 003.5 (marked not yet synced, pending server validation):**
  - a "Pending sync" badge next to the form's status indicator, with a tooltip saying the server checks it later;
  - `o_crm_offline_pending` on the kanban card;
  - the marks are rebuilt from the store after a restart.
- **AC-OFF-003.4 (kept across close and restart):** commands are durable (WO-3), and the optimistic values go to WO-7's `localChanges`, overlaid on offline reads.
- **AC-OFF-003.8 (local save failure identified):**
  - a `LocalSaveError`, or a locked store, gives a "could not be saved on this device" notification;
  - the form stays dirty with the input kept, and a failed drag puts the card back;
  - a locked store never falls back to the legacy plaintext queue (tested).

### Blueprint Alignment

**Blocking:** none.

**Evidence:**
- **`#CrmOfflineAdapter`:**
  - only `name`, `description`, `expected_revenue`, `date_deadline`, `priority` and `stage_id`;
  - local validation, with server validation shown as pending;
  - unsupported fields and operations stay online-only;
  - post-save online-only effects are isolated: the resequence is skipped and rainbowman is not asked offline.
- **The local projection is updated only after durable acknowledgment:** `addCommand` resolves first.
- **Ordering:** each edit depends on the lead's previous pending edit, so edits apply in order and wait behind a held one (WO-6).

**Advisory:**
- **Status-bar buttons:** the form's stage status bar is a set of buttons, which Odoo's generic offline mode disables. They are marked available offline only for `crm.lead`'s `stage_id`, and only while CRM offline data is attached. The general gating of other CRM actions is WO-12.
- **Onchanges:** field onchanges can't reach the server offline and are not emulated (ADR-006). Server validation still applies at replay (WO-5).

### Architecture And Conventions

**Blocking:** none.

**Advisory:**
- **One integration point:** the relational model's existing offline fallback (`Record._offlineSave`) is patched for `crm.lead`. The single-save and kanban multi-save paths both use it; the multi-save wrapper awaits the durable saves and returns `false` to revert a failed move.
- **Small patches:**
  - `DynamicList._resequence` swallows `ConnectionLostError` for `crm.lead` only;
  - `FormController` gets a getter;
  - `KanbanRecord.getCardClasses` adds the pending class;
  - `StatusBarField` gets a template attribute.
- **Formatting:** Prettier 2.8.8.

### Tests And Build

**Commands run:**
- **WO-8:** `[@crm/crm_offline_leads]` gives **10/10**. With the other offline suites: `[@crm/crm_offline_leads,@crm/crm_offline_reads,@crm/crm_offline_sync,@crm/crm_offline_store]` gives **50/50**.
- **Regression** (`evidence/regression-summary.txt`, run in chunks because of memory pressure on the Mac):

```
WO-8 regression, 2026-12-02, Odoo 20.0, headless Chrome 156, DB wo5_test
(run in chunks: memory pressure on the Mac kills headless Chrome in long single runs)

@web   6605 passed / 4 failed, the same 4 pre-existing UI failures as WO-3/6/7:
       code_editor undo, sortable per-axis scrolling, barcode crop overlay, daterange width
       chunks: core 591+420+833, webclient 470, search/model/fields 420, views 3226+269,
               interactions/l10n/libs/modules/polyfills/public 271, env/reactivity/t_custom_click 26,
               mock_server/helpers 79
@crm   77 passed (includes the offline suites: leads 10, reads 12, sync 16, store 12)
@mail  1492 passed / 6 failed (discuss 588/5, rest 904/1): the same 6 pre-existing failures as
       the WO-7 baseline (5 WebRTC call tests, html_mail_field inline icon).
```

**Blocking:** none.

### User-Facing Verification

**Skipped:** no.

**Evidence:** a real lead form and CRM kanban in hoot:
- edit, save, badge, then a second edit;
- a stage change from the status bar;
- the refusals and the failure notification;
- a drag and a failed drag.

A device run belongs to WO-14.

### Security, Privacy, And Data Safety

**Skipped:** no.

**Blocking:** none.

**Advisory:**
- **No plaintext copy:** while CRM offline data is attached, lead saves never go to the legacy plaintext `orm-to-sync` queue (WO-1 finding F3). They are protected, or refused.
- **Payloads:** only the changed fields and their baselines are stored, encrypted (WO-3).

### Round 1 Verdict

- Total blocking: 0
- Total advisory: 4
- Files reviewed: 6
- **Verdict:** APPROVED

---

<!-- Subsequent rounds: copy the structure above and increment the round number. -->
