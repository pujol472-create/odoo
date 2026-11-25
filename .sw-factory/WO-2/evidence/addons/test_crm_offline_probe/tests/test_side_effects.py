"""Side effects across commit, rollback, Odoo's own serialization retry and a client
retry after a lost response (AC-OFF-004.3, 004.4; blueprint ADR-004)."""
import json
from unittest.mock import patch

from odoo import fields
from odoo.tests import tagged

from .common import OfflineProbeCommon, emit


@tagged('post_install', '-at_install', 'wo2_probe')
class TestOfflineReplaySideEffects(OfflineProbeCommon):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.inline_calls = []
        cls.model_lead = cls.env['ir.model']._get('crm.lead')
        stage_field = cls.env['ir.model.fields']._get('crm.lead', 'stage_id')
        priority_field = cls.env['ir.model.fields']._get('crm.lead', 'priority')
        Automation = cls.env['base.automation']
        cls.auto_webhook = Automation.create({
            'name': 'WO2 webhook on won stage', 'model_id': cls.model_lead.id, 'trigger': 'on_stage_set',
            'trg_field_ref': cls.stage_team1_won.id, 'trigger_field_ids': [(4, stage_field.id)],
        })
        cls.env['ir.actions.server'].create({
            'name': 'WO2 webhook', 'model_id': cls.model_lead.id, 'state': 'webhook',
            'webhook_url': 'https://hooks.example.invalid/wo2', 'base_automation_id': cls.auto_webhook.id,
            'usage': 'base_automation',
        })
        cls.auto_code = Automation.create({
            'name': 'WO2 inline code on write', 'model_id': cls.model_lead.id, 'trigger': 'on_create_or_write',
            'trigger_field_ids': [(4, priority_field.id)],
        })
        cls.env['ir.actions.server'].create({
            'name': 'WO2 inline effect', 'model_id': cls.model_lead.id, 'state': 'code',
            'code': "record.message_post(body='automation ran', message_type='comment', subtype_xmlid='mail.mt_note')",
            'base_automation_id': cls.auto_code.id, 'usage': 'base_automation',
        })
        cls.auto_onchange = Automation.create({
            'name': 'WO2 UI onchange', 'model_id': cls.model_lead.id, 'trigger': 'on_change',
            'on_change_field_ids': [(4, priority_field.id)],
        })
        cls.env['ir.actions.server'].create({
            'name': 'WO2 onchange effect', 'model_id': cls.model_lead.id, 'state': 'code',
            'code': "record['description'] = '<p>set by UI onchange automation</p>'",
            'base_automation_id': cls.auto_onchange.id, 'usage': 'base_automation',
        })

    def _postcommit_count(self):
        return len(self.env.cr.postcommit._funcs)

    def test_webhook_registered_after_commit_and_rollback_semantics(self):
        """Webhooks wait for commit; a full rollback drops them; a savepoint rollback does not."""
        rep, lead = self.user_sales_salesman, self.leads['own']
        start = self._postcommit_count()
        with self.env.cr.savepoint():
            lead.with_user(rep).write({'stage_id': self.stage_team1_won.id})
        after_success = self._postcommit_count() - start

        other = self.leads['unassigned']
        start = self._postcommit_count()
        try:
            with self.env.cr.savepoint():
                other.with_user(rep).write({'stage_id': self.stage_team1_won.id})
                raise RuntimeError('command failed after the automation ran')
        except RuntimeError:
            pass
        other.invalidate_recordset()
        leaked = self._postcommit_count() - start

        # Run the pending post-commit callbacks as a commit would, with HTTP mocked.
        with patch('requests.post') as post:
            post.return_value.raise_for_status.return_value = None
            self.env.cr.postcommit.run()
        posted_ids = sorted(json.loads(call.kwargs['data'])['_id'] for call in post.call_args_list)
        emit('WEBHOOK-ROLLBACK', {
            'postcommit_callbacks_after_successful_command': after_success,
            'postcommit_callbacks_left_by_rolled_back_savepoint': leaked,
            'rolled_back_lead_stage_is_won': other.stage_id == self.stage_team1_won,
            'webhook_posted_for_lead_ids': posted_ids,
            'committed_lead': lead.id, 'rolled_back_lead': other.id,
        })
        self.assertFalse(other.stage_id == self.stage_team1_won)
        self.assertIn(lead.id, posted_ids)

    def test_full_rollback_clears_postcommit(self):
        """Odoo's retrying() rolls the whole transaction back before retrying: callbacks are dropped."""
        with self.registry.cursor() as cr:
            fired = []
            cr.postcommit.add(lambda: fired.append('postcommit'))
            cr.postrollback.add(lambda: fired.append('postrollback'))
            cr.rollback()
            left = len(cr.postcommit._funcs)
        emit('FULL-ROLLBACK', {'postcommit_left': left, 'fired': fired})
        self.assertEqual(left, 0)

    def test_inline_effects_run_once_per_attempt(self):
        """Effects done inside the transaction (code actions) repeat on Odoo's serialization retry
        only in the DB of the attempt that commits; outside effects in code actions would repeat."""
        rep, lead = self.user_sales_salesman, self.leads['own']
        before = len(lead.message_ids)
        for attempt in range(2):  # attempt 1 fails (e.g. serialization), attempt 2 commits
            try:
                with self.env.cr.savepoint():
                    lead.with_user(rep).write({'priority': str(attempt + 2)})
                    if attempt == 0:
                        raise RuntimeError('serialization failure')
            except RuntimeError:
                pass
        lead.invalidate_recordset()
        emit('INLINE-AUTOMATION', {'automation_messages_in_db': len(lead.message_ids) - before})
        self.assertEqual(len(lead.message_ids) - before, 1)

    def test_onchange_automation_is_ui_only(self):
        rep, lead = self.user_sales_salesman, self.leads['own']
        lead.with_user(rep).write({'priority': '3'})
        via_write = lead.description
        form = lead.with_user(rep).onchange({'priority': '1'}, ['priority'], {'priority': {}, 'description': {}})
        emit('ONCHANGE-AUTOMATION', {
            'description_after_write': str(via_write),
            'onchange_returns_description': form.get('value', {}).get('description'),
        })
        self.assertNotIn('set by UI onchange automation', str(via_write))

    def test_client_retry_without_receipt(self):
        """The same command sent twice (lost response) with no receipt: what duplicates."""
        rep, lead = self.user_sales_salesman, self.leads['own']
        Message = self.env['mail.message']
        Activity = self.env['mail.activity'].with_context(active_test=False)
        results = {}

        def count():
            self.flush_tracking()
            return (Message.search_count([('model', '=', 'crm.lead'), ('res_id', '=', lead.id)]),
                    Activity.search_count([('res_model', '=', 'crm.lead'), ('res_id', '=', lead.id)]))

        commands = {
            'field_edit': lambda: lead.with_user(rep).web_save({'expected_revenue': 999}, {}),
            'stage_change': lambda: lead.with_user(rep).web_save({'stage_id': self.stage_team1_2.id}, {}),
            'note': lambda: lead.with_user(rep).message_post(body='note', message_type='comment', subtype_xmlid='mail.mt_note'),
            'activity_schedule': lambda: lead.with_user(rep).activity_schedule(
                'mail.mail_activity_data_todo', date_deadline=fields.Date.today(), summary='dup?', user_id=rep.id),
        }
        for name, run in commands.items():
            m0, a0 = count()
            run()
            m1, a1 = count()
            run()
            m2, a2 = count()
            results[name] = {'first': {'messages': m1 - m0, 'activities': a1 - a0},
                             'retry': {'messages': m2 - m1, 'activities': a2 - a1}}
        activity = lead.with_user(rep).activity_schedule('mail.mail_activity_data_todo', user_id=rep.id, summary='complete twice')
        m0, _ = count()
        activity.with_user(rep).action_feedback(feedback='done')
        m1, _ = count()
        activity.with_user(rep).action_feedback(feedback='done again')
        m2, _ = count()
        results['activity_done'] = {'first': {'messages': m1 - m0}, 'retry': {'messages': m2 - m1},
                                    'feedback_after_retry': activity.feedback}
        emit('CLIENT-RETRY', results)
        self.assertEqual(results['note']['retry']['messages'], 1, "a retried note is posted twice without a receipt")
        self.assertEqual(results['activity_schedule']['retry']['activities'], 1)
        self.assertEqual(results['activity_done']['retry']['messages'], 0)
