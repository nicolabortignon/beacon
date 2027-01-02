# Hadar: the 3,000-person load test

> **For Claude:** one track (`feature/hadar-load-test`, from `origin/develop`), Martin's. A developer tool, a first run and its findings; nothing changes for people unless a bottleneck needs a small, clearly safe fix (an index in migration **0037**, an N+1), each its own commit with a test. Bigger findings become follow-ups with evidence. The before-0.1.0 item "a 3,000-user load test (sockets, feed reads, message sends)" (design doc §9, "Quality").

**Goal:** find out, repeatably, whether Beacon holds up for the organisation it's built for: about 3,000 people, a few hundred active at once at peaks, everyone opening Home in the morning, on hardware like the staging NAS (UGREEN DXP2800: Intel N100, 4 cores, 8 GB, Beacon and PostgreSQL in Docker). The design doc's capacity note sets the bar: "roughly 1,500 concurrent sockets at peak, tens of writes per second and hundreds of reads … fits comfortably in one app container plus Postgres on an Intel N100".

**Not in scope:** running against the NAS (agents don't touch it; the owner can, with the runbook in `docs/ops/load-test.md`), the web app's static files and images (served with long cache lifetimes, and by the same process as the API), uploads and the media worker (Gienah measured them), link previews (off in the test: no outbound calls), email and push (post-MVP), refactors. No change to any production default: rate limits, socket caps and the pool stay as they are.

---

## The data set

The 3,000-person sample organisation (Acamar, `crates/server/src/sample_data/`), added through the API exactly as an owner adds it on staging: 3,000 people in one reporting tree, 18 groups (the company group "Everyone" with 3,001 members, departments from 151 to 896, open interest groups of 220 to 373, two small secret groups), 1,500 posts over 30 days, 8,123 comments, 77,024 reactions, 273,722 views, 2,730 conversations with 20,469 messages.

That's a month of a lively organisation, not a year. The runs add their own posts, comments, reactions and messages on top; plans that depend on table sizes are checked with `EXPLAIN` on this data and judged for growth by reading the plan, not only its timing.

## How virtual people sign in

Sample people have no passwords ("sample people can't sign in"), and the tool mustn't add a way in to production builds. So the tool, `beacon-devtools`' `load` binary (a development tool, never shipped or in the image), prepares credentials **directly in the scratch database**, which it refuses to touch unless the database's name starts with `beacon_load` (or is named with `--allow-database`):

- **Real people for the run:** the server rightly treats sample people as made up: it refuses their sessions (`not u.is_sample` in the session lookup), won't let them write (`users::current_role`), and leaves them out of announcement audiences and some notifications. A real organisation of 3,000 is what the test is about, so for the length of a run the tool turns every sample person into a real one (`is_sample = false`) and back again afterwards, finding them by their reserved `@sample.invalid` addresses.
- **Sessions:** mobile sessions (bearer tokens) inserted into `sessions` as `sessions::create` does: 32 random bytes from the OS, only the SHA-256 stored, `user_agent` `beacon-load`, last used 12 hours ago. That's what a person who signed in yesterday has, so their first request also slides the session, as it would.
- **Real sign-ins:** for the share of people who sign in during the morning rush, a password credential (one argon2id hash with the server's parameters, m=19,456 KiB, t=2, p=1, shared by all of them; verifying costs the same), so `POST /auth/login` runs its real path: the lookup, the argon2 verify on the blocking pool behind its semaphore, the session insert.
- Everything the tool changed (sessions, credentials, the sample flag) is put back when it finishes, and again by `load clean-up` after an interrupted run.

Anyone who can write to the database can already do all of this, so it adds no way in.

## Rate limits and addresses

The limits in `docs/security/baseline.md` stay as they are. Virtual people act at a human pace, well inside every per-person limit (for example at most a few chat messages a minute against `ChatMessage`'s 60). Per-address limits are the problem: every virtual person would come from `127.0.0.1`, and the realtime stream takes at most 1,000 sockets per address. So the test server runs with `BEACON_TRUSTED_PROXIES=127.0.0.1` (an existing, documented setting, off by default) and the tool sends each virtual person's own `X-Forwarded-For` address (`10.x.y.z`), as a reverse proxy would. Any `429` is counted and reported; the target is none.

## Scenarios

Each scenario is a subcommand of `load run`, with its numbers as flags (the defaults below), a seed, and a `--pace` factor to compress or stretch think times.

| | Scenario | Who | What they do | Default size |
|---|---|---|---|---|
| **a** | **Morning rush** | 600 people arriving evenly over 5 minutes; 25% sign in with a password, the rest already have a session | Open Home as the web app does (`GET /auth/session`, `/me/preferences`, `/groups?scope=mine`, `/announcements/pending`, `/feed`, `/me/unread-counts`, the realtime socket), report views and the feed marker, scroll 2–3 pages, open notifications, open 2–3 posts with their comments, react to some (30%), comment on a few (10%), look at chat (20%); keep the socket open until the end | 600 in 5 min, then a 1-minute tail |
| **b** | **Steady day** | 300 people online at once, picked by conversation so their chats have people on the other end, each with a socket | A loop of actions with exponential think times (mean 10 s): feed refreshes, opening posts, reacting, commenting, the occasional post, chat (reading, sending, marking read), search, typeahead as someone types, notifications, a group's page, the directory | 300 for 10 minutes: about 30 actions and 8 writes a second |
| **c** | **An announcement to everyone** | 1,500 people with a socket (the design's peak) | The owner posts in "Everyone" and publishes it as an announcement needing acknowledgement; over the next minute 60% of those connected open it and acknowledge, 20% react. Three announcements, a minute apart, each ended afterwards | 1,500 sockets, 3 announcements |
| **d** | **A big group** | A group of 2,200 members (the tool creates it through the API as the owner; sample data has no group that big where members may post), 600 of them connected | For 5 minutes a member posts every 10 seconds; each new post draws reactions (10% of those connected) and comments (3%) within 30 seconds, so one post gets several writes a second; readers load the group's feed, the post, its comments and the member list | 2,200 members, 600 sockets, 30 posts |

Each scenario also runs as a **stress** variant, with the arrival rate or pace multiplied (for example 1,500 people arriving in 2.5 minutes, or the steady day at four times the pace), to see where the headroom ends.

## Targets

| What | Target |
|---|---|
| Reads | p95 under 300 ms and p99 under 1 s, per endpoint |
| Writes | p95 under 500 ms and p99 under 1.5 s, per endpoint |
| Signing in (argon2id on purpose) | p95 under 1 s |
| Errors | no `5xx`, no transport errors, no `429` |
| Realtime delivery (from the moment the writer sent the request to the moment another person's socket has the event) | p95 under 2 s, p99 under 5 s; every expected delivery arrives; no socket closed as too slow (`4008`) |
| Server memory | peak resident memory under 1 GiB (the NAS has 8 GB for everything) |
| Postgres connections | bounded by the pool (20): never more, and never a request failing for want of one (a `503 busy` or "pool timed out" in the log) |

## What's measured

- **Per endpoint** (grouped by route, not by ID): every latency (the whole response read), kept in full for exact percentiles; status classes with each `4xx` and `5xx` code; transport errors.
- **Realtime:** handshake latency, sockets ready, closes by code, and the delivery lag of `post.created`, `comment.created`, `message.created` and `announcement.published`, matched by ID to the request that caused them; expected against received deliveries where the audience is known (chat members and announcement readers who are connected).
- **Server:** resident memory and CPU time, sampled every 2 seconds with `ps` (`--server-pid`); CPU time per request.
- **Postgres** (sampled every 2 seconds from `pg_stat_activity` and `pg_stat_database` of the scratch database): the server's connections by state, the most at once, connections waiting on locks, the longest query running, and database execution time (`active_time`) per request.
- **Output:** a summary table on standard output, with each target passed or failed, and the full results as JSON (`--out`).

For the slowest endpoints, afterwards: the queries each request makes (counted from the server's `sqlx::query` debug log for one request at a time) and `EXPLAIN (ANALYZE, BUFFERS)` of the expensive ones on the 3,000-person database.

## Where it runs, and what that tells us about the NAS

Locally: the owner's Mac (Apple M3 Max, 16 cores, 64 GB), a **release** build of `beacon-server` on a scratch database `beacon_load` on the shared development Postgres (PostgreSQL 19 in Docker Desktop, the image's defaults: `shared_buffers` 128 MB, `max_connections` 100, the same image and defaults the NAS uses). Twice:

1. **Unconstrained:** the server with its defaults (a Tokio worker per core, a pool of 20).
2. **Limited like the NAS:** `TOKIO_WORKER_THREADS=4` (the N100's cores) with the same pool of 20. macOS can't pin a process to cores, the password hashing limit follows the Mac's core count (4 permits, the NAS gets 2), and Postgres can't be limited (it's shared, and agents don't change containers).

What the local numbers can show: whether any request's cost grows with the organisation or the audience (query counts, plans, N+1s), lock contention on hot rows, pool behaviour under concurrency, realtime fan-out correctness and lag under 1,500 sockets, memory per socket, and CPU time per request (which, scaled for the N100's slower cores, gives a rough capacity estimate). What they can't: absolute latencies on the N100 (several times slower per core, with four of them shared by Beacon, Postgres and the NAS's other apps), disk-bound behaviour (the NAS's volume and its fsync latency on commits), Postgres under the NAS's memory pressure, and the network between people and the NAS. The results say which is which.

## Fixes

Only small, clearly safe ones, each its own commit with a test: a missing index (migration `0037`), an N+1 turned into one query. Anything bigger goes in `docs/ops/load-test.md` as a follow-up with its evidence.

## Deliverables

1. This plan.
2. `crates/devtools/src/bin/load/`: the `load` tool (Rust, the workspace's own crates: hyper's HTTP/1.1 client, tokio-tungstenite for the socket, sqlx, argon2; no new dependencies).
3. The runs, locally, unconstrained and limited.
4. Bottlenecks with evidence, fixes with tests, follow-ups.
5. `docs/ops/load-test.md`: how to run it, the first results; the before-0.1.0 list in `docs/security/baseline.md` updated.
