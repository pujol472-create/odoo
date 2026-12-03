import { effect, onWillDestroy, Plugin, signal, usePlugin } from "@odoo/owl";
import { browser } from "@web/core/browser/browser";
import { DialogPlugin } from "@web/core/dialog/dialog_plugin";
import { _t } from "@web/core/l10n/translation";
import { rpc } from "@web/core/network/rpc";
import { NotificationPlugin } from "@web/core/notifications/notification_plugin";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import { ORM } from "@web/core/orm_plugin";
import { services } from "@web/core/services";
import { user } from "@web/core/user";
import { session } from "@web/session";
import { crmOfflineLeads } from "./crm_offline_leads";
import { crmOfflineMail } from "./crm_offline_mail";
import { crmOfflineReads } from "./crm_offline_reads";
import { crmOfflineReview } from "./crm_offline_review";
import { CrmOfflineReviewDialog } from "./crm_offline_review_dialog";
import { CrmOfflineSnapshots } from "./crm_offline_snapshots";
import { CrmOfflineSyncCoordinator } from "./crm_offline_sync";

const HELD_COUNTS = ["conflict", "failed"];

/**
 * Runs CRM Offline Mode sync in the web client: whenever the existing offline
 * detection reports the connection back, the attached owner's pending
 * changes are sent, without the rep acting (AC-OFF-004.1).
 *
 * Idle until a store is attached, i.e. after the owner unlocked their
 * offline data (WO-11). While attached, CRM reads keep offline copies in the
 * store (`crmOfflineReads`), and on reconnect the copies of leads the user
 * can no longer read are dropped before syncing. `status` exposes the sync
 * state for the recovery UI; the rep is told when everything is saved, when
 * changes need review (#CrmOfflineConflictReview) and when to sign in again.
 */
export class CrmOfflineSyncPlugin extends Plugin {
    offline = usePlugin(OfflinePlugin);
    orm = usePlugin(ORM);
    notification = usePlugin(NotificationPlugin);
    dialog = usePlugin(DialogPlugin);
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
        crmOfflineReview.plugin = this;
        crmOfflineLeads.refreshPending(store);
        // feedback compares each settled status with the previous settled one
        let settled = this.status();
        coordinator.bus.addEventListener("STATUS", ({ detail }) => {
            this.status.set(detail);
            if (detail.state !== "syncing") {
                crmOfflineLeads.refreshPending(store);
                this._feedback(settled, detail);
                settled = detail;
            }
        });
        coordinator.bus.addEventListener("SAVED", ({ detail }) => {
            if (detail.synced) {
                // AC-OFF-004.5
                this.notification.add(_t("All your offline changes are saved."), {
                    type: "success",
                });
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
        if (crmOfflineReview.plugin === this) {
            crmOfflineReview.plugin = null;
        }
        this._closeSignIn?.();
        this.coordinator = null;
        this.snapshots = null;
        this.status.set({ state: "detached", counts: {}, notices: [] });
    }

    /** Sync now if a store is attached (also after the rep signs in again). */
    sync() {
        return this.coordinator?.sync();
    }

    // -------------------------------------------------------------------------
    // Review and feedback
    // -------------------------------------------------------------------------

    /** Open the review of the changes that need the rep (optionally of one lead). */
    openReview({ leadId } = {}) {
        this.dialog.add(CrmOfflineReviewDialog, { leadId });
    }

    /** The login expired: sign in again, then come back here. */
    signIn() {
        browser.location.assign(this.signInUrl());
    }

    signInUrl() {
        const { pathname, search, hash } = browser.location;
        return `/web/login?redirect=${encodeURIComponent(pathname + search + hash)}`;
    }

    /** A review decision was saved: recount, and send the new changes if online. */
    async afterReview() {
        if (!this.coordinator) {
            return;
        }
        await this.coordinator.refreshCounts();
        if (!this.offline.isOffline()) {
            await this.coordinator.sync();
        }
    }

    /** Tell the rep what a sync run left to do. */
    _feedback(previous, status) {
        const held = (counts = {}) => HELD_COUNTS.reduce((sum, key) => sum + (counts[key] || 0), 0);
        const review = {
            name: _t("Review"),
            primary: true,
            onClick: () => this.openReview(),
        };
        if (held(status.counts) > held(previous.counts)) {
            this.notification.add(
                _t("Offline changes need your review: %(count)s.", {
                    count: held(status.counts),
                }),
                { type: "warning", sticky: true, buttons: [review] }
            );
        }
        const expired = (notices = []) => notices.filter((n) => n.type === "expired").length;
        if (expired(status.notices) > expired(previous.notices)) {
            // AC-OFF-004.12
            this.notification.add(
                _t(
                    "A change made offline was already processed; its result is no longer available."
                ),
                { type: "info", buttons: [review] }
            );
        }
        if (status.state === "paused_auth" && previous.state !== "paused_auth") {
            // AC-OFF-005.3: pending work resumes once the same user signs in
            this._closeSignIn = this.notification.add(
                _t("Your session has expired. Sign in to sync your pending offline changes."),
                {
                    type: "warning",
                    sticky: true,
                    buttons: [{ name: _t("Sign in"), primary: true, onClick: () => this.signIn() }],
                }
            );
        } else if (status.state !== "paused_auth" && previous.state === "paused_auth") {
            this._closeSignIn?.();
        }
        if (status.state === "paused_enrollment" && previous.state !== "paused_enrollment") {
            this.notification.add(
                _t("Offline access was revoked for this device. Its pending changes can't sync."),
                { type: "danger", sticky: true }
            );
        }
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
