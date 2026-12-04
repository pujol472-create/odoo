// WO-14 device scenarios on desktop Chrome: a real Odoo server, the real service
// worker and the real browser storage. Each journey is what a sales rep does;
// every check is recorded with its evidence, failed checks included.
//
//   ODOO_DIR=~/dev/odoo ODOO_PYTHON=~/dev/odoo-runtime/venv/bin/python ODOO_DB=wo14_e2e \
//   OUT=../results node run_device_scenarios.mjs
//
// "The connection drops" is the Odoo server stopping, plus the browser's
// offline/online events a device fires when its network changes. While the rep
// is offline, a second server on another port (same database) plays the
// colleagues and the administrator changing data at the office.
import fs from "node:fs";
import path from "node:path";
import {
    BASE, Browser, DB, LAUNCH, PORT, SESSION, Server, coldUnlock, commands, expireSessions, log,
    odooCommand, offlineDialog, openCrm, scanSecrets, serverCall, signIn, sleep, waitControlled,
    waitPrepared,
} from "./lib.mjs";

const OUT = process.env.OUT || ".";
const HERE = path.dirname(new URL(import.meta.url).pathname);
const ONLY = process.env.JOURNEYS?.split(",");
const PIN1 = "482915";
const PIN1_NEW = "559371";
const PIN2 = "731864";
const SYNC = `${LAUNCH}.plugin.sync`;
const app = new Server(PORT);
const office = new Server(PORT + 1);
const report = { target: "desktop Chrome, macOS (headless, DevTools protocol)", db: DB, checks: [], observations: {} };
let journey = "setup";
let F; // fixture ids

function check(id, acs, pass, evidence) {
    report.checks.push({ journey, id, acs, result: pass ? "pass" : "fail", evidence });
    log(pass ? "PASS" : "FAIL", id, JSON.stringify(evidence).slice(0, 240));
    return pass;
}
/** A case this harness could not produce on this target: recorded, never counted as passed. */
function notRun(id, acs, reason, evidence = {}) {
    report.checks.push({ journey, id, acs, result: "not run", evidence: { reason, ...evidence } });
    log("NOT RUN", id, reason);
}
function observe(key, value) {
    (report.observations[journey] ||= {})[key] = value;
}
const admin = (model, method, args, kwargs = {}, server = app) =>
    serverCall(server.base, "admin", "admin", model, method, args, kwargs);
const lead = (id, fields, server = app) =>
    admin("crm.lead", "read", [[id], fields], {}, server).then((r) => r[0]);
const notesOn = (leadId, text, server = app) =>
    admin("mail.message", "search_count", [[["model", "=", "crm.lead"], ["res_id", "=", leadId], ["body", "ilike", text]]], {}, server);

// --- what a rep does ----------------------------------------------------------------
async function notice(tab, part, timeout = 15000) {
    return tab.waitFor(`[...document.querySelectorAll(".o_notification")].map((e) => e.innerText.trim())
        .find((t) => t.includes(${JSON.stringify(part)})) || ""`, timeout).catch(() => null);
}
async function notices(tab) {
    return tab.eval(`[...document.querySelectorAll(".o_notification")].map((e) => e.innerText.trim().replace(/\\s+/g, " "))`);
}
async function closeNotices(tab) {
    await tab.eval(`(document.querySelectorAll(".o_notification .o_notification_close, .o_notification button.btn-close").forEach((b) => b.click()), true)`);
}
async function cards(tab) {
    return tab.eval(`[...document.querySelectorAll(".o_kanban_group")].map((g) => ({
        stage: g.querySelector(".o_column_title")?.innerText.trim(),
        cards: g.querySelectorAll(".o_kanban_record:not(.o_kanban_ghost)").length,
        loadMore: !!g.querySelector(".o_kanban_load_more") }))`);
}
async function openLead(tab, name) {
    await tab.clickText(".o_kanban_record", name);
    await tab.waitFor(`document.querySelector(".o_breadcrumb")?.innerText.includes(${JSON.stringify(name)})
        && !!document.querySelector(".o_form_view .o_field_widget[name=expected_revenue]")`);
    await sleep(1500);
}
async function backToPipeline(tab) {
    await tab.eval("(history.back(), true)");
    await tab.waitFor(`!!document.querySelector(".o_kanban_view .o_kanban_record") && !document.querySelector(".o_form_view")`);
    await sleep(1000);
}
async function editRevenue(tab, value) {
    await tab.setInput(".o_field_widget[name=expected_revenue] input", String(value));
    await sleep(300);
    await tab.click(".o_form_button_save");
    await sleep(1500);
}
async function logNote(tab, body) {
    await tab.click(".o-mail-Chatter-logNote");
    await tab.waitFor(`!!document.querySelector(".o-mail-Composer-input")`);
    await tab.type(".o-mail-Composer-input", body);
    await sleep(300);
    await tab.click(".o-mail-Composer-send");
    await tab.waitFor(`[...document.querySelectorAll(".o-mail-Message")].some((m) => m.innerText.includes(${JSON.stringify(body)}))`);
    await sleep(800);
}
async function openActivityDialog(tab) {
    for (let attempt = 0; attempt < 3; attempt++) {
        await tab.waitFor(`!!document.querySelector(".o-mail-Chatter-activity:not([disabled])")`, 20000);
        await sleep(500);
        await tab.click(".o-mail-Chatter-activity");
        const opened = await tab.waitFor(`!!document.querySelector(".o_crm_offline_activity_dialog")`, 8000).catch(() => false);
        if (opened) return;
    }
    throw new Error("the offline activity dialog did not open");
}
function activityButton(summary, button) {
    return `[...document.querySelectorAll(".o-mail-Activity")].find((a) => a.innerText.includes(${JSON.stringify(summary)}))?.querySelector(${JSON.stringify(button)})`;
}
async function goOffline(tab) {
    await app.stop();
    await tab.eval(`(window.dispatchEvent(new Event("offline")), true)`);
    await tab.waitFor(`${SYNC}.offline.isOffline()`, 30000);
}
async function goOnline(tab) {
    await app.start();
    await tab.eval(`(window.dispatchEvent(new Event("online")), true)`);
    await tab.waitFor(`!${SYNC}.offline.isOffline()`, 60000);
}
/** The sync ran to the end: everything sent, or paused for the rep. */
async function settled(tab, timeout = 90000) {
    await sleep(1000);
    return JSON.parse(await tab.waitFor(`(() => { const s = ${SYNC}.status();
        const done = s.state === "paused_auth" || s.state === "paused_enrollment" || (s.state === "idle" && !(s.counts?.pending > 0));
        return done && JSON.stringify(s); })()`, timeout));
}
async function logout(tab) {
    const item = `[...document.querySelectorAll(".o-dropdown--menu .dropdown-item, .o-dropdown--menu [role=menuitem]")].find((e) => e.innerText.includes("Log out"))`;
    // a background tab doesn't render menus (no animation frames)
    await tab.send("Page.bringToFront");
    for (let attempt = 0; attempt < 3 && !(await tab.eval(`!!${item}`)); attempt++) {
        await closeNotices(tab);
        await tab.click(".o_user_menu button, button.o_user_menu");
        await tab.waitFor(`!!${item}`, 5000).catch(() => null);
    }
    await tab.eval(`(${item}.click(), true)`);
    await tab.waitFor(`location.pathname.startsWith("/web/login")`, 30000);
}
async function systray(tab) {
    return tab.eval(`(() => { const e = document.querySelector(".o_crm_offline_sync_status"); return e ? { mode: e.dataset.mode, label: e.innerText.trim() } : null; })()`);
}
async function reviewItems(tab) {
    return tab.eval(`[...document.querySelectorAll(".o_crm_offline_review_item")].map((item) => ({
        kind: item.dataset.kind,
        title: item.querySelector(".o_crm_offline_review_title")?.innerText.trim(),
        reason: item.querySelector(".o_crm_offline_review_reason")?.innerText.trim(),
        values: [...item.querySelectorAll(".o_crm_offline_conflict_table tbody tr")].map((row) => ({
            field: row.dataset.field,
            viewed: row.querySelector(".o_crm_offline_baseline")?.innerText.trim(),
            server: row.querySelector(".o_crm_offline_server")?.innerText.trim(),
            yours: row.querySelector(".o_crm_offline_proposed")?.innerText.trim() })),
    }))`);
}

// --- journeys -----------------------------------------------------------------------
const browser = new Browser();
let tab;
const markers = { pin1: PIN1, pin1_new: PIN1_NEW, pin2: PIN2 };

/** Sign-in, first use, preparation, restart and unlock, the offline day, reconnect. */
async function J1() {
    tab = await browser.newTab();
    log("J1 online: sign in as rep1, open the CRM");
    await signIn(tab, "rep1");
    await openCrm(tab, "rep1");
    await waitControlled(tab);
    markers.browser_cache_secret_rep1 = await tab.eval(`${SESSION}.browser_cache_secret`);
    const manifest = await tab.send("Page.getAppManifest").catch((e) => ({ error: e.message }));
    const installability = await tab.send("Page.getInstallabilityErrors").catch((e) => ({ error: e.message }));
    observe("install", { manifestUrl: manifest.url, manifestErrors: manifest.errors, installabilityErrors: installability.installabilityErrors });
    check("install-criteria", ["AC-OFF-001.1"], Array.isArray(installability.installabilityErrors) && installability.installabilityErrors.length === 0,
        { manifest: manifest.url, installabilityErrors: installability.installabilityErrors, note: "Chrome's own install check; adding to a phone home screen is a device run" });
    check("first-use-offer", ["AC-OFF-001.3"], (await systray(tab))?.mode === "setup", await systray(tab));

    log("J1 never set up, restarted offline: the offline page explains the first online session");
    await browser.close();
    await app.stop();
    await browser.launch();
    tab = await browser.newTab();
    await tab.goto("/odoo/crm");
    await sleep(2500);
    const firstUse = await tab.text(".o_crm_offline_first_use");
    check("offline-first-use-page", ["AC-OFF-001.3"], firstUse.includes("open it once online"),
        { body: await tab.eval(`document.body.innerText.trim().split("\\n").filter(Boolean).slice(0, 6)`), unlockPage: await tab.count(".o_crm_offline_launch") });

    log("J1 online again: set up offline access, use the pipeline and leads");
    await app.start();
    await openCrm(tab, "rep1");
    await waitControlled(tab);
    await tab.send("Network.enable", {});
    browser.cdp.listeners.push(async (msg) => {
        if (msg.method === "Network.responseReceived" && /keyring\/(enroll|recover)/.test(msg.params.response.url)) {
            const body = await browser.cdp.send("Network.getResponseBody", { requestId: msg.params.requestId }, msg.sessionId).catch(() => null);
            const secret = body && JSON.parse(body.body).result?.secret;
            if (secret) markers[`recovery_secret_${Object.keys(markers).length}`] = secret;
        }
    });
    await offlineDialog(tab, PIN1);
    check("setup", ["AC-OFF-001.4"], (await tab.eval(`${LAUNCH}.state()`)) === "unlocked", { notices: await notices(tab) });
    await tab.goto("/odoo/crm");
    await tab.waitFor(`${LAUNCH}.state() === "unlocked" && !!document.querySelector(".o_kanban_record")`, 45000);
    await sleep(1500);
    const onlinePipeline = await cards(tab);
    observe("onlinePipeline", onlinePipeline);
    for (const name of ["WO14 Acme viewed", "WO14 Initech conflict", "WO14 Umbrella deleted", "WO14 Stark reassigned"]) {
        await openLead(tab, name);
        // the rep reads the lead: its chatter has loaded
        await tab.waitFor(`document.querySelectorAll(".o-mail-Message").length >= 1 && !!document.querySelector(".o-mail-Chatter-activity:not([disabled])")`);
        if (name === "WO14 Acme viewed") {
            await tab.waitFor(`document.querySelectorAll(".o-mail-Message").length >= 3 && !!document.querySelector(".o-mail-Activity")`);
        }
        await sleep(1500);
        await backToPipeline(tab);
    }
    const prepared = await waitPrepared(tab, "Rita Rep").catch((e) => e.message);
    check("prepared", ["AC-OFF-001.2"], Array.isArray(prepared), { owners: prepared });

    log("J1 restart offline: unlock page, wrong PIN, right PIN");
    await browser.close();
    await app.stop();
    await browser.launch();
    tab = await browser.newTab();
    await tab.goto("/odoo/crm");
    await tab.waitFor(`!!document.querySelector(".o_crm_offline_launch_pin")`, 30000);
    check("unlock-before-data", ["AC-OFF-001.4"], (await tab.count(".o_kanban_view")) === 0 && !(await tab.eval(`document.body.innerText.includes("WO14")`)),
        { title: await tab.text(".o_crm_offline_launch h1"), owners: await tab.eval(`[...document.querySelectorAll(".o_crm_offline_launch_owner option")].map((o) => o.text)`) });
    check("storage-scan-locked", ["ADR-005"], (await scanSecrets(tab, markers)).secretsFound.length === 0, await scanSecrets(tab, markers));
    await coldUnlock(tab, "000000");
    const wrong = await tab.waitFor(`document.querySelector(".o_crm_offline_launch_error")?.innerText.trim()`, 60000);
    check("wrong-pin", ["AC-OFF-001.4"], wrong.includes("Wrong PIN"), { message: wrong });
    await coldUnlock(tab, PIN1);
    await tab.waitFor(`location.pathname.startsWith("/odoo") && !!document.querySelector(".o_kanban_record")`, 60000);
    await sleep(2000);
    const offlinePipeline = await cards(tab);
    check("offline-pipeline", ["AC-OFF-001.2", "AC-OFF-002.1"], JSON.stringify(offlinePipeline.map((g) => [g.stage, g.cards])) === JSON.stringify(onlinePipeline.map((g) => [g.stage, g.cards])),
        { online: onlinePipeline, offline: offlinePipeline });
    const indicator = await tab.eval(`(() => { const e = document.querySelector(".o_crm_offline_indicator"); return e && { text: e.innerText.trim(), tooltip: e.dataset.tooltip }; })()`);
    check("stale-indicator", ["AC-OFF-002.4", "AC-OFF-002.5"], !!indicator?.text.includes("offline copy") && !!indicator.tooltip?.includes("latest changes"), indicator);
    const emptyColumn = offlinePipeline.find((g) => g.cards === 0);
    observe("emptyColumnOffline", emptyColumn || null);
    // more cards than were loaded: the button is unavailable and the indicator says why
    const loadMore = await tab.eval(`(() => { const b = document.querySelector(".o_kanban_load_more button"); return b && { text: b.innerText.trim(), disabled: b.disabled, unavailable: b.classList.contains("o_disabled_offline") }; })()`);
    check("pipeline-more-needs-connection", ["AC-OFF-002.5"], !!loadMore?.disabled && !!indicator?.text.includes("reconnect for more"),
        { loadMore, indicator: indicator?.text });

    log("J1 offline: a lead never opened, then a viewed one");
    await tab.clickText(".o_kanban_record", "WO14 Globex unseen");
    const unseen = await notice(tab, "hasn't been opened on this device");
    check("unseen-lead", ["AC-OFF-002.3"], !!unseen && (await tab.count(".o_kanban_view")) === 1,
        { notice: unseen, stillOnPipeline: (await tab.count(".o_kanban_view")) === 1, errorDialog: await tab.count(".o_error_dialog") });
    await closeNotices(tab);
    await openLead(tab, "WO14 Acme viewed");
    await tab.waitFor(`document.querySelectorAll(".o-mail-Message").length >= 3`, 20000).catch(() => null);
    const viewed = await tab.eval(`({
        revenue: document.querySelector(".o_field_widget[name=expected_revenue] input")?.value,
        stage: document.querySelector(".o_statusbar_status button.o_arrow_button_current")?.innerText.trim(),
        description: document.querySelector(".o_field_widget[name=description]")?.innerText.trim(),
        notes: [...document.querySelectorAll(".o-mail-Message-body")].map((e) => e.innerText.trim()).filter(Boolean).slice(0, 5),
        messages: document.querySelectorAll(".o-mail-Message").length,
        activities: [...document.querySelectorAll(".o-mail-Activity")].map((e) => e.innerText.trim().split("\\n")[0]) })`);
    check("viewed-lead", ["AC-OFF-002.2"], viewed.revenue?.includes("10,000") && viewed.notes.some((n) => n.includes("Asked for a demo")) && viewed.activities.length === 1, viewed);
    const olderHistory = await tab.eval(`(() => { const b = [...document.querySelectorAll(".o-mail-Thread button")].find((e) => /load more/i.test(e.innerText));
        return b ? { disabled: b.disabled, unavailable: b.classList.contains("o_disabled_offline") } : null; })()`);
    if (olderHistory && !olderHistory.disabled) {
        await tab.eval(`([...document.querySelectorAll(".o-mail-Thread button")].find((e) => /load more/i.test(e.innerText)).click(), true)`);
        olderHistory.notice = await notice(tab, "Older history");
        await closeNotices(tab);
    }
    const historyIndicator = await tab.text(".o_crm_offline_indicator");
    check("history-more-needs-connection", ["AC-OFF-002.5"], !!olderHistory && (olderHistory.disabled || !!olderHistory.notice) && historyIndicator.includes("reconnect for more"),
        { loadOlder: olderHistory, indicator: historyIndicator });

    log("J1 offline: server-only features");
    const gating = await tab.eval(`({ create: document.querySelector(".o_form_button_create")?.disabled ?? null,
        limited: document.querySelector(".o_crm_offline_limited")?.innerText.trim(),
        won: document.querySelector("button[name=action_set_won_rainbowman]")?.disabled ?? null,
        emailTooltip: document.querySelector(".o_field_widget[name=email_from]")?.dataset.tooltip || null })`);
    await tab.click(".o_cp_action_menus .dropdown-toggle").catch(() => null);
    await sleep(600);
    gating.unavailableMenu = await tab.eval(`[...document.querySelectorAll(".o_menu_item.pe-none")].map((e) => e.innerText.trim())`);
    await tab.click(".o_cp_action_menus .dropdown-toggle").catch(() => null);
    check("server-only-unavailable", ["AC-OFF-006.1"], gating.create === true && gating.won === true && gating.unavailableMenu.includes("Archive") && !!gating.limited, gating);
    // what the rep is told when reaching for a server-only change: hover a read-only field
    const field = await tab.eval(`(() => { const el = document.querySelector(".o_field_widget[name=user_id]"); el.scrollIntoView({ block: "center" });
        const r = el.getBoundingClientRect(); return { x: r.x + Math.min(20, r.width / 2), y: r.y + r.height / 2 }; })()`);
    await sleep(300);
    await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: field.x, y: field.y });
    const tooltip = await tab.waitFor(`document.querySelector(".o-tooltip")?.innerText.trim()`, 5000).catch(() => null);
    await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
    const disabledHover = await tab.eval(`({ won: document.querySelector("button[name=action_set_won_rainbowman]")?.dataset.tooltip || document.querySelector("button[name=action_set_won_rainbowman]")?.title || null })`);
    check("server-only-explained", ["AC-OFF-006.2"], tooltip === "Changing this needs a connection.", { readOnlyFieldTooltip: tooltip, disabledWonButtonHint: disabledHover.won });

    log("J1 offline: the day's work on the viewed lead");
    await editRevenue(tab, 12000);
    const pendingBadge = await tab.text(".o_form_view .o_crm_offline_pending_sync");
    check("edit-pending", ["AC-OFF-003.1", "AC-OFF-003.3", "AC-OFF-003.5"], pendingBadge.length > 0 && (await tab.eval(`document.querySelector(".o_field_widget[name=expected_revenue] input").value`)).includes("12,000"),
        { badge: pendingBadge, saveIndicator: await tab.text(".o_form_status_indicator") });
    await tab.clickText(".o_statusbar_status button", F.stage_names[2]);
    await sleep(1500);
    const stageNow = await tab.text(".o_statusbar_status button.o_arrow_button_current");
    check("stage-pending", ["AC-OFF-003.1"], stageNow.length > 0, { current: stageNow });
    await logNote(tab, "WO14 offline note after the meeting");
    const noteBadge = await tab.eval(`[...document.querySelectorAll(".o-mail-Message")].find((m) => m.innerText.includes("WO14 offline note"))?.querySelector(".o_crm_offline_pending_sync")?.innerText.trim()`);
    check("note-pending", ["AC-OFF-003.1", "AC-OFF-003.3"], noteBadge === "Pending sync", { badge: noteBadge });

    await openActivityDialog(tab);
    await tab.setInput(".o_crm_offline_activity_summary", "WO14 send the quote");
    await tab.setInput(".o_crm_offline_activity_date", "");
    await tab.click(".o_crm_offline_activity_save");
    await sleep(600);
    const dateError = await tab.text(".o_crm_offline_activity_date_error");
    check("local-validation", ["AC-OFF-003.2"], dateError.includes("valid due date") && (await tab.count(".o_crm_offline_activity_dialog")) === 1, { error: dateError });
    await tab.setInput(".o_crm_offline_activity_date", "2026-12-28");
    await tab.click(".o_crm_offline_activity_save");
    await tab.waitFor(`!document.querySelector(".o_crm_offline_activity_dialog") && !!(${activityButton("WO14 send the quote", ".o-mail-Activity-edit")})`);
    await tab.eval(`(${activityButton("WO14 send the quote", ".o-mail-Activity-edit")}).click(), true`);
    await tab.waitFor(`!!document.querySelector(".o_crm_offline_activity_dialog")`);
    await tab.setInput(".o_crm_offline_activity_summary", "WO14 send the revised quote");
    await tab.click(".o_crm_offline_activity_save");
    await tab.waitFor(`!document.querySelector(".o_crm_offline_activity_dialog") && !!(${activityButton("WO14 send the revised quote", ".o-mail-Activity-markDone")})`);
    for (const summary of ["WO14 send the revised quote", "Call back about the demo"]) {
        await tab.eval(`(${activityButton(summary, ".o-mail-Activity-markDone")}).click(), true`);
        await tab.waitFor(`!!document.querySelector(".o-mail-ActivityMarkAsDone button[aria-label='Done']")`);
        await tab.click(".o-mail-ActivityMarkAsDone button[aria-label='Done']");
        await sleep(1200);
    }
    const afterActivities = await tab.eval(`({ activities: document.querySelectorAll(".o-mail-Activity").length,
        messages: [...document.querySelectorAll(".o-mail-Message")].slice(0, 4).map((m) => m.innerText.trim().replace(/\\s+/g, " ").slice(0, 90)) })`);
    check("activity-schedule-edit-complete", ["AC-OFF-003.1"], afterActivities.activities === 0, afterActivities);
    await backToPipeline(tab);

    log("J1 offline: edits that will meet changes made at the office");
    for (const [name, revenue] of [["WO14 Initech conflict", 31000], ["WO14 Umbrella deleted", 41000], ["WO14 Stark reassigned", 51000]]) {
        await openLead(tab, name);
        await editRevenue(tab, revenue);
        if (name === "WO14 Umbrella deleted") {
            // a chain on a lead about to be deleted: the edit depends on the schedule
            await openActivityDialog(tab);
            await tab.setInput(".o_crm_offline_activity_summary", "WO14 visit Umbrella");
            await tab.setInput(".o_crm_offline_activity_date", "2026-12-29");
            await tab.click(".o_crm_offline_activity_save");
            await tab.waitFor(`!document.querySelector(".o_crm_offline_activity_dialog") && !!(${activityButton("WO14 visit Umbrella", ".o-mail-Activity-edit")})`);
            await tab.eval(`(${activityButton("WO14 visit Umbrella", ".o-mail-Activity-edit")}).click(), true`);
            await tab.waitFor(`!!document.querySelector(".o_crm_offline_activity_dialog")`);
            await tab.setInput(".o_crm_offline_activity_summary", "WO14 visit Umbrella with the CTO");
            await tab.click(".o_crm_offline_activity_save");
            await tab.waitFor(`!document.querySelector(".o_crm_offline_activity_dialog")`);
            await sleep(800);
        }
        await backToPipeline(tab);
    }
    const pendingBefore = await commands(tab);
    observe("pendingOffline", pendingBefore.map((c) => `${c.op} ${c.status}`));

    log("J1 the browser is killed offline: pending changes survive");
    await browser.kill();
    await browser.launch();
    tab = await browser.newTab();
    await coldUnlock(tab, PIN1);
    await tab.waitFor(`!!document.querySelector(".o_kanban_record")`, 60000);
    await sleep(1500);
    const pendingAfter = await commands(tab);
    check("pending-survive-kill", ["AC-OFF-003.4"], pendingAfter.length === pendingBefore.length && pendingAfter.length >= 12,
        { before: pendingBefore.length, after: pendingAfter.length, operations: pendingAfter.map((c) => c.op) });
    check("storage-scan-unlocked", ["ADR-005"], (await scanSecrets(tab, markers)).secretsFound.length === 0, await scanSecrets(tab, markers));

    log("J1 meanwhile at the office: a colleague edits, the admin deletes and reassigns");
    await office.start();
    await admin("crm.lead", "write", [[F.conflict], { expected_revenue: 33000 }], {}, office);
    await admin("crm.lead", "unlink", [[F.deleted]], {}, office);
    await admin("crm.lead", "write", [[F.reassigned], { user_id: F.rep2 }], {}, office);
    await office.stop();

    log("J1 the connection returns: sync without the rep acting");
    await goOnline(tab);
    const status = await settled(tab);
    observe("statusAfterReconnect", status);
    const l1 = await lead(F.viewed, ["expected_revenue", "stage_id", "activity_ids"]);
    const receipts = await admin("crm.offline.receipt", "search_read", [[], ["sequence", "outcome", "command_id"]], { order: "id" });
    const sequences = receipts.map((r) => r.sequence);
    check("synced-automatically", ["AC-OFF-004.1"], l1.expected_revenue === 12000 && l1.stage_id?.[0] === F.stages[2], { lead: l1, status });
    const blockedNow = (await commands(tab)).filter((c) => c.status === "blocked").length;
    check("applied-in-order", ["AC-OFF-004.2"], sequences.every((s, i) => i === 0 || s > sequences[i - 1]) && receipts.length === pendingBefore.length - blockedNow,
        { receipts: receipts.map((r) => `${r.sequence}:${r.outcome}`), notSentWhileBlocked: blockedNow });
    const done = await admin("mail.message", "search_read", [[["model", "=", "crm.lead"], ["res_id", "=", F.viewed]], ["body", "id"]], { order: "id desc", limit: 6 });
    check("notes-and-activities-on-server", ["AC-OFF-004.2", "AC-OFF-004.6"],
        (await notesOn(F.viewed, "WO14 offline note after the meeting")) === 1 && l1.activity_ids.length === 0,
        { recent: done.map((m) => m.body.replace(/<[^>]+>/g, " ").trim().slice(0, 80)), openActivities: l1.activity_ids });
    const conflictLead = await lead(F.conflict, ["expected_revenue"]);
    check("conflict-not-overwritten", ["AC-OFF-008.1", "AC-OFF-008.5"], conflictLead.expected_revenue === 33000, conflictLead);
    const reassignedLead = await lead(F.reassigned, ["expected_revenue", "user_id"]);
    check("denied-not-applied", ["AC-OFF-005.2"], reassignedLead.expected_revenue === 50000, reassignedLead);
    const afterSync = await commands(tab);
    const umbrella = afterSync.filter((c) => ["activity_schedule", "activity_write"].includes(c.op) && JSON.stringify(c.payload).includes("Umbrella"));
    check("dependent-of-blocked-waits", ["AC-OFF-004.6"],
        umbrella.find((c) => c.op === "activity_schedule")?.status === "failed" && umbrella.find((c) => c.op === "activity_write")?.status === "blocked",
        { umbrellaChain: umbrella.map((c) => `${c.op} ${c.status}`) });
    const reviewNotice = await notice(tab, "need your review");
    check("review-notified", ["AC-OFF-005.1", "AC-OFF-005.2"], !!reviewNotice, { notice: reviewNotice, systray: await systray(tab) });
    await closeNotices(tab);
    await tab.click(".o_crm_offline_sync_status button");
    await tab.waitFor(`!!document.querySelector(".o_crm_offline_review_item")`);
    const items = await reviewItems(tab);
    const conflict = items.find((i) => i.kind === "conflict");
    check("conflict-review-values", ["AC-OFF-008.2", "AC-OFF-008.6"],
        !!conflict && conflict.values.some((v) => v.viewed.includes("30,000") && v.server.includes("33,000") && v.yours.includes("31,000"))
            && (await tab.count(".o_crm_offline_keep_server")) && (await tab.count(".o_crm_offline_reapply")) && (await tab.count(".o_crm_offline_replace")),
        conflict);
    const failed = items.filter((i) => i.kind === "failed");
    check("failures-kept-with-reason", ["AC-OFF-005.1", "AC-OFF-005.2", "AC-OFF-005.4", "AC-OFF-005.5"],
        failed.length >= 3 && failed.every((i) => i.reason) && failed.some((i) => i.reason.includes("deleted")) && failed.some((i) => i.reason.includes("no longer have access")), failed);
    observe("reviewItems", items.map((i) => `${i.kind}: ${i.title} — ${i.reason}`));
    // the rep has read why: dismiss the two failures, keep the conflict for later
    for (let i = 0; i < failed.length; i++) {
        await tab.click(`.o_crm_offline_review_item[data-kind=failed] .o_crm_offline_dismiss`);
        await sleep(1200);
    }
    observe("afterDismiss", { items: (await reviewItems(tab)).map((i) => `${i.kind}: ${i.title}`), commands: (await commands(tab)).map((c) => `${c.op} ${c.status}`) });
    await tab.clickText(".modal-footer button", "Close");
    await sleep(800);
    const cached = await tab.eval(`${SYNC}.snapshots.cachedLeadIds()`);
    check("lost-access-copy-removed", ["AC-OFF-007.3"], !cached.includes(F.reassigned) && !cached.includes(F.deleted) && cached.includes(F.viewed),
        { reassignedCached: cached.includes(F.reassigned), deletedCached: cached.includes(F.deleted), viewedCached: cached.includes(F.viewed), cachedCount: cached.length });
    await tab.goto("/odoo/crm");
    await tab.waitFor(`!!document.querySelector(".o_kanban_record")`, 45000);
    await sleep(1500);
    check("server-only-back", ["AC-OFF-006.3"], (await tab.eval(`!document.querySelector(".o-kanban-button-new")?.disabled`)) && (await tab.count(".o_crm_offline_indicator")) === 0,
        { newEnabled: await tab.eval(`!document.querySelector(".o-kanban-button-new")?.disabled`), indicator: await tab.count(".o_crm_offline_indicator") });
    observe("afterReconnectSystray", await systray(tab));
}

/** The login expires while offline; a reply is lost mid-sync. */
async function J2() {
    log("J2 reload online: the key is reused in this browser session");
    await tab.goto("/odoo/crm");
    await tab.waitFor(`!!document.querySelector(".o_kanban_record") && ${LAUNCH}.state() === "unlocked"`, 45000);
    await openLead(tab, "WO14 Acme viewed");
    await goOffline(tab);
    await logNote(tab, "WO14 note while the login expired");
    expireSessions();
    await app.start();
    await tab.eval(`(window.dispatchEvent(new Event("online")), true)`);
    const paused = await settled(tab);
    const signInNotice = await notice(tab, "Sign in to sync");
    check("login-expired-asks-sign-in", ["AC-OFF-005.3"], paused.state === "paused_auth" && (await systray(tab))?.mode === "sign_in" && !!signInNotice,
        { status: paused.state, systray: await systray(tab), notice: signInNotice });
    await tab.click(".o_crm_offline_sync_status button");
    await tab.waitFor(`location.pathname.startsWith("/web/login")`);
    await tab.eval(`(() => { document.querySelector("input[name=login]").value = "rep1";
        document.querySelector("input[name=password]").value = "rep1"; document.querySelector("form").submit(); return true; })()`);
    await tab.waitFor(`location.pathname.startsWith("/odoo") && typeof odoo !== "undefined" && !!odoo.loader?.modules.get("@crm/offline/crm_offline_launch")`, 45000);
    await tab.waitFor(`${LAUNCH}.state() === "unlocked"`, 45000);
    const resumed = await settled(tab);
    check("resumed-after-sign-in", ["AC-OFF-005.3"], (await notesOn(F.viewed, "WO14 note while the login expired")) === 1 && !(resumed.counts?.pending > 0),
        { status: resumed, landedOn: await tab.eval("location.pathname") });

    log("J2 a reply is lost mid-sync: the retry applies the note once");
    await tab.goto("/odoo/crm");
    await tab.waitFor(`!!document.querySelector(".o_kanban_record") && ${LAUNCH}.state() === "unlocked"`, 45000);
    await openLead(tab, "WO14 Acme viewed");
    await goOffline(tab);
    await logNote(tab, "WO14 note whose reply was lost");
    let intercepted = 0;
    const lostReply = async (msg) => {
        if (msg.method !== "Fetch.requestPaused" || msg.sessionId !== tab.sessionId) return;
        intercepted++;
        if (intercepted === 1) {
            await tab.send("Fetch.failRequest", { requestId: msg.params.requestId, errorReason: "ConnectionReset" });
        } else {
            await tab.send("Fetch.continueRequest", { requestId: msg.params.requestId });
        }
    };
    browser.cdp.listeners.push(lostReply);
    await tab.send("Fetch.enable", { patterns: [{ urlPattern: "*/crm/offline/replay*", requestStage: "Response" }] });
    await app.start();
    await tab.eval(`(window.dispatchEvent(new Event("online")), true)`);
    await tab.waitFor(`(${intercepted} >= 0) && ${SYNC}.status().state !== "detached"`);
    const start = Date.now();
    while (intercepted < 2 && Date.now() - start < 120000) {
        await sleep(1000);
        if (intercepted === 1) await tab.eval(`(window.dispatchEvent(new Event("online")), true)`);
    }
    const afterRetry = await settled(tab);
    await tab.send("Fetch.disable");
    browser.cdp.listeners.splice(browser.cdp.listeners.indexOf(lostReply), 1);
    const count = await notesOn(F.viewed, "WO14 note whose reply was lost");
    check("lost-reply-applied-once", ["AC-OFF-004.4"], intercepted >= 2 && count === 1 && !(afterRetry.counts?.pending > 0),
        { replayRequests: intercepted, notesOnServer: count, status: afterRetry });
}

/** Two tabs, logout, another rep on the same browser, and the first rep back. */
async function J3() {
    log("J3 two tabs unlocked, logout in one");
    await tab.goto("/odoo/crm");
    await tab.waitFor(`!!document.querySelector(".o_kanban_record") && ${LAUNCH}.state() === "unlocked"`, 45000);
    const other = await browser.newTab();
    await other.goto("/odoo/crm");
    await other.waitFor(`!!document.querySelector(".o_kanban_record") && ${LAUNCH}.state() !== "unknown"`, 45000);
    const otherBefore = await other.eval(`${LAUNCH}.state()`);
    await other.eval(`(window.__wo14Store = ${LAUNCH}.plugin.store, true)`);
    await logout(tab);
    const otherAfter = await other.waitFor(`${LAUNCH}.state() !== "unlocked" && ${LAUNCH}.state()`, 20000).catch(() => "still unlocked");
    const otherTab = await other.eval(`({ storeLocked: window.__wo14Store.locked, sync: ${SYNC}.status().state,
        systray: document.querySelector(".o_crm_offline_sync_status")?.innerText.trim() || null })`);
    check("cross-tab-logout", ["AC-OFF-007.4"], otherBefore === "unlocked" && otherAfter === "recover" && otherTab.storeLocked && otherTab.sync === "detached",
        { otherTabBefore: otherBefore, otherTabAfter: otherAfter, ...otherTab });
    await other.eval("(window.close(), true)").catch(() => null);
    await tab.send("Page.bringToFront");

    log("J3 rep2 signs in on the same browser");
    await signIn(tab, "rep2");
    await openCrm(tab, "rep2");
    const rep2View = await tab.eval(`({ state: ${LAUNCH}.state(), cards: [...document.querySelectorAll(".o_kanban_record")].map((e) => e.innerText.split("\\n")[0]),
        rep1Visible: document.body.innerText.includes("Acme") || document.body.innerText.includes("Initech") })`);
    check("switch-user-sees-nothing", ["AC-OFF-007.1", "AC-OFF-007.2"], rep2View.state === "setup" && !rep2View.rep1Visible, rep2View);
    markers.browser_cache_secret_rep2 = await tab.eval(`${SESSION}.browser_cache_secret`);
    await offlineDialog(tab, PIN2);
    const rep2Commands = await commands(tab);
    check("other-user-pending-unreadable", ["AC-OFF-007.5"], rep2Commands.length === 0, { rep2Commands });
    await openLead(tab, "WO14 Wayne of rep2");
    await backToPipeline(tab);
    const owners = await waitPrepared(tab, "Ray Rep").catch((e) => e.message);
    await browser.close();
    await app.stop();
    await browser.launch();
    tab = await browser.newTab();
    await tab.goto("/odoo/crm");
    await tab.waitFor(`!!document.querySelector(".o_crm_offline_launch_pin")`, 30000);
    const offeredOwners = await tab.eval(`[...document.querySelectorAll(".o_crm_offline_launch_owner option")].map((o) => o.text)`);
    await coldUnlock(tab, PIN2);
    await tab.waitFor(`!!document.querySelector(".o_kanban_record")`, 60000);
    await sleep(1500);
    const rep2Offline = await tab.eval(`({ cards: [...document.querySelectorAll(".o_kanban_record")].map((e) => e.innerText.split("\\n")[0]),
        rep1Visible: /Acme|Initech|Globex|Bulk/.test(document.body.innerText) })`);
    check("switch-user-offline", ["AC-OFF-007.2"], !rep2Offline.rep1Visible && !offeredOwners.some((o) => o.includes("Rita")),
        { preparedOwners: owners, unlockPageOwners: offeredOwners, ...rep2Offline });
    check("storage-scan-rep2", ["ADR-005"], (await scanSecrets(tab, markers)).secretsFound.length === 0, await scanSecrets(tab, markers));

    log("J3 rep1 is back: restore with a new PIN, the kept conflict is there");
    await app.start();
    await tab.goto("/odoo/crm");
    await tab.waitFor(`!!document.querySelector(".o_kanban_record")`, 45000);
    await logout(tab);
    await signIn(tab, "rep1");
    await openCrm(tab, "rep1");
    const back = await systray(tab);
    await offlineDialog(tab, PIN1_NEW);
    const recovered = await settled(tab);
    check("same-user-recovers-work", ["AC-OFF-007.6"], back?.mode === "recover" && recovered.counts?.conflict === 1, { systray: back, status: recovered });
    await tab.click(".o_crm_offline_sync_status button");
    await tab.waitFor(`!!document.querySelector(".o_crm_offline_review_item[data-kind=conflict]")`);
    await tab.click(".o_crm_offline_replace");
    await tab.waitFor(`!!document.querySelector(".o_crm_offline_replacement")`);
    await tab.setInput(".o_crm_offline_replacement", "32000");
    await sleep(300);
    await tab.click(".o_crm_offline_resolve");
    const saved = await notice(tab, "All your offline changes are saved", 60000);
    const resolved = await lead(F.conflict, ["expected_revenue"]);
    check("conflict-replaced-all-saved", ["AC-OFF-008.6", "AC-OFF-004.5"], resolved.expected_revenue === 32000 && !!saved, { lead: resolved, notice: saved });
    await tab.clickText(".modal-footer button", "Close").catch(() => null);
}

/** The server is upgraded and the password changed while a change is pending. */
async function J4() {
    log("J4 a change is pending when the browser closes");
    await tab.goto("/odoo/crm");
    await tab.waitFor(`!!document.querySelector(".o_kanban_record") && ${LAUNCH}.state() === "unlocked"`, 45000);
    const hashBefore = await tab.eval(`${SESSION}.registry_hash`);
    await openLead(tab, "WO14 Acme viewed");
    await goOffline(tab);
    await logNote(tab, "WO14 note across the upgrade");
    await browser.kill();

    log("J4 module upgrade and a password change");
    odooCommand(["-u", "crm", "--stop-after-init"]);
    odooCommand(["shell"], "env['res.users'].search([('login', '=', 'rep1')]).password = 'rep1-changed'\nenv.cr.commit()\n");
    await app.start();
    await browser.launch();
    tab = await browser.newTab();
    await tab.goto("/odoo/crm");
    await sleep(1500);
    const askedToSignIn = await tab.eval(`location.pathname.startsWith("/web/login")`);
    await signIn(tab, "rep1", "rep1-changed");
    await openCrm(tab, "rep1");
    const hashAfter = await tab.eval(`${SESSION}.registry_hash`);
    const mode = await systray(tab);
    if (mode?.mode === "unlock") {
        await offlineDialog(tab, PIN1_NEW);
    }
    const status = await settled(tab);
    check("pending-survives-upgrade", ["AC-OFF-003.4", "AC-OFF-004.1"], (await notesOn(F.viewed, "WO14 note across the upgrade")) === 1,
        { askedToSignIn, systray: mode, status, registryHashChanged: hashBefore !== hashAfter });
    const owners = await waitPrepared(tab, "Rita Rep").catch((e) => e.message);
    await browser.close();
    await app.stop();
    await browser.launch();
    tab = await browser.newTab();
    await coldUnlock(tab, PIN1_NEW);
    const reopened = await tab.waitFor(`!!document.querySelector(".o_kanban_record")`, 60000).catch((e) => e.message);
    check("offline-launch-after-upgrade", ["AC-OFF-001.2", "AC-OFF-001.4"], reopened === true, { owners, reopened });
}

/** Storage full, and site data deleted: the documented limits. */
async function J5() {
    log("J5 storage full while saving offline");
    await openLead(tab, "WO14 Acme viewed");
    await tab.send("Storage.overrideQuotaForOrigin", { origin: BASE, quotaSize: 0 });
    const quota = await tab.eval("navigator.storage.estimate().then((e) => e.quota)");
    if (quota > 0) {
        // this Chrome ignores the DevTools quota override: storage can't be filled from here
        await tab.send("Storage.overrideQuotaForOrigin", { origin: BASE });
        notRun("quota-failure-identified", ["AC-OFF-003.8"], "the DevTools quota override has no effect in this Chrome; covered by the LocalSaveError tests of WO-3, WO-8 and WO-9",
            { reportedQuotaAfterOverride: quota });
        return J5SiteData();
    }
    await editRevenue(tab, 12500);
    const notSaved = await notice(tab, "could not be saved on this device");
    const kept = await tab.eval(`document.querySelector(".o_field_widget[name=expected_revenue] input")?.value`);
    const pendingWhileFull = (await commands(tab)).length;
    await tab.send("Storage.overrideQuotaForOrigin", { origin: BASE });
    await closeNotices(tab);
    await tab.click(".o_form_button_save");
    await sleep(1500);
    const pendingAfter = (await commands(tab)).length;
    check("quota-failure-identified", ["AC-OFF-003.8"], !!notSaved && kept.includes("12,500") && pendingAfter === pendingWhileFull + 1,
        { notice: notSaved, inputKept: kept, pendingWhileFull, pendingAfterRetry: pendingAfter });
    return J5SiteData();
}

async function J5SiteData() {
    log("J5 site data deleted with a change pending");
    await editRevenue(tab, 12600);
    observe("pendingBeforeClear", (await commands(tab)).map((c) => `${c.op} ${c.status} ${JSON.stringify(c.payload)}`));
    await tab.send("Storage.clearDataForOrigin", { origin: BASE, storageTypes: "all" });
    await browser.close();
    await browser.launch();
    tab = await browser.newTab();
    await tab.goto("/odoo/crm");
    await sleep(3000);
    const offlineAfterClear = await tab.eval(`({ url: location.href, unlockPage: !!document.querySelector(".o_crm_offline_launch"),
        text: document.body?.innerText.trim().split("\\n").filter(Boolean).slice(0, 4) })`).catch((e) => ({ error: e.message }));
    await app.start();
    await signIn(tab, "rep1", "rep1-changed");
    await openCrm(tab, "rep1");
    const l1 = await lead(F.viewed, ["expected_revenue"]);
    observe("siteDataDeleted", { offlineAfterClear, systrayAfterSignIn: await systray(tab), serverRevenue: l1.expected_revenue,
        enrollments: await admin("res.users.offline.keyring", "search_read", [[["user_id", "=", F.rep1]], ["name", "state"]]) });
    check("site-data-deletion-limit", ["documented limit"], !offlineAfterClear.unlockPage && l1.expected_revenue === 12000,
        { note: "deleting site data drops unsynced changes and the offline unlock; nothing is recoverable from this device", ...report.observations[journey].siteDataDeleted });
}

// --- run ----------------------------------------------------------------------------
try {
    log("fixtures");
    const out = odooCommand(["shell"], fs.readFileSync(path.join(HERE, "prepare_data.py"), "utf8"));
    F = JSON.parse(out.trim().split("\n").filter((l) => l.startsWith("{")).pop());
    report.fixtures = F;
    expireSessions();
    await app.start();
    await browser.launch();
    report.browserVersion = browser.version;
    report.startedAt = new Date().toISOString();
    for (const [name, run] of Object.entries({ J1, J2, J3, J4, J5 })) {
        if (ONLY && !ONLY.includes(name)) continue;
        journey = name;
        try {
            await run();
        } catch (error) {
            check("journey-completed", [], false, { error: String(error.stack || error).slice(0, 1200),
                page: await tab?.eval(`({ href: location.href, body: document.body?.innerText.slice(0, 500),
                    dialogs: [...document.querySelectorAll(".modal, .o_notification")].map((e) => e.innerText.slice(0, 300)) })`).catch((e) => e.message),
                serverLog: app.stderr?.slice(-1500) });
            break;
        }
    }
} finally {
    report.finishedAt = new Date().toISOString();
    report.markersScanned = Object.keys(markers);
    report.summary = Object.fromEntries(["pass", "fail", "not run"].map((r) => [r, report.checks.filter((c) => c.result === r).length]));
    await browser.kill().catch(() => {});
    await app.stop().catch(() => {});
    await office.stop().catch(() => {});
    browser.remove();
    fs.writeFileSync(path.join(OUT, "chrome-desktop-scenarios.json"), JSON.stringify(report, null, 1));
    log("summary", report.summary);
}
