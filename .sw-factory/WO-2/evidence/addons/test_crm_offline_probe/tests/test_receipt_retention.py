"""Receipt retention and compaction rule (prototype for WO-4; not a model).

Queue = one owner's command stream from one browser storage (the WO-1 recovery
enrollment), with a client sequence that is unique and increasing per queue.

Server keeps, per queue:
- receipts by sequence: command id, payload fingerprint, final outcome, time;
- a floor F: every sequence <= F has a final receipt (executed, rejected or discarded).
  F only grows, and is kept for as long as the queue exists.
Compaction may delete receipts with sequence <= F once they are older than the
retention period; it never deletes receipts above F.

On receipt of a command:
1. sequence <= F and no receipt left -> `expired`: never executed again; the client is
   told its result is no longer known.
2. receipt exists: same command id and fingerprint -> stored outcome, no re-execution;
   anything else -> `mismatch`.
3. otherwise execute; store a receipt only for final outcomes; advance F over the
   contiguous final receipts. Non-final outcomes (dependency_blocked, auth_required,
   transient errors) store nothing, so the command can be retried.
A client that drops a pending command sends `discard`, a final receipt that is not
executed, so a gap never pins F.
"""
import random
import uuid

from odoo.tests import BaseCase, tagged

from .common import emit

FINAL = {'applied', 'conflict', 'invalid', 'denied', 'missing', 'discarded'}


class QueueReceipts:
    def __init__(self, retention):
        self.retention = retention
        self.receipts = {}  # seq -> (command_id, fingerprint, outcome, at)
        self.floor = 0
        self.executions = []  # every execution of a business effect: (seq, command_id)

    def submit(self, now, seq, command_id, fingerprint, decide):
        stored = self.receipts.get(seq)
        if stored:
            same = stored[0] == command_id and stored[1] == fingerprint
            return stored[2] if same else 'mismatch'
        if seq <= self.floor:
            return 'expired'
        if decide == 'discard':
            outcome = 'discarded'
        else:
            outcome = decide
            if outcome in FINAL:
                self.executions.append((seq, command_id))
        if outcome in FINAL:
            self.receipts[seq] = (command_id, fingerprint, outcome, now)
            while self.floor + 1 in self.receipts:
                self.floor += 1
        return outcome

    def compact(self, now):
        for seq in [s for s, r in self.receipts.items() if s <= self.floor and now - r[3] > self.retention]:
            del self.receipts[seq]


@tagged('post_install', '-at_install', 'wo2_probe')
class TestReceiptRetention(BaseCase):

    def test_retry_returns_stored_outcome(self):
        q = QueueReceipts(retention=30)
        cid = str(uuid.uuid4())
        self.assertEqual(q.submit(0, 1, cid, 'f1', 'applied'), 'applied')
        self.assertEqual(q.submit(1, 1, cid, 'f1', 'applied'), 'applied')
        self.assertEqual(len(q.executions), 1)

    def test_altered_payload_rejected(self):
        q = QueueReceipts(retention=30)
        cid = str(uuid.uuid4())
        q.submit(0, 1, cid, 'f1', 'applied')
        self.assertEqual(q.submit(1, 1, cid, 'f2', 'applied'), 'mismatch')
        self.assertEqual(q.submit(1, 1, str(uuid.uuid4()), 'f1', 'applied'), 'mismatch')

    def test_blocked_command_holds_floor_and_its_receipts(self):
        q = QueueReceipts(retention=1)
        q.submit(0, 1, 'a', 'f', 'applied')
        self.assertEqual(q.submit(0, 2, 'b', 'f', 'dependency_blocked'), 'dependency_blocked')
        q.submit(0, 3, 'c', 'f', 'applied')
        q.compact(100)
        self.assertEqual(q.floor, 1)
        self.assertIn(3, q.receipts, "receipts above the floor are never compacted")
        self.assertEqual(q.submit(100, 2, 'b', 'f', 'applied'), 'applied')
        self.assertEqual(q.floor, 3)

    def test_compacted_command_is_expired_not_executed(self):
        q = QueueReceipts(retention=30)
        q.submit(0, 1, 'a', 'f', 'applied')
        q.compact(31)
        self.assertEqual(q.submit(31, 1, 'a', 'f', 'applied'), 'expired')
        self.assertEqual(len(q.executions), 1)

    def test_discard_lets_floor_pass_a_gap(self):
        q = QueueReceipts(retention=30)
        q.submit(0, 2, 'b', 'f', 'applied')
        self.assertEqual(q.floor, 0)
        q.submit(0, 1, 'a', 'f', 'discard')
        self.assertEqual(q.floor, 2)
        self.assertEqual(q.executions, [(2, 'b')])

    def test_randomized_schedules(self):
        """Lost responses, retries, reordering, blocking, discards and compaction at random:
        nothing executes twice, and `expired` is only ever returned for commands that had
        already reached a final outcome."""
        rng = random.Random(20261125)
        runs, expired_seen = 2000, 0
        for _ in range(runs):
            q = QueueReceipts(retention=rng.randint(1, 20))
            commands = {seq: (str(uuid.uuid4()), f'fp{seq}') for seq in range(1, rng.randint(2, 12))}
            finalized = set()
            now = 0
            for _step in range(rng.randint(5, 60)):
                now += rng.randint(0, 5)
                if rng.random() < 0.15:
                    q.compact(now)
                    continue
                seq = rng.choice(list(commands))
                cid, fp = commands[seq]
                decide = rng.choice(['applied', 'applied', 'conflict', 'denied', 'dependency_blocked', 'auth_required', 'discard'])
                outcome = q.submit(now, seq, cid, fp, decide)
                if outcome == 'expired':
                    expired_seen += 1
                    self.assertIn(seq, finalized, "expired must never hide a command that never reached a final outcome")
                if outcome in FINAL:
                    finalized.add(seq)
            executed = [seq for seq, _cid in q.executions]
            self.assertEqual(len(executed), len(set(executed)), "a command executed twice")
            self.assertTrue(all(s in q.receipts or s <= q.floor for s in finalized))
        emit('RETENTION-PROPERTY', {'schedules': runs, 'expired_responses_checked': expired_seen})
