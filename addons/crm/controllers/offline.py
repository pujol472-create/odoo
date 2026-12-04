# Part of Odoo. See LICENSE file for full copyright and licensing details.

from werkzeug.exceptions import BadRequest, Forbidden

from odoo.http import Controller, request, route


class CrmOffline(Controller):
    """ Sync endpoint of CRM Offline Mode (#CrmOfflineReplayController).

    One command per request: a rejected command rolls the whole transaction
    back (see ``crm.offline.queue._run``). The command's owner, enrollment
    and receipt identity are checked against the session. The only parameter
    is ``command``: a client ``context`` is rejected, and the replay builds
    its execution context on the server.
    """

    @route('/crm/offline/replay', type='jsonrpc', auth='user', methods=['POST'])
    def replay(self, command, **extra):
        self._check_request(command, extra)
        return request.env['crm.offline.replay']._replay(command)

    @route('/crm/offline/launch', type='http', auth='user', methods=['GET'], readonly=True)
    def launch(self):
        """ The page that unlocks the CRM offline after a restart (WO-11). The
        service worker precaches it while online and serves it offline; it
        holds no user data, only the unlock form in the user's language. """
        return request.render('crm.offline_launch_page')

    @route('/crm/offline/config', type='jsonrpc', auth='user', methods=['POST'], readonly=True)
    def config(self):
        """ The rules for the offline PIN or passphrase (`OfflineUnlockPolicy`). """
        # sudo: ir.config_parameter - the policy name is not sensitive and every user needs it
        policy = request.env['ir.config_parameter'].sudo().get_str('web.offline_unlock_policy')
        return {'unlock_policy': 'high' if policy == 'high' else 'standard'}

    @route('/crm/offline/discard', type='jsonrpc', auth='user', methods=['POST'])
    def discard(self, command, **extra):
        """ The rep dropped this command: record it as discarded, never run. """
        self._check_request(command, extra)
        return request.env['crm.offline.replay']._discard(command)

    def _check_request(self, command, extra):
        request.future_response.headers['Cache-Control'] = 'no-store'
        if extra:
            msg = f"Unexpected parameters: {', '.join(sorted(extra))}"
            raise BadRequest(msg)
        if not request.env.user._is_internal():
            raise Forbidden()
        identity_ok = (
            isinstance(command, dict)
            and isinstance(command.get('command_id'), str) and 0 < len(command['command_id']) <= 64
            and isinstance(command.get('enrollment_key_id'), str)
            and isinstance(command.get('sequence'), int) and not isinstance(command['sequence'], bool)
            and command['sequence'] > 0
        )
        if not identity_ok:
            msg = "A command needs a command_id, a positive integer sequence and an enrollment_key_id"
            raise BadRequest(msg)
