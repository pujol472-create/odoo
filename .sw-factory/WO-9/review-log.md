<!--lint disable strong-marker-->

# Review Log: WO-9

**Work Order:** WO-9 — Enable offline notes and activities
**Initialized At (UTC):** 2026-12-02T21:16:44Z

This file records review and verification rounds. Append new rounds; do not overwrite prior rounds.

---

## Round 1

**Reviewer:** run inline on 2026-12-02 by the implementing agent; no review subagent was spawned.
**Change set:** branch `wo-9-notes-activities`, built on `wo-8-lead-edits`, at the point where the model-level tests passed (10/10).

### Requirements Alignment

**Blocking:**
- **B1 (AC-OFF-003.1, not reachable in the real UI):** Odoo's generic offline mode disables every button not marked `data-available-offline`. On a lead's chatter that included Log note, Activity, the composer's Log, and an activity's Done and Edit, so the offline notes and activities could not be used from the screen. The tests called the model methods directly and did not show this.
- **B2 (AC-OFF-003.3 and 003.5, pending marks):** activities scheduled or edited offline looked confirmed. Notes showed Mail's "sending" spinner rather than "not yet synced".

**Advisory:** none.

### Blueprint Alignment

**Blocking:**
- **B3 (reconcile after sync):**
  - `onResult` also dropped the projection on a `conflict`, although the command stays in the store for review and is shown again after a reload.
  - An `expired` mail command kept its stale projection.

**Advisory:**
- **A1:** `onDenied` ignored activity targets (`target.lead_id`), so a denied activity command didn't forget the lead's snapshot.

### Architecture And Conventions

**Blocking:**
- **B4 (restore):**
  - Repeated chatter loads could project a second "done" note for the same completion.
  - A done note was lost when Mail cleared the message list (a thread with no saved messages), because only `note_post` was re-projected.

**Advisory:** none.

### Tests And Build

**Commands run:** `[@crm/crm_offline_mail]` gives 10/10 (model level only, see B1).

**Blocking:** see B1: no test went through the chatter UI.

### User-Facing Verification

**Skipped:** no.

**Evidence:** the review found B1 by reading the offline plugin's UI gating against the chatter templates.

### Security, Privacy, And Data Safety

**Skipped:** no.

**Blocking:** none.

**Advisory:**
- **No plaintext copy:** notes and activity changes are stored only as encrypted commands (WO-3). Activity snapshots go into the encrypted lead bundle (WO-7).

### Round 1 Verdict

- Total blocking: 4
- Total advisory: 1
- Files reviewed: 10
- **Verdict:** CHANGES_REQUESTED

**Fixes:**
- **B1:**
  - `crm_offline_mail.xml` marks those lead-chatter controls available offline, only for `crm.lead` while CRM offline data is attached.
  - Send message, attachments, Done & Schedule Next and the kanban/list activity widget stay disabled.
  - A lead-form chatter test was added. A mutation run with the opt-ins removed fails it.
- **B2:** a reactive `pendingSync` set shows a "Pending sync" badge on the note (instead of the spinner) and on the activity, until reconciled.
- **B3:**
  - Reconcile only `applied`, and `expired` via `onRefresh`, which now also receives the command.
  - A conflict stays shown.
- **B4:** the already-projected note record is reused and never duplicated.
- **A1:** `onDenied` resolves the lead from `target.lead_id`.

---

## Round 2

**Reviewer:** run inline on 2026-12-02 by the implementing agent; no review subagent was spawned.
**Change set:** branch `wo-9-notes-activities`, built on `wo-8-lead-edits`. 10 files.
- **New:**
  - `crm/static/src/offline/crm_offline_mail.js` / `.xml`;
  - `crm/static/src/offline/crm_offline_activity_dialog.js` / `.xml`;
  - `crm/static/tests/crm_offline_mail.test.js`.
- **Modified:**
  - `crm_offline_snapshots.js` (activities in the lead bundle);
  - `crm_offline_leads.js` (pending marks from `target.lead_id`);
  - `crm_offline_sync_plugin.js` (`onResult`, `onRefresh`, `onDenied`);
  - `crm_offline_sync.js` (`onRefresh` gets the command).

### Requirements Alignment

**Blocking:** none. Round 1's B1 and B2 are fixed.

**Evidence** (tests in `crm_offline_mail.test.js`: a real lead form chatter, the mail store and the offline dialog, `mockOffline`, a real store):
- **AC-OFF-003.1 (recorded as pending and shown at once):**
  - on the lead chatter offline, Log note → a `note_post` command, with the note shown at once;
  - Done from the activity popover → `activity_done`, with the activity gone and a "done" note shown;
  - Activity → the offline dialog → `activity_schedule`, with the activity shown;
  - Edit → `activity_write`.
- **AC-OFF-003.2 (offline validation):**
  - the dialog requires a type and a valid due date before accepting;
  - the choices are only types and assignees already loaded, and with none cached, scheduling needs a connection;
  - messages to followers and attachments are refused with the input kept.
- **AC-OFF-003.3 and 003.5 (marked not yet synced, pending server validation):**
  - a "Pending sync" badge on the note and on the activity, with a tooltip saying the server checks it later;
  - the lead's form badge (WO-8) also counts activity commands;
  - the marks clear only when the command is applied.
- **AC-OFF-003.4 (kept across close and restart):**
  - commands are durable (WO-3);
  - after a reload, pending notes, schedules, edits and completions are projected again from the store (tested);
  - the lead's loaded activities are kept in its offline bundle and shown offline (tested through `fetchThreadData`).
- **AC-OFF-003.8 (local save failure identified):**
  - a `LocalSaveError` or a locked store gives "could not be saved on this device";
  - the composer keeps its text, and the dialog stays open with the input kept (both tested).
- **Repeated completion intent:** one `activity_done` command (tested).

### Blueprint Alignment

**Blocking:** none. Round 1's B3 is fixed.

**Evidence:**
- **`#CrmOfflineAdapter` (Mail):** only internal notes and activity schedule, edit and complete, through the WO-5 command contract (the payload keys match the server allowlist).
- **Local references:** an activity scheduled offline is targeted by `local_ref`. The edit and the completion depend on the schedule and on each other (tested).
- **Reconcile:** applied or expired → projections dropped and the chatter reloaded from the server; a conflict stays shown for review (WO-10).
- **Choices:** cached and previously authorized; the server revalidates them at replay (WO-5).

**Advisory:**
- **Out of scope:** complete-and-schedule-next, deleting activities and the kanban/list activity widget stay online-only, and their buttons stay disabled offline. General gating of other actions is WO-12.

### Architecture And Conventions

**Blocking:** none. Round 1's B4 is fixed (a restored note is reused, never duplicated).

**Advisory:**
- **Patches on Mail's model and component methods**, gated on `crm.lead` while CRM offline data is attached:
  - `Thread.post` / `fetchNewMessages` / `fetchThreadData`;
  - `Activity.markAsDone` / `edit`;
  - `Store.scheduleActivity`;
  - `Composer.processMessage`;
  - getters on Chatter, Composer, Activity, ActivityMarkAsDone and Message.
  - The module imports Mail's web patches first, so the CRM patch wraps them.
- **Owl 3:** `t-model.proxy` in the dialog, and `t-out` throughout.
- **Formatting:** Prettier 2.8.8.

### Tests And Build

**Commands run:**
- **WO-9:** `[@crm/crm_offline_mail]` gives **12/12**. `[@crm]` gives **89/89** (`evidence/hoot-wo9-crm.log`).
- **Mutation checks** (all detected, then reverted):
  - removing the chatter opt-ins fails the chatter test;
  - disabling the activity restore fails two tests;
  - removing the lost-connection fallback fails the note test.
- **Regression** (`evidence/regression-summary.txt`):

```
@web   6605 passed / 4 failed (the same 4 pre-existing UI failures)
@crm   89 passed
@mail  1643 passed / 6 failed (the same 6 pre-existing failures: 5 WebRTC, html_mail_field icon)
```

**Blocking:** none.

**Advisory:**
- **Hoot limit:** hoot can't edit or clear an empty `<input type=date>` (`valueAsDate` is null), so the test sets that input directly.
- **Test mock:** the test's lead mock flags `has_activities` itself, because Mail's mock patch only covers `ServerModel`.

### User-Facing Verification

**Skipped:** no.

**Evidence:** a real lead form chatter in hoot, loaded online and then offline:
- Send message is disabled;
- Log note and its Log button work, and the note shows "Pending sync";
- Done in the activity popover;
- Activity opens the offline dialog, the schedule is saved, then Edit works.

A device run belongs to WO-14.

### Security, Privacy, And Data Safety

**Skipped:** no.

**Blocking:** none.

**Advisory:**
- **Encrypted storage:** notes, activity changes and activity snapshots are stored only in the encrypted owner store (WO-3/WO-7).
- **Note HTML:** a pending note shows the rep's own composer HTML locally. The server sanitizes it on replay (`message_post`). The dialog's note is escaped text.
- **Mentions:** limited to partners the composer already resolved. The server keeps only readable ones (WO-5).

### Round 2 Verdict

- Total blocking: 0
- Total advisory: 7
- Files reviewed: 10
- **Verdict:** APPROVED

---

<!-- Subsequent rounds: copy the structure above and increment the round number. -->
