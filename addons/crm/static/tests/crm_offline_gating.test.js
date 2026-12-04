import { afterEach, describe, expect, test } from "@odoo/hoot";
import { animationFrame } from "@odoo/hoot-dom";
import { defineMailModels } from "@mail/../tests/mail_test_helpers";
import {
    CrmOfflineConnectionRequired,
    crmOfflineConnectionRequiredHandler,
} from "@crm/offline/crm_offline_gating";
import { crmOfflineLeads } from "@crm/offline/crm_offline_leads";
import { crmOfflineReads } from "@crm/offline/crm_offline_reads";
import { CrmOfflineSnapshots } from "@crm/offline/crm_offline_snapshots";
import { CrmOfflineStore } from "@crm/offline/crm_offline_store";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import {
    contains,
    defineModels,
    fields,
    getService,
    mockOffline,
    models,
    mountView,
    onRpc,
    patchWithCleanup,
    serverState,
    toggleActionMenu,
} from "@web/../tests/web_test_helpers";

describe.current.tags("desktop");

const HEX_KEY = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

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
    name = fields.Char({ required: true });
    expected_revenue = fields.Integer({ string: "Expected Revenue" });
    stage_id = fields.Many2one({ relation: "crm.stage" });
    partner_id = fields.Many2one({ relation: "res.partner", string: "Customer" });
    email_from = fields.Char({ string: "Email" });
    color = fields.Integer();
    active = fields.Boolean({ default: true });
    _records = [
        { id: 1, name: "Acme", expected_revenue: 1000, stage_id: 1, email_from: "a@acme.test" },
        { id: 2, name: "Globex", expected_revenue: 500, stage_id: 1 },
    ];
}

defineMailModels();
defineModels([Stage, Lead]);

const FORM = {
    type: "form",
    resModel: "crm.lead",
    resId: 1,
    actionMenus: {},
    arch: `<form>
        <header><field name="stage_id" widget="statusbar" options="{'clickable': '1'}"/></header>
        <field name="name"/>
        <field name="expected_revenue"/>
        <field name="partner_id"/>
        <field name="email_from"/>
        <field name="active" invisible="1"/>
    </form>`,
};

const KANBAN = {
    type: "kanban",
    resModel: "crm.lead",
    arch: `<kanban default_group_by="stage_id" quick_create="1">
        <templates>
            <t t-name="card">
                <a role="menuitem" type="delete" class="o_delete">Delete</a>
                <field name="name"/>
                <field name="color" widget="kanban_color_picker"/>
            </t>
        </templates>
    </kanban>`,
};

const stores = [];
function attachStore() {
    const store = new CrmOfflineStore({
        name: "crm_offline_gating_test",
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

/** Pretend the lead views were visited online, so Odoo offers them offline. */
function visited() {
    patchWithCleanup(OfflinePlugin.prototype, {
        isAvailableOffline() {
            return true;
        },
    });
}

const unavailable = (label) => `.o_menu_item.pe-none:text(${label})`;

// -----------------------------------------------------------------------------
// Form
// -----------------------------------------------------------------------------

test("offline, the lead form shows what needs a connection; reconnecting restores it", async () => {
    visited();
    const setOffline = mockOffline();
    attachStore();
    await mountView(FORM);
    await setOffline(true);

    // creating a lead, archiving, deleting: unavailable (AC-OFF-006.1)
    expect(".o_form_button_create").toHaveAttribute("disabled");
    await toggleActionMenu();
    expect(unavailable("Archive")).toHaveCount(1);
    expect(unavailable("Delete")).toHaveCount(1);
    // the six offline fields stay editable; the others are read-only, explained
    expect(".o_field_widget[name=expected_revenue] input").toHaveCount(1);
    expect(".o_field_widget[name=email_from] input").toHaveCount(0);
    expect(".o_field_widget[name=partner_id] input").toHaveCount(0);
    expect(".o_field_widget[name=email_from]").toHaveAttribute(
        "data-tooltip",
        "Changing this needs a connection."
    );
    expect(".o_crm_offline_limited").toHaveText("Offline: limited editing");

    // AC-OFF-006.3
    await setOffline(false);
    expect(".o_form_button_create").not.toHaveAttribute("disabled");
    expect(".o_field_widget[name=email_from] input").toHaveCount(1);
    expect(".o_field_widget[name=partner_id] input").toHaveCount(1);
    expect(".o_crm_offline_limited").toHaveCount(0);
    expect(unavailable("Archive")).toHaveCount(0);
});

test("input typed before the connection dropped is kept and saved after reconnecting", async () => {
    const setOffline = mockOffline();
    attachStore();
    onRpc("crm.lead", "web_save", ({ args }) => {
        expect.step(`saved ${args[1].email_from}`);
    });
    await mountView(FORM);
    await contains(".o_field_widget[name=email_from] input").edit("bob@acme.test");
    await setOffline(true);
    // read-only offline, the typed value still shown
    expect(".o_field_widget[name=email_from]").toHaveText("bob@acme.test");
    await contains(".o_form_button_save").click();
    await animationFrame();
    expect(".o_notification").toHaveText(
        "These changes need a connection: Email. Your input is kept."
    );
    expect.verifySteps([]);

    await setOffline(false);
    expect(".o_field_widget[name=email_from] input").toHaveValue("bob@acme.test");
    await contains(".o_form_button_save").click();
    expect.verifySteps(["saved bob@acme.test"]);
});

// -----------------------------------------------------------------------------
// Legacy queue
// -----------------------------------------------------------------------------

test("lead actions never go to Odoo's legacy offline queue", async () => {
    mockOffline();
    attachStore();
    await mountView(FORM);
    const offline = getService(OfflinePlugin);
    for (const [method, message] of [
        ["web_unlink", "Deleting a lead needs a connection."],
        ["action_archive", "Archiving a lead needs a connection."],
        ["action_unarchive", "Restoring an archived lead needs a connection."],
    ]) {
        expect(() => offline.scheduleORM("crm.lead", method, [[1]], {})).toThrow(message);
    }
    expect(Object.keys(offline._ormToSync())).toEqual([]);

    // shown as a notification, not as an error (AC-OFF-006.2)
    const notified = [];
    const env = { services: { notification: { add: (...args) => notified.push(args) } } };
    const error = new CrmOfflineConnectionRequired("Deleting a lead needs a connection.");
    expect(crmOfflineConnectionRequiredHandler(env, error, error)).toBe(true);
    expect(notified).toEqual([["Deleting a lead needs a connection.", { type: "warning" }]]);
    expect(crmOfflineConnectionRequiredHandler(env, new Error("x"), new Error("x"))).toBe(false);
});

// -----------------------------------------------------------------------------
// Kanban and list
// -----------------------------------------------------------------------------

test("offline, the pipeline can't create leads and a card's delete explains why", async () => {
    visited();
    const setOffline = mockOffline();
    attachStore();
    await mountView(KANBAN);
    await setOffline(true);
    expect(".o-kanban-button-new").toHaveAttribute("disabled");
    expect(".o_kanban_quick_add").toHaveAttribute("disabled");

    await contains(".o_kanban_record:first .o_delete").click();
    await animationFrame();
    expect(".o_notification").toHaveText("Deleting a lead needs a connection.");
    expect(".modal").toHaveCount(0); // no confirmation first
    expect(".o_kanban_record:not(.o_kanban_ghost)").toHaveCount(2);
    expect(Object.keys(getService(OfflinePlugin)._ormToSync())).toEqual([]);

    await setOffline(false);
    expect(".o-kanban-button-new").not.toHaveAttribute("disabled");
});

test("offline, the lead list can't create, archive or delete", async () => {
    visited();
    const setOffline = mockOffline();
    attachStore();
    await mountView({
        type: "list",
        resModel: "crm.lead",
        actionMenus: {},
        arch: `<list><field name="name"/><field name="active" column_invisible="1"/></list>`,
    });
    await contains(".o_data_row:first .o_list_record_selector input").click();
    await setOffline(true);
    expect(".o_list_button_add").toHaveAttribute("disabled");
    await toggleActionMenu();
    expect(unavailable("Archive")).toHaveCount(1);
    expect(unavailable("Delete")).toHaveCount(1);
});

// -----------------------------------------------------------------------------
// Unchanged elsewhere
// -----------------------------------------------------------------------------

test("without CRM offline data, and for other models, Odoo's offline behaviour is unchanged", async () => {
    visited();
    const setOffline = mockOffline();
    await mountView(FORM);
    await setOffline(true);
    // not attached: Odoo's defaults
    expect(".o_field_widget[name=email_from] input").toHaveCount(1);
    expect(".o_crm_offline_limited").toHaveCount(0);
    await toggleActionMenu();
    expect(".o_menu_item:text(Archive)").toHaveCount(1);
    expect(unavailable("Archive")).toHaveCount(0);

    // attached, another model: unchanged
    await setOffline(false);
    attachStore();
    await mountView({
        type: "form",
        resModel: "res.partner",
        resId: serverState.partnerId,
        actionMenus: {},
        arch: `<form><field name="name"/><field name="email"/></form>`,
    });
    await setOffline(true);
    expect(".o_form_view:last .o_field_widget[name=email] input").toHaveCount(1);
});
