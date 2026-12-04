import { Component, proxy, t, useProps } from "@odoo/owl";
import { Dialog } from "@web/core/dialog/dialog";
import { _t } from "@web/core/l10n/translation";
import { MAX_PIN_ATTEMPTS } from "@web/core/offline/offline_keyring";
import { crmOfflineLaunch } from "./crm_offline_launch";

const POLICY_MESSAGES = {
    surrounding_whitespace: _t("Don't start or end it with a space."),
    too_long: _t("Use at most 128 characters."),
    numeric_pin_not_allowed: _t("Use a passphrase: a PIN of digits isn't allowed here."),
    too_short: _t("Use a PIN of at least 6 digits or a passphrase of at least 8 characters."),
    repeated: _t("Avoid repeated characters."),
    sequence: _t("Avoid sequences such as 123456."),
    mirrored: _t("Avoid mirrored patterns such as 123321."),
    common: _t("This PIN or passphrase is too common."),
    personal_info: _t("Don't use your name, login or database name."),
};

/**
 * Set up, unlock or recover offline access to the CRM on this device. The PIN
 * or passphrase never leaves the device; offline, it is what opens the CRM.
 */
export class CrmOfflineUnlockDialog extends Component {
    static template = "crm.OfflineUnlockDialog";
    static components = { Dialog };
    props = useProps({
        close: t.function(),
        mode: t.selection(["setup", "unlock", "recover"]),
    });

    setup() {
        this.state = proxy({ pin: "", confirm: "", errors: [], warnings: [], busy: false });
    }

    get title() {
        return {
            setup: _t("Use CRM offline on this device"),
            unlock: _t("Unlock offline CRM"),
            recover: _t("Restore offline CRM"),
        }[this.props.mode];
    }

    get choosing() {
        return this.props.mode !== "unlock";
    }

    async submit() {
        const plugin = crmOfflineLaunch.plugin;
        const { pin, confirm } = this.state;
        this.state.errors = [];
        if (this.choosing) {
            const result = await plugin.checkSecret(pin);
            const errors = result.errors.map((code) => POLICY_MESSAGES[code] || code);
            if (pin !== confirm) {
                errors.push(_t("The two entries don't match."));
            }
            this.state.warnings = result.warnings.includes("date")
                ? [_t("A date is easy to guess.")]
                : [];
            if (errors.length) {
                this.state.errors = errors;
                return;
            }
        }
        this.state.busy = true;
        try {
            await {
                setup: () => plugin.setUp(pin),
                unlock: () => plugin.unlock(pin),
                recover: () => plugin.recover(pin),
            }[this.props.mode]();
        } catch (error) {
            this.state.busy = false;
            this.state.errors = [await this.message(error)];
            return;
        }
        this.props.close();
        plugin.notification.add(
            _t("CRM is available offline on this device. Keep your PIN: it opens the CRM offline."),
            { type: "success" }
        );
    }

    async message(error) {
        switch (error?.code) {
            case "wrong_pin": {
                const { failedAttempts } = await crmOfflineLaunch.plugin.keyring.status();
                return _t("Wrong PIN. %(count)s attempts left before offline access is erased.", {
                    count: MAX_PIN_ATTEMPTS - failedAttempts,
                });
            }
            case "local_unlock_erased":
                crmOfflineLaunch.state.set("recover");
                return _t(
                    "Too many wrong attempts: offline access was erased. Restore it with a new PIN."
                );
            case "owner_mismatch":
                return _t("The server answered for another user. Sign in again.");
            case "enrollment_limit":
                return _t(
                    "Offline access is already set up on %(count)s devices for you. Remove one from your preferences or ask an administrator.",
                    { count: error.limit }
                );
            case "recovery_revoked":
                return _t(
                    "Offline access was revoked for this device, so its unsynced changes can't be opened. Set up offline access again."
                );
        }
        return error?.data?.message || error?.message || _t("Offline access could not be set up.");
    }
}
