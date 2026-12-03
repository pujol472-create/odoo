import { afterEach, describe, expect, test } from "@odoo/hoot";
import { animationFrame } from "@odoo/hoot-dom";
import { defineMailModels } from "@mail/../tests/mail_test_helpers";
import { crmOfflineLeads } from "@crm/offline/crm_offline_leads";
import { crmOfflineReads } from "@crm/offline/crm_offline_reads";
import { CrmOfflineSnapshots } from "@crm/offline/crm_offline_snapshots";
import { CrmOfflineStore } from "@crm/offline/crm_offline_store";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import { LocalSaveError } from "@web/core/offline/protected_store";
import {
    contains,
    defineModels,
    fields,
    getService,
    mockOffline,
    models,
    mountView,
    onRpc,
} from "@web/../tests/web_test_helpers";

describe.current.tags("desktop");

const HEX_KEY = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

class Stage extends models.Model {
    _name = "crm.stage";
    name = fields.Char();
    sequence = fields.Integer();
    _records = [
        { id: 1, name: "New", sequence: 1 },
        { id: 2, name: "Qualified", sequence: 2 },
    ];
}

class Lead extends models.Model {
    _name = "crm.lead";
    name = fields.Char({ required: true });
    expected_revenue = fields.Integer();
    priority = fields.Selection({
        selection: [
            ["0", "Low"],
            ["1", "Medium"],
            ["2", "High"],
        ],
    });
    stage_id = fields.Many2one({ relation: "crm.stage" });
    email_from = fields.Char({ string: "Email" });
    sequence = fields.Integer();
    _records = [
        { id: 1, name: "Acme", expected_revenue: 1000, priority: "1", stage_id: 1, sequence: 1 },
        { id: 2, name: "Globex", expected_revenue: 500, priority: "0", stage_id: 1, sequence: 2 },
        { id: 3, name: "Initech", expected_revenue: 800, priority: "0", stage_id: 2, sequence: 3 },
    ];
}

defineMailModels();
defineModels([Stage, Lead]);

const FORM = {
    type: "form",
    resModel: "crm.lead",
    resId: 1,
    arch: `<form js_class="crm_form">
        <header><field name="stage_id" widget="statusbar" options="{'clickable': '1'}"/></header>
        <field name="name"/>
        <field name="expected_revenue"/>
        <field name="email_from"/>
    </form>`,
};

const stores = [];
function attachStore() {
    const store = new CrmOfflineStore({
        name: "crm_offline_leads_test",
        owner: { db: "crm-test", uid: 7 },
        enrollmentKeyId: "k1",
    });
    store.unlock(HEX_KEY);
    stores.push(store);
    crmOfflineReads.snapshots = new CrmOfflineSnapshots(store);
    return store;
}

afterEach(() => {
    crmOfflineReads.snapshots = null;
    crmOfflineLeads.pending.set(new Set());
    stores.splice(0).forEach((store) => store.dispose());
});

async function settle() {
    for (let i = 0; i < 10; i++) {
        await animationFrame();
    }
}

test("an offline edit is stored as a pending change and shown at once", async () => {
    const setOffline = mockOffline();
    const store = attachStore();
    await mountView(FORM);
    await setOffline(true);
    await contains(".o_field_widget[name=expected_revenue] input").edit("5000");
    await contains(".o_form_button_save").click();
    await settle();

    const [command] = await store.listCommands();
    expect([command.operation, command.target]).toEqual([
        "lead_write",
        { model: "crm.lead", id: 1 },
    ]);
    expect(command.payload).toEqual({ expected_revenue: 5000 });
    expect(command.baseline).toEqual({ expected_revenue: 1000 });
    expect(command.companies.length).toBe(1);
    expect(".o_field_widget[name=expected_revenue] input").toHaveValue("5,000");
    expect(".o_form_status_indicator_buttons").toHaveClass("invisible"); // not dirty
    expect(".o_crm_offline_pending_sync").toHaveText("Pending sync");

    // shown from the offline copy after navigation or restart
    const local = (await store.readSnapshot("local-changes")).data;
    expect(local[1]).toEqual({ expected_revenue: 5000 });

    // a second edit of the lead depends on the first
    await contains(".o_field_widget[name=name] input").edit("Acme renewal");
    await contains(".o_form_button_save").click();
    await settle();
    const [first, second] = await store.listCommands();
    expect(second.dependencies).toEqual([first.command_id]);
    expect(second.payload).toEqual({ name: "Acme renewal" });
});

test("a stage change offline is stored and nothing online-only breaks it", async () => {
    const setOffline = mockOffline();
    const store = attachStore();
    onRpc("get_rainbowman_message", () => {
        throw new Error("never asked while offline");
    });
    await mountView(FORM);
    await setOffline(true);
    await contains(".o_statusbar_status button[data-value='2']").click();
    await contains(".o_form_button_save").click();
    await settle();
    const [command] = await store.listCommands();
    expect(command.payload).toEqual({ stage_id: 2 });
    expect(command.baseline).toEqual({ stage_id: 1 });
});

test("fields outside the offline list and new leads need a connection", async () => {
    const setOffline = mockOffline();
    const store = attachStore();
    await mountView(FORM);
    // typed while online; offline the field is read-only (WO-12), the input kept
    await contains(".o_field_widget[name=email_from] input").edit("ceo@acme.example");
    await setOffline(true);
    await contains(".o_form_button_save").click();
    await settle();
    expect(await store.listCommands()).toEqual([]);
    expect(".o_notification:contains(need a connection)").toHaveCount(1);
    expect(".o_form_status_indicator_buttons").not.toHaveClass("invisible"); // input kept
});

test("creating a lead offline needs a connection", async () => {
    const setOffline = mockOffline();
    const store = attachStore();
    await mountView({ ...FORM, resId: undefined });
    await setOffline(true);
    await contains(".o_field_widget[name=name] input").edit("New prospect");
    await contains(".o_form_button_save").click();
    await settle();
    expect(await store.listCommands()).toEqual([]);
    expect(".o_notification:contains(Creating a lead needs a connection)").toHaveCount(1);
});

test("a change that can't be saved on the device is reported and kept", async () => {
    const setOffline = mockOffline();
    const store = attachStore();
    store.addCommand = () => Promise.reject(new LocalSaveError(new Error("disk full")));
    await mountView(FORM);
    await setOffline(true);
    await contains(".o_field_widget[name=expected_revenue] input").edit("5000");
    await contains(".o_form_button_save").click();
    await settle();
    expect(".o_notification:contains(could not be saved on this device)").toHaveCount(1);
    expect(".o_field_widget[name=expected_revenue] input").toHaveValue("5,000");
    expect(".o_form_status_indicator_buttons").not.toHaveClass("invisible");
    expect(".o_crm_offline_pending_sync").toHaveCount(0);
});

test("a locked store refuses the edit rather than using the legacy queue", async () => {
    const setOffline = mockOffline();
    const store = attachStore();
    await mountView(FORM);
    store.lock();
    await setOffline(true);
    await contains(".o_field_widget[name=expected_revenue] input").edit("5000");
    await contains(".o_form_button_save").click();
    await settle();
    expect(".o_notification:contains(could not be saved on this device)").toHaveCount(1);
    // nothing went to the legacy plaintext queue
    expect(Object.keys(getService(OfflinePlugin)._ormToSync())).toEqual([]);
});

test("online, saving is unchanged", async () => {
    const store = attachStore();
    onRpc("web_save", () => expect.step("web_save"));
    await mountView(FORM);
    await contains(".o_field_widget[name=expected_revenue] input").edit("5000");
    await contains(".o_form_button_save").click();
    expect.verifySteps(["web_save"]);
    expect(await store.listCommands()).toEqual([]);
    expect(".o_crm_offline_pending_sync").toHaveCount(0);
});

test("dragging a card to another stage offline is stored; resequence is skipped", async () => {
    const setOffline = mockOffline();
    const store = attachStore();
    await mountView({
        type: "kanban",
        resModel: "crm.lead",
        groupBy: ["stage_id"],
        arch: `<kanban js_class="crm_kanban" default_group_by="stage_id">
            <field name="sequence" widget="handle"/>
            <templates><t t-name="card"><field name="name"/></t></templates>
        </kanban>`,
    });
    await setOffline(true);
    await contains(".o_kanban_record:contains(Acme)").dragAndDrop(".o_kanban_group:eq(1)");
    await settle();
    const [command] = await store.listCommands();
    expect(command.payload).toEqual({ stage_id: 2 });
    expect(".o_kanban_group:eq(1) .o_kanban_record:contains(Acme)").toHaveCount(1);
    expect(".o_kanban_record.o_crm_offline_pending").toHaveCount(1);
    expect(".o_error_dialog").toHaveCount(0);
});

test("a drag that can't be saved on the device puts the card back", async () => {
    const setOffline = mockOffline();
    const store = attachStore();
    store.addCommand = () => Promise.reject(new LocalSaveError(new Error("disk full")));
    await mountView({
        type: "kanban",
        resModel: "crm.lead",
        groupBy: ["stage_id"],
        arch: `<kanban js_class="crm_kanban" default_group_by="stage_id">
            <templates><t t-name="card"><field name="name"/></t></templates>
        </kanban>`,
    });
    await setOffline(true);
    await contains(".o_kanban_record:contains(Acme)").dragAndDrop(".o_kanban_group:eq(1)");
    await settle();
    expect(".o_kanban_group:eq(0) .o_kanban_record:contains(Acme)").toHaveCount(1);
    expect(".o_notification:contains(could not be saved on this device)").toHaveCount(1);
});

test("pending marks are rebuilt from the store after a restart", async () => {
    const store = attachStore();
    await store.addCommand({
        operation: "lead_write",
        target: { model: "crm.lead", id: 2 },
        payload: { priority: "2" },
        baseline: { priority: "0" },
    });
    await crmOfflineLeads.refreshPending(store);
    expect(crmOfflineLeads.isPending(2)).toBe(true);
    expect(crmOfflineLeads.isPending(1)).toBe(false);
});
