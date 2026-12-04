import { markup, signal } from "@odoo/owl";
import { Chatter } from "@mail/chatter/web_portal_project/chatter";
import { Activity } from "@mail/core/common/activity_model";
import { Composer } from "@mail/core/common/composer";
import { Message } from "@mail/core/common/message";
import { Store } from "@mail/core/common/store_service";
import { Thread } from "@mail/core/common/thread_model";
// patch on top of the web chatter/activity behaviour
import "@mail/chatter/web/thread_model_patch";
import { Activity as ActivityView } from "@mail/core/web/activity";
import "@mail/core/web/activity_model_patch";
import { ActivityMarkAsDone } from "@mail/core/web/activity_markasdone_popover";
import "@mail/core/web/store_service_patch";
import { browser } from "@web/core/browser/browser";
import { emojiLoader } from "@web/core/emoji_picker/emoji_loader";
import { serializeDateTime } from "@web/core/l10n/dates";
import { _t } from "@web/core/l10n/translation";
import { ConnectionLostError } from "@web/core/network/rpc";
import { LocalSaveError, StoreLockedError } from "@web/core/offline/protected_store";
import { registry } from "@web/core/registry";
import { patch } from "@web/core/utils/patch";
import { CrmOfflineActivityDialog } from "./crm_offline_activity_dialog";
import { crmOfflineLeads } from "./crm_offline_leads";
import { crmOfflineReads, plainStoreData } from "./crm_offline_reads";

const { DateTime } = luxon;

const MAIL_OPERATIONS = new Set([
    "note_post",
    "activity_schedule",
    "activity_write",
    "activity_done",
]);
const ACTIVITY_FIELDS = ["activity_type_id", "summary", "note", "date_deadline", "user_id"];

/** A note or activity change that is not saved on this device; the input is kept. */
export class CrmOfflineNotSavedError extends Error {
    constructor(message, type = "warning") {
        super(message);
        this.name = "CrmOfflineNotSavedError";
        this.type = type;
    }
}

// command id -> { message?: Message, activity?: Activity } shown until synced
const projections = new Map();

function escape(text) {
    const div = document.createElement("div");
    div.textContent = text;
    return div.innerHTML;
}

/**
 * Offline internal notes and activities on leads (#CrmOfflineAdapter, Mail):
 * each action is recorded as a durable command, then shown at once as
 * pending; after sync, the chatter is reloaded from the server.
 */
export const crmOfflineMail = {
    /** localIds of the notes and activities shown as "Pending sync". */
    pendingSync: signal(new Set()),

    /** The attached owner store, locked or not. */
    get store() {
        return crmOfflineReads.snapshots?.store || null;
    },

    appliesTo(model) {
        return model === "crm.lead" && Boolean(this.store);
    },

    isOffline(mailStore) {
        return Boolean(mailStore?.env?.services?.offline?.offline);
    },

    /** A projected activity scheduled offline, not yet on the server. */
    localRef(activity) {
        for (const [commandId, projection] of projections) {
            if (projection.activity?.eq?.(activity) || projection.activity === activity) {
                return commandId;
            }
        }
        return null;
    },

    isPendingSync(record) {
        return Boolean(record) && this.pendingSync().has(record.localId);
    },

    _markPending(record, pending = true) {
        const keys = new Set(this.pendingSync());
        if (pending) {
            keys.add(record.localId);
        } else {
            keys.delete(record.localId);
        }
        this.pendingSync.set(keys);
    },

    // -------------------------------------------------------------------------
    // Commands
    // -------------------------------------------------------------------------

    async _add(values) {
        const store = this.store;
        try {
            if (!store || store.locked) {
                throw new StoreLockedError();
            }
            const leadId =
                values.target.model === "crm.lead" ? values.target.id : values.target.lead_id;
            const lead = this.mailStore?.["mail.thread"].get({ model: "crm.lead", id: leadId });
            // the name the rep saw, for the review
            const command = await store.addCommand({
                ...values,
                local: { label: lead?.display_name || "" },
            });
            if (leadId) {
                crmOfflineLeads.pending.set(new Set([...crmOfflineLeads.pending(), leadId]));
            }
            return command;
        } catch (error) {
            if (error instanceof LocalSaveError || error instanceof StoreLockedError) {
                throw new CrmOfflineNotSavedError(
                    _t("This change could not be saved on this device. Your input is kept."),
                    "danger"
                );
            }
            throw error;
        }
    },

    /** Earlier pending commands on the same activity: they must apply first. */
    async _activityDependencies(activity) {
        const localRef = this.localRef(activity);
        const commands = (await this.store.listCommands()).filter(
            (c) =>
                c.status !== "discarded" &&
                (c.command_id === localRef ||
                    (c.target?.model === "mail.activity" &&
                        (localRef ? c.target.local_ref === localRef : c.target.id === activity.id)))
        );
        return { localRef, previous: commands };
    },

    _activityTarget(activity, localRef) {
        return localRef
            ? { model: "mail.activity", local_ref: localRef, lead_id: activity.res_id }
            : { model: "mail.activity", id: activity.id, lead_id: activity.res_id };
    },

    // -------------------------------------------------------------------------
    // Notes
    // -------------------------------------------------------------------------

    async postNote(thread, body, postData = {}) {
        postData = { attachments: [], mentionedPartners: [], mentionedRoles: [], ...postData };
        if (!postData.isNote) {
            throw new CrmOfflineNotSavedError(
                _t("Sending a message needs a connection. You can log a note instead.")
            );
        }
        if (postData.attachments?.length) {
            throw new CrmOfflineNotSavedError(_t("Attachments need a connection."));
        }
        const params = await this._notePostParams(thread, body, postData);
        const html = String(params.post_data?.body ?? body ?? "");
        const command = await this._add({
            operation: "note_post",
            target: { model: "crm.lead", id: thread.id },
            payload: { body: html, partner_ids: params.post_data?.partner_ids || [] },
        });
        return this._projectNote(thread, command);
    },

    /**
     * The note's post parameters, as Odoo computes them. Odoo turns emoji
     * shortcodes into emojis with data it loads on first use, and waits for
     * it forever when it can't be loaded (offline after a restart, or before
     * any message was posted in this tab): then keep the text as typed.
     */
    async _notePostParams(thread, body, postData) {
        if (!emojiLoader.loaded) {
            const timeout = new Promise((resolve) => browser.setTimeout(resolve, 3000));
            await Promise.race([
                emojiLoader.loadEmojiBundle().then(
                    () => emojiLoader.load(),
                    () => null
                ),
                timeout,
            ]);
        }
        if (emojiLoader.loaded) {
            return thread.store.getMessagePostParams({ body, postData, thread });
        }
        const mentions = thread.store.getMentionsFromText(body, {
            mentionedPartners: postData.mentionedPartners,
            mentionedRoles: postData.mentionedRoles,
            thread,
        });
        return {
            post_data: { body, partner_ids: mentions?.partners.map((partner) => partner.id) ?? [] },
        };
    },

    _projectNote(thread, command, text = command.payload.body) {
        const store = thread.store;
        const message = store["mail.message"].insert({
            id: store.getNextTemporaryId(),
            body: markup(text),
            model: "crm.lead",
            res_id: thread.id,
            thread,
            message_type: "comment",
            subtype_id: store.mt_note,
            author_id: store.self_user?.partner_id,
            date: serializeDateTime(DateTime.fromISO(command.created_at || DateTime.now().toISO())),
            isPending: true,
        });
        thread.messages.push(message);
        projections.set(command.command_id, { ...projections.get(command.command_id), message });
        this._markPending(message);
        return message;
    },

    // -------------------------------------------------------------------------
    // Activities
    // -------------------------------------------------------------------------

    /** Activity types and assignees already loaded on this device. */
    choices(mailStore) {
        const types = [...mailStore["mail.activity.type"].records.values()]
            .filter((type) => type.id > 0 && type.name)
            .sort((a, b) => a.name.localeCompare(b.name));
        const users = new Map();
        if (mailStore.self_user) {
            users.set(mailStore.self_user.id, mailStore.self_user);
        }
        for (const activity of mailStore["mail.activity"].records.values()) {
            if (activity.user_id?.id > 0) {
                users.set(activity.user_id.id, activity.user_id);
            }
        }
        return { types, users: [...users.values()] };
    },

    /** Local checks before a schedule or an edit is accepted (AC-OFF-003.2). */
    validate(values, { requireAll }) {
        const errors = {};
        if ((requireAll || "activity_type_id" in values) && !values.activity_type_id) {
            errors.activity_type_id = _t("Choose an activity type.");
        }
        if (requireAll || "date_deadline" in values) {
            if (!values.date_deadline || !DateTime.fromISO(values.date_deadline).isValid) {
                errors.date_deadline = _t("Enter a valid due date.");
            }
        }
        return errors;
    },

    async scheduleActivity(mailStore, leadId, values) {
        const command = await this._add({
            operation: "activity_schedule",
            target: { model: "crm.lead", id: leadId },
            payload: values,
        });
        const thread = mailStore["mail.thread"].insert({ model: "crm.lead", id: leadId });
        return this._projectActivity(thread, command);
    },

    _projectActivity(thread, command) {
        const store = thread.store;
        const { payload } = command;
        const activity = store["mail.activity"].insert({
            id: store.getNextTemporaryId(),
            res_id: thread.id,
            res_model: "crm.lead",
            activity_type_id: payload.activity_type_id,
            summary: payload.summary || "",
            note: markup(payload.note || ""),
            date_deadline: payload.date_deadline,
            user_id: payload.user_id || store.self_user?.id,
            can_write: true,
        });
        thread.activities.add(activity);
        projections.set(command.command_id, { ...projections.get(command.command_id), activity });
        this._markPending(activity);
        return activity;
    },

    async editActivity(activity, values) {
        const changed = Object.fromEntries(
            Object.entries(values).filter(([name, value]) => value !== this._value(activity, name))
        );
        if (!Object.keys(changed).length) {
            return activity;
        }
        const { localRef, previous } = await this._activityDependencies(activity);
        await this._add({
            operation: "activity_write",
            target: this._activityTarget(activity, localRef),
            payload: changed,
            baseline: Object.fromEntries(
                Object.keys(changed).map((name) => [name, this._value(activity, name)])
            ),
            dependencies: previous.map((c) => c.command_id),
        });
        this._applyActivity(activity, changed);
        return activity;
    },

    async completeActivity(activity, attachmentIds = []) {
        if (attachmentIds.length) {
            throw new CrmOfflineNotSavedError(_t("Attachments need a connection."));
        }
        const { localRef, previous } = await this._activityDependencies(activity);
        if (previous.some((c) => c.operation === "activity_done")) {
            return; // already completed offline: one completion
        }
        const command = await this._add({
            operation: "activity_done",
            target: this._activityTarget(activity, localRef),
            payload: { feedback: activity.feedback || "" },
            dependencies: previous.map((c) => c.command_id),
        });
        this._projectDone(activity, command);
    },

    _projectDone(activity, command) {
        const thread = activity.store["mail.thread"].get({
            model: "crm.lead",
            id: activity.res_id,
        });
        const label = activity.activity_type_id?.name || activity.summary || _t("Activity");
        const feedback = command.payload.feedback ? `: ${escape(command.payload.feedback)}` : "";
        if (thread && !projections.get(command.command_id)?.message?.exists?.()) {
            this._projectNote(thread, command, `<p>${escape(label)} ${_t("done")}${feedback}</p>`);
        }
        this._markPending(activity, false);
        activity.remove({ broadcast: false });
    },

    _value(activity, name) {
        const value = activity[name];
        if (name === "activity_type_id" || name === "user_id") {
            return value?.id || false;
        }
        if (name === "date_deadline") {
            return value?.toISODate?.() || value || false;
        }
        if (name === "note") {
            return value ? String(value) : "";
        }
        return value ?? false;
    },

    _applyActivity(activity, values) {
        for (const [name, value] of Object.entries(values)) {
            activity[name] = name === "note" ? markup(value || "") : value;
        }
        this._markPending(activity);
    },

    openActivityDialog(mailStore, { leadId, activity, defaultActivityTypeId } = {}) {
        const { types, users } = this.choices(mailStore);
        if (!types.length) {
            mailStore.env.services.notification.add(
                _t(
                    "Scheduling an activity needs a connection: no activity type is available offline."
                ),
                { type: "warning" }
            );
            return Promise.resolve();
        }
        return new Promise((resolve) => {
            mailStore.env.services.dialog.add(
                CrmOfflineActivityDialog,
                {
                    types,
                    users,
                    activity: activity && {
                        activity_type_id: this._value(activity, "activity_type_id"),
                        summary: activity.summary || "",
                        date_deadline: this._value(activity, "date_deadline"),
                        user_id: this._value(activity, "user_id"),
                        note: activity.note ? String(activity.note) : "",
                    },
                    defaultActivityTypeId,
                    defaultUserId: mailStore.self_user?.id,
                    validate: (values) => this.validate(values, { requireAll: !activity }),
                    save: (values) =>
                        activity
                            ? this.editActivity(activity, values)
                            : this.scheduleActivity(mailStore, leadId, values),
                },
                { onClose: resolve }
            );
        });
    },

    // -------------------------------------------------------------------------
    // Snapshots, restore and reconcile
    // -------------------------------------------------------------------------

    saveActivities(thread) {
        const data = {};
        const activityIds = [];
        for (const activity of thread.activities) {
            if (activity.id > 0 && !this.localRef(activity)) {
                activityIds.push(activity.id);
                for (const [model, records] of Object.entries(
                    plainStoreData(activity.toData({ depth: true }))
                )) {
                    data[model] = [...(data[model] || []), ...[].concat(records)];
                }
            }
        }
        crmOfflineReads.snapshots?.saveActivities(thread.id, { data, activityIds }).catch(() => {});
    },

    async restoreActivities(thread) {
        const saved = await crmOfflineReads.snapshots?.readActivities(thread.id).catch(() => null);
        if (!saved) {
            return;
        }
        thread.store.insert(structuredClone(saved.data));
        for (const id of saved.activityIds) {
            const activity = thread.store["mail.activity"].get(id);
            if (activity) {
                thread.activities.add(activity);
            }
        }
    },

    /** Show again the pending notes and activity changes of a lead (reload, restart). */
    async restorePending(thread, { notes = true, activities = true } = {}) {
        const store = this.store;
        if (!store || store.locked) {
            return;
        }
        const commands = (await store.listCommands().catch(() => [])).filter(
            (c) =>
                MAIL_OPERATIONS.has(c.operation) &&
                c.status !== "discarded" &&
                (c.target?.model === "crm.lead" ? c.target.id : c.target?.lead_id) === thread.id
        );
        for (const command of commands) {
            const shown = projections.get(command.command_id);
            if (notes && shown?.message?.exists?.()) {
                if (!thread.messages.includes(shown.message)) {
                    // cleared with the message list: show the same pending note again
                    thread.messages.push(shown.message);
                }
            } else if (notes && command.operation === "note_post") {
                this._projectNote(thread, command);
            }
            if (!activities) {
                continue;
            }
            if (command.operation === "activity_schedule" && !shown?.activity?.exists?.()) {
                this._projectActivity(thread, command);
            }
            const target = this._restoredTarget(thread, command.target);
            if (command.operation === "activity_write" && target) {
                this._applyActivity(target, command.payload);
            }
            if (command.operation === "activity_done" && target) {
                this._projectDone(target, command);
            }
        }
    },

    _restoredTarget(thread, target) {
        if (target?.model !== "mail.activity") {
            return null;
        }
        const activity = target.local_ref
            ? projections.get(target.local_ref)?.activity
            : thread.store["mail.activity"].get(target.id);
        return activity?.exists?.() ? activity : null;
    },

    /**
     * After sync (applied or expired) or the rep's review: drop what was shown
     * locally, reload the lead's chatter.
     */
    onResult(command, reply, mailStore) {
        // a conflict stays shown as pending until it is reviewed
        if (!MAIL_OPERATIONS.has(command.operation) || reply?.outcome === "conflict") {
            return;
        }
        const shown = projections.get(command.command_id);
        projections.delete(command.command_id);
        const edited =
            command.target.model === "mail.activity" &&
            command.target.id &&
            mailStore?.["mail.activity"].get(command.target.id);
        for (const record of [shown?.message, shown?.activity, edited]) {
            if (record) {
                this._markPending(record, false);
            }
        }
        shown?.message?.delete?.();
        if (shown?.activity?.exists?.()) {
            shown.activity.remove({ broadcast: false });
        }
        const leadId =
            command.target.model === "crm.lead" ? command.target.id : command.target.lead_id;
        const thread = mailStore?.["mail.thread"].get({ model: "crm.lead", id: leadId });
        thread?.fetchThreadData?.(["activities", "messages"]);
    },
};

patch(Thread.prototype, {
    async post(body, postData = {}) {
        if (!crmOfflineMail.appliesTo(this.model) || !this.id) {
            return super.post(...arguments);
        }
        if (!crmOfflineMail.isOffline(this.store)) {
            try {
                return await super.post(...arguments);
            } catch (error) {
                if (!(error instanceof ConnectionLostError)) {
                    throw error;
                }
            }
        }
        crmOfflineMail.mailStore = this.store;
        return crmOfflineMail.postNote(this, body, postData);
    },

    async fetchNewMessages() {
        await super.fetchNewMessages(...arguments);
        if (crmOfflineMail.appliesTo(this.model) && this.id) {
            crmOfflineMail.mailStore = this.store;
            await crmOfflineMail.restorePending(this, { activities: false });
        }
    },

    async fetchThreadData(requestList = []) {
        if (!crmOfflineMail.appliesTo(this.model) || !this.id) {
            return super.fetchThreadData(...arguments);
        }
        crmOfflineMail.mailStore = this.store;
        let lost = false;
        try {
            await super.fetchThreadData(...arguments);
        } catch (error) {
            if (!(error instanceof ConnectionLostError)) {
                throw error;
            }
            lost = true;
        }
        if (requestList.includes("activities")) {
            if (lost) {
                await crmOfflineMail.restoreActivities(this);
            } else {
                crmOfflineMail.saveActivities(this);
            }
            await crmOfflineMail.restorePending(this, { notes: false });
        }
    },
});

patch(Activity.prototype, {
    _crmOffline() {
        return (
            crmOfflineMail.appliesTo(this.res_model) &&
            (crmOfflineMail.isOffline(this.store) || Boolean(crmOfflineMail.localRef(this)))
        );
    },

    async markAsDone(attachmentIds = []) {
        if (!crmOfflineMail.appliesTo(this.res_model)) {
            return super.markAsDone(...arguments);
        }
        if (!this._crmOffline()) {
            try {
                return await super.markAsDone(...arguments);
            } catch (error) {
                if (!(error instanceof ConnectionLostError)) {
                    throw error;
                }
            }
        }
        crmOfflineMail.mailStore = this.store;
        return crmOfflineMail.completeActivity(this, attachmentIds);
    },

    async edit() {
        if (!this._crmOffline()) {
            return super.edit(...arguments);
        }
        crmOfflineMail.mailStore = this.store;
        return crmOfflineMail.openActivityDialog(this.store, { activity: this });
    },
});

patch(Store.prototype, {
    async scheduleActivity(resModel, resIds, defaultActivityTypeId) {
        if (
            !crmOfflineMail.appliesTo(resModel) ||
            resIds?.length !== 1 ||
            !crmOfflineMail.isOffline(this)
        ) {
            return super.scheduleActivity(...arguments);
        }
        crmOfflineMail.mailStore = this;
        return crmOfflineMail.openActivityDialog(this, {
            leadId: resIds[0],
            defaultActivityTypeId,
        });
    },
});

patch(Composer.prototype, {
    async processMessage() {
        try {
            return await super.processMessage(...arguments);
        } catch (error) {
            if (!(error instanceof CrmOfflineNotSavedError)) {
                throw error;
            }
            // keep the text; the composer stays usable
            this.state.active = true;
            this.notification.add(error.message, { type: error.type });
        }
    },
});

// Lead chatter controls kept usable offline (crm_offline_mail.xml); the
// generic offline mode disables every other button.
patch(Chatter.prototype, {
    get crmOfflineAvailable() {
        return crmOfflineMail.appliesTo(this.state.thread?.model) && Boolean(this.state.thread?.id);
    },
});

patch(Composer.prototype, {
    get crmOfflineAvailable() {
        return this.props.type === "note" && crmOfflineMail.appliesTo(this.thread?.model);
    },
});

for (const View of [ActivityView, ActivityMarkAsDone]) {
    patch(View.prototype, {
        get crmOfflineAvailable() {
            return crmOfflineMail.appliesTo(this.activity().res_model);
        },
    });
}

// "Pending sync" marks on notes and activities changed offline (AC-OFF-003.3/003.5)
patch(ActivityView.prototype, {
    get crmOfflinePendingSync() {
        return crmOfflineMail.isPendingSync(this.activity());
    },
});

patch(Message.prototype, {
    get crmOfflinePendingSync() {
        return crmOfflineMail.isPendingSync(this.message);
    },
});

export function crmOfflineNotSavedHandler(env, error, originalError) {
    if (!(originalError instanceof CrmOfflineNotSavedError)) {
        return false;
    }
    env.services.notification.add(originalError.message, { type: originalError.type });
    return true;
}

registry
    .category("error_handlers")
    .add("crmOfflineNotSaved", crmOfflineNotSavedHandler, { sequence: 1 });
