# WO-2 Findings: CRM Access and Replay Side Effects

**Status:** investigation complete on a real Odoo 20 instance, 2026-11-25. **Approved by the WO-2 assignee (2026-11-25):** contracts, retention (30 days) and product flags as written. Recorded on WO-2 (comment thread `b8444ade-e4ea-4d6c-b83d-1472d8259270`), with 14 blueprint suggestions (ADR-006 and others) pending review in 8090.

**Environment:**
- Odoo 20.0 at `4b3ae5a`, Python 3.13, PostgreSQL 17.12 (private cluster, port 5433).
- Installed: `crm` + `base_automation` and everything Odoo auto-installs with them (51 modules, including `crm_sms`, `crm_iap_enrich`, `iap_crm`, `mail_bot`, `partner_autocomplete`).
- Other apps (`sale_crm`, `website_crm`, Enterprise) can add rules and side effects and were **not** covered.

**Evidence:**
- Probe module `evidence/addons/test_crm_offline_probe`: 23 tests, **23/23 pass**. Log: `~/dev/odoo-runtime/probe_run3.log`; findings lines extracted to `evidence/results/probe-findings.jsonl`.
- Environment parity: the upstream CRM tests (multi-company, notifications, activities, lead, PLS) pass 34/34 after adding the optional `phonenumbers` library.

---

## 1. Effective access (AC-OFF-007.1, 007.3)

**Source:** `crm/security/ir.access.csv` in Odoo 20's merged `ir.access` model. Group entries grant and are OR'ed. Entries with no group restrict and are AND'ed (`ir_access.py:_get_failed_accesses`). The security data the Current State review could not read is now inspected and exercised.

**Tested matrix (r = read, w = write, u = unlink; confirmed by a real write for every cell):**

| Role | own | other rep's | unassigned | own, no company | own, lost (archived) | other company |
|---|---|---|---|---|---|---|
| Salesperson, own documents | rw- | --- | rw- | rw- | rw- | --- |
| Salesperson, all leads | rw- | rw- | rw- | rw- | rw- | --- |
| Sales manager | rwu | rwu | rwu | rwu | rwu | --- |
| Sales manager in both companies | rwu | rwu | rwu | rwu | rwu | rwu |
| Internal user without a sales group, portal | --- | --- | --- | --- | --- | --- |

- **Create** (online-only in release 1): an own-documents salesperson can create leads assigned to themselves or unassigned, not to someone else.
- **Lost leads:** they stay readable and writable through the rule, but default searches exclude them because they are archived. The cached pipeline therefore never contains lost leads.
- **Changes take effect immediately:**
  - Reassignment, group removal and company removal all deny access on the next server call (tested).
  - A reassigned lead raises `AccessError`. A deleted lead is missing (`exists()` is empty, writes raise `MissingError`).
  - Replay can therefore return `denied` and `missing` separately.
- **Company context:**
  - Rules use `env.companies`. With no `allowed_company_ids`, every company of the user is active.
  - A context listing only some companies hides the other companies' leads.
  - A context naming a company the user doesn't belong to fails the whole call with `AccessError` (tested).
- **Notes and activities:**
  - Posting a note needs **write** access to the lead (`_mail_post_access = 'write'`). The chatter route then posts as superuser.
  - Scheduling an activity on an inaccessible lead is denied.
  - **Odoo 20 lets you assign an activity to a user who can't read the lead** (`_check_access_assignation` no longer exists).
  - **A rep can still edit and complete their own activity after losing access to the lead** (tested).

**What this means:**
- **Caching (007.1):** cache only results of the rep's own online reads. The server enforces the matrix; the client needs no copy of it.
- **Invalidation (007.3):** Odoo pushes nothing, so revocation becomes known only on the next server contact. Proposal for WO-7: on reconnect, call `search([('id', 'in', cached_ids)])` with the server-built context and drop every cached lead that isn't returned. A missing ID covers both "denied" and "missing", which doesn't disclose which one it was.

## 2. Allowlisted operations and the methods to call (AC-OFF-003.6, 004.3)

| Offline operation | Online path today | Replay calls | Effects observed |
|---|---|---|---|
| Edit title, description, expected revenue, expected closing date, priority | form `web_save` | `lead.web_save(vals, {})` (identical to `write`, tested) | Only **expected revenue** and **stage** are tracked. Title, description, closing date and priority leave no history, so conflict detection must compare baselines, not tracking |
| Stage change | kanban `web_save`, then the read-only `get_rainbowman_message` | `lead.web_save({'stage_id': …}, {})` | Tracking message (subtype "Stage Changed" / "Opportunity Won"), `date_last_stage_update`. A won stage sets probability to 100, `date_closed` and `won_status`, and updates the shared PLS frequency table. The rainbow man is UI only |
| Internal note | `/mail/message/post`: access check, then `thread.sudo().message_post(...)` | same: check `write` on the lead, then `message_post(body, message_type='comment', subtype_xmlid='mail.mt_note', author_id=user.partner_id, partner_ids=mentions)` | One message, internal through its subtype (`is_internal` stays False, as online). Only mentioned users are notified; followers are not |
| Schedule activity | `mail.activity.schedule` wizard → `record.activity_schedule(...)` | `lead.activity_schedule(type, date_deadline, summary, note, user_id)` | The assignee is subscribed as a follower (tested) and notified through `action_notify` if not the actor (source; the test users use inbox notifications) |
| Edit activity | `web_save` on `mail.activity` | `activity.web_save(vals, {})` | Reassigning subscribes and notifies the new assignee |
| Complete activity | `action_feedback(feedback)` | same | Posts a "done" message (subtype Activities, with the activity type), archives the activity, records `feedback` |
| "Done & schedule next" | opens the scheduling wizard (UI) | not offline: a *complete* command followed by a *schedule* command | — |

**Safe context:** the replay must **build** its context on the server.
- It may contain only `lang`, `tz` and `allowed_company_ids`, where the companies are the client's recorded companies **intersected with** `user.company_ids` (unknown ones dropped, to avoid an `AccessError` on the whole call).
- It must never carry client keys. This investigation hit the risk directly: a leftover `tracking_disable` key on a record's context silently suppressed all tracking and notifications for later writes. Other such keys include `mail_notrack`, `mail_create_nolog`, `active_test`, `default_*`, `install_mode` and `force_company`.
- **UI-only logic:** Odoo 20 `crm.lead` and `mail.activity` define no `@api.onchange`. Automations with the **"On UI change"** trigger run only when the form asks the server for onchange values, so a replayed write doesn't run them (tested). This is a real difference from online editing: flag it for product.

## 3. Side effects across commit, rollback and retry (AC-OFF-004.3, 004.4; ADR-004)

| Effect | When it happens | Full rollback (validation error, Odoo's serialization retry) | **Savepoint rollback** inside a larger transaction | Client retry after a lost response, **without** a receipt |
|---|---|---|---|---|
| Lead fields, stage, activities, messages (database) | in the transaction | undone | undone | edit / stage: no-op · **note: posted twice** · **activity: scheduled twice** · done: no new message, but `feedback` is overwritten (tested) |
| Tracking messages | pre-commit (`mail.tracking.*` in `precommit.data`) | undone | cleared (`_FlushingSavepoint.rollback`) | none for a no-op retry |
| Notification and assignment emails | `mail.mail` row + `send_after_commit` (post-commit) | dropped (`cr.rollback` clears post-commit) | rows undone; the callback finds nothing to send | **sent again** for a duplicated note or activity |
| Bus notifications (live UI) | post-commit | dropped | harmless (no rows) | repeated |
| **Automation webhook** | post-commit, 1 s timeout, at most once | dropped (post-rollback callbacks run on full rollback, tested; the webhook's logs "cancelled", source) | **still fires**: the post-commit callback survives a savepoint rollback. Tested: a webhook was posted for lead 801, whose stage change had been rolled back | fires again if the change repeats |
| Automation code action, database effects | in the transaction | undone; the committing attempt applies once (tested) | undone | repeated if the change repeats |
| Automation code action, **external call made inline** (custom code) | in the transaction | **repeated by every attempt**, including Odoo's own retries (up to 5, `retrying.py`) | repeated | repeated |
| PLS frequency counters | in the transaction | undone | undone | no-op for a repeated stage |

**CRM bridges:** of the auto-installed bridges, only `crm_iap_enrich` hooks `crm.lead`, and only on `create`: it triggers its enrichment cron, and the IAP call happens later in that cron. No bridge hooks the write, note or activity paths that replay uses (source). Lead creation stays online-only in release 1.

Rows exercised by tests: database effects, automation webhook, automation code action (database effects), and the client-retry column. Email, bus and tracking timing comes from source, because Odoo sends email immediately in test mode.

**Guarantees with receipts** (receipt written in the same transaction as the business effect):
- **Database effects:** exactly once.
- **Post-commit emails:** once in practice. If the process dies after commit, the mail cron sends the queued mail later. A crash after the SMTP server accepted the mail but before it was marked sent can cause a duplicate, which is the same at-least-once behaviour Odoo has online.
- **Webhooks:** at most once, as online.
- **Inline external calls in custom code actions:** can't be made exactly once by any receipt, as online.

**Flag for product decision:** state in product documentation that offline replay matches online behaviour, not exactly-once, for (a) automations that call external systems from inline code and (b) email delivery. Recommend that admins use webhook actions, which run after commit, rather than inline calls.

## 4. Proposed replay contracts (for WO-4 / WO-5)

1. **One command, one transaction.**
   - Run each command in its own transaction: business effect plus receipt, then commit; on failure, a **full** rollback.
   - Never use per-command savepoints inside a batch transaction: post-commit effects of failed commands would leak (§3, tested).
   - Simplest form: one HTTP request per command, sent in sequence per queue. Odoo's `retrying()` then provides safe automatic retries.
2. **Outcomes:**
   - `applied`
   - `conflict` (baseline ≠ current ≠ proposed)
   - `invalid` (`ValidationError`/`UserError`)
   - `denied` (`AccessError`)
   - `missing` (record gone)
   - `dependency_blocked`
   - `auth_required` (session expired)
   - `expired` (see §5)
   - `mismatch` (same ID with a different payload)
3. **Access** is re-checked at replay with the server-built context. A company the user has lost yields `denied` for that command, not a failure of the batch.
4. **Activities:**
   - Revalidate on replay: the activity type exists, is active and applies to `crm.lead`; the assignee is an active internal user.
   - Allow assignment to users without lead access, and completion or editing of one's own activity after losing lead access, because online allows both. Restricting either is a product decision.
5. **Notes:** follow the chatter route (check `write` on the lead, post as superuser with the actor as author). Mentions are limited to partners the actor can read.
6. **No onchange emulation.** "On UI change" automations don't run on replay (documented difference).
7. **Duplicate safety:** receipts are required for notes and activity scheduling. Edits, stage changes and completion still need receipts so that conflicts and outcomes stay consistent.

## 5. Receipt retention and compaction (decision, prototype tested)

- **Queue:** one owner's commands from one browser storage, identified by `(user, WO-1 enrollment key_id)`. Sequences are unique and increasing per queue, assigned by the client.
- **Per queue the server keeps:**
  - receipts `(sequence, command_id, payload fingerprint, final outcome, time)`, with no field values, so a duplicate can never disclose old data after access changes;
  - a **floor**: every sequence at or below it has a final receipt. The floor only grows and is kept for the life of the queue.
- **Compaction** deletes receipts at or below the floor once they are older than **30 days** (proposed default, configurable). It never deletes receipts above the floor.
- **On submit:**
  - Receipt exists: same ID and fingerprint returns the stored outcome; anything else returns `mismatch`.
  - At or below the floor with no receipt left: `expired`. The command is never executed; the client drops it and refreshes the record.
  - Otherwise execute, and store a receipt only for a final outcome.
  - `discard` is a final receipt with no execution, so a command dropped on the client never pins the floor.
- **Revoked or unknown enrollment:** commands are rejected (`auth_required`/`denied`), so the floor and receipts can be deleted once the enrollment is revoked.
- **Tested** (`test_receipt_retention.py`): unit cases plus 2,000 randomized schedules with lost responses, retries, reordering, blocked and non-final outcomes, discards and compaction. No command executed twice, and every one of 20,618 `expired` replies concerned a command that had already reached a final outcome, so `expired` never hides unexecuted work.
- **Residual:** a client offline for longer than the retention window that retries a command whose result it never received gets `expired`: "already processed, result unknown". Choose the window above the longest expected offline period.

## Tested vs proposed vs unverified

- **Tested on Odoo 20 (this environment):**
  - the access matrix and changes to it;
  - company context;
  - note and activity access;
  - the operation-to-method mapping;
  - tracking;
  - duplicate behaviour without receipts;
  - webhook and code-action behaviour across savepoint and full rollback;
  - the "On UI change" automation gap;
  - the retention rule as a model.
- **Read from source, not exercised:**
  - Production email and bus timing (post-commit), because in test mode Odoo sends email immediately (`mail_mail.send_after_commit`).
  - `retrying()` re-runs a request up to 5 times.
  - SMTP or cron duplicate windows.
- **Proposed:** the replay contracts (§4), the retention values (30 days, floor per queue), the cache revalidation call for WO-7, and the product flags.
- **Not covered:**
  - apps outside the installed 51 modules;
  - Enterprise;
  - real concurrent transactions (WO-4 tests concurrent receipt acquisition);
  - HTTP-level replay (WO-5).

## Product decisions flagged

1. Offline replay is not exactly-once for inline external calls in automations or for email delivery; same as online (§3).
2. "On UI change" automations don't run for offline edits (§2).
3. Whether offline replay should refuse activity assignees who can't read the lead, which is stricter than online (§1).
4. The receipt retention window (30 days proposed) against the longest supported offline period.
