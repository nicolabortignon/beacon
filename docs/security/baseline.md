# Security baseline (Hadar, F34)

The checklist of Beacon's security baseline: what each item requires, whether Beacon meets it, where it's enforced and which test proves it. It covers the server, the web build and how both are deployed. Written for **Hadar** (design doc §10, row 32) and kept up to date as the code changes.

- **Audited:** `develop` at 0.0.47 (`e810b680`), 2027-01-02, by Martin (agent), on `feature/hadar-security-baseline`; rechecked after merging 0.0.48 (Fomalhaut part 3: the organisation's name and logo, whose changes share `ManageOrganisation`, 20 a minute, and whose public logo is in the rate-limit rows below), 0.0.49 and 0.0.50 (Eltanin parts 2 and 3: reporting posts and comments goes through `Report`, deciding through `Moderate`; part 3 adds notifications and tombstones, no endpoints).
- **Passwords (Hadar, F1 and F2):** the rows about password change, reset links, the session lifetime cap and signing out on a password change were closed on `feature/hadar-passwords` (plan `docs/plans/2027-01-02-hadar-passwords.md`), and are marked **fixed** like the baseline's own.
- **Status:** **met**; **fixed**, a gap closed on the Hadar branch (where and its test are named); **follow-up**, a gap left for later, with a recommendation (see [Follow-ups](#follow-ups)); **n/a**, doesn't apply to Beacon yet.
- **Paths:** server files are under `crates/server/src/` unless they say otherwise; tests under `crates/server/tests/`. Line numbers are those of 0.0.47 and drift as the files change: search for the function named.

## Summary

| Area | Met | Fixed on this branch | Follow-up | n/a |
|---|---|---|---|---|
| Authentication | 25 | 7 | 2 | 1 |
| CSRF | 5 | 0 | 0 | 0 |
| Headers | 9 | 5 | 0 | 0 |
| Rate limits | 3 | 2 | 3 | 0 |
| Input and output | 10 | 0 | 1 | 0 |
| Uploads | 7 | 0 | 0 | 0 |
| Authorization and audit | 4 | 1 | 0 | 0 |
| Secrets and logging | 5 | 0 | 2 | 0 |
| Dependencies | 3 | 1 | 2 | 0 |
| Deployment | 6 | 0 | 4 | 0 |
| **Total** | **77** | **16** | **14** | **1** |

The biggest gaps aren't code this branch should write: **there's no TLS in front of staging**, and **the HTTP server has no header-read timeout**. Both are in [Follow-ups](#follow-ups), and in the list [before 0.1.0](#before-010). (The third, **nobody could change or reset a password**, was closed by Hadar's passwords feature: [F1](#f1-password-change-and-reset).)

## Authentication

### Passwords

| Item | Status | Enforced at | Test |
|---|---|---|---|
| Hashed with Argon2id, m=19,456 KiB, t=2, p=1, as PHC strings with a fresh salt. This is OWASP's current baseline (Password Storage Cheat Sheet: "minimum configuration of 19 MiB of memory, an iteration count of 2, and 1 degree of parallelism"), and the PHC string lets the cost be raised later | met | `auth/password.rs:19-23`, `argon2()` `:96-100` | `password.rs` `hashes_are_argon2id_with_the_baseline_cost`, `each_hash_has_its_own_salt` |
| Hashing can't starve the server: it runs on the blocking pool, at most half the cores (1 to 4) at once, and an abandoned request keeps its permit until its hash finishes | met | `auth/password.rs` `Passwords` `:116-177` | `abandoned_requests_never_push_hashing_past_the_limit` |
| Length: 12 to 256 characters, counted in characters, not bytes. No composition rules (NIST SP 800-63B) | met | `check_rules` `auth/password.rs:77-94` | `length_is_counted_in_characters`; `tests/setup.rs` `setup_rejects_weak_passwords`; `tests/invites.rs` `accepting_checks_the_name_and_password` |
| Not the email address | met | `check_rules` | `the_email_is_not_a_password` |
| Common passwords refused without any third-party call: a bundled list of 46 that pass the length rule, and one character repeated | met | `COMMON` `auth/password.rs:26-73` | `common_and_repetitive_passwords_are_rejected` |
| Common words dressed up to pass the length rule (`Password2027!`, `Welcome12345`, `P@ssw0rd2027`, `Summer2027!!`, `Beacon123456`), the person's own name or email name with digits around it, the organisation's name, keyboard walks (`qwertyuiopas`), short repeated blocks (`abcabcabcabc`) and runs (`abcdefghijkl`, `234567890123`). A password's core word is what's left once the digits and symbols around it go and look-alikes read as letters; words inside a longer phrase are fine | **fixed** | `check_rules` (`core_word`, `is_personal`, `is_common_word`, `COMMON_WORDS`, `is_keyboard_walk`, `is_repeated_block`, `is_run`) in `auth/password.rs`; setup passes the owner's name and the organisation's, invites the invitee's name and the organisation's | `password.rs` `common_words_dressed_up_with_digits_and_symbols_are_rejected`, `runs_walks_and_repeated_blocks_are_rejected`, `the_persons_name_email_and_organisation_are_not_a_password`, `good_passwords_pass`; `tests/setup.rs` `setup_rejects_passwords_built_from_the_owner_or_a_common_word`; `tests/invites.rs` `accepting_refuses_passwords_built_from_the_name_or_the_organisation` |
| Rehash at sign-in when the parameters are raised | n/a | The parameters have never changed. Add it with the first change (the PHC string says which parameters a hash used) | — |
| Password change by the person, and password reset (F01: "admin-issued reset links when SMTP isn't set up") | **fixed** | `POST /me/password` (`auth/password_change.rs`): the current password verified on every attempt, the named rules and not the current one, every other session and reset link ended, this session's token rotated, audited `user.password_changed`. Admin-issued reset links (`password_resets.rs`): see [Invite links and reset links](#invite-links-and-the-setup-token). Settings › Security on web; a Change password screen on mobile | `tests/passwords.rs`; `tests/password_resets.rs` |

### Sign-in: rate limits, lockout and enumeration

| Item | Status | Enforced at | Test |
|---|---|---|---|
| Failed sign-ins limited per address: 10 a minute (IPv6 grouped by /64) | met | `Limit::LoginPerIp`, `check_login_at` `auth/rate_limit.rs:252-282` | `tests/auth.rs` `sign_in_attempts_are_limited_per_ip`; `rate_limit.rs` `ipv6_clients_are_limited_per_64` |
| Failed sign-ins limited per account: 50 in 15 minutes, holding back only the addresses that have failed on that account. No hard lockout, so guessing someone's password can't lock them out of their own device (the research's advice) | met | `Limit::LoginPerAccount`, `Limit::LoginFailedHere` | `guessing_a_colleagues_password_locks_out_only_the_guesser`, `capped_guessing_still_lets_the_owner_in_from_elsewhere`, and the limiter's unit tests |
| Only failures count; a successful sign-in is forgiven | met | `RateLimiter::forgive`, `auth/handlers.rs:118` | `successful_sign_ins_do_not_count` |
| The client address comes from `X-Forwarded-For` only when the connection is from `BEACON_TRUSTED_PROXIES` | met | `client_ip` `http/extract.rs:218-246` | `a_trusted_proxy_reports_the_client_address`, `forged_forwarding_headers_are_ignored` |
| One answer for a wrong email and a wrong password (`401 invalid_credentials`), deactivated and sample people included | met | `login` `auth/handlers.rs:96-117` | `wrong_credentials_get_one_generic_answer` |
| Timing: an unknown email spends a dummy Argon2 hash, computed at startup so even the first one takes as long | met | `Passwords::verify` `auth/password.rs:146-155`, `warm_up` called from `server.rs:81` | `verifying_without_a_hash_is_always_false` |
| Sign-in attempts and rate-limit trips aren't logged or audited, so nobody can see a password-guessing run | **follow-up** | See [F5](#f5-sign-in-activity) | — |

### Sessions

| Item | Status | Enforced at | Test |
|---|---|---|---|
| Opaque 256-bit tokens from the OS's random source; only their SHA-256 is stored; `Debug` is redacted | met | `auth/token.rs:12-63` | `tests/auth.rs` `web_sign_in_sets_a_session_cookie`, `mobile_sign_in_returns_a_bearer_token` |
| Cookie flags: `HttpOnly`, `SameSite=Lax`, `Path=/`, no `Domain`; `Secure` whenever Beacon knows it's reached over HTTPS (`BEACON_PUBLIC_URL` is https, or a trusted proxy says so) | met | `session_cookie` `auth/session.rs:289-296`; `RequestMeta::https` `http/extract.rs:152-181` | `session.rs` `session_cookies_are_http_only_and_lax`; `tests/auth.rs` `cookies_are_secure_behind_https` |
| `__Host-` prefix over HTTPS, so no subdomain or plain-HTTP page can plant or overwrite the session cookie (cookie tossing, then session fixation into the attacker's account) | **fixed** | Over HTTPS the cookie is `__Host-beacon_session`, and only that name is read; over plain HTTP (staging, development) it stays `beacon_session`. Signing out and stale cookies clear both, and over HTTPS a leftover plain cookie is answered `401` and cleared: `cookie_name`, `presented_token`, `session_cookie`, `clear_cookie_headers` in `auth/session.rs` | `tests/auth.rs` `over_https_the_session_cookie_is_host_prefixed`; `session.rs` `over_https_only_the_host_prefixed_cookie_counts`, `session_cookies_are_http_only_and_lax`; `problem.rs` `an_unusable_session_cookie_is_cleared` |
| Idle expiry: web 30 days, mobile 90 days, sliding at most once a minute | met | `WEB_LIFETIME`, `MOBILE_LIFETIME` `auth/session.rs:27-30`; refresh `:218-241` | `using_a_session_slides_its_expiry_at_most_once_a_minute` |
| Absolute lifetime (a session ends after N days however much it's used) | **fixed** | Web sessions end 90 days after they began, mobile ones after 180: `WEB_MAX_AGE`, `MOBILE_MAX_AGE` in `auth/session.rs`; `expires_at` never passes the cap (creation, sliding, and migration 0032 for the sessions there were), and one predicate, `sql_session_live!`, also checks it in the lookup, the devices list, revoking and the realtime session check. A sliding cookie's `Max-Age` follows the capped expiry | `tests/session_lifetime.rs`; `session.rs` `the_sql_cap_is_the_clients_max_age`; `tests/sessions.rs` `sessions_past_their_cap_and_ended_reset_links_are_pruned_a_week_later` |
| A new session at every sign-in; the server never accepts a token it didn't issue, so session fixation can't work | met | `session::create` `auth/session.rs:339-360` | `web_sign_in_sets_a_session_cookie` |
| Rotation on privilege change | n/a → met | Sessions carry no privilege: each request reads the person's current role and status with the session (`auth/session.rs:185-195`), so a role change takes effect on the next request | `tests/people_admin.rs` `admins_move_people_between_member_and_admin` |
| Revoked on deactivation, at once, with the person's sockets | met | the 0003 trigger revokes sessions; the lookup also requires `u.status = 'active'`; `people_admin.rs:705-731` closes sockets | `expired_sessions_and_deactivated_people_are_signed_out`; `tests/people_admin.rs` `deactivating_signs_someone_out_everywhere_and_stops_them_signing_in`, `deactivating_closes_their_sockets_at_once` |
| Revoked on password change | **fixed** | A change ends every other session (closing their sockets) and rotates the current one's token; a reset ends every session. Ended sessions are marked (`sessions.revoked_reason`), so a device presenting one again is answered `401 password_changed` for the week the row is kept, and the web and mobile apps say "Your password was changed. Sign in again." | `tests/passwords.rs` `changing_signs_out_every_other_device_and_keeps_this_one_with_a_new_cookie`, `changing_closes_the_other_devices_sockets`; `tests/password_resets.rs` `a_link_sets_a_new_password_once_and_signs_in_on_this_device`, `using_a_link_closes_every_socket_of_theirs` |
| A sign-in that verified the old password while a change or reset committed makes no session | **fixed** | `login` makes its session only while the password hash is still the one it verified, holding the credential row `for share`; a change or reset writes the password before ending sessions, so one waiting ends the new session too | `tests/passwords.rs` `a_sign_in_with_a_password_changed_meanwhile_makes_no_session` |
| People see and end their own sessions (one, or every other), audited; ending one closes its sockets | met | `auth/handlers.rs:199-318` | `tests/sessions.rs` |
| Cookies work only as cookies and bearer tokens only as bearer tokens | met | `Credential::client` `auth/session.rs:131-140` | `tokens_only_work_the_way_they_were_issued` |
| Signing in again from a browser that's already signed in leaves the old session valid until it expires (the browser no longer holds it) | follow-up | Low risk, and now bounded by the 90-day cap: see [F2](#f2-absolute-session-lifetime) | — |

### Mobile bearer tokens

| Item | Status | Enforced at | Test |
|---|---|---|---|
| Stored in the Keychain or Keystore, readable after first unlock, on this device only | met | `apps/mobile/src/lib/secureStore.ts:11` (`AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`) | — |
| Expiry and revocation as for web sessions (90 days idle; sessions list; deactivation) | met | as above | as above |
| A malformed `Authorization` header is refused, never ignored in favour of a cookie | met | `presented_token` `auth/session.rs:256-274` | `a_malformed_authorization_header_is_not_ignored` |

### Invite links and the setup token

| Item | Status | Enforced at | Test |
|---|---|---|---|
| Invite tokens: 256 bits, stored as SHA-256, valid 7 days, single use (accepted under a row lock), revocable, and dead once the inviter is deactivated or no longer has the authority | met | `auth/token.rs`; `invites.rs` `usable_invite` `:657-687`, `accept` `:763-779` | `tests/invites.rs` `revoking_an_invite_stops_its_link`, `unknown_and_expired_links_say_so`, `invites_stop_working_once_their_inviter_is_deactivated`, `accepting_creates_the_account_and_signs_in` |
| Accepting is limited to 10 a minute per address and per invite | met | `Limit::InviteAccept` `invites.rs:750-757` | `accepting_is_rate_limited` |
| The setup token: 120 bits, stored hashed, single use, replaced by `beacon-server setup-token`, printed in the server log once by design (design doc §6), limited to 5 attempts a minute per address and per email | met | `auth/token.rs:65-114`; `setup.rs:119-139` | `tests/setup.rs` `setup_needs_the_latest_setup_token`, `setup_runs_only_once`, `setup_attempts_are_rate_limited`, `the_setup_token_is_logged_once_at_startup_and_never_again` |
| Password reset links | **fixed** | Built like invite links (`password_resets.rs`): 256 bits, stored as SHA-256, single use, valid 24 hours (the owner's call: they're shared by hand, often the next morning), shown once, never logged or audited (`user.password_reset_link_created` names the person only); a new one revokes the earlier. Owners for anyone, admins for members, never yourself, only active people (`policy::create_password_reset`). It carries its issuer's authority: deactivating either revokes it (0032's trigger), a role change revokes the links it puts beyond their issuer, and using one checks again. Using one ends every session, signs in on that device and is audited `user.password_reset`; every bad link gets one answer (`404 reset_link_invalid`); uses take the console lock, so of two at once exactly one wins. Previews limited to 30 a minute per address, uses to 10 a minute per address and per link | `tests/password_resets.rs`; `policy.rs` `owners_reset_anyone_and_admins_members_but_nobody_themselves`, `only_active_people_get_reset_links`, `a_reset_link_carries_its_issuers_authority` |

## CSRF

Browsers' state-changing requests are protected three ways: `SameSite=Lax`, an `Origin` check, and a custom header a cross-site page can't send without a CORS preflight, which Beacon never grants.

| Item | Status | Enforced at | Test |
|---|---|---|---|
| Every unsafe API request (POST, PUT, PATCH, DELETE) that carries an `Origin` must come from Beacon's own origin (`BEACON_PUBLIC_URL` or the request's host), unless it authenticates with a bearer token | met | `csrf::check_origin` `auth/csrf.rs:26-46`, on the whole API `http/mod.rs:44` | `tests/auth.rs` `unsafe_requests_from_other_sites_are_refused`; `csrf.rs` unit tests |
| Every unsafe request authenticated by the cookie must also send `X-Beacon-Client: web`: checked by the session extractor itself, so no handler can forget it. Covers every cookie-authenticated POST, PUT, PATCH and DELETE, uploads included | met | `csrf::require_web_client` `auth/csrf.rs:72-90`, called from `AuthSession::from_request_parts` `auth/session.rs:177-179` | `cookie_requests_must_send_the_web_client_header`; `tests/sessions.rs` `session_changes_by_cookie_need_the_web_client_header` |
| The unauthenticated writes (sign-in, setup, accepting an invite) take JSON only (`ApiJson` requires `application/json`), which a cross-site form can't send and a cross-site script can't send without a preflight; plus the `Origin` check (login CSRF) | met | `ApiJson` `http/extract.rs:35-70` | `tests/setup.rs` `setup_rejects_malformed_requests_as_validation_failures` (a form body is `415`) |
| WebSocket handshakes authenticated by the cookie must come from Beacon's own origin (browsers send cookies with cross-site handshakes) | met | `csrf::require_own_origin` `auth/csrf.rs:52-69`, `realtime/socket.rs:86-89` | `tests/realtime.rs` (a cookie handshake from `https://evil.example` is refused) |
| No CORS: the server never answers a preflight with `Access-Control-Allow-*` | met | no CORS layer in `http/` | `tests/auth.rs` `unsafe_requests_from_other_sites_are_refused` |

## Headers

| Item | Status | Enforced at | Test |
|---|---|---|---|
| CSP for the web app: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`. No inline or third-party scripts (the theme script is a file, `/theme.js`). `'unsafe-inline'` styles stay because React Spectrum sets inline styles; removing it would need nonces on every style React writes | met | `CONTENT_SECURITY_POLICY` `http/middleware.rs:40-43` | `tests/middleware.rs` `every_response_carries_the_security_headers` |
| A stricter CSP on API responses: `default-src 'none'; frame-ancestors 'none'`. JSON never needs to load anything, so a response opened as a page can do nothing | **fixed** | `content_security_policy` in `http/middleware.rs` picks the API's or the web app's policy by path | `tests/security_headers.rs` `the_web_app_and_the_api_have_their_own_content_security_policies` |
| Media: `default-src 'none'; sandbox`, `nosniff`, `Cross-Origin-Resource-Policy: same-origin`, `Content-Disposition` (attachment for every file) | met | `media/serve.rs:21-25`, `:157-170` | `tests/media_serving.rs` `files_are_served_as_sandboxed_downloads_cached_privately`, `svg_and_html_are_only_ever_downloads` |
| `frame-ancestors 'none'` and `X-Frame-Options: DENY` everywhere | met | `http/middleware.rs:67-71` | `every_response_carries_the_security_headers` |
| `X-Content-Type-Options: nosniff` everywhere | met | `http/middleware.rs:62` | same |
| `Referrer-Policy: strict-origin-when-cross-origin` everywhere (other sites learn only the origin), but `no-referrer` on the pages of invite and reset links (`/invite/<token>`, `/reset/<token>`, matched by path without case, since one `index.html` serves every page): under the global policy every same-origin request those pages make (scripts, fonts, the session check, the preview) carried the whole address, token included, in `Referer`, which proxies' usual log formats record. `no-referrer` keeps the `Origin` the origin check needs (browsers null it only for requests not in CORS mode, such as form posts; the web app's are `fetch` calls). DNS prefetching off in the web app | met | `referrer_policy` in `http/middleware.rs`; `apps/web/index.html` | `tests/security_headers.rs` `invite_and_reset_pages_send_no_referrer`; `tests/middleware.rs`; `apps/web/scripts/check-no-external.mjs` |
| `Permissions-Policy` turning off what Beacon never uses: `camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), midi=(), bluetooth=(), display-capture=()` | **fixed** | `PERMISSIONS_POLICY` in `http/middleware.rs` | `tests/security_headers.rs` `every_response_carries_the_cross_origin_and_permissions_headers` |
| `Cross-Origin-Opener-Policy: same-origin`, so a page Beacon opens, or that opens Beacon, can't reach its window | **fixed** | `http/middleware.rs` (`wrap`) | `every_response_carries_the_cross_origin_and_permissions_headers` |
| `Cross-Origin-Resource-Policy: same-origin` on every response (media had it already), so other sites can't embed Beacon's responses | **fixed** | `http/middleware.rs` (`wrap`) | `every_response_carries_the_cross_origin_and_permissions_headers` |
| `Strict-Transport-Security: max-age=<BEACON_HSTS_MAX_AGE>`, **opt-in**: sent only when `BEACON_HSTS_MAX_AGE` is set and Beacon takes the request to be HTTPS (`BEACON_PUBLIC_URL` is https, or a trusted proxy says so). An https public URL is trusted without looking at the connection, so a request straight to the plain-HTTP port gets the header too; browsers ignore HSTS over plain HTTP (RFC 6797 §8.1), so that's harmless, and signing in there fails anyway (the cookie is `Secure`). Off by default because HSTS covers every port of the host name (RFC 6797 §8.3): on a NAS name it would upgrade the NAS's other apps and admin page too. No `includeSubDomains` or `preload`. See [F3](#f3-tls-for-staging-and-production) | **fixed** | `strict_transport_security` in `http/middleware.rs`, outermost (`http/mod.rs` `app`); `RequestMeta::reached_over_https`; `Config::hsts_max_age` (0 to 63,072,000 s) | `tests/security_headers.rs` `hsts_is_sent_only_when_asked_for_and_reached_over_https`; `config.rs` `hsts_max_age_is_0_to_two_years_and_off_by_default` |
| `Cache-Control: no-store` on every `/api/v1` response unless the handler sets its own (media: `private, max-age=31536000, immutable`; sign-in responses: `no-store`) | met | `no_store_for_v1` `http/mod.rs:200-219` | `tests/users.rs` `personal_data_is_never_cached`; `tests/auth.rs` `web_sign_in_sets_a_session_cookie`; `tests/media_serving.rs` |
| The web build: hashed assets cached for a year, fonts for a day, `index.html` revalidated; errors never cached | met | `http/static_files.rs:15-20`, `CacheOnSuccess` | `tests/static_files.rs` |
| The web build is served only by `beacon-server` (no separate web server), so every header above applies to it; in development Vite serves it without them, which is fine | met | `http/static_files.rs` | `every_response_carries_the_security_headers` (web routes) |
| Headers on responses made outside the handlers (timeouts, panics, a missing web app) | met | the header layers wrap every route and fallback, `http/middleware.rs:48-86` | `every_response_carries_the_security_headers` (the 503 case) |

## Rate limits

Every limit in `auth/rate_limit.rs` (per server process, sliding windows), with what this branch added in bold:

| Limit | Allowed | Key | Used by |
|---|---|---|---|
| `LoginPerIp` | 10 failures / min | address | `POST /auth/login` |
| `LoginPerAccount` (+ `LoginFailedHere`) | 50 failures / 15 min | email, for addresses that failed on it | `POST /auth/login` |
| `Setup` | 5 / min | address, email | `POST /setup` |
| `InviteAccept` | 10 / min | address, invite | `POST /invites/{token}/accept` |
| `InvitePreview` (new) | 30 / min | address | `GET /invites/{token}/preview` |
| `PasswordChange` (Hadar passwords) | 10 failures / 15 min | session | `POST /me/password` (every attempt verifies the current password; a success, or a right current password with a refused new one, is forgiven) |
| `PasswordChangePerPerson` (Hadar passwords) | 50 failures / 15 min | person, for sessions that failed on it | `POST /me/password` (as `LoginPerAccount`: guessing from a stolen session can't stop the owner changing their password from their own device) |
| `PasswordChangePerIp` (Hadar passwords) | 10 failures / min | address | `POST /me/password` |
| `PasswordResetPreview` (Hadar passwords) | 30 / min | address | `GET /password-resets/{token}/preview` |
| `PasswordReset` (Hadar passwords) | 10 / min | address, link | `POST /password-resets/{token}/complete` |
| `Create` | 20 / min | person | posts, comments, groups, conversations (new and direct) |
| `React` | 120 / min | person | reactions (set and remove), poll votes and withdrawals, acknowledgements, save/follow/mute |
| `ViewReport` | 60 / min | person | `POST /post-views` |
| `Edit` | 30 / min | person | post edits; conversation renames, members and roles; **now also** comment edits, deleting one's own posts and comments, pins, closing polls, group settings (edit, archive, unarchive), ending and unpublishing announcements, profile and preferences |
| `Upload` | 30 / min | person | `POST /uploads` |
| `LinkPreview` | 30 / min | person | `POST /link-previews` |
| `MarkRead` | 120 / min | person | notifications read (one, all); **now also** `POST /feed/seen` |
| `Announce` | 10 / hour | person | `POST /announcements` |
| `Search` | 60 / min | person | `GET /search` |
| `Typeahead` | 300 / min | person | `GET /search/typeahead`; **now also** `GET /users?q=`; since Canopus slice 2, `GET /users` with a `department` or `location` and `GET /users/facets` (each may read every active person) |
| `RealtimeConnect` | 30 / min | person | `GET /realtime` (plus per-person and per-address socket caps) |
| `ChatMessage` | 60 / min | person | `POST /conversations/{id}/messages` |
| `ChatRead` | 300 / min | person | `POST /conversations/{id}/read` |
| `Report` | 20 / hour | person | reporting posts, comments, messages |
| `Moderate` | 60 / min | person | dismissing and removing; **now also** deleting posts and comments that aren't the caller's |
| `ManagePeople` | 60 / min | person | invites (create, revoke, renew), roles, deactivation, reactivation, password reset links |
| `ImportPreview` | 30 / min | person | CSV import previews |
| `ImportPeople` | 10 / hour | person | CSV imports |
| `ManageGroups` | 60 / min | person | Admin › Groups: appointing admins, privacy, delete, restore, required groups |
| `ManageOrganisation` (0.0.48) | 20 / min | person | Admin › Organisation: the name, setting and removing the logo |
| `Membership` (new) | 60 / min | person | joining, asking to join and cancelling, leaving, approving and declining requests, adding and removing members, changing their roles |

| Item | Status | Enforced at | Test |
|---|---|---|---|
| Every public endpoint that checks a secret is limited (sign-in, setup, accepting an invite, previewing and using a reset link) | met | see the table | `tests/auth.rs`, `tests/setup.rs`, `tests/invites.rs`, `tests/password_resets.rs` |
| The public invite preview (`GET /invites/{token}/preview`) had no limit: an unauthenticated database lookup per request | **fixed** | a new `Limit::InvitePreview`, 30 a minute per address, in `invites::preview` | `tests/rate_limits.rs` `invite_previews_are_limited_per_address` |
| The expensive reads are limited: search, typeahead, link previews, realtime connects, uploads | met | see the table | `tests/search.rs`, `tests/link_previews.rs`, `tests/realtime.rs`, `tests/uploads.rs` |
| Writes without a limit at 0.0.47: group settings (edit, archive, unarchive), membership (join, leave, add, remove, change role, cancel, approve and decline requests), comment edits, deleting posts and comments, pinning, closing polls, ending and unpublishing announcements, profile and preferences, marking the feed seen; and the directory search (`GET /users?q=`, a trigram scan like typeahead). Each writes rows, and most fan out realtime events, notifications or audit entries, so one person could flood others or the audit log | **fixed** | `Limit::Edit` (30 / min) now also covers group settings, comment edits, deleting one's own posts and comments (someone else's count against `Moderate`), pins, closing polls, ending and unpublishing announcements, profile and preferences; a new `Limit::Membership` (60 / min, `groups::limit_membership`) covers joining, asking and cancelling, leaving, deciding requests and member changes; `MarkRead` covers marking the feed seen; `Typeahead` covers directory searches. Each is checked after the permission and validation checks, and only changes that change something count (profile, theme, feed marker, ending, cancelling included) | `tests/rate_limits.rs` (one test per family, each refused with `429` and nothing changed; `group_settings_are_limited_after_who_may_and_whats_wrong` shows a forbidden or invalid request still answered as such; `changes_that_change_nothing_cost_nothing` runs 14 no-ops with the limits used up; `deleting_someone_elses_posts_and_comments_counts_as_moderation`) |
| Left without a limit, by choice: signing out and ending one's own sessions, deleting one's own unattached uploads, the required-group preview (an admin-only count), adding and removing sample data (owners only, staging only, and one run at a time under a lock), and the reads that page through lists | met | cheap, bounded by their page size, or one at a time | — |
| Approving a backlog of join requests one by one counts against `Membership` (60 a minute): an admin with hundreds waiting waits between batches | follow-up | A bulk "approve all" (one request, one limit) when someone needs it; see [F9](#f9-smaller-follow-ups) | — |
| The unauthenticated reads have no per-address limit: `GET /setup`, the organisation's logo (`GET /organisation/logo/{id}/{size}`, since 0.0.48: a lookup and a small file, with an ETag, the sandbox CSP, `nosniff` and CORP), `/api/health`, `/api/ready` and the OpenAPI document. Each is cheap, but nothing caps how often one address asks | follow-up | A per-address request cap belongs in front of Beacon, at the reverse proxy ([F4](#f4-http-server-timeouts-and-connection-limits)) | — |
| Limits are per process: with more than one replica each would have its own | follow-up | Fine for one container (the design's capacity plan). Move them to Postgres or a shared store before running replicas | — |

## Input and output

| Item | Status | Enforced at | Test |
|---|---|---|---|
| Body size: 2 MiB for JSON (axum's default); uploads stream to `BEACON_UPLOAD_MAX_MB` (100 MiB by default, at most 2 GiB) with a 64 KiB cap on the form around the file; CSV imports 1 MiB | met | `http/mod.rs:127-135`, `:175-180`; `media/upload.rs` | `tests/uploads.rs`, `tests/people_import.rs` |
| JSON depth: serde_json's recursion limit (128) is on, so deep nesting is a validation error, not a stack overflow | met | `ApiJson` uses `serde_json::Deserializer::from_slice` with its default limit, `http/extract.rs:48` | serde_json's own tests |
| Unknown fields are refused, not ignored (`deny_unknown_fields` on every request body) | met | e.g. `auth/handlers.rs:24`, `setup.rs:39` | `tests/invites.rs` `a_misspelt_field_is_rejected_rather_than_ignored`; `auth/handlers.rs` `unknown_fields_are_rejected` |
| Shared validation: names and lines trimmed and bounded, no control characters, no invisible or text-direction characters in names, emails, time zones | met | `validate.rs` | `validate.rs` unit tests; every handler's validation test |
| Beacon Markdown never renders raw HTML: markdown-it with `html: false` on web and mobile, pulldown-cmark without its HTML renderer on the server; no `innerHTML` or `dangerouslySetInnerHTML` anywhere in the clients | met | `packages/core/src/markdown/parse.ts:23` | `packages/core` markdown tests; `apps/web/src/posts/BeaconMarkdown.test.tsx` |
| Link schemes: only `http:`, `https:` and `mailto:` become links (and `user:` mentions); `javascript:`, `data:`, `vbscript:` and relative URLs render as text, after CommonMark has decoded escapes (`javascript&colon;`). Hosts that URL parsers read differently render as text. Posts, comments and chat use the same parser on web and mobile | met | `packages/core/src/markdown/links.ts:4-17`; `crates/content/src/href.rs` | `BeaconMarkdown.test.tsx`; `apps/mobile/src/lib/markdown/renderModel.test.ts`; `crates/content` fixtures |
| Profiles have no free-form links (the email opens as `mailto:` only) | met | `apps/mobile/src/components/Profile.tsx:57`; web profile | — |
| External links open with `rel="noopener noreferrer"` | met | `apps/web/src/posts/BeaconMarkdown.tsx:203` | `BeaconMarkdown.test.tsx` |
| The sign-in page's `redirect` accepts same-origin paths only (no open redirect); the static files never redirect `//host` paths | met | `apps/web/src/lib/session.ts:112`; `http/static_files.rs:39-43` | `session.test.ts`; `tests/static_files.rs` `protocol_relative_paths_are_never_redirected` |
| The web build reaches no third party: the build fails on any Typekit mention or an absolute URL outside a short allowlist | met | `apps/web/scripts/check-no-external.mjs` (`postbuild`) | its tests; `npm run build:web` |
| Request headers: the server reads headers with no timeout of its own (axum's `serve` sets no hyper timer), so a client can hold a connection open by sending headers slowly | **follow-up** | See [F4](#f4-http-server-timeouts-and-connection-limits) | — |

## Uploads

| Item | Status | Enforced at | Test |
|---|---|---|---|
| Size: `BEACON_UPLOAD_MAX_MB`, checked while streaming; 10 uploads in progress per person; refused if the disk would fall under 2 GiB free | met | `media/upload.rs`, `media/mod.rs` | `tests/uploads.rs` |
| Type from the bytes (magic numbers, `infer`), never from the client; the file name's extension only refines a type the bytes agree with | met | `crates/media/src/sniff.rs:39-59` | `crates/media` sniff tests; `tests/uploads.rs` |
| Images decoded and re-encoded in a separate process with memory, CPU and time limits (Gienah), so no original image bytes are served and EXIF/GPS is dropped | met | `media/sandbox.rs`, `crates/media/src/worker` | `tests/media_worker.rs`, `tests/images.rs` |
| SVG is a file, never an image: served as a download under the sandbox CSP | met | `sniff.rs` `magic_type`; `media/serve.rs` | `svg_and_html_are_only_ever_downloads` |
| `nosniff`, `Content-Disposition` (attachment for files, `?download=1` for images) with `filename*` for names beyond ASCII | met | `media/serve.rs:107-170` | `files_are_served_as_sandboxed_downloads_cached_privately`, `names_beyond_ascii_are_given_as_filename_star` |
| Served only to who may read them: an attachment to readers of its post, an unattached upload to its uploader; everything else `404` | met | `readable` `media/serve.rs:177-197` | `an_unattached_upload_is_for_its_uploader_only`; `tests/engagement_visibility.rs` |
| Link-preview images fetched through the SSRF guard (public addresses only, pinned, byte-budgeted) and re-encoded, never hotlinked | met | `crates/linkpreview` | `crates/linkpreview` tests; `tests/link_previews.rs` |

## Authorization and audit

| Item | Status | Enforced at | Test |
|---|---|---|---|
| Permission checks live in `policy.rs`, with exhaustive unit tests. Spot check of every route (all 138 handlers at 0.0.48): each unsafe handler either calls a `policy::` function, acts only on the caller's own rows (their sessions, preferences, profile, uploads, reactions, notifications), or is open to every signed-in person by design: starting a conversation (`chat::create`, `chat/mod.rs`; the members it adds are checked) and asking for a link preview (`link_previews::preview`). No inline role comparisons outside `policy.rs` | met | `policy.rs` | `policy.rs` tests; each feature's permission tests |
| One inline role list was left outside `policy.rs`: `moderates_a_group` in `moderation/queue.rs` spelled out `m.role in ('admin', 'moderator')` | **fixed** | `policy::moderating_role` and its SQL twin `sql_moderating_role!`, used by `moderates_a_group`, `sql_moderates_group_case!`, `Actor::moderates` and `moderate_case` | `policy.rs` `the_sql_moderating_roles_are_the_rules`; `tests/moderation.rs` |
| Every admin and moderator action writes an audit entry in the same transaction: roles, deactivation, reactivation, invites, imports, group admin actions, required groups, deletes and restores, moderation, announcements, pins, poll closes, sample data, sessions ended | met | `audit.rs` (`Action`, 40 kinds); each handler | `tests/audit_log.rs`; each feature's "is audited" test |
| Reading a private chat message as a moderator is audited (`moderation.message_viewed`) | met | `moderation/queue.rs` | `tests/moderation.rs` |
| Search and feeds filter by visibility in SQL, so private content never leaves in results | met | `search/`, `feed.rs`, `groups/` predicates | `tests/search.rs`, `tests/secret_groups.rs`, `tests/engagement_visibility.rs` |

## Secrets and logging

| Item | Status | Enforced at | Test |
|---|---|---|---|
| Passwords and the setup token are `Secret`s, tokens are `Token`s: `Debug` prints `<redacted>` | met | `auth/mod.rs:15-35`, `auth/token.rs:49-53` | `auth/handlers.rs` `debug_output_hides_the_password`; `tests/auth.rs` `passwords_and_tokens_never_reach_the_logs` |
| Request logs name the route template, never the URI, so IDs and query strings (and invite tokens) stay out; unrouted paths are logged with token-like segments redacted. No bodies, cookies or `Authorization` headers are logged | met | `request_span` `http/middleware.rs:161-204` | `token_like_path_segments_are_redacted`; `tests/invites.rs` `invite_tokens_are_logged_only_as_route_templates` |
| Internal errors are logged with their cause and answered with a bare `500` problem; no SQL, paths or stack traces reach clients | met | `http/problem.rs:427-442` | `problem.rs` tests |
| The database URL (with its password) never appears in logs, and media workers can't read it (Gienah's shielding) | met | `config.rs`; `media/sandbox.rs` | `tests/media_worker.rs` |
| Invite and reset tokens travel in URL paths (`/invite/<token>`, `/reset/<token>`, `/api/v1/invites/<token>/…`, `/api/v1/password-resets/<token>/…`). Beacon logs route templates only, but a reverse proxy in front of it logs full paths by default, so whoever reads its access log could use a pending link | **follow-up** | Deployment guidance: the proxy must not log those paths ([F3](#f3-tls-for-staging-and-production), with an nginx example; `docs/ops/nas.md` Settings). The token no longer reaches the log through `Referer` on the pages' other requests: those pages send `Referrer-Policy: no-referrer` (see Headers). Moving the tokens into the URL fragment (`/reset#<token>`, never sent to any server) is [F9](#f9-smaller-follow-ups) | — |
| Personal data in logs is limited to IDs (`user_id` at setup), the client address only in the database (sessions, audit) | met | `setup.rs:218` | — |
| Secrets through files (`BEACON_DATABASE_URL_FILE`), as the design's Config row promises ("secrets via env or `*_FILE` paths") | **follow-up** | Only environment variables today. See [F8](#f8-deployment) | — |

## Dependencies

| Item | Status | Enforced at | Test |
|---|---|---|---|
| TLS is rustls with ring; no OpenSSL or native-tls anywhere in the tree (`cargo tree -i ring` shows rustls, sqlx and the link previewer only) | met | `Cargo.toml` | `cargo tree` |
| Duplicates (`cargo tree -d`) are version splits of well-maintained crates: RustCrypto's `digest` 0.10/0.11 and friends, `rand` 0.9/0.10, `getrandom` 0.2/0.3/0.4, `syn` 2/3, `hashbrown`, `miniz_oxide`. None unmaintained or known-bad that I know of | met | — | — |
| npm: only two packages have install scripts, `@swc/core` (through `unplugin-parcel-macros`, the S2 style macro) and `fsevents` (through Vite). Both are build tools, not in the production bundle, and npm 11 doesn't run their scripts until they're approved | met | `package-lock.json` | `npm install-scripts ls` |
| Advisory checks before each release: npm's and RustSec's advisories for the production dependencies | **fixed** | `scripts/security/audit-deps.sh` runs `npm audit --omit=dev` and `cargo audit` (in a throwaway container, since agents don't install tools; so the owner or Martin runs it); `scripts/release.sh` and the README say to run it first. See [F7](#f7-dependency-advisories) | `scripts/test/release_test.sh` (it exists, is executable, is valid bash and `release.sh` names it) |
| The first run (2027-01-02) found 7 npm advisories, all in the mobile app's production dependencies: `react-native-svg` → `css-select`, `css-what`, `domutils`; `expo` → `@expo/fingerprint` → `minimatch`. Rust was clean | **fixed** | Aston, in 0.0.52: two overrides scoped to their parents in the root `package.json` (`react-native-svg` → `css-select ^7.0.0`; `@expo/fingerprint` → `minimatch ^11.0.8`), no Expo SDK bump ([F7](#f7-dependency-advisories)) | `npm audit --omit=dev`: 0 |
| `vendor/image-webp` is a patched copy: it won't get upstream fixes by itself | follow-up | Watch image-webp's releases; drop the patch once upstream has the fix ([F7](#f7-dependency-advisories)) | — |

## Deployment

| Item | Status | Enforced at | Test |
|---|---|---|---|
| The container runs as non-root (65532, distroless `static-debian13:nonroot`), with no shell | met | `deploy/Dockerfile:130-139` | `scripts/test/nas_test.sh` |
| Read-only root filesystem, a tmpfs `/tmp`, every capability dropped, `no-new-privileges` | met | `deploy/nas/compose.yaml:101-109`, `deploy/compose.yaml:75-83` | `nas_test.sh` |
| No init process, so a media worker can't read PID 1's environment (the database URL) | met | `init: false` in both compose files | `nas_test.sh` |
| Postgres isn't published on the host; only Beacon's port is | met | compose files (no `ports:` on `postgres`) | `nas_test.sh` |
| The Postgres password is generated per stack and kept in `.env` (mode 600) in the stack directory, then passed as `POSTGRES_PASSWORD` and inside `BEACON_DATABASE_URL`, so `docker inspect` shows it to anyone with Docker access on the NAS (who is root there anyway) | met | `deploy/nas/compose.yaml:54`, `:84`; `scripts/deploy-nas.sh` | `nas_test.sh` |
| The updater mounts the Docker socket (root-equivalent) and runs only Beacon's scripts | met | `deploy/nas/compose.yaml` (updater) | `scripts/test/updater_test.sh` |
| TLS: staging is reached over plain HTTP at `http://<nas>:8100`, so passwords and session cookies cross the LAN in clear text, and `Secure`, `__Host-` and HSTS stay off there | **follow-up** | Needs the owner: see [F3](#f3-tls-for-staging-and-production) | — |
| When `BEACON_PUBLIC_URL` is set, requests for another `Host` are still answered (DNS rebinding can reach the unauthenticated endpoints; cookies don't follow, so no session is exposed) | follow-up | See [F8](#f8-deployment) | — |
| Postgres runs with the image's defaults (its own user, no read-only filesystem) | follow-up | See [F8](#f8-deployment) | — |
| Backups and a restore drill | follow-up | Hadar's backups item, not this checklist | — |

## Verified in practice

`beacon-server` built from this branch, run on the Mac against a scratch database on the dev Postgres, the built web app in `apps/web/dist`, checked with `curl` (2027-01-02):

| Request | Status | What it showed |
|---|---|---|
| `GET /`, `GET /groups/123` | 200 | The web CSP, `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, `X-Frame-Options: DENY`, `Referrer-Policy`, `nosniff`, `Cache-Control: no-cache` |
| `GET /assets/does-not-exist.js` | 404 | The same headers, and no `Cache-Control` |
| `GET /api/health`, `GET /api/v1/openapi.json`, `GET /api/v1/auth/session` (401) | 200, 200, 401 | `default-src 'none'; frame-ancestors 'none'` and the cross-origin and permissions headers; `no-store` under `/api/v1` |
| `GET /api/v1/media/{id}/full` for an uploaded HTML file | 200 | `Content-Type: text/html` with `Content-Disposition: attachment`, `default-src 'none'; sandbox`, `nosniff`, CORP, `private, max-age=31536000, immutable` |
| Cookie `PATCH /me/preferences` with `Origin: https://evil.example`, then without `X-Beacon-Client` | 403, 403 | The origin check and the web client header |
| 31 `PATCH /me/preferences` in a minute | 30 × 200, then 429 | The widened `Edit` limit |
| 31 `GET /invites/{token}/preview` in a minute | 30 × 404, then 429 with `Retry-After: 59` | The new `InvitePreview` limit |
| No `BEACON_PUBLIC_URL`: setup as a web client | 201 | `Set-Cookie: beacon_session=…; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax`, no HSTS |
| `BEACON_PUBLIC_URL=https://beacon.example.com` (checked before HSTS became opt-in: it now also needs `BEACON_HSTS_MAX_AGE`): `GET /`, `GET /api/health`, web sign-in | 200 | `Strict-Transport-Security: max-age=31536000`; `Set-Cookie: __Host-beacon_session=…; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax; Secure` |
| The same server, the old `beacon_session` cookie | 401 | Over HTTPS only the `__Host-` name counts |

Not checked here: the NAS itself (agents don't touch it). After this branch ships, `curl -sI http://<nas>:8100/` should show the same headers, without HSTS until [F3](#f3-tls-for-staging-and-production) is done.

## Before 0.1.0

The follow-ups to finish before the MVP, as the independent review of this branch put them (2027-01-02):

1. ~~**[F1](#f1-password-change-and-reset), password change and reset**, with [F2](#f2-absolute-session-lifetime)'s absolute session lifetime~~: **done** on `feature/hadar-passwords`.
2. **[F3](#f3-tls-for-staging-and-production), TLS** in front of staging, and in the production docs; HSTS (`BEACON_HSTS_MAX_AGE`) only once Beacon has a host name of its own, starting at 300 seconds.
3. **[F7](#f7-dependency-advisories), an advisory run** with `scripts/security/audit-deps.sh` before the release, and the mobile advisories its first run found dealt with (Aston).
4. **[F4](#f4-http-server-timeouts-and-connection-limits), header timeouts and connection limits**, unless the production docs make a TLS reverse proxy mandatory (it then enforces them).
5. **[F5](#f5-sign-in-activity)'s warning log**: a `warn` line when sign-in attempts from an address or to an account hit their limit, without the email. The sign-in activity table can follow later.
6. **The 3,000-person load test** (design doc §9): **run**, 2027-01-02, on the owner's Mac against a release build and the 3,000-person sample organisation (`docs/ops/load-test.md`, tool `beacon-devtools load`). Every target met in the four scenarios (the morning rush, a steady day, an announcement to 1,500 sockets, a 2,200-member group), unconstrained and with 4 Tokio workers; two bottlenecks fixed (sessions' parallel refreshes, migration 0037's comment index). Before 0.1.0: coalescing count updates (its follow-up 1), which are almost all of the realtime traffic and most of the server's CPU with many sockets, and the rest of its follow-ups as their evidence warrants. The tool keeps the production limits: each virtual person comes from its own address through `BEACON_TRUSTED_PROXIES` in the test server only.

## Follow-ups

### F1. Password change and reset

**Done** on `feature/hadar-passwords` (plan `docs/plans/2027-01-02-hadar-passwords.md`): as recommended below, with reset links valid 24 hours rather than one (the owner's call, since they're shared by hand), creating them limited by `ManagePeople`, and the current session kept with a new token. The rows above say where each part is enforced and tested. What was recommended:

**What:** nobody can change their password, and there's no reset. F01 asks for both ("admin-issued reset links when SMTP isn't set up").
**Why it matters:** a leaked or shared password can't be rotated; the only remedy is deactivating the account. Before 0.1.0 this is the most important gap on this list.
**Recommendation:** a small feature of its own, server first:
- `POST /me/password` with the current password: runs the same rules, rate-limited like sign-in failures, ends every other session and closes their sockets, audited (`user.password_changed`).
- Admin-issued reset links (owners and admins, `ManagePeople`), built like invite links (256 bits, hashed, single use, 1 hour, shown once), audited; using one ends every session. Email delivery comes with Deneb.
- Web: Settings › Security; mobile: the same screen.

### F2. Absolute session lifetime

**Done** on `feature/hadar-passwords` (the cap, 90 and 180 days, from each session's creation; sessions older than that at deploy ended then). Still open: revoking the presented session when someone signs in again from the same browser, which the cap now bounds. What was recommended:

**What:** sessions expire after 30 (web) or 90 (mobile) days without use, but a session used every day never ends. Signing in again from a signed-in browser also leaves the old session valid until it expires.
**Recommendation:** cap `expires_at` at `created_at` plus 90 days (web) and 180 days (mobile), as the research suggests, in `session::create` and the refresh query (no migration needed); revoke the presented session when someone signs in again from the same browser. It signs everyone out on a schedule, so it's the owner's call; with Entra (Diphda) the identity provider's policy may decide instead.

### F3. TLS for staging and production

**What:** staging is plain HTTP on the LAN.
**Needs the owner:** an HTTPS name for the NAS, then:
1. Put a TLS-terminating reverse proxy in front of Beacon: UGOS's reverse proxy, Caddy, or Tailscale's HTTPS certificates (`tailscale serve`) if the NAS is on a tailnet. The design doc already needs this for Entra (§3a).
2. Set `BEACON_PUBLIC_URL=https://<name>` and `BEACON_TRUSTED_PROXIES=<the proxy's address>` in the stack's `.env`, then `beaconctl start`.
3. Beacon then switches on by itself: `Secure` and `__Host-` cookies, and the public URL in invite links.
4. **HSTS, only with a host name of Beacon's own.** HSTS covers every port of a host name, so with `https://<nas-name>` it would make browsers upgrade `http://<nas-name>:<any port>` as well (the NAS's other apps, UGOS's admin page) for as long as it says. Once Beacon has its own name (`beacon.<domain>`), set `BEACON_HSTS_MAX_AGE=300` in `.env`, run `scripts/deploy-nas.sh` once (it installs the stack file that passes the variable on), check that everything on that name still opens, then raise it (a year is `31536000`). `0` tells browsers to forget an earlier value.

For production: the same, with a certificate the organisation manages; and no published Beacon port other than the proxy's.

**Whatever the proxy, keep link tokens out of its access log.** Invite and password reset links carry their token in the path: `/invite/<token>` and `/reset/<token>` (the pages), `/api/v1/invites/<token>/preview|accept` and `/api/v1/password-resets/<token>/preview|complete` (what the pages call). Beacon logs only route templates, but proxies log full request lines by default, so anyone who can read the proxy's log (or the log shipper behind it) could use a link that's still pending: a reset link signs them in as its person. Turn access logging off for those paths, or log them without the path. With nginx:

```nginx
# Invite and reset links carry a secret in the path: never log them.
location ~ ^/(invite|reset)/ {
    access_log off;
    proxy_pass http://beacon;
}
location ~ ^/api/v1/(invites|password-resets)/ {
    access_log off;
    proxy_pass http://beacon;
}
```

(Or keep a log with a `log_format` that leaves out `$request` and `$request_uri` for those locations.) Caddy logs nothing unless a site says `log`; if it does, use `log_skip` with a `path_regexp` matcher for the same paths. UGOS's reverse proxy and `tailscale serve` don't write per-request logs by default.

The referrer is covered by Beacon: the pages of those links send `Referrer-Policy: no-referrer`, so the scripts, fonts and API calls they load carry no `Referer` (nginx's default `combined` format logs `$http_referer`), and only the paths above need keeping out of the log.

### F4. HTTP server timeouts and connection limits

**What:** `axum::serve` gives hyper no timer, so there's no header-read timeout, and nothing caps open connections. A client can hold many connections by sending headers slowly (slowloris). The 30-second request timeout starts only once headers have arrived.
**Recommendation:** in production, the reverse proxy from F3 enforces header timeouts, connection limits and a per-address request rate (which also covers the unauthenticated reads: setup status, the logo, health). In Beacon, replace `axum::serve` with a hyper-util accept loop with `TokioTimer` and `http1().header_read_timeout(10 s)`, and a connection cap (a semaphore around accepted sockets), keeping graceful shutdown and `ConnectInfo`. It's the server's core loop, so it deserves its own change and review.

### F5. Sign-in activity

**What:** failed sign-ins and rate-limit trips leave no trace.
**Recommendation:** log a rate-limit trip on sign-in at `warn` with the limit and the address's key (no email), and record sign-ins, successful and failed, in a `sign_in_attempts` table that People admins can read on a person's page (the research's "view sign-in activity"). Notifying someone of a new device fits with Deneb's email.

### F6. Rate limits across replicas

The limiter is in memory, per process: fine for one container. Before running more than one, keep the counters in Postgres (or Redis, if one is ever added).

### F7. Dependency advisories

**Met by `scripts/security/audit-deps.sh`, run before each release;** first run 2027-01-02: Rust clean, npm 7 in mobile deps (react-native-svg → css-select, css-what, domutils; expo → @expo/fingerprint → minimatch), handed to Aston and fixed in 0.0.52 (`npm audit --omit=dev` now finds 0).

The script runs `npm audit --omit=dev` for every workspace, and `cargo audit` against `Cargo.lock` in a throwaway `rust` container (only the lock file goes in, read-only; a named volume keeps the cargo-audit build and the RustSec database between runs). Agents don't install tools or start containers, so the owner or Martin runs it; `scripts/release.sh` and the README say to run it first and act on what it finds. It could move into CI once there is one. Still open: the mobile advisories above, and watching `image-webp` releases for the fix `vendor/image-webp` carries, to drop the patch then.

### F8. Deployment

- Read `BEACON_DATABASE_URL_FILE` (and later the SMTP and Entra secrets) from a file, as the design's Config row promises, so secrets can be Docker secrets rather than environment variables.
- When `BEACON_PUBLIC_URL` is set, answer only requests for its host (plus `localhost` for the health check), so DNS rebinding can't reach setup or sign-in.
- Postgres: `read_only: true` with tmpfs for `/tmp` and `/run/postgresql`, `cap_drop: [ALL]` plus the few it needs, `no-new-privileges`. Test on the NAS first.

### F9. Smaller follow-ups

- Approving join requests in bulk ("approve all"), so a large backlog doesn't wait on `Membership`'s 60 a minute.
- `posts::update` still counts every valid edit against `Edit`, even one that changes nothing (it predates this branch); the endpoints this branch limited count only real changes.
- Invite and reset tokens in the URL fragment rather than the path (`/invite#<token>`, `/reset#<token>`): browsers never send the fragment, so the token would stay out of every access log for good, whatever sits in front of Beacon (`Referer` is already covered: the pages send `Referrer-Policy: no-referrer`). The pages would read it in the browser and send it in the request body (`POST /invites/preview` and so on), and old path links would keep working for a release. Until then, the proxy guidance under [F3](#f3-tls-for-staging-and-production) applies.

## How to keep this current

- A feature that adds an endpoint adds its rate limit (rule 10(e) on the claims board) and, if it's an admin action, its audit entry; its review checks the rows above.
- A change to any row's code updates the row, and the summary table.
