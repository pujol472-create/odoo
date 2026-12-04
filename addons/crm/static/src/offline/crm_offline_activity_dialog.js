import { Component, proxy, t, useProps } from "@odoo/owl";
import { Dialog } from "@web/core/dialog/dialog";
import { _t } from "@web/core/l10n/translation";

/**
 * Schedule or edit a lead activity while offline. Only the activity types
 * and assignees already loaded on this device can be chosen; the server
 * checks them again when the change syncs.
 */
export class CrmOfflineActivityDialog extends Component {
    static template = "crm.OfflineActivityDialog";
    static components = { Dialog };
    props = useProps({
        close: t.function(),
        types: t.array(),
        users: t.array(),
        activity: t.object().optional(),
        defaultActivityTypeId: t.number().optional(),
        defaultUserId: t.number().optional(),
        validate: t.function(),
        save: t.function(),
    });

    setup() {
        const current = this.props.activity;
        this.state = proxy({
            activity_type_id:
                current?.activity_type_id ||
                this.props.defaultActivityTypeId ||
                this.props.types[0]?.id ||
                false,
            summary: current?.summary || "",
            date_deadline: current?.date_deadline || luxon.DateTime.now().toISODate(),
            user_id: current?.user_id || this.props.defaultUserId || false,
            note: current ? this.textOf(current.note) : "",
            errors: {},
            saving: false,
        });
    }

    get title() {
        return this.props.activity
            ? _t("Edit activity (offline)")
            : _t("Schedule activity (offline)");
    }

    userLabel(user) {
        return user.name || user.partner_id?.name || user.display_name || String(user.id);
    }

    textOf(html) {
        const div = document.createElement("div");
        div.innerHTML = html || "";
        return div.textContent;
    }

    values() {
        const note = this.state.note.trim();
        const div = document.createElement("div");
        div.textContent = note;
        return {
            activity_type_id: Number(this.state.activity_type_id) || false,
            summary: this.state.summary.trim(),
            date_deadline: this.state.date_deadline,
            user_id: Number(this.state.user_id) || false,
            note: note ? `<p>${div.innerHTML}</p>` : "",
        };
    }

    async onSave() {
        const values = this.values();
        const errors = this.props.validate(values);
        this.state.errors = errors;
        if (Object.keys(errors).length) {
            return;
        }
        this.state.saving = true;
        try {
            await this.props.save(values);
        } catch (error) {
            this.state.saving = false;
            if (error?.name === "CrmOfflineNotSavedError") {
                // not saved on this device: keep the dialog and the input
                this.state.errors = { save: error.message };
                return;
            }
            throw error;
        }
        this.props.close();
    }
}
