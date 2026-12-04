<!--lint disable strong-marker-->

# Implementation Plan: WO-8

**Work Order:** WO-8 — Enable offline lead edits and stages
**Sources:**
- WO-8 description;
- blueprint `crm offline mode`:
  - `#CrmOfflineAdapter` (only allowlisted operations; local validation; mark server validation pending; disable unsupported operations; isolate post-save online-only effects);
  - `CrmOfflineCommand`;
  - Confirmed Design Boundaries (lead writes limited to `name`, `description`, `expected_revenue`, `date_deadline`, `priority`, `stage_id`; contact, assignee and tags online-only);
- WO-3 (store), WO-5 (`lead_write` wire format), WO-6 (sync), WO-7 (`setLocalChanges`, offline reads).

## Scope

The browser lead-mutation adapter only, in `crm`. There are no new leads, no notes or activities (WO-9), no backend, no conflict UI (WO-10) and no general server-only gating (WO-12).

## Design

**Hook.** The relational model already falls back to `record._offlineSave()` when a save or a kanban drop loses the connection. Without a protected store, that goes to the legacy plaintext `orm-to-sync` queue. For `crm.lead`, while an unlocked owner store is attached, `crm_offline_leads.js` routes it to the store instead:
- **Refused offline** (online-only), with a notification; the record stays dirty and the input is kept:
  - a new lead, or a change to any field outside the six allowlisted ones;
- **Otherwise, one `lead_write` command:**
  - `payload`: the changed fields in write format (`record._getChanges`);
  - `baseline`: the same fields' original values;
  - `companies`: the record context's `allowed_company_ids`;
  - `dependencies`: the lead's latest pending command, so edits to one lead apply in order and wait behind a held one;
- **The local projection is updated only once `addCommand` resolves** (durable): the record commits locally, the values go to `snapshots.setLocalChanges` (WO-7) in read format, and the lead joins the pending set;
- **A `LocalSaveError` or `StoreLockedError`:** a danger notification ("not saved on this device"), the record stays dirty and the input is kept (AC-OFF-003.8).

**Kanban drops.** `_saveRecords` calls `_offlineSave` without awaiting it. The wrapper awaits the CRM saves and returns `false` when any fails, so the move is reverted.

**Online-only effects isolated:**
- `_resequence` on `crm.lead` swallows `ConnectionLostError`: the order is not persisted offline;
- `checkRainbowmanMessage` returns quietly when offline, because the server can't be asked.

**Client checks.** The relational model's validity checks (required fields, field parsing) run before any save. The adapter adds the allowlist and existing-lead checks (AC-OFF-003.2).

**Pending marks** (AC-OFF-003.3, 003.5):
- a "Pending sync" badge next to the form's status indicator (a `web.FormView` extension);
- an `o_crm_offline_pending` class on kanban cards.
- The pending set is refreshed from the store on attach and after each sync run.

**Restart and navigation** (AC-OFF-003.4): commands are durable (WO-3), and offline reads overlay `localChanges` (WO-7).

## Files

1. `crm/static/src/offline/crm_offline_leads.js` (new): adapter, patches and pending set.
2. `crm/static/src/offline/crm_offline_leads.xml` (new): the form badge.
3. `crm/static/src/offline/crm_offline_leads.scss` (new): the kanban mark.
4. `crm/static/src/views/check_rainbowman_message.js`: skip offline.
5. `crm/static/src/offline/crm_offline_sync_plugin.js`: refresh pending on attach and status.
6. `crm/static/tests/crm_offline_leads.test.js` (new).

## Tests

Form and kanban, with `mockOffline` and a real store:
- **Form edit offline:** a `lead_write` command with payload, baseline, companies and dependencies; the record is no longer dirty, shows the badge, and `localChanges` are set.
- **Second edit:** depends on the first.
- **Online-only fields** (`user_id`) and new leads are refused, and the input is kept.
- **Local save failure:** a notification, the record stays dirty, and no command is stored.
- **Kanban stage drag offline:** one command, no resequence error, no rainbowman call; a failed store save reverts the card.
- **Online:** behaviour unchanged (`web_save` called, no command).
- **Restart:** offline reads show the pending value; the pending set is rebuilt from the store.

## As landed

The plan was followed, with two changes found in testing:
- the form's stage status bar is marked available offline for leads; Odoo's offline mode otherwise disables its buttons;
- a locked store refuses the save rather than falling back to the legacy plaintext queue.
