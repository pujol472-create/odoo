# Part of Odoo. See LICENSE file for full copyright and licensing details.

import time
from datetime import timedelta
from unittest.mock import patch

from psycopg2 import errors

from odoo import Command, api, fields
from odoo.exceptions import AccessError
from odoo.sql_db import db_connect
from odoo.tests import HttpCase, new_test_user, tagged
from odoo.tests.common import JsonRpcException
from odoo.tools import mute_logger

from odoo.addons.web.models.res_users_offline_keyring import MAX_ACTIVE_ENROLLMENTS

KEYRING_LOGGER = 'odoo.addons.web.models.res_users_offline_keyring'


@tagged('post_install', '-at_install')
class TestOfflineKeyring(HttpCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.rep = new_test_user(cls.env, 'offline_rep', groups='base.group_user', email='rep@example.com')
        cls.other = new_test_user(cls.env, 'offline_other', groups='base.group_user', email='other@example.com')
        cls.portal = new_test_user(cls.env, 'offline_portal', groups='base.group_portal')
        cls.Keyring = cls.env['res.users.offline.keyring']

    def login(self, user, fresh=True):
        """ Log in through the test helper; `fresh` stands for an identity check. """
        self.authenticate(user.login, user.login)
        if fresh:
            self.update_session(**{'identity-check-last': time.time()})

    def call(self, route, **params):
        return self.make_jsonrpc_request(f'/web/offline/keyring/{route}', params)

    def call_error(self, route, **params):
        """ Name of the exception the route raised. """
        with self.assertRaises(JsonRpcException) as caught:
            self.call(route, **params)
        return str(caught.exception)

    def call_button(self, model, method, ids):
        return self.make_jsonrpc_request(f'/web/dataset/call_button/{model}/{method}', {
            'model': model, 'method': method, 'args': [ids], 'kwargs': {},
        })

    # ------------------------------------------------------------
    # Access
    # ------------------------------------------------------------

    @mute_logger('odoo.http')
    def test_rejected_callers(self):
        # not logged in (public)
        self.assertEqual(self.call_error('status', key_ids=[]), 'odoo.http.session.SessionExpiredException')
        # portal user
        self.login(self.portal)
        for route, params in [('enroll', {}), ('recover', {'key_id': 'x'}), ('status', {'key_ids': []})]:
            self.assertEqual(self.call_error(route, **params), 'werkzeug.exceptions.Forbidden')
        self.assertFalse(self.Keyring.search([('user_id', '=', self.portal.id)]))

    def test_enroll_and_recover(self):
        self.login(self.rep)
        response = self.url_open('/web/offline/keyring/enroll', json={
            'jsonrpc': '2.0', 'method': 'call', 'id': 0, 'params': {},
        })
        self.assertEqual(response.headers.get('Cache-Control'), 'no-store')
        enrolled = response.json()['result']
        self.assertEqual(set(enrolled), {'key_id', 'secret', 'db', 'uid'})
        self.assertRegex(enrolled['key_id'], r'^[0-9a-f]{32}$')
        self.assertRegex(enrolled['secret'], r'^[0-9a-f]{64}$')
        self.assertEqual((enrolled['db'], enrolled['uid']), (self.env.cr.dbname, self.rep.id))
        enrollment = self.Keyring.search([('key_id', '=', enrolled['key_id'])])
        self.assertEqual((enrollment.user_id, enrollment.state), (self.rep, 'active'))
        self.assertTrue(enrollment.name)
        self.assertFalse(enrollment.last_recovery_date)

        recovered = self.call('recover', key_id=enrolled['key_id'])
        self.assertEqual(recovered, enrolled)
        enrollment.invalidate_recordset()
        self.assertTrue(enrollment.last_recovery_date)

    def test_other_users_and_databases(self):
        self.login(self.rep)
        key_id = self.call('enroll')['key_id']
        self.login(self.other)
        self.assertEqual(self.call('recover', key_id=key_id), {'error': 'unknown'})
        self.assertEqual(self.call('status', key_ids=[key_id]), {key_id: 'unknown'})
        # same user and key in another database (e.g. restored, same database.secret)
        self.assertNotEqual(
            self.Keyring._secret(self.rep.id, key_id, dbname='db_a'),
            self.Keyring._secret(self.rep.id, key_id, dbname='db_b'),
        )
        self.assertNotEqual(
            self.Keyring._secret(self.rep.id, key_id),
            self.Keyring._secret(self.other.id, key_id),
        )

    @mute_logger('odoo.http')
    def test_identity_parameters_rejected(self):
        self.login(self.rep)
        key_id = self.call('enroll')['key_id']
        self.assertEqual(self.call_error('enroll', uid=self.other.id), 'werkzeug.exceptions.BadRequest')
        self.assertEqual(self.call_error('recover', key_id=key_id, db='other'), 'werkzeug.exceptions.BadRequest')
        self.assertEqual(self.call_error('status', key_ids=[key_id], login='x'), 'werkzeug.exceptions.BadRequest')
        self.assertEqual(self.call_error('recover', key_id=[key_id]), 'werkzeug.exceptions.BadRequest')
        self.assertEqual(self.Keyring.search_count([('user_id', '=', self.other.id)]), 0)

    @mute_logger('odoo.http')
    def test_bearer_api_key_rejected(self):
        expiration = fields.Datetime.now() + timedelta(days=1)
        api_key = self.env['res.users.apikeys'].with_user(self.rep)._generate(None, 'offline', expiration)
        response = self.url_open(
            '/web/offline/keyring/enroll',
            json={'jsonrpc': '2.0', 'method': 'call', 'id': 0, 'params': {}},
            headers={'Authorization': f'Bearer {api_key}'},
        )
        error = response.json()['error']
        self.assertEqual(error['data']['name'], 'odoo.http.session.SessionExpiredException')
        self.assertFalse(self.Keyring.search([('user_id', '=', self.rep.id)]))

    # ------------------------------------------------------------
    # Stability of the secret
    # ------------------------------------------------------------

    def test_secret_independent_of_credentials(self):
        self.login(self.rep)
        enrolled = self.call('enroll')
        cache_key_before = self.rep._session_token_get_values()

        self.rep.password = 'a new password 1'
        self.assertNotEqual(self.rep._session_token_get_values(), cache_key_before)
        self.assertEqual(self.Keyring._secret(self.rep.id, enrolled['key_id']), enrolled['secret'])

        # 2FA and passkeys feed the session token values (browser_cache_secret):
        # the recovery secret must not read them at all.
        with patch.object(type(self.env['res.users']), '_session_token_get_values', side_effect=AssertionError):
            self.assertEqual(self.Keyring._secret(self.rep.id, enrolled['key_id']), enrolled['secret'])

    def test_database_secret_rotation(self):
        key_id = '0' * 32
        before = self.Keyring._secret(self.rep.id, key_id)
        self.env['ir.config_parameter'].sudo().set_str('database.secret', 'rotated-secret')
        self.assertNotEqual(self.Keyring._secret(self.rep.id, key_id), before)

    # ------------------------------------------------------------
    # Freshness and limits
    # ------------------------------------------------------------

    @mute_logger('odoo.http')
    def test_fresh_credential_required(self):
        self.login(self.rep, fresh=False)
        self.assertEqual(self.call_error('enroll'), 'odoo.http.session.CheckIdentityException')
        self.assertEqual(self.call('status', key_ids=[]), {})  # status needs no fresh credential
        self.update_session(**{'identity-check-last': time.time() - 11 * 60})
        self.assertEqual(self.call_error('enroll'), 'odoo.http.session.CheckIdentityException')
        self.update_session(**{'identity-check-last': time.time()})
        key_id = self.call('enroll')['key_id']

        # a real sign-in counts as a fresh credential
        self.logout()
        self.make_jsonrpc_request('/web/session/authenticate', {
            'db': self.env.cr.dbname, 'login': self.rep.login, 'password': self.rep.login,
        })
        self.assertIn('secret', self.call('recover', key_id=key_id))

    def test_enrollment_limit(self):
        self.login(self.rep)
        key_ids = [self.call('enroll')['key_id'] for _ in range(MAX_ACTIVE_ENROLLMENTS)]
        self.assertEqual(self.call('enroll'), {'error': 'limit', 'limit': MAX_ACTIVE_ENROLLMENTS})
        self.Keyring.search([('key_id', '=', key_ids[0])]).with_user(self.rep)._revoke()
        self.assertIn('secret', self.call('enroll'))

    # ------------------------------------------------------------
    # Revocation
    # ------------------------------------------------------------

    def test_revoke_requires_identity_and_ownership(self):
        self.login(self.rep, fresh=False)
        enrollment = self.Keyring.with_user(self.rep)._enroll()
        key_id = enrollment.key_id

        action = self.call_button('res.users.offline.keyring', 'action_revoke', enrollment.ids)
        self.assertEqual(action['res_model'], 'res.users.identitycheck')
        enrollment.invalidate_recordset()
        self.assertEqual(enrollment.state, 'active')

        self.update_session(**{'identity-check-last': time.time()})
        self.call_button('res.users.offline.keyring', 'action_revoke', enrollment.ids)
        enrollment.invalidate_recordset()
        self.assertEqual(enrollment.state, 'revoked')
        self.assertEqual(enrollment.revoked_by_id, self.rep)
        self.assertEqual(self.call('recover', key_id=key_id), {'error': 'revoked'})
        self.assertEqual(self.call('status', key_ids=[key_id]), {key_id: 'revoked'})

        # only the owner or an administrator
        other_enrollment = self.Keyring.with_user(self.other)._enroll()
        with self.assertRaises(AccessError):
            other_enrollment.with_user(self.rep)._revoke()
        other_enrollment.with_user(self.env.ref('base.user_admin'))._revoke()
        self.assertEqual(other_enrollment.state, 'revoked')

    def test_revoke_all(self):
        mine = self.Keyring.with_user(self.rep)._enroll() | self.Keyring.with_user(self.rep)._enroll()
        theirs = self.Keyring.with_user(self.other)._enroll()
        self.login(self.rep)
        self.call_button('res.users', 'action_revoke_offline_keyrings', self.rep.ids)
        (mine | theirs).invalidate_recordset()
        self.assertEqual(set(mine.mapped('state')), {'revoked'})
        self.assertEqual(theirs.state, 'active')

    def test_revoke_races_recover(self):
        """ Once a revocation has committed, no recovery issues the secret.

        Uses real, committed transactions: the test cursor can't be concurrent.
        """
        admin_id = self.env.ref('base.user_admin').id
        connection = db_connect(self.env.cr.dbname)
        # no alert mails from these committed transactions
        self.startPatcher(patch.object(type(self.env['res.users']), '_notify_offline_keyring_change'))
        with connection.cursor() as setup_cr:
            enrollment = api.Environment(setup_cr, admin_id, {})['res.users.offline.keyring']._enroll()
            key_id, enrollment_id = enrollment.key_id, enrollment.id
            setup_cr.commit()

        def cleanup():
            with connection.cursor() as cr:
                cr.execute("DELETE FROM res_users_offline_keyring WHERE id = %s", [enrollment_id])
                cr.commit()
        self.addCleanup(cleanup)

        with connection.cursor() as revoke_cr, connection.cursor() as recover_cr:
            revoke_env = api.Environment(revoke_cr, admin_id, {})
            recover = api.Environment(recover_cr, admin_id, {})['res.users.offline.keyring']._recover

            # 1. Revocation in progress: recovery waits on the row and can't pass it.
            revoke_env['res.users.offline.keyring'].browse(enrollment_id)._revoke()
            revoke_env.flush_all()
            recover_cr.execute("SET LOCAL lock_timeout = '200ms'")
            with self.assertRaises(errors.LockNotAvailable), mute_logger('odoo.sql_db'):
                recover(key_id)
            recover_cr.rollback()

            # 2. Revocation commits after recovery's snapshot: serialization failure (retried by Odoo).
            recover_cr.execute("SELECT 1")
            revoke_cr.commit()
            with self.assertRaises(errors.SerializationFailure), mute_logger('odoo.sql_db'):
                recover(key_id)
            recover_cr.rollback()

            # 3. The retry sees the revocation.
            self.assertEqual(recover(key_id), 'revoked')
            recover_cr.rollback()

    # ------------------------------------------------------------
    # Leakage
    # ------------------------------------------------------------

    def test_secret_never_logged(self):
        self.login(self.rep)
        with self.assertLogs(KEYRING_LOGGER, 'INFO') as logs:
            enrolled = self.call('enroll')
            self.call('recover', key_id=enrolled['key_id'])
            self.update_session(**{'identity-check-last': time.time()})
            enrollment = self.Keyring.search([('key_id', '=', enrolled['key_id'])])
            self.call_button('res.users.offline.keyring', 'action_revoke', enrollment.ids)
        output = "\n".join(logs.output)
        self.assertNotIn(enrolled['secret'], output)
        self.assertNotIn(enrolled['key_id'], output)
        for event in ('enrolled', 'recovered', 'revoked'):
            self.assertIn(f"{enrolled['key_id'][:8]}… {event} for 'offline_rep' (#{self.rep.id}) by #{self.rep.id}", output)

    @mute_logger('odoo.http')
    def test_status(self):
        active = self.Keyring.with_user(self.rep)._enroll()
        revoked = self.Keyring.with_user(self.rep)._enroll()
        revoked.with_user(self.rep)._revoke()
        theirs = self.Keyring.with_user(self.other)._enroll()
        self.login(self.rep, fresh=False)
        keys = [active.key_id, revoked.key_id, theirs.key_id, 'f' * 32]
        self.assertEqual(self.call('status', key_ids=keys), {
            active.key_id: 'active', revoked.key_id: 'revoked', theirs.key_id: 'unknown', 'f' * 32: 'unknown',
        })
        too_many = ['a' * 32] * (MAX_ACTIVE_ENROLLMENTS + 1)
        self.assertEqual(self.call_error('status', key_ids=too_many), 'werkzeug.exceptions.BadRequest')

    # ------------------------------------------------------------
    # Records and views
    # ------------------------------------------------------------

    def test_users_read_only_their_own(self):
        mine = self.Keyring.with_user(self.rep)._enroll()
        theirs = self.Keyring.with_user(self.other)._enroll()
        self.assertEqual(self.Keyring.with_user(self.rep).search([]), mine)
        self.assertEqual(self.rep.with_user(self.rep).offline_keyring_ids, mine)
        with self.assertRaises(AccessError):
            theirs.with_user(self.rep).read(['key_id'])
        with self.assertRaises(AccessError):
            self.Keyring.with_user(self.rep).create({'user_id': self.rep.id, 'key_id': 'b' * 32})
        with self.assertRaises(AccessError):
            mine.with_user(self.rep).write({'revoke_date': False})
        # nor through the user's own record (e.g. un-revoking from Preferences)
        mine.with_user(self.rep)._revoke()
        for command in (Command.update(mine.id, {'revoke_date': False}), Command.unlink(mine.id),
                        Command.create({'key_id': 'c' * 32})):
            with self.assertRaises(AccessError):
                self.rep.with_user(self.rep).write({'offline_keyring_ids': [command]})
        self.assertEqual(mine.state, 'revoked')

    def test_views(self):
        self.Keyring.with_user(self.rep)._enroll()
        preferences = self.env.ref('base.view_users_form_simple_modif')
        arch = self.env['res.users'].with_user(self.rep).get_view(preferences.id)['arch']
        self.assertIn('offline_keyring_ids', arch)
        self.assertTrue(self.rep.with_user(self.rep).web_read({
            'offline_keyring_ids': {'fields': {'name': {}, 'create_date': {}, 'revoke_date': {}}},
        })[0]['offline_keyring_ids'])
        form = self.env.ref('base.view_users_form')
        admin = self.env.ref('base.user_admin')
        self.assertIn('offline_keyring_ids', self.env['res.users'].with_user(admin).get_view(form.id)['arch'])
