<!--lint disable strong-marker-->

# Implementation Plan: WO-10

**Work Order:** WO-10 — Implement conflict and failure review
**Sources:**
- WO-10 description;
- blueprint `crm offline mode`:
  - `#CrmOfflineConflictReview` (original / server / proposed values; keep conflicting intent and dependent work pending; submit resolved intent through server validation);
  - `CrmOfflineCommand` (identity and payload stable; a dropped command is sent as a discard);
  - REQ-OFF-005 and REQ-OFF-008 key contracts;
  - ADR-003;
  - Confirmed Design Boundaries (keep server cancels only the superseded field intent; reapply and replacement are new validated intent);
- WO-5 replies:
  - `conflict` with `conflicts {field: {baseline, server, proposed}}`, `applied_fields`, `server_values`;
  - failure outcomes `invalid` / `denied` / `missing` / `mismatch`, all with final receipts;
  - a dependency whose receipt is not `applied` blocks for good;
- WO-6 coordinator statuses and notices; WO-8 and WO-9 adapters.

## Scope

Browser recovery UI and the client-side resolution logic in `crm`. Excluded: server conflict detection and validation, queue scheduling, storage cryptography, app unlock.

## Design

**Review model** (`crm_offline_review.js`): reads the owner store's commands and the coordinator's notices.
- **Describe each change:**
  - operation and lead: "Edit of “Acme”", "Note on “Acme”", activity schedule, edit or completion;
  - the changed fields with their labels, and a reason per state:
    - conflict: "changed on the server since you viewed it"; an activity already done is its own reason;
    - deleted lead or activity;
    - permission lost;
    - validation message;
    - mismatch;
    - blocked: waiting for which change;
    - not yet synced because of a server error.
- **A denied change** hides the lead's name and its original and server values; only the rep's own input is shown.
- **The lead's name** is captured when the change is made, as local-only metadata (`command.local.label`), because the lead's offline copy is deleted on denial or deletion.

**Resolve a conflict** (one decision per conflicting field, applied together):
- **Keep server:** nothing is sent. The field's local overlay is dropped, so the view shows the server value. The superseded intent is cancelled.
- **Reapply mine / replacement:**
  - one new command on the same target, with payload `{field: value}` and baseline `{field: server value}`, so it applies unless the server changed again;
  - it goes through the normal sync and server validation;
  - the overlay shows the new value, pending.
  - A replacement is checked locally first: required title, number, valid date, known priority or stage.
- **Once every field is decided,** the conflict command is removed locally (its receipt is final). The fields the server already applied are shown as saved.

**Dismiss a failed change:** after review, it is removed locally (its receipt is final), and its overlay fields and its chatter projection are dropped. Failed work stays until the rep dismisses it.

**Dependents of a resolved or dismissed change:** they would stay blocked for good, so they are re-issued:
- each waiting dependent becomes a new command, with the same operation, target, payload, baseline and companies;
- its dependencies are the resolution commands, if any; `local.replaces` records the old id, so a retry never re-issues twice;
- the old command is discarded, which the coordinator sends to the discard route;
- a change that targets an activity whose schedule failed can never apply, so it is discarded with that schedule.

Independent pending work is never touched.

**Feedback** (`CrmOfflineSyncPlugin` and a systray item):
- **"All your offline changes are saved."** after a run that synced something and left nothing pending (AC-OFF-004.5).
- **"N offline changes need your review"** with a Review button, when a run leaves conflicts or failures.
- **Expired changes:** "A change was already processed; its result is no longer available" (AC-OFF-004.12), also listed in the review until dismissed.
- **Login expired:** a sticky "Sign in to sync your N pending changes" with a Sign in button (to `/web/login?redirect=…`). Pending work resumes when the same owner is attached and signed in again; another user never replays it.
- **Revoked enrollment:** a message.
- **Systray:** shows syncing, sign-in needed and the review count, and opens the review dialog. It is available offline.
- **Lead form:** a "Needs review" badge (WO-8's form badge) for a lead with a held change, which opens the review filtered to that lead.

## Files

1. `crm/static/src/offline/crm_offline_review.js` (new): describe, resolve, dismiss, re-issue dependents, repair; the lead form's "Needs review" getter.
2. `crm/static/src/offline/crm_offline_review_dialog.js` (new): the review dialog.
3. `crm/static/src/offline/crm_offline_review.xml` (new): the dialog template and the form badge.
4. `crm/static/src/offline/crm_offline_sync_status.js` and 5. `.xml` (new): systray status.
6. `crm/static/src/offline/crm_offline_sync_plugin.js`: notifications, sign-in prompt, open review, re-sync after a decision.
7. `crm/static/src/offline/crm_offline_sync.js`:
   - `local` stripped from the wire;
   - SAVED reports how many were synced;
   - expired notices carry the command;
   - `dismissNotice`, `refreshCounts`;
   - `syncLockName` (added in review: decisions change the queue under the sync lock).
8. `crm/static/src/offline/crm_offline_store.js`: `addCommand` accepts `local` (label, resolves, replaces), which is never sent.
9. `crm/static/src/offline/crm_offline_leads.js`: label on lead edits; the set of leads needing review; pending badge and kanban class.
10. `crm/static/src/offline/crm_offline_mail.js`: label on note and activity commands.
11. `crm/static/src/offline/crm_offline_snapshots.js`: `unsetLocalChanges`.
12. `crm/static/tests/crm_offline_review.test.js` (new); `crm_offline_sync.test.js`: the expired notice now carries the command.

## Tests

Hoot, with a real store, the coordinator against a scripted server, and the dialog mounted in the web client:
- **partial conflict:**
  - applied fields are shown as saved;
  - the conflicting field shows original, server and proposed values;
  - keep server sends nothing and removes the change and its overlay field;
- **reapply and replacement:**
  - a new command with the server value as its baseline;
  - the replacement is checked locally;
  - it syncs;
- **successive edits:** the second edit waits while the first is in review; after resolving, it is re-issued depending on the resolution (or on nothing), the old one is discarded, and both sync in order;
- **failures:**
  - deleted lead, permission lost (no lead name or server values shown) and validation rejection, each with its reason;
  - kept until dismissed;
  - dismissal drops the overlay and re-issues dependents;
  - independent work keeps syncing;
- **expired:** notice shown and dismissible;
- **login expired:** sign-in prompt; after the same owner signs in, sync resumes and everything is saved; another user never replays;
- **feedback:** "all saved" after a run that synced something, none for an empty run, and the review count in the systray.
