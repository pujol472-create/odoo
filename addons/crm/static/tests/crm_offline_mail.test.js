import { afterEach, describe, expect, test } from "@odoo/hoot";
import { animationFrame, manuallyDispatchProgrammaticEvent, queryOne } from "@odoo/hoot-dom";
import { markup } from "@odoo/owl";
import { Composer } from "@mail/core/common/composer";
import {
    click,
    defineMailModels,
    insertText,
    contains as mailContains,
    openFormView,
    start,
    startServer,
} from "@mail/../tests/mail_test_helpers";
import { CrmOfflineNotSavedError, crmOfflineMail } from "@crm/offline/crm_offline_mail";
import { crmOfflineLeads } from "@crm/offline/crm_offline_leads";
import { crmOfflineReads } from "@crm/offline/crm_offline_reads";
import { CrmOfflineSnapshots } from "@crm/offline/crm_offline_snapshots";
import { CrmOfflineStore } from "@crm/offline/crm_offline_store";
import { emojiLoader } from "@web/core/emoji_picker/emoji_loader";
import { LocalSaveError } from "@web/core/offline/protected_store";
import {
    contains,
    defineModels,
    fields,
    getService,
    MockServer,
    mockOffline,
    models,
    onRpc,
    patchWithCleanup,
    serverState,
} from "@web/../tests/web_test_helpers";

describe.current.tags("desktop");

const HEX_KEY = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

class Lead extends models.Model {
    _name = "crm.lead";
    _inherit = ["mail.thread"];
    has_activities = true;
    name = fields.Char();
    activity_ids = fields.One2many({ relation: "mail.activity", string: "Activities" });
    _records = [{ id: 1, name: "Acme" }];
    _views = { form: `<form><field name="name"/><chatter/></form>` };

    // as mail's mock does for server models: the form chatter shows activities
    get_views() {
        const result = super.get_views(...arguments);
        result.models[this._name].has_activities = true;
        return result;
    }
}

defineMailModels();
defineModels([Lead]);

const stores = [];
afterEach(() => {
    crmOfflineReads.snapshots = null;
    crmOfflineLeads.pending.set(new Set());
    stores.splice(0).forEach((store) => store.dispose());
});

function attachStore() {
    const store = new CrmOfflineStore({
        name: "crm_offline_mail_test",
        owner: { db: "crm-test", uid: 7 },
        enrollmentKeyId: "k1",
    });
    store.unlock(HEX_KEY);
    stores.push(store);
    crmOfflineReads.snapshots = new CrmOfflineSnapshots(store);
    return store;
}

async function setup({ offline = true } = {}) {
    const setOffline = mockOffline();
    await start();
    const store = attachStore();
    const mail = getService("mail.store");
    const thread = mail["mail.thread"].insert({ model: "crm.lead", id: 1 });
    const call = mail["mail.activity.type"].insert({ id: 4, name: "Call" });
    const activity = mail["mail.activity"].insert({
        id: 10,
        res_id: 1,
        res_model: "crm.lead",
        activity_type_id: call.id,
        summary: "Call back",
        date_deadline: "2026-12-05",
        user_id: mail.self_user.id,
        can_write: true,
    });
    thread.activities.add(activity);
    if (offline) {
        await setOffline(true);
    }
    return { setOffline, store, mail, thread, activity };
}

// hoot can't edit an empty date input: set it directly
async function setDate(value) {
    const input = queryOne(".o_crm_offline_activity_date");
    input.value = value;
    await manuallyDispatchProgrammaticEvent(input, "input");
    await animationFrame();
}

async function settle() {
    for (let i = 0; i < 10; i++) {
        await animationFrame();
    }
}

// -----------------------------------------------------------------------------
// Lead chatter
// -----------------------------------------------------------------------------

test("offline, the lead chatter logs notes and schedules, edits and completes activities", async () => {
    const setOffline = mockOffline();
    const pyEnv = await startServer();
    const typeId = pyEnv["mail.activity.type"].create({ name: "Meeting" });
    const activityId = pyEnv["mail.activity"].create({
        activity_category: "default",
        activity_type_id: typeId,
        can_write: true,
        date_deadline: "2026-12-08",
        res_id: 1,
        res_model: "crm.lead",
        summary: "Demo",
        user_id: serverState.userId,
    });
    pyEnv["crm.lead"].write([1], { activity_ids: [[4, activityId]] });
    await start();
    const store = attachStore();
    await openFormView("crm.lead", 1);
    await mailContains(".o-mail-Activity", { text: "Demo" });
    await setOffline(true);
    expect(".o-mail-Chatter-sendMessage").toHaveAttribute("disabled"); // email stays online-only

    // an internal note
    await click(".o-mail-Chatter-logNote:enabled");
    await insertText(".o-mail-Composer-input", "Met Bob");
    await click(".o-mail-Composer-send:enabled");
    await mailContains(".o-mail-Message:has(.o_crm_offline_pending_sync)", { text: "Met Bob" });

    // complete the server activity
    await click(".o-mail-Activity-markDone:enabled");
    await click(".o-mail-ActivityMarkAsDone button[aria-label='Done']:enabled");
    await mailContains(".o-mail-Message:has(.o_crm_offline_pending_sync)", {
        text: "Meeting done",
    });
    await mailContains(".o-mail-Activity", { count: 0 });

    // schedule a new activity, then edit it
    await click(".o-mail-Chatter-activity:enabled");
    await contains(".o_crm_offline_activity_summary").edit("Send the proposal");
    await contains(".o_crm_offline_activity_save").click();
    await mailContains(".o-mail-Activity:has(.o_crm_offline_pending_sync)", {
        text: "Send the proposal",
    });
    await click(".o-mail-Activity-edit:enabled");
    await contains(".o_crm_offline_activity_summary").edit("Send the signed proposal");
    await contains(".o_crm_offline_activity_save").click();
    await mailContains(".o-mail-Activity", { text: "Send the signed proposal" });

    expect((await store.listCommands()).map((c) => c.operation)).toEqual([
        "note_post",
        "activity_done",
        "activity_schedule",
        "activity_write",
    ]);
});

// -----------------------------------------------------------------------------
// Notes
// -----------------------------------------------------------------------------

test("an internal note offline is stored and shown at once as pending", async () => {
    const { store, thread } = await setup();
    const message = await thread.post(markup("<p>Met Bob, budget approved</p>"), { isNote: true });
    const [command] = await store.listCommands();
    expect([command.operation, command.target]).toEqual([
        "note_post",
        { model: "crm.lead", id: 1 },
    ]);
    expect(command.payload.body).toInclude("budget approved");
    expect(message.isPending).toBe(true);
    expect(message.isNote).toBe(true);
    expect(thread.messages.includes(message)).toBe(true);
    expect(crmOfflineLeads.isPending(1)).toBe(true);
});

test("a note offline is stored even when the emoji data can't be loaded", async () => {
    const { store, thread } = await setup();
    // offline after a restart, the emoji bundle can't be fetched: Odoo's loader
    // would wait for it forever
    patchWithCleanup(emojiLoader, {
        get loaded() {
            return false;
        },
        loadEmojiBundle: () => Promise.reject(new Error("offline")),
        load: () => new Promise(() => {}),
    });
    const message = await thread.post(markup("<p>Met Bob :)</p>"), { isNote: true });
    const [command] = await store.listCommands();
    expect(command.operation).toBe("note_post");
    expect(command.payload.body).toInclude("Met Bob :)");
    expect(message.isPending).toBe(true);
});

test("messages to followers and attachments need a connection", async () => {
    const { store, thread } = await setup();
    await expect(thread.post(markup("<p>Hello</p>"), { isNote: false })).rejects.toThrow(
        CrmOfflineNotSavedError
    );
    await expect(
        thread.post(markup("<p>See file</p>"), { isNote: true, attachments: [{ id: 1 }] })
    ).rejects.toThrow(CrmOfflineNotSavedError);
    expect(await store.listCommands()).toEqual([]);
});

test("a note whose sending loses the connection is kept on the device", async () => {
    const { store, thread } = await setup({ offline: false });
    onRpc("/mail/message/post", () => new Response("", { status: 502 }));
    const message = await thread.post(markup("<p>Met Bob</p>"), { isNote: true });
    const [command] = await store.listCommands();
    expect(command.operation).toBe("note_post");
    expect(message.isPending).toBe(true);
});

test("a note that can't be saved on the device keeps the composer text", async () => {
    const { store, thread } = await setup();
    store.addCommand = () => Promise.reject(new LocalSaveError(new Error("disk full")));
    let cleared = false;
    const notifications = [];
    const composer = Object.create(Composer.prototype, {
        props: {
            value: {
                composer: {
                    attachments: [],
                    composerHtml: markup("<p>Met Bob</p>"),
                    clear: () => (cleared = true),
                },
            },
        },
        state: { value: { active: true } },
        notification: { value: { add: (text, options) => notifications.push([text, options]) } },
        ref: { value: () => null },
    });
    await Composer.prototype.processMessage.call(composer, (value) =>
        thread.post(value, { isNote: true })
    );
    expect(cleared).toBe(false);
    expect(composer.state.active).toBe(true);
    expect(notifications[0][1]).toEqual({ type: "danger" });
    expect(await store.listCommands()).toEqual([]);
});

// -----------------------------------------------------------------------------
// Activities
// -----------------------------------------------------------------------------

test("completing an activity offline is stored once and shown as done", async () => {
    const { store, thread, activity } = await setup();
    activity.feedback = "Left a message";
    await activity.markAsDone();
    const [command] = await store.listCommands();
    expect([command.operation, command.target, command.payload]).toEqual([
        "activity_done",
        { model: "mail.activity", id: 10, lead_id: 1 },
        { feedback: "Left a message" },
    ]);
    expect(thread.activities.length).toBe(0);
    expect(thread.messages.at(-1).isPending).toBe(true);
    expect(String(thread.messages.at(-1).body)).toInclude("Call done: Left a message");
    // a repeated completion intent is the same change
    await crmOfflineMail.completeActivity(activity);
    expect((await store.listCommands()).length).toBe(1);
});

test("scheduling offline uses cached choices; then edit and complete the local activity", async () => {
    const { store, mail, thread } = await setup();
    mail.scheduleActivity("crm.lead", [1]);
    await animationFrame();
    expect(".o_crm_offline_activity_type option").toHaveCount(1); // only the cached type
    await setDate("");
    await contains(".o_crm_offline_activity_save").click();
    expect(".o_crm_offline_activity_date_error").toHaveCount(1); // checked before accepting
    await setDate("2026-12-09");
    await contains(".o_crm_offline_activity_summary").edit("Send the proposal");
    await contains(".o_crm_offline_activity_save").click();
    await settle();

    const [schedule] = await store.listCommands();
    expect([schedule.operation, schedule.target]).toEqual([
        "activity_schedule",
        { model: "crm.lead", id: 1 },
    ]);
    expect(schedule.payload).toEqual({
        activity_type_id: 4,
        summary: "Send the proposal",
        date_deadline: "2026-12-09",
        user_id: mail.self_user.id,
        note: "",
    });
    const local = thread.activities.find((a) => a.summary === "Send the proposal");
    expect(Boolean(local)).toBe(true);
    expect(crmOfflineMail.localRef(local)).toBe(schedule.command_id);

    // edit the local activity: targeted by its local reference
    local.edit();
    await animationFrame();
    await contains(".o_crm_offline_activity_summary").edit("Send the signed proposal");
    await contains(".o_crm_offline_activity_save").click();
    await settle();
    const [, write] = await store.listCommands();
    expect(write.target).toEqual({
        model: "mail.activity",
        local_ref: schedule.command_id,
        lead_id: 1,
    });
    expect(write.payload).toEqual({ summary: "Send the signed proposal" });
    expect(write.baseline).toEqual({ summary: "Send the proposal" });
    expect(write.dependencies).toEqual([schedule.command_id]);
    expect(local.summary).toBe("Send the signed proposal");

    // complete it: depends on the schedule and the edit
    await local.markAsDone();
    const [, , done] = await store.listCommands();
    expect(done.target.local_ref).toBe(schedule.command_id);
    expect(done.dependencies).toEqual([schedule.command_id, write.command_id]);
});

test("a schedule that can't be saved on the device keeps the dialog open", async () => {
    const { store, mail } = await setup();
    store.addCommand = () => Promise.reject(new LocalSaveError(new Error("disk full")));
    mail.scheduleActivity("crm.lead", [1]);
    await animationFrame();
    await contains(".o_crm_offline_activity_summary").edit("Visit");
    await contains(".o_crm_offline_activity_save").click();
    await settle();
    expect(".o_crm_offline_activity_save_error").toHaveCount(1);
    expect(".o_crm_offline_activity_summary").toHaveValue("Visit");
});

test("pending notes and activity changes are shown again after a reload", async () => {
    const { thread, activity } = await setup();
    const note = await thread.post(markup("<p>Met Bob</p>"), { isNote: true });
    await crmOfflineMail.scheduleActivity(thread.store, 1, {
        activity_type_id: 4,
        summary: "Visit",
        date_deadline: "2026-12-10",
        user_id: thread.store.self_user.id,
        note: "",
    });
    await crmOfflineMail.editActivity(activity, { summary: "Call back today" });
    // reload: the chatter comes back without the local projections
    note.delete();
    thread.activities.find((a) => a.summary === "Visit").remove({ broadcast: false });
    activity.summary = "Call back";

    await crmOfflineMail.restorePending(thread);
    expect(thread.messages.some((m) => m.isPending && String(m.body).includes("Met Bob"))).toBe(
        true
    );
    expect(thread.activities.some((a) => a.summary === "Visit")).toBe(true);
    expect(activity.summary).toBe("Call back today");
});

test("a lead's activities loaded online are shown offline", async () => {
    const { setOffline, mail, thread } = await setup({ offline: false });
    const pyEnv = MockServer.env;
    const typeId = pyEnv["mail.activity.type"].create({ name: "Meeting" });
    const activityId = pyEnv["mail.activity"].create({
        res_model: "crm.lead",
        res_id: 1,
        activity_type_id: typeId,
        summary: "Demo",
        date_deadline: "2026-12-08",
        user_id: serverState.userId,
    });
    pyEnv["crm.lead"].write([1], { activity_ids: [[4, activityId]] });
    await thread.fetchThreadData(["activities"]);
    await settle();
    expect(thread.activities.map((a) => a.summary)).toEqual(["Demo"]);

    // offline: the server can't answer; the copy saved on the device is shown
    await setOffline(true);
    mail["mail.activity"].get(activityId).remove({ broadcast: false });
    await thread.fetchThreadData(["activities"]);
    expect(thread.activities.map((a) => a.summary)).toEqual(["Demo"]);
    expect(thread.activities[0].activity_type_id.name).toBe("Meeting");
});

test("after sync, local copies are dropped and the chatter reloads", async () => {
    const { store, mail, thread } = await setup();
    const note = await thread.post(markup("<p>Met Bob</p>"), { isNote: true });
    const [command] = await store.listCommands();
    const reloads = [];
    thread.fetchThreadData = (requestList) => reloads.push(requestList);
    expect(crmOfflineMail.isPendingSync(note)).toBe(true);
    // a conflict stays shown as pending until it is reviewed
    crmOfflineMail.onResult(command, { outcome: "conflict" }, mail);
    expect(note.exists()).toBe(true);
    crmOfflineMail.onResult(command, { outcome: "applied" }, mail);
    expect(note.exists()).toBe(false);
    expect(crmOfflineMail.isPendingSync(note)).toBe(false);
    expect(reloads).toEqual([["activities", "messages"]]);
});

test("online, completing an activity calls the server as before", async () => {
    const { store, activity } = await setup({ offline: false });
    onRpc("mail.activity", "action_feedback", () => {
        expect.step("action_feedback");
        return false;
    });
    await activity.markAsDone();
    expect.verifySteps(["action_feedback"]);
    expect(await store.listCommands()).toEqual([]);
});
