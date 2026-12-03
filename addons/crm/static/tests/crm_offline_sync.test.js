import { afterEach, describe, expect, test } from "@odoo/hoot";
import { CrmOfflineStore } from "@crm/offline/crm_offline_store";
import {
    CrmOfflineSyncCoordinator,
    DISCARD_ROUTE,
    REPLAY_ROUTE,
} from "@crm/offline/crm_offline_sync";
import { CrmOfflineSyncPlugin } from "@crm/offline/crm_offline_sync_plugin";
import { ConnectionLostError, RPCError } from "@web/core/network/rpc";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import { user } from "@web/core/user";
import { session } from "@web/session";
import { getService, makeTestApp, onRpc, patchWithCleanup } from "@web/../tests/web_test_helpers";

describe.current.tags("headless");

const ALICE = { db: "crm-test", uid: 7 };
const HEX_KEY = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const FINAL = new Set(["applied", "conflict", "invalid", "denied", "missing", "discarded"]);

const stores = [];
function openStore(owner = ALICE) {
    const store = new CrmOfflineStore({
        name: "crm_offline_sync_test",
        owner,
        enrollmentKeyId: "k1",
    });
    store.unlock(HEX_KEY);
    stores.push(store);
    return store;
}
afterEach(() => stores.splice(0).forEach((store) => store.dispose()));

/** Server double with WO-4/WO-5 semantics: receipts, replays, dependencies. */
class FakeServer {
    constructor() {
        this.receipts = new Map();
        this.executions = [];
        this.requests = [];
        this.script = {};
        this.down = false;
        this.sessionExpired = false;
        this.loseResponses = 0;
    }

    send = async (route, { command }) => {
        this.requests.push([route, command.command_id]);
        if (this.down) {
            throw new ConnectionLostError(route);
        }
        if (this.sessionExpired) {
            const error = new RPCError("Session expired");
            error.exceptionName = "odoo.http.session.SessionExpiredException";
            throw error;
        }
        let reply;
        const stored = this.receipts.get(command.command_id);
        if (stored) {
            reply = { ...stored, replayed: true };
        } else if (route === DISCARD_ROUTE) {
            reply = { outcome: "discarded", record_ids: [] };
            this.receipts.set(command.command_id, reply);
        } else {
            const pending = [...(command.dependencies || []), command.target?.local_ref]
                .filter(Boolean)
                .filter((id) => this.receipts.get(id)?.outcome !== "applied");
            if (pending.length) {
                reply = { outcome: "dependency_blocked", record_ids: [], blocked_by: {} };
            } else {
                const scripted = this.script[command.command_id];
                reply = {
                    outcome: "applied",
                    record_ids: [],
                    ...(typeof scripted === "function" ? scripted(command) : scripted),
                };
                if (reply.outcome === "applied") {
                    this.executions.push(command.command_id);
                }
                if (FINAL.has(reply.outcome)) {
                    this.receipts.set(command.command_id, reply);
                }
            }
        }
        if (this.loseResponses) {
            // committed on the server, but the response never arrives
            this.loseResponses--;
            throw new ConnectionLostError(route);
        }
        return reply;
    };
}

function coordinator(store, server, options = {}) {
    return new CrmOfflineSyncCoordinator({
        store,
        send: server.send,
        isCurrentOwner: () => true,
        ...options,
    });
}

const EDIT = (id, payload = { priority: "2" }) => ({
    operation: "lead_write",
    target: { model: "crm.lead", id },
    payload,
    baseline: { priority: "1" },
});

async function statuses(store) {
    return Object.fromEntries((await store.listCommands()).map((c) => [c.sequence, c.status]));
}

test("pending changes sync in order, then everything is saved", async () => {
    const store = openStore();
    const server = new FakeServer();
    const sync = coordinator(store, server);
    const results = [];
    sync.onResult = (command) => results.push(command.sequence);
    let saved = 0;
    sync.bus.addEventListener("SAVED", () => saved++);
    const commands = [];
    for (const id of [3, 1, 2]) {
        commands.push(await store.addCommand(EDIT(id)));
    }
    const status = await sync.sync();
    expect(server.requests.map(([, cid]) => cid)).toEqual(commands.map((c) => c.command_id));
    expect(results).toEqual([1, 2, 3]);
    expect(await store.listCommands()).toEqual([]);
    expect(status.state).toBe("idle");
    expect(saved).toBe(1);
});

test("a lost response pauses sync; the resend gets the original result once", async () => {
    const store = openStore();
    const server = new FakeServer();
    const sync = coordinator(store, server);
    const first = await store.addCommand(EDIT(1));
    await store.addCommand(EDIT(2));
    server.loseResponses = 1;

    expect((await sync.sync()).state).toBe("paused_offline");
    expect((await store.listCommands()).length).toBe(2);

    const status = await sync.sync();
    expect(status.state).toBe("idle");
    expect(server.executions.filter((cid) => cid === first.command_id).length).toBe(1);
    expect(await store.listCommands()).toEqual([]);
});

test("a failed change is kept and blocks its dependents; independent work continues", async () => {
    const store = openStore();
    const server = new FakeServer();
    const sync = coordinator(store, server);
    const failing = await store.addCommand(EDIT(1));
    const dependent = await store.addCommand({ ...EDIT(1), dependencies: [failing.command_id] });
    const independent = await store.addCommand(EDIT(2));
    server.script[failing.command_id] = {
        outcome: "invalid",
        message: "Expected closing is required",
    };

    const status = await sync.sync();
    expect(await statuses(store)).toEqual({ 1: "failed", 2: "blocked" });
    const [kept] = await store.listCommands();
    expect(kept.result).toEqual({ outcome: "invalid", message: "Expected closing is required" });
    expect(server.requests.map(([, cid]) => cid)).toEqual([
        failing.command_id,
        independent.command_id,
    ]);
    expect(server.requests.some(([, cid]) => cid === dependent.command_id)).toBe(false);
    expect(status.counts).toEqual({ pending: 0, blocked: 1, conflict: 0, failed: 1 });

    // nothing is resent while held for review
    await sync.sync();
    expect(server.requests.length).toBe(2);
});

test("a conflict is held for review while independent changes sync", async () => {
    const store = openStore();
    const server = new FakeServer();
    const sync = coordinator(store, server);
    const results = [];
    sync.onResult = (command, reply) => results.push([command.sequence, reply.outcome]);
    const conflicting = await store.addCommand(EDIT(1, { priority: "2", expected_revenue: 5000 }));
    await store.addCommand(EDIT(2));
    server.script[conflicting.command_id] = {
        outcome: "conflict",
        conflicts: { expected_revenue: { baseline: 1000, server: 2000, proposed: 5000 } },
        applied_fields: ["priority"],
        server_values: { priority: "2", expected_revenue: 2000 },
    };
    await sync.sync();
    const [held] = await store.listCommands();
    expect(held.status).toBe("conflict");
    expect(held.result.conflicts.expected_revenue.server).toBe(2000);
    expect(held.result.applied_fields).toEqual(["priority"]);
    expect(results).toEqual([
        [1, "conflict"],
        [2, "applied"],
    ]);
});

test("dependent activity work waits for the change it depends on", async () => {
    const store = openStore();
    const server = new FakeServer();
    const sync = coordinator(store, server);
    const schedule = await store.addCommand({
        operation: "activity_schedule",
        target: { model: "crm.lead", id: 1 },
        payload: { activity_type_id: 4 },
    });
    const done = await store.addCommand({
        operation: "activity_done",
        target: { model: "mail.activity", local_ref: schedule.command_id },
        payload: { feedback: "Sent" },
        dependencies: [schedule.command_id],
    });
    server.down = true;
    await sync.sync();
    server.down = false;
    await sync.sync();
    expect(server.executions).toEqual([schedule.command_id, done.command_id]);
});

test("an expired login pauses sync, which resumes after signing in", async () => {
    const store = openStore();
    const server = new FakeServer();
    const sync = coordinator(store, server);
    await store.addCommand(EDIT(1));
    server.sessionExpired = true;
    expect((await sync.sync()).state).toBe("paused_auth");
    expect((await store.listCommands())[0].status).toBe("pending");

    server.sessionExpired = false; // signed in again
    expect((await sync.sync()).state).toBe("idle");
    expect(await store.listCommands()).toEqual([]);
});

test("nothing is sent while another user is signed in", async () => {
    const store = openStore();
    const server = new FakeServer();
    let signedIn = { db: "crm-test", uid: 8 };
    const sync = coordinator(store, server, {
        isCurrentOwner: () => signedIn.uid === ALICE.uid && signedIn.db === ALICE.db,
    });
    await store.addCommand(EDIT(1));
    expect((await sync.sync()).state).toBe("paused_auth");
    expect(server.requests).toEqual([]);

    signedIn = ALICE;
    await sync.sync();
    expect(server.executions.length).toBe(1);
});

test("the server's owner check also pauses sync", async () => {
    const store = openStore();
    const server = new FakeServer();
    const sync = coordinator(store, server);
    const command = await store.addCommand(EDIT(1));
    server.script[command.command_id] = { outcome: "auth_required", reason: "owner_mismatch" };
    expect((await sync.sync()).state).toBe("paused_auth");
    expect((await store.listCommands())[0].status).toBe("pending");
});

test("an expired change is dropped, refreshed and reported", async () => {
    const store = openStore();
    const server = new FakeServer();
    const refreshed = [];
    const sync = coordinator(store, server, { onRefresh: (target) => refreshed.push(target.id) });
    const command = await store.addCommand(EDIT(5));
    server.script[command.command_id] = { outcome: "expired" };
    const status = await sync.sync();
    expect(await store.listCommands()).toEqual([]);
    expect(refreshed).toEqual([5]);
    // the notice carries the change, so the review can say which one it was
    expect(status.notices).toEqual([{ command_id: command.command_id, type: "expired", command }]);
    sync.clearNotices();
    expect(sync.status.notices).toEqual([]);
});

test("a denied change hides the offline copy of its record", async () => {
    const store = openStore();
    const server = new FakeServer();
    const sync = coordinator(store, server);
    await store.saveSnapshot("lead/9", { name: "Reassigned lead" });
    await store.saveSnapshot("lead/10", { name: "Still mine" });
    const command = await store.addCommand(EDIT(9));
    server.script[command.command_id] = { outcome: "denied", message: "You are not allowed" };
    await sync.sync();
    expect(await store.readSnapshot("lead/9")).toBe(undefined);
    expect((await store.readSnapshot("lead/10")).data.name).toBe("Still mine");
    expect((await store.listCommands())[0].status).toBe("failed");
});

test("a revoked enrollment pauses sync", async () => {
    const store = openStore();
    const server = new FakeServer();
    const sync = coordinator(store, server);
    const command = await store.addCommand(EDIT(1));
    server.script[command.command_id] = { outcome: "denied", reason: "revoked_enrollment" };
    expect((await sync.sync()).state).toBe("paused_enrollment");
    expect((await store.listCommands())[0].status).toBe("pending");
});

test("a dropped change is sent as a discard", async () => {
    const store = openStore();
    const server = new FakeServer();
    const sync = coordinator(store, server);
    const dropped = await store.addCommand(EDIT(1));
    await store.discardCommand(dropped.command_id);
    await sync.sync();
    expect(server.requests).toEqual([[DISCARD_ROUTE, dropped.command_id]]);
    expect(server.executions).toEqual([]);
    expect(await store.listCommands()).toEqual([]);
});

test("a server error keeps the change and continues", async () => {
    const store = openStore();
    const server = new FakeServer();
    const sync = coordinator(store, server);
    const broken = await store.addCommand(EDIT(1));
    await store.addCommand(EDIT(2));
    const send = server.send;
    sync.send = async (route, params) => {
        if (params.command.command_id === broken.command_id) {
            throw new RPCError("Odoo Server Error");
        }
        return send(route, params);
    };
    const status = await sync.sync();
    const [kept] = await store.listCommands();
    expect([kept.command_id, kept.status, kept.error]).toEqual([
        broken.command_id,
        "pending",
        "Odoo Server Error",
    ]);
    expect(status.counts.pending).toBe(1);
    expect(server.executions.length).toBe(1);
});

test("two tabs syncing the same owner send each change once", async () => {
    const store = openStore();
    const otherTab = openStore();
    const server = new FakeServer();
    for (let i = 1; i <= 3; i++) {
        await store.addCommand(EDIT(i));
    }
    await Promise.all([coordinator(store, server).sync(), coordinator(otherTab, server).sync()]);
    expect(server.requests.filter(([route]) => route === REPLAY_ROUTE).length).toBe(3);
    expect(server.executions.length).toBe(3);
});

test("a locked store is not synced", async () => {
    const store = openStore();
    const server = new FakeServer();
    await store.addCommand(EDIT(1));
    store.lock();
    expect((await coordinator(store, server).sync()).state).toBe("locked");
    expect(server.requests).toEqual([]);
});

test("the web client syncs when the connection comes back", async () => {
    patchWithCleanup(session, { db: "crm-test" });
    const received = [];
    onRpc(REPLAY_ROUTE, async (request) => {
        const { params } = await request.json();
        received.push(params.command.sequence);
        expect(Object.keys(params)).toEqual(["command"]);
        expect(params.command.status).toBe(undefined);
        return { outcome: "applied", record_ids: [] };
    });
    await makeTestApp();
    const offline = getService(OfflinePlugin);
    offline.setOffline(true);
    const store = openStore({ db: "crm-test", uid: user.userId });
    await store.addCommand(EDIT(1));
    await store.addCommand(EDIT(2));
    const plugin = getService(CrmOfflineSyncPlugin);
    const synced = new Promise((resolve) => {
        plugin.attach(store).bus.addEventListener("SAVED", resolve);
    });
    expect(received).toEqual([]);

    offline.setOffline(false);
    await synced;
    expect(received).toEqual([1, 2]);
    expect(await store.listCommands()).toEqual([]);
    expect(plugin.status().state).toBe("idle");
});
