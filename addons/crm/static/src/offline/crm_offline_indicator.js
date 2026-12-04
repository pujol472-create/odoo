import { Component, usePlugin } from "@odoo/owl";
import { _t } from "@web/core/l10n/translation";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import { registry } from "@web/core/registry";
import { crmOfflineReads } from "./crm_offline_reads";

const { DateTime } = luxon;

/**
 * Systray note shown while offline copies of CRM data are displayed: they
 * may not reflect the latest server state, and pages or history that were
 * never loaded need a connection (AC-OFF-002.4, 002.5).
 */
export class CrmOfflineIndicator extends Component {
    static template = "crm.OfflineIndicator";

    setup() {
        this.offline = usePlugin(OfflinePlugin);
        this.served = crmOfflineReads.served;
    }

    get visible() {
        return this.offline.isOffline() && Boolean(this.served());
    }

    get savedLabel() {
        const savedAt = DateTime.fromMillis(this.served().savedAt);
        return _t("CRM offline copy, saved %(when)s", { when: savedAt.toRelative() });
    }

    get tooltip() {
        const parts = [_t("This may not reflect the latest changes on the server.")];
        if (this.served().partial) {
            parts.push(_t("More records or older history need a connection."));
        }
        return parts.join(" ");
    }
}

registry
    .category("systray")
    .add("crm_offline", { Component: CrmOfflineIndicator }, { sequence: 1001 });
