import { listenForLock, withExclusiveLock } from "@web/core/offline/offline_keyring";
import {
    LocalSaveError,
    ProtectedStore,
    StoreLockedError,
} from "@web/core/offline/protected_store";

export const CRM_OFFLINE_DB = "crm_offline";
export const CRM_OFFLINE_SCHEMA = 1;
/** Migration steps keyed by schema version (1 is the initial schema). */
export const CRM_OFFLINE_MIGRATIONS = {};

// Sequence counters, one per enrollment (server queue), kept with the commands
// so that a command and its sequence are committed in one transaction.
const QUEUE_PREFIX = "__queue__/";
const isCommandId = (id) => !id.startsWith(QUEUE_PREFIX);
// Identity and payload stay stable across retries of the same command: these
// fields are what the server receives and fingerprints. A local reference in
// `target` is resolved when the command is sent, not stored back.
const FROZEN_FIELDS = [
    "command_id",
    "sequence",
    "owner",
    "enrollment_key_id",
    "operation",
    "target",
    "payload",
    "baseline",
    "dependencies",
    "companies",
    "local",
    "created_at",
];

/**
 * CRM Offline Mode storage for one owner on this device (#CrmOfflineStore):
 * - snapshots: last-loaded pipeline pages and lead bundles, replaceable and
 *   cleared at logout;
 * - commands: durable `CrmOfflineCommand` intents, kept sealed at logout so
 *   the same user can recover them after signing in again.
 *
 * Everything is encrypted with the owner's data key (see ProtectedStore), so
 * another account on the device can neither list nor read it. A command is
 * acknowledged only once it and its queue's sequence counter are committed in
 * one durable transaction; otherwise `addCommand` rejects and the caller
 * reports the change as not saved locally.
 *
 * Sequences are per enrollment, matching the server queue (ADR-006): a new
 * enrollment starts at 1, and `destroy()` keeps the counters so an active
 * enrollment never reuses a sequence.
 */
export class CrmOfflineStore {
    /**
     * @param {Object} params
     * @param {{db: string, uid: number}} params.owner
     * @param {string} [params.enrollmentKeyId] the device's recovery enrollment,
     *  which identifies the command queue on the server (ADR-006); required to
     *  add commands
     */
    constructor({
        owner,
        enrollmentKeyId = null,
        name = CRM_OFFLINE_DB,
        schemaVersion = CRM_OFFLINE_SCHEMA,
        migrations = CRM_OFFLINE_MIGRATIONS,
        IndexedDBClass,
    }) {
        this.store = new ProtectedStore({
            name,
            owner,
            schemaVersion,
            migrations,
            tables: { snapshots: "replaceable", commands: "durable" },
            ...(IndexedDBClass && { IndexedDBClass }),
        });
        this.owner = this.store.owner;
        this.enrollmentKeyId = enrollmentKeyId;
        // Logout in another tab drops the data key here too.
        this._stopLockListener = listenForLock(this.owner, () => this.lock());
    }

    get locked() {
        return this.store.locked;
    }

    /** @param {CryptoKey} dataKey from OfflineKeyring unlock or recovery */
    unlock(dataKey) {
        return this.store.unlock(dataKey);
    }

    lock() {
        this.store.lock();
    }

    // -------------------------------------------------------------------------
    // Snapshots
    // -------------------------------------------------------------------------

    saveSnapshot(key, data) {
        return this.store.put("snapshots", key, { data, savedAt: Date.now() });
    }

    /** @returns {Promise<{data: any, savedAt: number}|undefined>} */
    readSnapshot(key) {
        return this.store.get("snapshots", key);
    }

    /** Stop showing an offline copy, e.g. once access to the record is denied. */
    deleteSnapshot(key) {
        return this.store.delete("snapshots", key);
    }

    // -------------------------------------------------------------------------
    // Commands
    // -------------------------------------------------------------------------

    /**
     * Record a pending command. Resolves with the stored command once it is
     * durable. Otherwise no sequence is consumed and it rejects with
     * StoreLockedError (locked, or logged out in another tab) or LocalSaveError
     * (any other cause, e.g. storage full, no enrollment, or a counter sealed
     * under a replaced data key: enroll again to start a new queue).
     *
     * `local` is metadata for this device only (e.g. the lead's name shown in
     * the review), stored with the command but never sent.
     */
    async addCommand({
        operation,
        target,
        payload,
        baseline = {},
        dependencies = [],
        companies = [],
        local = {},
    }) {
        if (!this.enrollmentKeyId) {
            throw new LocalSaveError(new Error("This device has no offline recovery enrollment"));
        }
        const queueId = QUEUE_PREFIX + this.enrollmentKeyId;
        return this._withQueueLock(async () => {
            let queue;
            try {
                queue = (await this.store.get("commands", queueId)) || { lastSequence: 0 };
            } catch (error) {
                throw error instanceof StoreLockedError ? error : new LocalSaveError(error);
            }
            const command = {
                command_id: crypto.randomUUID(),
                sequence: queue.lastSequence + 1,
                owner: this.owner,
                enrollment_key_id: this.enrollmentKeyId,
                operation,
                target,
                payload,
                baseline,
                dependencies,
                companies,
                local,
                status: "pending",
                created_at: new Date().toISOString(),
            };
            await this.store.putMany("commands", [
                { id: queueId, value: { lastSequence: command.sequence } },
                { id: command.command_id, value: command },
            ]);
            return command;
        });
    }

    /** Change a command's state (status, error, result); identity and payload are frozen. */
    async updateCommand(commandId, changes) {
        this._checkCommandId(commandId);
        const frozen = FROZEN_FIELDS.filter((field) => field in changes);
        if (frozen.length) {
            throw new Error(`Offline command fields cannot change: ${frozen.join(", ")}`);
        }
        return this._withQueueLock(async () => {
            const command = await this.store.get("commands", commandId);
            if (!command) {
                throw new Error(`Unknown offline command ${commandId}`);
            }
            const updated = { ...command, ...changes };
            await this.store.put("commands", commandId, updated);
            return updated;
        });
    }

    /** Pending commands of this owner, in sequence order. */
    async listCommands() {
        const records = await this.store.list("commands", { filter: isCommandId });
        return records.map((record) => record.value).sort((a, b) => a.sequence - b.sequence);
    }

    /**
     * The rep dropped this change: keep it as discarded so the server can be
     * told, and its sequence never pins the queue floor (ADR-006).
     */
    discardCommand(commandId) {
        return this.updateCommand(commandId, { status: "discarded" });
    }

    /** Forget a command once the server holds its final receipt. */
    async removeCommand(commandId) {
        this._checkCommandId(commandId);
        return this._withQueueLock(() => this.store.delete("commands", commandId));
    }

    // -------------------------------------------------------------------------
    // Lifecycle
    // -------------------------------------------------------------------------

    /**
     * Logout: lock this owner's stores in every tab, then clear visible
     * snapshots; sealed commands are kept for the same user's recovery.
     */
    logout() {
        return this.store.logout();
    }

    /**
     * Delete this owner's snapshots and commands (e.g. access revoked) and
     * lock. Sequence counters are kept: they hold no business data.
     */
    destroy() {
        return this.store.destroy({
            keep: (table, id) => table === "commands" && !isCommandId(id),
        });
    }

    dispose() {
        this._stopLockListener();
    }

    _checkCommandId(commandId) {
        // Sequence counters are not commands: they must never be edited or removed.
        if (typeof commandId !== "string" || !isCommandId(commandId)) {
            throw new Error(`Not an offline command id: ${commandId}`);
        }
    }

    _withQueueLock(callback) {
        return withExclusiveLock(`crm-offline-queue:${this.store.ownerKey}`, callback);
    }
}
