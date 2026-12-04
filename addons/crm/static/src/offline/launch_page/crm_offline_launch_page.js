import { CrmOfflineSnapshots } from "@crm/offline/crm_offline_snapshots";
import { CrmOfflineStore } from "@crm/offline/crm_offline_store";
import { MAX_PIN_ATTEMPTS, openKeyring } from "@web/core/offline/offline_keyring";

/** The service worker that keeps the prepared owners (see service_worker.js). */
export const pageWorker = {
    request(message, { timeout = 10000 } = {}) {
        const controller = navigator.serviceWorker?.controller;
        if (!controller) {
            return Promise.resolve(null);
        }
        return new Promise((resolve) => {
            const channel = new MessageChannel();
            const timer = setTimeout(() => resolve(null), timeout);
            channel.port1.onmessage = ({ data }) => {
                clearTimeout(timer);
                resolve(data);
            };
            controller.postMessage(message, [channel.port2]);
        });
    },
};

/** Where to open the CRM once unlocked. */
export function launchTarget(owner) {
    const path = owner.actions?.find((reference) => /^[a-z][a-z0-9_-]*$/.test(reference));
    return path ? `/odoo/${path}` : "/odoo";
}

/**
 * Reopen the CRM offline after a restart (ADR-005): the PIN releases the
 * owner's data key locally; the owner's sealed session (without any secret)
 * and the key are handed to the service worker, in memory only, and the CRM
 * then starts as if the session came from the server.
 *
 * @param {HTMLFormElement} form the page's form
 */
export async function startLaunchPage(
    form,
    { worker = pageWorker, navigate, keyringOptions = {}, storeOptions = {} } = {}
) {
    navigate ||= (url) => window.location.replace(url);
    const text = (key) => form.querySelector(`[data-text="${key}"]`)?.textContent.trim() || key;
    const select = form.querySelector(".o_crm_offline_launch_owner");
    const pin = form.querySelector(".o_crm_offline_launch_pin");
    const submit = form.querySelector(".o_crm_offline_launch_submit");
    const error = form.querySelector(".o_crm_offline_launch_error");
    const fail = (message) => {
        error.textContent = message;
        submit.disabled = false;
    };

    const owners = (await worker.request({ type: "offline_launch_owners" }))?.owners || [];
    if (!owners.length) {
        pin.disabled = submit.disabled = true;
        return fail(text("unprepared"));
    }
    for (const owner of owners) {
        select.append(new Option(`${owner.name} (${owner.db})`, owner.ownerKey));
    }
    select.hidden = form.querySelector(".o_crm_offline_launch_owner_label").hidden =
        owners.length < 2;

    form.addEventListener("submit", (event) => {
        event.preventDefault();
        const owner = owners.find((o) => o.ownerKey === select.value) || owners[0];
        submit.disabled = true;
        error.textContent = "";
        unlock(owner, pin.value).catch(async (caught) => {
            pin.value = "";
            switch (caught?.code) {
                case "wrong_pin": {
                    const keyring = await openKeyring(owner, {
                        checkSecret: null,
                        ...keyringOptions,
                    });
                    const { failedAttempts } = await keyring.status();
                    return fail(`${text("wrong_pin")} ${MAX_PIN_ATTEMPTS - failedAttempts}`);
                }
                case "local_unlock_erased":
                    return fail(text("erased"));
                case "no_local_unlock":
                    return fail(text("no_unlock"));
            }
            return fail(text("failed"));
        });
    });

    async function unlock(owner, secret) {
        const ownerId = { db: owner.db, uid: owner.uid };
        const keyring = await openKeyring(ownerId, { checkSecret: null, ...keyringOptions });
        const dataKey = await keyring.unlockWithPin(secret);
        const store = new CrmOfflineStore({ owner: ownerId, ...storeOptions });
        await store.unlock(dataKey);
        const sessionInfo = await new CrmOfflineSnapshots(store).readBootSession();
        store.dispose();
        if (!sessionInfo || sessionInfo.uid !== owner.uid || sessionInfo.db !== owner.db) {
            throw new Error("not prepared");
        }
        sessionInfo.crm_offline_cold = { ownerKey: owner.ownerKey, actions: owner.actions || [] };
        const reply = await worker.request({
            type: "offline_launch_unlocked",
            ownerKey: owner.ownerKey,
            dataKey,
            sessionInfo,
        });
        if (!reply?.ok) {
            throw new Error("worker unavailable");
        }
        navigate(launchTarget(owner));
    }
}
