import { listenForLock, withExclusiveLock } from "@web/core/offline/offline_keyring";
import { ProtectedStore } from "@web/core/offline/protected_store";

export const CRM_OFFLINE_DB = "crm_offline";
export const CRM_OFFLINE_SCHEMA = 1;
/** Migration steps keyed by schema version (1 is the initial schema). */
export const CRM_OFFLINE_MIGRATIONS = {};

const QUEUE_ID = "__queue__";
// Identity and payload stay stable across retries of the same command.
const FROZEN_FIELDS = [
    "command_id",
    "sequence",
    "owner",
    "operation",
    "target",
    "payload",
    "baseline",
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
 * acknowledged only once it and the queue's sequence counter are committed in
 * one durable transaction; otherwise `addCommand` rejects with LocalSaveError
 * and the caller reports the change as not saved locally.
 */
export class CrmOfflineStore {
    /**
     * @param {Object} params
     * @param {{db: string, uid: number}} params.owner
     * @param {string} [params.enrollmentKeyId] the device's recovery enrollment,
     *  which identifies the command queue on the server (ADR-006)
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
        this.store.unlock(dataKey);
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

    // -------------------------------------------------------------------------
    // Commands
    // -------------------------------------------------------------------------

    /**
     * Record a pending command. Resolves with the stored command once it is
     * durable; rejects with LocalSaveError otherwise (no sequence is consumed).
     */
    async addCommand({
        operation,
        target,
        payload,
        baseline = {},
        dependencies = [],
        companies = [],
    }) {
        return this._withQueueLock(async () => {
            const queue = (await this.store.get("commands", QUEUE_ID)) || { lastSequence: 0 };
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
                status: "pending",
                created_at: new Date().toISOString(),
            };
            await this.store.putMany("commands", [
                { id: QUEUE_ID, value: { lastSequence: command.sequence } },
                { id: command.command_id, value: command },
            ]);
            return command;
        });
    }

    /** Change a command's state (status, error, result); identity and payload are frozen. */
    async updateCommand(commandId, changes) {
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
        const records = await this.store.list("commands");
        return records
            .filter((record) => record.id !== QUEUE_ID)
            .map((record) => record.value)
            .sort((a, b) => a.sequence - b.sequence);
    }

    /**
     * The rep dropped this change: keep it as discarded so the server can be
     * told, and its sequence never pins the queue floor (ADR-006).
     */
    discardCommand(commandId) {
        return this.updateCommand(commandId, { status: "discarded" });
    }

    /** Forget a command once the server holds its final receipt. */
    removeCommand(commandId) {
        return this._withQueueLock(() => this.store.delete("commands", commandId));
    }

    // -------------------------------------------------------------------------
    // Lifecycle
    // -------------------------------------------------------------------------

    /** Logout: clear visible snapshots, keep sealed commands, lock. */
    async logout() {
        await this.store.clearReplaceable();
        this.lock();
    }

    /** Delete all of this owner's offline CRM data (e.g. access revoked). */
    async destroy() {
        await this.store.destroy();
        this.lock();
    }

    dispose() {
        this._stopLockListener();
    }

    _withQueueLock(callback) {
        return withExclusiveLock(`crm-offline-queue:${this.store.ownerKey}`, callback);
    }
}
