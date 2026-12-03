// WO-11 end-to-end: real Odoo server, real service worker, desktop Chrome.
// Sign in, set up offline access, use the CRM; then kill the browser, stop the
// server and relaunch offline with the same profile: the unlock page, the PIN,
// the pipeline and an offline edit; finally logout and an offline relaunch.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ODOO = process.env.ODOO_DIR;
const PYTHON = process.env.ODOO_PYTHON;
const DB = process.env.ODOO_DB || "wo5_test";
const PORT = 8075;
const BASE = `http://127.0.0.1:${PORT}`;
const DEBUG_PORT = 9333;
const CHROME = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), "wo11-chrome-"));
const OUT = process.env.OUT || ".";
const PIN = "482915";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { browser: null, steps: {} };
const log = (...args) => console.log(new Date().toISOString().slice(11, 19), ...args);

// --- server -----------------------------------------------------------------
let server;
async function startServer() {
    server = spawn(PYTHON, [
        "odoo-bin", "--addons-path=addons,odoo/addons", "--db_host=localhost", "--db_port=5433",
        "--db_user=odoo", "-d", DB, `--http-port=${PORT}`, "--log-level=warn", "--db-filter", `^${DB}$`,
    ], { cwd: ODOO, stdio: "ignore" });
    for (let i = 0; i < 200; i++) {
        const ok = await fetch(`${BASE}/web/login`).then((r) => r.ok, () => false);
        if (ok) return;
        await sleep(250);
    }
    throw new Error("server did not start");
}
async function stopServer() {
    if (!server) return;
    server.kill("SIGTERM");
    await new Promise((r) => server.once("exit", r));
    server = null;
}

// --- chrome / CDP -------------------------------------------------------------
class CDP {
    constructor(ws) {
        this.ws = ws; this.id = 0; this.pending = new Map(); this.listeners = [];
        ws.onmessage = (event) => {
            const msg = JSON.parse(event.data);
            if (msg.id && this.pending.has(msg.id)) {
                const { resolve, reject } = this.pending.get(msg.id);
                this.pending.delete(msg.id);
                msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
            } else if (msg.method) {
                for (const listener of this.listeners) listener(msg);
            }
        };
    }
    send(method, params = {}, sessionId) {
        const id = ++this.id;
        this.ws.send(JSON.stringify({ id, method, params, sessionId }));
        return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
    }
}
async function launchChrome() {
    const proc = spawn(CHROME, [
        "--headless=new", `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${PROFILE}`,
        "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "about:blank",
    ], { stdio: "ignore" });
    let version;
    for (let i = 0; i < 100 && !version; i++) {
        version = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`).then((r) => r.json(), () => null);
        await sleep(100);
    }
    if (!version) throw new Error("chrome did not start");
    const ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    return { proc, cdp: new CDP(ws), browser: version.Browser };
}
async function killChrome(chrome) {
    chrome.proc.kill("SIGKILL");
    await new Promise((r) => chrome.proc.once("exit", r));
    await sleep(800);
}
async function newTab(cdp) {
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    globalThis.currentTab = sessionId;
    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("Runtime.enable", {}, sessionId);
    return sessionId;
}
async function evaluate(cdp, sessionId, expression) {
    const { result, exceptionDetails } = await cdp.send(
        "Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
}
async function navigate(cdp, sessionId, url) {
    const result = await cdp.send("Page.navigate", { url }, sessionId);
    await sleep(500);
    return result;
}
async function waitFor(cdp, sessionId, expression, timeout = 30000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
        const value = await evaluate(cdp, sessionId, expression).catch(() => null);
        if (value) return value;
        await sleep(250);
    }
    throw new Error(`timeout waiting for: ${expression}`);
}
const LAUNCH = `odoo.loader.modules.get("@crm/offline/crm_offline_launch")`;
const SESSION = `odoo.loader.modules.get("@web/session").session`;
const setInput = (selector, value) => `(() => { const el = document.querySelector(${JSON.stringify(selector)});
    el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`;
const click = (selector) => `(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.click(); return true; })()`;
const text = (selector) => `document.querySelector(${JSON.stringify(selector)})?.innerText.trim()`;

// every storage the page can read, for secret scanning
const DUMP_STORAGE = `(async () => {
  const hex = (u) => [...u].map((b) => b.toString(16).padStart(2, "0")).join("");
  const rep = (k, v) => (v instanceof ArrayBuffer ? "hex:" + hex(new Uint8Array(v)) : ArrayBuffer.isView(v) ? "hex:" + hex(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) : (typeof CryptoKey !== "undefined" && v instanceof CryptoKey) ? "[CryptoKey]" : v);
  const parts = [];
  for (const { name } of await indexedDB.databases()) {
    const db = await new Promise((res, rej) => { const r = indexedDB.open(name); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    for (const store of db.objectStoreNames) {
      const rows = await new Promise((res) => { const t = db.transaction(store); const out = []; const c = t.objectStore(store).openCursor();
        c.onsuccess = () => { const cur = c.result; if (cur) { out.push([cur.key, cur.value]); cur.continue(); } else res(out); }; c.onerror = () => res(out); });
      parts.push(JSON.stringify({ db: name, store, rows }, rep));
    }
    db.close();
  }
  for (const name of await caches.keys()) {
    const cache = await caches.open(name);
    for (const request of await cache.keys()) {
      const response = await cache.match(request);
      const type = response.headers.get("content-type") || "";
      parts.push(name + " " + request.url + " " + (type.includes("json") || type.includes("html") ? await response.text() : type));
    }
  }
  parts.push(JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }));
  return parts.join("\\n");
})()`;
function scan(dump, markers) {
    // A match inside a run of hex digits (ciphertext dumped as hex) is a chance
    // match for a short digit-only marker such as the PIN, not a leak.
    const isHex = (c) => /[0-9a-f]/.test(c || "");
    const secretsFound = [];
    const chanceMatchesInHex = [];
    for (const [name, value] of Object.entries(markers)) {
        if (!value) continue;
        for (let at = dump.indexOf(value); at !== -1; at = dump.indexOf(value, at + 1)) {
            const embedded = isHex(dump[at - 1]) && isHex(dump[at + value.length]);
            if (embedded) {
                chanceMatchesInHex.push(name);
            } else if (!secretsFound.includes(name)) {
                secretsFound.push(name);
            }
        }
    }
    return { bytesScanned: dump.length, secretsFound, chanceMatchesInHex };
}

// --- run ----------------------------------------------------------------------
let chrome;
const markers = { pin: PIN };
try {
    await startServer();
    chrome = await launchChrome();
    report.browser = chrome.browser;
    let tab = await newTab(chrome.cdp);
    await chrome.cdp.send("Network.enable", {}, tab);
    const enrollRequests = new Map();
    chrome.cdp.listeners.push(async (msg) => {
        if (msg.method === "Network.responseReceived" && /keyring\/(enroll|recover)/.test(msg.params.response.url)) {
            enrollRequests.set(msg.params.requestId, msg.sessionId);
        }
        if (msg.method === "Network.loadingFinished" && enrollRequests.has(msg.params.requestId)) {
            const body = await chrome.cdp.send("Network.getResponseBody", { requestId: msg.params.requestId }, enrollRequests.get(msg.params.requestId));
            const secret = JSON.parse(body.body).result?.secret;
            if (secret) markers[`recovery_secret_${Object.keys(markers).length}`] = secret;
        }
    });

    log("online: sign in, open the CRM");
    await navigate(chrome.cdp, tab, `${BASE}/web/login`);
    await evaluate(chrome.cdp, tab, `(() => { document.querySelector("input[name=login]").value = "admin";
        document.querySelector("input[name=password]").value = "admin"; document.querySelector("form").submit(); return true; })()`);
    await sleep(2000);
    await navigate(chrome.cdp, tab, `${BASE}/odoo/crm`);
    await waitFor(chrome.cdp, tab, `!!document.querySelector(".o_kanban_view")`);
    markers.browser_cache_secret = await evaluate(chrome.cdp, tab, `${SESSION}.browser_cache_secret`);
    // the worker controls pages from the next load on
    await waitFor(chrome.cdp, tab, `navigator.serviceWorker.ready.then(() => true)`);
    await navigate(chrome.cdp, tab, `${BASE}/odoo/crm`);
    await waitFor(chrome.cdp, tab, `!!navigator.serviceWorker.controller && !!document.querySelector(".o_kanban_view")`);
    report.steps.online = {
        controlled: true,
        launchState: await waitFor(chrome.cdp, tab, `${LAUNCH}.crmOfflineLaunch.state() !== "unknown" && ${LAUNCH}.crmOfflineLaunch.state()`),
        systray: await evaluate(chrome.cdp, tab, text(".o_crm_offline_sync_status")),
    };

    log("set up offline access with a PIN");
    await evaluate(chrome.cdp, tab, click(".o_crm_offline_sync_status button"));
    await waitFor(chrome.cdp, tab, `!!document.querySelector(".o_crm_offline_pin")`);
    await evaluate(chrome.cdp, tab, setInput(".o_crm_offline_pin", PIN));
    await evaluate(chrome.cdp, tab, setInput(".o_crm_offline_pin_confirm", PIN));
    await sleep(300);
    await evaluate(chrome.cdp, tab, click(".o_crm_offline_unlock_submit"));
    await waitFor(chrome.cdp, tab, `${LAUNCH}.crmOfflineLaunch.state() === "unlocked"`, 60000);
    report.steps.setup = { state: "unlocked", notice: await evaluate(chrome.cdp, tab, text(".o_notification")) };

    log("use the CRM online: pipeline and a lead (kept for offline use)");
    await navigate(chrome.cdp, tab, `${BASE}/odoo/crm`);
    await waitFor(chrome.cdp, tab, `${LAUNCH}.crmOfflineLaunch.state() === "unlocked" && !!document.querySelector(".o_kanban_record")`);
    await sleep(1500);
    await evaluate(chrome.cdp, tab, click(".o_kanban_record"));
    await waitFor(chrome.cdp, tab, `!!document.querySelector(".o_form_view .o_field_widget[name=name]")`);
    await sleep(1500);
    // back to the pipeline, as a rep would: kept with the pipeline's offline copy
    await evaluate(chrome.cdp, tab, "(history.back(), true)");
    await waitFor(chrome.cdp, tab, `!!document.querySelector(".o_kanban_record")`);
    await sleep(1500);
    const ownersQuery = `${LAUNCH}.launchWorker.request({ type: "offline_launch_owners" }).then((r) => r?.owners?.length && r)`;
    const owners = await waitFor(chrome.cdp, tab, ownersQuery, 60000).catch(async () => ({
        owners: [],
        prepare: await evaluate(chrome.cdp, tab, `${LAUNCH}.crmOfflineLaunch.plugin.prepare().then(String, (e) => "error " + e.message)`),
    }));
    report.steps.prepared = {
        owners: owners?.owners?.map(({ name, actions }) => ({ name, actions })),
        prepare: owners?.prepare,
        actions: await evaluate(chrome.cdp, tab, `[...${LAUNCH}.crmOfflineLaunch.actions]`),
    };
    if (!report.steps.prepared.owners?.length) {
        throw new Error("not prepared");
    }

    log("stop the server, kill the browser, relaunch offline with the same profile");
    await stopServer();
    await killChrome(chrome);
    chrome = await launchChrome();
    tab = await newTab(chrome.cdp);
    await navigate(chrome.cdp, tab, `${BASE}/odoo/crm`);
    await waitFor(chrome.cdp, tab, `!!document.querySelector(".o_crm_offline_launch")`);
    report.steps.coldLaunchPage = {
        title: await evaluate(chrome.cdp, tab, text(".o_crm_offline_launch h1")),
        noAppData: await evaluate(chrome.cdp, tab, `!document.querySelector(".o_kanban_view") && !document.body.innerText.includes("Acme")`),
        pageScript: await evaluate(chrome.cdp, tab, `({ loader: !!window.odoo?.loader, page: !!odoo.loader?.modules.get("@crm/offline/launch_page/crm_offline_launch_page"),
            failed: odoo.loader ? [...(odoo.loader.failed || [])].slice(0, 5) : null, missing: odoo.loader ? [...(odoo.loader.missing || [])].slice(0, 8) : null,
            jobs: odoo.loader ? [...(odoo.loader.jobs || [])].map((j) => j.name || j).slice(0, 8) : null,
            options: document.querySelectorAll(".o_crm_offline_launch_owner option").length,
            error: document.querySelector(".o_crm_offline_launch_error")?.innerText })`),
    };
    report.steps.coldStorageScanBeforeUnlock = scan(await evaluate(chrome.cdp, tab, DUMP_STORAGE), markers);

    log("wrong PIN, then the right one");
    await evaluate(chrome.cdp, tab, `(() => { document.querySelector(".o_crm_offline_launch_pin").value = "000000";
        document.querySelector(".o_crm_offline_launch").requestSubmit(); return true; })()`);
    report.steps.wrongPin = await waitFor(chrome.cdp, tab, text(".o_crm_offline_launch_error"), 60000);
    await evaluate(chrome.cdp, tab, `(() => { document.querySelector(".o_crm_offline_launch_pin").value = "${PIN}";
        document.querySelector(".o_crm_offline_launch").requestSubmit(); return true; })()`);
    const consoleLines = [];
    const failedRequests = [];
    const requested = new Map();
    await chrome.cdp.send("Network.enable", {}, tab);
    chrome.cdp.listeners.push((msg) => {
        if (msg.method === "Network.requestWillBeSent") requested.set(msg.params.requestId, msg.params.request.url.replace(BASE, "") + " " + (msg.params.request.postData || "").slice(0, 160));
        if (msg.method === "Network.loadingFailed") failedRequests.push(requested.get(msg.params.requestId) || msg.params.requestId);
        if (msg.method === "Runtime.exceptionThrown") consoleLines.push("EXC " + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text).slice(0, 400));
        if (msg.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(msg.params.type)) consoleLines.push(msg.params.type + " " + msg.params.args.map((a) => a.value || a.description || "").join(" ").slice(0, 400));
    });
    await waitFor(chrome.cdp, tab, `location.pathname.startsWith("/odoo/") && !!document.querySelector(".o_kanban_record")`, 45000).catch(async (error) => {
        report.steps.coldBootFailure = {
            href: await evaluate(chrome.cdp, tab, "location.href").catch((e) => e.message),
            body: await evaluate(chrome.cdp, tab, "document.body?.innerText.trim().slice(0, 300)").catch((e) => e.message),
            session: await evaluate(chrome.cdp, tab, `(() => { const s = odoo.loader?.modules.get("@web/session")?.session; return s && { uid: s.uid, cold: s.crm_offline_cold, hash: s.registry_hash }; })()`).catch((e) => e.message),
            launch: await evaluate(chrome.cdp, tab, `${LAUNCH}?.crmOfflineLaunch.state()`).catch((e) => e.message),
            console: consoleLines.filter((l) => !l.includes("Worker service")).slice(0, 15),
            failedRequests: failedRequests.slice(0, 25),
            actionManager: await evaluate(chrome.cdp, tab, `document.querySelector(".o_action_manager")?.innerText.slice(0, 300)`).catch((e) => e.message),
            dialogs: await evaluate(chrome.cdp, tab, `[...document.querySelectorAll(".modal, .o_notification")].map((e) => e.innerText.slice(0, 200))`).catch((e) => e.message),
        };
        throw error;
    });
    await sleep(1500);
    report.steps.coldPipeline = {
        path: await evaluate(chrome.cdp, tab, "location.pathname"),
        cards: await evaluate(chrome.cdp, tab, `[...document.querySelectorAll(".o_kanban_record:not(.o_kanban_ghost)")].map((e) => e.innerText.trim().split("\\n")[0]).filter(Boolean)`),
        sessionHasCacheSecret: await evaluate(chrome.cdp, tab, `"browser_cache_secret" in ${SESSION}`),
        cold: await evaluate(chrome.cdp, tab, `!!${SESSION}.crm_offline_cold`),
    };

    log("offline edit of a lead");
    await evaluate(chrome.cdp, tab, click(".o_kanban_record"));
    await waitFor(chrome.cdp, tab, `!!document.querySelector(".o_form_view .o_field_widget[name=expected_revenue] input")`, 30000);
    await evaluate(chrome.cdp, tab, setInput(".o_field_widget[name=expected_revenue] input", "55000"));
    await sleep(300);
    await evaluate(chrome.cdp, tab, click(".o_form_button_save"));
    await sleep(1500);
    report.steps.coldEdit = {
        commands: await evaluate(chrome.cdp, tab, `${LAUNCH}.crmOfflineLaunch.plugin.store.listCommands().then((c) => c.map((x) => [x.operation, x.payload]))`),
        badge: await evaluate(chrome.cdp, tab, text(".o_crm_offline_pending_sync")),
    };
    report.steps.coldStorageScanAfterUnlock = scan(await evaluate(chrome.cdp, tab, DUMP_STORAGE), markers);

    log("back online: the change syncs; then log out");
    await startServer();
    await killChrome(chrome);
    chrome = await launchChrome();
    tab = await newTab(chrome.cdp);
    await navigate(chrome.cdp, tab, `${BASE}/odoo/crm`);
    await sleep(1500);
    const signInAgain = await evaluate(chrome.cdp, tab, `location.pathname.startsWith("/web/login")`);
    if (signInAgain) {
        // the browser was killed before it saved the session cookie: sign in, as a rep would
        await evaluate(chrome.cdp, tab, `(() => { document.querySelector("input[name=login]").value = "admin";
            document.querySelector("input[name=password]").value = "admin"; document.querySelector("form").submit(); return true; })()`);
        await sleep(2000);
        await navigate(chrome.cdp, tab, `${BASE}/odoo/crm`);
    }
    await waitFor(chrome.cdp, tab, `!!document.querySelector(".o_kanban_view") && ${LAUNCH}.crmOfflineLaunch.state() !== "unknown"`, 60000);
    const stateAfterRestart = await evaluate(chrome.cdp, tab, `${LAUNCH}.crmOfflineLaunch.state()`);
    if (stateAfterRestart === "locked") {
        await evaluate(chrome.cdp, tab, `${LAUNCH}.crmOfflineLaunch.plugin.unlock("${PIN}")`);
    }
    const sync = `odoo.loader.modules.get("@crm/offline/crm_offline_launch").crmOfflineLaunch.plugin.sync`;
    await waitFor(chrome.cdp, tab, `${sync}.status().state === "idle"`, 60000);
    report.steps.reconnect = {
        signInAgain,
        stateAfterRestart,
        serverValue: await evaluate(chrome.cdp, tab, `odoo.loader.modules.get("@web/core/network/rpc").rpc("/web/dataset/call_kw/crm.lead/search_read",
            { model: "crm.lead", method: "search_read", args: [[["expected_revenue", "=", 55000]], ["name", "expected_revenue"]], kwargs: {} })`),
        syncState: await evaluate(chrome.cdp, tab, `${sync}.status().state`),
        pendingAfterSync: await evaluate(chrome.cdp, tab, `${LAUNCH}.crmOfflineLaunch.plugin.store.listCommands().then((c) => c.length)`),
    };
    await evaluate(chrome.cdp, tab, click("button.o_user_menu"));
    await sleep(800);
    await evaluate(chrome.cdp, tab, `(() => { [...document.querySelectorAll(".o-dropdown--menu .dropdown-item, .o-dropdown--menu [role=menuitem]")].find((e) => e.innerText.includes("Log out")).click(); return true; })()`);
    await sleep(3000);

    log("offline relaunch after logout: nothing to unlock");
    await stopServer();
    await killChrome(chrome);
    chrome = await launchChrome();
    tab = await newTab(chrome.cdp);
    await navigate(chrome.cdp, tab, `${BASE}/odoo/crm`);
    await sleep(2000);
    report.steps.afterLogoutOffline = {
        unlockPage: await evaluate(chrome.cdp, tab, `!!document.querySelector(".o_crm_offline_launch")`),
        body: await evaluate(chrome.cdp, tab, "document.body.innerText.trim().split('\\n').filter(Boolean)"),
    };
    report.steps.afterLogoutStorageScan = scan(await evaluate(chrome.cdp, tab, DUMP_STORAGE), markers);
    report.markersScanned = Object.keys(markers);
} catch (error) {
    report.error = String(error.stack || error);
    report.pageAtError = await evaluate(chrome.cdp, globalThis.currentTab, `({ href: location.href, body: document.body?.innerText.slice(0, 400),
        dialogs: [...document.querySelectorAll(".modal, .o_notification")].map((e) => e.innerText.slice(0, 300)) })`).catch((e) => e.message);
    log("ERROR", error.message);
} finally {
    if (chrome) await killChrome(chrome).catch(() => {});
    await stopServer().catch(() => {});
    fs.rmSync(PROFILE, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    fs.writeFileSync(path.join(OUT, "chrome-desktop-launch.json"), JSON.stringify(report, null, 1));
    log("wrote chrome-desktop-launch.json");
}
