<!--lint disable no-undefined-references strong-marker-->

# Implementation Plan: WO-2

**Work Order:** WO-2 — Verify CRM access and replay side effects
**Created At (UTC):** 2026-11-25T19:40:00Z

## Summary

WO-2 is a backend investigation. It runs a real Odoo 20 instance and establishes the following:
1. The effective CRM access matrix: record access by role, company and assignment, and what happens when access changes.
2. The authoritative business method and safe context for each allowlisted offline operation.
3. Which side effects (notifications, subscriptions, automations, CRM hooks, external calls) happen once, happen again, or vanish across commit, rollback, Odoo's own serialization retry, and a client retry after a lost response.
4. A receipt retention and compaction rule that can never let an old command ID execute again.

Findings become reviewed replay contracts for WO-4 (receipts), WO-5 (replay) and WO-7 (snapshots). No replay endpoint, receipt model or access-rule change ships.

## Environment

- PostgreSQL 17.12 (Homebrew), private cluster at `~/dev/odoo-runtime/pgdata`, port 5433, started with `pg_ctl` (no system service).
- Python 3.13 venv at `~/dev/odoo-runtime/venv` with Odoo's `requirements.txt` (`psycopg2-binary` substituted; `python-ldap` omitted).
- Sparse checkout widened to the Odoo core plus the dependency closure of `crm` and `base_automation` (25 modules). Auto-install bridge modules outside that closure are not present, and that limitation is stated with the results.

## Code Reuse And Package Structure

Existing code inspected and reused:

- **Access rules:** `odoo/addons/base/models/ir_access.py`. Group permissions are OR'ed; global entries are restrictions, AND'ed. Plus `addons/crm/security/ir.access.csv` and `addons/sales_team/security/*`.
- **CRM write path:** `addons/crm/models/crm_lead.py` `write()`: stage date, won/lost probability, `date_closed`, PLS frequency updates.
- **Activities:** `addons/mail/models/mail_activity.py` (`create`/`write` subscribe the assignee and notify; `action_feedback`/`_action_done` post a message, chain the next activity, archive or unlink) and `mail_activity_mixin.activity_schedule`.
- **Notes:** `mail_thread.message_post`, and `_notify_thread_by_email` with `send_after_commit`.
- **Post-commit hooks:** `bus.bus._sendone`, `mail.mail.send_after_commit`, and webhook server actions (`ir_actions.py:1088`).
- **Retry:** `odoo/http/retrying.py` re-runs a whole request up to 5 times on serialization failure.
- **Automations:** `base_automation` triggers, including `on_change`, which runs only on UI onchange.
- **Existing tests:** `addons/crm/tests/common.py` (`TestCrmCommon` users and companies) and the `addons/crm/tests/test_crm_lead_multicompany.py` patterns.

Files created (evidence-only test module, outside production modules, loaded with an extra addons path):

- `.sw-factory/WO-2/evidence/addons/test_crm_offline_probe/__manifest__.py`, `__init__.py`
- `.../tests/__init__.py`
- `.../tests/test_access_matrix.py`: an effective read/write/create/unlink matrix per role × assignment × company, a known access change, and archived and lost leads.
- `.../tests/test_operation_mapping.py`: each allowlisted operation through its authoritative method, compared with the online path's effects.
- `.../tests/test_side_effects.py`: commit, rollback, serialization retry, and duplicate execution for notes, activities, stage changes and automations (webhook, email, code action, `on_change`).
- `.../tests/test_receipt_retention.py`: a prototype of the retention/compaction rule (a pure-Python model of a per-queue low watermark), tested against reordering, blocked commands and expiry.

The results and the decision record go in `.sw-factory/WO-2/findings.md`.

## Steps

1. Start the runtime; install `crm` and `base_automation` with the probe module, and run a smoke test.
2. Access matrix tests (step 1 prerequisite).
3. Operation mapping tests.
4. Side-effect tests (commit/rollback/retry), using `cr.postcommit`/`precommit` inspection, mail/bus capture, and mocked HTTP for webhooks.
5. Retention prototype and tests.
6. Write the findings and the proposed contracts; flag external effects that can't be made exactly-once for a product decision.

Steps 2–5 are independent once step 1 passes.

## Testing

- `odoo-bin --addons-path=addons,odoo/addons,.sw-factory/WO-2/evidence/addons -d wo2_probe -i test_crm_offline_probe --test-tags /test_crm_offline_probe --stop-after-init` against the private cluster.
- Regression context: run the relevant existing CRM tests (`/crm:TestCrmLeadMultiCompany`, the `/crm` access and activity tests) to make sure the environment behaves like upstream.
- No browser or E2E work: WO-2 is backend only.
