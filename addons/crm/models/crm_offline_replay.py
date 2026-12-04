# Part of Odoo. See LICENSE file for full copyright and licensing details.

from markupsafe import Markup

from odoo import api, fields, models
from odoo.exceptions import AccessError, ValidationError
from odoo.tools import html2plaintext

# Lead fields a rep may change offline (Confirmed Design Boundaries). None of
# them is coupled to another by an invariant, so the nonconflicting subset of
# an edit can be applied on its own.
LEAD_FIELDS = ('name', 'description', 'expected_revenue', 'date_deadline', 'priority', 'stage_id')
ACTIVITY_FIELDS = ('activity_type_id', 'summary', 'note', 'date_deadline', 'user_id')
NOTE_FIELDS = ('body', 'partner_ids')
DONE_FIELDS = ('feedback',)
# operation: (target model, payload fields, handler); nothing else is dispatched
OPERATIONS = {
    'lead_write': ('crm.lead', LEAD_FIELDS, '_replay_lead_write'),
    'note_post': ('crm.lead', NOTE_FIELDS, '_replay_note_post'),
    'activity_schedule': ('crm.lead', ACTIVITY_FIELDS, '_replay_activity_schedule'),
    'activity_write': ('mail.activity', ACTIVITY_FIELDS, '_replay_activity_write'),
    'activity_done': ('mail.activity', DONE_FIELDS, '_replay_activity_done'),
}
MISSING = object()


class CrmOfflineReplay(models.AbstractModel):
    """ Server side of CRM Offline Mode sync (#CrmOfflineReplayController):
    replay one allowlisted offline command for the session user, with current
    permissions and validation, through the business methods the online
    client uses, exactly once (``crm.offline.queue`` receipts). """
    _name = 'crm.offline.replay'
    _description = 'CRM Offline Command Replay'

    @api.model
    def _replay(self, command):
        """ Replay one command; the only work of the current transaction.

        :param dict command: a ``CrmOfflineCommand`` as stored by the browser
        :returns: the reply of ``crm.offline.queue._run`` plus, for edits,
            ``conflicts`` / ``applied_fields`` and ``server_values`` read under
            current access
        """
        if not self._is_owner(command):
            return {'outcome': 'auth_required', 'reason': 'owner_mismatch', 'record_ids': []}
        env = self._replay_env(command.get('companies'))
        replay = env['crm.offline.replay']
        queue = env['crm.offline.queue']
        reply = queue._run(
            command['enrollment_key_id'], command['sequence'], command['command_id'],
            queue._fingerprint(command), lambda: replay._execute(command),
        )
        if command.get('operation') in ('lead_write', 'activity_write') and reply['outcome'] in ('applied', 'conflict'):
            reply['server_values'] = replay._server_values(command, reply['record_ids'])
        return reply

    @api.model
    def _discard(self, command):
        if not self._is_owner(command):
            return {'outcome': 'auth_required', 'reason': 'owner_mismatch', 'record_ids': []}
        queue = self.env['crm.offline.queue']
        return queue._discard(
            command['enrollment_key_id'], command['sequence'], command['command_id'], queue._fingerprint(command),
        )

    # ------------------------------------------------------------
    # Context and identity
    # ------------------------------------------------------------

    @api.model
    def _is_owner(self, command):
        owner = command.get('owner') or {}
        return owner.get('db') == self.env.cr.dbname and owner.get('uid') == self.env.uid

    @api.model
    def _replay_env(self, companies):
        """ The execution context is built here, never taken from the client:
        the user's language and time zone, and the companies active when the
        change was made that the user still belongs to. """
        user = self.env.user
        companies = companies if isinstance(companies, list) else []
        allowed = [company for company in companies if company in user.company_ids.ids] or [user.company_id.id]
        return self.env(context={'lang': user.lang, 'tz': user.tz, 'allowed_company_ids': allowed})

    # ------------------------------------------------------------
    # Dispatch
    # ------------------------------------------------------------

    @api.model
    def _execute(self, command):
        """ The business mutation of ``_run``; raises a ``UserError`` subclass
        for a final failure (rolled back and recorded by ``_run``). """
        operation = command.get('operation')
        if operation not in OPERATIONS:
            raise ValidationError(self.env._("This change can't be made offline."))
        model, allowed_fields, handler = OPERATIONS[operation]
        target, payload = command.get('target'), command.get('payload')
        if not isinstance(target, dict) or target.get('model') != model:
            raise ValidationError(self.env._("This change targets an unsupported record."))
        if not isinstance(payload, dict) or set(payload) - set(allowed_fields):
            raise ValidationError(self.env._("This change contains fields that can't be changed offline."))

        blocked = self._blocked_dependencies(command)
        if blocked:
            return 'dependency_blocked', [], {'blocked_by': blocked}
        record = self._target_record(command)
        if not record:
            return 'missing', [], {}
        return getattr(self, handler)(record, command)

    @api.model
    def _blocked_dependencies(self, command):
        """ ``{command_id: 'pending' | <final outcome>}`` for every dependency
        (and local reference) that has not been applied in this queue. """
        dependencies = command.get('dependencies') or []
        local_ref = (command.get('target') or {}).get('local_ref')
        if not isinstance(dependencies, list) or not all(isinstance(dep, str) for dep in [*dependencies, local_ref or '']):
            raise ValidationError(self.env._("This change has invalid dependencies."))
        if local_ref and local_ref not in dependencies:
            dependencies = [*dependencies, local_ref]
        if not dependencies:
            return {}
        outcomes = dict(self._queue_receipts(command, dependencies).mapped(lambda r: (r.command_id, r.outcome)))
        return {
            dependency: outcomes.get(dependency, 'pending')
            for dependency in dependencies
            if outcomes.get(dependency) != 'applied'
        }

    @api.model
    def _queue_receipts(self, command, command_ids):
        return self.env['crm.offline.receipt'].sudo().search([
            ('queue_id.enrollment_id.key_id', '=', command['enrollment_key_id']),
            ('queue_id.user_id', '=', self.env.uid),
            ('command_id', 'in', command_ids),
        ])

    @api.model
    def _target_record(self, command):
        """ The existing target record, resolving a local activity reference
        through the receipt of the command that created it. """
        target = command['target']
        model = self.env[target['model']]
        if target.get('local_ref'):
            receipt = self._queue_receipts(command, [target['local_ref']])
            record_id = (receipt.record_ids or [None])[0]
        else:
            record_id = target.get('id')
        if not isinstance(record_id, int) or isinstance(record_id, bool):
            raise ValidationError(self.env._("This change targets an unsupported record."))
        return model.browse(record_id).exists()

    # ------------------------------------------------------------
    # Operations
    # ------------------------------------------------------------

    def _replay_lead_write(self, lead, command):
        return self._write_without_overwrite(lead, command)

    def _replay_activity_write(self, activity, command):
        if not activity.active:
            return 'conflict', activity.ids, {'reason': 'already_done'}
        self._check_activity_values(command['payload'])
        return self._write_without_overwrite(activity, command)

    def _replay_note_post(self, lead, command):
        """ Log an internal note as the chatter does. """
        payload = command['payload']
        lead_su = lead.sudo()
        for domain, mode in lead_su._mail_get_operation_for_mail_message_operation('create'):
            if lead_su.filtered_domain(domain):
                break
        else:
            raise AccessError(self.env._("You can't log notes on this lead."))
        if not lead._get_thread_with_access(lead.id, mode=mode):
            raise AccessError(self.env._("You can't log notes on this lead."))
        partner_ids = payload.get('partner_ids') or []
        if not isinstance(partner_ids, list) or not all(isinstance(pid, int) for pid in partner_ids):
            raise ValidationError(self.env._("This note mentions invalid contacts."))
        # mentions are limited to contacts the author can read
        mentioned = self.env['res.partner'].search([('id', 'in', partner_ids)])
        body = payload.get('body') or ''
        if not isinstance(body, str) or not html2plaintext(body).strip():
            raise ValidationError(self.env._("A note can't be empty."))
        # sudo: mail.thread - posting is allowed on a lead the user can write, as in the chatter
        message = lead.sudo().message_post(
            body=Markup(body),
            message_type='comment',
            subtype_xmlid='mail.mt_note',
            partner_ids=mentioned.ids,
        )
        return 'applied', message.ids

    def _replay_activity_schedule(self, lead, command):
        values = self._check_activity_values(command['payload'])
        if 'activity_type_id' not in values:
            raise ValidationError(self.env._("An activity needs a type."))
        activity = lead.activity_schedule(automated=False, **values)
        return 'applied', activity.ids

    def _replay_activity_done(self, activity, command):
        if not activity.active:
            return 'conflict', activity.ids, {'reason': 'already_done'}
        feedback = command['payload'].get('feedback') or False
        if feedback and not isinstance(feedback, str):
            raise ValidationError(self.env._("Invalid activity feedback."))
        activity.action_feedback(feedback=feedback)
        return 'applied', activity.ids

    # ------------------------------------------------------------
    # Conflicts
    # ------------------------------------------------------------

    def _write_without_overwrite(self, record, command):
        """ Apply the fields whose server value is still the baseline; hold
        the others as conflicts (never overwritten). A field already at the
        proposed value is not a conflict. """
        payload, baseline = command['payload'], command.get('baseline')
        if not isinstance(baseline, dict) or set(payload) - set(baseline):
            raise ValidationError(self.env._("This change has no original values to compare with."))
        if 'activity_type_id' in payload or 'user_id' in payload:
            self._check_activity_values(payload)
        record.check_access('write')
        to_apply, conflicts = {}, {}
        for name, proposed in payload.items():
            current = self._comparable(record, name, record[name])
            if self._same(record, name, current, proposed):
                continue
            if self._same(record, name, current, baseline[name]):
                to_apply[name] = proposed
            else:
                conflicts[name] = {'baseline': baseline[name], 'server': current, 'proposed': proposed}
        if to_apply:
            record.web_save(self._write_values(record, to_apply), specification={})
        details = {'applied_fields': sorted(to_apply), 'conflicts': conflicts}
        return ('conflict' if conflicts else 'applied'), record.ids, details

    @api.model
    def _comparable(self, record, name, value):
        """ JSON value of a field as the browser stores it. """
        field = record._fields[name]
        if field.type == 'many2one':
            return value.id or False
        if field.type == 'date':
            return fields.Date.to_string(value) or False
        if field.type == 'html':
            return str(value) if value else False
        return value if value is not None else False

    @api.model
    def _same(self, record, name, current, other):
        field = record._fields[name]
        if field.type in ('monetary', 'float'):
            currency = getattr(record, 'company_currency', False) or self.env.company.currency_id
            return currency.compare_amounts(float(current or 0), float(other or 0)) == 0
        if field.type == 'html':
            return html2plaintext(current or '').strip() == html2plaintext(other or '').strip()
        return (current or False) == (other or False)

    @api.model
    def _write_values(self, record, values):
        return {
            name: Markup(value) if record._fields[name].type == 'html' and value else value
            for name, value in values.items()
        }

    @api.model
    def _check_activity_values(self, payload):
        """ Cached choices are checked anew: an active activity type for leads
        and an active internal assignee (who may lack access to the lead, as
        online). """
        values = {name: payload[name] for name in ACTIVITY_FIELDS if name in payload}
        if 'activity_type_id' in values:
            activity_type = self.env['mail.activity.type'].browse(values['activity_type_id']).exists()
            if not activity_type or not activity_type.active or activity_type.res_model not in (False, 'crm.lead'):
                raise ValidationError(self.env._("This activity type is no longer available."))
        if values.get('user_id'):
            # sudo: res.users - any active internal user can be assigned, as online
            assignee = self.env['res.users'].sudo().browse(values['user_id']).exists()
            if not assignee or not assignee.active or not assignee._is_internal():
                raise ValidationError(self.env._("This activity can't be assigned to that user."))
        if values.get('note'):
            values['note'] = Markup(values['note'])
        return values

    @api.model
    def _server_values(self, command, record_ids):
        """ Current values of the changed fields, read under current access. """
        model = self.env[command['target']['model']]
        record = model.browse(record_ids[:1]).exists()
        if not record or not record.has_access('read'):
            return {}
        names = [name for name in command['payload'] if name in model._fields]
        return {name: self._comparable(record, name, record[name]) for name in names}
