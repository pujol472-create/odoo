import { signal } from "@odoo/owl";
import { serializeDate } from "@web/core/l10n/dates";
import { _t } from "@web/core/l10n/translation";
import { ConnectionLostError } from "@web/core/network/rpc";
import { LocalSaveError, StoreLockedError } from "@web/core/offline/protected_store";
import { patch } from "@web/core/utils/patch";
import { DynamicList } from "@web/model/relational_model/dynamic_list";
import { Record } from "@web/model/relational_model/record";
import { StatusBarField } from "@web/views/fields/statusbar/statusbar_field";
import { FormController } from "@web/views/form/form_controller";
import { KanbanRecord } from "@web/views/kanban/kanban_record";
import { crmOfflineReads } from "./crm_offline_reads";

// Lead fields a rep may change offline (Confirmed Design Boundaries); contact,
// salesperson, tags and everything else stay online-only.
export const OFFLINE_LEAD_FIELDS = new Set([
    "name",
    "description",
    "expected_revenue",
    "date_deadline",
    "priority",
    "stage_id",
]);

/**
 * Offline edits of existing leads (#CrmOfflineAdapter, write side).
 *
 * When a lead save loses the connection, the change is recorded as a
 * durable `lead_write` command in the owner's protected store (instead of the
 * legacy plaintext queue) and only then shown as done locally, marked as
 * pending server validation.
 */
export const crmOfflineLeads = {
    /** ids of the leads with changes not yet synced */
    pending: signal(new Set()),
    /** ids of the leads with a change held for the rep's review (conflict, failed) */
    review: signal(new Set()),

    /** The attached owner store, locked or not. */
    get store() {
        return crmOfflineReads.snapshots?.store || null;
    },

    /** Rebuild the pending marks from the store (attach, after a sync run). */
    async refreshPending(store = this.store) {
        if (!store || store.locked) {
            this.pending.set(new Set());
            this.review.set(new Set());
            return;
        }
        const commands = (await store.listCommands().catch(() => [])).filter(
            (c) => leadOf(c.target) && c.status !== "discarded"
        );
        this.pending.set(new Set(commands.map((c) => leadOf(c.target))));
        this.review.set(
            new Set(
                commands
                    .filter((c) => c.status === "conflict" || c.status === "failed")
                    .map((c) => leadOf(c.target))
            )
        );
    },

    isPending(leadId) {
        return this.pending().has(leadId);
    },

    needsReview(leadId) {
        return this.review().has(leadId);
    },

    /**
     * Record the record's unsaved changes as a pending offline change.
     *
     * @param {Record} record a `crm.lead` record whose save lost the connection
     * @returns {Promise<boolean>} whether the change is saved on this device
     */
    async saveLeadEdit(record) {
        const store = this.store;
        const notify = (message, type = "warning") =>
            record.model.notification.add(message, { type });
        if (!record.resId) {
            notify(_t("Creating a lead needs a connection. Your input is kept."));
            return false;
        }
        const names = Object.keys(record._changes).filter((name) => name !== "id");
        const payload = record._getChanges(pick(record._changes, names));
        const baseline = record._getChanges(pick(record._values, names));
        // fields set to their own value (e.g. partner sync) are not changes
        for (const name of Object.keys(payload)) {
            if (JSON.stringify(payload[name]) === JSON.stringify(baseline[name] ?? false)) {
                delete payload[name];
            }
        }
        const fields = Object.keys(payload);
        if (!fields.length) {
            record._commitSave();
            return true;
        }
        const online = fields.filter((name) => !OFFLINE_LEAD_FIELDS.has(name));
        if (online.length) {
            const labels = online.map((name) => record.fields[name]?.string || name).join(", ");
            notify(
                _t("These changes need a connection: %(fields)s. Your input is kept.", {
                    fields: labels,
                })
            );
            return false;
        }
        let command;
        try {
            if (!store || store.locked) {
                throw new StoreLockedError();
            }
            const previous = (await store.listCommands())
                .filter(
                    (c) =>
                        c.operation === "lead_write" &&
                        c.target?.id === record.resId &&
                        c.status !== "discarded"
                )
                .at(-1);
            command = await store.addCommand({
                operation: "lead_write",
                target: { model: "crm.lead", id: record.resId },
                payload,
                baseline: pick(baseline, fields),
                dependencies: previous ? [previous.command_id] : [],
                companies: record.context.allowed_company_ids || [],
                // the name the rep saw, for the review
                local: { label: record._values.display_name || record._values.name || "" },
            });
        } catch (error) {
            if (!(error instanceof LocalSaveError || error instanceof StoreLockedError)) {
                throw error;
            }
            notify(
                _t("This change could not be saved on this device. Your input is kept."),
                "danger"
            );
            return false;
        }
        // Durable: now show it as done locally, pending server validation.
        const shown = Object.fromEntries(
            fields.map((name) => [name, readValue(record.fields[name], record._changes[name])])
        );
        await crmOfflineReads.snapshots?.setLocalChanges(record.resId, shown).catch(() => {});
        record._commitSave();
        this.pending.set(new Set([...this.pending(), record.resId]));
        return Boolean(command);
    },
};

/** The lead a command is about: its target, or the lead of an activity. */
export function leadOf(target) {
    return target?.model === "crm.lead" ? target.id : target?.lead_id || null;
}

function pick(object, keys) {
    return Object.fromEntries(keys.filter((key) => key in object).map((key) => [key, object[key]]));
}

/** A record value in the format views read (`web_read`). */
function readValue(field, value) {
    if (!value) {
        return value ?? false;
    }
    if (field?.type === "many2one") {
        return { id: value.id, display_name: value.display_name };
    }
    if (field?.type === "date") {
        return serializeDate(value);
    }
    if (field?.type === "html") {
        return String(value);
    }
    return value;
}

// While CRM offline data is attached, lead saves never go to the legacy
// plaintext queue: they are stored protected, or refused.
const isOfflineLead = (resModel) => resModel === "crm.lead" && Boolean(crmOfflineLeads.store);

patch(Record.prototype, {
    _offlineSave() {
        if (!isOfflineLead(this.resModel)) {
            return super._offlineSave(...arguments);
        }
        const saved = crmOfflineLeads.saveLeadEdit(this);
        this._crmOfflineSave = saved;
        return saved;
    },
});

patch(DynamicList.prototype, {
    async _saveRecords(records) {
        const result = await super._saveRecords(...arguments);
        const saves = records.map((record) => record._crmOfflineSave).filter(Boolean);
        if (!saves.length) {
            return result;
        }
        records.forEach((record) => (record._crmOfflineSave = undefined));
        if ((await Promise.all(saves)).every(Boolean)) {
            return result;
        }
        // Not saved on this device: drop the move (the caller puts the cards back).
        records.forEach((record) => record._discard());
        return false;
    },

    async _resequence() {
        try {
            return await super._resequence(...arguments);
        } catch (error) {
            // The order of the cards is not kept offline.
            if (this.resModel === "crm.lead" && error instanceof ConnectionLostError) {
                return;
            }
            throw error;
        }
    },
});

patch(FormController.prototype, {
    get crmOfflinePendingSync() {
        const root = this.model.root;
        return (
            root?.resModel === "crm.lead" &&
            crmOfflineLeads.isPending(root.resId) &&
            !crmOfflineLeads.needsReview(root.resId)
        );
    },
});

patch(StatusBarField.prototype, {
    /** A lead's stage can be changed offline from the form's status bar. */
    get crmOfflineStageAvailable() {
        const { record, name } = this.props;
        return isOfflineLead(record.resModel) && name === "stage_id";
    },
});

patch(KanbanRecord.prototype, {
    getCardClasses() {
        const classes = super.getCardClasses(...arguments);
        const { record } = this.props;
        if (record?.resModel !== "crm.lead" || !crmOfflineLeads.isPending(record.resId)) {
            return classes;
        }
        return crmOfflineLeads.needsReview(record.resId)
            ? `${classes} o_crm_offline_pending o_crm_offline_needs_review`
            : `${classes} o_crm_offline_pending`;
    },
});
