import { afterEach, describe, expect, test } from "@odoo/hoot";
import {
    LocalSaveError,
    ProtectedStore,
    StoreLockedError,
} from "@web/core/offline/protected_store";
import {
    IDBQuotaExceededError,
    _OriginalIndexedDB as RealIndexedDB,
} from "@web/core/utils/indexed_db";

describe.current.tags("headless");

const ALICE = { db: "crm-test", uid: 7 };
const BOB = { db: "crm-test", uid: 8 };
const TABLES = { snapshots: "replaceable", commands: "durable" };
const HEX_KEY = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

/** Real WebCrypto from an unpatched iframe (hoot stubs window.crypto). */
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

const realDbNames = new Set();
let counter = 0;
function realStore(owner, { name, schemaVersion = 1, migrations } = {}) {
    name ||= `test-protected-store-${Date.now()}-${counter++}`;
    realDbNames.add(name);
    return new ProtectedStore({
        name,
        owner,
        schemaVersion,
        migrations,
        tables: TABLES,
        IndexedDBClass: RealIndexedDB,
    });
}

afterEach(() => {
    for (const name of realDbNames) {
        indexedDB.deleteDatabase(name);
    }
    realDbNames.clear();
});

async function newDataKey() {
    return crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
        "encrypt",
        "decrypt",
    ]);
}

test("values are encrypted at rest and bound to owner, table and id", async () => {
    const restore = useRealCrypto();
    try {
        const store = realStore(ALICE);
        store.unlock(await newDataKey());
        await store.put("commands", "c1", { lead: 101, note: "met the buyer" });
        const sealed = await store._idb.read("commands", '["crm-test",7]/c1');
        expect(Object.keys(sealed).sort()).toEqual(["ciphertext", "iv"]);
        const bytes = new TextDecoder().decode(sealed.ciphertext);
        expect(bytes.includes("met the buyer")).toBe(false);
        expect(await store.get("commands", "c1")).toEqual({ lead: 101, note: "met the buyer" });

        // The same ciphertext stored under another id (or table) does not decrypt.
        await store._idb.write("commands", '["crm-test",7]/c2', sealed);
        let error;
        try {
            await store.get("commands", "c2");
        } catch (e) {
            error = e; // a DOMException from the iframe realm
        }
        expect(error?.name).toBe("OperationError");
    } finally {
        restore();
    }
});

test("another owner on the device lists and reads none of the records", async () => {
    const restore = useRealCrypto();
    try {
        const alice = realStore(ALICE);
        const name = [...realDbNames][0];
        alice.unlock(await newDataKey());
        await alice.put("snapshots", "pipeline", { leads: [101, 102] });
        await alice.put("commands", "c1", { lead: 101 });
        const bob = realStore(BOB, { name });
        bob.unlock(await newDataKey());
        expect(await bob.list("snapshots")).toEqual([]);
        expect(await bob.list("commands")).toEqual([]);
        expect(await bob.get("commands", "c1")).toBe(undefined);
        expect((await alice.list("commands")).map((r) => r.id)).toEqual(["c1"]);
    } finally {
        restore();
    }
});

test("a locked store refuses reads and writes", async () => {
    const store = new ProtectedStore({
        name: "locked",
        owner: ALICE,
        schemaVersion: 1,
        tables: TABLES,
    });
    expect(store.locked).toBe(true);
    await expect(store.put("commands", "c1", {})).rejects.toThrow(StoreLockedError);
    await expect(store.list("commands")).rejects.toThrow(StoreLockedError);
    store.unlock(HEX_KEY);
    await store.put("commands", "c1", { lead: 1 });
    store.lock();
    await expect(store.get("commands", "c1")).rejects.toThrow(StoreLockedError);
});

test("logout clears only this owner's replaceable tables", async () => {
    const alice = new ProtectedStore({
        name: "logout",
        owner: ALICE,
        schemaVersion: 1,
        tables: TABLES,
    });
    const bob = new ProtectedStore({
        name: "logout",
        owner: BOB,
        schemaVersion: 1,
        tables: TABLES,
    });
    alice.unlock(HEX_KEY);
    bob.unlock(HEX_KEY);
    await alice.put("snapshots", "pipeline", { leads: [1] });
    await alice.put("commands", "c1", { lead: 1 });
    await bob.put("snapshots", "pipeline", { leads: [2] });
    alice.lock();
    await alice.clearReplaceable(); // works while locked
    alice.unlock(HEX_KEY);
    expect(await alice.list("snapshots")).toEqual([]);
    expect(await alice.list("commands")).toEqual([{ id: "c1", value: { lead: 1 } }]);
    expect(await bob.list("snapshots")).toEqual([{ id: "pipeline", value: { leads: [2] } }]);
    await alice.destroy();
    expect(await alice.list("commands")).toEqual([]);
});

test("a write that does not reach storage rejects with LocalSaveError", async () => {
    class FullIndexedDB {
        async write() {
            throw new IDBQuotaExceededError();
        }
    }
    const store = new ProtectedStore({
        name: "full",
        owner: ALICE,
        schemaVersion: 1,
        tables: TABLES,
        IndexedDBClass: FullIndexedDB,
    });
    store.unlock(HEX_KEY);
    let error;
    try {
        await store.put("commands", "c1", { lead: 1 });
    } catch (e) {
        error = e;
    }
    expect(error).toBeInstanceOf(LocalSaveError);
    expect(error.quotaExceeded).toBe(true);
});

test("a schema upgrade runs migrations once and keeps existing data", async () => {
    const restore = useRealCrypto();
    try {
        const key = await newDataKey();
        const v1 = realStore(ALICE);
        const name = [...realDbNames][0];
        v1.unlock(key);
        await v1.put("commands", "c1", { lead: 101 });

        const runs = [];
        const migrations = {
            2: async (helpers) => {
                runs.push(2);
                const entries = await helpers.getAllEntries("commands");
                runs.push(entries.length);
            },
        };
        const v2 = realStore(ALICE, { name, schemaVersion: 2, migrations });
        v2.unlock(key);
        expect(await v2.get("commands", "c1")).toEqual({ lead: 101 });
        const again = realStore(ALICE, { name, schemaVersion: 2, migrations });
        again.unlock(key);
        expect(await again.list("commands")).toEqual([{ id: "c1", value: { lead: 101 } }]);
        expect(runs).toEqual([2, 1]);
    } finally {
        restore();
    }
});

test("caches without options keep the delete-on-version-change behaviour", async () => {
    const name = `test-cache-semantics-${Date.now()}`;
    realDbNames.add(name);
    const first = new RealIndexedDB(name, "registry-a");
    await first.write("rpc", "k", "cached");
    const second = new RealIndexedDB(name, "registry-b");
    expect(await second.read("rpc", "k")).toBe(undefined);
});
