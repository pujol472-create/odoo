import { Crypto } from "@web/core/crypto";
import { IDBQuotaExceededError, IndexedDB } from "@web/core/utils/indexed_db";

const AAD_PREFIX = "odoo-offline:v1";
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
 * - Writes use strict durability and resolve only once committed; any failure
 *   rejects with a LocalSaveError. The schema is upgraded by migrations, never
 *   by deleting the database.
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
        this.owner = { db: owner.db, uid: owner.uid };
        this.ownerKey = ownerKey(owner);
        this.tables = tables;
        this._prefix = `${this.ownerKey}/`;
        this._idb = new IndexedDBClass(name, schemaVersion, { strict: true, migrations });
        this._crypto = null;
    }

    get locked() {
        return !this._crypto;
    }

    /** @param {CryptoKey} dataKey the owner's data key from OfflineKeyring */
    unlock(dataKey) {
        this._crypto = new Crypto(dataKey);
    }

    /** Drop the data key: values can no longer be read or written. */
    lock() {
        this._crypto = null;
    }

    async put(table, id, value) {
        return this.putMany(table, [{ id, value }]);
    }

    /**
     * Write several records of one table in a single transaction.
     *
     * @param {string} table
     * @param {{id: string, value: any}[]} entries
     */
    async putMany(table, entries) {
        const crypto = this._unlocked(table);
        const items = [];
        for (const { id, value } of entries) {
            const { iv, ciphertext } = await crypto.encrypt(value, {
                additionalData: this._aad(table, id),
            });
            items.push({ key: this._prefix + id, value: { iv, ciphertext } });
        }
        try {
            await this._idb.write(table, items);
        } catch (error) {
            throw new LocalSaveError(error);
        }
    }

    async get(table, id) {
        const crypto = this._unlocked(table);
        const sealed = await this._idb.read(table, this._prefix + id);
        if (!sealed) {
            return undefined;
        }
        return crypto.decrypt(sealed, { additionalData: this._aad(table, id) });
    }

    /** All records of this owner in a table, as `{ id, value }`. */
    async list(table) {
        const crypto = this._unlocked(table);
        const entries = (await this._idb.getAllEntries(table)) || [];
        const records = [];
        for (const { key, value } of entries) {
            if (typeof key === "string" && key.startsWith(this._prefix)) {
                const id = key.slice(this._prefix.length);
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
     * Logout: delete this owner's records in replaceable tables. Durable
     * records stay sealed. Does not need the data key.
     */
    async clearReplaceable() {
        await this._clear(Object.keys(this.tables).filter((t) => this.tables[t] === "replaceable"));
    }

    /** Delete every record of this owner, e.g. after its offline access is revoked. */
    async destroy() {
        await this._clear(Object.keys(this.tables));
    }

    async _clear(tables) {
        for (const table of tables) {
            const keys = (await this._idb.getAllKeys(table)) || [];
            for (const key of keys) {
                if (typeof key === "string" && key.startsWith(this._prefix)) {
                    await this._idb.delete(table, key);
                }
            }
        }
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
