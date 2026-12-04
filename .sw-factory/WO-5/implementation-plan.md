<!--lint disable strong-marker-->

# Implementation Plan: WO-5

**Work Order:** WO-5 — Implement authorized replay and conflict checks
**Sources:**
- WO-5 description;
- blueprint `crm offline mode`:
  - `#CrmOfflineReplayController`, `#CrmOfflineSyncCoordinator` (consumer), `CrmOfflineCommand`;
  - Key Contracts REQ-OFF-003/004/005/007/008, Integration Contracts, Confirmed Design Boundaries;
  - ADR-002, ADR-003, ADR-004, ADR-006;
- WO-2 findings §1–4 (access matrix, method mapping, side effects);
- WO-4's receipt interface (`crm.offline.queue._run` / `_discard`).

## Scope

The backend controller and handlers in `crm`. There is no browser code, no receipt schema change beyond small additions to `_run`'s reply, no record-rule change and no conflict UI.

## Design

**Routes** (`crm/controllers/offline.py`; JSON-RPC POST, `auth='user'`, internal users only, `no-store`):
- `/crm/offline/replay` (`command`): one command per request, because `_run` rolls back the whole transaction on a business failure (WO-4 contract).
- `/crm/offline/discard` (`command`): a final `discarded` receipt, never executed.
- **Shape checks** (`BadRequest`, no receipt):
  - unexpected parameters;
  - `command` not a dict;
  - identity fields (`command_id`, `sequence`, `enrollment_key_id`) missing or of the wrong type.
- **Client context:** Odoo's JSON-RPC dispatcher applies a `context` parameter to `request.env`. The handlers never use that environment's context.

**Replay** (`crm/models/crm_offline_replay.py`, AbstractModel `crm.offline.replay`):
- **Owner:** `command.owner` must be `{db: <this database>, uid: <session user>}`. Otherwise the reply is `auth_required` (`owner_mismatch`), non-final with no receipt, so the client resumes only for the matching owner (REQ-OFF-005).
- **Server-built context** (never client context):
  - `lang` and `tz` from the user;
  - `allowed_company_ids` = the command's `companies` ∩ the user's companies; when that is empty, the user's default company.
- **Fingerprint and receipt:** WO-4's `_fingerprint(command)` and `_run(...)`, with the business mutation in the same transaction.
- **Allowlist** (anything else is `invalid`, with no dispatch):

| Operation | Target | Payload keys | Method (as online) |
|---|---|---|---|
| `lead_write` | `crm.lead` id | name, description, expected_revenue, date_deadline, priority, stage_id (+ `baseline` for each) | `web_save` |
| `note_post` | `crm.lead` id | body, partner_ids | chatter access rule for posting, then `sudo().message_post(message_type='comment', subtype_xmlid='mail.mt_note')`, actor as author |
| `activity_schedule` | `crm.lead` id | activity_type_id, summary, note, date_deadline, user_id | `activity_schedule(..., automated=False)` |
| `activity_write` | `mail.activity` id or `local_ref` | the same fields (+ `baseline`) | `web_save` |
| `activity_done` | `mail.activity` id or `local_ref` | feedback | `action_feedback` |

- **Conflicts** (`lead_write`, `activity_write`; REQ-OFF-008):
  - for each field: if current = proposed, it's a no-op;
  - if current = baseline, apply it;
  - otherwise it's a conflict and is not written (AC-OFF-008.5).
  - The nonconflicting subset is applied (AC-OFF-008.3), and the outcome is `conflict`, with `{field: {baseline, server, proposed}}` and `applied_fields`.
  - The allowlisted lead fields have no invariant that couples them, so a partial apply is safe. This is recorded in the code.
  - Values are compared normalized: many2one ids, ISO dates, monetary amounts at currency precision, html as text.
- **Dependencies:** every dependency, and any `local_ref`, must have an `applied` receipt in the same queue. Otherwise the reply is `dependency_blocked` (non-final, no receipt), with each blocker's state: pending, or its final outcome.
- **Local activity references:** resolved through the referenced command's receipt (`record_ids[0]`).
- **Revalidation:**
  - the activity type must exist, be active, and apply to `crm.lead` or to every model;
  - the assignee must be an active internal user.
  - Mention partners are limited to those the actor can read.
- **Outcomes:**
  - `applied`, `conflict`, `invalid`, `denied`, `missing`;
  - `dependency_blocked`, `auth_required`;
  - `expired`, `mismatch` (from WO-4);
  - `denied` for a revoked or unknown enrollment (from WO-4).
  - A completion whose activity is already done is a `conflict` (`already_done`).
- **Authoritative results:**
  - for `applied` or `conflict` lead and activity edits, `server_values` are read under current access after replay (also for a replayed receipt). There are none if access is lost;
  - receipts never store values.
- **ADR-006:**
  - no onchange emulation, so "On UI change" automations don't run;
  - write automations run as online;
  - external effects keep online guarantees.

**Changes to WO-4's `_run`** (reply only, nothing stored):
- a mutation may return `(outcome, record_ids, details)`, and `details` is merged into the reply;
- business failures add a `message` (`UserError`/`ValidationError` text; generic text for access and missing errors).

## Files

1. `addons/crm/controllers/offline.py` (new).
2. `addons/crm/controllers/__init__.py`.
3. `addons/crm/models/crm_offline_replay.py` (new).
4. `addons/crm/models/__init__.py`.
5. `addons/crm/models/crm_offline_receipt.py`: the reply details and `message`.
6. `addons/crm/tests/test_crm_offline_replay.py` (new).
7. `addons/crm/tests/__init__.py`.

## Tests

`HttpCase`, authenticated JSON-RPC to the routes.
- **`lead_write`:** applied, with tracking as online, and replayed without a second effect.
- **Conflicts:** partial apply, no silent overwrite, equal values are not conflicts.
- **Failures:** denied (another salesperson's lead), missing (deleted lead), invalid (unknown field, operation or model, archived activity type, inactive or portal assignee).
- **Client context ignored:** `tracking_disable` and `lang`; company intersection.
- **Notes:** chatter semantics (internal note, author, mentions filtered); a duplicate is replayed.
- **Activities:** schedule, then edit or complete through a local reference. A dependency not yet applied gives `dependency_blocked` with no receipt, and works once it is applied. Assignment to a user without access to the lead is allowed, as online.
- **Owner and access:** owner mismatch gives `auth_required`; another user's session with this key is rejected; a changed resubmission is a mismatch; extra parameters and portal users are rejected.
- **Automations** (if `base_automation` is installed): on-write runs (AC-OFF-004.3); on-UI-change does not (AC-OFF-004.7).

**Runtime:** `wo5_test`, copied from `wo4_test` (with its filestore), plus `-i base_automation`.

## Steps

1. The `_run` reply extension.
2. Replay model.
3. Routes.
4. Tests, run, fix.
5. Review, records, handoff.

## As landed

The plan was followed, with two differences found while testing:
- Odoo 20's JSON-RPC dispatcher passes a client `context` to the route as a normal parameter. The routes reject it rather than drop it, and the replay always builds its own context.
- A `dependencies` value that isn't a list of strings is `invalid`.
