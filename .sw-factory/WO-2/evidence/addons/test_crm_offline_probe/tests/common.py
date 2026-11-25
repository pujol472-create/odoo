import json
import logging

from odoo.tests import new_test_user

from odoo.addons.crm.tests.common import TestCrmCommon

_logger = logging.getLogger('odoo.addons.test_crm_offline_probe')


def emit(kind, payload):
    """Log one machine-readable finding line, collected into the WO-2 evidence."""
    _logger.info("WO2-%s %s", kind, json.dumps(payload, sort_keys=True, default=str))


class OfflineProbeCommon(TestCrmCommon):
    """CRM users, teams and two companies, plus one lead per access situation."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls._activate_multi_company()
        cls.user_employee_plain = new_test_user(cls.env, login='wo2_employee', groups='base.group_user')
        cls.user_portal_plain = new_test_user(cls.env, login='wo2_portal', groups='base.group_portal')
        Lead = cls.env['crm.lead'].with_context(mail_create_nolog=True, tracking_disable=True)
        base = {'type': 'opportunity', 'team_id': cls.sales_team_1.id, 'company_id': cls.company_main.id,
                'stage_id': cls.stage_team1_1.id}
        cls.leads = {
            'own': Lead.create({**base, 'name': 'own', 'user_id': cls.user_sales_salesman.id}),
            'other': Lead.create({**base, 'name': 'other', 'user_id': cls.user_sales_leads.id}),
            'unassigned': Lead.create({**base, 'name': 'unassigned', 'user_id': False}),
            'own_no_company': Lead.create({**base, 'name': 'own, no company', 'user_id': cls.user_sales_salesman.id,
                                           'company_id': False}),
            'own_lost': Lead.create({**base, 'name': 'own, lost', 'user_id': cls.user_sales_salesman.id,
                                     'active': False, 'probability': 0}),
            'company2': Lead.create({**base, 'name': 'company 2', 'user_id': cls.user_sales_manager_mc.id,
                                     'company_id': cls.company_2.id, 'team_id': cls.team_company2.id}),
        }
        # Drop the creation context: records keep it, and it disables tracking on every later write.
        clean = cls.env(context={k: v for k, v in cls.env.context.items()
                                 if k not in ('tracking_disable', 'mail_notrack', 'mail_create_nolog')})
        cls.leads = {key: lead.with_env(clean) for key, lead in cls.leads.items()}
        emit('TEST-CONTEXT', {'base_env_context_keys': sorted(clean.context)})
        cls.roles = {
            'salesman_own_docs': cls.user_sales_salesman,
            'salesman_all_leads': cls.user_sales_leads,
            'sales_manager': cls.user_sales_manager,
            'sales_manager_2_companies': cls.user_sales_manager_mc,
            'internal_no_sales_group': cls.user_employee_plain,
            'portal': cls.user_portal_plain,
        }
