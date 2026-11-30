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
