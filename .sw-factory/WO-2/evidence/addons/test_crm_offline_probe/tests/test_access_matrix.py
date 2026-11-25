"""Effective CRM access for offline caching (AC-OFF-007.1/007.3) and replay (WO-5).

Each test states the behaviour observed on Odoo 20 with crm + base_automation and
their auto-installed bridges, and logs it as a WO2-* line for the findings record.
"""
from odoo.exceptions import AccessError, MissingError, UserError, ValidationError
from odoo.tests import tagged

from .common import OfflineProbeCommon, emit

OPS = ('read', 'write', 'unlink')


@tagged('post_install', '-at_install', 'wo2_probe')
class TestOfflineAccessMatrix(OfflineProbeCommon):

    def _can(self, user, lead, op, **ctx):
        record = lead.with_user(user).with_context(active_test=False, **ctx)
        try:
            return record.has_access(op)
        except AccessError:
            return False

    def _really_writes(self, user, lead):
        try:
            with self.env.cr.savepoint():
                lead.with_user(user).with_context(active_test=False).write({'priority': '2'})
                raise RuntimeError('rollback')
        except AccessError:
            return False
        except RuntimeError:
            return True

    def test_matrix(self):
        """read/write/unlink per role and lead situation, confirmed by a real write."""
        matrix = {}
        for role, user in self.roles.items():
            for situation, lead in self.leads.items():
                row = {op: self._can(user, lead, op) for op in OPS}
                self.assertEqual(row['write'], self._really_writes(user, lead), f"has_access disagrees with write for {role}/{situation}")
                matrix[f"{role}|{situation}"] = ''.join(op[0] if row[op] else '-' for op in OPS)
        emit('ACCESS-MATRIX', matrix)
        expected = {
            # own-docs salesperson: own or unassigned leads in an allowed company (or none); never delete
            'salesman_own_docs': {'own': 'rw-', 'other': '---', 'unassigned': 'rw-', 'own_no_company': 'rw-',
                                  'own_lost': 'rw-', 'company2': '---'},
            'salesman_all_leads': {'own': 'rw-', 'other': 'rw-', 'unassigned': 'rw-', 'own_no_company': 'rw-',
                                   'own_lost': 'rw-', 'company2': '---'},
            'sales_manager': {'own': 'rwu', 'other': 'rwu', 'unassigned': 'rwu', 'own_no_company': 'rwu',
                              'own_lost': 'rwu', 'company2': '---'},
            'sales_manager_2_companies': {'own': 'rwu', 'other': 'rwu', 'unassigned': 'rwu', 'own_no_company': 'rwu',
                                          'own_lost': 'rwu', 'company2': 'rwu'},
            'internal_no_sales_group': {s: '---' for s in self.leads},
            'portal': {s: '---' for s in self.leads},
        }
        for role, rows in expected.items():
            for situation, value in rows.items():
                self.assertEqual(matrix[f"{role}|{situation}"], value, f"{role}/{situation}")

    def test_create(self):
        """Lead creation (online-only in release 1, but bounds what a salesperson can own)."""
        Lead = self.env['crm.lead']
        results = {}
        for role in ('salesman_own_docs', 'salesman_all_leads', 'internal_no_sales_group'):
            user = self.roles[role]
            for assignee in ('self', 'other', 'nobody'):
                user_id = {'self': user.id, 'other': self.user_sales_manager.id, 'nobody': False}[assignee]
                try:
                    with self.env.cr.savepoint():
                        Lead.with_user(user).create({'name': 'probe', 'user_id': user_id})
                        raise RuntimeError('rollback')
                except (AccessError, ValidationError):
                    results[f'{role}|{assignee}'] = False
                except RuntimeError:
                    results[f'{role}|{assignee}'] = True
        emit('CREATE', results)
        self.assertTrue(results['salesman_own_docs|self'])
        self.assertFalse(results['salesman_own_docs|other'])
        self.assertTrue(results['salesman_all_leads|other'])
        self.assertFalse(results['internal_no_sales_group|self'])

    def test_lost_access_by_reassignment_is_denied_not_missing(self):
        """A reassigned lead raises AccessError; a deleted one is missing. Replay can tell them apart."""
        lead, deleted = self.leads['own'], self.leads['unassigned']
        lead.write({'user_id': self.user_sales_leads.id})
        deleted.unlink()
        as_rep = self.user_sales_salesman
        with self.assertRaises(AccessError):
            lead.with_user(as_rep).read(['name'])
        self.assertTrue(lead.with_user(as_rep).exists(), "exists() does not check access")
        self.assertFalse(deleted.with_user(as_rep).exists())
        with self.assertRaises(MissingError):
            deleted.with_user(as_rep).write({'priority': '1'})
        emit('OUTCOME-CLASSIFICATION', {'reassigned': 'AccessError (denied)', 'deleted': 'MissingError / exists() empty (missing)'})

    def test_group_removal_takes_effect_immediately(self):
        user, lead = self.user_sales_leads, self.leads['unassigned'].copy({'user_id': self.user_sales_manager.id})
        self.assertTrue(self._can(user, lead, 'write'))
        user.write({'group_ids': [(3, self.env.ref('sales_team.group_sale_salesman_all_leads').id)]})
        self.assertFalse(self._can(user, lead, 'read'))

    def test_company_context(self):
        """Record rules use env.companies: the active-company context matters for replay."""
        user, lead = self.user_sales_manager_mc, self.leads['company2']
        main, c2 = self.company_main, self.company_2
        observed = {
            'no_context': self._can(user, lead, 'write'),
            'only_main_active': self._can(user, lead, 'write', allowed_company_ids=[main.id]),
            'both_active': self._can(user, lead, 'write', allowed_company_ids=[main.id, c2.id]),
        }
        # A context naming a company the user is not allowed in is refused outright.
        rep = self.user_sales_salesman
        try:
            self.leads['own'].with_user(rep).with_context(allowed_company_ids=[c2.id]).read(['name'])
            observed['unauthorized_company_context'] = 'allowed'
        except AccessError:
            observed['unauthorized_company_context'] = 'AccessError'
        # Removing the company from the user removes access to that company's leads.
        user.write({'company_ids': [(3, c2.id)], 'company_id': main.id})
        observed['after_company_removed'] = self._can(user, lead, 'read')
        emit('COMPANY-CONTEXT', observed)
        self.assertTrue(observed['no_context'], "without allowed_company_ids every company of the user is active")
        self.assertFalse(observed['only_main_active'])
        self.assertTrue(observed['both_active'])
        self.assertEqual(observed['unauthorized_company_context'], 'AccessError')
        self.assertFalse(observed['after_company_removed'])

    def test_lost_leads_hidden_from_default_search(self):
        rep = self.user_sales_salesman
        visible = self.env['crm.lead'].with_user(rep).search([('id', 'in', [l.id for l in self.leads.values()])])
        self.assertNotIn(self.leads['own_lost'], visible)
        self.assertTrue(self._can(rep, self.leads['own_lost'], 'write'))

    def test_notes_and_activities_follow_lead_access(self):
        rep, own, other = self.user_sales_salesman, self.leads['own'], self.leads['other']
        observed = {}
        # internal note: crm.lead keeps mail.thread's _mail_post_access = 'write'
        observed['lead_mail_post_access'] = own._mail_post_access
        own.with_user(rep).message_post(body='note', message_type='comment', subtype_xmlid='mail.mt_note')
        with self.assertRaises(AccessError):
            other.with_user(rep).message_post(body='note', message_type='comment', subtype_xmlid='mail.mt_note')
        # activity on a lead the rep cannot access
        with self.assertRaises(AccessError):
            other.with_user(rep).activity_schedule('mail.mail_activity_data_todo', user_id=rep.id)
        # activity assigned to a user who cannot read the lead
        try:
            with self.env.cr.savepoint():
                own.with_user(rep).activity_schedule('mail.mail_activity_data_todo', user_id=self.user_employee_plain.id)
            observed['assign_to_user_without_access'] = 'allowed'
        except (UserError, AccessError) as error:
            observed['assign_to_user_without_access'] = type(error).__name__
        # complete / edit your own activity after losing access to the lead
        activity = own.with_user(rep).activity_schedule('mail.mail_activity_data_todo', user_id=rep.id, summary='probe')
        own.write({'user_id': self.user_sales_leads.id})
        try:
            with self.env.cr.savepoint():
                activity.with_user(rep).write({'summary': 'edited'})
            observed['edit_own_activity_after_lead_access_lost'] = 'allowed'
        except AccessError:
            observed['edit_own_activity_after_lead_access_lost'] = 'AccessError'
        try:
            with self.env.cr.savepoint():
                activity.with_user(rep).action_feedback(feedback='done offline')
            observed['complete_own_activity_after_lead_access_lost'] = 'allowed'
        except AccessError:
            observed['complete_own_activity_after_lead_access_lost'] = 'AccessError'
        emit('NOTES-ACTIVITIES-ACCESS', observed)
        self.assertEqual(observed['lead_mail_post_access'], 'write')
        # Odoo 20 no longer refuses assigning an activity to a user who cannot read the document.
        self.assertEqual(observed['assign_to_user_without_access'], 'allowed')
