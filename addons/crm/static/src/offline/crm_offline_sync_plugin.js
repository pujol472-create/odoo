import { effect, onWillDestroy, Plugin, signal, usePlugin } from "@odoo/owl";
import { rpc } from "@web/core/network/rpc";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import { ORM } from "@web/core/orm_plugin";
import { services } from "@web/core/services";
import { user } from "@web/core/user";
import { session } from "@web/session";
import { crmOfflineLeads } from "./crm_offline_leads";
import { crmOfflineMail } from "./crm_offline_mail";
import { crmOfflineReads } from "./crm_offline_reads";
import { CrmOfflineSnapshots } from "./crm_offline_snapshots";
import { CrmOfflineSyncCoordinator } from "./crm_offline_sync";

/**
 * Runs CRM Offline Mode sync in the web client: whenever the existing offline
 * detection reports the connection back, the attached owner's pending
 * changes are sent, without the rep acting (AC-OFF-004.1).
 *
 * Idle until a store is attached, i.e. after the owner unlocked their
 * offline data (WO-11). While attached, CRM reads keep offline copies in the
 * store (`crmOfflineReads`), and on reconnect the copies of leads the user
 * can no longer read are dropped before syncing. `status` exposes the sync
 * state for the recovery UI.
 */
export class CrmOfflineSyncPlugin extends Plugin {
    offline = usePlugin(OfflinePlugin);
    orm = usePlugin(ORM);
    status = signal({ state: "detached", counts: {}, notices: [] });
    coordinator = null;

    setup() {
        const dispose = effect(() => {
            if (!this.offline.isOffline()) {
                crmOfflineReads.reset();
                this.reconnect();
            }
        });
        onWillDestroy(() => {
            dispose();
            this.detach();
        });
    }

    /**
     * @param {import("./crm_offline_store").CrmOfflineStore} store an unlocked store
     * @param {Object} [hooks] `onResult`, `onRefresh` (see the coordinator)
     */
    attach(store, hooks = {}) {
        this.detach();
        const snapshots = new CrmOfflineSnapshots(store);
        const coordinator = new CrmOfflineSyncCoordinator({
            store,
            send: (route, params) => rpc(route, params, { silent: true }),
            isCurrentOwner: () => store.owner.db === session.db && store.owner.uid === user.userId,
            onDenied: (target) => {
                const leadId = target?.model === "crm.lead" ? target.id : target?.lead_id;
                return leadId && snapshots.forgetLead(leadId);
            },
            // notes and activities: reload the lead's chatter from the server
            onResult: (command, reply) =>
                crmOfflineMail.onResult(command, reply, crmOfflineMail.mailStore),
            onRefresh: (target, command) =>
                command &&
                crmOfflineMail.onResult(command, { outcome: "expired" }, crmOfflineMail.mailStore),
            ...hooks,
        });
        this.snapshots = snapshots;
        crmOfflineReads.snapshots = snapshots;
        crmOfflineLeads.refreshPending(store);
        coordinator.bus.addEventListener("STATUS", ({ detail }) => {
            this.status.set(detail);
            if (detail.state !== "syncing") {
                crmOfflineLeads.refreshPending(store);
            }
        });
        this.coordinator = coordinator;
        if (!this.offline.isOffline()) {
            this.reconnect();
        }
        return coordinator;
    }

    detach() {
        if (this.snapshots && crmOfflineReads.snapshots === this.snapshots) {
            crmOfflineReads.snapshots = null;
        }
        this.coordinator = null;
        this.snapshots = null;
        this.status.set({ state: "detached", counts: {}, notices: [] });
    }

    /** Sync now if a store is attached (also after the rep signs in again). */
    sync() {
        return this.coordinator?.sync();
    }

    /**
     * Back online: drop the offline copies of leads the server no longer
     * returns to this user (REQ-OFF-007), then sync the pending changes.
     */
    async reconnect() {
        const { coordinator, snapshots } = this;
        if (!coordinator) {
            return;
        }
        if (snapshots && !coordinator.store.locked && coordinator.isCurrentOwner()) {
            try {
                await snapshots.revalidate((ids) =>
                    this.orm.silent.search("crm.lead", [["id", "in", ids]], {
                        context: { active_test: false },
                    })
                );
            } catch {
                // offline again or locked: the next reconnect revalidates
            }
        }
        return coordinator.sync();
    }
}

services.add(CrmOfflineSyncPlugin);
