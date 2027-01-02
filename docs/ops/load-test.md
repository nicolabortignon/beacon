# The load test

Hadar's 3,000-person load test: `beacon-devtools`' `load` binary drives a running Beacon with virtual people from the 3,000-person sample organisation and reports latencies, errors, realtime delivery, and what the server and Postgres did. The plan, with the scenarios, the targets and why, is `docs/plans/2027-01-02-hadar-load-test.md`. A development tool: it isn't in the server image.

## Running it

Everything runs on your machine against a **scratch database** on the development Postgres (`deploy/compose.dev.yaml`). The tool writes sessions and passwords straight into the database it's given, so it refuses any database whose name doesn't start with `beacon_load` (or the one named with `--allow-database`). Don't point it at staging's database without the owner's go-ahead ([below](#what-this-says-about-the-nas)). It also refuses a `--base-url` on another machine unless `--allow-remote` says so, and before each run it checks that the server knows a session it has just made in the database, so the URL and `DATABASE_URL` can't name different instances.

```sh
source scripts/dev/env.sh
export CARGO_INCREMENTAL=0
cargo build --release -p beacon-server -p beacon-devtools   # release builds: debug numbers mean nothing

# 1. A scratch database.
DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon cargo run -q -p beacon-devtools --bin sql -- "create database beacon_load"
export DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon_load

# 2. The server, with the test's settings. BEACON_TRUSTED_PROXIES lets each virtual person come
#    from their own address (X-Forwarded-For), as behind a reverse proxy; without it everyone is
#    127.0.0.1 and the realtime stream's 1,000-sockets-per-address cap refuses the rest.
#    Link previews off: the test makes no outside calls.
mkdir -p /tmp/beacon-load/media
BEACON_DATABASE_URL=$DATABASE_URL BEACON_BIND=127.0.0.1:18080 BEACON_SAMPLE_DATA=on \
  BEACON_MEDIA_DIR=/tmp/beacon-load/media BEACON_LINK_PREVIEWS=off BEACON_TRUSTED_PROXIES=127.0.0.1 \
  BEACON_LOG=info target/release/beacon-server serve > /tmp/beacon-load/server.log 2>&1 &
echo $! > /tmp/beacon-load/server.pid

# 3. Set it up and add the 3,000-person sample organisation, through the API as an owner would
#    (the setup token is in the server's log).
target/release/load setup --setup-token "$(grep -oE '[0-9A-Z]{4}(-[0-9A-Z]{4}){5}' /tmp/beacon-load/server.log | tail -1)"

# 4. A scenario (see `load run --help` and `load run <scenario> --help` for every setting).
target/release/load run --label local --server-pid "$(cat /tmp/beacon-load/server.pid)" \
  --server-log /tmp/beacon-load/server.log --out /tmp/beacon-load/steady.json steady
```

The scenarios and their defaults:

| Command | Scenario | Default size | Takes |
|---|---|---|---|
| `load run morning` | (a) the morning rush | 600 people over 5 minutes (25% signing in), a minute's tail | 6 min |
| `load run steady` | (b) a steady day | 300 people for 10 minutes, an action every 10 s each | 10 min |
| `load run announce` | (c) an announcement to everyone | 1,500 sockets, 3 announcements a minute apart | 5 min |
| `load run big-group` | (d) a big group | a 2,200-member closed group (made once, through the API), 600 online, a post every 10 s for 5 minutes | 7 min (and a minute the first time, adding members) |

Useful settings: `--pace 0.25` runs think times four times faster (a stress variant), `--people` and the scenario's own flags change its size, `--seed` changes who does what, and `--no-realtime` runs a scenario without sockets, to see what realtime costs.

**Limited like the NAS:** start the server with `TOKIO_WORKER_THREADS=4` (the N100's cores). See [what the numbers say about the NAS](#what-this-says-about-the-nas) for what that does and doesn't imitate.

**Queries per request:** start the server with `BEACON_LOG_FORMAT=json BEACON_LOG=info,sqlx::query=debug`, run a short scenario, then `target/release/load queries /tmp/beacon-load/server.log` prints, per route, the statements each request ran (mean and most), their time and rows, and the slowest statements. Logging every statement costs time, so don't time runs with it on.

**Afterwards:** each run removes what it added, in one transaction: its sessions, the passwords (a new random one each run), and sample people go back to being sample people. Ctrl-C or `SIGTERM` stops every virtual person and does the same before exiting; `load clean-up` does it after a run that was killed outright. What people wrote stays (posts, comments, reactions, messages), and so do "Load test: big group" and the owner's announcement posts: on a scratch database that doesn't matter, but on a database named with `--allow-database` they outlive the run, and removing sample data (they're the owner's, not sample data's) too. Stop the server (`kill "$(cat /tmp/beacon-load/server.pid)"`) and drop the database (`DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon cargo run -q -p beacon-devtools --bin sql -- "drop database beacon_load"`).

### How virtual people get in

Sample people can't sign in, and the server makes sure of it: their sessions are refused (`not u.is_sample`), they can't write, and they're left out of announcement audiences. For the length of a run the tool makes every sample person real (`is_sample = false`, found by their reserved `@sample.invalid` addresses), gives the people it drives mobile sessions inserted into `sessions` as the server makes them (only the SHA-256 of a random 32-byte token stored; last used 12 hours ago, so the first request slides it, as it would), and for the morning rush's sign-ins a password hashed with the server's argon2id parameters. It puts everything back when it finishes. Anyone who can write to the database could do the same, so this adds no way in, and none of it is in the server.

### Reading the output

Each endpoint is grouped by route (`GET /posts/{id}`), with every latency kept (from sending the request to reading the last byte), so the percentiles are exact. `ok` says whether it met its target: reads p95 under 300 ms and p99 under 1 s, writes p95 under 500 ms and p99 under 1.5 s, sign-in p95 under 1 s. Realtime delivery is timed from the moment the writer sent the request to the moment another person's socket has the event, matched by ID, for `post.created`, `comment.created`, `message.created` and `announcement.published`; "expected" counts the people who were connected when the write was sent, and every one of them should get it. "Messages received" counts every message every socket got, by type. The server's memory and CPU come from `ps`; Postgres's numbers from `pg_stat_activity` (the server's connections, lock waits with what's waiting and behind what) and `pg_stat_database` (statements' execution time, commits, blocks) of the scratch database only. The targets close the output, each passed or failed, and `--out` writes it all as JSON.

## First results (2027-01-02)

`develop` at 0.0.60 (`fa1dbfc4`), release builds, the 3,000-person sample organisation on a scratch database. The Mac: Apple M3 Max (12 performance and 4 efficiency cores, 64 GB), macOS; PostgreSQL 19 in Docker Desktop with the image's defaults (`shared_buffers` 128 MB, `max_connections` 100; the same image and defaults the NAS runs), shared with other agents' tests. The load tool ran on the same Mac. The server's pool is 20 connections, as everywhere.

Each scenario ran twice: **unconstrained** (a Tokio worker per core, 16) and **limited** (`TOKIO_WORKER_THREADS=4`). Latencies in milliseconds; "worst" is the endpoint with the highest p95 (its p95, then the highest p99 among that kind). Server CPU is the server process's CPU time per request; Postgres is statement execution time per request (`pg_stat_database.active_time`). "Messages" is every realtime message every socket received (counted from the limited runs on; the unconstrained runs didn't count them, with the same seed they're alike).

| Scenario | Server | Requests | Worst read p95 / p99 | Worst write p95 / p99 | Realtime p95 / p99 | Delivered | Messages | CPU ms/req | DB ms/req | Peak RSS | Postgres peak (active) / lock waits | Targets |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| (a) morning | unconstrained | 12,939 (35/s) | 167 (`GET /feed`) / 251 | 241 (`POST /posts/{id}/comments`) / 325 | 368 / 462 | 32,707 of 32,707 | — | 9.3 | 3.7 | 133 MiB | 20 (7) / 6 | all met |
| (b) steady | unconstrained | 38,185 (63/s) | 99 (`GET /groups/{id}/posts`) / 201 | 124 (`POST /posts/{id}/comments`) / 325 | 258 / 481 | 111,228 of 111,228 | — | 2.1 | 2.4 | 146 MiB | 20 (7) / 6 | all met |
| (c) announce | unconstrained | 14,325 (53/s) | 118 (`GET /posts/{id}`) / 183 | 169 (`POST /groups/{id}/posts`) / 205 | 255 / 256 | 9,000 of 9,000 | — | 16.0 | 2.1 | 190 MiB | 20 (3) / 0 | all met |
| (d) big group | unconstrained | 17,578 (42/s) | 144 (`GET /groups/{id}/posts`) / 238 | 225 (`POST /groups/{id}/posts`) / 388 | 405 / 602 | 333,643 of 333,643 | — | 8.8 | 4.6 | 195 MiB | 20 (20) / 13 | all met |
| (a) morning | limited | 12,939 (35/s) | 91 (`GET /feed`) / 150 | 198 (`POST /posts/{id}/comments`) / 267 | 288 / 426 | 36,841 of 36,841 | 4,007,886 (994 MiB) | 4.9 | 3.4 | 109 MiB | 20 (9) / 6 | all met |
| (b) steady | limited | 38,036 (63/s) | 120 (`GET /groups/{id}/posts`) / 185 | 151 (`POST /groups/{id}/posts`) / 240 | 317 / 489 | 151,820 of 151,820 | 1,023,771 (412 MiB) | 1.9 | 3.4 | 114 MiB | 20 (8) / 5 | all met |
| (c) announce | limited | 14,325 (53/s) | 93 (`GET /posts/{id}`) / 136 | 141 (`POST /announcements/{id}/end`) / 169 | 135 / 139 | 9,000 of 9,000 | 3,696,907 (1,466 MiB) | 7.3 | 2.4 | 145 MiB | 20 (3) / 0 | all met |
| (d) big group | limited | 17,561 (42/s) | 173 (`GET /groups/{id}/posts`) / 261 | 313 (`POST /groups/{id}/posts`) / 463 | 477 / 814 | 333,643 of 333,643 | 2,614,619 (1,169 MiB) | 4.9 | 5.1 | 145 MiB | 20 (5) / 2 | all met |

No 5xx, transport errors, `401`, `429` or refused or dropped sockets in any of the eight; every expected realtime delivery arrived.

**Variants** (limited):

| Run | Requests | What happened |
|---|---|---|
| (c) announce **without sockets** (`--no-realtime`) | 14,325 (53/s) | Server CPU 27.5 s against 104.9 s with 1,500 sockets: **realtime was 74% of the server's CPU**. Postgres time the same (36.7 s against 34.1 s). |
| (a) morning **stress**: 1,500 arriving in 2.5 minutes (10 a second) | 32,423 (147/s) | Targets missed everywhere: reads p95 0.6–1.5 s, realtime p95 10 s; 8.3 million messages (2.5 GiB, 96% count updates) to 1,500 sockets in under 4 minutes. Postgres was fine (3.8 ms a request, no pool waits): the server, with 4 workers, couldn't keep up with sending. |
| (b) steady **stress**: four times the pace | 55,451 (184/s) | Fine for three minutes, then a minute of pool exhaustion: 3,253 requests failed with `500` after waiting 5 s for a connection ("pool timed out"), up to 9 connections idle inside transactions at once, lock waits on groups' rows. See B4. |

### What the runs found

**B1. Count updates are nearly everything the realtime stream sends.** `seen.changed` and `reactions.changed` were 99% of the messages in the morning rush and the announcement, and 84–87% in the steady day and the big group. In the limited morning rush, 600 people received 4.0 million messages, 994 MiB: 6,680 messages and 1.7 MiB each in six minutes; in the announcement, 1,500 people received 3.7 million (1.47 GiB), almost all about one post's seen count and reactions. Every view report and reaction changes a post's counts, and the dispatcher sends each change to everyone who can read the post; merging only catches changes in the same dispatch batch, and the dispatcher runs a batch after every committed write, so a post everyone is looking at sends its counts to everyone, once per viewer. It's most of the server's CPU with many sockets (74% in the announcement, above), the reason the morning stress fell behind, and for phones it's data and battery: at that rate, over 15 MiB an hour each. Coalesced since, at most every 2 seconds per post or comment ([below](#follow-ups-made-2027-01-02)); what's left is follow-up 1.

**B2. The dispatcher's work per batch grows with everyone connected.** For each batch it reads the organisation roles of every connected person and their memberships in the batch's groups (`users where id = any($1)` and `group_members where group_id = any($1) and user_id = any($2)`, with every connected person's ID), then, for each event, checks every connected person against the group's rules to build its audience. One task does this for the whole server, once per committed write. It kept up in every target run (realtime p95 under 0.5 s), but it's why fan-out costs what it does with 1,500 sockets, and it runs on every write whether or not anyone connected can see it. See follow-up 2.

**B3. A stale session made a client's parallel requests queue (fixed).** The web app opens Home with six requests at once. With a session last used over a minute ago each tried to slide it, and all but the first waited on the session's row: the only lock waits in the morning rush (up to 6 at once), and one slow-statement warning of 1.0 s. The refresh now skips the row while another request holds it (`for update skip locked`).

**B4. Under overload, the pool can run dry, and then requests fail with `500`.** In the steady day at four times the pace (184 requests a second on the Mac, before the fixes), a minute of requests waited the full 5 s for one of the 20 connections and failed with `500` ("pool timed out"). While it lasted, up to 9 connections sat idle inside transactions, and writes in a group queued on the group's row behind `POST /groups/{id}/posts`, which updates `groups.last_post_at` early in its transaction and holds the row until it commits, while every comment and reaction in the group takes the row `for share`. With the fixes (B3, B5) the same run was clean at 225 requests a second: no errors, reads p95 80–265 ms, realtime p95 0.6 s. I can't pin the bad minute on one cause: the fixed statements had made transactions longer, and the shared Postgres was also busy with other agents' tests. What to harden either way: posting holding its group's row to the end, and pool exhaustion answering `500` where `503` with `Retry-After` would tell clients to come back. Both hardened since ([below](#follow-ups-made-2027-01-02)); the pool's size is follow-up 3.

**B5. Comment lists and counts read the whole comments table (fixed).** The statement counts and plans for the slowest endpoints (below) showed `GET /posts/{id}/comments` walking every comment: since moderators' removals leave tombstones (0017), comment lists and counts take `deleted_at is null or removed_by_moderator`, which 0005's partial indexes don't cover. A page of 21 comments took 17.8 ms over 11,000 comments, in a sequential scan for each comment's reply count, and would have grown with every comment written. Migration **0037** adds a partial index matching the predicate for the lists and counts, and reply counts go through `comments_parent_id_idx` (from develop's 0034, which covers every reply): 0.28 ms, and a post's count went from 0.43 ms to 0.015 ms. (I measured 0.28 ms with a second index on replies, `comments_listed_parent_idx`; once 0034 arrived the planner preferred its index for the reply counts, so 0037 no longer adds one, saving a write per comment.)

**B6. Seen counts are counted on every read.** A feed page of 20 company posts counts their views row by row: 19,141 index entries, 9.3 ms of the page's time (`select post_id, count(*) from post_views where post_id = any($1) group by post_id`). It's bounded by the organisation (a post has at most one view per person), so it can't grow past about 3,000 a post, but it's the biggest single statement behind `GET /feed` and `GET /groups/{id}/posts`, and reactions are counted the same way. See follow-up 4.

### With the fixes

The same limited server with B3's and B5's fixes (migration 0037 applied on start):

| Run | Requests | Worst read p95 / p99 | Worst write p95 / p99 | Realtime p95 / p99 | Lock waits | Postgres ms/req | Targets |
|---|---|---|---|---|---|---|---|
| (a) morning | 12,939 (35/s) | 124 (`GET /feed`) / 199 | 155 (`POST /posts/{id}/comments`) / 216 | 312 / 403 | **0** (6 before) | 2.4 (3.4 before) | all met |
| (b) steady, four times the pace | 67,501 (225/s) | 211 (`GET /groups/{id}/posts`) / 616 | 265 (`POST /groups/{id}/posts`) / 632 | 552 / 2,220 | 1 | 4.0 | all met (a minute of `500`s before, B4) |

End-to-end latencies moved within the noise of a busy machine; what changed is that nothing waits on sessions' rows any more and each request does less in Postgres.

### Statements per request

From the server's statement log (`load queries`), in short runs of the steady day, the morning rush and the big group (60 people each), with the fixes. Every endpoint runs a fixed number of statements whatever the page size: the feed's and posts' extras (attachments, reactions, comment and seen counts, faces, saved and followed) are one batch query each, so there's no N+1 left to fix.

| Route | Statements (most) | Postgres ms | Costliest statement |
|---|---|---|---|
| `POST /groups/{id}/posts` | 25 (26) | 42.7 | one transaction: the group's lock, the post, mentions, hashtags, search text, `last_post_at`, the outbox, then the post as the API returns it |
| `POST /posts/{id}/comments` | 20 (22) | 35.9 | one transaction, with everyone it notifies locked first |
| `GET /groups/{id}/posts` | 12.5 (14) | 21.0 | member counts of the page's groups, 4.1 ms |
| `GET /search` | 11.4 (14) | 63.2 | the people search, 40.7 ms (B7) |
| `GET /feed` | 10.5 (12) | 24.6 | the page itself, 3.0 ms; seen counts 2.3 ms (B6) |
| `PUT /posts/{id}/reaction` | 10 (11) | 16.4 | |
| `GET /posts/{id}` | 9 (10) | 20.1 | |
| `GET /users?q=` | 4 (4) | 48.3 | the people search, 41.9 ms (B7) |
| `GET /posts/{id}/comments` | 4.8 (6) | 11.6 | evenly spread, after 0037 |

Outside requests, in the same runs, the realtime dispatcher and the job runner ran 12,122 statements taking 19.2 s, against 37,898 taking 92.0 s in requests: about a sixth of Postgres's time, for 60 sockets (B2). The slowest single statements were `COMMIT`s of 70–140 ms: fsync on Docker Desktop's disk, shared with other agents' tests at the time.

**B7. Searching the directory for a few letters scores a third of the organisation.** `GET /users?q=mar` (and the people part of `GET /search`) matches by trigram word similarity; three letters match 1,085 of 3,000 people, and every match has its similarity computed and sorted: 29.7 ms in `EXPLAIN (ANALYZE)` through the trigram index, the most expensive statement per request in the test. It grows with the organisation, not with content. Fixed since ([below](#follow-ups-made-2027-01-02)).

## What this says about the NAS

The N100 has four efficiency cores, each roughly 40% of an M3 performance core (single-core benchmarks: about 1,250 against 3,100), shared by Beacon, Postgres and the NAS's other apps. Scaling the limited runs' CPU by 2.5:

| Scenario | Server CPU on the Mac (limited) | Postgres per request | On the N100, roughly |
|---|---|---|---|
| (b) steady day, 63 requests a second | 1.9 ms a request, 0.12 cores | 3.4 ms, 0.21 cores | under 1 core of 4 |
| (a) morning rush, 35 a second, 600 sockets | 4.9 ms, 0.17 cores | 3.4 ms, 0.12 cores | about 1 core, more in bursts |
| (c) announcement, 53 a second, 1,500 sockets | 7.3 ms, 0.39 cores on average, 0.84 at the peak | 2.4 ms, 0.13 cores | about 1 core on average, 2–2.5 at the peak |

So the target loads should fit on the NAS, the announcement to everyone most tightly, with realtime fan-out (B1) the largest single cost. The morning rush stopped meeting its targets on the Mac at 10 arrivals a second; scaled, the N100 would get there at about 4 a second, twice the target's 2. Memory is not a concern: the server peaked at 91–195 MiB, about 27 KiB per socket (145 MiB with 1,500 sockets against 105 MiB without), and Postgres with its 20 connections and 128 MB of shared buffers fits easily in 8 GB.

What the local runs can't tell: absolute latencies on the N100 (every request's CPU part 2.5 times longer, and Postgres's statements too, which also holds connections longer and brings B4's pool exhaustion closer: if it's going to happen on the NAS, it'll happen at a lower rate than on the Mac); the NAS volume's fsync latency on commits; Postgres under the NAS's memory pressure; Docker's overhead there; and the network between people and the NAS. The Mac was also shared: a load average of 27–34 on 16 cores from other agents' builds and tests during the runs, and Postgres shared with their test databases, so server CPU time varied up to twice between runs of the same scenario (macOS moves busy processes to efficiency cores), and latencies are pessimistic. Running the tool against staging would settle it: it needs the staging database reachable from the Mac and `--allow-database`, and the owner's go-ahead, since it turns staging's sample people into real ones for the run.

## Fixes made on this branch

- **B3:** `fix(auth): requests never queue behind another sliding the same session` — the refresh uses `for update skip locked`; test `tests/auth.rs` `requests_never_wait_while_another_slides_the_same_session` (fails without the fix: the request waits for the row).
- **B5:** `fix(comments): indexes for the comments lists and counts show (migration 0037)` — `comments_listed_post_idx` (reply counts use 0034's `comments_parent_id_idx`); test `tests/comments.rs` `listing_and_counting_comments_reads_only_the_posts_own` (checks the list, total and counts use it, reply counts an index on `parent_id`, and nothing scans the table; fails without 0037).

## Follow-ups made (2027-01-02)

`feature/hadar-load-followups` (plan `docs/plans/2027-01-02-hadar-load-followups.md`), each its own commit with its test.

**B1, count updates at most every 2 seconds.** Martin's decision: coalesce a post's or comment's `seen.changed` and `reactions.changed` over about 2 seconds, the latest counts winning. The sequencer holds them in the outbox, before they're numbered, while an event about the same post or comment was numbered within `Limits::count_window` (2 s), then numbers one event for all of them; counts are read on delivery, so it carries them as they are by then. Holding them before numbering keeps the stream resumable and in order: no cursor can pass a held change. The first change after a quiet spell goes at once; a busy post's counts go about every 2 to 3 seconds (the dispatcher looks every second when nothing wakes it). Chat's `message.reactions.changed` is left alone: its twin `message.own_reaction.changed` goes at once to the reactor's other devices, so held counts would disagree with their own reaction, and a conversation's audience is small. Test: `realtime::dispatch::tests::count_changes_wait_out_their_window_before_they_are_numbered` and `tests/realtime_events.rs` `a_burst_of_count_changes_arrives_as_its_latest_counts` (five views within a second arrive as at most two messages; without the window, five).

Measured before (`3236018d`, develop 0.0.77 with the load test) and after (`e4ed1d8f`), release builds, limited (`TOKIO_WORKER_THREADS=4`), the default seed, a fresh scratch database each time, on the same shared Mac (during the morning runs it was also building and testing this branch, so their CPU figures are noisy; it was quiet for the announcements):

| Scenario | Messages received | of which counts | Server CPU | Worst read p95 | Realtime p95 |
|---|---|---|---|---|---|
| (a) morning, before | 2,173,628 (598 MiB), 3,623 a person | 2,131,465 (98%) | 45.6 s, 3.5 ms a request | 48 ms (`GET /feed`) | 83 ms |
| (a) morning, after | 1,686,688 (483 MiB), 2,811 a person: **−22%** | 1,644,416 (97%) | 44.5 s, 3.4 ms a request | 50 ms (`GET /feed`) | 89 ms |
| (c) announce, before | 4,502,938 (2,022 MiB), 3,000 a socket | 4,471,479 (99%) | 117.2 s, 8.2 ms a request, peak 0.99 cores | 103 ms (`GET /posts/{id}`) | 326 ms |
| (c) announce, after | 303,116 (172 MiB), 202 a socket: **−93%** | 271,681 (90%) | 25.5 s, 1.8 ms a request, peak 0.17 cores: **−78%** | 16 ms (`GET /posts/{id}`) | 101 ms |

Every target was met in all four, with no errors. The announcement, where 1,500 people open one post within a minute, is where counts piled up, and the window takes nearly all of it: the server's CPU fell by more than three quarters, and the N100's peak for it (about 2.5 cores before, scaled from the Mac) falls to under half a core. The morning rush gains less: its views are spread over about 400 posts (11,764 new views made 9,044 `seen.changed` events), most of which are seen less than once every 2 seconds, so there's little to merge; the 31 busiest posts, with half the views, went at the window's pace (the busiest, 145 events in 369 s). What remains is fan-out: each event goes to everyone who can read the post. Cutting that further means sending counts only to sockets showing the post (follow-up 1 below).

**B4, posting doesn't hold its group's row against comments.** The diagnosis was half right: `POST /groups/{id}/posts` took the group's row `for no key update` from its first statement (`groups::lock_visible`, to serialise posts with changes to the group), so moving the `last_post_at` update alone changed nothing, as a test showed. Posting now takes an advisory lock for posting in that group (posts in a group stay one at a time, so an `Idempotency-Key` replay still finds its original), holds the group's row `for share` like comments and reactions (settings, archiving, members and pins still wait for a post, and it for them), and updates `last_post_at` just before committing, the only moment it takes the row for itself. Tests in `tests/concurrency.rs`: `a_comment_in_the_group_goes_ahead_while_a_post_is_written` (a post held mid-way at its hashtag count; a comment answers at once, and archiving queued behind the post waits for it) and `two_posts_at_once_in_one_group_both_go_through` (without the advisory lock, two posts deadlock at their last statement; `the_same_post_sent_twice_at_once_is_posted_once` catches it too).

**Pool exhaustion answers `503 busy`.** A `PoolTimedOut`, directly or anywhere in an error's chain, answers `503` with `Retry-After: 5` and code `busy`, instead of `500`, and the server logs the episode once, then at most every 10 seconds with how many requests were refused. 20 connections and the 5 s wait are unchanged: no run exhausted the pool since B3 and B5. Tests: `tests/ready.rs` `a_pool_that_runs_dry_answers_busy_with_retry_after` (a one-connection pool, held) and unit tests in `http/problem.rs`.

**B7, short directory searches.** A people search under four characters (`GET /users?q=`, and people in `GET /search`) matches a word of the name starting with the letters, names starting with them first, then by name, as typeahead does; titles, departments and addresses are matched from the fourth character. `q=mar` over the 3,000 sample people: 48 matches in 1.5 ms (a pass over `users_directory_idx`), against 1,085 trigram matches, each scored, in 17 ms on the same database (29.7 ms in the first runs). Tests: `tests/users.rs` `short_searches_match_the_start_of_a_word_in_names` and `short_searches_never_score_trigrams` (the plan, at 3,000 people, never touches the trigram index or computes a similarity).

## Follow-ups

1. **Counts only where they're shown (B1, what's left).** Counts now go at most every 2 seconds per post or comment, which takes the announcement's flood away, but the morning rush still sends each person about 2,700 count updates in six minutes, because every event goes to everyone who can read the post. Sending counts only to sockets that say which posts they show (a client change) would cut most of the rest.
2. **Lighten the dispatcher (B2).** Keep connected people's roles and memberships in memory (refreshed on `membership.changed` and role changes) instead of reading them for every batch, work out each group's audience once per batch rather than per event, and let a wake gather writes for a few tens of milliseconds so batches merge more.
3. **Pool size on the NAS (B4).** Pool exhaustion now answers `503` (above); whether 20 connections and a 5 s wait suit the N100 is for a run against staging.
4. **Counts counted on every read (B6).** Keep each post's seen and reaction counts in the post's row (or a counts table), updated with the view or reaction, instead of counting rows for every page.
5. **A year of data.** The sample organisation has a month of content (1,500 posts, 8,000 comments). Run the test again with ten times that before 1.0: B5 only showed because 11,000 comments were already enough to see a whole-table walk.
6. **Run it against staging** once someone can give the tool the staging database safely (above), and compare with these numbers.
