import { afterEach, describe, expect, test } from "@odoo/hoot";
import { animationFrame, queryAllTexts } from "@odoo/hoot-dom";
import { Thread } from "@mail/core/common/thread_model";
import { IS_RECORD_SYM } from "@mail/model/misc";
import { defineMailModels } from "@mail/../tests/mail_test_helpers";
import { CrmOfflineIndicator } from "@crm/offline/crm_offline_indicator";
import {
    CrmOfflineUnavailableError,
    crmOfflineReads,
    crmOfflineUnavailableHandler,
} from "@crm/offline/crm_offline_reads";
import {
    CrmOfflineSnapshots,
    isPartial,
    stableStringify,
} from "@crm/offline/crm_offline_snapshots";
import { CrmOfflineStore } from "@crm/offline/crm_offline_store";
import { ConnectionLostError, rpcBus } from "@web/core/network/rpc";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import { ORM } from "@web/core/orm_plugin";
import {
    defineModels,
    fields,
    getService,
    makeTestApp,
    mockOffline,
    models,
    mountView,
    mountWithCleanup,
} from "@web/../tests/web_test_helpers";

describe.current.tags("headless");

const ALICE = { db: "crm-test", uid: 7 };
const BOB = { db: "crm-test", uid: 8 };
const HEX_KEY = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const SPEC = { specification: { name: {}, stage_id: { fields: { display_name: {} } } } };

class Stage extends models.Model {
    _name = "crm.stage";
    name = fields.Char();
    _records = [
        { id: 1, name: "New" },
        { id: 2, name: "Won" },
    ];
}

class Lead extends models.Model {
    _name = "crm.lead";
    name = fields.Char();
    expected_revenue = fields.Integer();
    stage_id = fields.Many2one({ relation: "crm.stage" });
    _records = [
        { id: 1, name: "Acme", stage_id: 1, expected_revenue: 1000 },
        { id: 2, name: "Globex", stage_id: 1 },
        { id: 3, name: "Initech", stage_id: 2 },
    ];
}

defineMailModels();
defineModels([Stage, Lead]);

const stores = [];
function openStore(owner = ALICE) {
    const store = new CrmOfflineStore({
        name: "crm_offline_reads_test",
        owner,
        enrollmentKeyId: "k1",
    });
    store.unlock(HEX_KEY);
    stores.push(store);
    return store;
}
afterEach(() => {
    crmOfflineReads.snapshots = null;
    crmOfflineReads.reset();
    stores.splice(0).forEach((store) => store.dispose());
});

/** Snapshots are written after the read returns: let them land. */
async function settle() {
    for (let i = 0; i < 10; i++) {
        await animationFrame();
    }
}

async function offlineApp() {
    const setOffline = mockOffline();
    await makeTestApp();
    const snapshots = new CrmOfflineSnapshots(openStore());
    crmOfflineReads.snapshots = snapshots;
    return { setOffline, snapshots, orm: getService(ORM) };
}

// -----------------------------------------------------------------------------
// Pipeline and lead reads
// -----------------------------------------------------------------------------

test("the pipeline is restored as last loaded, empty results included", async () => {
    const { setOffline, orm } = await offlineApp();
    const stageNew = await orm.webSearchRead("crm.lead", [["stage_id", "=", 1]], SPEC);
    const empty = await orm.webSearchRead("crm.lead", [["name", "=", "Nobody"]], SPEC);
    const grouped = await orm.webReadGroup("crm.lead", [], ["stage_id"], ["__count"], {
        unfold_read_specification: SPEC.specification,
        auto_unfold: true,
    });
    await settle();

    await setOffline(true);
    expect(await orm.webSearchRead("crm.lead", [["stage_id", "=", 1]], SPEC)).toEqual(stageNew);
    expect(await orm.webSearchRead("crm.lead", [["name", "=", "Nobody"]], SPEC)).toEqual(empty);
    expect(empty.length).toBe(0);
    expect(
        await orm.webReadGroup("crm.lead", [], ["stage_id"], ["__count"], {
            unfold_read_specification: SPEC.specification,
            auto_unfold: true,
        })
    ).toEqual(grouped);
    expect(crmOfflineReads.served().partial).toBe(false);
    expect(crmOfflineReads.served().savedAt).toBeGreaterThan(0);
});

test("a search or page never loaded online needs a connection", async () => {
    const { setOffline, orm } = await offlineApp();
    await orm.webSearchRead("crm.lead", [], { ...SPEC, limit: 2 });
    await settle();
    await setOffline(true);
    // the first page is there, and flagged as partial (3 leads, 2 loaded)
    expect((await orm.webSearchRead("crm.lead", [], { ...SPEC, limit: 2 })).records.length).toBe(2);
    expect(crmOfflineReads.served().partial).toBe(true);
    // the next page and another search were never loaded
    await expect(
        orm.webSearchRead("crm.lead", [], { ...SPEC, limit: 2, offset: 2 })
    ).rejects.toThrow(CrmOfflineUnavailableError);
    await expect(orm.webSearchRead("crm.lead", [["stage_id", "=", 2]], SPEC)).rejects.toThrow(
        CrmOfflineUnavailableError
    );
});

test("a viewed lead opens offline; a lead never opened is unavailable, not empty", async () => {
    const { setOffline, orm } = await offlineApp();
    const acme = await orm.webRead("crm.lead", [1], SPEC);
    await settle();
    await setOffline(true);
    expect(await orm.webRead("crm.lead", [1], SPEC)).toEqual(acme);
    let error;
    try {
        await orm.webRead("crm.lead", [3], SPEC);
    } catch (e) {
        error = e;
    }
    expect(error).toBeInstanceOf(CrmOfflineUnavailableError);
    expect(error.kind).toBe("lead");
});

test("pending optimistic values survive an online refresh and show offline", async () => {
    const { setOffline, snapshots, orm } = await offlineApp();
    const store = snapshots.store;
    await orm.webRead("crm.lead", [1], SPEC);
    await settle();
    const pending = await store.addCommand({
        operation: "lead_write",
        target: { model: "crm.lead", id: 1 },
        payload: { name: "Acme (renewal)" },
        baseline: { name: "Acme" },
    });
    await snapshots.setLocalChanges(1, { name: "Acme (renewal)" });

    await orm.webRead("crm.lead", [1], SPEC); // online refresh
    await settle();
    await setOffline(true);
    expect((await orm.webRead("crm.lead", [1], SPEC))[0].name).toBe("Acme (renewal)");

    // once synced, the next refresh drops the optimistic value
    await setOffline(false);
    await store.removeCommand(pending.command_id);
    await orm.webRead("crm.lead", [1], SPEC);
    await settle();
    await setOffline(true);
    expect((await orm.webRead("crm.lead", [1], SPEC))[0].name).toBe("Acme");
});

test("reads are kept per owner", async () => {
    const { setOffline, orm } = await offlineApp();
    await orm.webRead("crm.lead", [1], SPEC);
    await settle();
    await setOffline(true);
    crmOfflineReads.snapshots = new CrmOfflineSnapshots(openStore(BOB));
    await expect(orm.webRead("crm.lead", [1], SPEC)).rejects.toThrow(CrmOfflineUnavailableError);
});

test("the CRM kanban loaded online is shown offline", async () => {
    const { setOffline } = await offlineApp();
    const view = {
        type: "kanban",
        resModel: "crm.lead",
        groupBy: ["stage_id"],
        arch: `<kanban><templates><t t-name="card"><field name="name"/></t></templates></kanban>`,
    };
    await mountView(view);
    const online = queryAllTexts(".o_kanban_record");
    await settle();
    await setOffline(true);
    // as after a restart offline: views are prepared (WO-11) but the generic
    // data cache is gone (WO-1), so only the CRM snapshots can serve the data
    rpcBus.trigger("CLEAR-CACHES", ["web_read_group", "web_search_read", "web_read"]);
    await mountView(view);
    // the offline view (mounted after the online one) shows the same cards
    expect(queryAllTexts(".o_kanban_view:last .o_kanban_record")).toEqual(online);
    expect(crmOfflineReads.served()).not.toBe(null);
    expect(online).toEqual(["Acme", "Globex", "Initech"]);
});

// -----------------------------------------------------------------------------
// Access
// -----------------------------------------------------------------------------

test("a lead whose access is lost disappears from every offline copy", async () => {
    const snapshots = new CrmOfflineSnapshots(openStore());
    const pipeline = {
        length: 2,
        records: [
            { id: 1, name: "Acme" },
            { id: 2, name: "Globex" },
        ],
    };
    const grouped = { length: 1, groups: [{ __count: 2, __records: pipeline.records }] };
    await snapshots.saveRead("web_search_read", [], { domain: [] }, pipeline);
    await snapshots.saveRead("web_read_group", [], { domain: [] }, grouped);
    await snapshots.saveRead("web_read", [[1]], {}, [{ id: 1, name: "Acme" }]);

    await snapshots.forgetLead(1);
    const list = await snapshots.readRead("web_search_read", [], { domain: [] });
    expect([list.data.length, list.data.records.map((r) => r.id)]).toEqual([1, [2]]);
    const groups = await snapshots.readRead("web_read_group", [], { domain: [] });
    expect(groups.data.groups[0].__count).toBe(1);
    expect(await snapshots.readRead("web_read", [[1]], {})).toBe(null);

    // on reconnect, leads the server no longer returns are forgotten
    await snapshots.saveRead("web_read", [[3]], {}, [{ id: 3, name: "Initech" }]);
    expect((await snapshots.cachedLeadIds()).sort()).toEqual([2, 3]);
    expect(await snapshots.revalidate(async () => [3])).toEqual([2]);
    expect(await snapshots.cachedLeadIds()).toEqual([3]);

    // a read that returns nothing (deleted or denied) forgets the lead
    await snapshots.saveRead("web_read", [[3]], {}, []);
    expect(await snapshots.cachedLeadIds()).toEqual([]);
});

test("partial detection and request keys", () => {
    expect(isPartial("web_search_read", { length: 3, records: [{}, {}] })).toBe(true);
    expect(isPartial("web_search_read", { length: 0, records: [] })).toBe(false);
    expect(
        isPartial("web_read_group", { length: 2, groups: [{ __count: 1, __records: [{}] }] })
    ).toBe(true);
    expect(
        isPartial("web_read_group", { length: 1, groups: [{ __count: 2, __records: [{}] }] })
    ).toBe(true);
    expect(stableStringify({ b: 1, a: [{ d: 1, c: 2 }] })).toBe('{"a":[{"c":2,"d":1}],"b":1}');
});

// -----------------------------------------------------------------------------
// Chatter history
// -----------------------------------------------------------------------------

function fakeThread(snapshotsStore, fetchStoreData) {
    const inserted = [];
    const thread = Object.create(Thread.prototype, {
        model: { value: "crm.lead" },
        id: { value: 1 },
        localId: { value: "crm.lead,1" },
        initialFetchLimit: { value: 2 },
        channel: { value: undefined },
        rpcParams: { value: {} },
        store: {
            value: {
                fetchStoreData,
                insert: (data) => inserted.push(data),
                "mail.message": { get: (id) => ({ id }) },
            },
        },
    });
    return { thread, inserted };
}

const message = (id, body) => ({
    id,
    toData: () => ({ "mail.message": [{ id, body }], "res.partner": [{ id: 3, name: "Rep" }] }),
});

test("loaded chatter history is shown offline; older pages need a connection", async () => {
    crmOfflineReads.snapshots = new CrmOfflineSnapshots(openStore());
    const online = fakeThread(null, async () => ({
        messages: [message(12, "Met"), message(11, "Called")],
    }));
    await Thread.prototype.fetchMessagesData.call(online.thread, { fetchParams: { limit: 2 } });
    await settle();
    const saved = await crmOfflineReads.snapshots.readChatter(1);
    expect([saved.messageIds, saved.hasOlder]).toEqual([[12, 11], true]);

    const lost = () => Promise.reject(new ConnectionLostError("/mail/data"));
    const offline = fakeThread(null, lost);
    const restored = await Thread.prototype.fetchMessagesData.call(offline.thread, {});
    expect(restored.messages.map((m) => m.id)).toEqual([12, 11]);
    expect(offline.inserted[0]["mail.message"].map((m) => m.body)).toEqual(["Met", "Called"]);
    expect(crmOfflineReads.served().partial).toBe(true);

    // older than what was loaded: unavailable offline
    await expect(
        Thread.prototype.fetchMessagesData.call(offline.thread, { fetchParams: { before: 11 } })
    ).rejects.toThrow(CrmOfflineUnavailableError);
    // nothing newer is known offline
    expect(
        await Thread.prototype.fetchMessagesData.call(offline.thread, {
            fetchParams: { after: 12 },
        })
    ).toEqual({ messages: [] });
});

test("a lead's form, chatter and activities saved together are all kept", async () => {
    const snapshots = new CrmOfflineSnapshots(openStore());
    // they load at the same time when the lead opens
    await Promise.all([
        snapshots.saveRead("web_read", [[1]], SPEC, [{ id: 1, name: "Acme" }]),
        snapshots.saveChatter(1, { data: { "mail.message": [{ id: 12 }] }, messageIds: [12] }),
        snapshots.saveActivities(1, { data: { "mail.activity": [{ id: 5 }] }, activityIds: [5] }),
    ]);
    expect((await snapshots.readRead("web_read", [[1]], SPEC)).data[0].name).toBe("Acme");
    expect((await snapshots.readChatter(1)).messageIds).toEqual([12]);
    expect((await snapshots.readActivities(1)).activityIds).toEqual([5]);
});

test("chatter history is kept even when mail records carry live data", async () => {
    crmOfflineReads.snapshots = new CrmOfflineSnapshots(openStore());
    // `toData` also copies a record's cached non-field properties: here a
    // list of live records leading back to the app (circular), a promise and
    // a callback, as a lead's thread has after its first load
    const live = { _: { [IS_RECORD_SYM]: true }, id: 12 };
    live._.scope = { app: { records: [live] } };
    const created = {
        id: 12,
        toData: () => ({
            "mail.message": [{ id: 12, body: ["markup", "<p>Lead created</p>"] }],
            "mail.thread": [
                {
                    id: 1,
                    model: "crm.lead",
                    canPostMessage: true,
                    newestPersistentAllMessages: [live],
                    isLoadedPromise: Promise.resolve(),
                    _resolveIsLoaded: () => {},
                },
            ],
        }),
    };
    const online = fakeThread(null, async () => ({ messages: [created] }));
    await Thread.prototype.fetchMessagesData.call(online.thread, { fetchParams: { limit: 2 } });
    await settle();
    const saved = await crmOfflineReads.snapshots.readChatter(1);
    expect(saved.messageIds).toEqual([12]);
    expect(saved.data["mail.thread"]).toEqual([{ id: 1, model: "crm.lead", canPostMessage: true }]);
});

test("history never loaded is unavailable offline", async () => {
    crmOfflineReads.snapshots = new CrmOfflineSnapshots(openStore());
    const { thread } = fakeThread(null, () =>
        Promise.reject(new ConnectionLostError("/mail/data"))
    );
    await expect(Thread.prototype.fetchMessagesData.call(thread, {})).rejects.toThrow(
        CrmOfflineUnavailableError
    );
});

// -----------------------------------------------------------------------------
// UI
// -----------------------------------------------------------------------------

test("unavailable data is reported, not shown as empty", async () => {
    await makeTestApp(); // translations
    const notifications = [];
    const env = {
        services: { notification: { add: (text, options) => notifications.push([text, options]) } },
    };
    // as Odoo's error service calls handlers: the deepest cause, here the lost
    // connection, comes as `originalError`
    const lost = new ConnectionLostError("/web/dataset/call_kw/crm.lead/web_read");
    const uncaught = new Error("uncaught", {
        cause: new CrmOfflineUnavailableError("lead", { cause: lost }),
    });
    expect(crmOfflineUnavailableHandler(env, uncaught, lost)).toBe(true);
    expect(String(notifications[0][0])).toInclude("isn't available offline");
    expect(notifications[0][1]).toEqual({ type: "warning" });
    expect(crmOfflineUnavailableHandler(env, new Error("x"), new Error("x"))).toBe(false);
    expect(crmOfflineUnavailableHandler(env, new Error("y", { cause: lost }), lost)).toBe(false);
});

test("the indicator tells that offline data may be out of date", async () => {
    await makeTestApp();
    await mountWithCleanup(CrmOfflineIndicator);
    expect(".o_crm_offline_indicator").toHaveCount(0);
    getService(OfflinePlugin).setOffline(true);
    crmOfflineReads.markServed(Date.now() - 2 * 3600 * 1000, true);
    await animationFrame();
    expect(".o_crm_offline_indicator").toHaveCount(1);
    expect(".o_crm_offline_saved").toHaveText(/saved 2 hours ago/);
    expect(".o_crm_offline_partial").toHaveCount(1);
});
