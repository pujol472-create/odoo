"""Allowlisted offline operations mapped to the methods the online client uses (AC-OFF-003.6, 004.3).

Online paths (source):
- lead field edits and kanban stage moves: `web_save` (relational model); the kanban then
  calls the read-only `get_rainbowman_message` for a UI effect.
- internal note: `/mail/message/post` checks access, then `thread.sudo().message_post(...)`
  with the composer's post data (author = current user's partner).
- activity schedule: `mail.activity.schedule` wizard -> `record.activity_schedule(...)`.
- activity edit: `web_save` on `mail.activity`.
- activity done: `mail.activity.action_feedback(feedback)`.
"""
from odoo import fields
from odoo.tests import tagged

from .common import OfflineProbeCommon, emit

ALLOWLISTED_FIELDS = {
    'title': 'name',
    'description': 'description',
    'expected_revenue': 'expected_revenue',
    'expected_closing_date': 'date_deadline',
    'priority': 'priority',
    'stage': 'stage_id',
}


@tagged('post_install', '-at_install', 'wo2_probe')
class TestOfflineOperationMapping(OfflineProbeCommon):

    def _snapshot(self, lead):
        self.flush_tracking()  # Odoo 20 builds tracking messages in the pre-commit phase
        lead.invalidate_recordset()
        return {
            'messages': len(lead.message_ids),
            'tracking_messages': len(lead.message_ids.filtered(lambda m: m.message_type == 'tracking')),
            'followers': len(lead.message_follower_ids),
            'activities': len(lead.with_context(active_test=False).activity_ids),
            'notifications': self.env['mail.notification'].search_count([('mail_message_id', 'in', lead.message_ids.ids)]),
        }

    def _delta(self, before, after):
        return {k: after[k] - before[k] for k in before}

    def test_field_mapping_and_tracking(self):
        """The six allowlisted fields exist, are writable by the rep, and which ones log tracking."""
        Lead = self.env['crm.lead']
        info = {}
        for label, fname in ALLOWLISTED_FIELDS.items():
            field = Lead._fields[fname]
            info[label] = {'field': fname, 'type': field.type, 'tracked': fname in Lead._track_get_fields(),
                           'readonly': field.readonly}
        emit('FIELD-MAP', info)
        self.assertTrue(all(not v['readonly'] for v in info.values()))

    def test_web_save_equals_write(self):
        """Replaying a field edit through web_save or write gives the same business result."""
        rep = self.user_sales_salesman
        lead_a = self.leads['own']
        lead_b = self.leads['own'].copy({'name': 'own copy'})
        vals = {'name': 'Renamed offline', 'expected_revenue': 4200, 'priority': '2',
                'date_deadline': fields.Date.today(), 'description': '<p>met at the site</p>'}
        before_a, before_b = self._snapshot(lead_a), self._snapshot(lead_b)
        lead_a.with_user(rep).web_save(vals, {})
        lead_b.with_user(rep).write(vals)
        delta_a, delta_b = self._delta(before_a, self._snapshot(lead_a)), self._delta(before_b, self._snapshot(lead_b))
        emit('EDIT-EFFECTS', {'web_save': delta_a, 'write': delta_b})
        self.assertEqual(delta_a, delta_b)
        for fname, value in vals.items():
            self.assertEqual(lead_a[fname], lead_b[fname], fname)

    def test_stage_change_effects(self):
        rep = self.user_sales_salesman
        lead = self.leads['own']
        before = self._snapshot(lead)
        lead.with_user(rep).web_save({'stage_id': self.stage_team1_2.id}, {})
        normal = self._delta(before, self._snapshot(lead))
        stage_date = lead.date_last_stage_update
        before = self._snapshot(lead)
        lead.with_user(rep).web_save({'stage_id': self.stage_team1_won.id}, {})
        won = self._delta(before, self._snapshot(lead))
        rainbow = lead.with_user(rep).get_rainbowman_message()
        emit('STAGE-EFFECTS', {
            'to_normal_stage': normal, 'to_won_stage': won,
            'won_sets': {'probability': lead.probability, 'date_closed_set': bool(lead.date_closed), 'won_status': lead.won_status},
            'last_message_subtype': lead.message_ids[0].subtype_id.name,
            'rainbowman_is_read_only_ui_effect': bool(rainbow) or 'no message',
        })
        self.assertTrue(stage_date)
        self.assertEqual(lead.probability, 100)
        self.assertEqual(lead.won_status, 'won')

    def test_note_effects(self):
        """Internal note with a mention: one internal message, mentioned user notified, no follower mail."""
        rep, lead = self.user_sales_salesman, self.leads['own']
        follower = self.user_sales_manager
        lead.message_subscribe(partner_ids=follower.partner_id.ids)
        before = self._snapshot(lead)
        with self.mock_mail_gateway():
            message = lead.with_user(rep).sudo().message_post(
                body='<p>Called the client</p>', message_type='comment', subtype_xmlid='mail.mt_note',
                author_id=rep.partner_id.id, partner_ids=self.user_sales_leads.partner_id.ids,
            )
        effects = self._delta(before, self._snapshot(lead))
        emit('NOTE-EFFECTS', {
            'delta': effects, 'subtype_internal': message.subtype_id.internal, 'message_is_internal_flag': message.is_internal,
            'author_is_rep': message.author_id == rep.partner_id,
            'emails_sent': len(self._mails), 'notified_partners': message.notified_partner_ids.mapped('name'),
        })
        self.assertTrue(message.subtype_id.internal, "notes are internal through their subtype")
        self.assertEqual(effects['messages'], 1)
        self.assertNotIn(follower.partner_id, message.notified_partner_ids, "followers are not notified of notes")

    def test_activity_lifecycle_effects(self):
        rep, lead = self.user_sales_salesman, self.leads['own']
        assignee = self.user_sales_leads
        observed = {}
        before = self._snapshot(lead)
        with self.mock_mail_gateway():
            activity = lead.with_user(rep).activity_schedule(
                'mail.mail_activity_data_call', date_deadline=fields.Date.today(), summary='Call back', user_id=assignee.id)
        observed['schedule'] = {**self._delta(before, self._snapshot(lead)), 'emails_to_assignee': len(self._mails),
                                'assignee_follows': assignee.partner_id in lead.message_partner_ids}
        before = self._snapshot(lead)
        with self.mock_mail_gateway():
            activity.with_user(rep).web_save({'summary': 'Call back (moved)', 'user_id': self.user_sales_manager.id}, {})
        observed['edit_reassign'] = {**self._delta(before, self._snapshot(lead)), 'emails_to_new_assignee': len(self._mails)}
        before = self._snapshot(lead)
        with self.mock_mail_gateway():
            message_id = activity.with_user(rep).action_feedback(feedback='Done offline')
        done_message = self.env['mail.message'].browse(message_id)
        observed['complete'] = {**self._delta(before, self._snapshot(lead)), 'emails': len(self._mails),
                                'activity_active': activity.active, 'date_done': bool(activity.date_done),
                                'message_subtype': done_message.subtype_id.name,
                                'message_activity_type': done_message.mail_activity_type_id.name}
        emit('ACTIVITY-EFFECTS', observed)
        self.assertTrue(observed['schedule']['assignee_follows'])
        self.assertFalse(activity.active, "done activities are archived, not deleted")
