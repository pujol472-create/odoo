import { Component, onWillStart, proxy, t, useProps, usePlugin } from "@odoo/owl";
import { Dialog } from "@web/core/dialog/dialog";
import { _t } from "@web/core/l10n/translation";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import { ORM } from "@web/core/orm_plugin";
import { crmOfflineReview } from "./crm_offline_review";

/**
 * The offline changes that need the rep: conflicts to decide field by
 * field, failed changes with their reason, changes waiting on them, and
 * changes whose result is no longer available (#CrmOfflineConflictReview).
 */
export class CrmOfflineReviewDialog extends Component {
    static template = "crm.OfflineReviewDialog";
    static components = { Dialog };
    props = useProps({
        close: t.function(),
        leadId: t.number().optional(),
    });

    setup() {
        this.orm = usePlugin(ORM);
        this.offline = usePlugin(OfflinePlugin);
        this.review = crmOfflineReview;
        // decisions: command id -> field -> {choice, value}
        this.state = proxy({
            items: [],
            names: {},
            stages: [],
            decisions: {},
            errors: {},
            busy: false,
        });
        onWillStart(() => this.load());
    }

    async load() {
        const items = await this.review.items({ leadId: this.props.leadId });
        const names = await this.review.loadNames(items, this.orm);
        const stages = items.some(
            (item) => item.kind === "conflict" && item.fields.some((f) => f.name === "stage_id")
        )
            ? await this.loadStages()
            : [];
        Object.assign(this.state, { items, names, stages, errors: {} });
    }

    async loadStages() {
        try {
            return await this.orm.silent.searchRead("crm.stage", [], ["display_name"], {
                order: "sequence, id",
            });
        } catch {
            return []; // offline: only the values in the conflict can be chosen
        }
    }

    // -------------------------------------------------------------------------
    // View helpers
    // -------------------------------------------------------------------------

    get title() {
        return _t("Offline changes to review");
    }

    format(entry, value) {
        return this.review.formatValue(entry.field, value, this.state.names);
    }

    decision(item, entry) {
        return this.state.decisions[item.command.command_id]?.[entry.name] || {};
    }

    choices(entry) {
        const { field } = entry;
        if (field.type === "selection") {
            return field.selection;
        }
        if (field.type !== "many2one") {
            return [];
        }
        const loaded = entry.name === "stage_id" ? this.state.stages : [];
        const options = new Map(loaded.map((s) => [s.id, s.display_name]));
        for (const value of [entry.baseline, entry.server, entry.proposed]) {
            if (Number.isInteger(value) && !options.has(value)) {
                options.set(value, this.format(entry, value));
            }
        }
        return [...options].map(([id, name]) => [String(id), name]);
    }

    inputType(entry) {
        return { monetary: "number", date: "date" }[entry.field.type] || "text";
    }

    isDecided(item) {
        return item.fields.every((entry) => this.decision(item, entry).choice);
    }

    get canSync() {
        return !this.offline.isOffline();
    }

    // -------------------------------------------------------------------------
    // Actions
    // -------------------------------------------------------------------------

    choose(item, entry, choice) {
        const id = item.command.command_id;
        this.state.decisions[id] ||= {};
        const current = this.state.decisions[id][entry.name] || {};
        this.state.decisions[id][entry.name] = { ...current, choice };
    }

    setReplacement(item, entry, value) {
        const id = item.command.command_id;
        this.state.decisions[id] ||= {};
        this.state.decisions[id][entry.name] = { choice: "replace", value };
    }

    async resolve(item) {
        const decisions = { ...(this.state.decisions[item.command.command_id] || {}) };
        for (const entry of item.fields) {
            const decision = decisions[entry.name];
            if (decision?.choice === "replace" && entry.field.type === "many2one") {
                const id = Number(decision.value);
                const name = this.choices(entry).find(([key]) => Number(key) === id)?.[1];
                decisions[entry.name] = {
                    ...decision,
                    display: name && { id, display_name: name },
                };
            }
        }
        await this.run(item, () => this.review.resolveConflict(item.command, decisions));
    }

    dismiss(item) {
        if (item.kind === "conflict") {
            // nothing to decide (e.g. an activity already completed on the server)
            return this.resolve(item);
        }
        if (item.kind === "expired") {
            this.review.dismissNotice(item.command);
            this.state.items = this.state.items.filter((other) => other !== item);
            return;
        }
        return this.run(item, () => this.review.dismiss(item.command));
    }

    async run(item, action) {
        this.state.busy = true;
        try {
            await action();
            delete this.state.errors[item.command.command_id];
            await this.load();
        } catch (error) {
            if (error?.name !== "CrmOfflineReviewError") {
                throw error;
            }
            this.state.errors[item.command.command_id] = error.errors;
        } finally {
            this.state.busy = false;
        }
    }

    async syncNow() {
        await this.review.plugin?.sync();
        await this.load();
    }
}
