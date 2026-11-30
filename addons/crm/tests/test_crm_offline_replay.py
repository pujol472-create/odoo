# Part of Odoo. See LICENSE file for full copyright and licensing details.

import uuid

from odoo.tests import HttpCase, new_test_user, tagged
from odoo.tests.common import JsonRpcException
from odoo.tools import mute_logger


@tagged('post_install', '-at_install')
class TestCrmOfflineReplay(HttpCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.rep = new_test_user(cls.env, 'offline_replay_rep', groups='sales_team.group_sale_salesman',
                                email='rep@example.com')
        cls.colleague = new_test_user(cls.env, 'offline_replay_colleague', groups='sales_team.group_sale_salesman')
        cls.manager = new_test_user(cls.env, 'offline_replay_manager', groups='sales_team.group_sale_manager')
        cls.portal = new_test_user(cls.env, 'offline_replay_portal', groups='base.group_portal')
        cls.stage_new, cls.stage_next = cls.env['crm.stage'].search([('is_won', '=', False)], order='sequence', limit=2)
        cls.lead = cls.env['crm.lead'].create({
            'name': 'Acme renewal', 'user_id': cls.rep.id, 'expected_revenue': 1000,
            'priority': '1', 'stage_id': cls.stage_new.id, 'type': 'opportunity',
        })
        cls.colleague_lead = cls.env['crm.lead'].create({
            'name': 'Globex pilot', 'user_id': cls.colleague.id, 'type': 'opportunity',
        })
        cls.todo = cls.env.ref('mail.mail_activity_data_todo')
        cls.key = cls.env['res.users.offline.keyring'].sudo().create({
            'user_id': cls.rep.id, 'key_id': uuid.uuid4().hex,
        }).key_id

    def setUp(self):
        super().setUp()
        self.sequence = 0
        self.authenticate(self.rep.login, self.rep.login)

    def command(self, operation, target, payload, baseline=None, dependencies=(), user=None, **values):
        self.sequence += 1
        return {
            'command_id': str(uuid.uuid4()),
            'sequence': self.sequence,
            'owner': {'db': self.env.cr.dbname, 'uid': (user or self.rep).id},
            'enrollment_key_id': self.key,
            'operation': operation,
            'target': target,
            'payload': payload,
            'baseline': baseline or {},
            'dependencies': list(dependencies),
            'companies': [self.env.company.id],
            'status': 'pending',
            'created_at': '2026-11-30T10:00:00Z',
            **values,
        }

    def lead_edit(self, lead, payload, baseline, **values):
        return self.command('lead_write', {'model': 'crm.lead', 'id': lead.id}, payload, baseline, **values)

    def replay(self, command, **params):
        reply = self.make_jsonrpc_request('/crm/offline/replay', {'command': command, **params})
        self.env.invalidate_all()
        return reply

    def receipts(self, command):
        return self.env['crm.offline.receipt'].search([('command_id', '=', command['command_id'])])

    def tracking_messages(self, lead):
        return lead.message_ids.filtered(lambda message: message.message_type == 'tracking')

    # ------------------------------------------------------------
    # Lead edits
    # ------------------------------------------------------------

    def test_lead_write_applied_once(self):
        command = self.lead_edit(
            self.lead,
            {'expected_revenue': 5000, 'priority': '3', 'stage_id': self.stage_next.id},
            {'expected_revenue': 1000, 'priority': '1', 'stage_id': self.stage_new.id},
        )
        tracked_before = len(self.tracking_messages(self.lead))
        reply = self.replay(command)
        self.assertEqual(reply['outcome'], 'applied')
        self.assertEqual(reply['applied_fields'], ['expected_revenue', 'priority', 'stage_id'])
        self.assertEqual(reply['conflicts'], {})
        self.assertEqual(reply['server_values'], {
            'expected_revenue': 5000.0, 'priority': '3', 'stage_id': self.stage_next.id,
        })
        self.assertEqual(
            (self.lead.expected_revenue, self.lead.priority, self.lead.stage_id),
            (5000, '3', self.stage_next),
        )
        # tracked as the same online edit
        tracked = len(self.tracking_messages(self.lead))
        self.assertGreater(tracked, tracked_before)

        again = self.replay(command)
        self.assertEqual((again['outcome'], again['replayed']), ('applied', True))
        self.assertEqual(again['server_values']['expected_revenue'], 5000.0)
        self.assertEqual(len(self.tracking_messages(self.lead)), tracked, "a retry adds no tracking")

    def test_conflicting_field_is_held_and_others_apply(self):
        self.lead.with_user(self.manager).expected_revenue = 2000  # changed online meanwhile
        self.env.flush_all()
        command = self.lead_edit(
            self.lead, {'expected_revenue': 5000, 'priority': '3'}, {'expected_revenue': 1000, 'priority': '1'},
        )
        reply = self.replay(command)
        self.assertEqual(reply['outcome'], 'conflict')
        self.assertEqual(reply['conflicts'], {
            'expected_revenue': {'baseline': 1000, 'server': 2000.0, 'proposed': 5000},
        })
        self.assertEqual(reply['applied_fields'], ['priority'])
        self.assertEqual((self.lead.expected_revenue, self.lead.priority), (2000, '3'))
        self.assertEqual(self.receipts(command).outcome, 'conflict')
        # a lost response: the replayed reply still carries current server values
        again = self.replay(command)
        self.assertEqual((again['replayed'], again['server_values']['expected_revenue']), (True, 2000.0))

    def test_equal_value_is_not_a_conflict(self):
        self.lead.with_user(self.manager).priority = '3'
        self.env.flush_all()
        reply = self.replay(self.lead_edit(self.lead, {'priority': '3'}, {'priority': '1'}))
        self.assertEqual((reply['outcome'], reply['applied_fields'], reply['conflicts']), ('applied', [], {}))

    def test_description_compared_as_text(self):
        self.lead.description = '<p>Budget approved</p>'
        self.env.flush_all()
        reply = self.replay(self.lead_edit(
            self.lead, {'description': '<p>Budget approved, signing Friday</p>'},
            {'description': 'Budget approved'},
        ))
        self.assertEqual(reply['outcome'], 'applied')
        self.assertIn('signing Friday', str(self.lead.description))

    # ------------------------------------------------------------
    # Rejections
    # ------------------------------------------------------------

    @mute_logger('odoo.addons.crm.models.crm_offline_receipt')
    def test_rejected_changes_are_final_and_kept(self):
        # another salesperson's lead: denied (own-documents rule)
        denied = self.lead_edit(self.colleague_lead, {'priority': '3'}, {'priority': '0'})
        reply = self.replay(denied)
        self.assertEqual(reply['outcome'], 'denied')
        self.assertNotIn('Globex', reply['message'])
        self.assertEqual(self.colleague_lead.priority, '0')
        self.assertEqual(self.replay(denied)['replayed'], True)

        # deleted lead: missing
        gone = self.env['crm.lead'].create({'name': 'Gone', 'user_id': self.rep.id})
        missing = self.lead_edit(gone, {'priority': '3'}, {'priority': '0'})
        gone.unlink()
        self.assertEqual(self.replay(missing)['outcome'], 'missing')

        # nothing outside the allowlist is dispatched: invalid
        for command in (
            self.lead_edit(self.lead, {'user_id': self.colleague.id}, {'user_id': self.rep.id}),
            self.command('unlink', {'model': 'crm.lead', 'id': self.lead.id}, {}),
            self.command('lead_write', {'model': 'res.partner', 'id': self.rep.partner_id.id},
                         {'name': 'x'}, {'name': self.rep.partner_id.name}),
            self.lead_edit(self.lead, {'priority': '3'}, {}),  # no baseline
            dict(self.lead_edit(self.lead, {'priority': '3'}, {'priority': '1'}), dependencies='abc'),
        ):
            reply = self.replay(command)
            self.assertEqual(reply['outcome'], 'invalid', command['operation'])
            self.assertTrue(reply['message'])
            self.assertEqual(self.receipts(command).outcome, 'invalid')
        self.assertEqual((self.lead.user_id, self.lead.priority), (self.rep, '1'))

    @mute_logger('odoo.http')
    def test_client_context_is_never_applied(self):
        command = self.lead_edit(self.lead, {'expected_revenue': 3000}, {'expected_revenue': 1000})
        # a client context is rejected outright, so it can't be applied
        with self.assertRaises(JsonRpcException) as caught:
            self.make_jsonrpc_request('/crm/offline/replay', {
                'command': command,
                'context': {'tracking_disable': True, 'mail_notrack': True, 'lang': 'fr_FR'},
            })
        self.assertEqual(str(caught.exception), 'werkzeug.exceptions.BadRequest')
        self.assertFalse(self.receipts(command))
        # the server-built context keeps tracking, as online
        tracked_before = len(self.tracking_messages(self.lead))
        self.assertEqual(self.replay(command)['outcome'], 'applied')
        self.assertGreater(len(self.tracking_messages(self.lead)), tracked_before)

    def test_execution_companies(self):
        other = self.env['res.company'].create({'name': 'Other company'})
        replay = self.env['crm.offline.replay'].with_user(self.rep)
        own = self.rep.company_id.id
        self.assertEqual(replay._replay_env([other.id, own]).context['allowed_company_ids'], [own])
        self.assertEqual(replay._replay_env([other.id]).context['allowed_company_ids'], [own])
        self.assertEqual(set(replay._replay_env([own]).context), {'lang', 'tz', 'allowed_company_ids'})

    # ------------------------------------------------------------
    # Notes
    # ------------------------------------------------------------

    def test_note_post_as_in_chatter(self):
        other = self.env['res.company'].create({'name': 'Other company'})
        hidden = self.env['res.partner'].create({'name': 'Hidden', 'company_id': other.id})
        command = self.command('note_post', {'model': 'crm.lead', 'id': self.lead.id}, {
            'body': '<p>Met <b>Bob</b>, budget approved</p>',
            'partner_ids': [self.manager.partner_id.id, hidden.id],
        })
        reply = self.replay(command)
        self.assertEqual(reply['outcome'], 'applied')
        message = self.env['mail.message'].browse(reply['record_ids'])
        self.assertEqual(message.subtype_id, self.env.ref('mail.mt_note'))
        self.assertEqual(message.message_type, 'comment')
        self.assertEqual(message.author_id, self.rep.partner_id)
        self.assertEqual(message.partner_ids, self.manager.partner_id, "only readable contacts are mentioned")
        self.assertIn('<b>Bob</b>', str(message.body))

        self.assertEqual(self.replay(command)['replayed'], True)
        notes = self.lead.message_ids.filtered(lambda m: m.subtype_id == self.env.ref('mail.mt_note'))
        self.assertEqual(len(notes), 1, "a retried note is posted once")

    @mute_logger('odoo.addons.crm.models.crm_offline_receipt')
    def test_note_needs_write_access(self):
        reply = self.replay(self.command(
            'note_post', {'model': 'crm.lead', 'id': self.colleague_lead.id}, {'body': '<p>Hi</p>'},
        ))
        self.assertEqual(reply['outcome'], 'denied')

    # ------------------------------------------------------------
    # Activities
    # ------------------------------------------------------------

    def test_activity_schedule_then_complete_through_local_reference(self):
        schedule = self.command('activity_schedule', {'model': 'crm.lead', 'id': self.lead.id}, {
            'activity_type_id': self.todo.id, 'summary': 'Send the proposal',
            'date_deadline': '2026-12-05', 'user_id': self.rep.id, 'note': '<p>Pricing v2</p>',
        })
        done = self.command('activity_done', {'model': 'mail.activity', 'local_ref': schedule['command_id']},
                            {'feedback': 'Sent'}, dependencies=[schedule['command_id']])

        # the completion arrives first: blocked, nothing stored
        blocked = self.replay(done)
        self.assertEqual(blocked['outcome'], 'dependency_blocked')
        self.assertEqual(blocked['blocked_by'], {schedule['command_id']: 'pending'})
        self.assertFalse(self.receipts(done))

        scheduled = self.replay(schedule)
        self.assertEqual(scheduled['outcome'], 'applied')
        activity = self.env['mail.activity'].browse(scheduled['record_ids'])
        self.assertEqual(
            (activity.res_id, activity.activity_type_id, activity.user_id, activity.automated),
            (self.lead.id, self.todo, self.rep, False),
        )
        self.assertEqual(str(activity.date_deadline), '2026-12-05')

        edit = self.command('activity_write', {'model': 'mail.activity', 'local_ref': schedule['command_id']},
                            {'summary': 'Send the signed proposal'}, {'summary': 'Send the proposal'},
                            dependencies=[schedule['command_id']])
        self.assertEqual(self.replay(edit)['outcome'], 'applied')
        self.assertEqual(activity.summary, 'Send the signed proposal')

        completed = self.replay(done)
        self.assertEqual(completed['outcome'], 'applied')
        self.assertFalse(activity.active, "done activities are archived")
        self.assertTrue(self.lead.message_ids.filtered(lambda m: 'Sent' in str(m.body)))
        self.assertEqual(self.replay(done)['replayed'], True)

        # completed meanwhile by someone else: a new completion conflicts
        again = self.command('activity_done', {'model': 'mail.activity', 'id': activity.id}, {'feedback': 'x'})
        self.assertEqual(self.replay(again)['reason'], 'already_done')

    def test_failed_dependency_blocks_dependent(self):
        schedule = self.command('activity_schedule', {'model': 'crm.lead', 'id': self.colleague_lead.id},
                                {'activity_type_id': self.todo.id})
        with mute_logger('odoo.addons.crm.models.crm_offline_receipt'):
            self.assertEqual(self.replay(schedule)['outcome'], 'denied')
        done = self.command('activity_done', {'model': 'mail.activity', 'local_ref': schedule['command_id']},
                            {}, dependencies=[schedule['command_id']])
        self.assertEqual(self.replay(done)['blocked_by'], {schedule['command_id']: 'denied'})

    @mute_logger('odoo.addons.crm.models.crm_offline_receipt')
    def test_activity_choices_are_revalidated(self):
        archived = self.env['mail.activity.type'].create({'name': 'Old call', 'active': False})
        target = {'model': 'crm.lead', 'id': self.lead.id}
        for payload in (
            {'activity_type_id': archived.id},
            {'activity_type_id': self.todo.id, 'user_id': self.portal.id},
            {'activity_type_id': 0},
            {'summary': 'no type'},
        ):
            self.assertEqual(self.replay(self.command('activity_schedule', target, payload))['outcome'], 'invalid')
        # assigning to a user without access to the lead is allowed, as online
        reply = self.replay(self.command('activity_schedule', target, {
            'activity_type_id': self.todo.id, 'user_id': self.colleague.id,
        }))
        self.assertEqual(reply['outcome'], 'applied')

    # ------------------------------------------------------------
    # Ownership, identity and requests
    # ------------------------------------------------------------

    def test_owner_and_enrollment(self):
        command = self.lead_edit(self.lead, {'priority': '3'}, {'priority': '1'}, user=self.colleague)
        self.assertEqual(self.replay(command), {'outcome': 'auth_required', 'reason': 'owner_mismatch', 'record_ids': []})
        self.assertFalse(self.receipts(command))

        # another user's session can't replay this device's queue (AC-OFF-007.5)
        self.authenticate(self.colleague.login, self.colleague.login)
        reply = self.replay(self.lead_edit(self.lead, {'priority': '3'}, {'priority': '1'}, user=self.colleague))
        self.assertEqual((reply['outcome'], reply['reason']), ('denied', 'unknown_enrollment'))
        self.assertEqual(self.lead.priority, '1')

    def test_altered_resubmission_and_discard(self):
        command = self.lead_edit(self.lead, {'priority': '3'}, {'priority': '1'})
        self.replay(command)
        altered = dict(command, payload={'priority': '2'}, baseline={'priority': '1'})
        self.assertEqual(self.replay(altered)['outcome'], 'mismatch')

        dropped = self.lead_edit(self.lead, {'priority': '0'}, {'priority': '3'})
        reply = self.make_jsonrpc_request('/crm/offline/discard', {'command': dropped})
        self.assertEqual(reply['outcome'], 'discarded')
        self.assertEqual(self.replay(dropped)['outcome'], 'discarded')
        self.env.invalidate_all()
        self.assertEqual(self.lead.priority, '3')

    @mute_logger('odoo.http')
    def test_request_checks(self):
        command = self.lead_edit(self.lead, {'priority': '3'}, {'priority': '1'})
        with self.assertRaises(JsonRpcException) as caught:
            self.make_jsonrpc_request('/crm/offline/replay', {'command': command, 'uid': self.manager.id})
        self.assertEqual(str(caught.exception), 'werkzeug.exceptions.BadRequest')
        for broken in (dict(command, sequence=0), dict(command, command_id=None), 'x'):
            with self.assertRaises(JsonRpcException):
                self.make_jsonrpc_request('/crm/offline/replay', {'command': broken})
        response = self.url_open('/crm/offline/replay', json={
            'jsonrpc': '2.0', 'method': 'call', 'id': 0, 'params': {'command': command},
        })
        self.assertEqual(response.headers.get('Cache-Control'), 'no-store')

        self.authenticate(self.portal.login, self.portal.login)
        with self.assertRaises(JsonRpcException) as caught:
            self.make_jsonrpc_request('/crm/offline/replay', {'command': command})
        self.assertEqual(str(caught.exception), 'werkzeug.exceptions.Forbidden')

    # ------------------------------------------------------------
    # Automations (ADR-006)
    # ------------------------------------------------------------

    def test_automations_run_as_online_except_ui_change(self):
        if 'base.automation' not in self.env:
            self.skipTest("base_automation is not installed")
        model = self.env['ir.model']._get('crm.lead')
        revenue = self.env['ir.model.fields']._get('crm.lead', 'expected_revenue')
        for trigger, code in (
            ('on_create_or_write', "record.write({'description': 'Reviewed by automation'})"),
            ('on_change', "record.update({'priority': '3'})"),
        ):
            automation = self.env['base.automation'].create({
                'name': trigger, 'model_id': model.id, 'trigger': trigger,
                ('trigger_field_ids' if trigger == 'on_create_or_write' else 'on_change_field_ids'): [(4, revenue.id)],
            })
            automation.action_server_ids = [(0, 0, {
                'name': trigger, 'model_id': model.id, 'state': 'code', 'code': code,
            })]
        self.env.flush_all()
        reply = self.replay(self.lead_edit(self.lead, {'expected_revenue': 4000}, {'expected_revenue': 1000}))
        self.assertEqual(reply['outcome'], 'applied')
        self.assertIn('Reviewed by automation', str(self.lead.description), "write automations run (AC-OFF-004.3)")
        self.assertEqual(self.lead.priority, '1', "UI-change automations don't (AC-OFF-004.7)")
