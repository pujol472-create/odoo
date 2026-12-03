import { Component, usePlugin } from "@odoo/owl";
import { _t } from "@web/core/l10n/translation";
import { registry } from "@web/core/registry";
import { CrmOfflineSyncPlugin } from "./crm_offline_sync_plugin";

/**
 * Systray status of CRM offline sync: syncing, sign-in needed, or how many
 * offline changes need the rep's review; opens the review.
 */
export class CrmOfflineSyncStatus extends Component {
    static template = "crm.OfflineSyncStatus";

    setup() {
        this.sync = usePlugin(CrmOfflineSyncPlugin);
    }

    get status() {
        return this.sync.status();
    }

    get reviewCount() {
        const { counts = {}, notices = [] } = this.status;
        const expired = notices.filter((notice) => notice.type === "expired").length;
        return (counts.conflict || 0) + (counts.failed || 0) + expired;
    }

    get mode() {
        const { state } = this.status;
        if (state === "paused_auth") {
            return "sign_in";
        }
        if (state === "paused_enrollment") {
            return "revoked";
        }
        if (this.reviewCount) {
            return "review";
        }
        return state === "syncing" ? "syncing" : null;
    }

    get label() {
        switch (this.mode) {
            case "sign_in":
                return _t("Sign in to sync");
            case "revoked":
                return _t("Offline sync stopped");
            case "review":
                return _t("%(count)s to review", { count: this.reviewCount });
            case "syncing":
                return _t("Syncing…");
        }
        return "";
    }

    onClick() {
        if (this.mode === "sign_in") {
            this.sync.signIn();
        } else {
            this.sync.openReview();
        }
    }
}

registry
    .category("systray")
    .add("crm_offline_sync", { Component: CrmOfflineSyncStatus }, { sequence: 1002 });
