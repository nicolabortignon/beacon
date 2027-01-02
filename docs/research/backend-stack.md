# Beacon backend stack: research and recommendations

> Status: draft recommendation for review. Researched 2026-12-30.
> Scope: the Rust backend for Beacon (REST API, realtime gateway, background jobs). It deploys as one app container plus PostgreSQL via Docker Compose on a UGREEN DXP2800 (Intel N100, 8-16 GB RAM), with a path to several replicas behind a load balancer for 10k-50k users.

**How facts were checked.** Crate versions come from the crates.io API on 2026-12-30, using batch queries of the form `https://crates.io/api/v1/crates?ids[]=axum&ids[]=tokio...`. The page for each crate is `https://crates.io/crates/<name>`. npm versions come from `https://registry.npmjs.org/<package>/latest`. Server and tool versions come from GitHub release APIs or the vendor pages cited inline. Anything I could not confirm from a live source is marked **(unverified)** and listed in section 17. Capacity figures are engineering estimates, not measurements, and need checking with a load test on the NAS.

---

## 0. Executive summary

1. **One binary, one required dependency.** A single Rust binary, `beacon`, built on tokio 1.55, axum 0.8.9 and tower-http 0.7.1. It serves the REST API (`/api/v1`), the WebSocket gateway, the React SPA, and in-process background workers. PostgreSQL is the only service it needs. Optional sidecars: ClamAV, and later NATS.
2. **PostgreSQL only, no SQLite.** Start on PostgreSQL **18.7**. Version 19.0 shipped on 2026-11-19; reconsider it around 19.2. Use **SQLx 0.9.1** with compile-time-checked SQL, and commit the `.sqlx` metadata so Docker builds never need a live database.
3. **Rust is the API source of truth.** **utoipa 6 + utoipa-axum** generate OpenAPI 3.1. **orval 8.x** generates one shared TypeScript client with TanStack Query hooks for both web and React Native. Avoid openapi-typescript/openapi-fetch for new work: the project says it is in maintenance mode.
4. **Realtime runs on a commit-ordered event log in Postgres.** A transactional outbox feeds a single "sequencer" task, so every client gets a cursor that only ever increases and can resume after a reconnect. Fan-out across replicas starts with LISTEN/NOTIFY, used only as a low-rate doorbell. **NATS 2.15** is the upgrade path.
5. **Jobs** use a small in-house Postgres queue (`FOR UPDATE SKIP LOCKED`, dedupe keys, leases). **apalis 1.5** is the off-the-shelf fallback.
6. **Search** uses Postgres full-text search with **pg_trgm** and **unaccent**, and applies permission filtering in SQL against the same data. Bring in Meilisearch or Tantivy only if relevance or latency later demand it.
7. **Media** goes through **object_store** (local filesystem on the NAS, S3-compatible storage later) with app-signed URLs. A pure-Rust image pipeline (image + fast_image_resize) produces WebP. libvips and ffmpeg run as separate processes for HEIC, AVIF and video. ClamAV is optional and needs 3-4 GiB of RAM.
8. **Authentication.** Opaque server-side sessions: an HttpOnly cookie on web, a bearer token on mobile, no JWT sessions. Passwords use argon2id. Single sign-on starts with OIDC via **openidconnect 4.1**. SCIM 2.0 is hand-rolled on top of the **scim_v2** types. MFA uses TOTP and passkeys (**webauthn-rs 0.6**). SAML is deferred.
9. **Capacity.** The stated peak of 1,500 sockets, 50 writes/s and 500 reads/s fits on the N100 with headroom. Estimates: about 0.5 core for the app and 0.5-1.5 cores for Postgres, about 1 GB of RAM for the app and 2-4 GB for Postgres. The real constraints are disk (Postgres belongs on SSD) and media processing. Scale out for high availability first; capacity becomes a reason much later.

---

## 1. Web framework: axum + tokio + tower

### 1.1 Versions (verified 2026-12-30)

| Crate | Version | Notes |
|---|---|---|
| tokio | 1.55.1 | Runtime. Enable `rt-multi-thread`, `macros`, `signal`, `net`, `time`. |
| axum | 0.8.9 (released 2026-04-14) | crates.io has no 0.9 release or pre-release ([versions](https://crates.io/api/v1/crates/axum/versions)). The `main` branch carries unreleased breaking changes ([changelog](https://github.com/tokio-rs/axum/blob/main/axum/CHANGELOG.md)): `serve` will apply hyper's header-read timeout by default, `tower-log` stops being a default feature, and `serve` moves into a new `tower-serve` crate. Expect 0.9 during 2027, so keep axum-specific code inside `beacon-http`. MSRV is 1.80. axum 0.8.9 pins `tokio-tungstenite` 0.29 for `ws`. |
| axum-extra | 0.12.7 | Typed headers and cookie jars (uses `cookie` 0.18.4). |
| tower | 0.5.3 | |
| tower-http | 0.7.1 | Breaking changes in 0.7.0: compression now follows RFC 9110 for `*` and `identity;q=0` (some requests now get 406), and `SizeAbove` became `u64`. New in 0.7.0: a `csrf` layer and request/response body-deadline layers. MSRV 1.65 ([changelog](https://github.com/tower-rs/tower-http/blob/main/tower-http/CHANGELOG.md)). axum itself still lists tower-http 0.6.8 as an *optional* dependency. Both work because they share `http` 1.x and `tower` 0.5. |
| hyper | 1.13.1 | Transitive dependency. |
| Rust | 1.101.0 (2026-12-24) | Per [blog.rust-lang.org/releases](https://blog.rust-lang.org/releases/). Pin it in `rust-toolchain.toml`. SQLx 0.9 sets the effective minimum at **1.94**. |

### 1.2 Middleware stack (outermost layer first)

| Concern | Layer | Recommendation |
|---|---|---|
| Request IDs | tower-http `SetRequestIdLayer::x_request_id` + `PropagateRequestIdLayer` | Use UUIDs. Echo the ID in response headers and in problem+json `requestId`. |
| Tracing | `TraceLayer` | Record method, matched route template (not the raw URI, which carries IDs and PII), status, latency, request ID, and user ID once known. |
| Secret headers | `SetSensitiveRequestHeadersLayer` / response variant | Mark `Authorization`, `Cookie` and `Set-Cookie` sensitive so they never reach logs. |
| Panics | `CatchPanicLayer` | Convert panics into a 500 problem+json response. |
| Timeouts | `TimeoutLayer` (about 30 s) on API routes; `RequestBodyDeadlineLayer` on upload routes | WebSocket handlers return 101 immediately, so a timeout does not cut off upgraded sockets. |
| Body size | axum `DefaultBodyLimit` (keep about 2 MB for JSON) plus per-route overrides | Uploads get their own limits (section 7). |
| Compression | `CompressionLayer` (gzip/br/zstd) | For JSON and SPA assets. Never for media, which is already compressed. |
| CORS | None in production | The SPA is served from the same origin. Use `CorsLayer` only for explicitly configured extra origins. In development, Vite's proxy keeps the app same-origin. |
| CSRF | tower-http `CsrfLayer` + SameSite cookies | See section 8.4. |
| Security headers | `SetResponseHeaderLayer` | CSP, `X-Content-Type-Options: nosniff`, Referrer-Policy, `frame-ancestors 'none'`, Permissions-Policy. |
| Rate limiting | tower_governor 0.8.0, applied per route group | Its default features pull in tonic; use `default-features = false, features = ["axum"]` ([Cargo.toml](https://docs.rs/crate/tower_governor/0.8.0/source/Cargo.toml.orig)). |
| Authentication | Extractors rather than a global layer | `CurrentUser` and `RequirePermission<P>` (section 9). Routes declare what they need, and public routes stay explicit. |

Always run axum behind a reverse proxy (Caddy or Traefik) that terminates TLS and enforces header and idle timeouts. In 0.8.9, `axum::serve` does not set a header-read timeout by default; that default exists only in the unreleased branch. Without a proxy, slowloris-style attacks are possible.

### 1.3 WebSockets in axum

- Enable axum's `ws` feature. Since 0.8.0, text frames carry `Utf8Bytes` and binary frames carry `Bytes`. That means an event can be serialized once and the same buffer cloned cheaply into every recipient's queue (a reference-count bump, no copy).
- Register the gateway route with `any(...)` instead of `get(...)`. This also allows WebSockets over HTTP/2, which axum has supported since 0.8.0.
- **Tune the buffers.** The defaults are sized for throughput, not for thousands of mostly idle sockets. axum documents 128 KiB read and write buffers, an unlimited write-buffer cap, a 64 MiB maximum message size and a 16 MiB maximum frame size ([docs](https://docs.rs/axum/0.8.9/axum/extract/ws/struct.WebSocketUpgrade.html)). tungstenite allocates the read buffer up front ([docs](https://docs.rs/tungstenite/latest/tungstenite/protocol/struct.WebSocketConfig.html)). One published measurement found about 137 KB of RSS per idle connection with the defaults, and about 6.5 KB after shrinking the read buffer to 4 KiB and the write buffer to zero ([praxe.design, Aug 2026](https://www.praxe.design/blog/hydrant-connection-memory)). Settings for Beacon:
  - `read_buffer_size`: 4-8 KiB.
  - `write_buffer_size`: 0-4 KiB.
  - `max_write_buffer_size`: about 512 KiB. This hard cap turns a stuck client into an error instead of unbounded memory growth.
  - `max_message_size` and `max_frame_size`: 64 KiB. Clients only send small control frames (section 4.3).
- Use `protocols(["beacon.v1"])` and `selected_protocol` to version the wire protocol. 0.8.9 also adds `requested_protocols` and `set_selected_protocol`.
- **Check `Origin` during the handshake.** The upgrade request is a GET, and CSRF middleware treats GET as safe. With cookie authentication, that leaves cross-site WebSocket hijacking open unless the handler rejects foreign origins. The ticket scheme in section 4.6 closes this too.
- **Graceful shutdown does not cover upgraded sockets.** `with_graceful_shutdown` drains in-flight HTTP requests. An upgraded socket, however, runs in a task spawned by `on_upgrade` that `serve` does not track ([importstatic.com](https://importstatic.com/rust/axum-graceful-shutdown-sse-websockets)). Use tokio-util 0.7.20's `CancellationToken` and `TaskTracker`. On SIGTERM:
  1. Make `/readyz` return 503.
  2. Cancel the token so every socket sends close code 1001 ("going away").
  3. Wait on the tracker for up to about 10 s.
- Heartbeats: send a ping about every 25 s and drop the socket after two missed pongs. This keeps proxies and NAT devices from silently dropping idle connections.

---

## 2. Database

### 2.1 PostgreSQL vs SQLite

| Criterion | PostgreSQL | SQLite |
|---|---|---|
| Multiple app replicas | Yes. It is a network database. | No, unless you add a replication layer, which adds operational risk. |
| Concurrent writers | MVCC, many concurrent writers | One writer at a time; WAL mode allows concurrent readers |
| Realtime doorbell | LISTEN/NOTIFY | None |
| Job queue | `FOR UPDATE SKIP LOCKED` | Possible, but awkward |
| Search | tsvector/GIN, pg_trgm, unaccent, language configurations | FTS5 is good, but uses entirely different SQL |
| Operations | Needs a second container; backups via pg_dump or WAL archiving | Single file, trivial backups |

**Verdict: PostgreSQL only.** I agree that supporting both is not worth it. SQLx's compile-time checks are tied to one database. Search, queue and realtime would each need two implementations. The test matrix doubles. And SQLite closes off the horizontal-scaling path. On the NAS, the deployment cost of Postgres is a single extra Compose service.

### 2.2 Which PostgreSQL

- Supported major versions ([postgresql.org/support/versioning](https://www.postgresql.org/support/versioning/)):

  | Version | Current minor | End of life |
  |---|---|---|
  | 19 | 19.0, released 2026-11-19 | 2031-11 |
  | 18 | 18.7 | 2030-11 |
  | 17 | 17.12 | 2029-11 |

- **Recommendation: start on 18.7.** It is a mature minor release, and tooling still lags 19: for example, the pgBackRest 2.60.2 release notes (2026-12-21) do not mention 19. Beacon needs nothing that only 19 has. Version 18 already provides:
  - built-in `uuidv7()`
  - asynchronous I/O (`io_method`)
  - virtual generated columns
  - `RETURNING OLD/NEW`
  - B-tree skip scan
  - data checksums enabled by default at initdb
  - pg_upgrade that keeps planner statistics

  Source: [PG 18 release notes](https://www.postgresql.org/docs/18/release-18.html).
- **Useful in 19:** `REPACK (CONCURRENTLY)`, `INSERT ... ON CONFLICT DO SELECT`, NOTIFY waking only the listening backends, and JIT off by default ([press kit](https://www.postgresql.org/about/press/presskit19/)). Plan the upgrade around 19.2, and avoid 19-only syntax until then. **Upgrade caveat:** in 19, full-text search and pg_trgm classify characters using the database's locale provider, and several Snowball stemmers changed. After pg_upgrade you must reindex FTS and trigram indexes and recompute stored tsvectors. Version 19 also makes `standard_conforming_strings` permanently on ([PG 19 release notes](https://www.postgresql.org/docs/19/release-19.html)). At Beacon's data sizes this costs minutes, but it needs to be in the runbook.
- **Docker gotcha:** from 18 onward, the official image puts PGDATA at `/var/lib/postgresql/<major>/docker` and declares the volume at `/var/lib/postgresql`. Mount the volume there; the `/var/lib/postgresql/data` path is the convention for 17 and earlier ([hub.docker.com/_/postgres](https://hub.docker.com/_/postgres)). Note that the `latest` tag now points to 19, so always pin `postgres:18`.

### 2.3 Data access layer

| | **SQLx 0.9.1** | SeaORM 2.0.4 | diesel 2.4.1 + diesel-async 0.10.1 |
|---|---|---|---|
| Style | Raw SQL. Macros check each query against the real schema at compile time. | ORM and query builder (sea-query 1.0) built on SQLx 0.9 | Type-safe Rust DSL; async support comes from a separate crate |
| Postgres-specific SQL (FTS, CTEs, SKIP LOCKED, jsonb, LISTEN) | First-class, because it is just SQL | Through raw-SQL escape hatches | Often needs custom SQL or extension types |
| Query checking | Yes, against a live DB or offline `.sqlx` metadata | Types only | Yes, through the `schema.rs` DSL |
| Built in | Pool, migrations, `PgListener`, `#[sqlx::test]` | Migrations, entity codegen, relation loader | Migrations; pooling via deadpool or bb8 |
| Fit for Beacon | **Best**: Beacon leans heavily on Postgres features | Fine for CRUD-heavy apps | Fine, but more friction for this workload |

**Recommendation: SQLx.** For dynamic filters, use `QueryBuilder`. The main risk is hand-writing repetitive CRUD; small repository helpers cover it.

**SQLx 0.9 notes** ([changelog](https://github.com/launchbadge/sqlx/blob/main/CHANGELOG.md); 0.9.0 released 2026-05-06, 0.9.1 on 2026-11-17):
- MSRV is 1.94.
- New per-crate `sqlx.toml`. It needs the `sqlx-toml` feature, which is on by default in sqlx-cli but not in sqlx. It can rename `DATABASE_URL`, override types globally, and relocate the migrations table.
- Query functions now take `impl SqlSafeStr`. SQL that is not a string literal must be wrapped in `AssertSqlSafe`, which makes every dynamic SQL string easy to find in review.
- The combined runtime+TLS features are gone. Use `runtime-tokio` plus a `tls-rustls-*` feature.
- Migrations now run in a deterministic order and can be skipped, and 0.9.1 rejects malformed filenames.
- The project announced a move to the `transact-rs` GitHub organization.

### 2.4 Migrations, offline checking, Docker

- **Migrations:** plain `.sql` files in `crates/beacon-db/migrations`, embedded with `sqlx::migrate!()`. They run at startup, or via `beacon migrate` for controlled upgrades. SQLx's Postgres migrator takes an advisory lock, so replicas starting at the same time do not race **(unverified detail)**.
  - Migrations are forward-only.
  - Use expand, then backfill, then contract across releases, so versions N and N+1 can run side by side during a rolling deploy.
  - Never edit a migration that has already been applied; SQLx stores checksums.
- **Offline checking:**
  1. `cargo sqlx prepare --workspace` writes `.sqlx/`. Commit it.
  2. CI runs `cargo sqlx prepare --workspace --check` against a freshly migrated database and fails if the metadata is stale ([sqlx docs](https://docs.rs/sqlx/0.9.1/sqlx/macro.query.html)).
  3. Docker and CI builds set `SQLX_OFFLINE=true` and leave `DATABASE_URL` unset, so a build never needs a database.

### 2.5 Connection pooling

- Use SQLx's `PgPool`; no external pooler on the NAS. Starting settings:
  - `max_connections` 20
  - `min_connections` 2
  - `acquire_timeout` 3-5 s
  - `idle_timeout` 10 min
  - `max_lifetime` 30 min
- Give background jobs their own small pool (about 4 connections) so slow jobs cannot starve HTTP handlers.
- Keep one dedicated session connection for `PgListener`. On the Postgres side, the default `max_connections` of 100 is plenty.
- For 10k-50k users with several replicas, add PgBouncer in transaction mode. It supports protocol-level prepared statements through `max_prepared_statements` (default 200; [pgbouncer.org/config](https://www.pgbouncer.org/config.html)). Transaction pooling does not allow session features, so the LISTEN connection must connect to Postgres directly.

### 2.6 Postgres extensions

All of these ship as contrib modules in the official image.

| Extension | Use |
|---|---|
| pg_trgm | Fuzzy, typo-tolerant name search and faster `ILIKE` (GIN `gin_trgm_ops`) for people, groups and filenames |
| unaccent | Accent-insensitive search through a custom text-search configuration. `unaccent()` is not IMMUTABLE, so wrap it in an IMMUTABLE SQL function before using it in index expressions ([docs](https://www.postgresql.org/docs/current/unaccent.html)). |
| citext | Case-insensitive unique emails and handles. The alternative is a unique index on `lower(email)`. |
| btree_gin | Composite GIN indexes that mix plain columns (such as the scope ID) with a tsvector |
| pg_stat_statements | Visibility into query performance. Requires `shared_preload_libraries`. |

pgcrypto is not needed: `gen_random_uuid()` has been built in since PG 13, and `uuidv7()` since PG 18. Later options are pgvector for semantic search, and ParadeDB's `pg_search` for BM25 ranking inside Postgres. `pg_search` is licensed **AGPL-3.0** ([repo metadata](https://api.github.com/repos/paradedb/paradedb)), which matters if Beacon is ever distributed.

### 2.7 Schema conventions

- **Single tenant per deployment**: one organization per database. That removes `tenant_id` columns and a whole class of data-leak bugs. External partners join as guests.
- **Primary keys:** UUIDv7, from the `uuid` crate 1.30 (`v7` feature) or `uuidv7()` as the column default. They sort by time, which keeps B-tree indexes compact.
- **Timestamps:** `timestamptz` (UTC) everywhere; the `time` crate 0.3.55 on the Rust side.
- **Deletion:** user content is soft-deleted (`deleted_at`), and a purge job removes it later. Retention is covered in section 11.
- **Ordering:** each conversation has its own `seq bigint` counter for messages (section 4).
- **Enums:** stored as `text` with a CHECK constraint, because they are easier to migrate than Postgres enums.
- **jsonb:** only for genuinely schemaless data, such as event payloads and settings.
- **Two database roles:** `beacon_owner` owns the schema and runs migrations; `beacon_app` only reads and writes data at runtime. This is what makes append-only audit tables possible, and RLS later if wanted.

---

## 3. API design

### 3.1 Resource map (sketch)

```
/api/v1/auth/...            login, logout, sessions, mfa, passkeys, oidc/{provider}/start|callback, invites
/api/v1/me                  profile, preferences, devices (push tokens), notification settings
/api/v1/users/{id}          directory, profiles, org chart fields
/api/v1/groups[/{id}]       groups, /members, /posts
/api/v1/feed                home feed (cursor)
/api/v1/posts/{id}          /comments, /reactions, /acknowledgements
/api/v1/conversations[/{id}] /messages (?before=SEQ | ?after=SEQ), /read, /members
/api/v1/uploads             direct upload; /uploads/tus for resumable uploads
/api/v1/files/{id}          metadata; /files/{id}/content/{variant} (signed)
/api/v1/search?q=&type=     unified, permission-aware search
/api/v1/notifications       in-app notification inbox
/api/v1/realtime/ticket     then WebSocket /api/v1/realtime ; GET /api/v1/events?cursor= (catch-up and long-poll)
/api/v1/admin/...           people, roles, audit log, SSO/SCIM, retention, reports, settings
/scim/v2/...                SCIM 2.0, with its own bearer-token auth
/.well-known/...            apple-app-site-association, assetlinks.json (passkeys, deep links)
/livez /readyz /metrics     ops endpoints (metrics on an internal listener)
```

### 3.2 Conventions

- **Format:** JSON with camelCase fields, RFC 3339 UTC timestamps, and IDs as strings.
- **PATCH:** JSON Merge Patch semantics (RFC 7396): an absent field means "unchanged", `null` means "clear". In Rust, model this as `Option<Option<T>>`.
- **Edit conflicts:** `ETag` and `If-Match`, returning 412 when the precondition fails.
- **Writes go through REST, not the socket.** Sending a chat message is a POST. That gives one path for validation, authorization, idempotency and observability. The socket carries events down to clients plus a few small control frames.
- **Rich text:** store one canonical document. The format, Markdown or editor JSON, needs agreement with the frontend. Validate it on the server, and derive plain text for search, push and email. Sanitize any HTML with ammonia 4.2.8; use comrak 1.5.0 if we choose Markdown.

### 3.3 Cursor pagination

- Use keyset pagination everywhere, never OFFSET.
- **Lists:** order by `(sort_key DESC, id DESC)`. The cursor is an opaque base64url token encoding the last key, the last id and a version number.
- **Response:** `{ "items": [...], "nextCursor": "..." | null }`. `limit` defaults to 20, maximum 100.
- **Chat history** uses the integer `seq` per conversation (`?before=`, `?after=`). Filling gaps becomes trivial, and the unread count is simply `last_seq - last_read_seq`.

### 3.4 Idempotency (the mobile offline outbox)

- Every create from a client carries an `Idempotency-Key` header (UUIDv7). This follows [draft-ietf-httpapi-idempotency-key-header-09](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/) (2026-11-21), which is still an Internet-Draft, not an RFC. Use its error codes:

  | Case | Status |
  |---|---|
  | Key missing where one is required | 400 |
  | Key reused with a different payload | 422 |
  | Retry arrives while the original is still processing | 409 |

- Store keys in `idempotency_keys`: primary key `(user_id, key)`, plus `request_hash`, `state`, `response_status` and `response_body jsonb`.
  - Insert the key row in the same transaction as the write itself.
  - A replay returns the original status and body.
  - Purge keys after 72 h.
- Chat messages also carry a `clientMsgId`, with a unique constraint on `(conversation_id, author_id, client_msg_id)`. So even a lost key row cannot duplicate a message. Clients match their optimistic message bubbles by `clientMsgId`.

### 3.5 Errors

- Use RFC 9457 problem details (`application/problem+json`), which replaces RFC 7807 ([RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html)).
  - Standard members: `type` (a stable URI per error kind), `title`, `status`, `detail` and `instance`.
  - Beacon adds `code` (a stable machine-readable string), `requestId`, and `errors[]` entries of `{pointer, code, message}` for validation failures.
- Hand-roll a roughly 100-line `ApiError` so we fully control the OpenAPI schema. Existing crates: `problem_details` 0.11.0 supports RFC 9457; `http-api-problem` 0.60.0 predates it.
- Status codes: 400, 401, 403, 404, 409, 412, 413, 415, 422, 429 (with `Retry-After`), and 503 during shutdown.
- **Return 404, not 403, for resources whose existence is itself secret**, such as secret groups and conversations the caller is not in.

### 3.6 Versioning

- Put the major version in the path (`/api/v1`). Within v1, only make additive changes. Clients must ignore unknown fields and tolerate unknown enum values.
- Announce deprecations with the `Deprecation` and `Sunset` headers plus a changelog entry.
- Old mobile app versions linger for months. Clients send `X-Beacon-Client: ios/1.4.2 (87)`, and `GET /api/v1/meta` returns `minSupportedVersion` per platform, so the app can show a soft or hard upgrade prompt. The socket protocol is versioned through its subprotocol name.

### 3.7 OpenAPI generation: utoipa vs aide

| | **utoipa 6.0.0 + utoipa-axum 0.3.0** | aide 0.15.1 (0.16 in alpha) |
|---|---|---|
| Approach | Derive macros (`ToSchema`, `IntoParams`, `#[utoipa::path]`). utoipa-axum's router collects the documented routes as you build the axum router, so docs and routes cannot drift apart. | Infers docs from axum handler types, using schemars 1.x |
| Spec versions | OpenAPI 3.1 by default ([README](https://github.com/juhaku/utoipa)); 6.0 adds 3.2 through `Version32` ([changelog](https://github.com/juhaku/utoipa/blob/master/utoipa/CHANGELOG.md)) | 3.1 |
| Adoption (recent downloads) | about 31M | about 3M |
| Status | 6.0.0 released 2026-09-23; MSRV 1.88 | Last stable release in April 2026; next version still in alpha |

**Recommendation: utoipa, emitting OpenAPI 3.1.** Generator support for 3.2 is still partial (see the next table). Serve the spec at `/api/openapi.json`. For a docs UI, add `utoipa-scalar` 0.4.0 in development and admin builds only.

### 3.8 TypeScript client generation

| Tool | Version | Generates | Status |
|---|---|---|---|
| **orval** | 8.57.0 (Node 22.19 or later) | Types, a fetch or axios client, TanStack Query/SWR hooks, Zod schemas, MSW mocks ([orval.dev](https://orval.dev/)) | Active. **Recommended.** |
| @hey-api/openapi-ts | 0.99.0 (Node 22.18 or later) | SDK, Zod schemas, TanStack Query plugins | Active, but still 0.x, so expect breaking changes. Strong alternative. |
| openapi-typescript + openapi-fetch (+ openapi-react-query) | 7.13.0 / 0.17.0 / 0.5.4 | Types plus a small typed fetch wrapper | The README says the project is in **maintenance mode** ([repo](https://github.com/openapi-ts/openapi-typescript)). Kubb's comparison page says updates stopped in September 2026 ([kubb.dev](https://kubb.dev/docs/5.x/introduction/comparison); written by a competitor). **Avoid for new code.** |
| Kubb | not checked | Similar to orval | Active; its own benchmarks claim it is the fastest. |

**Pipeline, with Rust as the source of truth:**
1. `beacon openapi > api/openapi.json` builds the spec from the code, without starting the server or a database.
2. CI regenerates the spec and fails on `git diff` (drift check). An insta snapshot also catches accidental changes. A breaking-change diff against `main`'s spec, using a tool such as oasdiff, is optional **(tool not evaluated)**.
3. A shared `packages/api-client` runs orval with `client: 'fetch'` and TanStack Query output, and web and React Native both consume it. One custom fetch wrapper ("mutator") does four things:
   - sets the base URL;
   - attaches credentials: a cookie on web, `Authorization: Bearer` on mobile;
   - adds `Idempotency-Key`;
   - turns problem+json responses into typed errors.

---

## 4. Realtime

### 4.1 Requirements

- Each client receives everything relevant to its user, in order.
- After a reconnect it resumes from a cursor, without missing or duplicating events.
- It works the same with one replica or many.
- Memory per socket stays bounded.
- Typing indicators and presence stay ephemeral, so they never touch the database write path.

### 4.2 Event model: commit-ordered global log, filtered per user

Naive approaches break in two ways:
- **A `bigserial` ID assigned at insert does not follow commit order.** Transaction A can take ID 100 and commit after transaction B took 101. A client resuming "after 101" would then miss 100.
- **Per-user counters (fan-out on write) cost too much.** One company-wide post writes 3,000 rows today and 50,000 at the target scale, and every write contends for per-user counter rows.

**Design: transactional outbox plus a single sequencer.**

```
HTTP handler transaction                         sequencer (one active instance, advisory lock)
  INSERT message ...                              loop every ~50 ms, or when a local writer pokes it:
  UPDATE conversations SET last_seq = last_seq+1    SELECT * FROM outbox ORDER BY id LIMIT 500
  INSERT INTO outbox(stream, type, payload)  --->   seq := last_seq + 1, +2, ...  (assigned in Rust)
  COMMIT                                            INSERT INTO events(seq, ...); DELETE FROM outbox ...
                                                    COMMIT; NOTIFY beacon_events, '<max seq>'
                                                                   |
every replica's dispatcher LISTENs, then  <------------------------+
  SELECT * FROM events WHERE seq > $last ORDER BY seq LIMIT 1000
  routes each event by stream to the sockets connected locally (bounded queues)
```

- **Ordering guarantee.** Only the sequencer writes to `events`, one batch at a time, so `seq` is strictly increasing in commit order. A client that has processed `seq = N` has seen every event up to N that it is entitled to.
- **Causal order within a stream holds by construction.** Writers take the stream's row lock first (the per-conversation `seq` update does this) and insert the outbox row last. So within a conversation, outbox order matches commit order.
- **Streams:**
  - `user:{id}`: personal notifications, membership changes, cross-device read-state sync, `session.revoked`.
  - `conv:{id}`: a conversation.
  - `group:{id}`: posts and comments.
  - `org`: announcements and directory changes.

  Each connection subscribes to its user's streams. Membership changes are also published to the affected user's personal stream, so a user who is removed still receives the removal.
- **Retention.** `events` keeps 7 days by default (configurable). A cursor older than the oldest retained event, or more than about 5,000 events behind, gets `resync_required`, and the client refetches its state over REST. Zulip's server-side event queues follow the same principle: keep a short window and fall back to a full reload.
- **Payloads.** Chat events are "fat": they carry the message, so it renders instantly. Other events are "thin" (type plus IDs), and the client refetches over REST. Keep events under 16 KiB.
- **Alternative considered:** store `pg_current_xact_id()` on each event and read only below `pg_snapshot_xmin(pg_current_snapshot())`. It works, but the resume tokens become harder for clients to reason about. The sequencer is about 150 lines and easier to test.

### 4.3 Client protocol (JSON text frames)

- **Downstream frames:**
  - `hello {cursor, serverTime}`
  - `event {seq, stream, type, data}`
  - `resync_required`
  - `typing {conv, user}`
  - `presence {user, state}`
- **Upstream frames:** `typing {conv}` (throttled client-side to one every 3 s), `presence {state: active|idle}`, and an optional `ack {seq}`.
- Writes never go over the socket (section 3.2). The client stores its cursor per device. The same replay is available over HTTP at `GET /api/v1/events?cursor=&wait=25`. This serves mobile catch-up after a push wake-up, and acts as a long-poll fallback for corporate proxies that break WebSockets.

### 4.4 Fan-out across replicas

| Option | Advantages | Drawbacks | Verdict |
|---|---|---|---|
| **Postgres LISTEN/NOTIFY + events table** | No new infrastructure. Delivered after commit, in commit order. Payload up to 8000 bytes; queue about 8 GB; if the queue fills, NOTIFY fails at commit ([NOTIFY docs](https://www.postgresql.org/docs/current/sql-notify.html)). | **Committing a transaction that issued NOTIFY takes a cluster-wide lock that is held through the WAL flush, so such commits run one at a time.** That is still true in 19: a patch to relax it is in the PG 20 CommitFest and not committed ([pgsql-hackers thread](https://www.postgresql.org/message-id/flat/4B741003-AB93-4252-8F36-65D5AE06768F@nettrash.me)). Recall.ai saw outages from NOTIFY under heavy write concurrency ([recall.ai](https://www.recall.ai/blog/postgres-listen-notify-does-not-scale)). Version 19 only improved the wake-ups (only listening backends are woken; [notes](https://www.postgresql.org/docs/19/release-19.html)). LISTEN also needs a session connection that bypasses PgBouncer. | **Start here**, with NOTIFY issued only by the sequencer: at most about 20 per second, never in user write transactions. |
| NATS 2.15.4 + async-nats 0.53.0 | Small single binary. Subject routing (`conv.123`). JetStream adds durable replay and a KV store for presence. Clusters easily. | Another service to run and secure; JetStream state needs backups. | **Upgrade path** at 3 or more replicas, high ephemeral traffic, or multi-site. |
| Redis/Valkey 9.2.2 pub/sub or streams (`redis` crate 1.8.6; 2.0 in RC) | Familiar; also covers caching and shared rate limits. | Pub/sub is fire-and-forget; another stateful service. | Only if a cache becomes necessary anyway. |

Put an `EventBus` trait in front of fan-out, with `PgBus` and later `NatsBus` implementations. With a single replica, all of this stays in-process; NOTIFY is harmless.

### 4.5 Presence, typing indicators, read and delivery receipts

- **Typing** is ephemeral: never stored, expired by the client after about 5 s. With one replica it is purely in memory. With several, it travels over the bus on a separate `ephemeral` channel, throttled per user per conversation; NATS is the better carrier at scale.
- **Presence:**
  - A user is "online" while they have at least one socket, and "away" after 5-10 minutes of reported inactivity.
  - A coarse `last_seen_at` is written at most every 5 minutes.
  - Across replicas, each node publishes a snapshot of its online user IDs every 15 s (into an UNLOGGED table, or NATS KV later), and the cluster view is the union of fresh snapshots.
- **Read receipts** are durable: `conversation_members.last_read_seq`, updated with debouncing. The `read.updated` event goes to the reader's own stream (badge sync across devices). It goes to the conversation only for DMs and small groups; large channels show counts, not names.
- **Delivery receipts** derive from client `ack {seq}`. They are optional, and also drive push suppression: if the event was delivered to a foreground device, no push is sent.
- **Workplace common sense:** presence and read receipts can be sensitive under EU works-council and GDPR norms. Make both switchable at the org level.

### 4.6 Authenticating the socket

1. The client calls `POST /api/v1/realtime/ticket`. This is a normal authenticated request, so it is CSRF-protected, and it returns a single-use ticket that expires after 30 s.
2. The client connects to `wss://.../api/v1/realtime?ticket=...`.

This works the same on web, iOS and Android. Short expiry plus single use limits the risk of tickets appearing in proxy logs. On top of this, still check `Origin` and the session's validity during the handshake. When a session is revoked, the server closes that session's sockets.

### 4.7 Backpressure and limits

- Each connection has a bounded queue (about 512 events or 1 MiB). When it overflows, the server closes the socket with a 4000-range "lagging" code. The client reconnects and resumes from its cursor. Nothing is lost and memory stays bounded.
- Cap sockets per user (for example 10) and in total (configurable); limit handshakes per IP; limit upstream frames per connection (for example 10/s).
- Reconnect with exponential backoff plus 0-5 s of random jitter. That way, a deploy does not cause 1,500 simultaneous reconnects; resuming is cheap in any case.

### 4.8 Connection count and memory

- Plan for 2,000-3,000 sockets at peak (1,500 users, some with both a phone and a browser tab).
- With tuned buffers, the socket itself costs about 6-10 KB. Add the per-connection queue, subscription set and task, and budget about 20-40 KB per connection: about 60-120 MB in total. With default buffers it would be about 137 KB each, roughly 300-400 MB.
- Raise the container's file-descriptor limit (`ulimits: nofile: 65536`).
- A company-wide event costs about 1,500 queue pushes plus socket writes, a few milliseconds of CPU. Serialize once and share the `Utf8Bytes`.

### 4.9 Mobile

iOS and Android suspend sockets in the background. Rely on push notifications, then catch up through `GET /events?cursor=` when the app returns to the foreground or wakes from a push.

---

## 5. Background jobs

| Option | Version | Enqueue in the caller's transaction | Cron | Notes |
|---|---|---|---|---|
| **In-house queue (`FOR UPDATE SKIP LOCKED`)** | n/a | Yes: insert in the same SQLx transaction | `cron` 0.18.0 + dedupe keys | Roughly 400-600 lines. Full control, no third-party schema. |
| apalis + apalis-postgres | 1.5.0 / 1.3.0 | **(unverified)** | apalis-cron | Tower middleware, retries, timeouts, apalis-board UI, workflows. Depends on sqlx ^0.9. Since 1.0 its objects live in an `apalis` schema ([docs](https://docs.rs/crate/apalis-postgres/latest)). |
| graphile_worker (Rust port) | 0.15.0 | The Node version has a SQL `add_job()` function, and the Rust port claims to be "mostly compatible" **(unverified)** | Built in | SKIP LOCKED, LISTEN/NOTIFY wake-ups, job keys, admin UI; sqlx ^0.9 ([docs](https://docs.rs/crate/graphile_worker/latest)) |
| pgmq | 0.33.7 | Through the extension | No | Needs a Postgres extension; provides queue semantics only. |

**Recommendation: in-house queue for v1, behind a `JobQueue` trait.** Enqueueing in the caller's transaction is the property that matters: "post created" and "notify the group" must commit or fail together. Switch to apalis if we later want workflows or a UI.

```sql
-- claim up to $3 ready jobs on queue $2 for worker $1 (lease expires, so crashed workers self-heal)
UPDATE jobs SET locked_by = $1, locked_until = now() + interval '5 minutes', attempts = attempts + 1
WHERE id IN (SELECT id FROM jobs
             WHERE queue = $2 AND run_at <= now() AND (locked_until IS NULL OR locked_until < now())
             ORDER BY priority DESC, run_at LIMIT $3
             FOR UPDATE SKIP LOCKED)
RETURNING id, kind, payload, attempts;
```

- **Job definition:** a `JobKind` enum serialized to jsonb, with typed handlers.
- **Retries:** on failure, `run_at = now() + backoff(attempts)` (exponential with jitter). After `max_attempts` the job moves to `dead` and the admin UI shows it.
- **Queues:** separate queues with their own concurrency: `realtime` (fast), `notify`, `media` (concurrency 1-2 on the NAS), `maintenance`.
- **Wake-ups:** poll every 250-1000 ms, plus an in-process poke from local enqueues. Avoid NOTIFY on the hot path (section 4.4).
- **Scheduled work:** cron expressions are defined in code. On each tick, every replica tries to insert the job with `dedupe_key = "{schedule}:{slot}"`, and a unique constraint makes duplicates impossible, so no leader election is needed. Examples:
  - digests: an hourly job selects users whose local time matches their chosen digest hour;
  - retention and purge jobs, and cleanup of sessions and idempotency keys;
  - pruning the events table;
  - expiring invites;
  - rolling up analytics.
- **Scheduled posts:** the post is stored with `publish_at`, and a `publish_post` job runs at that time with `dedupe_key = post id`. Rescheduling updates `run_at`.
- **Other job types:** notification fan-out, sending push and email, media processing, link previews, virus scans, GDPR exports, SCIM-triggered session revocation.

---

## 6. Search

| Option | Advantages | Drawbacks |
|---|---|---|
| **Postgres FTS + pg_trgm + unaccent** | Consistent with the data in the same transaction. Permission filtering is a SQL join against the same tables, so no ACL copy to keep in sync. No extra service, one backup. `websearch_to_tsquery` for friendly syntax, `:*` prefix matching for typeahead, trigram similarity for names and typos. | Weaker relevance than BM25 engines (`ts_rank` has no corpus statistics). Typo tolerance only through trigrams. Stemming requires knowing each document's language. Ranking very common terms over millions of rows gets slow, so sort message search by recency. |
| Tantivy 0.27.0 (embedded) | BM25, fast, rich tokenizers, in-process | The index lives in local files, which conflicts with multiple replicas. Needs an indexing pipeline and copies of ACLs into documents, plus its own backup and rebuild story. |
| Meilisearch v1.60.2 ([release](https://api.github.com/repos/meilisearch/meilisearch/releases/latest)) + meilisearch-sdk 0.33.2 | Excellent typo tolerance and multilingual tokenization; filters and tenant tokens | Another stateful service, eventually consistent, and the ACL copy must be re-indexed whenever visibility changes. Licensed MIT, with BUSL-1.1 for Enterprise Edition parts ([LICENSE](https://github.com/meilisearch/meilisearch/blob/main/LICENSE)). |

**Recommendation: Postgres FTS for v1, and probably up to 10k users.** Put it behind a `SearchBackend` trait. The indexing feed can come from the event log, so Meilisearch, Tantivy or ParadeDB can be added later without changes to the domain code.

- **Unified index table:** `search_docs(doc_type, doc_id, scope_type, scope_id, visibility, author_id, created_at, title, tsv)`, kept in sync by the same transaction that changes the content.
  - Index `tsv` with GIN, plus a `btree_gin` composite index on `(scope_id, tsv)`.
  - Typical query: `tsv @@ websearch_to_tsquery('beacon_simple', $q) AND (scope_id = ANY($visible_scopes) OR visibility = 'public')`. The `visible_scopes` helper is the same one used for feeds and event replay (section 9).
- **People and groups:** GIN trigram indexes on name, title and email for fuzzy typeahead.
- **Multiple languages:** the default configuration is `beacon_simple` (the `simple` parser plus `unaccent`). It does no stemming, so it works for any language, and prefix matching makes up for the lack of stemming. Optionally keep a second tsvector in the organization's main language (for example `italian` or `english`) and combine the two with weights. CJK languages need a dedicated tokenizer: that is a valid trigger to move to Meilisearch.
- **Files:** index filenames now. Text extraction from PDF and Office files (a Tika-style sidecar) comes later.
- **On upgrade to 19:** reindex the FTS and trigram indexes (section 2.2).

---

## 7. Media

### 7.1 Storage

- **Abstraction:** `object_store` 0.14.3 (from the Apache Arrow project). It covers the local filesystem, S3, GCS, Azure and in-memory (for tests), with multipart uploads, range reads, conditional puts and a `signer` for presigned URLs ([docs](https://docs.rs/object_store/0.14.3/object_store/)). It compiles faster than `aws-sdk-s3` (1.168.0); `opendal` 0.60.0 is an alternative.
- **On the NAS:** a local directory mounted at `/data/media`, ideally on the HDD array. Postgres belongs on SSD.
- **S3-compatible later:** AWS S3, Cloudflare R2, Backblaze B2, or self-hosted Garage, SeaweedFS or RustFS. **Do not plan on MinIO:** the community edition stopped shipping binaries in October 2025, went into maintenance mode in December 2025, and its repository was archived in April 2026 ([TuxCare timeline](https://tuxcare.com/blog/minio-end-of-life/)).
- **Keys and metadata:** objects are keyed `files/{uuidv7}/{variant}`. Postgres holds the metadata: owner, MIME type detected from the bytes, size, sha256, status (`uploading` / `scanning` / `processing` / `ready` / `quarantined`), dimensions, duration and placeholder hash.

### 7.2 Serving files and signed URLs

- Every file access starts with an authorization check.
- **Local storage:** the app issues short-lived HMAC-signed URLs (`/files/{id}/content/{variant}?exp=&sig=`, valid for about an hour) and streams the file with range support. This lets `<img>` tags and React Native image caches load media without auth headers.
- **S3 storage:** return a 302 redirect to a presigned GET URL.
- **Caching:** variants never change, so serve them with `Cache-Control: private, max-age=31536000, immutable`.
- **Stored-XSS defence:**
  - Send non-image files with `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`.
  - Never render uploaded HTML or SVG inline: rasterize SVG or force download.
  - Serve user content with a sandboxing CSP, and ideally from a separate hostname (for example `files.beacon.example`).

### 7.3 Uploads

- **v1, direct upload:** a streaming `POST /api/v1/uploads` writes to a temporary file while hashing, and enforces a per-type size cap (configurable defaults: images 50 MB, files 250 MB, video 2 GB). The type is detected from magic bytes with `infer` 0.22.0, never from the client's claim, and checked against an allowlist.
- **Resumable uploads for large files** (video, poor mobile networks): implement the core tus 1.0 protocol in-house (creation, offset via HEAD, PATCH with `Upload-Offset`, expiration, termination). The standard tus-js-client then works on web and React Native.
  - Existing Rust crates are immature: `fileloft-axum` 0.3.0 has about 2k downloads, `tus-axum` 0.1.0 about 1k.
  - The mature fallback is the Go server tusd v2.10.4 (2026-11-26) as a sidecar ([release](https://api.github.com/repos/tus/tusd/releases/latest)).
  - On S3 storage, presigned multipart uploads are the alternative.

### 7.4 Images

| Option | Components | Notes |
|---|---|---|
| **A. Pure Rust, in-process (v1)** | image 0.25.10 (decodes JPEG, PNG, GIF and WebP), fast_image_resize 6.2.0 (SIMD), `webp` 0.3.1 (libwebp, for **lossy** WebP), kamadak-exif 0.6.2 (orientation), img-parts 0.4.2 (lossless metadata stripping), thumbhash 0.1.0 or blurhash 0.2.3 (placeholders) | The image crate encodes WebP **losslessly only**, and decoding AVIF needs the `avif-native` feature, which pulls in the dav1d C library ([codecs table](https://docs.rs/image/0.25.10/image/codecs/index.html)). Memory-safe decoding of untrusted input; small image. Set `image::Limits` (maximum pixels and allocation) against decompression bombs. |
| **B. libvips v8.19.0 (2026-11-30) as a separate process** | `vips`/`vipsthumbnail` command-line tools | Handles HEIC, AVIF and JPEG XL; auto-rotates; strips metadata; streams with low memory; fast ([release](https://api.github.com/repos/libvips/libvips/releases/latest)). The Rust bindings (`libvips` 2.3.0) have caveats: only one `VipsApp` per process, and images are not thread-safe ([docs](https://docs.rs/crate/libvips/latest)). Running the CLI as a separate process contains crashes in the C decoders (remember libwebp's CVE-2023-4863). Run it under timeouts and rlimits. |

**Recommendation:** use A for v1, producing WebP variants at 160, 480, 1080 and 2048 px on the long edge (quality about 80; every current browser and OS supports WebP) plus a thumbhash. Ask the mobile apps to convert HEIC to JPEG before uploading. Add B as an "extended formats" worker for HEIC, AVIF and very large images. AVIF output is optional and later: encoding is CPU-heavy on an N100.

**EXIF and GPS:**
- Variants are re-encoded from pixels, so no metadata carries over. Apply the EXIF orientation *before* resizing.
- Originals: strip EXIF, XMP and IPTC losslessly with img-parts for JPEG, PNG and WebP, but keep or re-apply the orientation; otherwise photos appear rotated.
- Store originals privately. Other users see the 2048 px variant; "download original" gets the stripped file.

### 7.5 Video

- Use `ffprobe` and `ffmpeg` from the image, either through `ffmpeg-sidecar` 2.7.1 or plain `tokio::process`.
- **v1:** probe duration, dimensions and codec; extract a poster frame; serve the original with HTTP range requests (no transcoding).
- **Later:** transcode to H.264/AAC MP4 with faststart, because iPhones record HEVC by default, which plays badly on some desktops. The N100 supports Intel Quick Sync ([Intel ARK](https://www.intel.com/content/www/us/en/products/sku/231803/intel-processor-n100-6m-cache-up-to-3-40-ghz/specifications.html)), reachable via VAAPI by passing `/dev/dri` into the container. The exact codec support needs testing **(unverified)**. Run one transcode at a time.

### 7.6 Antivirus scanning (optional)

- Run the `clamav/clamav` container. clamd needs **at least 3 GiB of RAM, 4 GiB preferred**: loading signatures takes more than 1.2 GiB, and daily reloads briefly exceed 2.4 GiB ([ClamAV Docker docs](https://docs.clamav.net/manual/Installing/Docker.html)).
- Keep it **off by default on an 8 GB NAS**.
- When enabled, files stay in `scanning` until clamd (TCP port 3310, `clamav-client` 2.3.0) reports them clean. Infected files are quarantined, the uploader is notified, and the event is audited.

### 7.7 Link previews, with SSRF protection

The preview job fetches URLs with reqwest 0.13.6, whose default TLS stack is rustls ([docs](https://docs.rs/crate/reqwest/0.13.6)), under these rules:
- Only `http` and `https`, on ports 80 and 443.
- Resolve DNS ourselves and reject private, loopback, link-local, CGNAT, ULA, multicast and cloud-metadata addresses, including IPv4-mapped IPv6.
- Pin the vetted IP address for the actual connection.
- Re-check every redirect hop, with at most 3 redirects.
- Ignore proxy environment variables.
- Timeouts: 3 s to connect, 8 s in total. Stream the body and stop at about 1 MB. Accept only `text/html`.
- Parse OpenGraph, Twitter cards and oEmbed with scraper 0.29.0.
- **Download preview images through the same guarded client and re-encode them**; never hotlink, which would leak viewers' IP addresses to third parties.
- Cache by URL hash with a TTL, and rate-limit per domain.
- Admins can allowlist intranet hosts, which deliberately re-enables private IPs for those names; this is a common enterprise need.

For the resolver, there is `reqwest-ssrf-guard` 0.3.0, which filters DNS results, redirects and IP literals ([docs](https://docs.rs/crate/reqwest-ssrf-guard/latest)). It is young and has a single maintainer, so either review it carefully or write our own resolver (about 150 lines, using `ipnet` 2.12.3).

---

## 8. Authentication

### 8.1 Passwords

- Use `argon2` 0.6.0 (RustCrypto; `password-hash` 0.6.1) with argon2id at OWASP's baseline of **m=19 MiB, t=2, p=1** ([OWASP cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)). Store hashes as PHC strings so parameters can be raised later and old hashes rehashed at login.
- Hash inside `spawn_blocking`, and limit concurrent hashes with a semaphore (2 on an N100) so login floods cannot exhaust CPU or RAM.
- Optionally add a pepper via HMAC, with the secret kept outside the database.

### 8.2 Sessions: opaque tokens, not JWT

- **Recommendation: opaque, random 256-bit session tokens.** The database stores only `sha256(token)`, in a `sessions` table with:
  - `user_id`, `created_at`, `last_seen_at`
  - `idle_expires_at` and `absolute_expires_at`
  - device name and platform, IP address
  - `mfa_level`, `revoked_at`
- **Web:** cookie `__Host-beacon_session` with `Secure; HttpOnly; SameSite=Lax; Path=/`.
- **Mobile:** an `Authorization: Bearer` token, stored in the Keychain or Keystore (for example via expo-secure-store).
- **Expiry:** sliding idle expiry plus an absolute maximum, both admin-configurable. Defaults: web 14 days idle / 90 days absolute; mobile 30 days idle / 180 days absolute.
- **Rotation:** reissue the token at login, MFA step-up or privilege change (prevents session fixation). No refresh-token dance is needed.
- **Caching:** cache session lookups in-process with moka 0.12.16 for 30-60 s. A `session.revoked` event evicts the entry on every replica.
- **Why not JWT:**
  1. Enterprise deprovisioning (SCIM deactivation, admin "sign out everywhere") must take effect immediately, and JWTs cannot be revoked without a denylist that brings back the database lookup.
  2. There is only one backend, and the lookup is cheap.
  3. JWTs add key management and size.

  Beacon uses JWTs only where an external protocol requires them: verifying OIDC ID tokens, and APNs provider tokens. `tower-sessions` 0.15 and `axum-login` 0.19 exist, but a session table tailored to device lists, revocation and SCIM fits enterprise needs better.

### 8.3 Single sign-on with OIDC

- Use `openidconnect` 4.1.1 (with `oauth2` 5.1.0): Authorization Code flow, discovery, ID-token verification (RSA, ECDSA P-256/P-384, EdDSA), userinfo, RP-initiated logout. MSRV 1.88 ([docs](https://docs.rs/crate/openidconnect/4.1.1)).
- Always use PKCE, state and nonce. The docs page does not discuss PKCE or nonce explicitly, but the library has long supported both **(re-check when implementing)**.
- **Beacon is the confidential client.** Mobile apps start SSO in the system browser (`ASWebAuthenticationSession` on iOS, Custom Tabs on Android, for example via expo-web-browser) by opening `/api/v1/auth/oidc/{provider}/start`. The backend finishes the flow and redirects to an app deep link carrying a one-time code, which the app exchanges for a session token.
- **Provider notes (from experience, re-check per provider):**
  - Entra ID: use the tenant-specific v2.0 issuer, and key users on `tid` + `oid`.
  - Google Workspace: enforce the `hd` claim and `email_verified`.
  - Okta: org or custom authorization server; optional groups claim.
- **Account linking:** link accounts by `(issuer, subject)`. Link by email only for domains an admin has verified.

### 8.4 CSRF

- **Cookies:** `SameSite=Lax`, plus tower-http 0.7's `CsrfLayer`. It checks `Sec-Fetch-Site` and `Origin`, needs no tokens, lets GET/HEAD/OPTIONS through, and allows requests that carry neither header (such as mobile clients) ([docs](https://docs.rs/tower-http/0.7.1/tower_http/csrf/index.html)).
- Also require `Content-Type: application/json` on mutations.
- Requests authenticated with a bearer token are not exposed to CSRF.
- The reverse proxy must forward `Host` and `Origin` unchanged.

### 8.5 SAML

`samael` 0.1.0 is now pure Rust (no xmlsec or libxml2) and supports both service-provider and identity-provider roles. But it has a single maintainer, the caller must store assertion IDs to stop replays, and migrating from 0.0.x requires changes ([docs](https://docs.rs/crate/samael/latest)). XML signature handling has a long history of wrapping attacks.

**Defer SAML**: Entra ID, Google Workspace and Okta all speak OIDC. If a customer truly needs SAML, either put an identity broker in front (Keycloak, Authentik, Zitadel or Dex speaking SAML upstream and OIDC to Beacon), or add samael behind a feature flag with conformance tests.

### 8.6 SCIM 2.0 provisioning

- `scim_v2` 1.1.0 provides types and parsers (RFC 7643/7644): User, Group, EnterpriseUser, ListResponse, PatchOp, a filter parser that produces an AST, and a PATCH path parser. It performs **no I/O**, it is not a server framework, and it has a single maintainer; MSRV 1.86 ([docs](https://docs.rs/crate/scim_v2/latest)). `scim-server` 0.5.3 is far less used.
- Hand-roll the endpoints:
  - `/scim/v2/ServiceProviderConfig`, `/ResourceTypes`, `/Schemas`
  - `/Users`: list with the `userName eq` and `externalId eq` filters, create, get, replace, `PATCH active=false`, delete
  - `/Groups`: same operations, plus PATCH to add and remove members
- Authentication: one bearer token per identity-provider connection, stored hashed.
- **Deactivating a user must revoke their sessions and close their sockets immediately.**
- Test against the conformance validators published by Entra and Okta; each has quirks.

### 8.7 MFA, passkeys, invites, lockout

- **TOTP:** totp-rs 6.0.0, configured as SHA-1, 6 digits, 30 s, which is what authenticator apps expect. Allow ±1 step of clock skew, and store the last step used to block replays. Generate 10 one-time recovery codes, stored hashed. Admins can require MFA per role (always for admins), and sensitive admin actions require re-authentication within the last 10 minutes.
- **Passkeys:** webauthn-rs 0.6.3. Since 0.6 it uses RustCrypto instead of OpenSSL, and it has passed a SUSE security audit ([docs](https://docs.rs/crate/webauthn-rs/latest)). Usable both for passwordless login and as a second factor.
  - Native apps need `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json` served from the Beacon origin.
  - The library discourages resident keys. Before promising usernameless login with autofill (conditional UI), confirm what it supports **(unverified)**.
- **Invites:** a random 128-bit token stored hashed, with expiry, maximum uses, pre-assigned role and groups, and the ability to revoke. Admins can also allow self-signup for verified email domains.
- **Lockout:** avoid hard lockouts, which attackers can use to lock out real users. Instead:
  - apply progressive delays per account and per IP;
  - notify the user of suspicious sign-ins;
  - let admins lock accounts manually.
- **Rate limiting:** tower_governor 0.8.0 (governor 0.10.4, GCRA algorithm). Starting limits:

  | Endpoint | Limit |
  |---|---|
  | Login | 5/min per account+IP, 20/min per IP |
  | Password reset | 3/hour per account |
  | Invite redemption | 10/min per IP |
  | Writes | about 30/s burst per user |
  | Uploads | 20/min per user |

  Limits are kept per replica, which is acceptable. Get the client IP with axum-client-ip 1.3.1, configured to trust only the proxy's header. Getting this wrong either puts every user in one bucket or lets clients spoof their IP.

  *Note (v0.0.2):* Beacon ships its own in-memory limiter instead; the limits in force are under "Rate limits" in `docs/plans/2026-12-30-v0.0.2-accounts.md`.

---

## 9. Authorization

### 9.1 Roles

| Role | Scope | Can |
|---|---|---|
| Owner (at least 2) | Org | Everything, including transferring ownership; break-glass |
| Admin | Org | All admin areas except ownership |
| People Admin | Org | Invite, deactivate, edit profiles, assign roles below Admin, view sign-in activity |
| Security Admin | Org | SSO/SCIM, MFA policy, session revocation, API tokens, read the audit log |
| Comms Admin | Org | Company-wide and must-read (acknowledgement) posts, scheduled announcements, banners |
| Content Moderator | Org | Work the report queue, hide or remove reported content, restrict posting |
| Compliance Officer | Org | Exports and eDiscovery, legal holds, retention policies. **Access to private content requires an explicit justification, is audited, and can require approval from a second admin.** |
| Member | Org | Normal use |
| Guest | Limited | Only the groups and chats they are invited to; cannot browse the directory |
| Bot / integration | Scoped | API token with explicit scopes |
| Group Admin / Group Moderator / Member | Group | Manage settings and members / moderate posts / take part |

Common sense for company communications: **moderators do not automatically see secret groups or DMs.** A report includes a snapshot of the reported content, so moderation never needs blanket access. *(2027-01-02, Peacock: Beacon has no organisation moderator role; the organisation's owners and admins now read every group, secret ones included, by the owner's decision. DMs stay private.)*

### 9.2 Resource model and enforcement

- **Group visibility:**
  - `public`: anyone in the org can read.
  - `closed`: discoverable, but only members read the content.
  - `secret`: invisible to non-members; return 404. *(2027-01-02, Peacock: except the organisation's owners and admins, who read every group, secret ones included, by the owner's decision; see `docs/plans/2027-01-02-peacock-admins-see-secret-groups.md`.)*
- Posts inherit their group's visibility, comments inherit the post's, and conversations are visible to members only.
- **Enforce in the service layer, with queries scoped by construction.**
  - Each request loads an `Actor`: user ID, roles and a permission bitset, cached briefly.
  - Pure policy functions in `beacon-core` decide each case, for example `can(&actor, Action::ReadPost, &post_attrs) -> Decision`.
  - One SQL helper, `visible_scopes(actor)`, returns the groups and conversations an actor can see. Feeds, search, event replay and file access all reuse it.
  - Permissions are a Rust enum, and roles map to permission sets. Custom roles can be stored in the database later.
  - An exhaustive, table-driven authorization test matrix, plus property tests (section 12), guards it all.
- **Postgres row-level security: not in v1.** It would need `SET LOCAL beacon.user_id` in every transaction and a bypass role for jobs. Subqueries in policies cost performance and can race with concurrent updates under READ COMMITTED. Table owners bypass RLS unless it is forced, and foreign-key and unique checks ignore it ([RLS docs](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)). Revisit it as defense in depth on `messages` and `posts` once the model settles. The two-role setup in section 2.7 already prepares for it.
- **Policy engines** (cedar-policy 4.16.0, casbin 3.0.0) are not needed at this scale. Hand-written policy functions are easier to test and to read.

### 9.3 Audit log

- An append-only `audit_events` table, written **in the same transaction** as the admin action, so no admin change can happen without its audit row. Columns:
  - `at`, `actor_id`, `ip`, `user_agent`, `request_id`
  - `action`, `target_type`, `target_id`
  - `before` and `after` (jsonb, with secrets redacted)
- `beacon_app` may only INSERT and SELECT on this table. A hash chain over rows is optional, for tamper evidence.
- It also covers sign-ins, MFA changes, failed sign-ins, session revocations, SCIM changes and every access to private content by a Compliance Officer.
- Keep it for at least one year (configurable), exportable as CSV or JSON.

---

## 10. Notifications

**Pipeline:**
1. A domain event enqueues a notification job.
2. The job resolves recipients.
3. It applies each recipient's preferences: muted items, per-group settings, quiet hours, and presence (no push if the user is active in the foreground).
4. It delivers to the right channels: in-app (a `notifications` row plus a realtime event), push, web push and email.
5. Email covers mentions that stay unread for N minutes, plus daily or weekly digests.

| Channel | Choice | Notes |
|---|---|---|
| Email | lettre 0.11.27 (async SMTP over STARTTLS or implicit TLS, pooled), with templates in MJML via mrml 7.0.0 and minijinja 3.1.0 | Rendered at runtime, so self-hosters can rebrand templates. Always include a plain-text part. Send through the company's SMTP relay or a transactional email provider. |
| APNs (iOS) | **Call it directly** over HTTP/2 with reqwest 0.13.6, plus jsonwebtoken 12.0.0 for ES256 provider tokens | Token-based auth with a `.p8` key; the JWT header carries `kid`, the claims carry `iss` (Team ID) and `iat`. Refresh the token no more often than every 20 min and at least every 60 min; refreshing too often returns 429 `TooManyProviderTokenUpdates` ([Apple docs](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns); the page is JavaScript-rendered, so these values come from Apple's widely published guidance **(unverified)**). The `a2` crate (0.10.0) is an alternative but stale: last release 2024-05, bundles rustls 0.22, repo last pushed 2026-01 ([repo](https://github.com/reown-com/a2)). |
| FCM (Android) | reqwest + gcp_auth 0.13.1 (or yup-oauth2 12.1.2) | HTTP v1 API: `POST https://fcm.googleapis.com/v1/projects/{id}/messages:send`, using an OAuth2 token from a service account with scope `https://www.googleapis.com/auth/firebase.messaging` ([Firebase docs](https://firebase.google.com/docs/cloud-messaging/send/v1-api)). |
| Web push | web-push-native 0.6.0 + reqwest | Pure RustCrypto implementation of the RFC 8030 components and VAPID; it builds the request and we send it. `web-push` 0.11.0 defaults to isahc and needs OpenSSL at build time ([docs](https://docs.rs/crate/web-push/0.11.0)). Generate the VAPID keys at install. iOS supports web push only for web apps added to the Home Screen. |

- **Token hygiene:** delete device tokens when APNs reports `Unregistered`/`BadDeviceToken` or FCM reports `UNREGISTERED`. Reuse one HTTP/2 client per provider.
- **Privacy:** an admin setting chooses between full previews and generic text ("New message from Alice").
- **With Expo:** call `getDevicePushTokenAsync` to get native tokens, so payloads go straight to Apple and Google instead of through Expo's push service.
- **The distribution model decides the push architecture.** Push credentials must match the app binary. If each organization builds its own app with its own Apple and Firebase accounts, the server sends directly, as above. If Beacon instead ships **one** store app used by many self-hosted servers, those servers need a central push relay held by the publisher. Mattermost runs this model: customers who build custom apps must host their own push proxy ([docs](https://docs.mattermost.com/deployment-guide/mobile/host-your-own-push-proxy-service)). Open question in section 16.

---

## 11. Observability and operations

- **Logs and traces:**
  - tracing 0.1.45 and tracing-subscriber 0.3.24: JSON output in production, pretty output in development, `EnvFilter` with a `RUST_LOG`-style setting.
  - Every log line carries `request_id`, and once known, `user_id` and the route template.
  - Never log message bodies, tokens or email addresses at info level.
- **OpenTelemetry (optional):** opentelemetry, opentelemetry_sdk and opentelemetry-otlp 0.33.1, with tracing-opentelemetry 0.34.0, which depends on opentelemetry 0.33 ([Cargo.toml](https://docs.rs/crate/tracing-opentelemetry/0.34.0/source/Cargo.toml.orig)). Put it behind a cargo feature and a config flag that exports OTLP to Grafana Alloy, Tempo, Jaeger or SigNoz. These crates are still 0.x, so upgrade them together.
- **Metrics:** metrics 0.25.1 with metrics-exporter-prometheus 0.19.0 (which requires metrics ^0.25). Disable its default `http-listener` and `push-gateway` features and render `/metrics` from our own internal router.
  - HTTP request rate, errors and latency per route.
  - WebSocket connections, queue overflows, and event-delivery lag (`now - event.created_at`).
  - Sequencer batch size and lag.
  - Job queue depth, age of the oldest job, failures.
  - Pool in-use and wait time.
  - Push and email outcomes.
  - Media processing time.
- **Health endpoints:**
  - `/livez`: the process is alive; checks no dependencies.
  - `/readyz`: the database is reachable, migrations are applied, and the server is not draining.

  Docker's `HEALTHCHECK` uses `/readyz`.
- **Configuration:** figment 0.11.0 (released 2026-12-27), layered as:
  1. built-in defaults;
  2. optional `beacon.toml`;
  3. `BEACON_*` environment variables (nested with `__`);
  4. `*_FILE` variants for Docker secrets, via `figment_file_provider_adapter`.

  Validate fully at startup and log the effective config with secrets redacted (wrap secrets with secrecy 0.10.3). `config` 0.15.27 is the alternative.
- **Graceful shutdown:** on SIGTERM:
  1. `/readyz` starts returning 503;
  2. stop accepting connections and drain HTTP requests;
  3. send close 1001 on every socket (section 1.3);
  4. workers finish their current job or let its lease expire;
  5. exit.

  Set Compose `stop_grace_period: 30s`.
- **Backups:**
  - *Phase 1 (NAS):* a nightly `pg_dump -Fc` from a small backup container, keeping 7 daily, 4 weekly and 12 monthly dumps. Copy dumps and the media directory **off the NAS**, for example with restic or rclone to B2 or S3. Run a monthly automated restore test into a scratch container.
  - *Phase 2:* continuous WAL archiving for point-in-time recovery with pgBackRest (release 2.60.2, 2026-12-21; its notes do not yet mention PG 19 support) or WAL-G. Under PG 19, dumps must be taken with pg_dump 19 or later.
- **Retention jobs:**
  - Messages: per-org, group and DM policies ("delete after N days"), overridden by legal holds.
  - Soft-deleted content: purged after 30 days.
  - Housekeeping: events after 7 days, idempotency keys after 72 h, expired sessions and invites, notifications after 90 days.
  - Audit log: at least one year.
- **GDPR:**
  - *Export* (data subject access request): a job builds a ZIP of JSON plus files (profile, posts, comments, authored messages, reactions, uploads) and delivers it through an expiring signed link.
  - *Erasure:* deactivate the account and anonymize the profile ("Former member"). Whether authored content is deleted or kept is set by policy, since companies often retain work content on legitimate-interest grounds. Remove the user from the search index. Document how long backups retain the data.

---

## 12. Testing

| Layer | Tooling | Notes |
|---|---|---|
| Domain and unit | `cargo test` / cargo-nextest 0.9.155 | Policies, cursor encoding, idempotency fingerprints, sequencer batching logic |
| Database | `#[sqlx::test]` | Each test gets a fresh database with migrations and fixtures applied. Databases from failed tests are kept for debugging. Needs a `DATABASE_URL` with rights to create databases ([docs](https://docs.rs/sqlx/0.9.1/sqlx/attr.test.html)). |
| Self-contained integration | testcontainers 0.29.2 + testcontainers-modules 0.16.0 (`postgres` feature) | Start one `postgres:18` container per test binary, then run `sqlx::test` against it, so tests need no local setup. |
| HTTP | axum-test 21.1.0 (requires axum 0.8.8 or later; `ws` feature for WebSockets), or `tower::ServiceExt::oneshot` | Cookie jar, JSON shape assertions |
| WebSocket end-to-end | A real port plus a tokio-tungstenite 0.30.0 client | Covers resume after a dropped socket, `resync_required`, overflow handling, and close 1001 on shutdown |
| Property tests | proptest 1.12.0 | Authorization invariants ("no non-member ever sees a secret group's post"; since Peacock, 2027-01-02: "…but the organisation's owners and admins"), cursor round-trips, sanitizer safety, the SCIM filter parser |
| Snapshot tests | insta 1.49.0 | The OpenAPI document, problem+json shapes, rendered emails |
| External HTTP mocks | wiremock 0.6.5 | APNs, FCM, OIDC identity providers, link-preview targets |
| Load tests | k6 (HTTP and WebSocket) | Check the section 14 estimates on the actual NAS before launch |

---

## 13. Project structure, errors and builds

```
beacon/
  Cargo.toml                 # [workspace]: shared dependency versions, lints, profiles
  rust-toolchain.toml        # 1.101
  crates/
    beacon-server/           # bin `beacon`: serve | worker | migrate | openapi | admin; config, wiring, shutdown
    beacon-http/             # axum routers, extractors, DTOs, utoipa docs, problem+json, SPA serving
    beacon-realtime/         # WS gateway, protocol types, connection registry, dispatcher, sequencer
    beacon-core/             # domain types, permissions and policies, service traits, errors (no I/O deps)
    beacon-app/              # use cases: posts, chat, groups, people, admin
    beacon-db/               # sqlx repositories, migrations/, .sqlx/
    beacon-auth/             # passwords, sessions, OIDC, TOTP, WebAuthn, SCIM
    beacon-jobs/             # queue, scheduler, handler registry
    beacon-media/            # storage, uploads (incl. tus), image/video pipeline, link previews
    beacon-notify/           # email, APNs, FCM, web push, preferences, digests
    beacon-search/           # Postgres FTS queries behind a SearchBackend trait
    beacon-test-utils/       # factories, fixtures, test-server helpers
  xtask/                     # OpenAPI export, sqlx prepare, TS client generation
```

- **One binary, several roles.** `beacon serve` runs HTTP, WebSockets and workers together: this is the default on the NAS. `beacon worker` runs workers only, for scaling later. One image covers every role.
- **Error handling:**
  - Library crates use thiserror 2.0.27 for typed errors (`DomainError`, `DbError`, `AuthError`).
  - anyhow 1.0.105 appears only at the edges: startup, CLI commands, and the top level of jobs.
  - `ApiError` maps domain errors to problem+json and never leaks internal details; the details are logged with the request ID instead.
- **Compile-time hygiene:**
  - Keep proc-macro-heavy code contained: utoipa derives only in `beacon-http`, SQLx macros only in `beacon-db`. `beacon-core` stays light, so edits recompile fewer crates.
  - Development profile: `debug = "line-tables-only"`, and `[profile.dev.package."*"] opt-level = 2` so argon2 and image processing are not painfully slow in debug builds.
  - LLD has been the default linker on x86_64 Linux since Rust 1.90 ([announcement](https://blog.rust-lang.org/2025/09/18/Rust-1.90.0/)), so CI and Docker link quickly.
  - Release profile: `lto = "thin"`, `codegen-units = 1` optional (benchmark it), `strip = true`.
  - Use one TLS stack: rustls, which is reqwest's default; no OpenSSL. Avoid `aws-sdk-s3` unless needed, because of its compile time.
- **Docker build:**
  - Use cargo-chef 0.1.79. `prepare` writes `recipe.json`, and `cook --release` builds the dependencies into a cached layer, after which the source is copied in and built. Use the same Rust version in every stage, and run `cook` and `build` from the same directory ([README](https://github.com/LukeMathWalker/cargo-chef)).
  - Add BuildKit cache mounts for the cargo registry.
  - Set `SQLX_OFFLINE=true`.
  - Runtime image: `debian:trixie-slim` with ca-certificates, ffmpeg, and later libvips-tools.
- **Building on the NAS vs in CI.** A cold release build of a workspace this size on a 4-core N100 will probably take tens of minutes **(estimate)**. It also competes with the running app for CPU and RAM, so cap the build at `CARGO_BUILD_JOBS=2`. cargo-chef caching brings warm rebuilds down to just the Beacon crates. The faster alternative is to build in GitHub Actions, push to GHCR and have the NAS pull. If the NAS keeps building from `main`, as requested, schedule builds off-peak.

---

## 14. Capacity estimate (3,000 users on an Intel N100)

**Hardware.** Intel N100: 4 cores / 4 threads, up to 3.4 GHz, 6 MB cache, 6 W TDP, officially up to 16 GB of RAM, Quick Sync supported ([Intel ARK](https://www.intel.com/content/www/us/en/products/sku/231803/intel-processor-n100-6m-cache-up-to-3-40-ghz/specifications.html)).

**Load assumptions (from the brief):**
- 1,500 concurrent users, so about 2,000-3,000 sockets;
- about 50 writes/s and about 500 reads/s at peak;
- org-wide posts are rare;
- media uploads arrive in bursts.

| Component | CPU at stated peak (estimate) | RAM (estimate) | Disk |
|---|---|---|---|
| Beacon app (HTTP, WebSockets, workers) | 0.2-0.5 core for reads, about 0.1 core for writes and fan-out. Media is the swing factor: decoding, resizing and encoding a 12 MP photo takes on the order of a second of CPU, so queue it with concurrency 1-2. | Base 50-100 MB, sockets 60-120 MB, caches 50-100 MB, plus 150-250 MB per concurrent media job. **Container limit 1-1.5 GB.** | Image about 150-250 MB |
| PostgreSQL | 0.5-1.5 cores, depending on feed and search query mix. Write commits are cheap on SSD. | `shared_buffers` 1-2 GB, about 25 backends at 5-15 MB each, `work_mem` spikes, plus OS page cache. **Allow 2.5-4 GB (16 GB NAS) or 1.5-2.5 GB (8 GB NAS).** | Chat-heavy organization: 3,000 users x 40 messages/workday is about 30M messages/year; at about 0.6-0.8 KB each including indexes and tsvector, **roughly 20 GB/year**, or 5-10 GB/year for lighter chat. Posts and comments under 1 GB/year. Events (7 days) 1-2 GB. WAL 1-4 GB. |
| Media storage | n/a | n/a | **0.3-2 TB/year**, mostly driven by video policy. Put it on the HDD array. |
| ClamAV (optional) | Low | 3-4 GiB | About 1 GB of signatures |
| Reverse proxy (Caddy/Traefik) | Low (AES-NI handles TLS) | 50-100 MB | n/a |

**Memory budgets:**
- **8 GB NAS:** Postgres about 2 GB, Beacon 1 GB, OS plus the NAS's own services about 2 GB, the rest for other containers. **No ClamAV.**
- **16 GB NAS:** Postgres 3-4 GB, Beacon 1.5 GB, ClamAV 4 GB optional.
- **Put Postgres on the SSD/NVMe volume.** HDD fsync latency of 5-10 ms would hurt p99 write latency.

**Starting Postgres settings** (16 GB NAS; 8 GB values in brackets). Per the docs, `shared_buffers` starts at about 25% of RAM, and going above 40% rarely helps ([runtime config](https://www.postgresql.org/docs/current/runtime-config-resource.html)); since this box is shared, the percentages apply to Postgres's slice.

```ini
shared_buffers = 2GB                # [1GB]
effective_cache_size = 6GB          # [3GB]
work_mem = 16MB                     # [8MB]   (default 4MB)
maintenance_work_mem = 512MB        # [256MB] (default 64MB)
max_connections = 100
random_page_cost = 1.1              # SSD; leave 4 on HDD
effective_io_concurrency = 64       # SSD (default 16)
max_wal_size = 4GB
checkpoint_timeout = 15min
jit = off                           # OLTP workload; already off by default in 19
shared_preload_libraries = 'pg_stat_statements'
idle_in_transaction_session_timeout = '60s'   # also keeps the NOTIFY queue and VACUUM healthy
```

**Compose essentials:**

```yaml
services:
  beacon:
    image: beacon:latest                    # built locally, or pulled from GHCR
    env_file: .env                          # BEACON_* settings; secrets via *_FILE
    volumes: ["beacon-data:/data"]          # media, temporary uploads, preview cache
    ulimits: { nofile: 65536 }
    stop_grace_period: 30s
    depends_on: { db: { condition: service_healthy } }
  db:
    image: postgres:18
    shm_size: 256mb                         # Docker's 64 MB /dev/shm default is too small
    volumes: ["pg-data:/var/lib/postgresql"]   # 18+ volume layout
    healthcheck: { test: ["CMD-SHELL", "pg_isready -U beacon"], interval: 5s }
volumes: { beacon-data: {}, pg-data: {} }
```

**When to scale out.**
- One app replica comfortably covers the stated load. Scale out when one of these applies:
  1. **Availability:** zero-downtime deploys need 2 replicas behind a load balancer. The NOTIFY-based fan-out already supports this.
  2. Sustained app CPU above about 60-70%, or p99 latency missing its target.
  3. More than about 10k sockets per node, or more than about 500 events/s: introduce NATS.
  4. Media processing hurting interactive latency: move `beacon worker` to its own container or host.
- **The database scales vertically first.** After that come a streaming replica (for high availability, plus reads for search and analytics), and PgBouncer once connections exceed about 200.
- **Topology for 10k-50k users:**
  - 2-4 app replicas (2-4 vCPU and 2-4 GB each) behind Caddy, Traefik or HAProxy. Sticky sessions are not needed thanks to the event log.
  - Dedicated Postgres: 8-16 vCPU, 32-64 GB RAM, NVMe, a streaming replica, point-in-time recovery.
  - A 3-node NATS cluster.
  - S3-compatible object storage.
  - Meilisearch, only if Postgres search falls short.

---

## 15. Recommended stack

| Concern | Crate / tool | Version (2026-12-30) | Why |
|---|---|---|---|
| Toolchain | Rust stable, edition 2024 | 1.101.0 | Current stable; SQLx 0.9 needs 1.94 or later |
| Async runtime | tokio | 1.55.1 | De facto standard; axum is built on it |
| HTTP framework | axum (+ axum-extra) | 0.8.9 (+ 0.12.7) | Ergonomic, tower-native, built-in WebSockets; isolate it ahead of 0.9 |
| Middleware | tower / tower-http | 0.5.3 / 0.7.1 | Request IDs, tracing, timeouts, compression, CSRF, limits |
| WebSockets | axum `ws` (tokio-tungstenite 0.29 inside) | via axum 0.8.9 | Built in; tune buffers (section 1.3) |
| Database | PostgreSQL (`postgres:18` image) | 18.7 (19.0 available) | One database for data, queue, search and doorbell |
| DB access + migrations | sqlx (+ sqlx-cli) | 0.9.1 | Compile-time-checked SQL, offline `.sqlx`, `PgListener`, `sqlx::test` |
| IDs and time | uuid (v7) / time | 1.30.0 / 0.3.55 | Time-sortable IDs; UTC timestamps |
| Serialization and validation | serde / serde_json / garde | 1.0.230 / 1.0.158 / 0.23.0 | Standard choices; `validator` 0.21.0 also works |
| Errors | thiserror / anyhow | 2.0.27 / 1.0.105 | Typed errors in libraries, anyhow only at the edges |
| OpenAPI | utoipa + utoipa-axum (+ utoipa-scalar) | 6.0.0 + 0.3.0 (+ 0.4.0) | Spec generated from Rust code; routes and docs stay in sync |
| TypeScript client | orval (npm) | 8.57.0 | Fetch client, TanStack Query hooks, Zod and MSW for web and React Native |
| Realtime fan-out | Postgres LISTEN/NOTIFY, then NATS + async-nats | 2.15.4 + 0.53.0 later | No extra infrastructure at first; a clear upgrade path |
| Background jobs | In-house SKIP LOCKED queue + cron | cron 0.18.0 | Enqueue in the same transaction; dedupe keys; fallback apalis 1.5.0 + apalis-postgres 1.3.0 |
| Search | Postgres FTS + pg_trgm + unaccent + btree_gin | PG 18 | Permission-aware and consistent with the data; later Meilisearch v1.60.2 or tantivy 0.27.0 |
| Object storage | object_store | 0.14.3 | Local filesystem now, S3-compatible later; signed URLs |
| Images | image / fast_image_resize / webp / kamadak-exif / img-parts / thumbhash | 0.25.10 / 6.2.0 / 0.3.1 / 0.6.2 / 0.4.2 / 0.1.0 | Memory-safe decoding, fast resizing, lossy WebP, metadata stripping |
| Extended formats (later) | libvips CLI | 8.19.0 upstream | HEIC, AVIF and JPEG XL, run as a separate process |
| Video | ffmpeg/ffprobe (+ ffmpeg-sidecar) | system build (+ 2.7.1) | Probing and poster frames; Quick Sync transcoding later |
| Upload validation | infer | 0.22.0 | Detects file type from magic bytes |
| Resumable uploads | In-house tus 1.0 core (fallback: tusd) | (tusd v2.10.4) | Works with tus-js-client on web and React Native |
| Antivirus (optional) | ClamAV + clamav-client | clamav/clamav 1.x + 2.3.0 | Off by default; needs 3-4 GiB RAM |
| Outbound HTTP | reqwest | 0.13.6 | rustls by default, HTTP/2 for APNs |
| SSRF guard | Custom resolver with ipnet (or reqwest-ssrf-guard) | 2.12.3 (0.3.0) | Link previews and webhooks |
| HTML/Markdown | scraper / ammonia / comrak | 0.29.0 / 4.2.8 / 1.5.0 | Preview parsing, sanitizing, rendering |
| Passwords | argon2 (password-hash) | 0.6.0 (0.6.1) | argon2id at OWASP parameters |
| Sessions | Opaque tokens (rand, sha2) + moka cache | 0.10.5, 0.11.3, 0.12.16 | Revoked instantly, no key management |
| CSRF | tower-http `CsrfLayer` + SameSite=Lax | 0.7.1 | Fetch Metadata/Origin checks without tokens |
| OIDC | openidconnect (oauth2) | 4.1.1 (5.1.0) | Entra ID, Google Workspace, Okta |
| SAML (deferred) | samael, or an external broker | 0.1.0 | Only on demand |
| SCIM 2.0 | scim_v2 + hand-rolled endpoints | 1.1.0 | Types and filter parser; we own the endpoint behavior |
| TOTP / passkeys | totp-rs / webauthn-rs | 6.0.0 / 0.6.3 | Standards-based MFA; passkeys on RustCrypto |
| Rate limiting | tower_governor (governor) + axum-client-ip | 0.8.0 (0.10.4) + 1.3.1 | GCRA per route group; correct client IP behind the proxy |
| Email | lettre + mrml + minijinja | 0.11.27 + 7.0.0 + 3.1.0 | Async SMTP; responsive templates that self-hosters can rebrand |
| APNs | reqwest (HTTP/2) + jsonwebtoken | 0.13.6 + 12.0.0 | Direct token-based auth (a2 0.10.0 is stale) |
| FCM | reqwest + gcp_auth | 0.13.6 + 0.13.1 | HTTP v1 API with a service-account OAuth token |
| Web push | web-push-native | 0.6.0 | RustCrypto VAPID and encryption; sent with reqwest |
| Logs and traces | tracing / tracing-subscriber | 0.1.45 / 0.3.24 | Structured JSON logs |
| OpenTelemetry (optional) | opentelemetry(+_sdk, -otlp) / tracing-opentelemetry | 0.33.1 / 0.34.0 | OTLP export when enabled |
| Metrics | metrics + metrics-exporter-prometheus | 0.25.1 + 0.19.0 | Prometheus `/metrics` |
| Configuration | figment (+ secrecy) | 0.11.0 (+ 0.10.3) | Defaults, then TOML file, then environment, then `*_FILE` secrets |
| Shutdown and task control | tokio-util | 0.7.20 | `CancellationToken`, `TaskTracker` |
| Testing | sqlx::test, testcontainers(-modules), axum-test, proptest, insta, wiremock, cargo-nextest | 0.29.2 (0.16.0), 21.1.0, 1.12.0, 1.49.0, 0.6.5, 0.9.155 | Fast, isolated, realistic tests |
| Docker builds | cargo-chef + BuildKit cache mounts | 0.1.79 | Dependency layer stays cached; offline SQLx |
| Backups | pg_dump nightly, later pgBackRest (or WAL-G) | PG 18 client tools; pgBackRest 2.60.2 | Simple first, point-in-time recovery later |
| Pooler (at scale) | PgBouncer, transaction mode | `max_prepared_statements` default 200 | Only once there are several replicas |

---

## 16. Open questions and risks

1. **Mobile distribution model** (most important). Does each organization build its own App Store and Play builds, or does Beacon publish one app for many servers? The answer decides direct APNs/FCM versus a push relay (section 10).
2. **PostgreSQL 18 or 19 for the first production deploy.** I recommend 18 now and 19 from about 19.2. The FTS reindex during the upgrade is cheap at our data sizes.
3. **Rich-text storage format** (Markdown or editor JSON): to be agreed with the frontend research.
4. **Image builds on the NAS or in CI.** NAS builds on an N100 are slow and contend with the running app; CI plus GHCR pulls is faster. Both are supported.
5. **Video policy:** maximum size, and whether v1 transcodes (Quick Sync) or serves originals.
6. **Privacy defaults:** presence, read receipts, push preview contents, retention periods, Compliance Officer access. These interact with EU works councils and GDPR, so they should be explicit org settings.
7. **SAML need**, and which identity providers the target organization actually uses.
8. **Off-site backup target** (B2, S3 or a second NAS) and recovery objectives (RPO/RTO).
9. **Email delivery:** the company's SMTP relay or a transactional provider.
10. **Risks:**
    - axum 0.9 will bring breaking changes (contained in `beacon-http`).
    - Single-maintainer crates on security-relevant paths: scim_v2, samael, reqwest-ssrf-guard, web-push-native.
    - The OpenTelemetry crates are still 0.x.
    - The NOTIFY commit lock (designed around, section 4.4).

---

## 17. Not verified, or verified only partly

- **APNs token refresh window** (20-60 min, 429 `TooManyProviderTokenUpdates`): Apple's page renders client-side and could not be machine-read. The values match Apple's widely published guidance.
- Whether **apalis-postgres** can enqueue inside a caller-supplied SQLx transaction, and whether the **graphile_worker** Rust port exposes the SQL `add_job()` function.
- **webauthn-rs 0.6** support for discoverable credentials and conditional UI (usernameless passkey autofill).
- Debian trixie package versions of **libvips** and **ffmpeg**, and the exact **N100 Quick Sync** codec matrix. Intel ARK only says "Quick Sync: yes".
- **pgBackRest support for PostgreSQL 19**: the latest release notes do not mention it.
- The **PgBouncer** version that introduced prepared statements in transaction mode. The config docs confirm the feature and its default of 200, but not the version.
- Whether **SQLx's Postgres migrator** takes an advisory lock: this comes from my knowledge of its source, not from docs read today.
- **reqwest 0.13**'s default crypto provider, and whether `http2` is a default feature: the docs page confirms only that rustls is the default TLS backend.
- **utoipa-axum** API names (the `OpenApiRouter` type and `routes!` macro) and openidconnect's PKCE and nonce helpers: from experience; the pages I fetched did not describe them.
- **Identity-provider claim details** (Entra `tid`/`oid`, Google `hd`): from experience, so check each provider's docs while implementing.
- The **Kubb comparison** claims about openapi-typescript's timeline: written by a competitor. The repository README itself confirms maintenance mode.
- What the **Recall.ai** update means by "a Postgres core commit has since eliminated this bottleneck". The pgsql-hackers thread from December 2026 shows the commit-time NOTIFY lock still exists in 19, and PG 19's release notes only describe faster wake-ups. The design here does not depend on either reading.
- **All CPU, RAM, disk and build-time figures** in sections 13-14 are estimates. Check them with k6 on the DXP2800 before launch.
