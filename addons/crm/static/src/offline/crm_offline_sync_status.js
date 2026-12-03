import { Component, usePlugin } from "@odoo/owl";
import { DialogPlugin } from "@web/core/dialog/dialog_plugin";
import { _t } from "@web/core/l10n/translation";
import { registry } from "@web/core/registry";
import { crmOfflineLaunch } from "./crm_offline_launch";
import { CrmOfflineSyncPlugin } from "./crm_offline_sync_plugin";
import { CrmOfflineUnlockDialog } from "./crm_offline_unlock_dialog";

// Offline access not unlocked on this device yet: what the rep can do.
const LAUNCH_MODES = { setup: "setup", locked: "unlock", recover: "recover" };

/**
 * Systray status of CRM Offline Mode: set up, unlock or restore offline
 * access on this device; then syncing, sign-in needed, or how many offline
 * changes need the rep's review.
 */
export class CrmOfflineSyncStatus extends Component {
    static template = "crm.OfflineSyncStatus";

    setup() {
        this.sync = usePlugin(CrmOfflineSyncPlugin);
        this.dialog = usePlugin(DialogPlugin);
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
        if (state === "detached") {
            return LAUNCH_MODES[crmOfflineLaunch.state()] || null;
        }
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
            case "setup":
                return _t("Use offline");
            case "unlock":
                return _t("Unlock offline");
            case "recover":
                return _t("Restore offline");
        }
        return "";
    }

    onClick() {
        if (["setup", "unlock", "recover"].includes(this.mode)) {
            this.dialog.add(CrmOfflineUnlockDialog, { mode: this.mode });
        } else if (this.mode === "sign_in") {
            this.sync.signIn();
        } else {
            this.sync.openReview();
        }
    }
}

registry
    .category("systray")
    .add("crm_offline_sync", { Component: CrmOfflineSyncStatus }, { sequence: 1002 });
