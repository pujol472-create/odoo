# Part of Odoo. See LICENSE file for full copyright and licensing details.

import logging
import secrets
import time

from odoo import _, api, fields, models
from odoo.exceptions import AccessError
from odoo.http import request
from odoo.tools import SQL
from odoo.tools._vendor.useragents import UserAgent
from odoo.tools.misc import hmac

from odoo.addons.base.models.res_users import check_identity

_logger = logging.getLogger(__name__)

# The secret derivation is a data contract with the browsers holding recovery
# wraps: change it only by bumping the leading version and accepting both.
RECOVERY_SECRET_SCOPE = 'offline_recovery_key'
RECOVERY_SECRET_VERSION = 1
MAX_ACTIVE_ENROLLMENTS = 20
# Seconds during which a login or an identity check counts as a fresh credential.
CREDENTIAL_MAX_AGE = 10 * 60
SESSION_LOGIN_KEY = 'offline-keyring-login'


class ResUsersOfflineKeyring(models.Model):
    """ One offline recovery enrollment: a browser storage of an internal user
    that can recover the data key of its offline data after signing in again
    (CRM Offline Mode, ADR-005). The recovery secret is derived on demand from
    the database secret and the random ``key_id``; it is never stored. """
    _name = 'res.users.offline.keyring'
    _description = 'Offline Recovery Enrollment'
    _order = 'revoke_date desc, create_date desc, id desc'
    _allow_sudo_commands = False

    user_id = fields.Many2one('res.users', required=True, readonly=True, index=True, ondelete='cascade')
    key_id = fields.Char('Key ID', required=True, readonly=True, copy=False)
    name = fields.Char('Device', readonly=True)
    last_recovery_date = fields.Datetime('Last Recovery', readonly=True)
    revoke_date = fields.Datetime('Revoked On', readonly=True, copy=False)
    revoked_by_id = fields.Many2one('res.users', 'Revoked By', readonly=True, ondelete='set null')
    state = fields.Selection([('active', 'Active'), ('revoked', 'Revoked')], compute='_compute_state')

    _key_id_unique = models.Constraint('UNIQUE(key_id)', 'An offline recovery key id must be unique.')

    @api.depends('revoke_date')
    def _compute_state(self):
        for enrollment in self:
            enrollment.state = 'revoked' if enrollment.revoke_date else 'active'

    # ------------------------------------------------------------
    # Secret
    # ------------------------------------------------------------

    @api.model
    def _secret(self, user_id, key_id, dbname=None):
        """ OfflineRecoverySecret: 64 hex characters, independent of the
        user's password, 2FA and passkeys; changes with ``database.secret``. """
        return hmac(
            self.env(su=True),
            RECOVERY_SECRET_SCOPE,
            (RECOVERY_SECRET_VERSION, dbname or self.env.cr.dbname, user_id, key_id),
        )

    # ------------------------------------------------------------
    # Server side of the recovery routes (the owner is always env.user)
    # ------------------------------------------------------------

    @api.model
    def _enroll(self):
        user = self.env.user
        # Serialize the user's enrollments so the limit holds under concurrency.
        self.env.cr.execute(SQL("SELECT id FROM res_users WHERE id = %s FOR NO KEY UPDATE", user.id))
        active = self.sudo().search_count([('user_id', '=', user.id), ('revoke_date', '=', False)])
        if active >= MAX_ACTIVE_ENROLLMENTS:
            return None
        enrollment = self.sudo().create({
            'user_id': user.id,
            'key_id': secrets.token_hex(16),
            'name': self._device_label(),
        })
        enrollment._log('enrolled')
        user._notify_offline_keyring_change('enroll', enrollment)
        return enrollment

    @api.model
    def _recover(self, key_id):
        """ Issue the secret of one of the current user's active enrollments.

        A single conditional update: a concurrent revocation locks the same
        row, so once a revocation has committed no secret is issued.

        :returns: the enrollment, or ``'revoked'`` / ``'unknown'``
        """
        user = self.env.user
        self.env.cr.execute(SQL(
            """ UPDATE res_users_offline_keyring
                   SET last_recovery_date = (now() at time zone 'UTC')
                 WHERE key_id = %s AND user_id = %s AND revoke_date IS NULL
             RETURNING id """,
            key_id, user.id,
        ))
        row = self.env.cr.fetchone()
        if not row:
            revoked = self.sudo().search_count([('key_id', '=', key_id), ('user_id', '=', user.id)], limit=1)
            return 'revoked' if revoked else 'unknown'
        enrollment = self.sudo().browse(row[0])
        enrollment.invalidate_recordset(['last_recovery_date'])
        enrollment._log('recovered')
        return enrollment

    @api.model
    def _status(self, key_ids):
        """ ``{key_id: 'active' | 'revoked' | 'unknown'}`` for the current user only. """
        enrollments = self.sudo().search([('user_id', '=', self.env.uid), ('key_id', 'in', key_ids)])
        states = {enrollment.key_id: enrollment.state for enrollment in enrollments}
        return {key_id: states.get(key_id, 'unknown') for key_id in key_ids}

    # ------------------------------------------------------------
    # Revocation
    # ------------------------------------------------------------

    @check_identity
    def action_revoke(self):
        self._revoke()
        return {'type': 'ir.actions.client', 'tag': 'soft_reload'}

    def _revoke(self):
        """ Stop issuing the secret of these enrollments. Rows are kept for
        audit. Not a remote wipe: an offline device keeps its local unlock. """
        if not self:
            return
        if not (self.env.is_system() or self.user_id == self.env.user):
            raise AccessError(_("You can only revoke your own offline access, unless you are an administrator."))
        active = self.sudo().filtered(lambda enrollment: not enrollment.revoke_date)
        if not active:
            return
        active.write({'revoke_date': fields.Datetime.now(), 'revoked_by_id': self.env.uid})
        for enrollment in active:
            enrollment._log('revoked')
        for user in active.user_id:
            user._notify_offline_keyring_change('revoke', active.filtered(lambda e: e.user_id == user))

    # ------------------------------------------------------------
    # Helpers
    # ------------------------------------------------------------

    @api.model
    def _device_label(self):
        if not request:
            return _("Unknown device")
        agent = UserAgent(request.httprequest.user_agent.string)
        browser = (agent.browser or _("Unknown browser")).capitalize()
        platform = (agent.platform or _("unknown system")).capitalize()
        return _("%(browser)s on %(platform)s", browser=browser, platform=platform)

    def _log(self, event):
        """ INFO audit line; never the secret, only the key id prefix. """
        ip = request.httprequest.remote_addr if request else 'n/a'
        _logger.info(
            "Offline recovery key %s… %s for %r (#%s) by #%s from %s",
            self.key_id[:8], event, self.user_id.login, self.user_id.id, self.env.uid, ip,
        )


class ResUsers(models.Model):
    _inherit = 'res.users'

    offline_keyring_ids = fields.One2many('res.users.offline.keyring', 'user_id', string="Offline Access")

    @check_identity
    def action_revoke_offline_keyrings(self):
        """ Revoke every offline recovery enrollment of this user. """
        self.ensure_one()
        enrollments = self.env['res.users.offline.keyring'].sudo().search([
            ('user_id', '=', self.id), ('revoke_date', '=', False),
        ])
        # _revoke() checks that the caller is this user or an administrator
        enrollments.with_env(self.env)._revoke()
        return {'type': 'ir.actions.client', 'tag': 'soft_reload'}

    def _after_session_login(self):
        super()._after_session_login()
        # Signing in proves a credential: recovery may follow without a new check.
        if request:
            request.session[SESSION_LOGIN_KEY] = time.time()

    def _has_fresh_credential(self):
        """ Whether the current session proved a credential (login or identity
        check) within the last ``CREDENTIAL_MAX_AGE`` seconds. """
        if not request:
            return False
        last = max(
            request.session.get('identity-check-last', 0),
            request.session.get(SESSION_LOGIN_KEY, 0),
        )
        return last > time.time() - CREDENTIAL_MAX_AGE

    def _notify_offline_keyring_change(self, event, enrollments):
        """ Hook to alert the user that offline access was enrolled or revoked.

        :param str event: ``'enroll'`` or ``'revoke'``
        :param enrollments: the ``res.users.offline.keyring`` records concerned
        """
