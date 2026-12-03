import { deserializeDate, formatDate } from "@web/core/l10n/dates";
import { withExclusiveLock } from "@web/core/offline/offline_keyring";
import { _t } from "@web/core/l10n/translation";
import { formatFloat } from "@web/core/utils/numbers";
import { patch } from "@web/core/utils/patch";
import { FormController } from "@web/views/form/form_controller";
import { crmOfflineLeads, leadOf } from "./crm_offline_leads";
import { crmOfflineMail } from "./crm_offline_mail";
import { crmOfflineReads } from "./crm_offline_reads";
import { syncLockName } from "./crm_offline_sync";

const { DateTime } = luxon;

const PRIORITIES = [
    ["0", _t("Low")],
    ["1", _t("Medium")],
    ["2", _t("High")],
    ["3", _t("Very High")],
];

/** The fields a change can carry, by the model its payload writes. */
const FIELDS = {
    "crm.lead": {
        name: { label: _t("Opportunity"), type: "char", required: true },
        description: { label: _t("Notes"), type: "html" },
        expected_revenue: { label: _t("Expected Revenue"), type: "monetary" },
        date_deadline: { label: _t("Expected Closing"), type: "date" },
        priority: { label: _t("Priority"), type: "selection", selection: PRIORITIES },
        stage_id: { label: _t("Stage"), type: "many2one", relation: "crm.stage", required: true },
    },
    "mail.activity": {
        activity_type_id: {
            label: _t("Activity Type"),
            type: "many2one",
            relation: "mail.activity.type",
            required: true,
        },
        summary: { label: _t("Summary"), type: "char" },
        note: { label: _t("Note"), type: "html" },
        date_deadline: { label: _t("Due Date"), type: "date", required: true },
        user_id: { label: _t("Assigned to"), type: "many2one", relation: "res.users" },
    },
};

/** Statuses the rep has to act on. */
const HELD = new Set(["conflict", "failed"]);

export class CrmOfflineReviewError extends Error {
    constructor(errors) {
        super(Object.values(errors).join(" "));
        this.name = "CrmOfflineReviewError";
        this.errors = errors;
    }
}

function plainText(html) {
    const div = document.createElement("div");
    div.innerHTML = html || "";
    return div.textContent.trim();
}

function escape(text) {
    const div = document.createElement("div");
    div.textContent = text;
    return div.innerHTML;
}

/**
 * Review of the offline changes the server did not apply
 * (#CrmOfflineConflictReview, retained-failure recovery).
 *
 * - A conflict keeps the rep's intent until each conflicting field is
 *   decided: keep the server value (nothing is sent), reapply the offline
 *   value or enter a replacement (a new change, validated by the server).
 * - A failed change is kept, with its reason, until the rep dismisses it.
 * - The changes waiting on a reviewed change are re-issued so they can
 *   sync; independent pending work is never touched.
 */
export const crmOfflineReview = {
    /** The attached `CrmOfflineSyncPlugin` (notices, sync, dialog). */
    plugin: null,

    get store() {
        return crmOfflineReads.snapshots?.store || null;
    },

    fieldsOf(command) {
        return FIELDS[command.operation === "lead_write" ? "crm.lead" : "mail.activity"] || {};
    },

    // -------------------------------------------------------------------------
    // What the rep sees
    // -------------------------------------------------------------------------

    /** A short title naming the change and its lead. */
    title(command) {
        // a lead the rep can no longer access is not named (REQ-OFF-007)
        const lead = command.result?.outcome === "denied" ? null : command.local?.label || null;
        const titles = lead
            ? {
                  lead_write: _t("Edit of “%(lead)s”", { lead }),
                  note_post: _t("Note on “%(lead)s”", { lead }),
                  activity_schedule: _t("Activity scheduled on “%(lead)s”", { lead }),
                  activity_write: _t("Activity edited on “%(lead)s”", { lead }),
                  activity_done: _t("Activity completed on “%(lead)s”", { lead }),
              }
            : {
                  lead_write: _t("Edit of a lead"),
                  note_post: _t("Note on a lead"),
                  activity_schedule: _t("Activity scheduled on a lead"),
                  activity_write: _t("Activity edited on a lead"),
                  activity_done: _t("Activity completed on a lead"),
              };
        return titles[command.operation] || _t("Offline change");
    },

    /** Why the change is not saved on the server. */
    reason(command, byId = new Map()) {
        const result = command.result || {};
        if (command.status === "conflict") {
            if (result.reason === "already_done") {
                return _t("This activity was already completed on the server.");
            }
            return _t("Someone changed this on the server after you viewed it.");
        }
        if (command.status === "failed") {
            const onActivity = command.target?.model === "mail.activity";
            switch (result.outcome) {
                case "missing":
                    return onActivity
                        ? _t("The activity no longer exists on the server.")
                        : _t("The lead was deleted on the server.");
                case "denied":
                    return _t("You no longer have access to this lead.");
                case "invalid":
                    return result.message
                        ? _t("The server rejected this change: %(message)s", {
                              message: result.message,
                          })
                        : _t("The server rejected this change.");
                case "mismatch":
                    return _t(
                        "This change differs from the one already sent under the same identity, so it can't be synced."
                    );
            }
            return _t("This change could not be saved on the server.");
        }
        if (command.status === "blocked") {
            const blocker = this._dependencies(command)
                .map((id) => byId.get(id))
                .find((other) => other && other.status !== "discarded");
            return blocker
                ? _t("Waiting until “%(change)s” is reviewed.", { change: this.title(blocker) })
                : _t("Waiting for an earlier change to sync.");
        }
        if (command.error) {
            return _t("Not synced yet: the server could not process it. It will be retried.");
        }
        return _t("Waiting to sync.");
    },

    /** Display value of a field (`names`: many2one display names by model and id). */
    formatValue(field, value, names = {}) {
        if (value === false || value === null || value === undefined || value === "") {
            return _t("(empty)");
        }
        switch (field?.type) {
            case "many2one":
                return names[field.relation]?.[value] || _t("#%(id)s", { id: value });
            case "selection":
                return field.selection.find(([key]) => key === value)?.[1] || String(value);
            case "monetary":
                return formatFloat(Number(value), { digits: [16, 2] });
            case "date":
                return formatDate(deserializeDate(value));
            case "html":
                return plainText(value) || _t("(empty)");
        }
        return String(value);
    },

    /**
     * The changes to review (held, blocked, not yet synced after an error)
     * and the notices of changes whose result is no longer available.
     *
     * @param {Object} [options]
     * @param {number} [options.leadId] only the changes on this lead
     */
    async items({ leadId } = {}) {
        const store = this.store;
        if (!store || store.locked) {
            return [];
        }
        await this._locked(() => this.repair());
        const commands = (await store.listCommands()).filter((c) => c.status !== "discarded");
        const byId = new Map(commands.map((c) => [c.command_id, c]));
        const items = [];
        for (const command of commands) {
            if (leadId && leadOf(command.target) !== leadId) {
                continue;
            }
            const kind = HELD.has(command.status)
                ? command.status
                : command.status === "blocked"
                ? "blocked"
                : command.error
                ? "error"
                : null;
            if (kind) {
                items.push(this._item(command, kind, byId));
            }
        }
        for (const notice of this.plugin?.status().notices || []) {
            if (notice.type === "expired" && notice.command) {
                if (leadId && leadOf(notice.command.target) !== leadId) {
                    continue;
                }
                items.push({
                    kind: "expired",
                    command: notice.command,
                    title: this.title(notice.command),
                    reason: _t("Already processed: its result is no longer available."),
                    fields: [],
                    applied: [],
                    text: "",
                });
            }
        }
        return items;
    },

    _item(command, kind, byId) {
        const fields = this.fieldsOf(command);
        const item = {
            kind,
            command,
            title: this.title(command),
            reason: this.reason(command, byId),
            fields: [],
            applied: [],
            text: "",
        };
        if (kind === "conflict") {
            const result = command.result || {};
            item.applied = (result.applied_fields || []).map((name) => fields[name]?.label || name);
            item.fields = Object.entries(result.conflicts || {}).map(([name, values]) => ({
                name,
                field: fields[name] || { label: name, type: "char" },
                ...values,
            }));
        } else {
            // the rep's own values only; never the original or server values
            item.fields = Object.entries(command.payload || {})
                .filter(([name]) => name in fields)
                .map(([name, proposed]) => ({ name, field: fields[name], proposed }));
        }
        // the rep's own text: kept so it can be copied before dismissing
        if (command.operation === "note_post") {
            item.text = plainText(command.payload?.body);
        } else if (command.operation === "activity_done") {
            item.text = command.payload?.feedback || "";
        }
        return item;
    },

    /** Display names of the many2one values shown in `items`. */
    async loadNames(items, orm) {
        const ids = {};
        for (const item of items) {
            for (const entry of item.fields) {
                if (entry.field.type !== "many2one") {
                    continue;
                }
                for (const value of [entry.baseline, entry.server, entry.proposed]) {
                    if (Number.isInteger(value)) {
                        (ids[entry.field.relation] ||= new Set()).add(value);
                    }
                }
            }
        }
        const names = {};
        for (const [model, set] of Object.entries(ids)) {
            names[model] = {};
            try {
                const records = await orm.silent.read(model, [...set], ["display_name"]);
                for (const record of records) {
                    names[model][record.id] = record.display_name;
                }
            } catch {
                // offline or no access: ids are shown instead
            }
        }
        return names;
    },

    // -------------------------------------------------------------------------
    // Decisions
    // -------------------------------------------------------------------------

    /**
     * Check a replacement value locally before it is accepted.
     *
     * @returns {{value: any, error?: string}} the value as sent to the server
     */
    parseValue(field, raw) {
        const empty = raw === undefined || raw === null || String(raw).trim() === "";
        if (empty) {
            return field.required
                ? { error: _t("%(field)s is required.", { field: field.label }) }
                : { value: field.type === "monetary" ? 0 : false };
        }
        switch (field.type) {
            case "char":
                return { value: String(raw).trim() };
            case "html":
                return { value: `<p>${escape(String(raw).trim())}</p>` };
            case "monetary": {
                const value = Number(raw);
                return Number.isFinite(value)
                    ? { value }
                    : { error: _t("Enter a number for %(field)s.", { field: field.label }) };
            }
            case "date":
                return DateTime.fromISO(String(raw)).isValid
                    ? { value: String(raw) }
                    : { error: _t("Enter a valid date for %(field)s.", { field: field.label }) };
            case "selection":
                return field.selection.some(([key]) => key === raw)
                    ? { value: raw }
                    : { error: _t("Choose a value for %(field)s.", { field: field.label }) };
            case "many2one": {
                const value = Number(raw);
                return Number.isInteger(value) && value > 0
                    ? { value }
                    : { error: _t("Choose a value for %(field)s.", { field: field.label }) };
            }
        }
        return { value: raw };
    },

    /**
     * Resolve a conflict: one decision per conflicting field.
     *
     * @param {Object} command a command in conflict
     * @param {Object<string, {choice: "server"|"mine"|"replace", value?: any, display?: any}>} decisions
     *  `value` is the raw replacement; `display` its value as the views read it
     *  (e.g. `{id, display_name}` for a many2one)
     * @returns {Promise<Object|null>} the new change, if any field is sent again
     */
    async resolveConflict(command, decisions) {
        const store = this.store;
        const conflicts = command.result?.conflicts || {};
        const fields = this.fieldsOf(command);
        const payload = {};
        const baseline = {};
        const shown = {};
        const errors = {};
        for (const [name, values] of Object.entries(conflicts)) {
            const decision = decisions[name];
            if (!decision?.choice) {
                errors[name] = _t("Choose what to keep for %(field)s.", {
                    field: fields[name]?.label || name,
                });
                continue;
            }
            if (decision.choice === "server") {
                continue;
            }
            let value = values.proposed;
            if (decision.choice === "replace") {
                const parsed = this.parseValue(fields[name] || { label: name }, decision.value);
                if (parsed.error) {
                    errors[name] = parsed.error;
                    continue;
                }
                value = parsed.value;
                shown[name] = decision.display ?? value;
            }
            // compared with what the server has now: applies unless it changes again
            payload[name] = value;
            baseline[name] = values.server;
        }
        if (Object.keys(errors).length) {
            throw new CrmOfflineReviewError(errors);
        }
        const created = await this._locked(async () => {
            let created = null;
            if (Object.keys(payload).length) {
                created = await store.addCommand({
                    operation: command.operation,
                    target: command.target,
                    payload,
                    baseline,
                    companies: command.companies,
                    local: { label: command.local?.label || "", resolves: command.command_id },
                });
            }
            await this._settle(command, created ? [created.command_id] : []);
            return created;
        });
        const leadId = leadOf(command.target);
        if (command.operation === "lead_write" && leadId) {
            const kept = Object.keys(conflicts).filter((name) => !(name in payload));
            await this._unsetOverlay(leadId, kept);
            if (Object.keys(shown).length) {
                await crmOfflineReads.snapshots?.setLocalChanges(leadId, shown);
            }
        } else {
            this._reloadChatter(command);
        }
        await this._refresh();
        return created;
    },

    /** The rep reviewed a failed change and drops it (its receipt is final). */
    async dismiss(command) {
        await this._locked(() => this._settle(command, []));
        const leadId = leadOf(command.target);
        if (command.operation === "lead_write" && leadId) {
            await this._unsetOverlay(leadId, Object.keys(command.payload || {}));
        } else {
            this._reloadChatter(command);
        }
        await this._refresh();
    },

    /** Hide the notice of a change whose result is no longer available. */
    dismissNotice(command) {
        this.plugin?.coordinator?.dismissNotice(command.command_id);
    },

    // -------------------------------------------------------------------------
    // Dependents
    // -------------------------------------------------------------------------

    /**
     * Finish a reviewed change: re-issue the changes waiting on it, then
     * forget it. Safe to repeat after an interruption (`local.replaces`).
     *
     * @param {Object} command the reviewed change
     * @param {string[]} replacements the new changes that take its place
     */
    async _settle(command, replacements) {
        const store = this.store;
        // old command id -> ids its dependents depend on instead
        const mapped = new Map([[command.command_id, replacements]]);
        // a target that will never exist: changes on it can't apply
        const unreachable = new Set(
            command.operation === "activity_schedule" && !replacements.length
                ? [command.command_id]
                : []
        );
        const commands = await store.listCommands();
        const reissued = new Map(
            commands.filter((c) => c.local?.replaces).map((c) => [c.local.replaces, c])
        );
        for (const other of commands) {
            if (other.command_id === command.command_id || other.status === "discarded") {
                continue;
            }
            const dependencies = this._dependencies(other);
            if (!dependencies.some((id) => mapped.has(id))) {
                continue;
            }
            if (unreachable.has(other.target?.local_ref)) {
                // e.g. an edit of an activity whose schedule failed
                await store.discardCommand(other.command_id);
                mapped.set(other.command_id, []);
                continue;
            }
            const copy =
                reissued.get(other.command_id) ||
                (await store.addCommand({
                    operation: other.operation,
                    target: other.target,
                    payload: other.payload,
                    baseline: other.baseline,
                    companies: other.companies,
                    dependencies: (other.dependencies || []).flatMap((id) =>
                        mapped.has(id) ? mapped.get(id) : [id]
                    ),
                    local: { label: other.local?.label || "", replaces: other.command_id },
                }));
            await store.discardCommand(other.command_id);
            mapped.set(other.command_id, [copy.command_id]);
        }
        await store.removeCommand(command.command_id);
    },

    /** Finish reviews interrupted before the reviewed change was forgotten. */
    async repair() {
        const commands = await this.store.listCommands();
        const resolved = new Map(
            commands.filter((c) => c.local?.resolves).map((c) => [c.local.resolves, c])
        );
        for (const command of commands) {
            if (command.status === "conflict" && resolved.has(command.command_id)) {
                await this._settle(command, [resolved.get(command.command_id).command_id]);
            }
        }
    },

    _dependencies(command) {
        const dependencies = [...(command.dependencies || [])];
        if (command.target?.local_ref) {
            dependencies.push(command.target.local_ref);
        }
        return dependencies;
    },

    /** Change the queue only between sync runs (in any tab of this owner). */
    _locked(callback) {
        return withExclusiveLock(syncLockName(this.store), callback);
    },

    // -------------------------------------------------------------------------
    // Projections
    // -------------------------------------------------------------------------

    /** Stop showing fields as pending unless another pending edit changes them. */
    async _unsetOverlay(leadId, names) {
        if (!names.length) {
            return;
        }
        const stillPending = new Set(
            (await this.store.listCommands())
                .filter(
                    (c) =>
                        c.operation === "lead_write" &&
                        c.target?.id === leadId &&
                        c.status !== "discarded"
                )
                .flatMap((c) => Object.keys(c.payload || {}))
        );
        await crmOfflineReads.snapshots?.unsetLocalChanges(
            leadId,
            names.filter((name) => !stillPending.has(name))
        );
    },

    _reloadChatter(command) {
        // drops the local copy of the note or activity change, reloads the chatter
        crmOfflineMail.onResult(command, { outcome: "reviewed" }, crmOfflineMail.mailStore);
    },

    async _refresh() {
        await crmOfflineLeads.refreshPending(this.store);
        await this.plugin?.afterReview();
    },
};

// The lead form shows "Needs review" for a lead with a held change.
patch(FormController.prototype, {
    get crmOfflineNeedsReview() {
        const root = this.model.root;
        return root?.resModel === "crm.lead" && crmOfflineLeads.needsReview(root.resId);
    },

    openCrmOfflineReview() {
        crmOfflineReview.plugin?.openReview({ leadId: this.model.root.resId });
    },
});
