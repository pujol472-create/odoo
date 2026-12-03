<!--lint disable strong-marker-->

# Implementation Plan: WO-12

**Work Order:** WO-12 — Gate server-only CRM actions
**Sources:**
- WO-12 description;
- blueprint `crm offline mode`:
  - `#CrmOfflineAdapter` (disable unsupported operations; isolate post-save online-only effects);
  - REQ-OFF-006 key contract (all unlisted actions unavailable offline; reconnect restores them);
  - ADR-002 (operation allowlist);
  - Confirmed Design Boundaries (six lead fields; contact, assignee and tags online-only; email, attachments, conversion and new leads excluded);
- what WO-8 and WO-9 already enable (lead edits and stage, notes, activity schedule/edit/complete, with cached choices).

## Scope

The browser availability layer for `crm.lead` while CRM offline data is attached, which means CRM Offline Mode is active. Excluded: mutations and replay, server access, other apps, new offline operations.

## Current behaviour (Odoo 20) and the gaps

- **Buttons:** `OfflinePlugin` disables every button without `data-available-offline`, and hotkeys skip disabled buttons. The lead header buttons (Won, Lost, convert, quotation), chatter Send message, attachments, followers, Done & Schedule Next, the column quick-add and the kanban activity widget are already unavailable.
- **Gap 1 — the legacy queue:** offline, Odoo schedules delete, archive and unarchive of records into its plaintext `orm-to-sync` queue (`OfflinePlugin.scheduleORM`), from the form, list and kanban. The form and list action menus mark Archive, Unarchive and Delete as available offline. For leads, these are unlisted operations: they would be queued in plaintext (WO-1 F3), replayed under whoever signs in next, and outside the protected command contract.
- **Gap 2 — New:** "New" in the form, kanban and list, and kanban quick create, are available offline once the form was visited. A new lead is then refused only at save (WO-8).
- **Gap 3 — fields:** fields of most types stay editable offline. A lead's contact, salesperson, tags, email and phone can be edited and are refused only at save (WO-8).

## Design

One module, `crm/static/src/offline/crm_offline_gating.js`, active for `crm.lead` while CRM offline data is attached:
- **Never the legacy queue:** `OfflinePlugin.scheduleORM` refuses `crm.lead` with `CrmOfflineConnectionRequired`, whose message names the action ("Deleting a lead needs a connection.", archive, restore, otherwise "This action needs a connection."). An error handler shows that message as a warning notification instead of an error. Every path is covered by this single choke point: menus, kanban card actions, keyboard shortcuts and programmatic calls. The record is left unchanged.
- **Shown as unavailable:**
  - the Archive, Unarchive and Delete menu items of lead forms, lists and kanban are no longer flagged available offline, so the menus grey them out like every other server action;
  - "New" (form, kanban, list) and quick create are not available offline for leads;
  - lead fields other than the six offline fields are read-only offline (the color picker and the many2one avatars included).
- **Explained at the boundary:**
  - a kanban card's Archive, Unarchive or Delete says it needs a connection straight away, instead of asking for confirmation and then failing;
  - the lead form shows "Offline: limited editing" with a tooltip listing what can be done offline;
  - a read-only offline field explains why in its tooltip.
- **Reconnect:** everything is computed from `OfflinePlugin.isOffline()`, so availability comes back on reconnect. Input already typed into a field that became read-only is kept (WO-8 keeps it unsaved offline) and can be saved online.

Without CRM offline data attached, and for other models, Odoo's behaviour is unchanged.

## Files

1. `crm/static/src/offline/crm_offline_gating.js` (new): the choke point, error handler, controller, field and kanban patches.
2. `crm/static/src/offline/crm_offline_gating.xml` (new): the form hint and the field tooltip.
3. `crm/static/tests/crm_offline_gating.test.js` (new); `crm_offline_leads.test.js`: the WO-8 test that edited the email offline now types it online, since the field is read-only offline.

## Tests

Hoot with mocked connectivity (`mockOffline`), a real store attached, and the lead form, kanban and list:
- **form offline:**
  - New is disabled; Archive and Delete are greyed out;
  - the six fields are editable and the contact, salesperson and tags are read-only, with the hint shown;
  - on reconnect, everything is available again;
- **legacy queue:** an offline delete or archive (programmatic, as a menu or hotkey would trigger it) explains that it needs a connection, queues nothing in `orm-to-sync` and keeps the record;
- **kanban:**
  - New and quick create are disabled;
  - a card's Delete and Archive explain at once;
  - the column quick-add is disabled;
- **list:** New is disabled; the Archive and Delete menu items are greyed out;
- **input kept:** a value typed into the contact field, then the connection lost: the field is read-only with the value kept, the save is refused with the input kept, and it saves after reconnect;
- **unchanged:** without CRM offline data attached, and for other models, Odoo's offline behaviour is unchanged.
