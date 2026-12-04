import { _t } from "@web/core/l10n/translation";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import { registry } from "@web/core/registry";
import { patch } from "@web/core/utils/patch";
import { Field } from "@web/views/fields/field";
import { FormController } from "@web/views/form/form_controller";
import { KanbanController } from "@web/views/kanban/kanban_controller";
import { KanbanRecord } from "@web/views/kanban/kanban_record";
import { ListController } from "@web/views/list/list_controller";
import { OFFLINE_LEAD_FIELDS } from "./crm_offline_leads";
import { crmOfflineReads } from "./crm_offline_reads";

/** A lead action that only the server can do was attempted offline. */
export class CrmOfflineConnectionRequired extends Error {
    constructor(message) {
        super(message);
        this.name = "CrmOfflineConnectionRequired";
    }
}

// Record actions Odoo would queue offline, by the method it would queue.
const KANBAN_ACTIONS = {
    archive: "action_archive",
    unarchive: "action_unarchive",
    delete: "web_unlink",
};

/**
 * Server-only CRM actions while offline (REQ-OFF-006, #CrmOfflineAdapter):
 * for leads, while CRM offline data is attached, only the operations the
 * offline commands support stay available (lead fields and stage, notes,
 * activities); everything else is shown as unavailable, explains that it
 * needs a connection when attempted, and is available again on reconnect.
 * Other models keep Odoo's offline behaviour.
 */
export const crmOfflineGating = {
    active(resModel) {
        return resModel === "crm.lead" && Boolean(crmOfflineReads.snapshots);
    },

    message(method) {
        switch (method) {
            case "web_unlink":
                return _t("Deleting a lead needs a connection.");
            case "action_archive":
                return _t("Archiving a lead needs a connection.");
            case "action_unarchive":
                return _t("Restoring an archived lead needs a connection.");
        }
        return _t("This action needs a connection.");
    },
};

// Odoo queues some record actions in its legacy offline queue (plaintext,
// replayed by whoever signs in next): never for leads, whatever the path
// (menu, card, keyboard shortcut, code).
patch(OfflinePlugin.prototype, {
    scheduleORM(model, method) {
        if (crmOfflineGating.active(model)) {
            throw new CrmOfflineConnectionRequired(crmOfflineGating.message(method));
        }
        return super.scheduleORM(...arguments);
    },
});

export function crmOfflineConnectionRequiredHandler(env, error, originalError) {
    if (!(originalError instanceof CrmOfflineConnectionRequired)) {
        return false;
    }
    env.services.notification.add(originalError.message, { type: "warning" });
    return true;
}

registry
    .category("error_handlers")
    .add("crmOfflineConnectionRequired", crmOfflineConnectionRequiredHandler, { sequence: 1 });

// Shown as unavailable: archive, restore and delete in the action menus, and
// creating a lead (New, quick create). One patch object per class: `super`
// is bound to the object it is written in.
for (const Controller of [FormController, KanbanController, ListController]) {
    patch(Controller.prototype, {
        getStaticActionMenuItems() {
            const items = super.getStaticActionMenuItems(...arguments);
            if (crmOfflineGating.active(this.props.resModel)) {
                for (const key of ["archive", "unarchive", "delete"]) {
                    if (items[key]) {
                        items[key] = { ...items[key], availableOffline: false };
                    }
                }
            }
            return items;
        },

        get isNewButtonAvailableOffline() {
            return (
                !crmOfflineGating.active(this.props.resModel) && super.isNewButtonAvailableOffline
            );
        },
    });
}

patch(FormController.prototype, {
    /** The lead form says that only some changes can be made offline. */
    get crmOfflineLimited() {
        return this.offlinePlugin.isOffline() && crmOfflineGating.active(this.props.resModel);
    },
});

// Lead fields other than the six offline fields are read-only offline.
patch(Field.prototype, {
    get crmOfflineLocked() {
        const { record, name } = this.props;
        return (
            this.offlinePlugin.isOffline() &&
            crmOfflineGating.active(record?.resModel) &&
            !OFFLINE_LEAD_FIELDS.has(name)
        );
    },

    get crmOfflineTooltip() {
        return this.crmOfflineLocked ? _t("Changing this needs a connection.") : false;
    },

    get fieldComponentProps() {
        const props = super.fieldComponentProps;
        return this.crmOfflineLocked ? { ...props, readonly: true } : props;
    },
});

// A card's archive, restore or delete explains at once instead of asking to
// confirm and then failing.
patch(KanbanRecord.prototype, {
    triggerAction(params) {
        const method = KANBAN_ACTIONS[params?.type];
        if (
            method &&
            this.offlinePlugin.isOffline() &&
            crmOfflineGating.active(this.props.record.resModel)
        ) {
            this.notification.add(crmOfflineGating.message(method), { type: "warning" });
            return;
        }
        return super.triggerAction(...arguments);
    },
});
