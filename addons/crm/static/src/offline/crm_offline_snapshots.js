import { withExclusiveLock } from "@web/core/offline/offline_keyring";
import { hashCode } from "@web/core/utils/strings";

const PIPELINE = "pipeline/";
const BOOT = "boot/";
const BOOT_SESSION = "boot-session";
const LOCAL_CHANGES = "local-changes";
// Commands still in flight or held for review keep their optimistic values.
const SETTLED = new Set(["discarded"]);

export const leadKey = (id) => `lead/${id}`;

/** JSON with sorted keys: equal requests give equal strings. */
export function stableStringify(value) {
    if (Array.isArray(value)) {
        return `[${value.map(stableStringify).join(",")}]`;
    }
    if (value && typeof value === "object") {
        const entries = Object.keys(value)
            .sort()
            .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`);
        return `{${entries.join(",")}}`;
    }
    return JSON.stringify(value) ?? "null";
}

/** Whether a pipeline response holds fewer records or groups than exist. */
export function isPartial(method, result) {
    if (method === "web_search_read") {
        return (result?.records?.length || 0) < (result?.length || 0);
    }
    if (method === "web_read_group") {
        const groups = result?.groups || [];
        return (
            groups.length < (result?.length || 0) ||
            groups.some((group) => group.__records && group.__records.length < (group.__count || 0))
        );
    }
    return false;
}

function pipelineRecords(data) {
    if (Array.isArray(data?.records)) {
        return data.records;
    }
    return (data?.groups || []).flatMap((group) => group.__records || []);
}

/**
 * The offline copies of CRM data for one owner, kept in its protected store
 * (#CrmOfflineAdapter read side):
 *
 * - pipeline responses (`web_search_read`, `web_read_group`) keyed by the
 *   exact request, so a search, its grouping and each loaded page come back
 *   as they were loaded, empty results included;
 * - one detail bundle per viewed lead (`lead/<id>`): its form reads and the
 *   loaded chatter history. A lead seen only as a pipeline card has none;
 * - optimistic field values of pending changes, overlaid on every offline
 *   read and kept by online refreshes until the changes are synced.
 *
 * Only what was loaded online is kept; nothing is prefetched. A lead's form,
 * chatter and activities load at the same time: every read-modify-write of a
 * bundle or of the optimistic values runs alone (`_locked`), or the last
 * writer would drop what the others saved.
 */
export class CrmOfflineSnapshots {
    /** @param {import("./crm_offline_store").CrmOfflineStore} store */
    constructor(store) {
        this.store = store;
    }

    // -------------------------------------------------------------------------
    // Launch (WO-11): what the web client needs to start offline after a restart
    // -------------------------------------------------------------------------

    /** The session info, without any secret, sealed for the owner. */
    saveBootSession(sessionInfo) {
        return this.store.saveSnapshot(BOOT_SESSION, sessionInfo);
    }

    async readBootSession() {
        return (await this.store.readSnapshot(BOOT_SESSION))?.data || null;
    }

    /** A boot request's response, keyed as Odoo's RPC cache keys it. */
    saveBootResponse(table, key, value) {
        return this.store.saveSnapshot(`${BOOT}${hashCode(`${table}\n${key}`)}`, {
            table,
            key,
            value,
        });
    }

    async readBootResponse(table, key) {
        const entry = (await this.store.readSnapshot(`${BOOT}${hashCode(`${table}\n${key}`)}`))
            ?.data;
        return entry && entry.table === table && entry.key === key ? entry.value : undefined;
    }

    // -------------------------------------------------------------------------
    // Reads (form and pipeline)
    // -------------------------------------------------------------------------

    async saveRead(method, args, kwargs, result) {
        const request = stableStringify({ method, args, kwargs });
        if (method === "web_read") {
            const ids = args[0] || [];
            if (ids.length !== 1) {
                return;
            }
            if (!result?.length) {
                // not readable anymore (deleted or access lost)
                return this.forgetLead(ids[0]);
            }
            await this._locked(async () => {
                const bundle = await this._bundle(ids[0]);
                bundle.reads[hashCode(request)] = { request, data: result, savedAt: Date.now() };
                await this.store.saveSnapshot(leadKey(ids[0]), bundle);
            });
        } else {
            await this.store.saveSnapshot(`${PIPELINE}${hashCode(request)}`, {
                request,
                data: result,
                partial: isPartial(method, result),
            });
        }
        await this._dropSettledLocalChanges();
    }

    /** @returns {Promise<{data: any, savedAt: number, partial: boolean}|null>} */
    async readRead(method, args, kwargs) {
        const request = stableStringify({ method, args, kwargs });
        let entry;
        if (method === "web_read") {
            const ids = args[0] || [];
            const bundle =
                ids.length === 1 && (await this.store.readSnapshot(leadKey(ids[0])))?.data;
            entry = bundle?.reads?.[hashCode(request)];
            entry = entry && { ...entry, partial: false };
        } else {
            const snapshot = await this.store.readSnapshot(`${PIPELINE}${hashCode(request)}`);
            entry = snapshot && { ...snapshot.data, savedAt: snapshot.savedAt };
        }
        if (!entry || entry.request !== request) {
            return null;
        }
        const data = structuredClone(entry.data);
        const records = method === "web_read" ? data : pipelineRecords(data);
        await this._overlay(records);
        return { data, savedAt: entry.savedAt, partial: entry.partial };
    }

    // -------------------------------------------------------------------------
    // Chatter history
    // -------------------------------------------------------------------------

    /**
     * Merge loaded messages (mail store data) into the lead's bundle.
     *
     * @param {number} leadId
     * @param {Object} params
     * @param {Object} params.data mail store data of the messages
     * @param {number[]} params.messageIds
     * @param {boolean} [params.hasOlder] whether older messages exist on the server
     */
    saveChatter(leadId, { data, messageIds, hasOlder }) {
        return this._locked(async () => {
            const bundle = await this._bundle(leadId);
            const chatter = bundle.chatter || { data: {}, messageIds: [], hasOlder: true };
            for (const [model, records] of Object.entries(data)) {
                const byId = new Map(
                    (chatter.data[model] || []).map((record) => [record.id, record])
                );
                for (const record of [].concat(records)) {
                    byId.set(record.id, record);
                }
                chatter.data[model] = [...byId.values()];
            }
            chatter.messageIds = [...new Set([...chatter.messageIds, ...messageIds])].sort(
                (a, b) => b - a
            );
            if (hasOlder !== undefined) {
                chatter.hasOlder = hasOlder;
            }
            chatter.savedAt = Date.now();
            bundle.chatter = chatter;
            await this.store.saveSnapshot(leadKey(leadId), bundle);
        });
    }

    /** @returns {Promise<{data: Object, messageIds: number[], hasOlder: boolean, savedAt: number}|null>} */
    async readChatter(leadId) {
        return (await this.store.readSnapshot(leadKey(leadId)))?.data?.chatter || null;
    }

    /**
     * The lead's activities as loaded in the chatter (mail store data).
     *
     * @param {number} leadId
     * @param {{data: Object, activityIds: number[]}} activities
     */
    saveActivities(leadId, { data, activityIds }) {
        return this._locked(async () => {
            const bundle = await this._bundle(leadId);
            bundle.activities = { data, activityIds, savedAt: Date.now() };
            await this.store.saveSnapshot(leadKey(leadId), bundle);
        });
    }

    /** @returns {Promise<{data: Object, activityIds: number[], savedAt: number}|null>} */
    async readActivities(leadId) {
        return (await this.store.readSnapshot(leadKey(leadId)))?.data?.activities || null;
    }

    // -------------------------------------------------------------------------
    // Optimistic values (written by the action adapters)
    // -------------------------------------------------------------------------

    /**
     * Field values of a pending local change, in the format the views read
     * (e.g. many2one as `{id, display_name}`).
     */
    setLocalChanges(leadId, values) {
        return this._locked(async () => {
            const changes = await this._localChanges();
            changes[leadId] = { ...changes[leadId], ...values };
            await this.store.saveSnapshot(LOCAL_CHANGES, changes);
        });
    }

    /** Stop showing these fields' pending values (change reviewed or dropped). */
    unsetLocalChanges(leadId, fields) {
        return this._locked(async () => {
            const changes = await this._localChanges();
            if (!changes[leadId]) {
                return;
            }
            for (const name of fields) {
                delete changes[leadId][name];
            }
            if (!Object.keys(changes[leadId]).length) {
                delete changes[leadId];
            }
            await this.store.saveSnapshot(LOCAL_CHANGES, changes);
        });
    }

    // -------------------------------------------------------------------------
    // Access
    // -------------------------------------------------------------------------

    /** Stop showing a lead offline: its bundle and its pipeline cards. */
    forgetLead(leadId) {
        return this._locked(() => this._forgetLead(leadId));
    }

    async _forgetLead(leadId) {
        await this.store.deleteSnapshot(leadKey(leadId));
        for (const { id, value } of await this._pipelineSnapshots()) {
            const data = value.data.data;
            const records = pipelineRecords(data);
            if (!records.some((record) => record.id === leadId)) {
                continue;
            }
            if (Array.isArray(data.records)) {
                data.records = data.records.filter((record) => record.id !== leadId);
                data.length = Math.max(0, (data.length || 0) - 1);
            }
            for (const group of data.groups || []) {
                if (group.__records?.some((record) => record.id === leadId)) {
                    group.__records = group.__records.filter((record) => record.id !== leadId);
                    group.__count = Math.max(0, (group.__count || 0) - 1);
                }
            }
            // keep the snapshot's age: only a card was removed
            await this.store.store.put("snapshots", id, value);
        }
        const changes = await this._localChanges();
        if (leadId in changes) {
            delete changes[leadId];
            await this.store.saveSnapshot(LOCAL_CHANGES, changes);
        }
    }

    /** Ids of every lead with an offline copy. */
    async cachedLeadIds() {
        const ids = new Set();
        for (const { id } of await this.store.store.list("snapshots", {
            filter: (id) => id.startsWith("lead/"),
        })) {
            ids.add(Number(id.slice("lead/".length)));
        }
        for (const { value } of await this._pipelineSnapshots()) {
            for (const record of pipelineRecords(value.data.data)) {
                ids.add(record.id);
            }
        }
        return [...ids];
    }

    /**
     * On reconnect: forget the leads the server no longer returns to this user.
     *
     * @param {(ids: number[]) => Promise<number[]>} readableIds a server search
     *  under the user's current access
     */
    async revalidate(readableIds) {
        const cached = await this.cachedLeadIds();
        if (!cached.length) {
            return [];
        }
        const readable = new Set(await readableIds(cached));
        const lost = cached.filter((id) => !readable.has(id));
        for (const id of lost) {
            await this.forgetLead(id);
        }
        return lost;
    }

    // -------------------------------------------------------------------------
    // Helpers
    // -------------------------------------------------------------------------

    /** Run a read-modify-write of this owner's snapshots alone, across tabs too. */
    _locked(callback) {
        return withExclusiveLock(`crm-offline-snapshots:${this.store.store.ownerKey}`, callback);
    }

    async _bundle(leadId) {
        const bundle = (await this.store.readSnapshot(leadKey(leadId)))?.data || {};
        bundle.reads ||= {};
        return bundle;
    }

    _pipelineSnapshots() {
        return this.store.store.list("snapshots", { filter: (id) => id.startsWith(PIPELINE) });
    }

    async _localChanges() {
        return (await this.store.readSnapshot(LOCAL_CHANGES))?.data || {};
    }

    async _overlay(records) {
        const changes = await this._localChanges();
        for (const record of records) {
            if (record && changes[record.id]) {
                Object.assign(record, changes[record.id]);
            }
        }
    }

    /** Drop optimistic values once no unsynced change of the lead remains. */
    _dropSettledLocalChanges() {
        return this._locked(() => this._dropSettled());
    }

    async _dropSettled() {
        const changes = await this._localChanges();
        if (!Object.keys(changes).length) {
            return;
        }
        const pending = new Set(
            (await this.store.listCommands())
                .filter(
                    (command) =>
                        command.target?.model === "crm.lead" && !SETTLED.has(command.status)
                )
                .map((command) => String(command.target.id))
        );
        let changed = false;
        for (const leadId of Object.keys(changes)) {
            if (!pending.has(leadId)) {
                delete changes[leadId];
                changed = true;
            }
        }
        if (changed) {
            await this.store.saveSnapshot(LOCAL_CHANGES, changes);
        }
    }
}
