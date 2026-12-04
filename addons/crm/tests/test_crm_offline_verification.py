# Part of Odoo. See LICENSE file for full copyright and licensing details.
""" Release verification of CRM Offline Mode replay (WO-13): replayed changes
against the same actions done online, external effects in committed
transactions, and access cases not covered by the replay and receipt tests. """

import uuid
from unittest.mock import patch

from odoo import api
from odoo.sql_db import db_connect
from odoo.tests import HttpCase, TransactionCase, new_test_user, tagged
from odoo.tests.common import JsonRpcException
from odoo.tools import html2plaintext, mute_logger


class OfflineCommandMixin:
    """ Commands as the browser stores them (`CrmOfflineCommand`). """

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
            **values,
        }

    def lead_edit(self, lead, payload, baseline, **values):
        return self.command('lead_write', {'model': 'crm.lead', 'id': lead.id}, payload, baseline, **values)


@tagged('post_install', '-at_install')
class TestCrmOfflineParity(OfflineCommandMixin, HttpCase):
    """ A replayed change has the result of the same action done online, side
    effects included (AC-OFF-004.3): each case runs the replay on one lead and
    the online client's call on its twin, then compares what changed. """

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.rep = new_test_user(cls.env, 'offline_parity_rep', groups='sales_team.group_sale_salesman',
                                email='rep@parity.example')
        cls.colleague = new_test_user(cls.env, 'offline_parity_colleague', groups='sales_team.group_sale_salesman',
                                      email='colleague@parity.example', notification_type='email')
        cls.stage_new, cls.stage_next = cls.env['crm.stage'].search([('is_won', '=', False)], order='sequence', limit=2)
        cls.todo = cls.env.ref('mail.mail_activity_data_todo')
        cls.key = cls.env['res.users.offline.keyring'].sudo().create({
            'user_id': cls.rep.id, 'key_id': uuid.uuid4().hex,
        }).key_id

    def setUp(self):
        super().setUp()
        self.sequence = 0
        self.authenticate(self.rep.login, self.rep.login)
        # twins, followed by a colleague who is told of stage changes
        self.offline_lead, self.online_lead = (self.env['crm.lead'].create({
            'name': name, 'user_id': self.rep.id, 'type': 'opportunity', 'expected_revenue': 1000,
            'priority': '1', 'stage_id': self.stage_new.id,
        }) for name in ('Offline twin', 'Online twin'))
        for lead in (self.offline_lead, self.online_lead):
            lead.message_subscribe(partner_ids=self.colleague.partner_id.ids)

    # ------------------------------------------------------------
    # Helpers
    # ------------------------------------------------------------

    def replay(self, command):
        reply = self.make_jsonrpc_request('/crm/offline/replay', {'command': command})
        self.env.invalidate_all()
        return reply

    def call_kw(self, model, method, args, kwargs=None):
        """ An ORM call as the web client makes it. """
        result = self.make_jsonrpc_request(f'/web/dataset/call_kw/{model}/{method}', {
            'model': model, 'method': method, 'args': args, 'kwargs': kwargs or {},
        })
        self.env.invalidate_all()
        return result

    def messages(self, lead):
        """ Every message about the lead, notifications to assignees included. """
        return self.env['mail.message'].search([('model', '=', 'crm.lead'), ('res_id', '=', lead.id)], order='id')

    def effects(self, lead, before):
        """ What a change did, independent of record ids and names. """
        self.env.invalidate_all()
        messages = self.messages(lead) - before
        return {
            'messages': [(
                message.message_type, message.subtype_id.id, message.author_id.id,
                message.mail_activity_type_id.id,
                html2plaintext(message.body or '').strip().replace(lead.name, '<lead>'),
            ) for message in messages],
            'notified': sorted(
                (notification.res_partner_id.id, notification.notification_type)
                for notification in messages.notification_ids
            ),
            'followers': sorted(lead.message_partner_ids.ids),
        }

    def both(self, offline, online):
        """ Run the offline and the online version; return their effects. """
        before = self.messages(self.offline_lead), self.messages(self.online_lead)
        offline()
        online()
        return self.effects(self.offline_lead, before[0]), self.effects(self.online_lead, before[1])

    # ------------------------------------------------------------
    # Lead edits, notes, activities
    # ------------------------------------------------------------

    def test_lead_edit_matches_online(self):
        values = {'stage_id': self.stage_next.id, 'expected_revenue': 5000, 'priority': '3'}
        baseline = {'stage_id': self.stage_new.id, 'expected_revenue': 1000, 'priority': '1'}
        offline, online = self.both(
            lambda: self.assertEqual(self.replay(self.lead_edit(self.offline_lead, values, baseline))['outcome'], 'applied'),
            lambda: self.call_kw('crm.lead', 'web_save', [[self.online_lead.id], values], {'specification': {}}),
        )
        self.assertEqual(offline, online)
        self.assertEqual([message[0] for message in offline['messages']], ['tracking'],
                         "the change is tracked, as online")
        for name in ('stage_id', 'expected_revenue', 'priority', 'probability'):
            self.assertEqual(self.offline_lead[name], self.online_lead[name], name)
        for lead in (self.offline_lead, self.online_lead):
            self.assertGreater(lead.date_last_stage_update, lead.create_date, "the stage date moves, as online")

    def test_note_matches_online(self):
        body = '<p>Met Bob, budget approved. Can you send the quote?</p>'
        mentioned = [self.colleague.partner_id.id]
        offline, online = self.both(
            lambda: self.replay(self.command('note_post', {'model': 'crm.lead', 'id': self.offline_lead.id},
                                             {'body': body, 'partner_ids': mentioned})),
            lambda: self.make_jsonrpc_request('/mail/message/post', {
                'thread_model': 'crm.lead', 'thread_id': self.online_lead.id, 'post_data': {
                    'body': body, 'message_type': 'comment', 'subtype_xmlid': 'mail.mt_note',
                    'partner_ids': mentioned,
                },
            }),
        )
        self.assertEqual(offline, online)
        self.assertEqual(offline['notified'], [(self.colleague.partner_id.id, 'email')],
                         "only the mentioned colleague is notified of an internal note")

    def test_activity_schedule_matches_online(self):
        values = {'activity_type_id': self.todo.id, 'summary': 'Send the quote', 'date_deadline': '2026-12-20',
                  'user_id': self.colleague.id, 'note': '<p>Pricing v2</p>'}

        def online():
            # the scheduling dialog: its form is saved, then its button runs
            [wizard] = self.call_kw('mail.activity.schedule', 'create', [[{
                'res_model': 'crm.lead', 'res_ids': str([self.online_lead.id]),
                'activity_type_id': values['activity_type_id'], 'summary': values['summary'],
                'date_deadline': values['date_deadline'], 'activity_user_id': values['user_id'],
                'note': values['note'],
            }]], {'context': {'active_model': 'crm.lead', 'active_ids': [self.online_lead.id]}})
            self.call_kw('mail.activity.schedule', 'action_schedule_activities', [[wizard]])

        offline, online_effects = self.both(
            lambda: self.assertEqual(self.replay(self.command(
                'activity_schedule', {'model': 'crm.lead', 'id': self.offline_lead.id}, values))['outcome'], 'applied'),
            online,
        )
        self.assertEqual(offline, online_effects)

        def activity(lead):
            activity = lead.activity_ids
            return (activity.activity_type_id, activity.summary, activity.date_deadline, activity.user_id,
                    html2plaintext(activity.note), activity.automated, activity.create_uid)
        self.assertEqual(activity(self.offline_lead), activity(self.online_lead))
        self.assertEqual(activity(self.offline_lead)[3], self.colleague)

    def test_activity_done_matches_online(self):
        activities = [lead.with_user(self.rep).activity_schedule(
            activity_type_id=self.todo.id, summary='Call back', date_deadline='2026-12-05', automated=False,
        ) for lead in (self.offline_lead, self.online_lead)]
        offline, online = self.both(
            lambda: self.assertEqual(self.replay(self.command(
                'activity_done', {'model': 'mail.activity', 'id': activities[0].id, 'lead_id': self.offline_lead.id},
                {'feedback': 'Left a message'}))['outcome'], 'applied'),
            # the chatter's "Done" button
            lambda: self.call_kw('mail.activity', 'action_feedback', [[activities[1].id]],
                                 {'attachment_ids': [], 'feedback': 'Left a message'}),
        )
        self.assertEqual(offline, online)
        self.assertEqual(offline['messages'][-1][3], self.todo.id, "the completion is in the lead's history")
        self.assertIn('Left a message', offline['messages'][-1][4])
        self.assertEqual(
            [(activity.exists() and activity.active) for activity in activities], [False, False])

    def test_automations_match_online(self):
        if 'base.automation' not in self.env:
            self.skipTest("base_automation is not installed")
        model = self.env['ir.model']._get('crm.lead')
        stage = self.env['ir.model.fields']._get('crm.lead', 'stage_id')
        for trigger, code in (
            ('on_create_or_write', "record.message_post(body='Stage automation ran')"),
            ('on_change', "record.update({'description': 'UI only'})"),
        ):
            automation = self.env['base.automation'].create({
                'name': trigger, 'model_id': model.id, 'trigger': trigger,
                ('trigger_field_ids' if trigger == 'on_create_or_write' else 'on_change_field_ids'): [(4, stage.id)],
            })
            automation.action_server_ids = [(0, 0, {
                'name': trigger, 'model_id': model.id, 'state': 'code', 'code': code,
            })]
        self.env.flush_all()
        values, baseline = {'stage_id': self.stage_next.id}, {'stage_id': self.stage_new.id}
        offline, online = self.both(
            lambda: self.replay(self.lead_edit(self.offline_lead, values, baseline)),
            lambda: self.call_kw('crm.lead', 'web_save', [[self.online_lead.id], values], {'specification': {}}),
        )
        self.assertEqual(offline, online)
        self.assertIn('Stage automation ran', [body for *_rest, body in offline['messages']])
        # UI-change automations run on form changes, never on save: not for either (AC-OFF-004.7)
        self.assertFalse(self.offline_lead.description)
        self.assertFalse(self.online_lead.description)

    # ------------------------------------------------------------
    # Deleted records, companies, login
    # ------------------------------------------------------------

    def test_deleted_activity_is_missing(self):
        activity = self.offline_lead.with_user(self.rep).activity_schedule(
            activity_type_id=self.todo.id, summary='Visit', date_deadline='2026-12-09', automated=False)
        target = {'model': 'mail.activity', 'id': activity.id, 'lead_id': self.offline_lead.id}
        done = self.command('activity_done', target, {'feedback': 'Done'})
        edit = self.command('activity_write', target, {'summary': 'Visit Bob'}, {'summary': 'Visit'})
        activity.unlink()
        before = self.messages(self.offline_lead)
        for command in (done, edit):
            self.assertEqual(self.replay(command)['outcome'], 'missing', command['operation'])
        self.assertEqual(self.messages(self.offline_lead), before, "nothing is posted for a deleted activity")

    def test_company_access_is_rechecked(self):
        company_b = self.env['res.company'].create({'name': 'Offline company B'})
        self.rep.write({'company_ids': [(4, company_b.id)]})
        lead_b = self.env['crm.lead'].create({
            'name': 'Initech in B', 'user_id': self.rep.id, 'company_id': company_b.id, 'priority': '1',
        })
        companies = [self.env.company.id, company_b.id]
        in_b = self.lead_edit(lead_b, {'priority': '3'}, {'priority': '1'}, companies=companies)
        in_a = self.lead_edit(self.offline_lead, {'priority': '3'}, {'priority': '1'}, companies=companies)
        # before syncing, the rep is removed from company B
        self.rep.write({'company_ids': [(3, company_b.id)]})
        reply = self.replay(in_b)
        self.assertEqual(reply['outcome'], 'denied')
        self.assertNotIn('Initech', reply.get('message', ''))
        self.assertEqual(lead_b.priority, '1')
        self.assertEqual(self.replay(in_a)['outcome'], 'applied', "work in the remaining company still syncs")
        self.assertEqual(self.offline_lead.priority, '3')

    @mute_logger('odoo.http')
    def test_expired_login_applies_nothing_until_signed_in(self):
        command = self.lead_edit(self.offline_lead, {'priority': '3'}, {'priority': '1'})
        self.logout()
        with self.assertRaises(JsonRpcException) as caught:
            self.make_jsonrpc_request('/crm/offline/replay', {'command': command})
        # the name the client recognises as an expired login (paused, kept)
        self.assertEqual(str(caught.exception), 'odoo.http.session.SessionExpiredException')
        self.env.invalidate_all()
        self.assertEqual(self.offline_lead.priority, '1')
        self.assertFalse(self.env['crm.offline.receipt'].search([('command_id', '=', command['command_id'])]))

        self.authenticate(self.rep.login, self.rep.login)
        self.assertEqual(self.replay(command)['outcome'], 'applied')
        self.assertTrue(self.replay(command)['replayed'])
        self.assertEqual(self.offline_lead.priority, '3')


@tagged('post_install', '-at_install')
class TestCrmOfflineDelivery(OfflineCommandMixin, TransactionCase):
    """ External effects of replay in committed transactions (ADR-006): a
    webhook runs after the command commits, once, and never for a command
    that fails; a savepoint would not have stopped it. """

    def setUp(self):
        super().setUp()
        if 'base.automation' not in self.env:
            self.skipTest("base_automation is not installed")
        self.sequence = 0
        self.connection = db_connect(self.env.cr.dbname)
        self.rep = self.env.ref('base.user_admin')
        tag = uuid.uuid4().hex[:8]
        with self.connection.cursor() as cr:
            env = api.Environment(cr, self.rep.id, {})
            stages = env['crm.stage'].search([('is_won', '=', False)], order='sequence', limit=3)
            self.stage_ids = stages.ids
            self.lead_id = env['crm.lead'].create({
                'name': f'offline-delivery-{tag}', 'user_id': self.rep.id, 'stage_id': stages[0].id, 'priority': '1',
            }).id
            self.key = env['res.users.offline.keyring'].sudo().create({
                'user_id': self.rep.id, 'key_id': uuid.uuid4().hex,
            }).key_id
            model = env['ir.model']._get('crm.lead')
            automations = env['base.automation']
            for name, field, action in (
                ('Stage webhook', 'stage_id', {'state': 'webhook', 'webhook_url': 'https://hooks.example/stage'}),
                ('Reject very high priority', 'priority', {'state': 'code', 'code': (
                    "if record.priority == '3':\n    raise UserError('Very high priority needs approval')")}),
            ):
                automations |= env['base.automation'].create({
                    'name': f'{name} {tag}', 'model_id': model.id, 'trigger': 'on_create_or_write',
                    'trigger_field_ids': [(4, env['ir.model.fields']._get('crm.lead', field).id)],
                    'action_server_ids': [(0, 0, {'name': f'{name} {tag}', 'model_id': model.id, **action})],
                })
            self.automation_ids = automations.ids
        self.addCleanup(self.cleanup)

    def cleanup(self):
        with self.connection.cursor() as cr:
            env = api.Environment(cr, api.SUPERUSER_ID, {})
            automations = env['base.automation'].browse(self.automation_ids)
            automations.action_server_ids.unlink()
            automations.unlink()
            env['crm.lead'].browse(self.lead_id).unlink()
            env['res.users.offline.keyring'].search([('key_id', '=', self.key)]).unlink()

    def replay(self, command):
        with self.connection.cursor() as cr:  # commits on exit, as a request does
            return api.Environment(cr, self.rep.id, {})['crm.offline.replay']._replay(command)

    def stage_change(self, payload):
        baseline = {'stage_id': self.stage_ids[0], 'priority': '1'}
        return self.command('lead_write', {'model': 'crm.lead', 'id': self.lead_id}, payload,
                            {name: baseline[name] for name in payload})

    def lead(self):
        with self.connection.cursor() as cr:
            lead = api.Environment(cr, self.rep.id, {})['crm.lead'].browse(self.lead_id)
            return lead.stage_id.id, lead.priority

    @mute_logger('odoo.addons.base.models.ir_actions', 'odoo.addons.base_automation.models.base_automation')
    def test_webhook_once_after_commit_never_for_failures(self):
        with patch('requests.post') as post:
            # fails after the stage webhook was prepared: full rollback, no call
            failing = self.stage_change({'stage_id': self.stage_ids[1], 'priority': '3'})
            reply = self.replay(failing)
            self.assertEqual(reply['outcome'], 'invalid')
            self.assertIn('needs approval', reply['message'])
            self.assertEqual(post.call_count, 0, "a rolled-back command never calls the webhook")
            self.assertEqual(self.lead(), (self.stage_ids[0], '1'))

            command = self.stage_change({'stage_id': self.stage_ids[1]})
            self.assertEqual(self.replay(command)['outcome'], 'applied')
            self.assertEqual(post.call_count, 1, "called once, after the commit")
            # the response was lost and the device sends the command again
            self.assertTrue(self.replay(command)['replayed'])
            self.assertEqual(post.call_count, 1, "a resent command is not executed again")

    @mute_logger('odoo.addons.base.models.ir_actions', 'odoo.addons.base_automation.models.base_automation')
    def test_savepoint_rollback_would_still_call_the_webhook(self):
        """ Why each command is its own transaction (ADR-006). """
        with patch('requests.post') as post:
            with self.connection.cursor() as cr:
                lead = api.Environment(cr, self.rep.id, {})['crm.lead'].browse(self.lead_id)
                try:
                    with cr.savepoint():
                        lead.write({'stage_id': self.stage_ids[2]})
                        lead.write({'priority': '3'})  # the automation rejects it
                except Exception:  # noqa: BLE001
                    pass
            self.assertEqual(post.call_count, 1, "the rolled-back stage change still called the webhook")
        self.assertEqual(self.lead(), (self.stage_ids[0], '1'))
