# WO-2 Evidence: CRM Access and Replay Side Effects

This folder is investigation evidence for 8090 work order WO-2 ("Verify CRM access and replay side effects"). It contains **no production code**: the probe module is a tests-only Odoo module that is loaded only through an extra addons path. The decisions it supports are recorded in the CRM Offline Mode blueprint as ADR-006.

## Tests actually run

| What | Result | Raw output |
|---|---|---|
| Probe module `addons/test_crm_offline_probe`, 23 tests | 23/23 pass on a reused database. On a fresh database: 0 failed of 25 (the 23 probe tests plus web's two JavaScript suite entries) | `results/raw/probe-reused-db.log`, `results/raw/probe-fresh-db.log` |
| Upstream CRM tests: `TestCrmLeadMultiCompany`, `TestCrmLeadNotify`, `TestCrmActivity`, `TestCRMLead`, `TestCrmPls` | 34/34 pass, after adding the optional `phonenumbers` library (5 phone-formatting tests fail without it) | `results/raw/upstream-crm-tests.log` |
| Retention rule model (inside the probe) | 2,000 randomized schedules; no command executed twice; every one of 20,618 `expired` replies concerned a command that had already reached a final outcome | `results/probe-findings.jsonl` (`RETENTION-PROPERTY`) |

**Environment (2026-11-25):**
- Odoo 20.0 at commit `4b3ae5a`.
- Python 3.13 with Odoo's `requirements.txt` (`psycopg2-binary` substituted, `python-ldap` omitted, `phonenumbers` and `markdown2` added).
- PostgreSQL 17.12 on macOS (Apple M5 Pro).
- Installed modules: `crm` + `base_automation` and the 51-module set Odoo auto-installs with them. `sparse-checkout-patterns.txt` lists that module set.
- Every finding is a `WO2-*` line in the logs, collected into `results/probe-findings.jsonl`.

**To re-run** (from the repository root; adjust the database flags to your setup):

```
python odoo-bin --addons-path=addons,odoo/addons,.sw-factory/WO-2/evidence/addons \
  -d <new-db> -i test_crm_offline_probe --test-enable \
  --test-tags /test_crm_offline_probe --stop-after-init
```

## Approved design decisions (not code)

These were approved by the WO-2 assignee on 2026-11-25 and recorded in the blueprint as ADR-006. The requirement updates are pending review in 8090.

- **One command per transaction:**
  - The business effect and its change receipt commit together.
  - A failure is a full rollback.
  - Commands are never batched in savepoints: post-commit effects such as webhooks survive a savepoint rollback (tested).
- **Server-built context:** language, time zone, and the command's companies intersected with the user's companies. Client context is never applied.
- **Receipts per queue:**
  - A queue is one owner plus one browser-storage enrollment.
  - Each queue keeps a floor below which every command is final. Receipts at or below the floor are deleted after 30 days.
  - A command whose receipt was deleted is answered `expired` and never executed again.
  - A dropped command is sent as `discard`.
- **External effects** (email, webhooks, external calls from automations) keep Odoo's online delivery guarantees. Exactly-once applies to database effects only.
- **UI-only automations** ("On UI change") do not run during replay.

**No production receipt or replay code exists yet.** WO-4 (receipts) and WO-5 (replay) will implement these decisions. Nothing here shows that their code passes these tests; WO-13 is the work order that verifies it.

## Not tested

- Apps outside the installed 51-module set (for example `sale_crm`, `website_crm`, `crm_livechat`), which can add access rules and side effects.
- Odoo Enterprise modules.
- Real concurrent transactions against a receipt table (WO-4), and HTTP-level replay (WO-5).
- Production email and bus timing: Odoo sends email immediately in test mode, so the after-commit behaviour comes from source reading (`mail_mail.send_after_commit`).
- SMTP duplicate windows and webhook delivery under process crashes, which are inferred from source.

## Files

- `../findings.md`: the full findings, with tested vs proposed vs unverified marked.
- `../review-log.md`: review round 1 (APPROVED; run inline, without a separate reviewer agent).
- `../checklist.md`, `../implementation-plan.md`, `../context.md`: the execution record.
- `addons/test_crm_offline_probe/`: the tests.
- `results/`: extracted findings, the run summary, and raw logs.
