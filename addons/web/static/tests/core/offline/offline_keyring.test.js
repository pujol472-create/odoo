import { afterEach, beforeEach, describe, expect, test } from "@odoo/hoot";
import {
    KeyringError,
    MAX_PIN_ATTEMPTS,
    decryptWithDek,
    encryptWithDek,
    openKeyring,
} from "@web/core/offline/offline_keyring";
import {
    UNLOCK_POLICY_DEFAULTS,
    UNLOCK_POLICY_HIGH,
    checkUnlockSecret,
} from "@web/core/offline/offline_unlock_policy";

describe.current.tags("headless");

const PIN = "482913";
const ALICE = { db: "crm-test", uid: 7 };
const BOB = { db: "crm-test", uid: 8 };

/**
 * Hoot replaces window.crypto with a stub that has no key derivation. The
 * keyring needs real WebCrypto, taken from an unpatched same-origin iframe.
 */
function useRealCrypto() {
    const frame = document.createElement("iframe");
    frame.style.display = "none";
    document.body.append(frame);
    const descriptor = Object.getOwnPropertyDescriptor(window, "crypto");
    Object.defineProperty(window, "crypto", {
        value: frame.contentWindow.crypto,
        configurable: true,
        writable: true,
    });
    return () => {
        Object.defineProperty(window, "crypto", descriptor);
        frame.remove();
    };
}

function randomSecret() {
    return [...crypto.getRandomValues(new Uint8Array(32))]
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
}

async function errorCode(promise) {
    try {
        await promise;
        return "no_error";
    } catch (error) {
        return error.code || error.name;
    }
}

let restoreCrypto;
let dbNames;
let counter = 0;

function newKeyring(owner, options = {}) {
    const dbName = options.dbName || `test-offline-keyring-${Date.now()}-${counter++}`;
    dbNames.add(dbName);
    return openKeyring(owner, { ...options, dbName });
}

beforeEach(() => {
    restoreCrypto = useRealCrypto();
    dbNames = new Set();
});

afterEach(() => {
    for (const name of dbNames) {
        indexedDB.deleteDatabase(name);
    }
    restoreCrypto();
});

test("provision returns a non-extractable data key that unlocks with the PIN", async () => {
    const ring = await newKeyring(ALICE);
    const dek = await ring.provision({
        pin: PIN,
        recoverySecret: randomSecret(),
        recoveryKeyId: "k1",
    });
    expect(dek.extractable).toBe(false);
    const sealed = await encryptWithDek(dek, ALICE, "pending", { lead: 101 });
    const unlocked = await ring.unlockWithPin(PIN);
    expect(await decryptWithDek(unlocked, ALICE, "pending", sealed)).toEqual({ lead: 101 });
    expect(await ring.status()).toEqual({
        provisioned: true,
        pin: true,
        prf: false,
        recovery: true,
        recoveryKeyId: "k1",
        failedAttempts: 0,
    });
});

test("a wrong PIN is counted before it is checked; a correct PIN resets the count", async () => {
    const ring = await newKeyring(ALICE);
    await ring.provision({ pin: PIN, recoverySecret: randomSecret() });
    const observer = await newKeyring(ALICE, { dbName: [...dbNames][0] });
    let settled = false;
    const attempt = errorCode(ring.unlockWithPin("905372")).finally(() => (settled = true));
    const seenWhilePending = new Set();
    while (!settled) {
        const { failedAttempts } = await observer.status();
        if (!settled) {
            seenWhilePending.add(failedAttempts);
        }
    }
    expect(await attempt).toBe("wrong_pin");
    expect(seenWhilePending.has(1)).toBe(true);
    await ring.unlockWithPin(PIN);
    expect((await ring.status()).failedAttempts).toBe(0);
});

test("data sealed for one owner cannot be opened as another owner", async () => {
    const ring = await newKeyring(ALICE);
    const dek = await ring.provision({ pin: PIN, recoverySecret: randomSecret() });
    const sealed = await encryptWithDek(dek, ALICE, "pending", { lead: 101 });
    expect(await errorCode(decryptWithDek(dek, BOB, "pending", sealed))).toBe("unwrap_failed");
});

test("logout removes local unlock; only the same user's recovery reopens data", async () => {
    const aliceSecret = randomSecret();
    const ring = await newKeyring(ALICE);
    const dek = await ring.provision({ pin: PIN, recoverySecret: aliceSecret });
    const sealed = await encryptWithDek(dek, ALICE, "pending", { lead: 101 });
    await ring.logout();
    const status = await ring.status();
    expect([status.pin, status.prf, status.recovery]).toEqual([false, false, true]);
    expect(await errorCode(ring.unlockWithPin(PIN))).toBe("no_local_unlock");
    expect(await errorCode(ring.recover(randomSecret()))).toBe("unwrap_failed");
    const recovered = await ring.recover(aliceSecret);
    expect(await decryptWithDek(recovered, ALICE, "pending", sealed)).toEqual({ lead: 101 });
    await ring.resetPin({ recoverySecret: aliceSecret, pin: "730551" });
    expect((await ring.unlockWithPin("730551")).extractable).toBe(false);
});

test(`${MAX_PIN_ATTEMPTS} wrong PINs erase local unlock but keep recovery`, async () => {
    const secret = randomSecret();
    const ring = await newKeyring(ALICE);
    await ring.provision({ pin: PIN, recoverySecret: secret });
    let last;
    for (let i = 0; i < MAX_PIN_ATTEMPTS; i++) {
        last = await errorCode(ring.unlockWithPin(`90537${i}`));
    }
    expect(last).toBe("local_unlock_erased");
    expect(await errorCode(ring.unlockWithPin(PIN))).toBe("no_local_unlock");
    expect((await ring.recover(secret)).extractable).toBe(false);
});

test("the enrollment policy is enforced by provision and resetPin", async () => {
    const secret = randomSecret();
    const checkSecret = (pin) => checkUnlockSecret(pin, UNLOCK_POLICY_DEFAULTS, { db: ALICE.db });
    const ring = await newKeyring(ALICE, { checkSecret });
    let error;
    try {
        await ring.provision({ pin: "123456", recoverySecret: secret });
    } catch (e) {
        error = e;
    }
    expect(error).toBeInstanceOf(KeyringError);
    expect(error.errors).toEqual(["sequence"]);
    await ring.provision({ pin: PIN, recoverySecret: secret });
    expect(await errorCode(ring.resetPin({ recoverySecret: secret, pin: "111111" }))).toBe(
        "weak_secret"
    );
});

test("the Standard policy applies by default; recovery secrets must be full length", async () => {
    const ring = await newKeyring(ALICE);
    expect(await errorCode(ring.provision({ pin: "123456", recoverySecret: randomSecret() }))).toBe(
        "weak_secret"
    );
    expect(await errorCode(ring.provision({ pin: PIN, recoverySecret: "" }))).toBe(
        "invalid_secret"
    );
    expect(await errorCode(ring.provision({ pin: PIN, recoverySecret: "00ff" }))).toBe(
        "invalid_secret"
    );
    const optedOut = await newKeyring(BOB, { checkSecret: null });
    expect(await errorCode(optedOut.provision({ pin: "1", recoverySecret: randomSecret() }))).toBe(
        "no_error"
    );
});

test("rewrapRecovery re-keys recovery after the server secret changes", async () => {
    const before = randomSecret();
    const after = randomSecret();
    const ring = await newKeyring(ALICE);
    const dek = await ring.provision({ pin: PIN, recoverySecret: before, recoveryKeyId: "k1" });
    const sealed = await encryptWithDek(dek, ALICE, "pending", { lead: 301 });
    expect(await errorCode(ring.recover(after))).toBe("unwrap_failed");
    await ring.rewrapRecovery({ pin: PIN, recoverySecret: after, recoveryKeyId: "k2" });
    expect((await ring.status()).recoveryKeyId).toBe("k2");
    expect(await decryptWithDek(await ring.recover(after), ALICE, "pending", sealed)).toEqual({
        lead: 301,
    });
});

test("a keyring schema upgrade keeps keys and wraps", async () => {
    const v1 = await newKeyring(ALICE);
    await v1.provision({ pin: PIN, recoverySecret: randomSecret() });
    const v2 = await newKeyring(ALICE, {
        dbName: [...dbNames][0],
        schemaVersion: 2,
        migrations: { 2: (db) => db.createObjectStore("extra") },
    });
    expect((await v2.unlockWithPin(PIN)).extractable).toBe(false);
});

test("unlock secret policy: standard and high", () => {
    const errors = (secret, policy = UNLOCK_POLICY_DEFAULTS, context) =>
        checkUnlockSecret(secret, policy, context).errors;
    expect(errors("482913")).toEqual([]);
    expect(errors("harbor lantern")).toEqual([]);
    expect(errors("48291")).toEqual(["too_short"]);
    expect(errors("111111")).toEqual(["repeated"]);
    expect(errors("654321")).toEqual(["sequence"]);
    expect(errors("123321")).toEqual(["mirrored", "common"]);
    expect(errors("147258")).toEqual(["common"]);
    expect(errors("Password1!")).toEqual(["common"]);
    expect(errors("jsmith2024", UNLOCK_POLICY_DEFAULTS, { login: "jsmith@example.com" })).toEqual([
        "personal_info",
    ]);
    const owner = { login: "jdoe@example.com", name: "Jane Doe", db: "prod" };
    expect(errors("welcome home company", UNLOCK_POLICY_DEFAULTS, owner)).toEqual([]);
    expect(errors("my product roadmap", UNLOCK_POLICY_DEFAULTS, owner)).toEqual([]);
    expect(errors("jane1990 rocks hard", UNLOCK_POLICY_DEFAULTS, owner)).toEqual(["personal_info"]);
    expect(errors("prod database 2025", UNLOCK_POLICY_DEFAULTS, owner)).toEqual(["personal_info"]);
    expect(checkUnlockSecret("251190").warnings).toEqual(["date"]);
    expect(errors("48291375", UNLOCK_POLICY_HIGH)).toEqual(["numeric_pin_not_allowed"]);
    expect(errors("harbor lantern 7", UNLOCK_POLICY_HIGH)).toEqual([]);
});
