<!--lint disable strong-marker-->

# Review Log: WO-10

**Work Order:** WO-10 — Implement conflict and failure review
**Initialized At (UTC):** 2026-12-03T15:22:32Z

This file records review and verification rounds. Append new rounds; do not overwrite prior rounds.

---

## Round 1

**Reviewer:** run inline on 2026-12-03 by the implementing agent; no review subagent was spawned.
**Change set:** branch `wo-10-conflict-review`, built on `wo-9-notes-activities`, at the point where `[@crm]` gave 99/99.

### Requirements Alignment

**Blocking:** none.

**Advisory:**
- **A1 (AC-OFF-005.1):** an activity completion that the server held as already done offered only "Apply" with nothing to decide, and didn't show the rep's feedback. Fixed: it gets "Dismiss", and the rep's feedback or note text is shown for every kind of item.

### Blueprint Alignment

**Blocking:**
- **B1 (keep conflicting intent; preserve independent work):** review decisions changed the queue without the sync lock.
  - The trigger is a sync running at the same moment, in this tab or another tab of the owner.
  - That sync could then re-mark a dependent the review had just discarded as `blocked`, overwriting `discarded`.
  - The old dependent would then stay stuck next to its re-issued copy.

**Advisory:**
- **A2:** a re-issued dependent copied all of the old command's local metadata, including a `resolves` marker, which the interrupted-review repair relies on. Fixed: only the label is copied.

### Architecture And Conventions

**Blocking:** none.

**Advisory:**
- **A3:** "1 offline changes need your review" read badly. Fixed: "Offline changes need your review: 1."

### Tests And Build

**Commands run:** `[@crm]` gives 99/99. The activity edge cases were added to the tests during this round: they caught the missing feedback text (A1).

**Blocking:** none beyond B1, which no test covered.

### User-Facing Verification

**Skipped:** no.

**Evidence:** the review dialog, systray, notifications and lead form badge were exercised in hoot with the full web client.

### Security, Privacy, And Data Safety

**Skipped:** no.

**Blocking:** none.

**Advisory:** a denied change hides the lead's name and its original and server values. Only the rep's own input is shown (tested).

### Round 1 Verdict

- Total blocking: 1
- Total advisory: 3
- Files reviewed: 13
- **Verdict:** CHANGES_REQUESTED

**Fixes:**
- **B1:** review decisions (resolve, dismiss, repair) now run under the owner's sync lock (`syncLockName`, Web Locks across tabs). A new test holds a sync run open and checks that a dismissal waits for it. A mutation run without the lock fails that test.
- **A1, A2, A3:** fixed as described above.

---

## Round 2

**Reviewer:** run inline on 2026-12-03 by the implementing agent; no review subagent was spawned.
**Change set:** branch `wo-10-conflict-review`, built on `wo-9-notes-activities`. 13 files.
- **New:**
  - `crm/static/src/offline/crm_offline_review.js` / `.xml`;
  - `crm_offline_review_dialog.js`;
  - `crm_offline_sync_status.js` / `.xml`;
  - `crm/static/tests/crm_offline_review.test.js`.
- **Modified:**
  - `crm_offline_sync_plugin.js` (feedback, sign-in, review);
  - `crm_offline_sync.js` (`local` off the wire, `synced`, notice command, `dismissNotice`, `refreshCounts`, `syncLockName`);
  - `crm_offline_store.js` (`local`);
  - `crm_offline_leads.js` (labels, review set, badges);
  - `crm_offline_mail.js` (labels);
  - `crm_offline_snapshots.js` (`unsetLocalChanges`);
  - `crm_offline_sync.test.js`.

### Requirements Alignment

**Blocking:** none.

**Evidence** (tests in `crm_offline_review.test.js`: the full web client with systray, notifications, the review dialog and the lead form, plus the coordinator against a scripted server):
- **AC-OFF-008.1 (conflicting edit retained for review) and 008.5 (no silent overwrite):**
  - the conflict command stays held until every conflicting field is decided;
  - nothing is sent for "keep server";
  - its dependents wait.
- **AC-OFF-008.2 (original, server, proposed):** the dialog shows 1,000.00 / 2,000.00 / 5,000.00 for the conflicting field.
- **AC-OFF-008.3 (nonconflicting fields sync):** the server's `applied_fields` are shown as "Saved on the server: Priority".
- **AC-OFF-008.4 and 005.5 (independent changes sync):** a change on another lead syncs while the conflict and the failures wait (two tests).
- **AC-OFF-008.6 (keep server / reapply / replacement):**
  - all three choices are offered;
  - a replacement is checked locally ("Opportunity is required.");
  - reapply and replacement go out as one new change with the server value as its baseline, and sync ("All your offline changes are saved.").
- **AC-OFF-003.7 and 005.4 (failed changes kept):** kept with their reason until dismissed.
- **AC-OFF-005.1 (deleted lead) and 005.2 (permissions):**
  - each says which change failed and why;
  - for a denied lead, neither the lead's name nor its original value is shown, only the rep's own input.
- **AC-OFF-005.3 (login expired):**
  - a sticky "Sign in to sync…" prompt with a Sign in button (to `/web/login?redirect=…`), and the systray says the same;
  - the pending change is kept;
  - another user never replays it;
  - after the same user signs in, it syncs and the prompt closes.
- **AC-OFF-004.5 (everything saved):** shown after a run that synced something and left nothing pending; not shown for an empty run.
- **AC-OFF-004.12 (expired):** a notification, and a review item until dismissed.
- **Successive edits:**
  - the next edit waits while the first is in review;
  - after the review it is re-issued (depending on the resolution, if any), the old one is sent as discarded, and all sync in order.

### Blueprint Alignment

**Blocking:** none. Round 1's B1 is fixed (decisions run under the owner's sync lock).

**Evidence:**
- **`#CrmOfflineConflictReview`:** conflicting intent and its dependents are kept pending; resolved intent goes through server validation as new commands. Command identity and payload never change.
- **Keep server** cancels only the superseded field intent. The overlay drops that field unless another pending edit changes it.
- **Dropped commands are sent as discards**, so the queue floor advances.
- **An interrupted review** finishes without issuing anything twice (`local.resolves` / `local.replaces`), which is tested.

**Advisory:**
- **Overlay while in review:** while a conflict waits, the lead keeps showing the rep's value, marked "Needs review" instead of "Pending sync". The server value is never overwritten (AC-OFF-008.5).
- **Expired notices** are kept in memory. After a reload, the notification shown at the time is the only report, because the command is final and was removed.

### Architecture And Conventions

**Blocking:** none.

**Advisory:**
- **File count:** 13 files, against the ~5–10 estimated. The change labels (`local`) and the lock reach into the existing store, coordinator and adapters.
- **Owl 3:** used throughout (`useProps`, `proxy`, `usePlugin`); every control the rep needs offline is marked `data-available-offline`. Prettier 2.8.8.

### Tests And Build

**Commands run:**
- **WO-10:** `[@crm/crm_offline_review]` gives **11/11**. `[@crm]` gives **100/100** (`evidence/hoot-wo10-crm.log`).
- **Mutation checks** (all detected, then reverted):
  - without re-issuing dependents, 3 tests fail;
  - naming a denied lead fails the failure test;
  - without the sign-in prompt, the sign-in test fails;
  - without the review lock, the ordering test fails.
- **Regression** (`evidence/regression-summary.txt`):

```
@web   6605 passed / 4 failed (the same 4 pre-existing UI failures)
@crm   100 passed
@mail  1643 passed / 6 failed (the same 6 pre-existing failures)
```

**Blocking:** none.

**Advisory:** the chunk runner's summary lines first read the previous work order's logs (a script typo). The numbers above come from the WO-10 logs themselves, dated 2026-12-03.

### User-Facing Verification

**Skipped:** no.

**Evidence:** the full web client in hoot:
- notifications (needs review, saved, expired, sign in);
- systray states ("N to review", "Sign in to sync");
- the review dialog decisions and dismissals;
- the lead form's "Needs review" button opening the review of that lead.

Device runs belong to WO-14. The real sign-in resume depends on WO-11 attaching the owner's store after unlock; here it is checked with the plugin and the same owner.

### Security, Privacy, And Data Safety

**Skipped:** no.

**Blocking:** none.

**Advisory:**
- **Local metadata:** the lead's name as seen is stored with the command (encrypted, WO-3) as `local`, is never sent, and is hidden for a denied lead (tested).
- **No server data for denied leads:** server values come only from conflict replies, which are read under current access (WO-5).

### Round 2 Verdict

- Total blocking: 0
- Total advisory: 5
- Files reviewed: 13
- **Verdict:** APPROVED

---

<!-- Subsequent rounds: copy the structure above and increment the round number. -->
