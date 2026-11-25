<!--lint disable strong-marker-->

# Review Log: WO-2

**Work Order:** WO-2 — Verify CRM access and replay side effects
**Initialized At (UTC):** 2026-11-25T19:07:38Z

This file records review and verification rounds. Append new rounds; do not overwrite prior rounds.

---

## Round 1

**Reviewer:** run inline by the implementing agent on 2026-11-25. No review subagent was spawned: this session only spawns agents at the user's explicit request.
**Change set:** `.sw-factory/WO-2/**` (git-ignored execution files):
- probe module `evidence/addons/test_crm_offline_probe/` (8 files);
- `findings.md`, `implementation-plan.md`, `evidence/results/*`.

No tracked repository file changed on this branch. The untracked WO-1 prototype files under `addons/web/static/src/core/offline/` are not part of WO-2.

### Requirements Alignment

**Blocking:** none.

**Advisory:**
- **AC-OFF-004.4 (exactly once)** is satisfiable for database effects only with WO-4 receipts. External effects are documented as matching online behaviour and flagged for a product decision (findings §3).
- **AC-OFF-007.3** is satisfied only "once the change is known". The cache revalidation call is a WO-7 proposal, not tested here.

### Blueprint Alignment

**Blocking:** none.

**Advisory:**
- The findings refine `#CrmOfflineReplayController` / ADR-004 with "one command, one transaction" (no savepoint batching), server-built context, the outcome set and the retention floor.
- The blueprint still says the "receipt-retention policy … remain[s an] implementation decision". Suggest an update after approval.

### Architecture And Conventions

**Blocking:** none.

**Advisory:**
- The probe lives outside production modules and loads only through an extra addons path.
- It reuses `TestCrmCommon` / `_activate_multi_company` and Odoo test helpers (`flush_tracking`, `mock_mail_gateway`).
- 8 files, within the WO's 5–10 file bound.
- An inline `__import__('json')` was replaced with a module import.

### Tests And Build

**Commands run:**
- Upstream CRM tests: `odoo-bin … -d wo2_smoke -u crm --test-enable --test-tags "/crm:TestCrmLeadMultiCompany,/crm:TestCrmLeadNotify,/crm:TestCrmActivity,/crm:TestCRMLead,/crm:TestCrmPls"` → 0 failed of 34. The first run had 5 phone-formatting failures until the optional `phonenumbers` library was installed in the venv.
- Probe on the reused database: `odoo-bin … -d wo2_smoke -u test_crm_offline_probe --test-enable --test-tags /test_crm_offline_probe` → 0 failed of 23.
- Probe on a new database: `odoo-bin … -d wo2_probe_fresh -i test_crm_offline_probe …` → 0 failed of 25. That's the 23 probe tests plus web's two JavaScript suite entries, which the fresh install reports. The access matrix is identical to the reused database.

**Blocking:** none.

**Advisory:**
- Email and bus timing can't be observed in Odoo test mode, which sends email immediately. Those rows are labelled source-based in the findings.
- Real concurrent transactions are left to WO-4.

### User-Facing Verification

**Skipped:** yes. WO-2 is a backend investigation with no UI or user-visible output.

**Evidence:** n/a

**Blocking:** none.

**Advisory:** none.

### Security, Privacy, And Data Safety

**Skipped:** no.

**Blocking:** none.

**Advisory:**
- **Database safety:** tests run only against the private local cluster (`~/dev/odoo-runtime`, port 5433) with throwaway databases, and change no access rules.
- **Security finding (findings §3):** a savepoint rollback leaves webhook post-commit callbacks registered, so replay must not batch commands in savepoints.
- **Security finding (findings §2):** client context must never reach replay.

### Round 1 Verdict

- Total blocking: 0
- Total advisory: 9
- Files reviewed: 8 probe files, `findings.md`, `implementation-plan.md`, results
- **Verdict:** APPROVED. The replay contracts and the retention rule are still proposals awaiting the user's approval, before any blueprint suggestions.

---

## Round 2 (closeout, 2026-11-25)

**Reviewer:** run inline by the implementing agent, again without a review subagent.
**Scope:** the requirements after the WO-2 reconciliation, the blueprint (ADR-006 accepted 19:30 UTC), the work orders aligned to the accepted wording (WO-2, 4, 5, 6, 10, 13, 14), and the shared evidence.

### Requirements Alignment

**Blocking:**
- The 6 requirement suggestions (AC-OFF-004.3/004.4 rewording, 004.7–004.12, four terms, the boundary paragraph) were accepted by the assignee in Claude Code. At review time 8090 still lists them as **7 unresolved suggestion threads**. WO-2 can't be marked complete until they're accepted in 8090.

**Advisory:**
- Outside WO-2's scope: the requirements still say "The local-unlock mechanism and secure same-user key recovery remain blocking technical investigations" and call local unlock an investigation gate, but WO-1 is marked Completed. Flagged for WO-1's owner; not changed here.

### Blueprint Alignment

**Blocking:** none.

**Advisory:** none. ADR-006, `CrmOfflineReceipt` and the outcome set match AC-OFF-004.7–004.12: retention is "at least 30 days" in the requirements and floor plus 30 days in the blueprint.

### Architecture And Conventions

**Blocking:** none.

**Advisory:** none.

**What changed in the work orders:**
- They now copy the accepted AC text word for word.
- **Scope fixes:**
  - WO-4: queue-scoped identity, full rollback, ADR-006 retention.
  - WO-5: server-built context, one command per transaction, the full outcome set, the side-effect rules.
  - WO-6: enrollment key, discard, expired handling.
  - WO-10: an "expired" status.
  - WO-13: ADR-006 side-effect expectations, retention and rollback cases.
  - WO-14: expired changes.
- WO-3, 7, 8, 9, 11 and 12 contain nothing that contradicts ADR-006 and were left unchanged.
- WO-1 is untouched.

### Tests And Build

**Commands run:** none new. Round 1 results stand (probe 23/23 on reused and fresh databases; upstream CRM 34/34).

**Blocking:** none.

**Advisory:**
- No production receipt or replay code exists. The evidence README says so, so that nothing implies WO-4/WO-5 code has passed these tests.

### User-Facing Verification

**Skipped:** yes. Documentation and investigation only.

### Security, Privacy, And Data Safety

**Skipped:** no.

**Blocking:** none.

**Advisory:**
- The evidence is published to a public fork with the assignee's approval.
- A scan of the raw logs found no credentials. The files contain 8090 project and document IDs and local paths.

### Comment Threads

- **Answered but not resolved:** the requirements thread "Open decisions before implementation". Its four questions are answered in the accepted requirements, but 8090 needs a rating of its agent's comment to resolve it, and that is for the assignee to give.
- **Left open:**
  - the blueprint design-gates thread: device verification is still outstanding;
  - the 7 requirement suggestion threads: these are the pending accepts;
  - the WO-1 and WO-2 report threads: these are reports, not questions.

### Round 2 Verdict

- Total blocking: 1 (the requirement suggestions are not yet accepted in 8090)
- Total advisory: 3
- **Verdict:** CHANGES_REQUESTED until 8090 shows the requirement suggestions accepted. Re-check, then mark WO-2 Completed.

---

## Round 3 (closeout, 2026-11-25)

**Reviewer:** run inline by the implementing agent.
**Scope:** the Round 2 blocker, evidence access, and project records.

- **Requirements:** the 6 suggestions were accepted in 8090 at 19:53 UTC; the requirements show no pending edits. Round 2's blocker is cleared.
- **Evidence:** branch `wo-2-crm-access-replay-investigation` is pushed to `pujol472-create/odoo` and publicly readable. Before the push, the commit was rewritten to drop machine-specific paths.
- **Consistency:** the requirements (AC-OFF-004.3/004.4 and 004.7–004.12), the blueprint (ADR-006, `CrmOfflineReceipt`) and WO-2/4/5/6/10/13/14 agree. WO-1 is untouched.
- **Comments:** the requirements thread "Open decisions before implementation" is answered; resolving it needs the assignee's rating.
- **Remaining limits (unchanged, documented):**
  - apps outside the tested 51-module set, and Enterprise;
  - concurrent receipts (WO-4) and HTTP replay (WO-5);
  - email and bus timing comes from source reading;
  - no production receipt or replay code exists yet.

### Round 3 Verdict

- Total blocking: 0
- **Verdict:** APPROVED. WO-2 can be marked Completed.

---

<!-- template below kept for subsequent rounds -->
## Round 1 (template)

### Requirements Alignment

**Blocking:**

**Advisory:**

### Blueprint Alignment

**Blocking:**

**Advisory:**

### Architecture And Conventions

**Blocking:**

**Advisory:**

### Tests And Build

**Commands run:**

**Blocking:**

**Advisory:**

### User-Facing Verification

**Skipped:** _yes/no_ - _reason if yes_

**Evidence:**

**Blocking:**

**Advisory:**

### Security, Privacy, And Data Safety

**Skipped:** _yes/no_ - _reason if yes_

**Blocking:**

**Advisory:**

### Round 1 Verdict

- Total blocking:
- Total advisory:
- Files reviewed:
- **Verdict:** _APPROVED or CHANGES_REQUESTED_

---

<!-- Subsequent rounds: copy the structure above and increment the round number. -->
