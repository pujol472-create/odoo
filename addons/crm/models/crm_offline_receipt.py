# Part of Odoo. See LICENSE file for full copyright and licensing details.

import hashlib
import json
import logging
from datetime import timedelta

from odoo import api, fields, models
from odoo.exceptions import (
    AccessDenied,
    AccessError,
    LockError,
    MissingError,
    UserError,
    ValidationError,
)
from odoo.tools import SQL

_logger = logging.getLogger(__name__)

# Final outcomes get a receipt; any other outcome (dependency_blocked,
# auth_required, transient errors) stores nothing so the command can be retried.
FINAL_OUTCOMES = ('applied', 'conflict', 'invalid', 'denied', 'missing', 'discarded')
# The command fields covered by the fingerprint: what WO-3 freezes on the client,
# except the identity (command id, sequence) and the owner (from the session).
FINGERPRINT_FIELDS = ('operation', 'target', 'payload', 'baseline', 'dependencies', 'companies')
# Business failures of a command: a full rollback, then a final receipt.
# LockError (busy record) and AccessDenied (authentication) are not final.
NOT_FINAL_ERRORS = (LockError, AccessDenied)
FAILURE_OUTCOMES = (
    (AccessError, 'denied'),
    (MissingError, 'missing'),
    (ValidationError, 'invalid'),
    (UserError, 'invalid'),
)
DEFAULT_RETENTION_DAYS = 30


class CrmOfflineQueue(models.Model):
    """ The command queue of one owner on one browser storage (its offline
    recovery enrollment), with the floor below which every command is final
    (CRM Offline Mode, ADR-006).

    Use only the ``_run`` / ``_discard`` service: each command runs in its own
    transaction together with its receipt, so its database effects apply
    exactly once. The owner is always ``env.user``. """
    _name = 'crm.offline.queue'
    _description = 'CRM Offline Command Queue'

    user_id = fields.Many2one('res.users', required=True, readonly=True, index=True, ondelete='cascade')
    enrollment_id = fields.Many2one('res.users.offline.keyring', required=True, readonly=True, ondelete='cascade')
    floor = fields.Integer(readonly=True, default=0,
        help="Every command with a sequence up to this one has a final receipt. It only grows.")
    last_command_date = fields.Datetime(readonly=True)
    receipt_ids = fields.One2many('crm.offline.receipt', 'queue_id', readonly=True)

    _enrollment_unique = models.Constraint('UNIQUE(enrollment_id)', 'One queue per offline enrollment.')

    # ------------------------------------------------------------
    # Service
    # ------------------------------------------------------------

    @api.model
    def _fingerprint(self, command):
        """ Hash of the command content; a resubmission with the same command
        id must carry the same content. """
        content = {field: command.get(field) for field in FINGERPRINT_FIELDS}
        canonical = json.dumps(content, sort_keys=True, separators=(',', ':'), ensure_ascii=False, default=str)
        return hashlib.sha256(canonical.encode()).hexdigest()

    @api.model
    def _run(self, key_id, sequence, command_id, fingerprint, mutation):
        """ Process one command: at most one transaction commits its effects.

        ``mutation()`` performs the business operation in the current
        transaction and returns ``(outcome, record_ids)`` or ``(outcome,
        record_ids, details)``; ``details`` is added to this reply only, never
        stored. A final outcome is stored with its receipt in that same
        transaction; the caller commits.
        When the mutation raises a business failure, the whole transaction is
        rolled back (post-commit callbacks such as webhooks and mails are
        dropped with it) and the failure receipt is written in a new one.
        Commands are never isolated with savepoints: post-commit callbacks
        survive a savepoint rollback. So this must be the only work of its
        transaction: run one command per request, or commit between commands.

        :returns: ``{'outcome', 'record_ids'}``, plus ``'replayed': True`` for
            a stored outcome, ``'reason'`` for a rejected enrollment, and
            ``'message'`` for a business failure. Stored outcomes carry no
            field values: read current data afresh.
        """
        args = (key_id, sequence, command_id, fingerprint)
        queue, reply = self._acquire(*args)
        if reply:
            return reply
        details = {}
        try:
            outcome, record_ids, *rest = mutation()
            details = rest[0] if rest else {}
        except UserError as error:
            if isinstance(error, NOT_FINAL_ERRORS):
                raise
            outcome = next(outcome for error_class, outcome in FAILURE_OUTCOMES if isinstance(error, error_class))
            self.env.cr.rollback()
            queue, reply = self._acquire(*args)
            if reply:
                return reply
            record_ids = []
            details = {'message': self._failure_message(error, outcome)}
        record_ids = list(record_ids or [])
        if outcome in FINAL_OUTCOMES:
            queue._store(sequence, command_id, fingerprint, outcome, record_ids)
        return {**details, 'outcome': outcome, 'record_ids': record_ids}

    @api.model
    def _failure_message(self, error, outcome):
        """ What the rep sees for a rejected change. Validation messages are
        meant for users; access and missing errors get a generic text, which
        never names records the user can't read. """
        if outcome == 'denied':
            return self.env._("You are not allowed to make this change anymore.")
        if outcome == 'missing':
            return self.env._("The record was deleted.")
        return str(error.args[0]) if error.args else str(error)

    @api.model
    def _discard(self, key_id, sequence, command_id, fingerprint):
        """ The client dropped this command: final, never executed, so it
        never pins the floor. A command already final keeps its outcome. """
        queue, reply = self._acquire(key_id, sequence, command_id, fingerprint)
        if reply:
            return reply
        queue._store(sequence, command_id, fingerprint, 'discarded', [])
        return {'outcome': 'discarded', 'record_ids': []}

    @api.model
    def _acquire(self, key_id, sequence, command_id, fingerprint):
        """ Lock the current user's queue for ``key_id`` for this transaction
        and classify the command.

        :returns: ``(queue, None)`` when the command must run now, or
            ``(queue_or_None, reply)`` when it must not.
        """
        if not isinstance(sequence, int) or isinstance(sequence, bool) or sequence < 1:
            raise ValidationError(self.env._("An offline command sequence is a positive integer."))
        cr = self.env.cr
        self.env['res.users.offline.keyring'].flush_model(['key_id', 'user_id', 'revoke_date'])
        self.flush_model(['floor'])
        self.env['crm.offline.receipt'].flush_model()
        # Share-lock the enrollment: a revocation waits for this command, or
        # commits first and this transaction fails to serialize and is retried.
        cr.execute(SQL(
            """ SELECT id, revoke_date FROM res_users_offline_keyring
                 WHERE key_id = %s AND user_id = %s
                   FOR SHARE """,
            key_id, self.env.uid,
        ))
        row = cr.fetchone()
        if not row or row[1]:
            reason = 'revoked_enrollment' if row else 'unknown_enrollment'
            return None, {'outcome': 'denied', 'reason': reason, 'record_ids': []}
        enrollment = self.env['res.users.offline.keyring'].sudo().browse(row[0])

        cr.execute(SQL(
            """ INSERT INTO crm_offline_queue (user_id, enrollment_id, floor, create_uid, create_date, write_uid, write_date)
                VALUES (%(uid)s, %(enrollment)s, 0, %(uid)s, now() at time zone 'UTC', %(uid)s, now() at time zone 'UTC')
                ON CONFLICT (enrollment_id) DO NOTHING """,
            uid=self.env.uid, enrollment=enrollment.id,
        ))
        # Lock and touch the queue: a concurrent command of the same queue waits
        # here, then fails to serialize and is retried after this one commits.
        cr.execute(SQL(
            """ UPDATE crm_offline_queue SET last_command_date = now() at time zone 'UTC'
                 WHERE enrollment_id = %s
             RETURNING id, floor """,
            enrollment.id,
        ))
        queue_id, floor = cr.fetchone()
        queue = self.sudo().browse(queue_id)
        queue.invalidate_recordset()

        receipt = self.env['crm.offline.receipt'].sudo().search([
            ('queue_id', '=', queue_id),
            '|', ('sequence', '=', sequence), ('command_id', '=', command_id),
        ], limit=1)
        if receipt:
            if (receipt.sequence, receipt.command_id, receipt.fingerprint) == (sequence, command_id, fingerprint):
                return queue, {'outcome': receipt.outcome, 'record_ids': receipt.record_ids or [], 'replayed': True}
            return queue, {'outcome': 'mismatch', 'record_ids': []}
        if sequence <= floor:
            # Final and compacted: its result is no longer known; never run it again.
            return queue, {'outcome': 'expired', 'record_ids': []}
        return queue, None

    def _store(self, sequence, command_id, fingerprint, outcome, record_ids):
        """ Write the final receipt of a command acquired in this transaction
        and advance the floor over contiguous final commands. """
        self.ensure_one()
        if outcome not in FINAL_OUTCOMES:
            raise ValueError(f"Not a final outcome: {outcome}")
        self.env['crm.offline.receipt'].sudo().create({
            'queue_id': self.id,
            'sequence': sequence,
            'command_id': command_id,
            'fingerprint': fingerprint,
            'outcome': outcome,
            'record_ids': record_ids,
        })
        self.env.cr.execute(SQL(
            "SELECT sequence FROM crm_offline_receipt WHERE queue_id = %s AND sequence > %s ORDER BY sequence",
            self.id, self.floor,
        ))
        floor = self.floor
        for (next_sequence,) in self.env.cr.fetchall():
            if next_sequence != floor + 1:
                break
            floor = next_sequence
        if floor != self.floor:
            self.sudo().floor = floor

    # ------------------------------------------------------------
    # Retention
    # ------------------------------------------------------------

    @api.autovacuum
    def _gc_receipts(self):
        """ Delete receipts at or below their queue's floor once older than
        the retention period; receipts above the floor are kept. Queues of
        revoked enrollments only reject commands: delete them. """
        days = self.env['ir.config_parameter'].sudo().get_int(
            'crm.offline_receipt_retention_days', DEFAULT_RETENTION_DAYS,
        )
        cutoff = fields.Datetime.now() - timedelta(days=max(days, 1))
        self.env.cr.execute(SQL(
            """ DELETE FROM crm_offline_receipt receipt
                 USING crm_offline_queue queue
                 WHERE receipt.queue_id = queue.id
                   AND receipt.sequence <= queue.floor
                   AND receipt.create_date < %s """,
            cutoff,
        ))
        compacted = self.env.cr.rowcount
        revoked = self.sudo().search([('enrollment_id.revoke_date', '!=', False)])
        revoked.unlink()
        self.env['crm.offline.receipt'].invalidate_model()
        _logger.info("CRM offline receipts: %s compacted, %s revoked queues deleted", compacted, len(revoked))


class CrmOfflineReceipt(models.Model):
    """ Final outcome of one replayed offline command (``CrmOfflineReceipt``).
    Stores no field values, so a replayed reply never discloses data that the
    user may no longer be allowed to read. """
    _name = 'crm.offline.receipt'
    _description = 'CRM Offline Command Receipt'
    _order = 'queue_id, sequence'

    queue_id = fields.Many2one('crm.offline.queue', required=True, readonly=True, index=True, ondelete='cascade')
    sequence = fields.Integer(required=True, readonly=True)
    command_id = fields.Char(required=True, readonly=True)
    fingerprint = fields.Char(required=True, readonly=True)
    outcome = fields.Selection([
        ('applied', 'Applied'),
        ('conflict', 'Conflict'),
        ('invalid', 'Invalid'),
        ('denied', 'Denied'),
        ('missing', 'Missing'),
        ('discarded', 'Discarded'),
    ], required=True, readonly=True)
    record_ids = fields.Json(readonly=True, help="Ids of the records the command affected.")

    _queue_sequence_unique = models.Constraint('UNIQUE(queue_id, sequence)', 'One receipt per command sequence.')
    _queue_command_unique = models.Constraint('UNIQUE(queue_id, command_id)', 'One receipt per command.')
