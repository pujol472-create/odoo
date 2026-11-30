/**
 * OfflineKeyring: the owner data key behind CRM Offline Mode storage (ADR-005).
 *
 * Envelope encryption for owner-isolated offline data:
 * - a random 256-bit data key (DEK) per owner (database + user) protects the
 *   offline snapshots and pending commands;
 * - the DEK is only stored wrapped by key-encryption keys (KEKs):
 *     pin      PBKDF2-SHA256 over a local PIN/passphrase, then sealed again
 *              with a non-extractable device key kept in IndexedDB;
 *     prf      HKDF over a WebAuthn PRF output (passkey with user verification);
 *     recovery HKDF over a server secret only delivered to an authenticated,
 *              online session of the same user, for one enrollment (keyId)
 *              of this browser storage.
 * - every wrap is AES-GCM with additional data binding it to its owner and
 *   purpose, so a wrap copied to another owner record fails authentication.
 *
 * Logout removes the local unlock wraps (pin, prf) but keeps the recovery
 * wrap, so retained pending work can only be reopened after the same user
 * signs in online again.
 *
 * Its only import is the dependency-free unlock policy, so it still runs
 * unchanged in a standalone harness.
 */

import { checkUnlockSecret } from "./offline_unlock_policy.js";

export const KEYRING_DB_NAME = "odoo-offline-keyring";
export const KEYRING_SCHEMA_VERSION = 1;
export const PIN_PBKDF2_ITERATIONS = 600000;
export const MAX_PIN_ATTEMPTS = 10;
const LOCK_CHANNEL = "odoo-offline-keyring";
const OWNERS = "owners";
const DEVICE = "device";
const DEVICE_KEY_ID = "device-key-v1";
const AAD_PREFIX = "odoo-offline:v1";

const encoder = new TextEncoder();

export class KeyringError extends Error {
    constructor(code, message) {
        super(message || code);
        this.name = "KeyringError";
        this.code = code;
    }
}

// -----------------------------------------------------------------------------
// Encoding helpers
// -----------------------------------------------------------------------------

function randomBytes(length) {
    return crypto.getRandomValues(new Uint8Array(length));
}

export function hexToBytes(hex) {
    if (typeof hex !== "string" || !hex || hex.length % 2 || /[^0-9a-f]/i.test(hex)) {
        throw new KeyringError("invalid_secret", "Expected an even-length hex string");
    }
    return new Uint8Array(hex.match(/../g).map((h) => parseInt(h, 16)));
}

// The server issues HMAC-SHA256 secrets (32 bytes); never derive a key from less.
const MIN_RECOVERY_SECRET_BYTES = 32;

function recoverySecretBytes(hex) {
    const bytes = hexToBytes(hex);
    if (bytes.length < MIN_RECOVERY_SECRET_BYTES) {
        throw new KeyringError("invalid_secret", "The recovery secret is too short");
    }
    return bytes;
}

function ownerId({ db, uid }) {
    if (!db || !Number.isInteger(uid)) {
        throw new KeyringError("invalid_owner", "An owner needs a database name and a user id");
    }
    return JSON.stringify([db, uid]);
}

function aad(owner, purpose) {
    return encoder.encode(`${AAD_PREFIX}:${ownerId(owner)}:${purpose}`);
}

// -----------------------------------------------------------------------------
// WebCrypto primitives
// -----------------------------------------------------------------------------

async function seal(key, plaintext, additionalData) {
    const iv = randomBytes(12);
    const ciphertext = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData },
        key,
        plaintext
    );
    return { iv, ciphertext: new Uint8Array(ciphertext) };
}

async function open(key, { iv, ciphertext }, additionalData) {
    try {
        return new Uint8Array(
            await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData }, key, ciphertext)
        );
    } catch {
        // AES-GCM authentication failure: wrong key, wrong owner or tampered data.
        throw new KeyringError("unwrap_failed", "The key could not be unwrapped");
    }
}

async function pinKek(pin, salt, iterations) {
    const normalized = encoder.encode(String(pin).normalize("NFKC"));
    const base = await crypto.subtle.importKey("raw", normalized, "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
        { name: "PBKDF2", hash: "SHA-256", salt, iterations },
        base,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"]
    );
}

async function hkdfKek(secretBytes, salt, info) {
    const base = await crypto.subtle.importKey("raw", secretBytes, "HKDF", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt, info: encoder.encode(info) },
        base,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"]
    );
}

async function importDek(raw) {
    try {
        return await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
    } finally {
        raw.fill(0);
    }
}

// -----------------------------------------------------------------------------
// IndexedDB (own schema version: never deleted on registry or asset changes)
// -----------------------------------------------------------------------------

const MIGRATIONS = {
    1(db) {
        db.createObjectStore(OWNERS);
        db.createObjectStore(DEVICE);
    },
};

function openDatabase(
    name = KEYRING_DB_NAME,
    version = KEYRING_SCHEMA_VERSION,
    migrations = MIGRATIONS
) {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(name, version);
        request.onupgradeneeded = (event) => {
            for (let v = event.oldVersion + 1; v <= version; v++) {
                migrations[v]?.(request.result, request.transaction);
            }
        };
        request.onsuccess = () => {
            const db = request.result;
            // Let a newer tab upgrade the schema instead of blocking it.
            db.onversionchange = () => db.close();
            resolve(db);
        };
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new KeyringError("upgrade_blocked"));
    });
}

function transact(db, stores, mode, body) {
    return new Promise((resolve, reject) => {
        // Strict durability: a write is only acknowledged once flushed.
        const tx = db.transaction(stores, mode, { durability: "strict" });
        let result;
        Promise.resolve(body(tx)).then((r) => (result = r), reject);
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new KeyringError("transaction_aborted"));
    });
}

function request(req) {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

async function deviceKey(db) {
    const existing = await transact(db, [DEVICE], "readonly", (tx) =>
        request(tx.objectStore(DEVICE).get(DEVICE_KEY_ID))
    );
    if (existing) {
        return existing;
    }
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
        "encrypt",
        "decrypt",
    ]);
    // Another tab may have stored one concurrently: keep whichever landed first.
    return transact(db, [DEVICE], "readwrite", async (tx) => {
        const store = tx.objectStore(DEVICE);
        const current = await request(store.get(DEVICE_KEY_ID));
        if (current) {
            return current;
        }
        store.put(key, DEVICE_KEY_ID);
        return key;
    });
}

const localQueues = new Map();

/**
 * Run `callback` exclusively for `name` and resolve with its result: across
 * tabs through Web Locks, and within this context through a promise chain.
 * The result is never taken from the LockManager, so environments whose lock
 * manager neither waits for nor returns the callback stay correct here.
 */
export function withExclusiveLock(name, callback) {
    const previous = localQueues.get(name) || Promise.resolve();
    const run = previous.then(() => {
        if (!navigator.locks) {
            return callback();
        }
        let done;
        return navigator.locks
            .request(name, () => (done = Promise.resolve().then(callback)))
            .then(() => done);
    });
    const tail = run.catch(() => {});
    localQueues.set(name, tail);
    tail.then(() => {
        if (localQueues.get(name) === tail) {
            localQueues.delete(name);
        }
    });
    return run;
}

function withOwnerLock(owner, callback) {
    return withExclusiveLock(`${LOCK_CHANNEL}:${ownerId(owner)}`, callback);
}

// -----------------------------------------------------------------------------
// Keyring
// -----------------------------------------------------------------------------

/** Standard policy, without the owner's personal identifiers. */
const standardPolicy = (secret) => checkUnlockSecret(secret);

export class OfflineKeyring {
    /**
     * @param {IDBDatabase} db
     * @param {{db: string, uid: number}} owner
     * @param {Object} [options]
     * @param {((secret: string) => {ok: boolean, errors: string[]})|null} [options.checkSecret]
     *  policy for new PINs/passphrases; the Standard policy by default, null
     *  to disable it (tests and harnesses only)
     */
    constructor(db, owner, { checkSecret = standardPolicy } = {}) {
        this._db = db;
        this._checkSecret = checkSecret;
        this.owner = { db: owner.db, uid: owner.uid };
        this.id = ownerId(owner);
    }

    /** Apply the enrollment policy (if configured) to a new PIN/passphrase. */
    _assertSecret(pin) {
        const result = this._checkSecret?.(pin);
        if (result && !result.ok) {
            const error = new KeyringError("weak_secret", result.errors.join(", "));
            error.errors = result.errors;
            throw error;
        }
    }

    async _record() {
        return transact(this._db, [OWNERS], "readonly", (tx) =>
            request(tx.objectStore(OWNERS).get(this.id))
        );
    }

    async _update(mutate) {
        return transact(this._db, [OWNERS], "readwrite", async (tx) => {
            const store = tx.objectStore(OWNERS);
            const record = await request(store.get(this.id));
            const next = mutate(record);
            if (next === null) {
                store.delete(this.id);
            } else if (next) {
                store.put(next, this.id);
            }
            return next;
        });
    }

    async status() {
        const record = await this._record();
        return {
            provisioned: !!record,
            pin: !!record?.wraps.pin,
            prf: !!record?.wraps.prf,
            recovery: !!record?.wraps.recovery,
            recoveryKeyId: record?.wraps.recovery?.keyId ?? null,
            failedAttempts: record?.failedAttempts || 0,
        };
    }

    /**
     * Create the owner's DEK and its PIN and recovery wraps. Returns the DEK
     * as a non-extractable CryptoKey. `recoveryKeyId` is the server's
     * non-secret enrollment id that `recoverySecret` was issued for.
     */
    async provision({ pin, recoverySecret, recoveryKeyId = null }) {
        this._assertSecret(pin);
        return withOwnerLock(this.owner, async () => {
            if (await this._record()) {
                throw new KeyringError("already_provisioned");
            }
            const raw = randomBytes(32);
            const wraps = {
                pin: await this._wrapPin(raw, pin),
                recovery: await this._wrapRecovery(raw, recoverySecret, recoveryKeyId),
            };
            await this._update(() => ({
                schema: KEYRING_SCHEMA_VERSION,
                owner: this.owner,
                wraps,
                failedAttempts: 0,
                createdAt: Date.now(),
            }));
            return importDek(raw);
        });
    }

    async _wrapPin(raw, pin) {
        const salt = randomBytes(16);
        const kek = await pinKek(pin, salt, PIN_PBKDF2_ITERATIONS);
        const inner = await seal(kek, raw, aad(this.owner, "pin"));
        const device = await deviceKey(this._db);
        const outer = await seal(device, inner.ciphertext, aad(this.owner, "device"));
        return { salt, iterations: PIN_PBKDF2_ITERATIONS, innerIv: inner.iv, ...outer };
    }

    async _wrapRecovery(raw, recoverySecret, keyId = null) {
        const salt = randomBytes(16);
        const kek = await hkdfKek(
            recoverySecretBytes(recoverySecret),
            salt,
            `${AAD_PREFIX}:recovery`
        );
        return { salt, keyId, ...(await seal(kek, raw, aad(this.owner, "recovery"))) };
    }

    async _wrapPrf(raw, prfOutput, credentialId, prfSalt) {
        const salt = randomBytes(16);
        const kek = await hkdfKek(new Uint8Array(prfOutput), salt, `${AAD_PREFIX}:prf`);
        return {
            salt,
            credentialId: new Uint8Array(credentialId),
            prfSalt: new Uint8Array(prfSalt),
            ...(await seal(kek, raw, aad(this.owner, "prf"))),
        };
    }

    /** Unlock with the local PIN. Too many failures erase the local unlock. */
    async unlockWithPin(pin) {
        return withOwnerLock(this.owner, async () => importDek(await this._openPinWrap(pin)));
    }

    /**
     * Verify the PIN and return the raw DEK (caller zeroes it). Must run under
     * the owner lock. The attempt is counted durably *before* the PIN is
     * checked, so closing the tab mid-attempt can't skip the count; a correct
     * PIN resets it.
     *
     * The counter only limits guesses made through this method. Code running
     * in the origin (devtools, XSS, an extension) or a copy of the storage can
     * guess without it.
     */
    async _openPinWrap(pin) {
        const record = await this._record();
        const wrap = record?.wraps.pin;
        if (!wrap) {
            throw new KeyringError("no_local_unlock");
        }
        const counted = await this._update((r) => ({
            ...r,
            failedAttempts: (r.failedAttempts || 0) + 1,
        }));
        let raw;
        try {
            const device = await deviceKey(this._db);
            const inner = await open(device, wrap, aad(this.owner, "device"));
            const kek = await pinKek(pin, wrap.salt, wrap.iterations);
            raw = await open(kek, { iv: wrap.innerIv, ciphertext: inner }, aad(this.owner, "pin"));
        } catch (error) {
            if (!(error instanceof KeyringError)) {
                throw error;
            }
            if (counted.failedAttempts >= MAX_PIN_ATTEMPTS) {
                await this._update((r) => {
                    const { pin, prf, ...wraps } = r.wraps;
                    return { ...r, wraps };
                });
                throw new KeyringError("local_unlock_erased");
            }
            throw new KeyringError("wrong_pin");
        }
        await this._update((r) => r && { ...r, failedAttempts: 0 });
        return raw;
    }

    async unlockWithPrf(prfOutput) {
        const wrap = (await this._record())?.wraps.prf;
        if (!wrap) {
            throw new KeyringError("no_prf_unlock");
        }
        const kek = await hkdfKek(new Uint8Array(prfOutput), wrap.salt, `${AAD_PREFIX}:prf`);
        return importDek(await open(kek, wrap, aad(this.owner, "prf")));
    }

    /** Same-user recovery with the server-issued secret (online, authenticated). */
    async recover(recoverySecret) {
        const wrap = (await this._record())?.wraps.recovery;
        if (!wrap) {
            throw new KeyringError("no_recovery");
        }
        const kek = await hkdfKek(
            recoverySecretBytes(recoverySecret),
            wrap.salt,
            `${AAD_PREFIX}:recovery`
        );
        return importDek(await open(kek, wrap, aad(this.owner, "recovery")));
    }

    /**
     * Re-establish the local unlock after recovery or change the PIN. Needs the
     * raw DEK, so it re-derives it through the recovery secret rather than
     * relying on an extractable in-memory key.
     */
    async resetPin({ recoverySecret, pin }) {
        this._assertSecret(pin);
        return withOwnerLock(this.owner, async () => {
            const record = await this._record();
            if (!record?.wraps.recovery) {
                throw new KeyringError("no_recovery");
            }
            const kek = await hkdfKek(
                recoverySecretBytes(recoverySecret),
                record.wraps.recovery.salt,
                `${AAD_PREFIX}:recovery`
            );
            const raw = await open(kek, record.wraps.recovery, aad(this.owner, "recovery"));
            const pinWrap = await this._wrapPin(raw, pin);
            raw.fill(0);
            await this._update((r) => ({
                ...r,
                wraps: { ...r.wraps, pin: pinWrap },
                failedAttempts: 0,
            }));
        });
    }

    /** Add a passkey PRF unlock; needs the recovery secret to reach the raw DEK. */
    async addPrfUnlock({ recoverySecret, prfOutput, credentialId, prfSalt }) {
        return withOwnerLock(this.owner, async () => {
            const record = await this._record();
            if (!record?.wraps.recovery) {
                throw new KeyringError("no_recovery");
            }
            const kek = await hkdfKek(
                recoverySecretBytes(recoverySecret),
                record.wraps.recovery.salt,
                `${AAD_PREFIX}:recovery`
            );
            const raw = await open(kek, record.wraps.recovery, aad(this.owner, "recovery"));
            const prfWrap = await this._wrapPrf(raw, prfOutput, credentialId, prfSalt);
            raw.fill(0);
            await this._update((r) => ({ ...r, wraps: { ...r.wraps, prf: prfWrap } }));
        });
    }

    /**
     * Replace the recovery wrap using the local PIN: after the server's
     * recovery secret changed (database secret rotation) or the device enrolled
     * again under a new keyId. Without the PIN (e.g. after logout) the old
     * recovery wrap can't be re-keyed and its pending work is unrecoverable.
     */
    async rewrapRecovery({ pin, recoverySecret, recoveryKeyId = null }) {
        return withOwnerLock(this.owner, async () => {
            const raw = await this._openPinWrap(pin);
            let recovery;
            try {
                recovery = await this._wrapRecovery(raw, recoverySecret, recoveryKeyId);
            } finally {
                raw.fill(0);
            }
            await this._update((r) => ({ ...r, wraps: { ...r.wraps, recovery } }));
        });
    }

    async prfParameters() {
        const wrap = (await this._record())?.wraps.prf;
        return wrap && { credentialId: wrap.credentialId, prfSalt: wrap.prfSalt };
    }

    /**
     * Logout: drop the local unlock wraps, keep the recovery wrap (and the
     * encrypted pending work it protects), and tell other tabs to lock.
     */
    async logout() {
        await withOwnerLock(this.owner, () =>
            this._update((r) => {
                if (!r) {
                    return undefined;
                }
                const { pin, prf, ...wraps } = r.wraps;
                return { ...r, wraps, failedAttempts: 0 };
            })
        );
        broadcastLock(this.owner);
    }

    /** Forget the owner entirely (e.g. after its pending work has synced). */
    async destroy() {
        await withOwnerLock(this.owner, () => this._update(() => null));
        broadcastLock(this.owner);
    }
}

/**
 * @param {{db: string, uid: number}} owner
 * @param {object} [options]
 * @param {((secret: string) => {ok: boolean, errors: string[]})|null} [options.checkSecret]
 *   enrollment policy applied by provision() and resetPin(); the Standard
 *   policy by default. Pass the configured one with the owner's identifiers,
 *   e.g. `(s) => checkUnlockSecret(s, policy, { login, name, db })`.
 */
export async function openKeyring(owner, { dbName, schemaVersion, migrations, checkSecret } = {}) {
    const db = await openDatabase(dbName, schemaVersion, migrations);
    return new OfflineKeyring(db, owner, { checkSecret });
}

// -----------------------------------------------------------------------------
// Data encryption with an unlocked DEK
// -----------------------------------------------------------------------------

// Used by the WO-1 harness and the keyring tests. Production offline data goes
// through ProtectedStore, which binds each record to its table and id.

export async function encryptWithDek(dek, owner, purpose, value) {
    return seal(dek, encoder.encode(JSON.stringify(value)), aad(owner, `data:${purpose}`));
}

export async function decryptWithDek(dek, owner, purpose, sealed) {
    const plaintext = await open(dek, sealed, aad(owner, `data:${purpose}`));
    return JSON.parse(new TextDecoder().decode(plaintext));
}

// -----------------------------------------------------------------------------
// Cross-tab lock
// -----------------------------------------------------------------------------

function broadcastLock(owner) {
    if (typeof BroadcastChannel === "undefined") {
        return;
    }
    const channel = new BroadcastChannel(LOCK_CHANNEL);
    channel.postMessage({ type: "lock", owner: ownerId(owner) });
    channel.close();
}

/**
 * Call `onLock` when any tab logs this owner out. Returns an unsubscribe
 * function. Tabs must drop their in-memory DEK and visible data on lock.
 */
export function listenForLock(owner, onLock) {
    if (typeof BroadcastChannel === "undefined") {
        return () => {};
    }
    const id = ownerId(owner);
    const channel = new BroadcastChannel(LOCK_CHANNEL);
    channel.onmessage = (event) => {
        if (event.data?.type === "lock" && event.data.owner === id) {
            onLock();
        }
    };
    return () => channel.close();
}
