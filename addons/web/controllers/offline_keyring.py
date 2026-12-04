# Part of Odoo. See LICENSE file for full copyright and licensing details.

from werkzeug.exceptions import BadRequest, Forbidden

from odoo.http import Controller, request, route
from odoo.http.session import CheckIdentityException

from odoo.addons.web.models.res_users_offline_keyring import MAX_ACTIVE_ENROLLMENTS


class OfflineKeyring(Controller):
    """ Same-user recovery of offline data (CRM Offline Mode, ADR-005).

    The owner is always the session's user and database: no route takes a
    user, database or login. ``enroll`` and ``recover`` return the
    ``OfflineRecoverySecret``; the client keeps it in memory only and stores
    the ``key_id``. Responses are never cached.
    """

    @route('/web/offline/keyring/enroll', type='jsonrpc', auth='user', methods=['POST'])
    def enroll(self, **extra):
        """ Enroll this browser storage.

        :returns: ``{key_id, secret, db, uid}``, or ``{error: 'limit'}`` once
            the user has ``MAX_ACTIVE_ENROLLMENTS`` active enrollments
        """
        self._check_request(extra, fresh_credential=True)
        enrollment = request.env['res.users.offline.keyring']._enroll()
        if not enrollment:
            return {'error': 'limit', 'limit': MAX_ACTIVE_ENROLLMENTS}
        return self._secret_response(enrollment.key_id)

    @route('/web/offline/keyring/recover', type='jsonrpc', auth='user', methods=['POST'])
    def recover(self, key_id, **extra):
        """ Issue the secret of one of the user's active enrollments.

        :returns: ``{key_id, secret, db, uid}``, or ``{error: 'revoked'}`` /
            ``{error: 'unknown'}`` (another user's key is unknown)
        """
        self._check_request(extra, fresh_credential=True)
        if not isinstance(key_id, str):
            msg = "key_id must be a string"
            raise BadRequest(msg)
        result = request.env['res.users.offline.keyring']._recover(key_id)
        if isinstance(result, str):
            return {'error': result}
        return self._secret_response(result.key_id)

    @route('/web/offline/keyring/status', type='jsonrpc', auth='user', methods=['POST'], readonly=True)
    def status(self, key_ids, **extra):
        """ Enrollment states, without secrets; checked on every reconnect.

        :returns: ``{key_id: 'active' | 'revoked' | 'unknown'}``
        """
        self._check_request(extra)
        if (
            not isinstance(key_ids, list)
            or len(key_ids) > MAX_ACTIVE_ENROLLMENTS
            or not all(isinstance(key_id, str) for key_id in key_ids)
        ):
            raise BadRequest(f"key_ids must be a list of at most {MAX_ACTIVE_ENROLLMENTS} strings")
        return request.env['res.users.offline.keyring']._status(key_ids)

    def _check_request(self, extra, fresh_credential=False):
        request.future_response.headers['Cache-Control'] = 'no-store'
        if extra:
            # The owner comes from the session only, never from parameters.
            raise BadRequest(f"Unexpected parameters: {', '.join(sorted(extra))}")
        user = request.env.user
        if not user._is_internal():
            raise Forbidden()
        if fresh_credential and not user._has_fresh_credential():
            raise CheckIdentityException(f"User {user.id} needs to confirm their identity")

    def _secret_response(self, key_id):
        env = request.env
        return {
            'key_id': key_id,
            'secret': env['res.users.offline.keyring']._secret(env.uid, key_id),
            'db': env.cr.dbname,
            'uid': env.uid,
        }
