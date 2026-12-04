// Shared helpers of the WO-14 device scenarios: a real Odoo server, a real
// Chromium browser driven over the DevTools protocol, and the page helpers.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const ODOO = process.env.ODOO_DIR;
export const PYTHON = process.env.ODOO_PYTHON;
export const DB = process.env.ODOO_DB || "wo14_e2e";
export const PORT = Number(process.env.ODOO_PORT || 8075);
export const BASE = `http://127.0.0.1:${PORT}`;
const DEBUG_PORT = 9334;
const CHROME = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const ODOO_ARGS = ["--addons-path=addons,odoo/addons", "--db_host=localhost", "--db_port=5433", "--db_user=odoo", "-d", DB];

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const log = (...args) => console.log(new Date().toISOString().slice(11, 19), ...args);

// --- server -------------------------------------------------------------------
/** An Odoo server on a port; a second one on another port plays "the office" while the rep is offline. */
export class Server {
    constructor(port = PORT) {
        this.port = port;
        this.base = `http://127.0.0.1:${port}`;
    }
    async start() {
        this.proc = spawn(PYTHON, ["odoo-bin", ...ODOO_ARGS, `--http-port=${this.port}`, "--log-level=warn", "--db-filter", `^${DB}$`],
            { cwd: ODOO, stdio: ["ignore", "ignore", "pipe"] });
        this.stderr = "";
        this.proc.stderr.on("data", (chunk) => (this.stderr = (this.stderr + chunk).slice(-20000)));
        for (let i = 0; i < 240; i++) {
            if (await fetch(`${this.base}/web/login`).then((r) => r.ok, () => false)) return this;
            await sleep(250);
        }
        throw new Error(`server on ${this.port} did not start`);
    }
    async stop() {
        if (!this.proc) return;
        this.proc.kill("SIGTERM");
        await new Promise((r) => this.proc.once("exit", r));
        this.proc = null;
    }
}
/** Run an Odoo command line (e.g. a module upgrade) while the server is stopped. */
export function odooCommand(args, input) {
    const result = spawnSync(PYTHON, ["odoo-bin", ...args, ...ODOO_ARGS, "--log-level=warn"], { cwd: ODOO, input, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`odoo-bin ${args.join(" ")} failed: ${result.stderr.slice(-400)}`);
    return result.stdout;
}
/** Every server session ends (the login expires). */
export function expireSessions() {
    const dir = path.join(os.homedir(), "Library/Application Support/Odoo/sessions");
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
}

/** JSON-RPC as another user, e.g. an administrator changing data meanwhile. */
export async function serverCall(base, login, password, model, method, args, kwargs = {}) {
    const auth = await fetch(`${base}/web/session/authenticate`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", params: { db: DB, login, password } }),
    });
    const cookie = auth.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const response = await fetch(`${base}/web/dataset/call_kw/${model}/${method}`, {
        method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ jsonrpc: "2.0", params: { model, method, args, kwargs } }),
    }).then((r) => r.json());
    if (response.error) throw new Error(JSON.stringify(response.error.data?.message || response.error));
    return response.result;
}

// --- browser ------------------------------------------------------------------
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
    /** A DevTools call; one that gets no answer fails instead of stalling the run. */
    send(method, params = {}, sessionId, timeout = 90000) {
        const id = ++this.id;
        this.ws.send(JSON.stringify({ id, method, params, sessionId }));
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`no answer to ${method} within ${timeout} ms`));
            }, timeout);
            this.pending.set(id, {
                resolve: (value) => (clearTimeout(timer), resolve(value)),
                reject: (error) => (clearTimeout(timer), reject(error)),
            });
        });
    }
}

export class Browser {
    constructor(profile) {
        this.profile = profile || fs.mkdtempSync(path.join(os.tmpdir(), "wo14-chrome-"));
    }
    async launch() {
        this.proc = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${this.profile}`,
            "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--window-size=1440,1000", "about:blank"], { stdio: "ignore" });
        let version;
        for (let i = 0; i < 100 && !version; i++) {
            version = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`).then((r) => r.json(), () => null);
            await sleep(100);
        }
        if (!version) throw new Error("browser did not start");
        const ws = new WebSocket(version.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
        this.cdp = new CDP(ws);
        this.version = version.Browser;
        return this;
    }
    /** Quit normally: the browser saves its cookies, as when a phone restarts. */
    async close() {
        if (!this.proc) return;
        await this.cdp.send("Browser.close").catch(() => {});
        await new Promise((r) => (this.proc.exitCode !== null ? r() : this.proc.once("exit", r)));
        this.proc = null;
        await sleep(800);
    }
    /** SIGKILL, as when the browser crashes or is killed by the system. */
    async kill() {
        if (!this.proc) return;
        this.proc.kill("SIGKILL");
        await new Promise((r) => this.proc.once("exit", r));
        this.proc = null;
        await sleep(800);
    }
    async restart() {
        await this.kill();
        return this.launch();
    }
    async newTab() {
        const { targetId } = await this.cdp.send("Target.createTarget", { url: "about:blank" });
        const { sessionId } = await this.cdp.send("Target.attachToTarget", { targetId, flatten: true });
        await this.cdp.send("Page.enable", {}, sessionId);
        await this.cdp.send("Runtime.enable", {}, sessionId);
        return new Tab(this, sessionId);
    }
    remove() {
        fs.rmSync(this.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    }
}

export class Tab {
    constructor(browser, sessionId) {
        this.browser = browser;
        this.sessionId = sessionId;
    }
    send(method, params) {
        return this.browser.cdp.send(method, params, this.sessionId);
    }
    async eval(expression) {
        const { result, exceptionDetails } = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
        return result.value;
    }
    async goto(url) {
        await this.send("Page.navigate", { url: url.startsWith("http") ? url : BASE + url });
        await sleep(600);
    }
    async waitFor(expression, timeout = 30000) {
        const start = Date.now();
        let last;
        while (Date.now() - start < timeout) {
            last = await this.eval(expression).catch((e) => (last = e.message, null));
            if (last) return last;
            await sleep(250);
        }
        throw new Error(`timeout waiting for: ${expression.slice(0, 160)}`);
    }
    click(selector) {
        return this.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error("no element ${selector.replace(/"/g, "'")}"); el.click(); return true; })()`);
    }
    clickText(selector, text) {
        return this.eval(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.innerText.includes(${JSON.stringify(text)}));
            if (!el) throw new Error("no ${selector.replace(/"/g, "'")} with ${text.replace(/"/g, "'")}"); el.click(); return true; })()`);
    }
    setInput(selector, value) {
        return this.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error("no input ${selector.replace(/"/g, "'")}");
            el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
    }
    /** Type as a keyboard would, into the focused field. */
    async type(selector, text) {
        await this.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error("no field"); el.focus(); return true; })()`);
        await this.send("Input.insertText", { text });
    }
    text(selector) {
        return this.eval(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.innerText.trim()).join(" | ")`);
    }
    count(selector) {
        return this.eval(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
    }
}

// --- the CRM in the page -----------------------------------------------------------
export const LAUNCH = `odoo.loader.modules.get("@crm/offline/crm_offline_launch").crmOfflineLaunch`;
export const SESSION = `odoo.loader.modules.get("@web/session").session`;

export async function signIn(tab, login, password = login) {
    await tab.goto("/web/login");
    await tab.waitFor(`!!document.querySelector("input[name=login]")`);
    await tab.eval(`(() => { document.querySelector("input[name=login]").value = ${JSON.stringify(login)};
        document.querySelector("input[name=password]").value = ${JSON.stringify(password)}; document.querySelector("form").submit(); return true; })()`);
    await tab.waitFor(`location.pathname.startsWith("/odoo")`, 30000);
}

/** Open the pipeline online, signing in again if the browser lost the session cookie. */
export async function openCrm(tab, login) {
    await tab.goto("/odoo/crm");
    await sleep(1000);
    if (await tab.eval(`location.pathname.startsWith("/web/login")`)) {
        await signIn(tab, login);
        await tab.goto("/odoo/crm");
    }
    await tab.waitFor(`!!document.querySelector(".o_kanban_view .o_kanban_record")`, 120000);
    await tab.waitFor(`${LAUNCH}.state() !== "unknown"`, 30000);
}

/** The systray's offline entry: set up, unlock or restore with a PIN. */
export async function offlineDialog(tab, pin) {
    await tab.click(".o_crm_offline_sync_status button");
    await tab.waitFor(`!!document.querySelector(".o_crm_offline_pin")`);
    await tab.setInput(".o_crm_offline_pin", pin);
    if (await tab.count(".o_crm_offline_pin_confirm")) {
        await tab.setInput(".o_crm_offline_pin_confirm", pin);
    }
    await sleep(300);
    await tab.click(".o_crm_offline_unlock_submit");
    await tab.waitFor(`${LAUNCH}.state() === "unlocked"`, 60000);
}

/** The worker controls the page from the next load on. */
export async function waitControlled(tab) {
    await tab.waitFor(`navigator.serviceWorker.ready.then(() => true)`);
    if (!(await tab.eval("!!navigator.serviceWorker.controller"))) {
        await tab.goto("/odoo/crm");
        await tab.waitFor(`!!navigator.serviceWorker.controller && !!document.querySelector(".o_kanban_record")`, 45000);
    }
}

export async function waitPrepared(tab, name) {
    return tab.waitFor(`${LAUNCH.replace(".crmOfflineLaunch", ".launchWorker")}.request({ type: "offline_launch_owners" })
        .then((r) => r?.owners?.find((o) => o.name === ${JSON.stringify(name)}) && r.owners.map((o) => o.name))`, 90000);
}

/** Reopen offline after a restart: the unlock page, then the PIN. */
export async function coldUnlock(tab, pin, ownerName) {
    await tab.goto("/odoo/crm");
    await tab.waitFor(`!!document.querySelector(".o_crm_offline_launch_pin") && !document.querySelector(".o_crm_offline_launch_submit").disabled`);
    if (ownerName) {
        await tab.eval(`(() => { const s = document.querySelector(".o_crm_offline_launch_owner");
            s.value = [...s.options].find((o) => o.text.includes(${JSON.stringify(ownerName)})).value; return true; })()`);
    }
    await tab.eval(`(() => { document.querySelector(".o_crm_offline_launch_pin").value = ${JSON.stringify(pin)};
        document.querySelector(".o_crm_offline_launch").requestSubmit(); return true; })()`);
}

export async function commands(tab) {
    return tab.eval(`${LAUNCH}.plugin.store.listCommands().then((c) => c.filter((x) => x.status !== "discarded").map((x) => ({ op: x.operation, status: x.status, payload: x.payload })))`);
}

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

/** Secrets readable from the page's storage; a short marker inside a hex run is chance. */
export async function scanSecrets(tab, markers) {
    const dump = await tab.eval(DUMP_STORAGE);
    const isHex = (c) => /[0-9a-f]/.test(c || "");
    const found = new Set();
    for (const [name, value] of Object.entries(markers)) {
        if (!value) continue;
        for (let at = dump.indexOf(value); at !== -1; at = dump.indexOf(value, at + 1)) {
            if (!(isHex(dump[at - 1]) && isHex(dump[at + value.length]))) found.add(name);
        }
    }
    return { bytesScanned: dump.length, secretsFound: [...found] };
}
