<!--lint disable strong-marker-->

# Implementation Plan: WO-15

**Work Order:** WO-15 — Implement offline recovery-secret route and enrollment model
**Sources:**
- WO-15 description;
- blueprint `crm offline mode` (`#OfflineRecoverySecretController`, `OfflineKeyringEnrollment`, ADR-005, Key lifecycle, Integration Contracts);
- the approved WO-1 pass-2 design (`.sw-factory/WO-1/pin-policy-and-recovery.md`, Decision 2).

## Scope

This WO is server only, in `web`, plus one hook in `mail`. There is no client code: the browser keyring (WO-3) already takes a hex secret and a `keyId`, and WO-11 wires it.

## Design

**Placement.** The model and routes go in `web`, next to the generic offline infrastructure (ADR-001). `web` does not depend on `mail`, so:
- `web` defines a no-op hook, `res.users._notify_offline_keyring_change()`;
- `mail` overrides it to send the standard security alert, through `_notify_security_setting_update`.

**Model `res.users.offline.keyring`** (`OfflineKeyringEnrollment`):
- **Fields:** `user_id` (required, indexed, cascade), `key_id` (128-bit random hex, unique, server-issued), `name` (device label from the user agent), `create_date`, `last_recovery_date`, `revoke_date`, `revoked_by_id`, and a computed `state` (active or revoked).
- **No secret is stored.**
- **`_allow_sudo_commands = False`,** as for API keys.
- **`_enroll()`:**
  - locks the user row (`FOR NO KEY UPDATE`), so concurrent enrollments can't exceed 20 active rows;
  - creates the row;
  - logs at INFO with the key prefix, login, uid, actor and IP;
  - sends the alert.
- **`_recover(key_id)`:** a single `UPDATE … SET last_recovery_date … WHERE key_id AND user_id AND revoke_date IS NULL RETURNING id`. If no row is updated, it reports `revoked` or `unknown` (another user's key is `unknown`).
- **`_status(key_ids)`:** at most 20 ids; returns active, revoked or unknown for each, and no secrets.
- **`_secret(user_id, key_id, dbname)`:** `odoo.tools.misc.hmac(env(su=True), "offline_recovery_key", (1, dbname, user_id, key_id))`.
- **`action_revoke()`** (`@check_identity`) calls `_revoke()`. It is allowed for a system user or for the owner of every row; anyone else gets `AccessError`. It sets `revoke_date` and `revoked_by_id`, keeps the row, logs and alerts.

**`res.users`:**
- `offline_keyring_ids` (`user_writeable`, as for `api_key_ids`);
- `action_revoke_offline_keyrings()` (`@check_identity`), which revokes all of the user's active rows (the user themselves, or an admin);
- `_after_session_login()` records the login time in the session as a fresh credential;
- `_has_fresh_credential()` returns true when the last identity check or login was within 10 minutes.

**Controller (`#OfflineRecoverySecretController`).** JSON-RPC POST, `auth='user'`.
- `/web/offline/keyring/enroll`: no parameters; returns `{key_id, secret, db, uid}` or `{error: 'limit'}`.
- `/web/offline/keyring/recover`: takes `key_id`; returns `{key_id, secret, db, uid}` or `{error: 'revoked' | 'unknown'}`.
- `/web/offline/keyring/status`: takes `key_ids` (at most 20); returns `{key_id: state}`.
- Rules for all three routes:
  - internal users only;
  - unexpected parameters raise `BadRequest`, so the owner comes only from the session;
  - enroll and recover without a fresh credential raise `CheckIdentityException`, and the web client's identity dialog then retries;
  - every response carries `Cache-Control: no-store`;
  - the secret is never logged.

**Access:** `base.group_user` reads its own rows; `base.group_system` reads all. No create, write or unlink through the ORM.

**Views:** a "Offline access" section in the Security tab of the user form (admins) and of Preferences (the owner). It lists device, enrolled, last recovery and revoked, with a revoke button per row and "Revoke all".

## Files

1. `addons/web/models/res_users_offline_keyring.py` (new): the model and the `res.users` additions.
2. `addons/web/models/__init__.py`: import.
3. `addons/web/controllers/offline_keyring.py` (new): the routes.
4. `addons/web/controllers/__init__.py`: import.
5. `addons/web/security/ir.access.csv`: two access rows.
6. `addons/web/views/res_users_views.xml` (new): the Security tab sections.
7. `addons/web/__manifest__.py`: the views file.
8. `addons/mail/models/res_users.py`: the alert override.
9. `addons/web/tests/test_offline_keyring.py` (new) and `addons/web/tests/__init__.py`.
10. `addons/mail/tests/test_res_users.py`: alert test in `TestNotifySecurityUpdate`.

## Tests

`HttpCase`, mapped to the WO-1 plan (numbers in parentheses):
- **Access:** unauthenticated, portal and public callers rejected (1); enroll gives one own row, a 64-hex secret, db and uid from the session, and `no-store` (2); recovering your own key gives the same secret and sets `last_recovery_date` (3); another user's key is `unknown`; separate database names give separate secrets (4); extra parameters are rejected (5); a bearer API key is rejected (15).
- **Stability:** a password change, or a change to the session-token inputs (2FA, passkeys), leaves the secret unchanged while `browser_cache_secret` changes (6); changing `database.secret` changes the secret (11).
- **Revocation:**
  - owner revoke needs an identity check (7);
  - a non-owner gets `AccessError`, an admin can revoke (7);
  - revoke-all leaves other users untouched (8);
  - two cursors, revoke against recover: once revoke commits, recover gives no secret (9).
- **Limits and freshness:** a stale session raises `CheckIdentityException`; it passes after an identity check or a fresh login (10); the 20-enrollment limit (11).
- **Leakage:** no secret in logs; the key prefix and actor are logged (12); status returns no secrets and only the caller's keys (14).
- **Alerts:** the security alert is sent on enroll and on revoke (13, in `mail`).
- **Views:** the user form and Preferences load for an admin and for a normal user.

**Runtime:** create `wo15_test` as a template copy of `wo3_test` (crm, mail, web), then run `-u web,mail --test-tags /web:TestOfflineKeyring,/mail:TestNotifySecurityUpdate`.

## Steps

1. Model, access and the `res.users` additions.
2. Controller.
3. `mail` hook.
4. Views and manifest.
5. Tests, run, fix.
6. Review, records, handoff.

## As landed

The plan was followed, with three review adjustments:
- `offline_keyring_ids` is not `user_writeable`;
- the Revoke button sits before the optional columns, and Last Recovery / Revoked By are optional;
- the section heading matches the neighbouring Security sections.
