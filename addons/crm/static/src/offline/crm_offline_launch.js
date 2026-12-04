import { Plugin, signal, usePlugin } from "@odoo/owl";
import { browser } from "@web/core/browser/browser";
import { DialogPlugin } from "@web/core/dialog/dialog_plugin";
import { GlobalBusPlugin } from "@web/core/global_bus_plugin";
import { _t } from "@web/core/l10n/translation";
import { ConnectionLostError, rpc } from "@web/core/network/rpc";
import { NotificationPlugin } from "@web/core/notifications/notification_plugin";
import { KeyringError, listenForLock, openKeyring } from "@web/core/offline/offline_keyring";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import {
    checkUnlockSecret,
    UNLOCK_POLICY_DEFAULTS,
    UNLOCK_POLICY_HIGH,
} from "@web/core/offline/offline_unlock_policy";
import { ownerKey } from "@web/core/offline/protected_store";
import { registry } from "@web/core/registry";
import { services } from "@web/core/services";
import { user } from "@web/core/user";
import { patch } from "@web/core/utils/patch";
import { session } from "@web/session";
import { CrmOfflineStore } from "./crm_offline_store";
import { CrmOfflineSyncPlugin } from "./crm_offline_sync_plugin";

export const LAUNCH_PAGE = "/crm/offline/launch";
const SALES_GROUP = "sales_team.group_sale_salesman";

// Cached requests the web client needs to start the CRM, recorded while the
// owner's data is unlocked online and answered from it after an offline
// restart (Odoo's own RPC cache needs a secret that is never stored).
const BOOT_TABLES = {
    "/web/action/load": (params, result) => result?.res_model === "crm.lead",
    get_views: (params) => params?.model === "crm.lead",
    has_group: () => true,
    // the pipeline's sales team switcher
    get_team_switcher_data: (params) => params?.model === "crm.team",
    // the stages of the lead form's status bar
    search_read: (params) => params?.model === "crm.stage",
};

/** The worker that keeps the launch data (see service_worker.js). */
export const launchWorker = {
    get controller() {
        return browser.navigator.serviceWorker?.controller || null;
    },

    /** Ask the worker; resolves `null` without a worker or an answer. */
    request(message, { timeout = 10000 } = {}) {
        const controller = this.controller;
        if (!controller) {
            return Promise.resolve(null);
        }
        return new Promise((resolve) => {
            const channel = new MessageChannel();
            const timer = browser.setTimeout(() => resolve(null), timeout);
            channel.port1.onmessage = ({ data }) => {
                browser.clearTimeout(timer);
                resolve(data);
            };
            controller.postMessage(message, [channel.port2]);
        });
    },
};

/** Offline launch state shared with the systray and the dialogs. */
export const crmOfflineLaunch = {
    plugin: null,
    // "unsupported", "unavailable", "setup", "locked", "recover", "unlocked"
    state: signal("unknown"),
    // ids, paths and xml ids of the CRM actions prepared for an offline restart
    actions: new Set(session.crm_offline_cold?.actions || []),
    // database options of the keyring and the store (tests use their own)
    options: { keyring: {}, store: {} },
};

/** A boot request's answer when offline after a restart: the owner's sealed copy. */
export class CrmOfflineBootCache {
    constructor() {
        this.ready = new Promise((resolve) => (this._resolve = resolve));
    }

    setSnapshots(snapshots) {
        this._resolve(snapshots);
    }

    async read(table, key, fallback) {
        try {
            return await fallback();
        } catch (error) {
            if (!(error instanceof ConnectionLostError)) {
                throw error;
            }
            const snapshots = await this.ready;
            const value =
                (await snapshots.readBootResponse(table, key)) ??
                (await this._byReference(snapshots, table, key));
            if (value === undefined) {
                throw error;
            }
            return value;
        }
    }

    /**
     * The same answer asked slightly differently: an action opened by another
     * reference (id, path, xml id), views asked with another context.
     */
    _byReference(snapshots, table, key) {
        const { params } = JSON.parse(key);
        if (table === "/web/action/load") {
            return snapshots.readBootResponse("action", String(params?.action_id));
        }
        if (table === "get_views" && params?.model === "crm.lead") {
            return snapshots.readBootResponse("views", JSON.stringify(params.kwargs?.views));
        }
    }

    invalidate() {}
}

// Boot answers seen before the owner's data is unlocked: memory only, sealed at unlock.
const pendingBoot = [];

function onBootAnswer(url, params, result) {
    const plugin = crmOfflineLaunch.plugin;
    if (plugin?.snapshots) {
        return plugin.recordBoot(url, params, result).catch(() => {});
    }
    const table = params?.method || url;
    if (BOOT_TABLES[table]?.(params, result) && plugin?.state !== "unavailable") {
        pendingBoot.push([url, params, result]);
        pendingBoot.splice(0, pendingBoot.length - 50);
    }
}

/**
 * Keep the answers of the cached requests the CRM starts with, whether they
 * come from the server or from Odoo's RPC cache (which doesn't ask the server
 * again once it has an answer). Installed before the web client starts.
 */
export function installBootRecorder() {
    if (rpc._rpc.crmOfflineBoot) {
        return;
    }
    const send = rpc._rpc;
    rpc._rpc = function (url, params, settings) {
        const promise = send.call(this, url, params, settings);
        if (settings?.cache) {
            promise.then(
                (result) => onBootAnswer(url, params, result),
                () => {}
            );
        }
        return promise;
    };
    rpc._rpc.crmOfflineBoot = true;
}

const coldBootCache = session.crm_offline_cold ? new CrmOfflineBootCache() : null;
if (!coldBootCache) {
    installBootRecorder();
}
if (coldBootCache) {
    // Odoo's RPC cache is off without its secret: answer from the owner's copy
    rpc.setCache(coldBootCache);
}

/**
 * CRM Offline Mode in the web client (#CrmOfflineBootstrap, #OfflineKeyring):
 * set up offline access, unlock it, recover it after signing in again, keep
 * what the CRM needs to reopen offline after a restart, and clear it at
 * logout. The data key exists only in memory: here once unlocked, and in the
 * worker while it lives, so a reload or another tab doesn't ask again.
 */
export class CrmOfflineLaunch extends Plugin {
    sync = usePlugin(CrmOfflineSyncPlugin);
    offline = usePlugin(OfflinePlugin);
    dialog = usePlugin(DialogPlugin);
    notification = usePlugin(NotificationPlugin);

    setup() {
        this.owner = { db: session.db, uid: user.userId };
        this.ownerKey = ownerKey(this.owner);
        this.keyring = null;
        this.store = null;
        this.snapshots = null;
        crmOfflineLaunch.plugin = this;
        if (!this.cold) {
            installBootRecorder(); // again, in case `rpc._rpc` was replaced since
            // Within a tab, Odoo restores the action from the tab's session
            // storage without asking for it: keep the CRM action once shown.
            usePlugin(GlobalBusPlugin).bus.addEventListener("ACTION_MANAGER:UI-UPDATED", () => {
                if (this._recordCurrentAction() && !this._started) {
                    // first CRM screen: offline access is offered to sales users
                    this.ready = this.start().catch(() => this._unsupported());
                }
            });
        }
        this.ready = (this.cold ? this.start() : this._startIfSetUp()).catch(() =>
            this._unsupported()
        );
    }

    _unsupported() {
        crmOfflineLaunch.state.set("unsupported");
    }

    /**
     * Start at once when offline access is set up in this browser (pending
     * work syncs from any screen); otherwise only once the CRM is opened, so
     * other users and apps are left alone.
     */
    async _startIfSetUp() {
        if (!isSupported() || !this.owner.uid) {
            return this._unsupported();
        }
        const keyring = await this._openKeyring();
        if ((await keyring.status()).provisioned && !this._started) {
            return this.start();
        }
    }

    async _openKeyring() {
        // the policy applies when a PIN is chosen (`checkSecret`), not to unlock
        this.keyring ||= await openKeyring(this.owner, {
            checkSecret: null,
            ...crmOfflineLaunch.options.keyring,
        });
        return this.keyring;
    }

    get cold() {
        return Boolean(session.crm_offline_cold);
    }

    async start() {
        this._started = true;
        if (!isSupported() || !this.owner.uid) {
            return this._unsupported();
        }
        if (!this.cold && !(await user.hasGroup(SALES_GROUP))) {
            pendingBoot.length = 0; // not a CRM user: keep nothing
            this.state = "unavailable";
            return crmOfflineLaunch.state.set("unavailable");
        }
        const status = await (await this._openKeyring()).status();
        if (!status.provisioned) {
            return crmOfflineLaunch.state.set("setup");
        }
        if (!status.pin && !status.prf) {
            return crmOfflineLaunch.state.set("recover");
        }
        const reply = await launchWorker.request({
            type: "offline_launch_key",
            ownerKey: this.ownerKey,
        });
        if (reply?.dataKey) {
            return this.attach(reply.dataKey);
        }
        if (this.cold) {
            // reopened offline but the worker forgot the key (it restarted): unlock again
            return browser.location.assign(LAUNCH_PAGE);
        }
        crmOfflineLaunch.state.set("locked");
    }

    // -------------------------------------------------------------------------
    // Set up, unlock, recover
    // -------------------------------------------------------------------------

    /** The unlock secret rules (`web.offline_unlock_policy`) for this user. */
    async checkSecret(secret) {
        const config = await rpc("/crm/offline/config", {}, { silent: true });
        const policy =
            config?.unlock_policy === "high" ? UNLOCK_POLICY_HIGH : UNLOCK_POLICY_DEFAULTS;
        return checkUnlockSecret(secret, policy, {
            login: user.login,
            name: user.name,
            db: session.db,
        });
    }

    /** First use: enroll this browser for recovery, then create the owner's key. */
    async setUp(pin) {
        const answer = await rpc("/web/offline/keyring/enroll", {});
        if (answer?.error === "limit") {
            const error = new KeyringError("enrollment_limit", "Too many devices");
            error.limit = answer.limit;
            throw error;
        }
        const enrollment = this._checkSecretReply(answer);
        // ask the browser not to evict the offline data under storage pressure (best effort)
        browser.navigator.storage?.persist?.().catch(() => {});
        const dataKey = await this.keyring.provision({
            pin,
            recoverySecret: enrollment.secret,
            recoveryKeyId: enrollment.key_id,
        });
        return this.attach(dataKey);
    }

    async unlock(pin) {
        return this.attach(await this.keyring.unlockWithPin(pin));
    }

    /** Signed in again after a logout: reopen the pending work with a new PIN. */
    async recover(pin) {
        const status = await this.keyring.status();
        const answer = await rpc("/web/offline/keyring/recover", { key_id: status.recoveryKeyId });
        if (answer?.error === "revoked" || answer?.error === "unknown") {
            // offline access was revoked for this browser: it can only be set up again
            await this.forget();
            throw new KeyringError("recovery_revoked", "Offline access was revoked");
        }
        const reply = this._checkSecretReply(answer);
        await this.keyring.resetPin({ recoverySecret: reply.secret, pin });
        return this.attach(await this.keyring.unlockWithPin(pin));
    }

    _checkSecretReply(reply) {
        if (reply?.db !== this.owner.db || reply?.uid !== this.owner.uid || !reply.secret) {
            throw new KeyringError("owner_mismatch", "The server answered for another user");
        }
        return reply;
    }

    async attach(dataKey) {
        const status = await this.keyring.status();
        const store = new CrmOfflineStore({
            owner: this.owner,
            enrollmentKeyId: status.recoveryKeyId,
            ...crmOfflineLaunch.options.store,
        });
        store.unlock(dataKey);
        this.store = store;
        // a logout in another tab locks this tab's copy too
        this._stopLockListener?.();
        this._stopLockListener = listenForLock(this.owner, () => this._lockedElsewhere(store));
        this.sync.attach(store);
        this.snapshots = this.sync.snapshots;
        coldBootCache?.setSnapshots(this.snapshots);
        crmOfflineLaunch.state.set("unlocked");
        // reused by a reload or another tab while the worker lives
        launchWorker.request({ type: "offline_launch_unlocked", ownerKey: this.ownerKey, dataKey });
        if (!this.cold) {
            const pending = pendingBoot.splice(0);
            (async () => {
                for (const answer of pending) {
                    await this.recordBoot(...answer);
                }
                await this.prepare();
            })().catch(() => {});
            this.checkEnrollment().catch(() => {});
        }
    }

    // -------------------------------------------------------------------------
    // Preparation (online): what an offline restart needs
    // -------------------------------------------------------------------------

    _recordCurrentAction() {
        // the shown action as the server sent it (`/web/action/load`), which
        // the action manager keeps for the tab
        let action;
        try {
            action = JSON.parse(browser.sessionStorage.getItem("current_action") || "null");
        } catch {
            return false;
        }
        if (action?.res_model === "crm.lead" && action.id) {
            onBootAnswer("/web/action/load", { action_id: action.id }, action);
            return true;
        }
        return false;
    }

    /** Keep a cached boot answer, keyed as `rpc` keys its cache. */
    async recordBoot(url, params, result) {
        const table = params?.method || url;
        if (!BOOT_TABLES[table]?.(params, result)) {
            return;
        }
        if (!this.snapshots) {
            return;
        }
        await this.snapshots.saveBootResponse(table, JSON.stringify({ url, params }), result);
        if (table === "get_views") {
            await this.snapshots.saveBootResponse(
                "views",
                JSON.stringify(params.kwargs?.views),
                result
            );
        }
        if (table === "/web/action/load") {
            const references = [result.id, result.path, result.xml_id].filter(Boolean).map(String);
            for (const reference of references) {
                await this.snapshots.saveBootResponse("action", reference, result);
            }
            const known = references.every((ref) => crmOfflineLaunch.actions.has(ref));
            references.forEach((ref) => crmOfflineLaunch.actions.add(ref));
            if (!known) {
                await this.prepare();
            }
        }
    }

    /**
     * Seal the session (never its secrets), precache the app and the unlock
     * page, and only then tell the worker this owner can reopen offline.
     */
    async prepare() {
        if (!this.snapshots || this.offline.isOffline()) {
            return false;
        }
        const reply = await launchWorker.request({ type: "offline_launch_session" });
        if (!reply?.sessionInfo || reply.sessionInfo.uid !== this.owner.uid) {
            return false;
        }
        await this.snapshots.saveBootSession(reply.sessionInfo);
        const assets = [
            ...document.querySelectorAll("script[src*='/web/assets/'], link[href*='/web/assets/']"),
        ].map((element) => element.src || element.href);
        const prepared = await launchWorker.request(
            {
                type: "offline_launch_prepare",
                descriptor: {
                    ownerKey: this.ownerKey,
                    db: this.owner.db,
                    uid: this.owner.uid,
                    name: user.name,
                    actions: [...crmOfflineLaunch.actions],
                    version: session.registry_hash,
                    launchPage: LAUNCH_PAGE,
                    ready: crmOfflineLaunch.actions.size > 0,
                    preparedAt: Date.now(),
                },
                assets,
                // the app page itself is cached by the worker, without its session info
                pages: [LAUNCH_PAGE],
            },
            { timeout: 60000 }
        );
        return Boolean(prepared?.ok);
    }

    // -------------------------------------------------------------------------
    // Logout, revocation
    // -------------------------------------------------------------------------

    /**
     * Logout: drop the local unlock (the recovery wrap and the sealed pending
     * work stay for the same user), clear the visible copies, lock every tab
     * and make the worker forget this owner.
     */
    async logout() {
        if (!this.keyring) {
            return;
        }
        this._stopLockListener?.();
        await this.keyring.logout();
        const store =
            this.store ||
            new CrmOfflineStore({ owner: this.owner, ...crmOfflineLaunch.options.store });
        await store.logout();
        this.sync.detach();
        this.store = this.snapshots = null;
        await launchWorker.request({ type: "offline_launch_forget", ownerKey: this.ownerKey });
        crmOfflineLaunch.state.set("recover");
    }

    /**
     * The owner logged out in another tab: that tab removed the local unlock
     * and this tab's store dropped its key. Stop showing and syncing the
     * offline data here too; signing in again restores it.
     */
    _lockedElsewhere(store) {
        if (this.store !== store) {
            return;
        }
        this._stopLockListener?.();
        this.sync.detach();
        this.store = this.snapshots = null;
        crmOfflineLaunch.state.set("recover");
    }

    /** Delete this owner's keyring and offline data on this browser. */
    async forget() {
        this._stopLockListener?.();
        const store =
            this.store ||
            new CrmOfflineStore({ owner: this.owner, ...crmOfflineLaunch.options.store });
        await store.destroy();
        await this.keyring.destroy();
        this.sync.detach();
        this.store = this.snapshots = null;
        await launchWorker.request({ type: "offline_launch_forget", ownerKey: this.ownerKey });
        crmOfflineLaunch.state.set("setup");
    }

    /** Recovery revoked for this browser: sync what can be, then forget the owner. */
    async checkEnrollment() {
        const status = await this.keyring.status();
        if (!status.recoveryKeyId) {
            return;
        }
        const reply = await rpc(
            "/web/offline/keyring/status",
            { key_ids: [status.recoveryKeyId] },
            { silent: true }
        );
        if (reply?.[status.recoveryKeyId] !== "revoked") {
            return;
        }
        await this.sync.sync();
        await this.forget();
        this.notification.add(
            _t("Offline access was revoked for this device. Set it up again to use CRM offline."),
            { type: "warning", sticky: true }
        );
    }
}

services.add(CrmOfflineLaunch);

/** Offline access needs Web Crypto and IndexedDB; reopening offline also needs the worker. */
function isSupported() {
    return Boolean(globalThis.crypto?.subtle && globalThis.indexedDB);
}

// The prepared CRM actions open offline after a restart, as visited ones do.
patch(OfflinePlugin.prototype, {
    isAvailableOffline(actionId) {
        const unlocked = session.crm_offline_cold || crmOfflineLaunch.plugin?.store;
        if (unlocked && crmOfflineLaunch.actions.has(String(actionId))) {
            return true;
        }
        return super.isAvailableOffline(...arguments);
    },
});

// Logging out clears this owner's offline copies first.
const userMenuItems = registry.category("user_menuitems");
const logOutItem = userMenuItems.get("log_out");
userMenuItems.add(
    "log_out",
    (env) => {
        const item = logOutItem(env);
        return {
            ...item,
            callback: async () => {
                await crmOfflineLaunch.plugin?.logout().catch(() => {});
                return item.callback();
            },
        };
    },
    { force: true }
);
