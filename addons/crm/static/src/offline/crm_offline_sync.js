import { EventBus } from "@odoo/owl";
import { withExclusiveLock } from "@web/core/offline/offline_keyring";
import { ConnectionLostError } from "@web/core/network/rpc";

export const REPLAY_ROUTE = "/crm/offline/replay";
export const DISCARD_ROUTE = "/crm/offline/discard";

// Server outcomes (WO-5) that end a command but need the rep's review.
const FAILED_OUTCOMES = new Set(["invalid", "denied", "missing", "mismatch"]);
// Outcomes after which the offline copy of the target must not be shown.
const INVALIDATING_OUTCOMES = new Set(["denied", "missing"]);
// Local statuses held for review: never resent, and their dependents wait.
const HELD = new Set(["conflict", "failed"]);
const SESSION_EXPIRED = "odoo.http.session.SessionExpiredException";

/** Default offline copies of a command's target: the lead bundle. */
export function defaultSnapshotKeys(target) {
    return target?.model === "crm.lead" && target.id ? [`lead/${target.id}`] : [];
}

/**
 * Sends the pending `CrmOfflineCommand`s of one owner to the server when the
 * connection allows it (#CrmOfflineSyncCoordinator).
 *
 * - One command per request, in sequence order, with the identity and
 *   payload stored on the device: after a lost response the same command is
 *   sent again and the server returns its original result (receipts).
 * - A command held for review (conflict, failed) or not yet applied blocks
 *   the commands that depend on it; independent commands keep syncing.
 * - Sync pauses on a lost connection, an expired login or a revoked
 *   enrollment, and never runs for anyone but the store's owner.
 * - One tab syncs an owner at a time.
 *
 * Events on `bus`: "STATUS" (the status), "RESULT" ({command, reply}),
 * "SAVED" (everything synced).
 */
export class CrmOfflineSyncCoordinator {
    /**
     * @param {Object} params
     * @param {import("./crm_offline_store").CrmOfflineStore} params.store
     * @param {(route: string, params: Object) => Promise<Object>} params.send
     * @param {() => boolean} params.isCurrentOwner whether the signed-in user
     *  is the store's owner
     * @param {(command: Object, reply: Object) => any} [params.onResult]
     *  refresh projections from an applied or partly applied command
     * @param {(target: Object, command: Object) => any} [params.onRefresh] reload a record
     *  whose result is no longer known
     * @param {(target: Object) => string[]} [params.snapshotKeys]
     * @param {(target: Object) => any} [params.onDenied] stop showing the
     *  offline copies of a record the user can no longer access; by default,
     *  deletes the `snapshotKeys` snapshots
     */
    constructor({
        store,
        send,
        isCurrentOwner,
        onResult = () => {},
        onRefresh = () => {},
        snapshotKeys = defaultSnapshotKeys,
        onDenied,
    }) {
        this.store = store;
        this.send = send;
        this.isCurrentOwner = isCurrentOwner;
        this.onResult = onResult;
        this.onRefresh = onRefresh;
        this.snapshotKeys = snapshotKeys;
        this.onDenied =
            onDenied ||
            (async (target) => {
                for (const key of this.snapshotKeys(target)) {
                    await this.store.deleteSnapshot(key);
                }
            });
        this.bus = new EventBus();
        this.status = { state: "idle", counts: {}, notices: [] };
    }

    /**
     * Sync now (or right after another tab's sync of this owner).
     *
     * @returns {Promise<Object>} the status at the end of the run
     */
    sync() {
        return withExclusiveLock(`crm-offline-sync:${this.store.store.ownerKey}`, () =>
            this._run()
        );
    }

    /** Clear the notices once shown to the rep. */
    clearNotices() {
        this._setStatus({ notices: [] });
    }

    // -------------------------------------------------------------------------
    // Run
    // -------------------------------------------------------------------------

    async _run() {
        if (this.store.locked) {
            return this._setStatus({ state: "locked" });
        }
        if (!this.isCurrentOwner()) {
            // Another user is signed in: their session must never replay this work.
            return this._setStatus({ state: "paused_auth" });
        }
        this._setStatus({ state: "syncing" });
        const waiting = new Set(); // commands not applied: their dependents wait
        for (const command of await this.store.listCommands()) {
            if (HELD.has(command.status)) {
                waiting.add(command.command_id);
                continue;
            }
            if (
                command.status !== "discarded" &&
                this._dependencies(command).some((d) => waiting.has(d))
            ) {
                waiting.add(command.command_id);
                await this._update(command, { status: "blocked" });
                continue;
            }
            const route = command.status === "discarded" ? DISCARD_ROUTE : REPLAY_ROUTE;
            let reply;
            try {
                reply = await this.send(route, { command: this._wire(command) });
            } catch (error) {
                const paused = this._pauseState(error);
                if (paused) {
                    return this._finish(paused);
                }
                // Not a final answer (e.g. a server error): keep it and move on.
                waiting.add(command.command_id);
                await this._update(command, { error: error.message || String(error) });
                continue;
            }
            const outcome = await this._handle(command, reply);
            if (outcome === "pause_auth") {
                return this._finish("paused_auth");
            }
            if (outcome === "pause_enrollment") {
                return this._finish("paused_enrollment");
            }
            if (outcome !== "applied") {
                waiting.add(command.command_id);
            }
        }
        return this._finish("idle");
    }

    /**
     * Apply the server's reply to the local queue.
     *
     * @returns {Promise<string>} "applied" when the command is done and its
     *  dependents may follow, "pause_auth" / "pause_enrollment" to stop the run
     */
    async _handle(command, reply) {
        const { outcome } = reply;
        if (outcome === "applied" || outcome === "conflict") {
            await this.onResult(command, reply);
            this.bus.trigger("RESULT", { command, reply });
        }
        if (outcome === "applied" || outcome === "discarded") {
            // A discard answered "applied" was already processed: its dependents may follow.
            await this.store.removeCommand(command.command_id);
            return outcome;
        }
        if (outcome === "expired") {
            // Already processed; its result is no longer known (AC-OFF-004.12).
            await this.store.removeCommand(command.command_id);
            await this.onRefresh(command.target, command);
            this._setStatus({
                notices: [
                    ...this.status.notices,
                    { command_id: command.command_id, type: "expired" },
                ],
            });
            return "applied";
        }
        if (outcome === "conflict") {
            await this._update(command, {
                status: "conflict",
                result: {
                    conflicts: reply.conflicts || {},
                    applied_fields: reply.applied_fields || [],
                    server_values: reply.server_values || {},
                    reason: reply.reason,
                },
            });
            return outcome;
        }
        if (outcome === "dependency_blocked") {
            await this._update(command, {
                status: "blocked",
                result: { blocked_by: reply.blocked_by },
            });
            return outcome;
        }
        if (outcome === "auth_required") {
            return "pause_auth";
        }
        if (outcome === "denied" && /_enrollment$/.test(reply.reason || "")) {
            return "pause_enrollment";
        }
        if (FAILED_OUTCOMES.has(outcome)) {
            if (INVALIDATING_OUTCOMES.has(outcome)) {
                await this.onDenied(command.target);
            }
            await this._update(command, {
                status: "failed",
                result: { outcome, message: reply.message || "" },
            });
            return outcome;
        }
        // Unknown outcome: keep the command untouched for a later run.
        return outcome;
    }

    // -------------------------------------------------------------------------
    // Helpers
    // -------------------------------------------------------------------------

    _dependencies(command) {
        const dependencies = [...(command.dependencies || [])];
        if (command.target?.local_ref) {
            dependencies.push(command.target.local_ref);
        }
        return dependencies;
    }

    /** The command as sent: without the local review state. */
    _wire(command) {
        const { status, result, error, ...wire } = command;
        return wire;
    }

    _pauseState(error) {
        if (error instanceof ConnectionLostError || error?.name === "ConnectionLostError") {
            return "paused_offline";
        }
        if (error?.exceptionName === SESSION_EXPIRED || error?.data?.name === SESSION_EXPIRED) {
            return "paused_auth";
        }
        return null;
    }

    async _update(command, changes) {
        if (Object.keys(changes).some((key) => command[key] !== changes[key])) {
            await this.store.updateCommand(command.command_id, changes);
        }
    }

    async _finish(state) {
        const counts = { pending: 0, blocked: 0, conflict: 0, failed: 0 };
        for (const command of await this.store.listCommands()) {
            const status = command.status === "discarded" ? "pending" : command.status;
            counts[status in counts ? status : "pending"]++;
        }
        const status = this._setStatus({ state, counts });
        if (state === "idle" && Object.values(counts).every((count) => count === 0)) {
            this.bus.trigger("SAVED", status);
        }
        return status;
    }

    _setStatus(changes) {
        this.status = { ...this.status, ...changes };
        this.bus.trigger("STATUS", this.status);
        return this.status;
    }
}
