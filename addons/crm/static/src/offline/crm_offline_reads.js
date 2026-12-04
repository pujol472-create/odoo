import { signal } from "@odoo/owl";
import { Thread } from "@mail/core/common/thread_model";
import { isRecord } from "@mail/model/misc";
import { _t } from "@web/core/l10n/translation";
import { ConnectionLostError } from "@web/core/network/rpc";
import { ORM } from "@web/core/orm_plugin";
import { registry } from "@web/core/registry";
import { patch } from "@web/core/utils/patch";

// Lead reads of the pipeline (kanban) and of the lead form.
const READ_METHODS = new Set(["web_search_read", "web_read_group", "web_read"]);

/** CRM data that was never loaded on this device while online. */
export class CrmOfflineUnavailableError extends Error {
    /**
     * @param {"lead"|"page"|"history"} kind
     * @param {Object} [options]
     */
    constructor(kind, options) {
        super(`CRM data not available offline (${kind})`, options);
        this.name = "CrmOfflineUnavailableError";
        this.kind = kind;
    }
}

/**
 * Shared state of the CRM offline reads. `snapshots` is set while an
 * unlocked owner store is attached (CrmOfflineSyncPlugin); `served` tells
 * the UI that offline copies are being shown: the oldest copy's save time
 * and whether more records or history exist than were loaded.
 */
export const crmOfflineReads = {
    /** @type {import("./crm_offline_snapshots").CrmOfflineSnapshots|null} */
    snapshots: null,
    served: signal(null),
    markServed(savedAt, partial) {
        const current = this.served();
        this.served.set({
            savedAt: current ? Math.min(current.savedAt, savedAt) : savedAt,
            partial: Boolean(current?.partial || partial),
        });
    },
    reset() {
        this.served.set(null);
    },
};

// thread local id -> whether older history exists, when served offline
const offlineHasOlder = new Map();

/**
 * Mail store data as JSON. `Record.toData` also copies a record's own
 * non-field properties (cached lists of live records, promises, callbacks),
 * which can't be stored and may even be circular: keep the field values only.
 */
export function plainStoreData(data) {
    return JSON.parse(
        JSON.stringify(data, (key, value) => {
            if (typeof value === "function" || value instanceof Promise || isRecord(value)) {
                return undefined;
            }
            if (Array.isArray(value) && value.some(isRecord)) {
                return undefined;
            }
            return value;
        })
    );
}

function mergeStoreData(target, data) {
    for (const [model, records] of Object.entries(data || {})) {
        target[model] = [...(target[model] || []), ...[].concat(records)];
    }
    return target;
}

patch(ORM.prototype, {
    call(model, method, args = [], kwargs = {}) {
        const snapshots = crmOfflineReads.snapshots;
        if (model !== "crm.lead" || !READ_METHODS.has(method) || !snapshots) {
            return super.call(...arguments);
        }
        const request = super.call(...arguments);
        const reply = request.then(
            (result) => {
                // Only authorized responses get here: keep what was loaded.
                snapshots.saveRead(method, args, kwargs, result).catch(() => {});
                return result;
            },
            async (error) => {
                if (!(error instanceof ConnectionLostError)) {
                    throw error;
                }
                const copy = await snapshots.readRead(method, args, kwargs).catch(() => null);
                if (!copy) {
                    // Never loaded here: unavailable, never shown as empty.
                    throw new CrmOfflineUnavailableError(method === "web_read" ? "lead" : "page", {
                        cause: error,
                    });
                }
                crmOfflineReads.markServed(copy.savedAt, copy.partial);
                return copy.data;
            }
        );
        reply.abort = request.abort;
        return reply;
    },
});

patch(Thread.prototype, {
    async fetchMessagesData(options = {}) {
        const snapshots = crmOfflineReads.snapshots;
        if (this.model !== "crm.lead" || !this.id || !snapshots) {
            return super.fetchMessagesData(...arguments);
        }
        const { after, around, before, limit } = options.fetchParams || {};
        let result;
        try {
            result = await super.fetchMessagesData(...arguments);
        } catch (error) {
            if (!(error instanceof ConnectionLostError)) {
                throw error;
            }
            return this._crmOfflineMessages(error, { after, before });
        }
        const messages = result.messages || [];
        const data = {};
        for (const message of messages) {
            mergeStoreData(data, plainStoreData(message.toData({ depth: true })));
        }
        snapshots
            .saveChatter(this.id, {
                data,
                messageIds: messages.map((message) => message.id),
                hasOlder:
                    after === undefined && around === undefined
                        ? messages.length >= (limit ?? this.initialFetchLimit)
                        : undefined,
            })
            .catch(() => {});
        return result;
    },

    async fetchNewMessages() {
        offlineHasOlder.delete(this.localId);
        await super.fetchNewMessages(...arguments);
        if (offlineHasOlder.has(this.localId)) {
            this.loadOlder = offlineHasOlder.get(this.localId);
        }
    },

    async _crmOfflineMessages(error, { after, before }) {
        const chatter = await crmOfflineReads.snapshots.readChatter(this.id).catch(() => null);
        if (!chatter) {
            throw new CrmOfflineUnavailableError("history", { cause: error });
        }
        if (after !== undefined) {
            return { messages: [] }; // nothing newer is known offline
        }
        const ids = chatter.messageIds.filter((id) => before === undefined || id < before);
        if (!ids.length) {
            if (chatter.hasOlder) {
                // older history was never loaded on this device
                crmOfflineReads.markServed(chatter.savedAt, true);
                throw new CrmOfflineUnavailableError("history", { cause: error });
            }
            return { messages: [] };
        }
        this.store.insert(structuredClone(chatter.data));
        crmOfflineReads.markServed(chatter.savedAt, chatter.hasOlder);
        offlineHasOlder.set(this.localId, chatter.hasOlder);
        return {
            messages: ids.map((id) => this.store["mail.message"].get(id)).filter(Boolean),
        };
    },
});

const UNAVAILABLE_MESSAGES = {
    lead: _t("This lead hasn't been opened on this device, so it isn't available offline."),
    page: _t("These records weren't loaded before going offline. Reconnect to see them."),
    history: _t("Older history wasn't loaded before going offline. Reconnect to see it."),
};

export function crmOfflineUnavailableHandler(env, error, originalError) {
    // Odoo passes the deepest cause as `originalError`, here the lost
    // connection: look for the CRM error along the chain.
    let unavailable = error;
    for (let depth = 0; depth < 10 && unavailable?.cause; depth++) {
        if (unavailable instanceof CrmOfflineUnavailableError) {
            break;
        }
        unavailable = unavailable.cause;
    }
    if (!(unavailable instanceof CrmOfflineUnavailableError)) {
        return false;
    }
    env.services.notification.add(UNAVAILABLE_MESSAGES[unavailable.kind], { type: "warning" });
    return true;
}

registry
    .category("error_handlers")
    .add("crmOfflineUnavailable", crmOfflineUnavailableHandler, { sequence: 1 });
