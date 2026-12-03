# Part of Odoo. See LICENSE file for full copyright and licensing details.

from odoo.tests import HttpCase, new_test_user, tagged


@tagged('post_install', '-at_install')
class TestCrmOfflineLaunch(HttpCase):
    """ The pages and settings the offline launch (WO-11) needs from the server. """

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.rep = new_test_user(cls.env, 'offline_launch_rep', groups='sales_team.group_sale_salesman')

    def test_unlock_page_holds_no_user_data(self):
        """ Precached by the service worker and served offline: only the form. """
        self.authenticate(self.rep.login, self.rep.login)
        response = self.url_open('/crm/offline/launch')
        self.assertEqual(response.status_code, 200)
        page = response.text
        self.assertIn('o_crm_offline_launch', page)
        self.assertIn('crm.assets_offline_launch', page)
        for private in ('__session_info__', 'browser_cache_secret', self.rep.name):
            self.assertNotIn(private, page)

        self.authenticate(None, None)
        self.assertIn('/web/login', self.url_open('/crm/offline/launch').url, "signed-in users only")

    def test_unlock_policy(self):
        self.authenticate(self.rep.login, self.rep.login)
        config = self.make_jsonrpc_request('/crm/offline/config', {})
        self.assertEqual(config, {'unlock_policy': 'standard'})
        self.env['ir.config_parameter'].sudo().set_str('web.offline_unlock_policy', 'high')
        self.assertEqual(self.make_jsonrpc_request('/crm/offline/config', {}), {'unlock_policy': 'high'})

    def test_offline_page_explains_first_use(self):
        page = self.url_open('/odoo/offline').text
        self.assertIn('o_crm_offline_first_use', page)
