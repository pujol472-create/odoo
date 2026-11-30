import { Crypto } from "@web/core/crypto";
import { withExclusiveLock } from "@web/core/offline/offline_keyring";
import { IDBQuotaExceededError, IndexedDB } from "@web/core/utils/indexed_db";

const AAD_PREFIX = "odoo-offline:v1";
// Per-owner session state; holds no secret: `{ generation, clearPending }`.
const STATE_TABLE = "__owner_state__";
const encoder = new TextEncoder();

/**
 * A write that did not reach durable storage: the caller must report the
 * affected change as not saved locally.
 */
export class LocalSaveError extends Error {
    constructor(cause) {
        super("The change could not be saved on this device");
        this.name = "LocalSaveError";
        this.cause = cause;
        this.quotaExceeded =
            cause instanceof IDBQuotaExceededError || cause?.name === "QuotaExceededError";
    }
}

export class StoreLockedError extends Error {
    constructor() {
        super("Offline data is locked");
        this.name = "StoreLockedError";
    }
}

/** Stable, non-secret identity of an offline data owner: database and user. */
export function ownerKey({ db, uid } = {}) {
    if (!db || !Number.isInteger(uid)) {
        throw new Error("An offline owner needs a database name and a user id");
    }
    return JSON.stringify([db, uid]);
}

/**
 * Owner-isolated, encrypted storage on top of IndexedDB.
 *
 * - One database per store name; records of every owner on the device live
 *   in it, keyed `<owner>/<id>`, so other owners' records are never listed.
 * - Values are stored only as AES-GCM `{ iv, ciphertext }` under the owner's
 *   data key; the additional data binds each record to its owner, table and
 *   id, so a record copied to another owner or id fails to decrypt.
 * - Tables are "replaceable" (cleared at logout) or "durable" (kept, sealed,
 *   for the same owner's recovery).
 * - Writes use strict durability and resolve only once committed; a failed
 *   write rejects with a LocalSaveError. The schema is upgraded by migrations,
 *   never by deleting the database.
 * - Logout is a durable session change: every store of this owner that was
 *   unlocked before it, in any tab, rejects with StoreLockedError until it is
 *   unlocked again, even if it never received the lock broadcast.
 */
export class ProtectedStore {
    /**
     * @param {Object} params
     * @param {string} params.name IndexedDB database name
     * @param {{db: string, uid: number}} params.owner
     * @param {number} params.schemaVersion integer schema version
     * @param {Object} [params.migrations] steps keyed by version, see IndexedDB
     * @param {Object<string, "replaceable"|"durable">} params.tables
     * @param {typeof IndexedDB} [params.IndexedDBClass]
     */
    constructor({
        name,
        owner,
        schemaVersion,
        migrations = {},
        tables,
        IndexedDBClass = IndexedDB,
    }) {
        this.name = name;
        this.owner = { db: owner.db, uid: owner.uid };
        this.ownerKey = ownerKey(owner);
        this.tables = tables;
        this._prefix = `${this.ownerKey}/`;
        this._idb = new IndexedDBClass(name, schemaVersion, { strict: true, migrations });
        this._crypto = null;
        this._session = null;
    }

    get locked() {
        return !this._crypto;
    }

    /**
     * @param {CryptoKey} dataKey the owner's data key from OfflineKeyring
     * @returns {Promise<void>} resolved once the session is open (reads and
     *  writes wait for it, so awaiting it is optional)
     */
    unlock(dataKey) {
        this._crypto = new Crypto(dataKey);
        const session = this._openSession();
        this._session = session;
        // Failures surface on the next read or write; awaiting unlock() is optional.
        session.catch(() => {});
        const opened = session.then(() => {});
        opened.catch(() => {});
        return opened;
    }

    /** Drop the data key: values can no longer be read or written. */
    lock() {
        this._crypto = null;
        this._session = null;
    }

    async put(table, id, value) {
        return this.putMany(table, [{ id, value }]);
    }

    /**
     * Write several records of one table in a single transaction.
     *
     * @param {string} table
     * @param {{id: string, value: any}[]} entries
     * @throws {StoreLockedError} locked here, or logged out in another tab
     * @throws {LocalSaveError} any other failure
     */
    async putMany(table, entries) {
        const crypto = this._unlocked(table);
        const session = this._session;
        const items = [];
        try {
            for (const { id, value } of entries) {
                const { iv, ciphertext } = await crypto.encrypt(value, {
                    additionalData: this._aad(table, id),
                });
                items.push({ key: this._prefix + id, value: { iv, ciphertext } });
            }
        } catch (error) {
            throw new LocalSaveError(error);
        }
        const generation = await session;
        await this._withLock(async () => {
            await this._assertSession(session, generation);
            try {
                await this._idb.write(table, items);
            } catch (error) {
                throw new LocalSaveError(error);
            }
        });
    }

    async get(table, id) {
        const crypto = await this._checkedCrypto(table);
        const sealed = await this._idb.read(table, this._prefix + id);
        if (!sealed) {
            return undefined;
        }
        return crypto.decrypt(sealed, { additionalData: this._aad(table, id) });
    }

    /**
     * All records of this owner in a table, as `{ id, value }`.
     *
     * @param {string} table
     * @param {Object} [options]
     * @param {(id: string) => boolean} [options.filter] ids to include; others
     *  are skipped without being decrypted
     */
    async list(table, { filter } = {}) {
        const crypto = await this._checkedCrypto(table);
        const entries = (await this._idb.getAllEntries(table)) || [];
        const records = [];
        for (const { key, value } of entries) {
            if (typeof key === "string" && key.startsWith(this._prefix)) {
                const id = key.slice(this._prefix.length);
                if (filter && !filter(id)) {
                    continue;
                }
                records.push({
                    id,
                    value: await crypto.decrypt(value, { additionalData: this._aad(table, id) }),
                });
            }
        }
        return records;
    }

    async delete(table, id) {
        this._checkTable(table);
        await this._idb.delete(table, this._prefix + id);
    }

    /**
     * Logout: lock every store of this owner (this one at once, the others at
     * their next read or write) and delete this owner's records in replaceable
     * tables. Durable records stay sealed. Does not need the data key.
     */
    async logout() {
        this.lock();
        await this._endSession(this._tablesOfKind("replaceable"));
    }

    /**
     * Delete this owner's records, e.g. after its offline access is revoked,
     * and lock every store of this owner.
     *
     * @param {Object} [options]
     * @param {(table: string, id: string) => boolean} [options.keep] records to keep
     */
    async destroy({ keep } = {}) {
        this.lock();
        await this._endSession(Object.keys(this.tables), keep);
    }

    // -------------------------------------------------------------------------
    // Session
    // -------------------------------------------------------------------------

    /** Finish a clear interrupted by a closed tab, then return the generation. */
    async _openSession() {
        const state = await this._readState();
        if (!state?.clearPending) {
            return state?.generation || 0;
        }
        return this._withLock(async () => {
            const current = await this._readState();
            if (current?.clearPending) {
                await this._clear(current.clearPending.tables);
                await this._writeState({ generation: current.generation, clearPending: null });
            }
            return current?.generation || 0;
        });
    }

    async _endSession(tables, keep) {
        await this._withLock(async () => {
            const generation = ((await this._readState())?.generation || 0) + 1;
            // Recorded first: a closed tab leaves the clear pending for the next unlock.
            // A keep predicate can't be stored; an interrupted destroy() resumes as a logout.
            const pending = keep ? this._tablesOfKind("replaceable") : tables;
            await this._writeState({ generation, clearPending: { tables: pending } });
            await this._clear(tables, keep);
            await this._writeState({ generation, clearPending: null });
        });
    }

    async _assertSession(session, generation) {
        if (this._session !== session) {
            throw new StoreLockedError();
        }
        if (((await this._readState())?.generation || 0) !== generation) {
            if (this._session === session) {
                this.lock();
            }
            throw new StoreLockedError();
        }
    }

    async _checkedCrypto(table) {
        const crypto = this._unlocked(table);
        const session = this._session;
        await this._assertSession(session, await session);
        return crypto;
    }

    _readState() {
        return this._idb.read(STATE_TABLE, this.ownerKey);
    }

    _writeState(state) {
        return this._idb.write(STATE_TABLE, this.ownerKey, state);
    }

    // -------------------------------------------------------------------------
    // Helpers
    // -------------------------------------------------------------------------

    async _clear(tables, keep) {
        for (const table of tables) {
            if (!keep) {
                // One transaction per table: every key of this owner, nothing else
                // (owner keys end with "]", so "<owner>/" ... "<owner>0" is exact).
                await this._idb.delete(
                    table,
                    IDBKeyRange.bound(this._prefix, `${this.ownerKey}0`, false, true)
                );
                continue;
            }
            const keys = (await this._idb.getAllKeys(table)) || [];
            for (const key of keys) {
                if (
                    typeof key === "string" &&
                    key.startsWith(this._prefix) &&
                    !keep(table, key.slice(this._prefix.length))
                ) {
                    await this._idb.delete(table, key);
                }
            }
        }
    }

    _tablesOfKind(kind) {
        return Object.keys(this.tables).filter((table) => this.tables[table] === kind);
    }

    _withLock(callback) {
        return withExclusiveLock(`odoo-offline-store:${this.name}:${this.ownerKey}`, callback);
    }

    _checkTable(table) {
        if (!(table in this.tables)) {
            throw new Error(`Unknown offline table "${table}"`);
        }
    }

    _unlocked(table) {
        this._checkTable(table);
        if (!this._crypto) {
            throw new StoreLockedError();
        }
        return this._crypto;
    }

    _aad(table, id) {
        return encoder.encode(`${AAD_PREFIX}:${this.ownerKey}:${table}:${id}`);
    }
}
