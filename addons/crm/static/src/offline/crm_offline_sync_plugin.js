import { effect, onWillDestroy, Plugin, signal, usePlugin } from "@odoo/owl";
import { rpc } from "@web/core/network/rpc";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import { services } from "@web/core/services";
import { user } from "@web/core/user";
import { session } from "@web/session";
import { CrmOfflineSyncCoordinator } from "./crm_offline_sync";

/**
 * Runs CRM Offline Mode sync in the web client: whenever the existing offline
 * detection reports the connection back, the attached owner's pending
 * changes are sent, without the rep acting (AC-OFF-004.1).
 *
 * Idle until a store is attached, i.e. after the owner unlocked their
 * offline data (WO-11). `status` exposes the sync state for the recovery UI.
 */
export class CrmOfflineSyncPlugin extends Plugin {
    offline = usePlugin(OfflinePlugin);
    status = signal({ state: "detached", counts: {}, notices: [] });
    coordinator = null;

    setup() {
        const dispose = effect(() => {
            if (!this.offline.isOffline()) {
                this.sync();
            }
        });
        onWillDestroy(() => {
            dispose();
            this.detach();
        });
    }

    /**
     * @param {import("./crm_offline_store").CrmOfflineStore} store an unlocked store
     * @param {Object} [hooks] `onResult`, `onRefresh`, `snapshotKeys` (see the coordinator)
     */
    attach(store, hooks = {}) {
        this.detach();
        const coordinator = new CrmOfflineSyncCoordinator({
            store,
            send: (route, params) => rpc(route, params, { silent: true }),
            isCurrentOwner: () => store.owner.db === session.db && store.owner.uid === user.userId,
            ...hooks,
        });
        coordinator.bus.addEventListener("STATUS", ({ detail }) => this.status.set(detail));
        this.coordinator = coordinator;
        if (!this.offline.isOffline()) {
            this.sync();
        }
        return coordinator;
    }

    detach() {
        this.coordinator = null;
        this.status.set({ state: "detached", counts: {}, notices: [] });
    }

    /** Sync now if a store is attached (also after the rep signs in again). */
    sync() {
        return this.coordinator?.sync();
    }
}

services.add(CrmOfflineSyncPlugin);
