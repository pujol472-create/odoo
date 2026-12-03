import { afterEach, describe, expect, test } from "@odoo/hoot";
import { animationFrame } from "@odoo/hoot-dom";
import {
    defineMailModels,
    contains as mailContains,
    openFormView,
    start,
} from "@mail/../tests/mail_test_helpers";
import { crmOfflineLeads } from "@crm/offline/crm_offline_leads";
import { crmOfflineReads } from "@crm/offline/crm_offline_reads";
import { crmOfflineReview } from "@crm/offline/crm_offline_review";
import { CrmOfflineSnapshots } from "@crm/offline/crm_offline_snapshots";
import { CrmOfflineStore } from "@crm/offline/crm_offline_store";
import { CrmOfflineSyncCoordinator, DISCARD_ROUTE } from "@crm/offline/crm_offline_sync";
import { CrmOfflineSyncPlugin } from "@crm/offline/crm_offline_sync_plugin";
import { RPCError } from "@web/core/network/rpc";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import { user } from "@web/core/user";
import { session } from "@web/session";
import {
    contains,
    defineModels,
    fields,
    getService,
    makeTestApp,
    models,
    patchWithCleanup,
} from "@web/../tests/web_test_helpers";

describe.current.tags("desktop");

const HEX_KEY = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

class Lead extends models.Model {
    _name = "crm.lead";
    name = fields.Char({ string: "Opportunity" });
    expected_revenue = fields.Integer({ string: "Expected Revenue" });
    _records = [
        { id: 1, name: "Acme", expected_revenue: 2000 },
        { id: 2, name: "Globex", expected_revenue: 500 },
    ];
    _views = { form: `<form><field name="name"/><field name="expected_revenue"/></form>` };
}

defineMailModels();
defineModels([Lead]);

const stores = [];
afterEach(() => {
    crmOfflineReads.snapshots = null;
    crmOfflineReview.plugin = null;
    crmOfflineLeads.pending.set(new Set());
    crmOfflineLeads.review.set(new Set());
    stores.splice(0).forEach((store) => store.dispose());
});

function openStore(owner = { db: "crm-test", uid: 7 }) {
    const store = new CrmOfflineStore({
        name: "crm_offline_review_test",
        owner,
        enrollmentKeyId: "k1",
    });
    store.unlock(HEX_KEY);
    stores.push(store);
    crmOfflineReads.snapshots = new CrmOfflineSnapshots(store);
    return store;
}

const EDIT = (id, payload, baseline, extra = {}) => ({
    operation: "lead_write",
    target: { model: "crm.lead", id },
    payload,
    baseline,
    local: { label: id === 1 ? "Acme" : "Globex" },
    ...extra,
});

const CONFLICT = {
    outcome: "conflict",
    record_ids: [1],
    applied_fields: ["priority"],
    conflicts: { expected_revenue: { baseline: 1000, server: 2000, proposed: 5000 } },
};

/**
 * Server double: receipts by command id, dependencies blocked by any
 * dependency without an applied receipt, scripted replies per command.
 */
function scriptedServer(script = () => ({})) {
    const receipts = new Map();
    const requests = [];
    const send = async (route, { command }) => {
        requests.push([route === DISCARD_ROUTE ? "discard" : "replay", command]);
        if (route === DISCARD_ROUTE) {
            return { outcome: "discarded", record_ids: [] };
        }
        if (receipts.has(command.command_id)) {
            return receipts.get(command.command_id);
        }
        const blocked = (command.dependencies || []).filter(
            (id) => receipts.get(id)?.outcome !== "applied"
        );
        if (blocked.length) {
            return { outcome: "dependency_blocked", record_ids: [], blocked_by: {} };
        }
        const reply = { outcome: "applied", record_ids: [command.target.id], ...script(command) };
        receipts.set(command.command_id, reply);
        return reply;
    };
    return { send, requests };
}

function coordinator(store, server) {
    return new CrmOfflineSyncCoordinator({ store, send: server.send, isCurrentOwner: () => true });
}

/**
 * Attach a store to the web client's sync plugin with a scripted server
 * (`wrap` can stand in front of it).
 */
async function attach(store, script, wrap = (send) => send) {
    const offline = getService(OfflinePlugin);
    offline.setOffline(true); // attach first, then reconnect: the first sync uses the script
    const plugin = getService(CrmOfflineSyncPlugin);
    const server = scriptedServer(script);
    plugin.attach(store).send = wrap(server.send);
    offline.setOffline(false);
    await settle();
    return { plugin, server };
}

async function settle() {
    for (let i = 0; i < 10; i++) {
        await animationFrame();
    }
}

// -----------------------------------------------------------------------------
// Conflicts
// -----------------------------------------------------------------------------

test("a partial conflict is reviewed field by field; keeping the server value sends nothing", async () => {
    await start();
    const store = openStore({ db: session.db, uid: user.userId });
    await crmOfflineReads.snapshots.setLocalChanges(1, { expected_revenue: 5000, priority: "2" });
    await store.addCommand(
        EDIT(
            1,
            { expected_revenue: 5000, priority: "2" },
            { expected_revenue: 1000, priority: "0" }
        )
    );
    const { server } = await attach(store, () => CONFLICT);

    await mailContains(".o_notification:contains('Offline changes need your review: 1.')");
    await contains(".o_crm_offline_sync_status button:contains('1 to review')").click();
    await mailContains(".o_crm_offline_review_item[data-kind=conflict]");
    expect(".o_crm_offline_review_title").toHaveText("Edit of “Acme”");
    expect(".o_crm_offline_review_reason").toHaveText(
        "Someone changed this on the server after you viewed it."
    );
    // the fields without conflict were saved (AC-OFF-008.3)
    expect(".o_crm_offline_review_applied").toHaveText("Saved on the server: Priority");
    // original, server and proposed values (AC-OFF-008.2)
    expect(".o_crm_offline_baseline").toHaveText("1,000.00");
    expect(".o_crm_offline_server").toHaveText("2,000.00");
    expect(".o_crm_offline_proposed").toHaveText("5,000.00");
    expect(".o_crm_offline_resolve").toHaveAttribute("disabled");

    await contains(".o_crm_offline_keep_server").click();
    await contains(".o_crm_offline_resolve:enabled").click();
    await mailContains(".o_crm_offline_review_empty");
    expect(server.requests.length).toBe(1); // nothing sent for "keep server"
    expect(await store.listCommands()).toEqual([]);
    const overlay = (await store.readSnapshot("local-changes")).data;
    expect(overlay[1]).toEqual({ priority: "2" });
});

test("reapplying and replacing send a new change compared with the server value", async () => {
    await start();
    const store = openStore({ db: session.db, uid: user.userId });
    await store.addCommand(
        EDIT(
            1,
            { expected_revenue: 5000, name: "Acme Ltd" },
            { expected_revenue: 1000, name: "Acme" }
        )
    );
    let first = true;
    const { server } = await attach(store, () => {
        if (!first) {
            return {};
        }
        first = false;
        return {
            outcome: "conflict",
            record_ids: [1],
            applied_fields: [],
            conflicts: {
                expected_revenue: { baseline: 1000, server: 2000, proposed: 5000 },
                name: { baseline: "Acme", server: "Acme Inc", proposed: "Acme Ltd" },
            },
        };
    });
    await contains(".o_crm_offline_sync_status button").click();
    await contains("tr[data-field=expected_revenue] .o_crm_offline_reapply").click();
    await contains("tr[data-field=name] .o_crm_offline_replace").click();
    // a replacement is checked before it is accepted
    await contains(".o_crm_offline_resolve:enabled").click();
    await mailContains(".o_crm_offline_review_error:contains('Opportunity is required.')");
    expect(server.requests.length).toBe(1);

    await contains("tr[data-field=name] .o_crm_offline_replacement").edit("Acme Corp");
    await contains(".o_crm_offline_resolve:enabled").click();
    await mailContains(".o_notification:contains('All your offline changes are saved.')");
    const [, [route, resent]] = server.requests;
    expect(route).toBe("replay");
    expect(resent.payload).toEqual({ expected_revenue: 5000, name: "Acme Corp" });
    expect(resent.baseline).toEqual({ expected_revenue: 2000, name: "Acme Inc" });
    expect(resent.local).toBe(undefined); // local metadata never leaves the device
    expect(await store.listCommands()).toEqual([]);
});

test("successive edits: the next edit waits during the review, then syncs after it", async () => {
    await makeTestApp(); // translations
    const store = openStore();
    const server = scriptedServer((command) => (command.sequence === 1 ? CONFLICT : {}));
    const sync = coordinator(store, server);
    const first = await store.addCommand(
        EDIT(1, { expected_revenue: 5000 }, { expected_revenue: 1000 })
    );
    const second = await store.addCommand(
        EDIT(1, { priority: "3" }, { priority: "2" }, { dependencies: [first.command_id] })
    );
    const independent = await store.addCommand(EDIT(2, { priority: "1" }, { priority: "0" }));
    await sync.sync();
    // independent work syncs while the conflict waits (AC-OFF-008.4)
    expect(server.requests.map(([, c]) => c.command_id)).toEqual([
        first.command_id,
        independent.command_id,
    ]);
    expect((await store.listCommands()).map((c) => [c.command_id, c.status])).toEqual([
        [first.command_id, "conflict"],
        [second.command_id, "blocked"],
    ]);
    const [conflict, waiting] = await crmOfflineReview.items();
    expect(String(waiting.reason)).toBe("Waiting until “Edit of “Acme”” is reviewed.");

    const resolution = await crmOfflineReview.resolveConflict(conflict.command, {
        expected_revenue: { choice: "mine" },
    });
    const [old, resolved, reissued] = await store.listCommands();
    expect([old.command_id, old.status]).toEqual([second.command_id, "discarded"]);
    expect(resolved.command_id).toBe(resolution.command_id);
    expect(resolution.payload).toEqual({ expected_revenue: 5000 });
    expect(resolution.baseline).toEqual({ expected_revenue: 2000 });
    expect(reissued.local.replaces).toBe(second.command_id);
    expect(reissued.dependencies).toEqual([resolution.command_id]);
    expect(reissued.payload).toEqual(second.payload);

    server.requests.length = 0;
    await sync.sync();
    expect(server.requests.map(([route, c]) => [route, c.command_id])).toEqual([
        ["discard", second.command_id],
        ["replay", resolution.command_id],
        ["replay", reissued.command_id],
    ]);
    expect(await store.listCommands()).toEqual([]);
});

test("an interrupted review finishes without issuing anything twice", async () => {
    const store = openStore();
    const server = scriptedServer(() => CONFLICT);
    const sync = coordinator(store, server);
    const first = await store.addCommand(
        EDIT(1, { expected_revenue: 5000 }, { expected_revenue: 1000 })
    );
    await store.addCommand(
        EDIT(1, { priority: "3" }, { priority: "2" }, { dependencies: [first.command_id] })
    );
    await sync.sync();
    // the resolution was stored, then the tab closed before the rest
    const [conflict] = await store.listCommands();
    const removeCommand = store.removeCommand;
    store.removeCommand = () => Promise.reject(new Error("tab closed"));
    await expect(
        crmOfflineReview.resolveConflict(conflict, { expected_revenue: { choice: "mine" } })
    ).rejects.toThrow("tab closed");
    store.removeCommand = removeCommand;

    expect(await crmOfflineReview.items()).toEqual([]);
    const commands = await store.listCommands();
    expect(commands.map((c) => c.status)).toEqual(["discarded", "pending", "pending"]);
    expect(commands.filter((c) => c.local?.resolves).length).toBe(1);
    expect(commands.filter((c) => c.local?.replaces).length).toBe(1);
});

test("activities: already completed on the server, or never scheduled", async () => {
    await makeTestApp(); // translations
    const store = openStore();
    const schedule = await store.addCommand({
        operation: "activity_schedule",
        target: { model: "crm.lead", id: 1 },
        payload: { activity_type_id: 4, date_deadline: "2026-12-09", summary: "Visit" },
        local: { label: "Acme" },
    });
    const edit = await store.addCommand({
        operation: "activity_write",
        target: { model: "mail.activity", local_ref: schedule.command_id, lead_id: 1 },
        payload: { summary: "Visit Bob" },
        baseline: { summary: "Visit" },
        dependencies: [schedule.command_id],
        local: { label: "Acme" },
    });
    const done = await store.addCommand({
        operation: "activity_done",
        target: { model: "mail.activity", id: 10, lead_id: 1 },
        payload: { feedback: "Left a message" },
        local: { label: "Acme" },
    });
    const server = scriptedServer((command) =>
        command.command_id === schedule.command_id
            ? {
                  outcome: "invalid",
                  record_ids: [],
                  message: "This activity type is no longer available.",
              }
            : { outcome: "conflict", record_ids: [10], reason: "already_done", conflicts: {} }
    );
    await coordinator(store, server).sync();

    const [failed, waiting, completed] = await crmOfflineReview.items();
    expect(String(failed.title)).toBe("Activity scheduled on “Acme”");
    expect(String(waiting.title)).toBe("Activity edited on “Acme”");
    expect(String(completed.reason)).toBe("This activity was already completed on the server.");
    expect(completed.text).toBe("Left a message");

    // nothing to decide: the completion is dropped, nothing is sent again
    await crmOfflineReview.resolveConflict(completed.command, {});
    // the edit of an activity that was never created can't apply: discarded with it
    await crmOfflineReview.dismiss(failed.command);
    expect((await store.listCommands()).map((c) => [c.command_id, c.status])).toEqual([
        [edit.command_id, "discarded"],
    ]);
    expect(done.command_id).not.toBe(edit.command_id);
});

test("a review waits for a sync run in progress (queue changes never interleave)", async () => {
    const store = openStore();
    const server = scriptedServer((command) =>
        command.sequence === 1 ? { outcome: "missing", record_ids: [] } : {}
    );
    const sync = coordinator(store, server);
    await store.addCommand(EDIT(1, { expected_revenue: 5000 }, { expected_revenue: 1000 }));
    await sync.sync();
    await store.addCommand(EDIT(2, { priority: "1" }, { priority: "0" }));
    const steps = [];
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    sync.send = async (route, params) => {
        steps.push("send");
        await gate;
        return server.send(route, params);
    };
    const running = sync.sync();
    await animationFrame();
    const [failed] = await store.listCommands();
    const dismissing = crmOfflineReview.dismiss(failed).then(() => steps.push("dismissed"));
    await animationFrame();
    expect(steps).toEqual(["send"]);
    release();
    await running;
    await dismissing;
    expect(steps).toEqual(["send", "dismissed"]);
    expect(await store.listCommands()).toEqual([]);
});

// -----------------------------------------------------------------------------
// Failures
// -----------------------------------------------------------------------------

test("failed changes are kept with their reason until dismissed; independent work syncs", async () => {
    await start();
    const store = openStore({ db: session.db, uid: user.userId });
    const deleted = await store.addCommand(
        EDIT(1, { expected_revenue: 5000 }, { expected_revenue: 1000 })
    );
    const later = await store.addCommand(
        EDIT(1, { priority: "3" }, { priority: "0" }, { dependencies: [deleted.command_id] })
    );
    const denied = await store.addCommand(
        EDIT(2, { expected_revenue: 900 }, { expected_revenue: 400 })
    );
    const note = await store.addCommand({
        operation: "note_post",
        target: { model: "crm.lead", id: 1 },
        payload: { body: "<p>Met Bob</p>", partner_ids: [] },
        local: { label: "Acme" },
    });
    const independent = await store.addCommand(EDIT(1, { name: "Acme 2" }, { name: "Acme" }));
    const replies = {
        [deleted.command_id]: { outcome: "missing", record_ids: [] },
        [denied.command_id]: { outcome: "denied", record_ids: [] },
        [note.command_id]: {
            outcome: "invalid",
            record_ids: [],
            message: "A note can't be empty.",
        },
    };
    const { server } = await attach(store, (command) => replies[command.command_id] || {});
    // the independent change synced (AC-OFF-005.5)
    expect(server.requests.some(([, c]) => c.command_id === independent.command_id)).toBe(true);
    expect((await store.listCommands()).map((c) => c.status)).toEqual([
        "failed",
        "blocked",
        "failed",
        "failed",
    ]);

    await contains(".o_crm_offline_sync_status button:contains('3 to review')").click();
    await mailContains(".o_crm_offline_review_item", { count: 4 });
    const texts = [...document.querySelectorAll(".o_crm_offline_review_item")].map((el) =>
        el.textContent.replace(/\s+/g, " ")
    );
    // which change failed, and why (AC-OFF-005.1, 005.2, 003.7)
    expect(texts[0]).toInclude("Edit of “Acme”");
    expect(texts[0]).toInclude("The lead was deleted on the server.");
    expect(texts[1]).toInclude("Waiting until “Edit of “Acme”” is reviewed.");
    expect(texts[2]).toInclude("Edit of a lead");
    expect(texts[2]).toInclude("You no longer have access to this lead.");
    expect(texts[2]).not.toInclude("Globex"); // the denied lead is not named
    expect(texts[2]).not.toInclude("400"); // nor its original value
    expect(texts[2]).toInclude("Expected Revenue: 900.00"); // the rep's own input
    expect(texts[3]).toInclude("The server rejected this change: A note can't be empty.");
    expect(texts[3]).toInclude("Met Bob");

    // dismissing a failure re-issues what waited on it
    await contains(".o_crm_offline_review_item:first .o_crm_offline_dismiss").click();
    await mailContains(".o_crm_offline_review_item", { count: 2 });
    const [route, discarded] = server.requests.at(-2);
    expect([route, discarded.command_id]).toEqual(["discard", later.command_id]);
    expect(server.requests.at(-1)[1].payload).toEqual({ priority: "3" });
    expect(server.requests.at(-1)[1].dependencies).toEqual([]);
});

test("a change already processed is reported once and can be dismissed", async () => {
    await start();
    const store = openStore({ db: session.db, uid: user.userId });
    await store.addCommand(EDIT(1, { expected_revenue: 5000 }, { expected_revenue: 1000 }));
    await attach(store, () => ({ outcome: "expired", record_ids: [] }));
    // AC-OFF-004.12
    await mailContains(
        ".o_notification:contains('A change made offline was already processed; its result is no longer available.')"
    );
    await contains(".o_crm_offline_sync_status button:contains('1 to review')").click();
    await mailContains(".o_crm_offline_review_item[data-kind=expired]");
    expect(".o_crm_offline_review_reason").toHaveText(
        "Already processed: its result is no longer available."
    );
    await contains(".o_crm_offline_dismiss").click();
    await mailContains(".o_crm_offline_review_empty");
    expect(".o_crm_offline_sync_status").toHaveCount(0);
});

// -----------------------------------------------------------------------------
// Sign-in and feedback
// -----------------------------------------------------------------------------

test("an expired login asks to sign in; the same user's changes resume afterwards", async () => {
    await start();
    const store = openStore({ db: session.db, uid: user.userId });
    await store.addCommand(EDIT(1, { expected_revenue: 5000 }, { expected_revenue: 1000 }));
    let expired = true;
    const assigned = [];
    patchWithCleanup(CrmOfflineSyncPlugin.prototype, {
        signIn() {
            assigned.push(this.signInUrl());
        },
    });
    const { plugin, server } = await attach(
        store,
        () => ({}),
        (send) => (route, params) => {
            if (expired) {
                const error = new RPCError("Session expired");
                error.exceptionName = "odoo.http.session.SessionExpiredException";
                return Promise.reject(error);
            }
            return send(route, params);
        }
    );
    // AC-OFF-005.3
    await mailContains(
        ".o_notification:contains('Your session has expired. Sign in to sync your pending offline changes.')"
    );
    await contains(".o_crm_offline_sync_status button:contains('Sign in to sync')").click();
    expect(assigned[0]).toMatch(/^\/web\/login\?redirect=/);
    expect((await store.listCommands()).length).toBe(1); // kept

    // another user signed in: never replayed
    plugin.coordinator.isCurrentOwner = () => false;
    expired = false;
    expect((await plugin.sync()).state).toBe("paused_auth");
    expect(server.requests.length).toBe(0);

    // the same user signed in again: the pending change syncs
    plugin.coordinator.isCurrentOwner = () => true;
    await plugin.sync();
    await mailContains(".o_notification:contains('All your offline changes are saved.')");
    expect(".o_notification:contains('Your session has expired')").toHaveCount(0);
    expect(await store.listCommands()).toEqual([]);
});

test("no 'saved' message when there was nothing to sync", async () => {
    await start();
    const store = openStore({ db: session.db, uid: user.userId });
    const { plugin } = await attach(store);
    await plugin.sync();
    await settle();
    expect(".o_notification").toHaveCount(0);
    expect(".o_crm_offline_sync_status").toHaveCount(0);
});

test("the lead form shows 'Needs review' and opens the review of that lead", async () => {
    await start();
    const store = openStore({ db: session.db, uid: user.userId });
    await store.addCommand(EDIT(1, { expected_revenue: 5000 }, { expected_revenue: 1000 }));
    await store.addCommand(EDIT(2, { expected_revenue: 900 }, { expected_revenue: 400 }));
    await attach(store, () => CONFLICT);
    await openFormView("crm.lead", 1);
    await mailContains(".o_crm_offline_needs_review");
    expect(".o_crm_offline_pending_sync").toHaveCount(0);
    await contains(".o_crm_offline_needs_review").click();
    await mailContains(".o_crm_offline_review_item", { count: 1 });
    expect(".o_crm_offline_review_title").toHaveText("Edit of “Acme”");
});
