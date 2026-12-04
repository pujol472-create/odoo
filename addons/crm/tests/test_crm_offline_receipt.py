# Part of Odoo. See LICENSE file for full copyright and licensing details.

import random
import uuid
from contextlib import ExitStack

from psycopg2 import errors

from odoo import api
from odoo.exceptions import LockError, ValidationError
from odoo.sql_db import db_connect
from odoo.tests import TransactionCase, new_test_user, tagged
from odoo.tools import mute_logger

from odoo.addons.crm.models.crm_offline_receipt import FINAL_OUTCOMES

COMMAND = {'operation': 'lead_write', 'target': {'model': 'crm.lead', 'id': 1}, 'payload': {'priority': '2'}}


def new_key():
    return uuid.uuid4().hex


@tagged('post_install', '-at_install')
class TestCrmOfflineReceipt(TransactionCase):
    """ Receipts in the test transaction, with a fake business mutation. """

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.rep = new_test_user(cls.env, 'offline_receipt_rep', groups='sales_team.group_sale_salesman')
        cls.other = new_test_user(cls.env, 'offline_receipt_other', groups='sales_team.group_sale_salesman')
        cls.Keyring = cls.env['res.users.offline.keyring'].sudo()
        cls.Queue = cls.env['crm.offline.queue']

    def setUp(self):
        super().setUp()
        self.key = self.enroll(self.rep)
        self.executions = []

    def enroll(self, user):
        return self.Keyring.create({'user_id': user.id, 'key_id': new_key()}).key_id

    def submit(self, sequence, command_id, content=COMMAND, outcome='applied', user=None, key=None, discard=False):
        queue = self.Queue.with_user(user or self.rep)
        fingerprint = queue._fingerprint(content)
        if discard:
            return queue._discard(key or self.key, sequence, command_id, fingerprint)

        def mutation():
            self.executions.append(command_id)
            return outcome, [sequence * 10]
        return queue._run(key or self.key, sequence, command_id, fingerprint, mutation)

    def queue(self, key=None):
        return self.Queue.search([('enrollment_id.key_id', '=', key or self.key)])

    def age_receipts(self, days):
        self.env.flush_all()
        self.env.cr.execute("UPDATE crm_offline_receipt SET create_date = create_date - %s * interval '1 day'", [days])
        self.env.invalidate_all()

    # ------------------------------------------------------------

    def test_applied_once_then_replayed(self):
        self.assertEqual(self.submit(1, 'a'), {'outcome': 'applied', 'record_ids': [10]})
        self.assertEqual(self.submit(1, 'a'), {'outcome': 'applied', 'record_ids': [10], 'replayed': True})
        self.assertEqual(self.executions, ['a'])
        receipt = self.queue().receipt_ids
        self.assertEqual((receipt.sequence, receipt.command_id, receipt.outcome), (1, 'a', 'applied'))
        self.assertEqual(self.queue().floor, 1)

    def test_altered_resubmissions_mismatch(self):
        self.submit(1, 'a')
        altered = dict(COMMAND, payload={'priority': '3'})
        self.assertEqual(self.submit(1, 'a', content=altered)['outcome'], 'mismatch')  # payload
        self.assertEqual(self.submit(1, 'b')['outcome'], 'mismatch')  # command id
        self.assertEqual(self.submit(2, 'a')['outcome'], 'mismatch')  # sequence
        self.assertEqual(self.executions, ['a'])

    def test_non_final_outcomes_store_nothing(self):
        for outcome in ('dependency_blocked', 'auth_required'):
            self.assertEqual(self.submit(1, 'a', outcome=outcome)['outcome'], outcome)
        self.assertFalse(self.queue().receipt_ids)
        self.assertEqual(self.submit(1, 'a')['outcome'], 'applied')
        self.assertEqual(self.executions, ['a', 'a', 'a'])

    def test_final_failures_are_stored(self):
        self.submit(1, 'a', outcome='conflict')
        self.submit(2, 'b', outcome='invalid')
        self.assertEqual(self.submit(1, 'a', outcome='applied')['outcome'], 'conflict')
        self.assertEqual(self.queue().floor, 2)

    def test_transient_errors_propagate(self):
        def busy():
            msg = "record busy"
            raise LockError(msg)
        queue = self.Queue.with_user(self.rep)
        with self.assertRaises(LockError):
            queue._run(self.key, 1, 'a', queue._fingerprint(COMMAND), busy)

    def test_discard_lets_floor_pass_gap(self):
        self.submit(2, 'b')
        self.assertEqual(self.queue().floor, 0)
        self.assertEqual(self.submit(1, 'a', discard=True)['outcome'], 'discarded')
        self.assertEqual(self.queue().floor, 2)
        self.assertEqual(self.executions, ['b'])
        # discarding a command that is already final keeps its outcome
        self.assertEqual(self.submit(2, 'b', discard=True)['outcome'], 'applied')

    def test_compaction_and_expired(self):
        self.submit(1, 'a')
        self.submit(2, 'b')
        self.submit(4, 'd')  # above the floor (3 missing)
        self.age_receipts(31)
        self.Queue._gc_receipts()
        self.assertEqual(self.queue().receipt_ids.mapped('sequence'), [4], "receipts above the floor are kept")
        self.assertEqual(self.submit(1, 'a'), {'outcome': 'expired', 'record_ids': []})
        self.assertEqual(self.submit(3, 'c')['outcome'], 'applied')
        self.assertEqual(self.queue().floor, 4)
        self.assertEqual(self.executions, ['a', 'b', 'd', 'c'])

    def test_retention_period(self):
        self.env['ir.config_parameter'].sudo().set_int('crm.offline_receipt_retention_days', 60)
        self.submit(1, 'a')
        self.age_receipts(45)
        self.Queue._gc_receipts()
        self.assertEqual(len(self.queue().receipt_ids), 1)
        self.age_receipts(20)
        self.Queue._gc_receipts()
        self.assertFalse(self.queue().receipt_ids)

    def test_enrollment_and_owner_checks(self):
        self.submit(1, 'a')
        # another user can't use, read or replay this queue (AC-OFF-007.5)
        reply = self.submit(1, 'a', user=self.other)
        self.assertEqual((reply['outcome'], reply['reason']), ('denied', 'unknown_enrollment'))
        self.assertEqual(self.submit(1, 'a', key=new_key())['reason'], 'unknown_enrollment')
        # revoked enrollment: rejected, and its queue is deleted by the autovacuum
        self.Keyring.search([('key_id', '=', self.key)])._revoke()
        self.assertEqual(self.submit(2, 'b')['reason'], 'revoked_enrollment')
        self.assertEqual(self.executions, ['a'])
        self.Queue._gc_receipts()
        self.assertFalse(self.queue())
        self.assertFalse(self.env['crm.offline.receipt'].search([('command_id', '=', 'a')]))

    def test_queues_are_per_enrollment(self):
        second_key = self.enroll(self.rep)
        self.submit(1, 'a')
        self.assertEqual(self.submit(1, 'a', key=second_key)['outcome'], 'applied')
        self.assertEqual(len(self.queue() | self.queue(second_key)), 2)

    def test_receipts_store_no_field_values(self):
        audit = {'create_date', 'create_uid', 'write_date', 'write_uid'}
        stored = set(self.env['crm.offline.receipt']._fields) - set(self.env['base']._fields) - audit
        self.assertEqual(stored, {'queue_id', 'sequence', 'command_id', 'fingerprint', 'outcome', 'record_ids'})
        self.submit(1, 'a')
        self.assertEqual(set(self.submit(1, 'a')), {'outcome', 'record_ids', 'replayed'})

    def test_fingerprint(self):
        Queue = self.Queue
        reordered = {key: COMMAND[key] for key in reversed(COMMAND)}
        self.assertEqual(Queue._fingerprint(COMMAND), Queue._fingerprint(reordered))
        self.assertEqual(Queue._fingerprint(COMMAND), Queue._fingerprint(dict(COMMAND, status='syncing')))
        self.assertNotEqual(Queue._fingerprint(COMMAND), Queue._fingerprint(dict(COMMAND, companies=[2])))
        self.assertRegex(Queue._fingerprint(COMMAND), r'^[0-9a-f]{64}$')

    def test_invalid_sequences(self):
        for sequence in (0, -1, True, '1', 1.5):
            with self.assertRaises(ValidationError):
                self.submit(sequence, 'a')

    def test_randomized_schedules(self):
        """ Lost responses, retries, reordering, blocked and non-final outcomes,
        discards and compaction at random (port of the WO-2 prototype, on the
        models): nothing executes twice once final, and `expired` is only
        returned for commands that had reached a final outcome. """
        rng = random.Random(20261130)
        decisions = ['applied', 'applied', 'conflict', 'invalid', 'dependency_blocked', 'auth_required', 'discard']
        expired_seen = 0
        for _run in range(150):
            self.key = self.enroll(self.rep)
            commands = {seq: new_key() for seq in range(1, rng.randint(2, 9))}
            finalized = set()
            for _step in range(rng.randint(5, 30)):
                if rng.random() < 0.1:
                    self.age_receipts(31)
                    self.Queue._gc_receipts()
                    continue
                seq = rng.choice(list(commands))
                decision = rng.choice(decisions)
                executions_before = len(self.executions)
                reply = self.submit(seq, commands[seq], outcome=decision, discard=decision == 'discard')
                if len(self.executions) > executions_before:
                    self.assertNotIn(seq, finalized, "a command never runs again once final")
                if reply['outcome'] == 'expired':
                    expired_seen += 1
                    self.assertIn(seq, finalized, "expired is only for commands already final")
                elif reply['outcome'] in FINAL_OUTCOMES:
                    finalized.add(seq)
        self.assertGreater(expired_seen, 0)


@tagged('post_install', '-at_install')
class TestCrmOfflineReceiptTransactions(TransactionCase):
    """ Full rollback and concurrency need real, committed transactions: the
    test cursor can neither roll back on its own nor run concurrently. """

    def setUp(self):
        super().setUp()
        self.connection = db_connect(self.env.cr.dbname)
        self.uid = self.env.ref('base.user_admin').id
        self.tag = new_key()
        with self.connection.cursor() as cr:
            env = api.Environment(cr, self.uid, {})
            self.key = env['res.users.offline.keyring'].sudo().create({'user_id': self.uid, 'key_id': new_key()}).key_id
        self.addCleanup(self.cleanup)

    def cleanup(self):
        with self.connection.cursor() as cr:
            cr.execute("DELETE FROM res_partner WHERE name LIKE %s", [f'offline-{self.tag}%'])
            cr.execute("DELETE FROM res_users_offline_keyring WHERE key_id = %s", [self.key])  # cascades

    def env_for(self, cr):
        return api.Environment(cr, self.uid, {})

    def submit(self, cr, sequence, command_id, fail=False, callbacks=None):
        queue = self.env_for(cr)['crm.offline.queue']

        def mutation():
            partner = queue.env['res.partner'].create({'name': f'offline-{self.tag}-{command_id}'})
            if callbacks is not None:
                cr.postcommit.add(lambda: callbacks.append(command_id))
            if fail:
                partner.flush_recordset()
                msg = "rejected by server validation"
                raise ValidationError(msg)
            return 'applied', partner.ids
        return queue._run(self.key, sequence, command_id, queue._fingerprint(COMMAND), mutation)

    def partners(self, command_id=''):
        with self.connection.cursor() as cr:
            cr.execute("SELECT count(*) FROM res_partner WHERE name LIKE %s", [f'offline-{self.tag}-{command_id}%'])
            return cr.fetchone()[0]

    def receipts(self):
        with self.connection.cursor() as cr:
            cr.execute("""
                SELECT r.sequence, r.outcome FROM crm_offline_receipt r
                  JOIN crm_offline_queue q ON q.id = r.queue_id
                  JOIN res_users_offline_keyring k ON k.id = q.enrollment_id
                 WHERE k.key_id = %s ORDER BY r.sequence""", [self.key])
            return cr.fetchall()

    def test_failure_rolls_back_everything(self):
        callbacks = []
        with self.connection.cursor() as cr:
            reply = self.submit(cr, 1, 'a', fail=True, callbacks=callbacks)
        self.assertEqual(reply, {'outcome': 'invalid', 'record_ids': [], 'message': 'rejected by server validation'})
        self.assertEqual(self.partners(), 0, "the business effect is rolled back")
        self.assertEqual(callbacks, [], "post-commit effects of the failed attempt never run")
        self.assertEqual(self.receipts(), [(1, 'invalid')])

        with self.connection.cursor() as cr:
            self.assertEqual(self.submit(cr, 1, 'a')['outcome'], 'invalid')  # not executed again
        self.assertEqual(self.partners(), 0)

    def test_success_commits_effect_and_receipt_together(self):
        callbacks = []
        with self.connection.cursor() as cr:
            self.submit(cr, 1, 'a', callbacks=callbacks)
            cr.rollback()  # e.g. the request failed after the command ran
        self.assertEqual((self.partners(), self.receipts(), callbacks), (0, [], []))
        with self.connection.cursor() as cr:
            self.submit(cr, 1, 'a', callbacks=callbacks)
        self.assertEqual((self.partners(), self.receipts(), callbacks), (1, [(1, 'applied')], ['a']))

    @mute_logger('odoo.sql_db')
    def test_concurrent_submissions_of_one_command(self):
        with ExitStack() as stack:
            first = stack.enter_context(self.connection.cursor())
            second = stack.enter_context(self.connection.cursor())
            self.submit(first, 1, 'a')

            # 1. While the first attempt is in progress, the second waits on the queue.
            second.execute("SET LOCAL lock_timeout = '200ms'")
            with self.assertRaises(errors.LockNotAvailable):
                self.submit(second, 1, 'a')
            second.rollback()

            # 2. The first commits after the second's snapshot: serialization failure,
            #    which Odoo's request retry re-runs.
            second.execute("SELECT 1")
            first.commit()
            with self.assertRaises(errors.SerializationFailure):
                self.submit(second, 1, 'a')
            second.rollback()

            # 3. The retry gets the stored outcome without executing again.
            self.assertEqual(self.submit(second, 1, 'a')['replayed'], True)
            second.commit()
        self.assertEqual(self.partners('a'), 1)
        self.assertEqual(self.receipts(), [(1, 'applied')])

    @mute_logger('odoo.sql_db')
    def test_concurrent_commands_of_one_queue(self):
        with ExitStack() as stack:
            first = stack.enter_context(self.connection.cursor())
            second = stack.enter_context(self.connection.cursor())
            second.execute("SELECT 1")
            self.submit(first, 1, 'a')
            first.commit()
            with self.assertRaises(errors.SerializationFailure):
                self.submit(second, 2, 'b')
            second.rollback()
            self.assertEqual(self.submit(second, 2, 'b')['outcome'], 'applied')
            second.commit()
        self.assertEqual(self.receipts(), [(1, 'applied'), (2, 'applied')])
        with self.connection.cursor() as cr:
            cr.execute("SELECT floor FROM crm_offline_queue q JOIN res_users_offline_keyring k ON k.id = q.enrollment_id"
                       " WHERE k.key_id = %s", [self.key])
            self.assertEqual(cr.fetchone()[0], 2)

    @mute_logger('odoo.sql_db')
    def test_revocation_races_command(self):
        """ A command never commits after its enrollment's revocation did. """
        with ExitStack() as stack:
            command = stack.enter_context(self.connection.cursor())
            revoke = stack.enter_context(self.connection.cursor())
            command.execute("SELECT 1")
            revoke.execute("UPDATE res_users_offline_keyring SET revoke_date = now() WHERE key_id = %s", [self.key])
            revoke.commit()
            with self.assertRaises(errors.SerializationFailure):
                self.submit(command, 1, 'a')
            command.rollback()
            self.assertEqual(self.submit(command, 1, 'a')['reason'], 'revoked_enrollment')
        self.assertEqual(self.partners(), 0)
