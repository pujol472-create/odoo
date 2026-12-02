<!--lint disable strong-marker-->

# Implementation Plan: WO-9

**Work Order:** WO-9 — Enable offline notes and activities
**Sources:**
- WO-9 description;
- blueprint `crm offline mode`:
  - `#CrmOfflineAdapter` (Mail store integration; notes and activities; local references);
  - `CrmOfflineCommand` (activity creation resolves local references before dependents; done-and-schedule-next is two commands);
  - Integration Contracts (notes: internal-note semantics; activities: schedule, edit and complete as online; choices revalidated);
  - Confirmed Design Boundaries (activity scheduling uses cached, previously authorized types and assignees);
- WO-5 (`note_post`, `activity_schedule`, `activity_write`, `activity_done`, `local_ref`), WO-6 (`onResult`), WO-7 (chatter snapshots), WO-8 (pending set).

## Scope

The browser Mail/CRM mutation adapter only, in `crm`. Excluded:
- outgoing email (messages to followers), attachments, recipient discovery;
- the complete-and-schedule-next wizard, deleting activities;
- backend logic, sync orchestration.

## Design

One module, `crm/static/src/offline/crm_offline_mail.js`, applied to `crm.lead` threads and activities while an owner store is attached. Each operation stores a command first and then shows its result as pending:
- **Notes:** `Thread.post`, when offline or when the post loses the connection.
  - It records a `note_post` command, `{body, partner_ids}` from the composer's own post parameters. Mentions are only partners the composer already resolved, and the server keeps only readable ones.
  - The note appears at once as a pending message (`isPending`) by the rep, with the note subtype.
  - A "Send message", or attachments, needs a connection.
  - The composer keeps the text and re-enables when a note is refused or can't be saved on the device (`CrmOfflineNotSavedError`, handled in a `Composer.processMessage` patch).
- **Schedule:** when offline, `Store.scheduleActivity` for one lead opens `CrmOfflineActivityDialog` instead of the server wizard, which can't load offline.
  - The choices are the activity types already loaded in the mail store, and as assignees the rep and users already seen on activities. With no cached type, scheduling needs a connection.
  - Local checks: a type and a valid due date are required.
  - The result is an `activity_schedule` command, with the activity shown at once under a temporary id (its local reference).
- **Edit:** `Activity.edit` for a lead activity, when offline or when the activity is still local, opens the same dialog. The changed fields go into an `activity_write` command with baselines. A local activity is targeted by `local_ref` with a dependency.
- **Complete:** `Activity.markAsDone`, when offline, when the connection is lost or when the activity is local, records an `activity_done` command (feedback).
  - The activity leaves the list and a pending "done" note appears.
  - The command depends on the activity's earlier pending commands, so a repeated completion intent is one command.
  - Attachments on completion need a connection.
- **Lead pending marks:** activity commands carry `target.lead_id`, so WO-8's pending marks include them.
- **Snapshots** (extends WO-7): `fetchThreadData(['activities'])` saves the lead's loaded activities online and restores them offline.
- **Restore after a reload:**
  - pending notes are re-projected after `fetchNewMessages`;
  - after `fetchThreadData`, pending schedules, edits and completions are re-projected from the stored commands.
- **Reconcile:** WO-6 `onResult`, for an applied mail command (or an expired one, via `onRefresh`), drops the projections and reloads the lead's messages and activities from the server (authoritative ids and results). A conflict stays shown as pending until it is reviewed (WO-10).
- **Offline controls** (added in review): Odoo's generic offline mode disables every button not marked `data-available-offline`. On a lead's chatter, Log note, Activity, the note composer's Log, and an activity's Done (with its popover's Done and Discard) and Edit are marked available offline. Send message, attachments, Done & Schedule Next and the kanban/list activity widget stay disabled.
- **Pending marks** (added in review): notes, and activities scheduled or edited offline, show a "Pending sync" badge until reconciled.
- **Failure:** a `LocalSaveError` or locked store becomes `CrmOfflineNotSavedError` ("could not be saved on this device"). The input is kept: the dialog stays open, or the composer keeps its text.

## Files

1. `crm/static/src/offline/crm_offline_mail.js` (new): patches, commands, projections, restore, reconcile, error handler.
2. `crm/static/src/offline/crm_offline_mail.xml` (new, added in review): offline-available chatter controls and "Pending sync" badges.
3. `crm/static/src/offline/crm_offline_activity_dialog.js` and 4. `.xml` (new).
5. `crm/static/src/offline/crm_offline_snapshots.js`: `saveActivities` / `readActivities`.
6. `crm/static/src/offline/crm_offline_leads.js`: pending marks include `target.lead_id`.
7. `crm/static/src/offline/crm_offline_sync_plugin.js`: `onResult` and `onRefresh` → reconcile; `onDenied` resolves the lead of activity targets.
8. `crm/static/src/offline/crm_offline_sync.js`: `onRefresh` also receives the command.
9. `crm/static/tests/crm_offline_mail.test.js` (new).

## Tests

Mail store, dialog and a lead form's chatter in hoot, with `mockOffline` and a real store:
- the lead chatter offline: log a note, complete a server activity from its popover, schedule then edit an activity, with "Pending sync" marks; Send message stays disabled;
- a note offline: a `note_post` command, a pending message shown, and the input refused for messages and attachments;
- schedule: a command, a projected activity, and the type and date checks;
- a local activity edited, then completed: the dependency chain uses `local_ref`;
- a server activity completed offline: a command and the projection;
- a repeated completion is one command;
- reopening restores the pending projections;
- a failed local save keeps the input;
- online, behaviour is unchanged;
- activities are snapshotted and restored offline;
- reconcile on `onResult`; a conflict stays shown;
- a note whose sending loses the connection is kept on the device.
