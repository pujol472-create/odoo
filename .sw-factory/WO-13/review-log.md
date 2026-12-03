<!--lint disable strong-marker-->

# Review Log: WO-13

**Work Order:** WO-13 — Verify server replay and permission scenarios
**Initialized At (UTC):** 2026-12-03T16:33:30Z

This file records review and verification rounds. Append new rounds; do not overwrite prior rounds.

---

## Round 1

**Reviewer:** run inline on 2026-12-03 by the implementing agent; no review subagent was spawned.
**Change set:** branch `wo-13-verify-replay`, built on `wo-12-gate-server-only`. 2 files: `crm/tests/test_crm_offline_verification.py` (new) and `crm/tests/__init__.py`. No production code changed; no existing test changed.

### Requirements Alignment

**Blocking:** none.

**Evidence** (the plan's evidence map links every WO-13 scenario to a test):
- **AC-OFF-004.3 (same result as online):** parity tests compare replay with the web client's own call on a twin lead, for a lead edit (`web_save`), a note (`/mail/message/post`), scheduling (the dialog's create plus `action_schedule_activities`), completion (`action_feedback`) and write automations. Messages, notifications, followers and values are equal.
- **AC-OFF-004.7 (no UI-only automations):** a stage "On UI change" automation runs neither offline nor online on save.
- **AC-OFF-004.8 (external effects as online):**
  - a webhook is called once, after the commit; not for a resend, and not for a command rolled back after it was prepared;
  - a savepoint rollback would have called it (characterization).
- **AC-OFF-004.4 and 004.9 (exactly once, original result on resend):** WO-4 and WO-5 receipt and lost-response tests, plus the webhook resend.
- **AC-OFF-004.10 and 004.11 (retention, expired):** WO-4 compaction, retention and discard tests, and 2,000 randomized schedules.
- **AC-OFF-003.6 and 003.7 (server validation, rejection kept):** WO-5 rejected and revalidated-choice tests; the webhook test's automation rejection gives `invalid` with the message.
- **AC-OFF-007.1 (never more than online):**
  - company removal before sync gives `denied`, without the lead name, while the other company's change applies (new);
  - WO-5 denied tests.
- **AC-OFF-007.5 (another user):** WO-4/WO-5 owner and enrollment tests. An expired login applies nothing; the same user then syncs once (new).
- **AC-OFF-008.1, 008.3 and 008.5 (conflicts):** WO-5 partial conflict tests.
- **Deleted activity:** `missing` for completion and edit, and nothing posted (new).

**Advisory:**
- **Unverified external delivery limits:** real webhook HTTP delivery (mocked), the mail cron sending queued email (unchanged, not exercised), inline external calls in custom automation code (repeat by design), and devices (WO-14). Listed in `evidence/existing-suites-summary.txt`.

### Blueprint Alignment

**Blocking:** none.

**Evidence:**
- Replay matches the Integration Contracts: notes as the chatter route, activities through `activity_schedule` (`automated=False`, as the dialog) and `action_feedback`, server-built context.
- ADR-006's per-command transaction is confirmed by the webhook tests.
- The expired-login exception name (`odoo.http.session.SessionExpiredException`) matches the one the WO-6 client pauses on.

### Architecture And Conventions

**Blocking:** none.

**Advisory:**
- **Twin-lead comparison:** the effects are normalized by removing ids and the lead's name, which appears in the assignment notification. The stage date is compared as "moved", since both are "now".
- **Committed-transaction tests** clean up their records, automations and enrollment.
- **Lint:** ruff passes.

### Tests And Build

**Commands run:**
- **WO-13:** the two new classes give **10/10**. All offline backend suites on `wo5_test` give **61/61** (`evidence/offline-backend-tests.log`).
- **Mutation checks** on the production replay (reverted): with `tracking_disable` in the server-built context, or without `automated=False` when scheduling, 3 parity tests fail (lead edit, automations, scheduling).
- **Existing suites unchanged, fresh database** (`evidence/existing-suites-summary.txt`):

```
701 tests, 9 failed, 0 errors
crm 183 / 0 failed   base_automation 10 / 0 failed   web 18 / 1 failed   mail 253 / 8 failed
```

- **The 9 failures are pre-existing:**
  - the 8 `TestMailPublicPage` tours fail identically on unmodified `origin/20.0` in a fresh database with only `mail` ("8 failed of 17");
  - `MobileWebSuite` failed only on the two @mail hoot tests in the desktop baseline since WO-7.

**Blocking:** none.

### User-Facing Verification

**Skipped:** yes. This is a backend verification order with no UI; browser and device scenarios are WO-14.

### Security, Privacy, And Data Safety

**Skipped:** no.

**Blocking:** none.

**Advisory:** these tests confirm no record data in denied replies (company case) and no execution without the owner's valid session. No production code changed.

### Round 1 Verdict

- Total blocking: 0
- Total advisory: 2
- Files reviewed: 2
- **Verdict:** APPROVED

---

<!-- Subsequent rounds: copy the structure above and increment the round number. -->
