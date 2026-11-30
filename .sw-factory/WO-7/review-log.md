<!--lint disable strong-marker-->

# Review Log: WO-7

**Work Order:** WO-7 — Cache pipeline and lead snapshots
**Initialized At (UTC):** 2026-11-30T18:51:41Z

This file records review and verification rounds. Append new rounds; do not overwrite prior rounds.

---

## Round 1

**Reviewer:** run inline on 2026-11-30 by the implementing agent; no review subagent was spawned.
**Change set:** branch `wo-7-snapshots`, built on `wo-6-client-sync`. 7 files.
- **New:**
  - `crm/static/src/offline/crm_offline_snapshots.js`, `crm_offline_reads.js`;
  - `crm_offline_indicator.js` / `.xml`;
  - `crm/static/tests/crm_offline_reads.test.js`.
- **Modified:** `crm_offline_sync_plugin.js` (attach snapshots, revalidate on reconnect), `crm_offline_sync.js` (`onDenied` hook).

### Requirements Alignment

**Blocking:** none.

**Evidence** (tests in `crm_offline_reads.test.js`):
- **AC-OFF-002.1 (pipeline as last loaded):**
  - `web_search_read` and `web_read_group` responses are restored for the exact request (search, grouping, page);
  - a real CRM kanban mounted online and then offline (generic data cache cleared, as after a restart) shows the same cards.
- **AC-OFF-002.2 (viewed lead: fields, history, notes, activities):**
  - the form's `web_read` (fields, including `activity_ids`) is restored;
  - loaded chatter messages are restored into the mail store.
- **AC-OFF-002.3 (unviewed lead unavailable, not empty):** `CrmOfflineUnavailableError('lead')` is raised, and the error handler shows a warning notification instead of an empty record.
- **AC-OFF-002.4 (may not be current):** the systray indicator shows "CRM offline copy, saved <relative time>", with a tooltip.
- **AC-OFF-002.5 (unloaded pages and history need a connection):**
  - partial responses are flagged;
  - an unloaded page or search, or older history, gives "needs a connection" (a notification, or the indicator's partial state).
- **AC-OFF-007.1 (never more than online):**
  - only authorized online responses are kept, per owner (another owner reads nothing);
  - a read returning nothing forgets the lead.
- **AC-OFF-007.3 (lost access):**
  - `forgetLead` removes the bundle and the pipeline cards;
  - reconnect revalidates the cached ids with a server search;
  - WO-6's denial outcome calls `forgetLead`.

### Blueprint Alignment

**Blocking:** none.

**Evidence:**
- **`#CrmOfflineAdapter`, read side:** a pipeline card is distinct from a lead detail bundle (`lead/<id>`, the key WO-6 already used). History and activities are cached explicitly. Nothing is prefetched; empty results are valid.
- **REQ-OFF-007:** cached ids are revalidated on reconnect, and known denial removes snapshots.

**Advisory:**
- **`localChanges` contract for WO-8:** pending optimistic values are written by the action adapters through `setLocalChanges(leadId, values)`, in the views' read format. They are overlaid on offline reads and kept by online refreshes while the lead has unsynced commands (tested).
- **Generic RPC cache:** Odoo's existing RPC cache (`browser_cache_secret`, in-memory) can still answer a read within the same online session, before the snapshot is consulted. Its data is the same authorized data. After an offline restart that cache is gone (WO-1), and the snapshots answer (tested).

### Architecture And Conventions

**Blocking:** none.

**Advisory:**
- **Integration points:**
  - one `ORM.prototype.call` patch, limited to `crm.lead` and three read methods, which keeps `abort`;
  - one mail `Thread` patch, limited to `crm.lead` threads.
  - Both pass through unchanged while no store is attached.
- **Indicator:** a systray item, rather than patches on kanban and form templates.
- **Fixed during testing:**
  - `CrmOfflineSyncPlugin.detach()` cleared the shared snapshot pointer even when it had not set it (a destroyed app instance in tests). It now clears only its own;
  - the Owl 3 component no longer declares `static props`.
- **Formatting:** Prettier 2.8.8, Odoo settings.

### Tests And Build

**Commands run:**
- **Focused:** `[@crm/crm_offline_reads,@crm/crm_offline_sync,@crm/crm_offline_store]` gives **40/40** (reads 12, sync 16, store 12).
- **Regression** (`evidence/regression-summary.txt`):

```
WO-7 regression, 2026-11-30, Odoo 20.0, headless Chrome 156, DB wo5_test
(run in chunks: memory pressure on the Mac killed headless Chrome in long single runs)

@web   6605 passed / 4 failed, the same 4 pre-existing UI failures as WO-3/WO-6:
       code_editor undo, sortable per-axis scrolling, barcode crop overlay, daterange width
       chunks: core 591+420+833, webclient 470, search/model/fields 420, views 3495,
               interactions/l10n/libs/modules/polyfills/public 271, env/reactivity/t_custom_click 26,
               mock_server/helpers 79
@crm   67 passed (includes crm_offline_reads 12, crm_offline_sync 16, crm_offline_store 12)
@mail  1492 passed / 6 failed (discuss 588/5, rest 904/1). The 6 also fail with WO-7 stashed:
       5 WebRTC call tests (call_integration p2p, peer_to_peer x4) and html_mail_field inline icon.
```

- **Earlier runs:** this Mac was low on free memory during the session, and the single-run `@web,@crm,@mail` attempts lost the headless browser mid-run ("Lost connection to browser"). The suites were therefore run in chunks.
- **Mail failures:** all 6 also fail with WO-7 stashed: 5 WebRTC call tests and 1 inline HTML-mail test. They are environmental.

**Blocking:** none.

### User-Facing Verification

**Skipped:** no.

**Evidence:**
- a real CRM kanban, offline, rendered from the snapshots;
- the indicator mounted and shown with its age and partial state;
- the unavailable-lead notification.
- A device run belongs to WO-14.

### Security, Privacy, And Data Safety

**Skipped:** no.

**Blocking:** none.

**Advisory:**
- **Storage:** snapshots live only in the owner's protected store (WO-3: encrypted, owner-bound), and only authorized responses are written.
- **Access loss:** known access loss and reconnect revalidation remove offline copies.
- **Snapshot age:** the age is shown to the rep. Offline revocation can't be known until reconnect (blueprint REQ-OFF-007).

### Round 1 Verdict

- Total blocking: 0
- Total advisory: 5
- Files reviewed: 7
- **Verdict:** APPROVED

---

<!-- Subsequent rounds: copy the structure above and increment the round number. -->
