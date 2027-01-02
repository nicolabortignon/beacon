# Hadar: password change, admin reset links and a session lifetime cap

> **For Claude:** one branch, `feature/hadar-passwords` (from `develop` at 0.0.50, with `feature/hadar-security-baseline` merged in until it lands on develop), built test-first (superpowers:test-driven-development): server and contract first, then core, web and mobile. It closes follow-ups **F1** and **F2** of the security baseline (`docs/security/baseline.md`), building on its named password rules (`check_rules` with the person's and organisation's names) and its `__Host-` cookie.

**Goal:** a leaked password can be rotated, a forgotten one reset, and no session lives forever. Today nobody can change or reset a password (an admin can only deactivate the account), and a session used every day never ends.

**Not in scope:** email (Deneb): reset links are issued by an admin and shared by hand, as invite links are. Rehashing at sign-in (no parameter change yet). A "sign-in activity" view (F5). Revoking the presented session when someone signs in again from the same browser (F2's second half: low risk, the cap now bounds it).

---

## Decisions

1. **Change your own password** (Settings › Security on web; a Change password screen under the Me tab's security settings on mobile).
   - Current password, new password, confirmation (the confirmation is checked by the client; the server takes the two passwords).
   - The new password must pass `check_rules` with the person's name, their email's name and the organisation's name, and must differ from the current one.
   - On success every **other** session and bearer token of theirs ends (their sockets close with `4001`), and so does any reset link issued by or for them (they're back in control; links they issued carry their authority, so a stolen session's links end with it). Using a reset link and "Sign out other devices" end the links issued by or for the person too. The current session stays, **with a new token**: the web gets a new cookie, mobile the new token in the answer. Same session row, same creation time, so the lifetime cap still counts from the original sign-in.
   - Audited `user.password_changed` with how many sessions ended; never a password.
   - **Every attempt verifies the current password** (Argon2, always, even when the new password is refused), so each one is a guess and failures count: 10 failed attempts in 15 minutes per session, 50 per person for sessions that have failed in that time (as sign-in's per-account cap, so a stolen session guessing can't stop the owner changing it from their own device), and 10 a minute per address. A successful change is forgiven, and so is a right current password with only a refused new one (not a guess).
   - A wrong current password answers `422 validation_failed` on `currentPassword` ("Your current password is incorrect."), listed with anything wrong with the new one; a correct current password with only a weak new one answers `422 weak_password` on `newPassword`, as setup and invites do.
2. **Admin-issued reset links** (Admin › People › a person's menu › "Create password reset link…").
   - **Who:** owners for anyone; admins for members only; never for yourself (change your password instead); only for active people (never deactivated, invited or sample people). A pure rule in `policy.rs`, `create_password_reset`, tested for every pair.
   - **The link:** `/reset/<token>`, 256 bits from the OS, stored as SHA-256, single use, valid 24 hours. Creating one revokes any earlier unused link for that person.
   - **Shown once** in an S2 dialog with a copy button and when it expires. The token is in the answer only: never logged (routes log their template), never audited. The audit entry `user.password_reset_link_created` names the person and nothing else.
   - **It carries the issuer's authority**, as invites do: it works only while the issuer is active and `create_password_reset(issuer's role now, person's role now)` still allows it. Deactivating the issuer or the person revokes it (0003's trigger, extended); a role change revokes the links it puts beyond their issuer's power (as `revoke_invites_beyond` does for invites); and using a link checks again.
   - **Opening it** (public, like `/invite`): the page shows whose account it is (name and email) and asks for the new password twice. Using it checks `check_rules` with names, sets the password, ends **all** of the person's sessions and tokens (closing their sockets), revokes the other links issued by or for them, and signs them in on this device (as accepting an invite does). Audited `user.password_reset` (actor and target: the person; with who issued the link and how many sessions ended).
   - **A bad link** (unknown, expired, used, revoked, or no longer backed by its issuer) gets one answer, `404 reset_link_invalid`: "This link has expired or was already used. Ask an admin for a new one."
   - The preview is limited to 30 a minute per address; using a link to 10 a minute per address and per link.
   - **Someone signed in** who opens a reset link is asked to sign out first, as the invite page does.
3. **"Forgot your password?"** on the web and mobile sign-in screens: a quiet disclosure that reveals "Ask an admin in your organisation for a password reset link." It makes no request, so it reveals nothing about which accounts exist.
4. **Session lifetime cap (F2):** web sessions end 90 days after they were created, mobile ones after 180, however much they're used.
   - `expires_at` never passes `created_at + cap`: at creation, when it slides, and (migration 0032) for existing sessions, so very old ones end at deploy: the changelog says so.
   - The session lookup also checks the cap itself, so no row can outlive it whatever its `expires_at`.
   - Ended rows go with the existing hourly prune (a week after they end), as do ended reset links.
   - The client sees `401` and the usual signed-out flow. A sliding cookie's `Max-Age` follows the capped expiry.
5. **Signed out by a password change.** Sessions ended by a change or a reset are marked (`sessions.revoked_reason`). When one is presented again, the answer is `401 password_changed` ("Your password was changed. Sign in again.") instead of `401 unauthorized`, for the week the row is kept. The web's sign-out flow and the mobile app's show that sentence on the sign-in screen. Older mobile builds read an unknown code as `null`, which already signs them out.
6. **Races.**
   - Two uses of one link at once: the use takes the console lock, then the link's row `for update`, and checks it's unused: exactly one wins; the other gets `reset_link_invalid`.
   - A sign-in that verified the old password while a change or reset commits: the session is created only if the password hash is still the one it verified (the credential row is held `for share`), so no session made with the old password survives.
   - Demoting or deactivating the issuer while a link is used: both hold the console lock, so one sees the other's result.
   - A change, signing out other devices, using a reset link and deactivating someone all lock the person's row (`for no key update`) before their sessions and links, so they queue behind one another and never take the same sessions in different orders. A change that waited for a deactivation, or for its own session to be signed out, is refused (`401`) and records nothing. Links concern two people, so they're locked in ID order everywhere (the server and 0032's trigger).

## Contracts

### Permissions (`policy.rs`)

| `create_password_reset(actor, target_role, target_status, is_self)` | Owner | Admin | Member |
|---|---|---|---|
| … for an active member | ✓ | ✓ | `403` |
| … for an active admin or owner | ✓ | `403` | `403` |
| … for yourself | `403` | `403` | `403` |
| … for someone deactivated or invited | `403` | `403` | `403` |

Sample people are refused by the console's `lock_target` (`403`), as for every console action. `password_reset_carries_authority(issuer_role, target_role)` is the same rule, for using a link.

### Data model: migration `0032_passwords.sql` (0028 when planned; renumbered after 0029 was released in 0.0.59, with 0030 and 0031 claimed provisionally)

```sql
alter table sessions add column revoked_reason text
    check (revoked_reason in ('password_changed', 'password_reset'));
-- A change rotates the session's token; a request in flight with the old one, within a minute,
-- gets a 401 that doesn't clear the (new) cookie.
alter table sessions add column previous_token_hash bytea check (length(previous_token_hash) = 32);
alter table sessions add column token_replaced_at timestamptz;
create index sessions_previous_token_idx on sessions (previous_token_hash)
    where previous_token_hash is not null;

create table password_resets (
    id uuid primary key default uuidv7(),
    user_id uuid not null references users (id) on delete cascade,
    issued_by uuid not null references users (id),
    token_hash bytea not null unique check (length(token_hash) = 32),
    created_at timestamptz not null default now(),
    expires_at timestamptz not null,
    used_at timestamptz,
    revoked_at timestamptz
);
-- At most one open link per person.
create unique index password_resets_one_open_idx on password_resets (user_id)
    where used_at is null and revoked_at is null;
create index password_resets_issuer_idx on password_resets (issued_by)
    where used_at is null and revoked_at is null;

-- The cap, for sessions that exist at deploy.
update sessions set expires_at = created_at + interval '90 days'
    where client = 'web' and expires_at > created_at + interval '90 days';
update sessions set expires_at = created_at + interval '180 days'
    where client = 'mobile' and expires_at > created_at + interval '180 days';
```

0003's `revoke_access_of_deactivated_user()` is replaced to also revoke open reset links issued by or for the person. `tests/sample_data.rs`'s foreign-key list gains the two keys (sample people never issue or receive links). **Rolling back** (by hand): `drop table password_resets; alter table sessions drop column revoked_reason, drop column previous_token_hash, drop column token_replaced_at;`, put back 0003's function, `delete from _sqlx_migrations where version = 32;`. Capped sessions stay capped.

### API (`/api/v1`)

| Method and path | Who | Request | Response |
|---|---|---|---|
| `POST /me/password` (tag `auth`) | signed in | `ChangePasswordRequest {currentPassword, newPassword}` | `200 ChangePasswordResponse {sessionsEnded, token?}`; web: a new `Set-Cookie` |
| `POST /admin/people/{id}/password-reset` (tag `admin`) | owners, admins | — | `201 PasswordResetLink {resetUrl, expiresAt}` |
| `DELETE /admin/people/{id}/password-reset` (tag `admin`, security review) | whoever may create one | — | `204` (also when none is pending: nothing changes, nothing is audited) |
| `GET /password-resets/{token}/preview` (tag `auth`, public) | anyone with the link | — | `200 PasswordResetPreview {orgName, email, displayName}` |
| `POST /password-resets/{token}/complete` (tag `auth`, public) | anyone with the link | `CompletePasswordResetRequest {newPassword, client}` | `200 AuthResponse` (signed in, as `login`) |

- **Answers:** change: `401`, `403` (cookie without `X-Beacon-Client`), `422 validation_failed` / `weak_password`, `429`. Create and revoke: `401`, `403` (not allowed, yourself, not active, sample), `404`, `429` (`ManagePeople`, 60 a minute; revoking counts only when it revokes a link). Preview and complete: `404 reset_link_invalid`, `422`, `429`.
- **Any signed-in request** may now answer `401 password_changed` (decision 5).
- **`AdminPerson`** gains `passwordResetExpiresAt` (nullable): when their pending reset link stops working, `null` without one.
- **New error codes:** `reset_link_invalid` (404), `password_changed` (401): in `ApiErrorCode` and mobile's `KNOWN_CODES`; mobile's `endsSession` counts `password_changed`.
- **Rate limits** (`auth/rate_limit.rs`): `PasswordChange` (10 failures / 15 min, per session), `PasswordChangePerPerson` (50 failures / 15 min, per person, for sessions that failed), `PasswordChangePerIp` (10 failures / min, per address), `PasswordResetPreview` (30 / min, per address), `PasswordReset` (10 / min, per address and per link).

### Types (`packages/core/src/accounts.ts`, checked by `accounts.contract.ts`)

`ChangePasswordRequest`, `ChangePasswordResponse`, `PasswordResetLink`, `PasswordResetPreview`, `CompletePasswordResetRequest`; `ApiErrorCode` gains the two codes; `AUDIT_ACTIONS` (`auditLog.ts`) the four actions; `AdminPerson.passwordResetExpiresAt`.

### Audit (Elnath)

| Action | Actor | Target | Details |
|---|---|---|---|
| `user.password_changed` | the person | the person | `{sessionsEnded}` |
| `user.password_reset_link_created` | the issuer | the person | `{}` |
| `user.password_reset` | the person | the person | `{issuedBy, sessionsEnded}` |
| `user.password_reset_link_revoked` | the revoker | the person | `{}` (only when a pending link was revoked) |
| `user.role_changed` (existing) | | | gains `resetLinksRevoked` |
| `user.deactivated` (existing) | | | gains `resetLinksRevoked` (issued by or for them) |

### Web

- **Settings › Security** (`routes/settings-security.tsx`): a "Password" section above the devices: an S2 `Form` with a read-only Email field (`autoComplete="username"`, so password managers update the right saved password) and three `TextField type="password"` (Current password `autoComplete="current-password"`; New password and Confirm new password `autoComplete="new-password"`, the rules as help text), "Change password" (accent). Server field errors go on their fields (first invalid one focused); other failures in an `InlineAlert` that takes focus. On success: the fields clear, a toast "Password changed. Other devices were signed out." (or "Password changed." when there were none), and the devices list refreshes.
- **Admin › People** (`people-admin/PersonActions.tsx`, `lib/peopleAdmin.ts`): "Create password reset link…" in `personActions` as decision 2 allows. A confirmation `Dialog` ("Create a password reset link for Ada Lovelace?": the link works once, for 24 hours, and any earlier link stops working; their password keeps working until they use it), then the link shown once: a read-only `TextField` with a copy `ActionButton` (as the invite link) and "Expires {date and time}. It's shown only now." When a link is pending (`passwordResetExpiresAt`), the confirmation says until when and offers "Revoke link"; creating or revoking refreshes the list.
- **`/reset/$token`** (new `routes/reset.tsx`, public like `/invite`): `AuthLayout`, "Reset your password", "For {name} ({email}) at {org}"; New password and Confirm; "Reset password". A bad link: an `InlineAlert` with the one sentence and a link to sign in. Signed in already: asked to sign out first. On success: signed in, to the home page.
- **Sign in** (`routes/sign-in.tsx`): "Forgot your password?" (see Spectrum) revealing the sentence; and when sent here by a `password_changed` sign-out, a neutral `InlineAlert` "Your password was changed. Sign in again." (`?reason=password_changed`, set by the router's sign-out watcher and the shell's guard). Anyone can link to `/sign-in?reason=password_changed` and the notice shows: acceptable (security review), since it's neutral, asks for nothing the page doesn't already ask, and can't be used to sign anyone out.
- **Audit log** (`lib/auditLog.ts`): labels for the four actions.

### Mobile

- **Signed-in devices** (`app/settings/security.tsx`): a "Change password" row opening a new screen (`app/settings/password.tsx`): three secure `TextField`s, the confirmation checked locally, field errors from the server on their fields, "Change password" (accent). On success the new token replaces the old one (`replaceToken` in `lib/session.tsx`: put to use first, so a 401 for a request already sent with the old token is ignored, then stored in the Keychain; either order loses the session the same way if the app is closed before the write), a toast, back.
- **Sign in** (`app/(auth)/sign-in.tsx`): "Forgot your password?" (a quiet button with `accessibilityState.expanded`) revealing the sentence; `signedOutReason: 'password_changed'` shows "Your password was changed. Sign in again."
- `KNOWN_CODES` gains both codes; `endsSession` includes `password_changed`; the session reducer keeps the reason.
- Reset links open on the web (the link is a web address); the mobile app has no reset screen.

### Spectrum

- **Web S2 components:** `Form`, `TextField` (`type="password"`), `Button`, `ButtonGroup`, `InlineAlert`, `Dialog`, `DialogContainer`, `ActionMenu`/`MenuItem`, `ActionButton` (copy), `Heading`, `Content`, `Link`, `Disclosure`, `Toast` (through `lib/toast`).
- **"Forgot your password?":** a quiet S2 `Disclosure` (`DisclosureTitle` "Forgot your password?", `DisclosurePanel` with the one sentence): a button with `aria-expanded`, as a toggle should be. Considered: `ContextualHelp` (an icon-only popover, but people look for this question by its words under the form); a `Link` without `href` (a link that acts as a button, the wrong role); `Toast` (vanishes). No custom component.
- **Copy** follows Spectrum's guidelines: sentence case, buttons repeat the verb ("Change password", "Create link", "Reset password").
- **Mobile:** `packages/ui-native` `TextField`, `Button`, `InlineAlert`, `ListItem`, toasts; no new kit component.

### Accessibility

Every field is labelled and its errors are announced (S2 `Form` validation); the first invalid field takes focus after a server refusal; dialogs take and return focus; the copied link is announced by the toast; "Forgot your password?" is a disclosure button with `aria-expanded`.

## Tests

**Rust, policy (unit):** `create_password_reset` for every actor × target role × status × self; `password_reset_carries_authority` agrees.

**Rust, over HTTP against Postgres:**
- `tests/passwords.rs` (change): the right current password changes it (signing in with the new one works, the old one doesn't); a wrong one is `422` on `currentPassword`, the password unchanged; both wrong is one `422` listing both fields; the rules with names (the person's name, email name, organisation); the same password refused; other sessions and tokens end (their next request is `401 password_changed`), this one stays with a new token (web cookie and mobile token; the old token is refused); sockets closed; open reset links revoked; audited without values; rate limits per session (another session of theirs unaffected), per person for sessions that failed, and per address, failures only (a weak new password with the right current one is not one); a cookie request without the web header is `403`.
- `tests/password_resets.rs`: each power-matrix pair over HTTP; never for yourself, deactivated, invited or sample people; the link works once; an expired link (`expires_at` moved back) is refused; a new link revokes the earlier one; the issuer demoted (owner → admin for an admin's link; admin → member), deactivated, or the person promoted beyond the issuer: refused, and revoked at the change; the person deactivated: revoked; using it ends every session and token and signs in on this device (web and mobile); weak and personal passwords refused, the link still usable; every bad link gets the same answer; preview shows name, email and organisation; no token in the logs or the audit log (creation, preview, use); rate limits (preview, use per address and per link, creation); **two uses at once, exactly one wins** (both queued behind the console lock the test holds, then released).
- `tests/auth.rs` / `tests/sessions.rs` (cap): a web session created 90 days ago is refused, 89 days ago works; mobile at 180 and 179; sliding never passes the cap (and the cookie's `Max-Age` follows); the migration's capping of existing rows (a row inserted with a far expiry, then the capping statement's effect through the lookup); pruned a week after the cap.
- **Sign-in race:** a session isn't created when the password changed between verifying and creating (driven by holding the credential row in a test transaction while a sign-in waits on it).
- `tests/sample_data.rs`: the new foreign keys.
- `tests/audit_log.rs`: the three actions listed and filterable.

**TypeScript (Vitest):** web: the Password section (fields, confirmation mismatch, server field errors, success toast and cleared fields), the reset dialog (confirmation, link shown once, copy), `personActions` (the new item per role pair), `/reset/$token` (preview, mismatch, weak password, bad link, success navigation, signed in already), sign-in's "Forgot your password?" and the `password_changed` notice, `lib/auditLog.ts` labels. Mobile: the password screen (local mismatch, server errors, token replaced), the sign-in notice and "Forgot your password?", `endsSession` and `KNOWN_CODES`.

## Tasks (TDD)

1. Plan (this file) and the board.
2. Migration 0032 (planned as 0028); policy rule and tests; error codes; rate limits.
3. Session cap: create, refresh, lookup; `revoked_reason` and `401 password_changed`; tests.
4. Change password: endpoint, rotation, revocation, audit, limits; the sign-in guard; tests.
5. Reset links: create, preview, complete; authority on role change and deactivation; tests.
6. Contract: `openapi_drift`, `packages/api`, `packages/core` and its contract checks.
7. Web: settings, admin dialog, `/reset`, sign-in; audit labels.
8. Mobile: password screen, session reason and token replacement, sign-in.
9. `docs/security/baseline.md` (F1, F2 rows and summary), changelog, the full gate, the board.
10. The security review's fixes (S2-1 and S3 1 to 9): links issued by or for someone end when they change or reset their password or sign out other devices; an explicit revoke and the pending link in the console; the person lock; the replaced-token grace; per-session limits; proxy logging guidance; the deactivation entry's count; `policy::password_reset_usable`; the redacted `Debug`; the unique open-link index; the clients' fixes.

## Follow-ups

- **Tell the person about their reset links** (security review, item 6): when a reset link is created for them, and when one is used, say so in the app (a notification, and the entry in their own activity once F5 exists), and later by email (Deneb). Owners and admins can take over members' accounts with a link by design (it's how a forgotten password is recovered without email), and every link is audited, but the person should learn of it too.
- **Tokens in the URL fragment**, for invites and reset links alike (`/invite#<token>`, `/reset#<token>`): browsers never send the fragment, so tokens would stay out of proxy logs for good. The pages would send the token in the request body. Until then, reverse proxies must not log those paths (`docs/security/baseline.md` F3, `docs/ops/nas.md`). Listed in the baseline's F9.
