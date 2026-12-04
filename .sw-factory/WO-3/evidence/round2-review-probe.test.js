// TEMPORARY review probe for WO-3 Round 2 — not part of the change; delete after the run.
import { afterEach, describe, expect, test } from "@odoo/hoot";
import { CrmOfflineStore } from "@crm/offline/crm_offline_store";
import { _OriginalIndexedDB as RealIndexedDB } from "@web/core/utils/indexed_db";

describe.current.tags("headless");

const ALICE = { db: "crm-test", uid: 7 };
const HEX_KEY = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const EDIT = {
    operation: "lead_write",
    target: { model: "crm.lead", id: 101 },
    payload: { priority: "2" },
};

const stores = [];
const realDbNames = new Set();
function openStore(params) {
    const store = new CrmOfflineStore({ name: "crm_offline_probe", ...params });
    stores.push(store);
    return store;
}
afterEach(() => {
    stores.splice(0).forEach((store) => store.dispose());
    for (const name of realDbNames) {
        indexedDB.deleteDatabase(name);
    }
    realDbNames.clear();
});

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
const newKey = () =>
    crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);

test("PROBE 1a: a snapshot save in flight when logout starts survives logout", async () => {
    const restore = useRealCrypto();
    const name = `probe-race-a-${Date.now()}`;
    realDbNames.add(name);
    try {
        const dek = await newKey();
        const store = openStore({ owner: ALICE, name, IndexedDBClass: RealIndexedDB });
        store.unlock(dek);
        await store.saveSnapshot("pipeline", { leads: [101] });
        const saving = store.saveSnapshot("lead/101", { name: "Visible after logout?" });
        await store.logout();
        const saveOutcome = await saving.then(
            () => "resolved",
            (e) => e.name
        );
        store.unlock(dek); // same user after recovery
        const leftover = await store.readSnapshot("lead/101");
        console.log(`PROBE 1a save=${saveOutcome} leftover=${JSON.stringify(leftover?.data)}`);
        expect(leftover).not.toBe(undefined);
    } finally {
        restore();
    }
});

test("PROBE 1b: a snapshot save issued while logout is clearing is accepted and survives", async () => {
    const restore = useRealCrypto();
    const name = `probe-race-b-${Date.now()}`;
    realDbNames.add(name);
    try {
        const dek = await newKey();
        const store = openStore({ owner: ALICE, name, IndexedDBClass: RealIndexedDB });
        store.unlock(dek);
        await store.saveSnapshot("pipeline", { leads: [101] });
        const loggingOut = store.logout();
        const saving = store.saveSnapshot("lead/102", { name: "Saved during logout" });
        await loggingOut;
        const saveOutcome = await saving.then(
            () => "resolved",
            (e) => e.name
        );
        store.unlock(dek);
        const leftover = await store.readSnapshot("lead/102");
        console.log(`PROBE 1b save=${saveOutcome} leftover=${JSON.stringify(leftover?.data)}`);
        expect(saveOutcome).toBe("resolved");
        expect(leftover).not.toBe(undefined);
    } finally {
        restore();
    }
});

test("PROBE 2: destroy() restarts the sequence for the same enrollment", async () => {
    const store = openStore({ owner: ALICE, enrollmentKeyId: "k1" });
    store.unlock(HEX_KEY);
    await store.addCommand(EDIT);
    await store.addCommand(EDIT);
    await store.destroy();
    store.unlock(HEX_KEY);
    const next = await store.addCommand(EDIT);
    console.log(`PROBE 2 sequence after destroy=${next.sequence} key=${next.enrollment_key_id}`);
    expect(next.sequence).toBe(1);
});

test("PROBE 3: a new enrollment continues the old sequence; no enrollment is accepted", async () => {
    const first = openStore({ owner: ALICE, enrollmentKeyId: "k1" });
    first.unlock(HEX_KEY);
    await first.addCommand(EDIT);
    await first.addCommand(EDIT);
    const second = openStore({ owner: ALICE, enrollmentKeyId: "k2" });
    second.unlock(HEX_KEY);
    const next = await second.addCommand(EDIT);
    const none = openStore({ owner: ALICE });
    none.unlock(HEX_KEY);
    const orphan = await none.addCommand(EDIT);
    console.log(
        `PROBE 3 k2 first sequence=${next.sequence}; no-enrollment command key=${orphan.enrollment_key_id}`
    );
    expect(next.sequence).toBe(3);
    expect(orphan.enrollment_key_id).toBe(null);
});

test("PROBE 4: after a data-key change without destroy(), addCommand fails and it is not a LocalSaveError", async () => {
    const restore = useRealCrypto();
    const name = `probe-stale-${Date.now()}`;
    realDbNames.add(name);
    try {
        const store = openStore({ owner: ALICE, name, IndexedDBClass: RealIndexedDB });
        store.unlock(await newKey());
        await store.addCommand(EDIT);
        store.unlock(await newKey()); // new keyring after revocation, old queue left in place
        const names = [];
        for (let i = 0; i < 2; i++) {
            names.push(await store.addCommand(EDIT).then(() => "ok", (e) => e.name));
        }
        console.log(`PROBE 4 addCommand outcomes=${names.join(",")}`);
        expect(names).toEqual(["OperationError", "OperationError"]);
    } finally {
        restore();
    }
});
