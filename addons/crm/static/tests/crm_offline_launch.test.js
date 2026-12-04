import { afterEach, beforeEach, describe, expect, getFixture, test } from "@odoo/hoot";
import { animationFrame, waitUntil } from "@odoo/hoot-dom";
import { defineMailModels } from "@mail/../tests/mail_test_helpers";
import {
    CrmOfflineBootCache,
    CrmOfflineLaunch,
    crmOfflineLaunch,
    launchWorker,
} from "@crm/offline/crm_offline_launch";
import { crmOfflineReads } from "@crm/offline/crm_offline_reads";
import { CrmOfflineSnapshots } from "@crm/offline/crm_offline_snapshots";
import { CrmOfflineStore } from "@crm/offline/crm_offline_store";
import { REPLAY_ROUTE } from "@crm/offline/crm_offline_sync";
import { CrmOfflineSyncPlugin } from "@crm/offline/crm_offline_sync_plugin";
import { launchTarget, startLaunchPage } from "@crm/offline/launch_page/crm_offline_launch_page";
import { browser } from "@web/core/browser/browser";
import { GlobalBusPlugin } from "@web/core/global_bus_plugin";
import { ConnectionLostError, rpc } from "@web/core/network/rpc";
import { openKeyring } from "@web/core/offline/offline_keyring";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import { user } from "@web/core/user";
import { session } from "@web/session";
import { getService, makeTestApp, onRpc, patchWithCleanup } from "@web/../tests/web_test_helpers";

describe.current.tags("headless");
defineMailModels();

const PIN = "482915";
const SECRET = "ab".repeat(32);
const SESSION = { db: "crm-test", uid: 0, name: "Rep", registry_hash: "r1" };

// Hoot replaces window.crypto with a deterministic one; the keyring needs the real one.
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

let restoreCrypto;
let names;
let counter = 0;
let messages;
let workerKeys;

/** The service worker's side of the messages (see service_worker.js). */
async function fakeWorker(message) {
    messages.push(message);
    switch (message.type) {
        case "offline_launch_key":
            return { dataKey: workerKeys.get(message.ownerKey) || null };
        case "offline_launch_unlocked":
            workerKeys.set(message.ownerKey, message.dataKey);
            return { ok: true };
        case "offline_launch_session":
            // the worker never hands out the session's secrets
            return { sessionInfo: { ...SESSION, db: session.db, uid: user.userId } };
        case "offline_launch_forget":
            workerKeys.delete(message.ownerKey);
            return { ok: true };
        case "offline_launch_prepare":
            return { ok: true };
    }
    return null;
}

const sent = (type) => messages.filter((message) => message.type === type);
// keys come from the real crypto of another frame: compare by kind, not by class
const isCryptoKey = (key) => Object.prototype.toString.call(key) === "[object CryptoKey]";

beforeEach(() => {
    restoreCrypto = useRealCrypto();
    const tag = `${Date.now()}-${counter++}`;
    names = { keyring: `test-launch-keyring-${tag}`, store: `test-launch-store-${tag}` };
    crmOfflineLaunch.options = { keyring: { dbName: names.keyring }, store: { name: names.store } };
    messages = [];
    workerKeys = new Map();
    patchWithCleanup(launchWorker, { request: fakeWorker });
});

afterEach(() => {
    crmOfflineLaunch.plugin?.sync.detach();
    crmOfflineLaunch.plugin = null;
    crmOfflineLaunch.state.set("unknown");
    crmOfflineReads.snapshots = null;
    crmOfflineLaunch.actions.clear();
    crmOfflineLaunch.options = { keyring: {}, store: {} };
    indexedDB.deleteDatabase(names.keyring);
    indexedDB.deleteDatabase(names.store);
    restoreCrypto();
});

async function startLaunch() {
    onRpc("has_group", () => true);
    onRpc("/crm/offline/config", () => ({ unlock_policy: "standard" }));
    const enrollment = () => ({ key_id: "k1", secret: SECRET, db: session.db, uid: user.userId });
    onRpc("/web/offline/keyring/enroll", enrollment);
    onRpc("/web/offline/keyring/recover", enrollment);
    await makeTestApp();
    const plugin = getService(CrmOfflineLaunch);
    await plugin.ready;
    // not set up in this browser: it starts when the CRM is opened
    expect(crmOfflineLaunch.state()).toBe("unknown");
    await plugin.start();
    return plugin;
}

/** A reload of the web client: the plugin starts again with nothing in memory. */
async function reload(plugin) {
    plugin.sync.detach();
    plugin.store = plugin.snapshots = null;
    await plugin.start();
}

const EDIT = {
    operation: "lead_write",
    target: { model: "crm.lead", id: 1 },
    payload: { priority: "3" },
    baseline: { priority: "1" },
};

// -----------------------------------------------------------------------------
// Set up, unlock, recover
// -----------------------------------------------------------------------------

test("first use: offline access is set up with a PIN and the CRM's data attached", async () => {
    const plugin = await startLaunch();
    expect(crmOfflineLaunch.state()).toBe("setup");

    await plugin.setUp(PIN);
    expect(crmOfflineLaunch.state()).toBe("unlocked");
    expect(getService(CrmOfflineSyncPlugin).coordinator.store).toBe(plugin.store);
    expect(plugin.store.enrollmentKeyId).toBe("k1"); // this browser's recovery enrollment
    const keyring = await openKeyring(plugin.owner, { dbName: names.keyring, checkSecret: null });
    const status = await keyring.status();
    expect([status.pin, status.recovery, status.recoveryKeyId]).toEqual([true, true, "k1"]);
    // online, the worker only keeps the key in memory for reloads and tabs
    const [unlocked] = sent("offline_launch_unlocked");
    expect(isCryptoKey(unlocked.dataKey)).toBe(true);
    expect(unlocked.dataKey.extractable).toBe(false);
    expect(unlocked.sessionInfo).toBe(undefined);
});

test("not set up in this browser: nothing is asked until the CRM is opened", async () => {
    onRpc("has_group", () => {
        expect.step("has_group");
        return true;
    });
    await makeTestApp();
    const plugin = getService(CrmOfflineLaunch);
    await plugin.ready;
    expect.verifySteps([]); // other apps and users are left alone
    expect(crmOfflineLaunch.state()).toBe("unknown");

    browser.sessionStorage.setItem(
        "current_action",
        JSON.stringify({ id: 9, res_model: "res.partner" })
    );
    getService(GlobalBusPlugin).bus.trigger("ACTION_MANAGER:UI-UPDATED");
    await plugin.ready;
    expect.verifySteps([]);

    browser.sessionStorage.setItem(
        "current_action",
        JSON.stringify({ id: 312, path: "crm", res_model: "crm.lead" })
    );
    getService(GlobalBusPlugin).bus.trigger("ACTION_MANAGER:UI-UPDATED");
    await plugin.ready;
    expect.verifySteps(["has_group"]);
    expect(crmOfflineLaunch.state()).toBe("setup");
});

test("a reload reuses the key the worker holds; otherwise the PIN unlocks", async () => {
    const plugin = await startLaunch();
    await plugin.setUp(PIN);

    await reload(plugin);
    expect(crmOfflineLaunch.state()).toBe("unlocked"); // no prompt

    workerKeys.clear(); // the browser was restarted
    await reload(plugin);
    expect(crmOfflineLaunch.state()).toBe("locked");
    await expect(plugin.unlock("000000")).rejects.toThrow();
    expect((await plugin.keyring.status()).failedAttempts).toBe(1);
    await plugin.unlock(PIN);
    expect(crmOfflineLaunch.state()).toBe("unlocked");
});

test("logout clears the visible copies; the same user restores access, unsynced work kept", async () => {
    const plugin = await startLaunch();
    await plugin.setUp(PIN);
    await plugin.store.addCommand(EDIT);
    await plugin.snapshots.saveBootSession({ uid: user.userId });

    await plugin.logout();
    expect(crmOfflineLaunch.state()).toBe("recover");
    expect(getService(CrmOfflineSyncPlugin).status().state).toBe("detached");
    expect(sent("offline_launch_forget").map((m) => m.ownerKey)).toEqual([plugin.ownerKey]);
    const status = await plugin.keyring.status();
    expect([status.pin, status.recovery]).toEqual([false, true]);

    await reload(plugin);
    expect(crmOfflineLaunch.state()).toBe("recover");
    await plugin.recover("731942");
    expect(crmOfflineLaunch.state()).toBe("unlocked");
    expect((await plugin.store.listCommands()).map((c) => c.payload)).toEqual([EDIT.payload]);
    expect(await plugin.snapshots.readBootSession()).not.toEqual({ uid: user.userId }); // cleared
});

test("a logout in another tab locks the offline data in this one too", async () => {
    const plugin = await startLaunch();
    await plugin.setUp(PIN);
    const store = plugin.store;
    await store.addCommand(EDIT);
    // another tab of the same user logs out: the local unlock is removed and
    // every tab is told
    const otherTab = await openKeyring(plugin.owner, crmOfflineLaunch.options.keyring);
    await otherTab.logout();
    await waitUntil(() => crmOfflineLaunch.state() === "recover");
    expect(store.locked).toBe(true);
    expect(plugin.store).toBe(null);
    expect(getService(CrmOfflineSyncPlugin).status().state).toBe("detached");
    expect(crmOfflineReads.snapshots).toBe(null);
    // the same user restores access later; the pending change is kept
    await plugin.recover("731942");
    expect((await plugin.store.listCommands()).map((c) => c.payload)).toEqual([EDIT.payload]);
});

test("too many devices, or recovery revoked: said plainly, nothing half set up", async () => {
    const plugin = await startLaunch();
    onRpc("/web/offline/keyring/enroll", () => ({ error: "limit", limit: 20 }));
    await expect(plugin.setUp(PIN)).rejects.toThrow("Too many devices");
    expect((await plugin.keyring.status()).provisioned).toBe(false);

    onRpc("/web/offline/keyring/enroll", () => ({
        key_id: "k1",
        secret: SECRET,
        db: session.db,
        uid: user.userId,
    }));
    await plugin.setUp(PIN);
    await plugin.logout();
    onRpc("/web/offline/keyring/recover", () => ({ error: "revoked" }));
    await expect(plugin.recover("731942")).rejects.toThrow("Offline access was revoked");
    expect((await plugin.keyring.status()).provisioned).toBe(false);
    expect(crmOfflineLaunch.state()).toBe("setup");
});

test("recovery revoked for this browser: pending work syncs, then the owner is forgotten", async () => {
    const plugin = await startLaunch();
    await plugin.setUp(PIN);
    await plugin.store.addCommand(EDIT);
    onRpc("/web/offline/keyring/status", () => ({ k1: "revoked" }));
    onRpc(REPLAY_ROUTE, () => {
        expect.step("replayed");
        return { outcome: "applied", record_ids: [1] };
    });
    await plugin.checkEnrollment();
    expect.verifySteps(["replayed"]);
    expect((await plugin.keyring.status()).provisioned).toBe(false);
    expect(crmOfflineLaunch.state()).toBe("setup");
    expect(sent("offline_launch_forget").length).toBeGreaterThan(0);
});

// -----------------------------------------------------------------------------
// Preparation and the offline restart
// -----------------------------------------------------------------------------

test("preparation seals the session and records what the CRM needs to start", async () => {
    const plugin = await startLaunch();
    const action = { id: 312, path: "crm", xml_id: "crm.pipeline", res_model: "crm.lead" };
    onRpc("/web/action/load", () => action);
    const views = { views: { kanban: { arch: "<kanban/>" } } };
    onRpc("crm.lead", "get_views", () => views);
    onRpc("res.partner", "get_views", () => views);
    // the CRM was opened before offline access was set up: kept in memory meanwhile
    await rpc("/web/action/load", { action_id: 312 }, { cache: { type: "disk" } });

    await plugin.setUp(PIN);
    for (let i = 0; i < 5; i++) {
        await animationFrame();
    }
    expect(await plugin.snapshots.readBootSession()).toEqual({
        ...SESSION,
        db: session.db,
        uid: user.userId,
    });
    const viewParams = {
        model: "crm.lead",
        method: "get_views",
        args: [],
        kwargs: { views: [[false, "kanban"]], options: {} },
    };
    await rpc("/web/dataset/call_kw/crm.lead/get_views", viewParams, { cache: { type: "disk" } });
    await rpc(
        "/web/dataset/call_kw/res.partner/get_views",
        { ...viewParams, model: "res.partner" },
        { cache: { type: "disk" } }
    );
    await animationFrame();
    await animationFrame();

    const prepared = sent("offline_launch_prepare").at(-1);
    expect(prepared.descriptor.ready).toBe(true);
    expect(prepared.descriptor.actions).toEqual(["312", "crm", "crm.pipeline"]);
    expect("sessionInfo" in prepared.descriptor).toBe(false);
    expect(prepared.pages).toEqual(["/crm/offline/launch"]);
    const key = (url, params) => JSON.stringify({ url, params });
    expect(
        await plugin.snapshots.readBootResponse(
            "get_views",
            key("/web/dataset/call_kw/crm.lead/get_views", viewParams)
        )
    ).toEqual(views);
    expect(
        await plugin.snapshots.readBootResponse(
            "get_views",
            key("/web/dataset/call_kw/res.partner/get_views", {
                ...viewParams,
                model: "res.partner",
            })
        )
    ).toBe(undefined); // only what the CRM needs

    // the stages of the lead form's status bar, read through Odoo's disk cache
    const stages = [{ id: 1, display_name: "New" }];
    onRpc("crm.stage", "search_read", () => stages);
    onRpc("res.partner", "search_read", () => []);
    const stageParams = { model: "crm.stage", method: "search_read", args: [], kwargs: {} };
    const stageUrl = "/web/dataset/call_kw/crm.stage/search_read";
    await rpc(stageUrl, stageParams, { cache: { type: "disk" } });
    await rpc(
        "/web/dataset/call_kw/res.partner/search_read",
        { ...stageParams, model: "res.partner" },
        { cache: { type: "disk" } }
    );
    await animationFrame();
    await animationFrame();
    expect(
        await plugin.snapshots.readBootResponse("search_read", key(stageUrl, stageParams))
    ).toEqual(stages);
    expect(
        await plugin.snapshots.readBootResponse(
            "search_read",
            key("/web/dataset/call_kw/res.partner/search_read", {
                ...stageParams,
                model: "res.partner",
            })
        )
    ).toBe(undefined);
});

test("offline after a restart, boot requests are answered from the owner's copy", async () => {
    const store = new CrmOfflineStore({
        owner: { db: "crm-test", uid: 7 },
        name: names.store,
    });
    store.unlock("00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff");
    const snapshots = new CrmOfflineSnapshots(store);
    const action = { id: 312, path: "crm", res_model: "crm.lead" };
    const actionKey = JSON.stringify({ url: "/web/action/load", params: { action_id: 312 } });
    await snapshots.saveBootResponse("/web/action/load", actionKey, action);
    await snapshots.saveBootResponse("action", "crm", action);
    await snapshots.saveBootResponse("views", JSON.stringify([[false, "kanban"]]), { views: 1 });

    const cache = new CrmOfflineBootCache();
    const offline = () => Promise.reject(new ConnectionLostError("/"));
    const pending = cache.read("/web/action/load", actionKey, offline);
    cache.setSnapshots(snapshots); // answers wait for the unlock
    expect(await pending).toEqual(action);
    // the same action opened by its path
    const byPath = JSON.stringify({ url: "/web/action/load", params: { action_id: "crm" } });
    expect(await cache.read("/web/action/load", byPath, offline)).toEqual(action);
    // views asked with another context
    const viewsKey = JSON.stringify({
        url: "/x",
        params: { model: "crm.lead", kwargs: { views: [[false, "kanban"]], context: { a: 1 } } },
    });
    expect(await cache.read("get_views", viewsKey, offline)).toEqual({ views: 1 });
    // never seen: still offline
    await expect(cache.read("get_views", "{}", offline)).rejects.toThrow(ConnectionLostError);
    // online: the server answers
    expect(await cache.read("get_views", viewsKey, () => Promise.resolve("fresh"))).toBe("fresh");
    store.dispose();
});

test("the prepared CRM actions are available offline once unlocked", async () => {
    const plugin = await startLaunch();
    const offline = getService(OfflinePlugin);
    crmOfflineLaunch.actions.add("crm");
    expect(offline.isAvailableOffline("crm", "kanban")).toBe(false); // locked
    await plugin.setUp(PIN);
    expect(offline.isAvailableOffline("crm", "kanban")).toBe(true);
    expect(offline.isAvailableOffline("sale", "list")).toBe(false);
});

// -----------------------------------------------------------------------------
// The unlock page
// -----------------------------------------------------------------------------

function launchForm() {
    const form = document.createElement("form");
    form.className = "o_crm_offline_launch";
    form.innerHTML = `
        <label class="o_crm_offline_launch_owner_label" hidden="">Account</label>
        <select class="o_crm_offline_launch_owner" hidden=""></select>
        <input class="o_crm_offline_launch_pin" type="password"/>
        <button type="submit" class="o_crm_offline_launch_submit">Unlock</button>
        <div class="o_crm_offline_launch_error"></div>
        <span data-text="unprepared">Not prepared</span>
        <span data-text="wrong_pin">Attempts left: </span>
        <span data-text="failed">Failed</span>`;
    getFixture().append(form);
    return form;
}

async function submit(form, pin) {
    form.querySelector(".o_crm_offline_launch_pin").value = pin;
    form.requestSubmit();
    for (let i = 0; i < 40 && !form.querySelector(".o_crm_offline_launch_error").textContent; i++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        if (navigated.length) {
            break;
        }
    }
}

let navigated;

test("the unlock page opens the CRM after a restart with the PIN only", async () => {
    navigated = [];
    const owner = { db: "crm-test", uid: 7 };
    const keyring = await openKeyring(owner, { dbName: names.keyring, checkSecret: null });
    const dataKey = await keyring.provision({ pin: PIN, recoverySecret: SECRET });
    const store = new CrmOfflineStore({ owner, name: names.store });
    store.unlock(dataKey);
    await new CrmOfflineSnapshots(store).saveBootSession({ db: "crm-test", uid: 7, name: "Rep" });
    store.dispose();

    const descriptor = {
        ownerKey: "crm-test/7",
        db: "crm-test",
        uid: 7,
        name: "Rep",
        actions: ["312", "crm"],
    };
    const worker = {
        request(message) {
            messages.push(message);
            return Promise.resolve(
                message.type === "offline_launch_owners" ? { owners: [descriptor] } : { ok: true }
            );
        },
    };
    const form = launchForm();
    await startLaunchPage(form, {
        worker,
        navigate: (url) => navigated.push(url),
        keyringOptions: { dbName: names.keyring },
        storeOptions: { name: names.store },
    });

    await submit(form, "000000");
    expect(".o_crm_offline_launch_error").toHaveText("Attempts left: 9");
    expect(navigated).toEqual([]);

    form.querySelector(".o_crm_offline_launch_error").textContent = "";
    await submit(form, PIN);
    expect(navigated).toEqual(["/odoo/crm"]);
    const [unlocked] = sent("offline_launch_unlocked");
    expect(unlocked.sessionInfo).toEqual({
        db: "crm-test",
        uid: 7,
        name: "Rep",
        crm_offline_cold: { ownerKey: "crm-test/7", actions: ["312", "crm"] },
    });
    expect(isCryptoKey(unlocked.dataKey)).toBe(true);
    expect(launchTarget({ actions: ["312"] })).toBe("/odoo");
});

test("the unlock page explains when nothing was prepared on this device", async () => {
    const form = launchForm();
    await startLaunchPage(form, { worker: { request: () => Promise.resolve({ owners: [] }) } });
    expect(".o_crm_offline_launch_error").toHaveText("Not prepared");
    expect(".o_crm_offline_launch_pin").toHaveAttribute("disabled");
});
