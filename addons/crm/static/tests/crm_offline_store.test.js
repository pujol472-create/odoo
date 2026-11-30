import { afterEach, describe, expect, test } from "@odoo/hoot";
import { CrmOfflineStore } from "@crm/offline/crm_offline_store";
import { openKeyring } from "@web/core/offline/offline_keyring";
import { LocalSaveError, StoreLockedError } from "@web/core/offline/protected_store";
import { _OriginalIndexedDB as RealIndexedDB, IndexedDB } from "@web/core/utils/indexed_db";

describe.current.tags("headless");

const ALICE = { db: "crm-test", uid: 7 };
const BOB = { db: "crm-test", uid: 8 };
const HEX_KEY = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const EDIT = {
    operation: "lead_write",
    target: { model: "crm.lead", id: 101 },
    payload: { priority: "2" },
};

const stores = [];
function openStore(params) {
    const store = new CrmOfflineStore({
        name: "crm_offline_test",
        enrollmentKeyId: "k1",
        ...params,
    });
    stores.push(store);
    return store;
}

const realDbNames = new Set();
afterEach(() => {
    stores.splice(0).forEach((store) => store.dispose());
    for (const name of realDbNames) {
        indexedDB.deleteDatabase(name);
    }
    realDbNames.clear();
});

test("commands get contiguous sequences that survive reopening the store", async () => {
    const store = openStore({ owner: ALICE, enrollmentKeyId: "k1" });
    store.unlock(HEX_KEY);
    const first = await store.addCommand(EDIT);
    const second = await store.addCommand({ ...EDIT, payload: { priority: "3" } });
    expect([first.sequence, second.sequence]).toEqual([1, 2]);
    expect(first.enrollment_key_id).toBe("k1");
    expect(first.owner).toEqual(ALICE);
    expect(first.status).toBe("pending");

    const reopened = openStore({ owner: ALICE, enrollmentKeyId: "k1" });
    reopened.unlock(HEX_KEY);
    const third = await reopened.addCommand(EDIT);
    expect(third.sequence).toBe(3);
    expect((await reopened.listCommands()).map((c) => c.sequence)).toEqual([1, 2, 3]);
});

test("concurrent adds from two tabs never share a sequence", async () => {
    const tab1 = openStore({ owner: ALICE });
    const tab2 = openStore({ owner: ALICE });
    tab1.unlock(HEX_KEY);
    tab2.unlock(HEX_KEY);
    const added = await Promise.all([
        tab1.addCommand(EDIT),
        tab2.addCommand(EDIT),
        tab1.addCommand(EDIT),
        tab2.addCommand(EDIT),
    ]);
    expect(added.map((c) => c.sequence).sort()).toEqual([1, 2, 3, 4]);
    expect((await tab1.listCommands()).length).toBe(4);
});

test("logout clears snapshots and keeps commands sealed; other owners see nothing", async () => {
    const alice = openStore({ owner: ALICE });
    alice.unlock(HEX_KEY);
    await alice.saveSnapshot("pipeline", { leads: [101, 102] });
    await alice.addCommand(EDIT);
    await alice.logout();
    expect(alice.locked).toBe(true);

    const bob = openStore({ owner: BOB });
    bob.unlock(HEX_KEY);
    expect(await bob.listCommands()).toEqual([]);
    expect(await bob.readSnapshot("pipeline")).toBe(undefined);

    alice.unlock(HEX_KEY); // same user, after recovery
    expect(await alice.readSnapshot("pipeline")).toBe(undefined);
    expect((await alice.listCommands()).map((c) => c.payload)).toEqual([{ priority: "2" }]);
});

test("identity and payload are frozen; status changes and discard are kept", async () => {
    const store = openStore({ owner: ALICE });
    store.unlock(HEX_KEY);
    const command = await store.addCommand(EDIT);
    await expect(
        store.updateCommand(command.command_id, { payload: { priority: "0" } })
    ).rejects.toThrow(/cannot change: payload/);
    for (const field of ["enrollment_key_id", "companies", "dependencies", "created_at"]) {
        await expect(store.updateCommand(command.command_id, { [field]: null })).rejects.toThrow(
            /cannot change/
        );
    }
    await store.updateCommand(command.command_id, { status: "conflict", error: "stage changed" });
    await store.discardCommand(command.command_id);
    const [stored] = await store.listCommands();
    expect([stored.status, stored.error, stored.payload]).toEqual([
        "discarded",
        "stage changed",
        { priority: "2" },
    ]);
    await store.removeCommand(command.command_id);
    expect(await store.listCommands()).toEqual([]);
});

test("a save that fails consumes no sequence", async () => {
    let failNext = false;
    class FlakyIndexedDB extends IndexedDB {
        async write(...args) {
            if (failNext) {
                failNext = false;
                throw new DOMException("disk full", "QuotaExceededError");
            }
            return super.write(...args);
        }
    }
    const store = openStore({ owner: ALICE, IndexedDBClass: FlakyIndexedDB });
    store.unlock(HEX_KEY);
    await store.addCommand(EDIT);
    failNext = true;
    let error;
    try {
        await store.addCommand(EDIT);
    } catch (e) {
        error = e;
    }
    expect(error).toBeInstanceOf(LocalSaveError);
    expect(error.quotaExceeded).toBe(true);
    const next = await store.addCommand(EDIT);
    expect(next.sequence).toBe(2);
    expect((await store.listCommands()).map((c) => c.sequence)).toEqual([1, 2]);
});

test("sequences are per enrollment, and destroy() never restarts an active one", async () => {
    const k1 = openStore({ owner: ALICE, enrollmentKeyId: "k1" });
    k1.unlock(HEX_KEY);
    await k1.addCommand(EDIT);
    await k1.addCommand(EDIT);

    // A new enrollment is a new server queue: it starts at 1.
    const k2 = openStore({ owner: ALICE, enrollmentKeyId: "k2" });
    k2.unlock(HEX_KEY);
    const first = await k2.addCommand(EDIT);
    expect([first.sequence, first.enrollment_key_id]).toEqual([1, "k2"]);

    // Access revoked: the data goes, the counters stay.
    await k1.destroy();
    expect(k1.locked).toBe(true);
    k1.unlock(HEX_KEY);
    expect(await k1.listCommands()).toEqual([]);
    expect((await k1.addCommand(EDIT)).sequence).toBe(3);
    // destroy() ended the owner's session everywhere, including this "tab"
    await expect(k2.addCommand(EDIT)).rejects.toThrow(StoreLockedError);
    k2.unlock(HEX_KEY);
    expect((await k2.addCommand(EDIT)).sequence).toBe(2);
    // counters can't be edited or removed through the command API
    await expect(k2.updateCommand("__queue__/k2", { lastSequence: 0 })).rejects.toThrow(
        /Not an offline command/
    );
    await expect(k2.removeCommand("__queue__/k2")).rejects.toThrow(/Not an offline command/);
});

test("a command needs an enrollment; a failed add is always a LocalSaveError or locked", async () => {
    const none = openStore({ owner: ALICE, enrollmentKeyId: null });
    none.unlock(HEX_KEY);
    await expect(none.addCommand(EDIT)).rejects.toThrow(LocalSaveError);
    const locked = openStore({ owner: ALICE });
    await expect(locked.addCommand(EDIT)).rejects.toThrow(StoreLockedError);
    await expect(locked.saveSnapshot("pipeline", {})).rejects.toThrow(StoreLockedError);
});

test("a schema upgrade keeps pending commands", async () => {
    const v1 = openStore({ owner: ALICE });
    v1.unlock(HEX_KEY);
    await v1.addCommand(EDIT);
    const ran = [];
    const v2 = openStore({
        owner: ALICE,
        schemaVersion: 2,
        migrations: { 2: async () => ran.push(2) },
    });
    v2.unlock(HEX_KEY);
    expect((await v2.listCommands()).map((c) => c.sequence)).toEqual([1]);
    expect(ran).toEqual([2]);
});

test("pending work survives logout and is recovered with the same user's key only", async () => {
    // Real WebCrypto and IndexedDB: hoot stubs window.crypto, so use an iframe's.
    const frame = document.createElement("iframe");
    frame.style.display = "none";
    document.body.append(frame);
    const descriptor = Object.getOwnPropertyDescriptor(window, "crypto");
    Object.defineProperty(window, "crypto", {
        value: frame.contentWindow.crypto,
        configurable: true,
        writable: true,
    });
    const keyringDb = `test-crm-keyring-${Date.now()}`;
    const storeDb = `test-crm-store-${Date.now()}`;
    realDbNames.add(keyringDb).add(storeDb);
    try {
        const secret = [...crypto.getRandomValues(new Uint8Array(32))]
            .map((b) => b.toString(16).padStart(2, "0"))
            .join("");
        const ring = await openKeyring(ALICE, { dbName: keyringDb });
        const dek = await ring.provision({ pin: "482913", recoverySecret: secret });
        const store = openStore({ owner: ALICE, name: storeDb, IndexedDBClass: RealIndexedDB });
        store.unlock(dek);
        await store.saveSnapshot("pipeline", { leads: [101] });
        await store.addCommand(EDIT);

        await ring.logout();
        await store.logout();

        const otherKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
            "encrypt",
            "decrypt",
        ]);
        const intruder = openStore({ owner: ALICE, name: storeDb, IndexedDBClass: RealIndexedDB });
        intruder.unlock(otherKey);
        let error;
        try {
            await intruder.listCommands();
        } catch (e) {
            error = e; // a DOMException from the iframe realm
        }
        expect(error?.name).toBe("OperationError");

        const recovered = openStore({ owner: ALICE, name: storeDb, IndexedDBClass: RealIndexedDB });
        recovered.unlock(await ring.recover(secret));
        expect((await recovered.listCommands()).map((c) => c.payload)).toEqual([{ priority: "2" }]);
        expect(await recovered.readSnapshot("pipeline")).toBe(undefined);
    } finally {
        Object.defineProperty(window, "crypto", descriptor);
        frame.remove();
    }
});

test("logout racing snapshot saves leaves no snapshot behind", async () => {
    const store = openStore({ owner: ALICE });
    store.unlock(HEX_KEY);
    await store.saveSnapshot("pipeline", { leads: [101] });
    const inFlight = store.saveSnapshot("lead/101", { name: "started before logout" });
    const loggingOut = store.logout();
    const during = store.saveSnapshot("lead/102", { name: "started during logout" });
    await Promise.allSettled([inFlight, during]);
    await loggingOut;
    await store.unlock(HEX_KEY); // same user, after recovery
    for (const key of ["pipeline", "lead/101", "lead/102"]) {
        expect(await store.readSnapshot(key)).toBe(undefined);
    }
});

test("a counter sealed under a replaced data key rejects with LocalSaveError", async () => {
    const frame = document.createElement("iframe");
    frame.style.display = "none";
    document.body.append(frame);
    const descriptor = Object.getOwnPropertyDescriptor(window, "crypto");
    Object.defineProperty(window, "crypto", {
        value: frame.contentWindow.crypto,
        configurable: true,
        writable: true,
    });
    const storeDb = `test-crm-stale-${Date.now()}`;
    realDbNames.add(storeDb);
    try {
        const newKey = () =>
            crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
                "encrypt",
                "decrypt",
            ]);
        const store = openStore({ owner: ALICE, name: storeDb, IndexedDBClass: RealIndexedDB });
        store.unlock(await newKey());
        await store.addCommand(EDIT);
        store.unlock(await newKey()); // keyring replaced, same enrollment
        let error;
        try {
            await store.addCommand(EDIT);
        } catch (e) {
            error = e;
        }
        expect(error).toBeInstanceOf(LocalSaveError);
        expect(error.cause?.name).toBe("OperationError");
    } finally {
        Object.defineProperty(window, "crypto", descriptor);
        frame.remove();
    }
});

test("a logout broadcast from another tab locks only that owner's store", async () => {
    const alice = openStore({ owner: ALICE });
    const bob = openStore({ owner: BOB });
    alice.unlock(HEX_KEY);
    bob.unlock(HEX_KEY);
    const delivered = new Promise((resolve) => {
        const channel = new BroadcastChannel("odoo-offline-keyring");
        channel.onmessage = () => {
            channel.close();
            resolve();
        };
    });
    const otherTab = new BroadcastChannel("odoo-offline-keyring");
    otherTab.postMessage({ type: "lock", owner: JSON.stringify([ALICE.db, ALICE.uid]) });
    otherTab.close();
    await delivered;
    expect(alice.locked).toBe(true);
    expect(bob.locked).toBe(false);
});
