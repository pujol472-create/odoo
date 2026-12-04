<!--lint disable strong-marker-->

# Implementation Plan: WO-6

**Work Order:** WO-6 — Implement dependency-aware client sync
**Sources:**
- WO-6 description;
- blueprint `crm offline mode` (`#CrmOfflineSyncCoordinator`, `#CrmOfflineStore`, `CrmOfflineCommand`, Key Contracts REQ-OFF-004/005/007/008, ADR-006);
- WO-3's client store;
- WO-5's routes and reply contract (`/crm/offline/replay` and `/crm/offline/discard`, one `command` per request, no context; `dependency_blocked` and `auth_required` retryable, every other outcome final).

## Scope

The browser orchestration layer only, in `crm`. There are no action adapters (WO-8/9), no dialogs (WO-10), no unlock (WO-11) and no server changes. The branch merges WO-3 (client storage) into WO-5's line.

## Design

**`CrmOfflineSyncCoordinator`** (`crm/static/src/offline/crm_offline_sync.js`). Its collaborators are injected, so it is testable without the UI: the store, `send(route, params)`, `isCurrentOwner()`, and the hooks `onResult`, `onRefresh` and `snapshotKeys`.

**`sync()`** runs under `withExclusiveLock("crm-offline-sync:<owner>")`, the same cross-tab Web Locks plus in-tab chain as WO-3.
- **When it doesn't run:**
  - the store is locked: state `locked`;
  - the signed-in user isn't the store's owner: state `paused_auth`, and nothing is read or sent (AC-OFF-007.5).
- **Order:** commands go in sequence order (AC-OFF-004.2), one request each.
- **Skipped commands:**
  - kept `conflict` / `failed` commands are skipped, and their dependents are blocked (AC-OFF-004.6, 005.4, 005.5, 008.4);
  - a command whose dependency (or `local_ref`) is not applied in this run, or is held, stays `blocked`. Independent commands continue.
- **Dropped commands:** `discarded` ones go to `/crm/offline/discard`, then are removed. If the server already had a final outcome, that outcome is handled instead.
- **Transport failure** (`ConnectionLostError`): pause with state `paused_offline` and keep the command untouched. Its identity and payload are frozen, so the next run resends it and the server replays its stored outcome (AC-OFF-004.4, 004.9).
- **Expired login** (`SessionExpiredException`), or `auth_required`: pause with state `paused_auth`. Sync resumes on the next `sync()` once the matching owner is signed in (AC-OFF-005.3).
- **Revoked or unknown enrollment:** pause with state `paused_enrollment`. Wiping is WO-11's job.
- **Other server errors:** keep the command pending with its `error`, block its dependents and continue.

**Outcome → local state:**

| Outcome | Local handling |
|---|---|
| `applied` | `onResult`, so projections refresh from `server_values`; then the command is removed |
| `conflict` | kept, with status `conflict` and `{conflicts, applied_fields, server_values}`; `onResult` for the applied part |
| `invalid` / `denied` / `missing` / `mismatch` | kept, with status `failed` and `{outcome, message}`. `denied` and `missing` also delete the target's snapshots, via `snapshotKeys` (AC-OFF-007.3) |
| `dependency_blocked` | status `blocked`, retried on the next run |
| `expired` | removed; `onRefresh(target)`; a notice is exposed (AC-OFF-004.12) |

**Status:** state, counts (`pending`, `blocked`, `conflict`, `failed`) and notices, published through an `EventBus`. A run that ends with nothing pending, blocked, held or failed emits `saved` (AC-OFF-004.5).

**Store additions (WO-3):** `deleteSnapshot(key)`, used for denial invalidation.

**Plugin** (`crm/static/src/offline/crm_offline_sync_plugin.js`):
- `CrmOfflineSyncPlugin` uses the existing `OfflinePlugin.isOffline` signal through an `effect`, so a sync starts whenever the connection returns (AC-OFF-004.1). This keeps the existing reachability detection.
- **Transport:** `rpc(route, params, { silent: true })`.
- **Owner check:** `user.userId` and `session.db`.
- `attach(store)` / `detach()` for WO-11 (after unlock); `status` is a signal for the recovery UI.
- Registered with `services`, idle until a store is attached.

## Files

1. `addons/crm/static/src/offline/crm_offline_sync.js` (new).
2. `addons/crm/static/src/offline/crm_offline_sync_plugin.js` (new).
3. `addons/crm/static/src/offline/crm_offline_store.js`: `deleteSnapshot`.
4. `addons/crm/static/tests/crm_offline_sync.test.js` (new): hoot, with a fake server that keeps receipts like WO-4 and a real `CrmOfflineStore` on the mocked IndexedDB.

## Tests

- order and success, with `saved` emitted;
- lost response → paused → resend → replayed, applied once;
- a failed command blocks its dependents while independent work continues (AC-OFF-005.4, 005.5, 004.6);
- a conflict is held and independent work continues (AC-OFF-008.4);
- an expired login pauses and resumes after sign-in (AC-OFF-005.3);
- another user signed in: nothing is sent (AC-OFF-007.5);
- `expired` is dropped, refreshed and a notice exposed (AC-OFF-004.12);
- `denied` invalidates the target's snapshot (AC-OFF-007.3);
- discard;
- revoked enrollment pauses;
- two coordinators ("tabs") on the same store send each command once;
- the plugin syncs when `isOffline` goes back to false (AC-OFF-004.1);
- a server error keeps the command and continues.

**Runtime:** hoot via `odoo-bin --test-tags '/web:WebSuite.test_unit_desktop[@crm/crm_offline_sync,@crm/crm_offline_store]'` on `wo5_test`, which has the WO-15/4/5 models.

## Steps

1. Store addition.
2. Coordinator.
3. Plugin.
4. Tests, run, fix.
5. Review, records, handoff.

## As landed

The plan was followed. One refinement: a discarded command keeps its dependents waiting, unless the server answers that the command had already been applied.
