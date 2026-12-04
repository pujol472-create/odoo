<!--lint disable strong-marker-->

# Implementation Plan: WO-7

**Work Order:** WO-7 — Cache pipeline and lead snapshots
**Sources:**
- WO-7 description;
- blueprint `crm offline mode`:
  - `#CrmOfflineAdapter` (pipeline card vs lead detail bundle, explicit history and activity caching);
  - `#CrmOfflineStore`;
  - REQ-OFF-002 and 007 contracts (cache only authorized responses; known denial removes snapshots; revalidate cached ids on reconnect; unseen data unavailable, never empty);
  - Confirmed Design Boundaries (last-loaded pipeline search and pages plus loaded history pages only);
- WO-3 (store), WO-6 (sync plugin and coordinator, `lead/<id>` snapshot key).

## Scope

The browser read and snapshot integration only, in `crm`. There is no prefetch, no command mutation (WO-8/9), no sync engine change beyond a denial hook, no app shell and no crypto.

## Design

**`CrmOfflineSnapshots`** (`crm/static/src/offline/crm_offline_snapshots.js`), on top of `CrmOfflineStore`.
- **Pipeline reads:** `web_search_read` and `web_read_group` on `crm.lead` go under `pipeline/<hash>`.
  - The hash covers the exact request (method, domain, grouping, order, limit, offset, specification and context). So a search, group or team state and its page restore exactly, including valid empty results.
  - Each snapshot stores the request, the response, `savedAt` and `partial` (more records exist than were loaded).
- **Lead detail bundle:** `lead/<id>` (the key WO-6 already invalidates) holds:
  - `reads[<hash>]`: the form's `web_read` (loaded fields and `activity_ids`);
  - `chatter`: the loaded messages as mail-store data (`message.toData({depth: true})`), `hasOlder`, `savedAt`;
  - `localChanges`: optimistic field values written by the WO-8 adapters. They are overlaid on every offline read, and an online refresh keeps them while the lead has pending commands.
- **Pipeline card vs detail bundle:** a lead that only appears on a pipeline card has no detail bundle, so opening it offline is unavailable.
- **`forgetLead(id)`:** deletes the bundle and removes the lead from every pipeline snapshot (AC-OFF-007.3).
- **`revalidate(searchIds)`:** on reconnect, asks the server which cached lead ids are still readable, then forgets the rest. This follows the REQ-OFF-007 contract.

**Read integration** (`crm/static/src/offline/crm_offline_reads.js`):
- **`ORM.prototype.call` patch,** only for `crm.lead` with `web_search_read`, `web_read_group` or `web_read`, and only while a store is attached:
  - **online:** pass through, then save the authorized response;
  - **`ConnectionLostError`:** serve the snapshot (marking that offline data is being shown, with its age and whether it is partial). With no snapshot, raise `CrmOfflineUnavailableError` (`lead` for an unviewed lead, `page` for a page or search never loaded).
- **`Thread.prototype.fetchMessagesData` patch, `crm.lead` threads only:**
  - **online:** merge the loaded messages into the bundle;
  - **offline:** insert the saved messages into the mail store and return them;
  - **an older page never loaded:** marked missing and `CrmOfflineUnavailableError('history')`;
  - `loadOlder` follows the snapshot.
- **Error handler:** `CrmOfflineUnavailableError` becomes a notification ("not available offline" for a lead; "needs a connection" for more pages or history), never an empty record (AC-OFF-002.3, 002.5).
- **`crmOfflineReads.served`:** a signal with `{ savedAt, partial }`, reset when the connection returns.

**Indicator** (`crm_offline_indicator.js` / `.xml`): a systray item shown while offline CRM data is displayed: "CRM offline copy · saved <relative time>", plus "more requires a connection" when partial (AC-OFF-002.4, 002.5).

**Wiring** (`crm_offline_sync_plugin.js`):
- `attach(store)` also creates the snapshots for the read patches;
- when the connection returns, the plugin revalidates the cached leads, then syncs;
- the coordinator's denial hook calls `forgetLead` (a small `onDenied` hook added to WO-6's coordinator).

## Files

1. `crm/static/src/offline/crm_offline_snapshots.js` (new).
2. `crm/static/src/offline/crm_offline_reads.js` (new).
3. `crm/static/src/offline/crm_offline_indicator.js` (new) and 4. `crm_offline_indicator.xml` (new).
5. `crm/static/src/offline/crm_offline_sync_plugin.js`: attach snapshots, revalidate on reconnect.
6. `crm/static/src/offline/crm_offline_sync.js`: `onDenied` hook.
7. `crm/static/tests/crm_offline_reads.test.js` (new).

## Tests

**Snapshot units:**
- request keying, including the same search on a different page;
- valid empty results;
- partial detection;
- `localChanges` kept across a refresh while commands are pending;
- `forgetLead` and `revalidate`;
- account isolation (another owner reads nothing).

**View tests with `mockOffline`:**
- the CRM kanban loaded online, then offline: the same cards and grouping are shown, and the indicator appears;
- an empty search offline;
- a page never loaded online: notification, and the view isn't broken;
- the lead form viewed online, then offline: the fields and activities are there;
- a lead never viewed: an "unavailable offline" notification, never an empty form;
- the chatter history shown offline, and an older page not loaded: notification.

## As landed

The plan was followed, with two fixes found in testing:
- the sync plugin's `detach()` clears only the snapshots it attached;
- the indicator drops its `static props`, as Owl 3 requires.
