# Beacon: system design (v0 → MVP)

> Status: design baseline, 2026-12-30. The owner asked for autonomous decisions ("decide autonomously, ask only what's critical"), so this records decisions and their rationale rather than waiting for sign-off. Each decision can be revisited.
> Research behind it lives in `docs/research/`.

## 1. Product

**Beacon** is a self-hosted company communications platform: groups, feeds, announcements, chat, people directory and admin governance. It targets organisations of up to ~3,000 people now, with a path to tens of thousands.
- It's an original product. Workplace from Meta (shut down in 2025–26) is a reference for which capabilities companies relied on, not for its look, names or copy.
- **Clients:** web, iOS, Android.
- **Design language:** Adobe Spectrum 2, with Beacon's own brand and typefaces (Switzer for text ≥ 14px, Geist Mono for ≤ 12px, nothing below 11px).
- **Scope:** the MVP is P0 features F01–F35 in `docs/research/workplace-features.md`. The P1/P2 backlog is in the same table.
- **Principles:**
  - **Calm and clear.** Chronological feed by default. Announcements pinned until acknowledged. Sensible notification defaults.
  - **One app.** Feed, groups and chat together on every platform.
  - **Fast and findable.** Instant UI with optimistic updates; permission-aware search everywhere.
  - **Governed.** Least-privilege roles, audit trail, soft deletes, private stays private.
  - **Self-hosted for real.** No third-party calls at runtime: no CDNs, analytics or font services, and no vendor push relays.
  - **Easy to run.** `docker compose up` with two containers, automatic migrations, backups and updates.

## 2. Architecture overview

```
 Web (React + S2)   iOS/Android (Expo)            Admin (web)
        │  HTTPS (REST /api/v1, WebSocket /api/v1/realtime)  │
        └───────────────────────┬────────────────────────────┘
                                │
                ┌───────────────▼────────────────┐
                │ beacon-server (Rust, one binary)│
                │  HTTP API · WebSocket hub       │
                │  auth · policy · domain services│
                │  jobs (in-process workers)      │
                │  media processing · search      │
                │  serves the web SPA + assets    │
                └───────┬─────────────┬───────────┘
                        │             │
              ┌─────────▼──┐   ┌──────▼─────────────┐
              │ PostgreSQL │   │ Media storage      │
              │ (data, FTS,│   │ local volume (S3-  │
              │ jobs, NOTIFY)│ │ compatible later)  │
              └────────────┘   └────────────────────┘
   outbound: SMTP · APNs · FCM · OIDC IdP (all optional, all configured by the org)
```

- **Modular monolith.** One Rust binary keeps operations trivial. Its internal modules have clear boundaries, so pieces can split out later if ever needed.
- **Stateless app nodes.** Sessions live in Postgres and media goes through a storage abstraction, so more replicas can sit behind a load balancer later.
- **PostgreSQL** holds all state, full-text search (tsvector + pg_trgm), the job queue (`FOR UPDATE SKIP LOCKED`) and cross-replica realtime fan-out (`LISTEN/NOTIFY`). One dependency covers everything for a 3,000-person org; NATS, S3 and a dedicated search engine are upgrade paths, not day-one requirements.

## 3. Backend (Rust)

Crate versions are pinned at scaffold time (see `docs/research/backend-stack.md`). As of 2026-12-30 that means axum 0.8.9, tower-http 0.7.1, tokio 1.55, SQLx 0.9.1 and utoipa 6. Keep axum-specific code in the `server` crate, because axum 0.9 has breaking changes queued.

| Concern | Decision |
|---|---|
| HTTP | Axum on Tokio, tower-http (tracing, compression, timeouts, request IDs, CORS off by default since the SPA is same-origin) |
| DB | PostgreSQL 19, Debian-based official image. The research suggested 18.7 until 19.2; we start on 19 to avoid a major upgrade soon after launch, since we're months from production. SQLx with runtime-checked queries: static SQL strings (no string-built SQL), each exercised by the integration tests against real Postgres. Compile-time `query!` checking was set aside in 0.0.2 because it needs sqlx-cli (a global install) and committed `.sqlx` offline data for database-free Docker builds; it can be revisited. SQLx migrations embedded and run on startup |
| IDs | UUIDv7 everywhere (time-ordered, index-friendly, safe to expose) |
| API | REST JSON under `/api/v1`; OpenAPI 3.1 generated from code (utoipa) and served at `/api/v1/openapi.json`; TypeScript client generated with openapi-typescript + openapi-fetch for 0.0.1, with orval (TanStack Query hooks shared by web and mobile) evaluated in 0.0.2; cursor pagination; RFC 9457 problem+json errors; `Idempotency-Key` on creates (mobile outbox) |
| Realtime | One WebSocket per device. A per-user event stream with monotonically increasing event IDs (`user_events` table) lets a client resume from the last ID after reconnecting. Writes add events to an outbox table inside the same transaction. A single sequencer task assigns the per-user event IDs and fans them out through an in-process hub. Only the sequencer issues `NOTIFY`, and at a low rate, because a commit that sends `NOTIFY` takes a cluster-wide lock. NATS is the upgrade path for many replicas. WebSocket read/write buffers are tuned to about 6.5 KB per connection (defaults are about 137 KB). Presence and typing are ephemeral (memory, not persisted). |
| Auth | Argon2id passwords. Opaque 256-bit session tokens stored hashed: HttpOnly Secure SameSite=Lax cookie for web, bearer token for mobile. CSRF covered by SameSite plus an Origin check on state-changing requests. Microsoft Entra ID is the primary identity provider (see §3a); generic OIDC (Google, Okta) uses the same code path. TOTP and passkeys in P1. |
| Authorization | Org roles map to capabilities (RBAC), plus resource checks (group membership/role, chat membership, secret-group visibility) in one `policy` module with exhaustive unit tests. Every admin/moderator action writes an append-only audit record. |
| Jobs | Postgres-backed queue, in-process workers (link previews, thumbnails, notification fan-out, email, push, digests, retention) |
| Search | Postgres FTS (weighted tsvector per document type, `websearch_to_tsquery`) plus pg_trgm for names and typeahead. Results are filtered by visibility in SQL, so search never leaks private content. |
| Media | Upload → validate (size, magic bytes) → strip EXIF/GPS → store the original plus WebP thumbnails (pure-Rust image crates, no C dependencies). Served through session-checked or signed short-lived URLs. ffmpeg (video posters/transcode) arrives in P1. S3-compatible storage is optional, but not MinIO, whose community edition is archived: use e.g. Garage, SeaweedFS or a cloud S3. ClamAV scanning is optional and off by default, since it needs 3–4 GiB of RAM. |
| Link previews | Server-side fetch with SSRF protection: resolve DNS, block private/loopback/link-local ranges, limit size and time, no redirects to private ranges |
| Notifications | In-app (realtime); push straight to APNs (token-based JWT) and FCM HTTP v1. Each organisation builds and signs its own app, so its server holds its own APNs/FCM credentials and no relay is needed. A relay mode would only be added if one shared store app ever served many servers. Email over SMTP (lettre). |
| Observability | `tracing` JSON logs; `/api/health` (liveness + version + git SHA); `/api/ready` (DB check); Prometheus `/metrics` (off by default, or behind a token) |
| Config | Environment variables (`BEACON_*`) with optional file; secrets via env or `*_FILE` paths |
| Workspace | `crates/server` (binary: HTTP, WebSocket, wiring), `crates/domain` (entities, services, policy), `crates/db` (SQLx queries, migrations), `crates/content` (Beacon Markdown parser, shared fixtures with TypeScript) |

**Capacity:** a 3,000-person org means roughly 1,500 concurrent sockets at peak, tens of writes per second and hundreds of reads. That fits comfortably in one app container plus Postgres on an Intel N100 with 8–16 GB RAM. Horizontal scaling is a design property we keep, not something we build now.

## 3a. Identity: Microsoft Entra ID

**Owner requirement** (2026-12-30): Beacon integrates with Microsoft Entra ID for identity and sign-in. Entra is the primary identity provider. Local accounts exist only for first-run setup, a break-glass owner account, and organisations without Entra.

**Sign-in (OIDC, handled by the server)**
- **Flow.** Authorization code with PKCE against `https://login.microsoftonline.com/{tenant}/v2.0`. Each deployment registers its own single-tenant app as a confidential client (a certificate is preferred over a client secret). Scopes: `openid profile email offline_access`.
- **Token checks.** The server validates the ID token: issuer for the configured tenant, audience = client ID, `tid`, nonce, and signature via the tenant's JWKS.
- **Account key.** Accounts are keyed on the immutable object ID (`tid` + `oid`), never on email or UPN, because those can change.
- **Web:** `/api/v1/auth/entra/start` → Entra → `/api/v1/auth/entra/callback` → Beacon session cookie.
- **Mobile:**
  1. The app opens the same start URL in the system auth session (ASWebAuthenticationSession on iOS, Custom Tabs on Android).
  2. After the callback, the server redirects to `beacon://auth/callback?code=<one-time code>`.
  3. The app exchanges that code for a Beacon session token.

  The Entra secret never leaves the server, and the app needs no Entra registration of its own.
- **MFA and Conditional Access** are enforced by Entra. Users who are disabled or removed lose their Beacon sessions at the next directory sync.
- **Optional role mapping.** Entra app roles or group membership map to Beacon org roles (e.g. "Beacon Admins" → admin), so admin rights can be governed in Entra.

**Directory sync (Microsoft Graph, pull)**
- **Why pull.** Self-hosted servers often sit behind NAT, where Entra's SCIM provisioning (which calls the app from Microsoft's cloud) can't reach them. So Beacon pulls instead.
- **Mechanism.** A background job authenticates with client credentials (application permissions `User.Read.All` and `GroupMember.Read.All`, admin-consented) and runs Graph delta queries every few minutes.
- **What's synced.** Display name, given name and surname, mail, UPN, job title, department, office location, employee ID, manager, account-enabled state, and profile photo (cached by ETag).
- **Scope.** Members of a configured Entra group (e.g. "Beacon users"), or the whole tenant.
- **Leavers.** Users who are disabled or fall out of scope are deactivated in Beacon and their sessions revoked. Their content stays, per the governance rules.
- **Groups.** Selected Entra groups drive Beacon's mandatory-group membership (F37).
- **SCIM 2.0** (F36) remains the push alternative, for other identity providers (Okta) or for Entra when the server is reachable from Microsoft's cloud.

**Configuration.** Done in the admin console (security admin role), or via environment variables on first boot: tenant ID, client ID, secret or certificate, and the sync group. Secrets are encrypted at rest.

**Testing.**
- CI uses a mock OIDC provider and recorded Graph responses. The owner's real tenant validates the whole flow end to end.
- Entra allows `http://` redirect URIs only for `localhost`. Local development on the Mac therefore works as is, but the NAS staging stack needs an HTTPS hostname before Entra sign-in can be tested there, for example Tailscale's HTTPS certificates, or a domain with a certificate behind a reverse proxy.

**Later (P2):** Microsoft 365 integrations: Teams notifications and links, Outlook calendar for events, SharePoint/OneDrive link previews.

## 4. Clients

See `docs/research/client-stack.md`.

**Web**
- React 19 + Vite + TanStack Router + TanStack Query + React Spectrum S2.
- Served by the Rust server.
- Installable PWA later.

**Mobile**
- Expo SDK 58 / React Native 0.89 with Expo Router.
- `packages/ui-native`: a Spectrum-style kit generated from `@adobe/spectrum-tokens`.
- Native push tokens; the server sends notifications directly.

**Shared packages**
- `api`: types and a fetch client generated from OpenAPI.
- `core`: domain types and the Beacon Markdown parser.
- `realtime`: WebSocket client with resume.
- `tokens`, `i18n`.

**Content format:** "Beacon Markdown", a CommonMark subset plus `@[Name](user:ID)` mentions and `#hashtags`, with no raw HTML. Parsers exist in TypeScript and Rust and share conformance fixtures.

## 5. Design system and UX

See `docs/research/spectrum-*.md`.

**Visual system**
- Spectrum 2 foundations: colour, layers, spacing, radii, motion, states, sentence-case content.
- Medium scale on desktop, large scale on touch.

**Typography**
- Switzer: `--s2-font-family-sans` on web; bundled on mobile.
- Geist Mono for metadata and small text (12/11px).
- S2's Adobe font loader is stubbed out, and the CSP forbids external fonts.

**App shell**

| Platform | Layout |
|---|---|
| Desktop web | S2 SideNav (Home, Groups, Chat, People, Knowledge later, Admin) from 1024px, a top bar with global search and the user menu, and content that takes the whole width beside the navigation, with no page-wide cap. Pages are full width, a centred reading column of up to 800px (the feeds) or a 560px form, text keeps a 72ch measure, and from 1280px pages can add a narrow side column and chat shows the conversation list beside the open one (`docs/ui/layout-rules.md`) |
| Mobile | Bottom tab bar (Home, Groups, Chat, Notifications, Me), native stack navigation, trays instead of popovers |

**Core surfaces**
- **Home feed:** announcements strip pinned until acknowledged, then a chronological feed.
- **Post card:** author, group, time (Geist Mono); body; attachments grid; link preview; poll; reactions bar; "seen by"; comments with one level of replies.
- **Composer:**
  - Web: Lexical WYSIWYG.
  - Mobile: a Markdown toolbar.
  - Both: mention and hashtag autocomplete, and "who can see this" stated before posting.
- **Group:** header with cover, privacy and members; tabs for Posts, About, Members, Files (P1).
- **Chat:** list with unread counts and presence; conversation view with day separators, grouped bubbles, receipts and typing.
- **Admin console** (web): people, groups, moderation queue, audit log and settings, built on S2 TableView with filters and bulk actions behind confirmations.

**Gap components**, built on React Aria plus the S2 style macro: reaction picker, chat thread and composer, mention autocomplete, media lightbox, mobile web tab bar.

**Brand:** the name Beacon with a neutral wordmark for now. The owner's earlier rings logo can be restored from backup if wanted.

**Design decisions** (2026-12-30), from the open questions in `docs/research/spectrum-foundations.md`:
1. Metadata, helper text and values use Geist Mono at a fixed 12px (11px minimum) on every platform. They are never scaled up by the ×1.25 touch scale.
2. Inline code and code blocks use Geist Mono at 12px.
3. Headings keep Spectrum 2's weights with Switzer: ExtraBold 800 for headings, Bold 700 for titles, Regular 400 for body. We'll check this on screenshots.
4. The native apps use the `mobile` set from `@adobe/spectrum-tokens` (≈ ×1.25), not Spectrum's separate iOS sizes.
5. The accent is Spectrum blue. Per-org accent colours come with branding (F74).
6. Each view has one high-emphasis (accent) element. Selection is grey, not blue.
7. Minimum touch targets are 44pt on iOS and 48dp on Android.
8. Interface copy is British English (en-GB is the source locale). Code identifiers stay in US English.
9. Spectrum icons may be used under Apache-2.0, credited in NOTICE and the in-app licences screen.

## 6. Roles and governance

Defined in `docs/research/workplace-features.md` §4:

- **Org roles:** owner, admin, people admin, comms admin, moderator, security admin, compliance officer, analyst, integrations admin, member, guest (P1), frontline (P2), bot (P1).
- **Group roles:** admin, moderator, member.
- **Safeguards:** audit everything; the last owner can't be removed; 30-day soft delete; admins can't read private chats except through an audited compliance flow; organisation owners and admins read every group, secret ones included, and joining a secret group is audited and told to its members, and opening one they aren't in is audited (the owner, 2027-01-02; Peacock); mass actions need explicit confirmation.

**First-run setup:** the first person to open a fresh instance creates the organisation and becomes its owner. A one-time setup token, printed in the server log, guards this so nobody else on the network can claim the instance.

## 7. Repository, branching, versioning

**Layout**
```
crates/      Rust workspace (server, domain, db, content)
apps/web     apps/mobile
packages/    api, core, realtime, tokens, ui-native, i18n
deploy/      Dockerfile, compose files, nas/ (updater)
scripts/     dev env, release, deploy-nas, nas/bootstrap
docs/        research/, plans/, adr/, ops/
fonts/       Switzer (local only, licence pending), Geist Mono (OFL)
```

**Branches** (git-flow, kept light)

| Branch | Role |
|---|---|
| `main` | Released versions only. Every commit is tagged `vX.Y.Z`, and the NAS deploys it automatically. |
| `develop` | Integration branch; features merge here. |
| `feature/<topic>` | Branched from `develop`, merged back with `--no-ff` once tests pass. Agents work in separate worktrees, one feature each. |
| `release/X.Y.Z` | Optional stabilisation branch for bigger releases. |
| `hotfix/X.Y.Z` | From `main`; merged into both `main` and `develop`. |

**Versioning:** SemVer from **0.0.1**.
- 0.0.x on the way to the MVP: from 0.0.5, one feature per release, each a patch bump (see section 10). 0.1.0 is the MVP; 1.0.0 is production-ready.
- `VERSION` is the single source. `scripts/release.sh` syncs it into Cargo, every package.json and Expo `app.json` (version, iOS buildNumber, Android versionCode), updates `CHANGELOG.md` (Keep a Changelog), merges `develop` into `main`, tags, and pushes.

**Commits:** Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`…), small and frequent, pushed after each change.

## 8. Build and deployment

Details are finalised with `docs/research/deployment-release.md`.

**Image** (`deploy/Dockerfile`, multi-stage)
- The SPA builds on `$BUILDPLATFORM` (Node 26).
- Rust builds on `$BUILDPLATFORM` and cross-compiles to the target (amd64 for the NAS) without emulation, with dependency-layer caching.
- The runtime is `gcr.io/distroless/static-debian13:nonroot` with the static binary, the SPA assets and the fonts, running as non-root with a healthcheck. Images that are saved and loaded are built with `--provenance=false --sbom=false`.

**Compose:** `beacon` plus `postgres:19` (Debian image; the data volume is mounted at `/var/lib/postgresql`, because Postgres 18+ keeps its data in a versioned subdirectory), with healthchecks. On the NAS the database and the uploaded media live in external Docker volumes (`beacon-staging_db`, and `beacon-staging_media` at `/var/lib/beacon/media`, which `BEACON_MEDIA_DIR` names), and the dumps in `/volume1/docker/beacon-staging/backups`. `deploy/nas/stack-version` numbers the stack files; the updater won't deploy a release that needs newer ones than the NAS has.

**Push deploy from the Mac** (`scripts/deploy-nas.sh`, which the agent can run)
1. Build linux/amd64 locally.
2. Ship the image to the NAS (through a registry reached over an SSH tunnel, or `docker save | docker load`).
3. On the NAS, under a lock: take a `pg_dump` backup, stop the old version, start the new one (it migrates on boot) and wait until `/api/health` reports the new SHA. On failure, restore the dump into a fresh database and start the previous tag. Because the old version was stopped before the dump, the restore loses nothing.

**Pull deploy on the NAS** (`deploy/nas/updater`): a small container
- polls `main` over SSH with a read-only GitHub deploy key every 60s;
- on a new commit, fetches the source, builds the image on the NAS with a warm build cache, and runs the same backup → start → health → rollback sequence;
- acts only when `main` has moved since the last SHA it handled, so it never overwrites a test build pushed from the Mac, and it skips SHAs that already failed.

**NAS layout:** the new stack lives in `/volume1/docker/beacon-staging` on its own port. The old app (port 8090) was retired and fully removed on 2026-12-30.

**Later** (from `docs/research/deployment-release.md`):
- A separate preview stack (any branch, its own database), so test builds never touch staging.
- An inbox model: the Mac only drops image tarballs, and the updater (the only container with the Docker socket) loads and deploys them, so the SSH user needs no Docker rights.
- Changelog fragments, so parallel agents don't conflict on `CHANGELOG.md`.

**Setup still needed:**
- **Owner:** NAS bootstrap (`scripts/nas/bootstrap.sh`), a GitHub deploy key for the updater (after the repo is recreated), Android Studio.
- **Before 0.1.0** (the owner deferred Entra testing on 2026-12-30): an Entra app registration in the owner's tenant (steps to be provided), and an HTTPS hostname for the NAS staging stack.
- **Later:** an Apple Developer account (device builds and APNs), a Firebase project (FCM), SMTP credentials.

## 9. Quality

**Tests**
- **Rust:** unit tests (policy, content parser) and integration tests against real Postgres (`sqlx::test`) over HTTP/WebSocket.
- **TypeScript:** Vitest unit tests.
- **Web E2E:** Playwright against the composed stack.
- **Mobile:** jest-expo component tests and Maestro flows.

**Every merge to `develop`:** `cargo fmt/clippy/test`, web typecheck/lint/test/build, mobile typecheck and test.

**Security:**
- CSP and secure headers.
- Rate limits and upload validation.
- SSRF-safe fetching.
- `cargo deny` and `npm audit`.
- No secrets in git.

**Accessibility:** WCAG 2.2 AA. S2 and React Aria cover most of it; we test keyboard and screen-reader flows for the custom components.

**Performance:** a 3,000-user load test (sockets, feed reads, message sends) before 0.1.0.

## 10. Releases and the feature queue

**Milestones, 0.0.1 to 0.0.5.** 0.0.1 to 0.0.4 each ran as parallel tracks (server, web, mobile, libraries) merged through one integration branch.

| Version | Content |
|---|---|
| 0.0.1 | Walking skeleton: workspace scaffold; server with health/version, config, migrations, OpenAPI; web shell (S2, fonts, app shell, sign-in screen); mobile shell (tokens, kit start, sign-in screen); Docker image, compose, push deploy, NAS updater, release script; running on the NAS |
| 0.0.2 | First-run setup and owner, local sign-in, sessions, invites, profiles, people list; accounts keyed on provider + tenant + subject so external identities slot in later |
| 0.0.3 | Groups (privacy, membership, roles), posts in Beacon Markdown, mentions and hashtags, group and home feeds |
| 0.0.4 | Comments, reactions, seen-by, image and file attachments, link previews, polls; the What's new page. The last milestone built this way |
| 0.0.5 | 0.0.4's image didn't build (cargo-chef and the vendored `image-webp`); 0.0.5 is 0.0.4 with that fixed, and the first to reach the NAS |

**From 0.0.5: one feature per release** (the owner, 2027-01-01).
- Each feature ships on its own as soon as it's reviewed and green, as a patch bump, and the NAS picks it up. No release waits for another feature.
- Features are built in parallel, each in its own worktree, and ship in the order they're ready, roughly following the queue below.
- Each feature gets a short plan in `docs/plans/` with its own Contracts section.
- Big or risky features split into a dark server release (API and storage, no UI), then web and mobile releases.
- Aston's building blocks ship with, or just ahead of, the feature that uses them.

**Codenames** (the owner, 2027-01-01). Every item in the queue has a codename, so planning never depends on version numbers.
- **Where the names come from:** the navigational stars, the stars that navigators steer by with a sextant. That suits an app called Beacon.
- **Where to use them:** plans (`docs/plans/<date>-<codename>-<topic>.md`), branches (`feature/<codename>-<topic>`, in lower case), claims board rows, commit messages where it helps, and conversation.
- **Versions:** an item gets its version only when it ships, from `scripts/release.sh`, and the version is recorded in the "Released as" column below. Hotfixes take a version but no codename.
- **Giving out names:** in alphabetical order as items join the queue, from the list below.
  - A name never changes when the queue is reordered, and is never reused.
  - When an item splits, the new parts take new names.
  - Names in use stay with their items even if plans change. A dropped item's name is retired.
- **The names** (single-word navigational stars, in order): Acamar, Achernar, Acrux, Adhara, Aldebaran, Alioth, Alkaid, Alnilam, Alphard, Alphecca, Alpheratz, Altair, Ankaa, Antares, Arcturus, Atria, Avior, Bellatrix, Betelgeuse, Canopus, Capella, Deneb, Denebola, Diphda, Dubhe, Elnath, Eltanin, Enif, Fomalhaut, Gacrux, Gienah, Hadar, Hamal, Kochab, Markab, Menkar, Menkent, Miaplacidus, Mirfak, Nunki, Peacock, Polaris, Pollux, Procyon, Rasalhague, Regulus, Rigel, Sabik, Schedar, Shaula, Sirius, Spica, Suhail, Vega, Zubenelgenubi.
  - The next free name is **Polaris**.
  - When the list runs out, pick a new theme and note it here.

**The queue.** F-numbers refer to `docs/research/workplace-features.md`.

| # | Codename | Feature | Slice | Building blocks (Aston) | F | Released as |
|---|---|---|---|---|---|---|
| 1 | **Acamar** | Sample data for staging: owners add a made-up company of 50, 300 or 3,000 people, and remove it again | server, web | — | — | 0.0.6 |
| 2 | **Achernar** | Mobile web tab bar and the Me page | web | `TabBar` | F31 | 0.0.10 |
| 3 | **Acrux** | One shared screen-reader announcer for comments, reactions, polls and uploads (no visible change) | web | shared announcer | F35 | 0.0.9 |
| 4 | **Kochab** | Org owners and admins join any group they can see directly, without asking | server, web, mobile | — | F04, F07 | 0.0.7 |
| 5 | **Menkar** | People without a profile photo show their initials on a colour from the Spectrum 2 palette, picked from their account ID (the same colour everywhere) and readable in light and dark themes | web, mobile | initials avatar (web `Initials`, native `Avatar`) | F05, F35 | 0.0.11 |
| 6 | **Menkent** | Theme choice: System (the default), Light or Dark, in a new Options tab in settings, remembered per person | server, web, mobile | ThemeProvider `colorScheme` prop; app root `Provider colorScheme` | F31 | 0.0.16 |
| 7 | **Adhara** | Link previews fetched by a byte-budgeted client (about 8 MiB a preview), replacing reqwest | server, dark | — | F13 | 0.0.15 |
| 8 | **Aldebaran** | Realtime event stream: a WebSocket with resume, synced across a person's devices | server, dark | — | F27 | 0.0.19 |
| 9 | **Alioth** | Live updates on web: a new-posts notice; comments, reactions and seen-by counts update live | web | — | F27 | 0.0.24 |
| 10 | **Alkaid** | Live updates on mobile | mobile | — | F27 | 0.0.26 |
| 11 | **Alnilam** | Notifications: mentions, comments on your posts, replies, closed polls; unread counts; mark as read | server, dark | — | F21 | 0.0.14 |
| 12 | **Alphard** | Notifications on web: the header bell, the notification list, unread badges | web | `NotificationsLink`, `NotificationList`, unread badges | F21 | 0.0.20 |
| 13 | **Alphecca** | Notifications on mobile | mobile | `NotificationBadge`, `NotificationListItem` | F21 | 0.0.22 |
| 14 | **Alpheratz** | Save posts; follow, unfollow and mute a post | server, web, mobile | — | F20 | 0.0.28; 0.0.53 (Saved only in the account menu) |
| 15 | **Altair** | Company announcements: comms admins mark a post; it's pinned on Home until acknowledged; acknowledgements are tracked | server, dark | — | F18 | 0.0.13 |
| 16 | **Ankaa** | Announcements on web, with the acknowledgement report | web | `AnnouncementBanner`, `AnnouncementStrip` | F18 | 0.0.23 |
| 17 | **Antares** | Announcements on mobile | mobile | native `AnnouncementBanner` | F18 | 0.0.25 |
| 18 | **Arcturus** | Chat: 1:1 and group conversations, messages in Beacon Markdown, over the event stream | server, dark | — | F23 | 0.0.27 |
| 19 | **Atria** | Chat on web | web | chat thread, chat composer | F23 | 0.0.31 |
| 20 | **Avior** | Chat on mobile | mobile | native chat thread and composer | F23 | 0.0.33 |
| 21 | **Bellatrix** | Chat: attachments, reactions, replies, edit and delete; sharing a group chat's history with people added to it (the owner, 2027-01-02). In 9 parts: 1 attachments (server), 2 (web), 3 (mobile); 4 reactions, replies, edit and delete (server), 5 (web), 6 (mobile); 7 sharing history (server); 8 adding people to a group chat (web), 9 (mobile) | server, web, mobile | — | F23 | 0.0.61 (part 1: attachments, server); 0.0.65 (part 3: attachments on mobile); 0.0.66 (part 2: attachments on web) |
| 22 | **Betelgeuse** | Chat: typing, read receipts, presence, unread counts across devices | server, web, mobile | — | F24 | |
| 23 | **Canopus** | Profile photos; directory filters by department and location; the full manager chain on profiles; faces on "Seen by" and reactions (slice 5: the owner said yes, 2027-01-02) | server, web, mobile | — | F05, F06 | 0.0.29 (part 1 of 5: the reporting line); 0.0.56 (slice 3: profile photos, server); 0.0.58 (slice 4: profile photos on web and mobile, and group chats' stacked avatars); 0.0.60 (slice 5: faces on "Seen by" and reactions); 0.0.63 (slice 2: directory filters, server); 0.0.64 (sample people get placeholder photos) |
| 24 | **Markab** | Org chart under People: people arranged by reporting line, from the top or from any person, expanding and collapsing, with keyboard and screen reader support | server, web, mobile | — | F38 | 0.0.17 |
| 25 | **Capella** | Search: people, groups, posts and comments, permission-aware, with typeahead (chats follow) | server, web, mobile | — | F22 | 0.0.18 |
| 26 | **Elnath** | Audit log viewer | server, web | — | F30 | 0.0.21 |
| 27 | **Eltanin** | Report content; the moderation queue | server, web, mobile | — | F28 | 0.0.42 (part 1 of 2: reports and the queue, server); 0.0.43 (removed chat messages on web and mobile); 0.0.49 (part 2 of 3: report and moderate on web and mobile); 0.0.50 (part 3 of 3: outcomes for reporters and authors); 0.0.55 (Reports under Admin for owners and admins); 0.0.57 (the report page's typeface, shorter excerpts) |
| 28 | **Enif** | Admin console: people (invite, CSV import, deactivate, roles) | server, web | — | F29 | 0.0.38 (part 1 of 2: people, roles, deactivation, invites); 0.0.41 (part 2 of 2: CSV import) |
| 29 | **Fomalhaut** | Admin console: groups oversight and org settings (name, logo, SMTP, Entra) | server, web | — | F29 | 0.0.40 (part 1 of 3: groups oversight, privacy, appointing admins); 0.0.45 (part 2 of 3: deleting and restoring groups); 0.0.48 (part 3 of 3: the organisation's name and logo) |
| 30 | **Gacrux** | Required groups: admins make a group mandatory for everyone or for chosen people | server, web | — | F09 | 0.0.47 |
| 31 | **Gienah** | Images decoded in a separate process with memory and time limits, as defence in depth against decoder bugs | server, dark | — | F12, F34 | 0.0.37 |
| 32 | **Hadar** | Hardening: security baseline, backups and a restore drill, accessibility pass, 3,000-user load test, mobile polish | all | — | F33–F35 | 0.0.52 (mobile dependency advisories); 0.0.54 (security baseline); 0.0.67 (full-width web layout); 0.0.68 (passwords: change your own, admin reset links, a session cap) |
| 33 | **Miaplacidus** | Headings (Paragraph, Heading 1 to 3) and lists in the post editor's toolbar, on web and mobile (the owner, 2027-01-02) | web, mobile | — | — | 0.0.51 |
| 34 | **Mirfak** | Images anywhere in a post, between its paragraphs, not only as a gallery at the end (the owner, 2027-01-02) | server, web, mobile | — | F12 | 0.0.62 |
| 35 | **Nunki** | Current deployment: a page for owners and admins, linked from the footer, with disk, memory and CPU use, refreshed regularly and kept over time (the owner, 2027-01-02) | server, web | footer link | — | 0.0.59 |
| 36 | **Peacock** | Organisation owners and admins see every group, secret ones included, and everything in it without joining; joining a secret group is recorded in the audit log and its members are told (the owner, 2027-01-02). In 4 parts: 1 the privacy words (web, mobile), 2 the rule (server; not dark, so it ships with or after part 1), 3 web, 4 mobile | server, web, mobile | — | F04 | |


When the queue is done, the next release is **0.1.0, the MVP**.

**After the MVP** (the owner, 2027-01-01): these come after 0.1.0, in this order, so the MVP doesn't wait for them. Until then, local accounts and invites are the way in, and accounts stay keyed on provider, tenant and subject so Entra slots in.

| Codename | Feature | Slice | Building blocks (Aston) | F | Released as |
|---|---|---|---|---|---|
| **Deneb** | Essential email, when SMTP is set up: invites, password reset, a missed-activity summary | server | — | F26 | |
| **Denebola** | Mobile push, sent straight to APNs and FCM (needs the owner's Apple and Firebase credentials) | server, mobile | — | F25 | |
| **Diphda** | Microsoft Entra ID sign-in (OIDC + PKCE) on web and mobile, against a mock provider | server, web, mobile | — | F03 | |
| **Dubhe** | Entra directory sync from Microsoft Graph (users, attributes, managers, photos, leavers, group scope), against recorded responses | server | — | F77 | |
| **Hamal** | End-to-end Entra test with the owner's tenant (needs an app registration and an HTTPS hostname) | — | — | F03, F77 | |

