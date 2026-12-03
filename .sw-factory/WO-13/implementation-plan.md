<!--lint disable strong-marker-->

# Implementation Plan: WO-13

**Work Order:** WO-13 — Verify server replay and permission scenarios
**Sources:**
- WO-13 description;
- blueprint `crm offline mode`:
  - `#CrmOfflineReplayController` and `CrmOfflineReceipt`;
  - REQ-OFF-004/005/007/008 key contracts;
  - Integration Contracts (notes, activities, effects match the online action);
  - ADR-004 and ADR-006 (per-command transactions, receipts and retention; webhooks at most once; "On UI change" automations not run);
- the WO-4 and WO-5 backend tests.

## Scope

The backend integration-test layer only. Production fixes belong to their build work orders: if a test found a defect, it would be reported against WO-4 or WO-5, not fixed here. Excluded: browser and device tests, backend changes, editing existing tests.

## Approach

1. **Map each WO-13 scenario** to the existing WO-4/WO-5 tests that already exercise it (the evidence map below). Add tests only for what is missing.
2. **New file `crm/tests/test_crm_offline_verification.py`:**
   - **`TestCrmOfflineParity` (HttpCase, through the real routes as a salesperson):** each supported operation is replayed on one lead, and the online client's own call is made on its twin. The routes are `web_save`, `/mail/message/post`, the scheduling wizard and `action_feedback`. Then the effects are compared: messages (type, subtype, author, activity type, text), notifications (partner, type), followers and field values. Write automations are included, and so are UI-change automations, which run for neither. Also covered: a deleted activity, company access removed before sync, and an expired login, including the exception name the client relies on.
   - **`TestCrmOfflineDelivery` (committed transactions):**
     - a webhook automation is called once, after the commit;
     - it is not called again for a resent command, or for a command that fails after the webhook was prepared;
     - a characterization test shows a savepoint rollback would still call it, which is why each command is its own transaction.
3. **Run the existing suites unchanged** on a fresh database (`-i crm,base_automation`), with at-install and post-install tests: `crm`, `base_automation`, `mail` (Python) and `web:TestOfflineKeyring`. Report results and pre-existing failures. Run the offline suites on `wo5_test`.
4. **Mutation checks** against the production replay, temporarily: tracking disabled, and `automated` not forced. The parity tests must fail.

## Evidence map (scenario → test)

| WO-13 scenario | Test |
|---|---|
| Lead, note and activity replay match online (notifications, automations, subscriptions, completion history) | `TestCrmOfflineParity`: lead edit, note, activity schedule, activity done, automations (new) |
| UI-only automations don't run | `test_automations_run_as_online_except_ui_change` (WO-5); `test_automations_match_online` (new) |
| External effects: online delivery guarantees | `test_webhook_once_after_commit_never_for_failures` (new) |
| Committed request, lost response, retry | `test_lead_write_applied_once` (WO-5); `test_success_commits_effect_and_receipt_together` (WO-4); webhook resend (new) |
| Concurrent identical commands | `test_concurrent_submissions_of_one_command`, `test_concurrent_commands_of_one_queue` (WO-4) |
| Changed payload, same id | `test_altered_resubmissions_mismatch` (WO-4); `test_altered_resubmission_and_discard` (WO-5) |
| Retention: 30-day floor, `expired`, `discard` | `test_compaction_and_expired`, `test_retention_period`, `test_discard_lets_floor_pass_gap`, `test_randomized_schedules` (WO-4) |
| Full rollback versus savepoint rollback of post-commit effects | `test_failure_rolls_back_everything` (WO-4); webhook tests (new) |
| Client context ignored | `test_client_context_is_never_applied`, `test_request_checks` (WO-5) |
| Deleted lead or activity | `test_rejected_changes_are_final_and_kept` (lead, WO-5); `test_deleted_activity_is_missing` (new) |
| Permission revocation | `test_rejected_changes_are_final_and_kept`, `test_note_needs_write_access` (WO-5); `test_revocation_races_command` (WO-4) |
| Multicompany isolation | `test_execution_companies` (WO-5); `test_company_access_is_rechecked` (new) |
| Expired login | `test_expired_login_applies_nothing_until_signed_in` (new) |
| Another user | `test_owner_and_enrollment` (WO-5); `test_enrollment_and_owner_checks` (WO-4) |
| Dependency blocking | `test_failed_dependency_blocks_dependent` (WO-5) |
| Partial field conflicts | `test_conflicting_field_is_held_and_others_apply`, `test_equal_value_is_not_a_conflict` (WO-5) |
| Local activity references | `test_activity_schedule_then_complete_through_local_reference` (WO-5) |
| Server validation applied; rejected kept | `test_rejected_changes_are_final_and_kept`, `test_activity_choices_are_revalidated` (WO-5) |

## Files

1. `crm/tests/test_crm_offline_verification.py` (new).
2. `crm/tests/__init__.py`: imports it.

## Tests

The new tests above. The existing suites run unchanged, with results in `evidence/`.
