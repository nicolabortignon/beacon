# Beacon

Self-hosted company communications: groups, feeds, announcements, chat and a people directory, for organisations of up to a few thousand people.
- **Apps:** web, iOS and Android.
- **Server:** written in Rust, on PostgreSQL.
- **Deployment:** a single `docker compose up`.

**Status:** early development, before 0.1. See the [system design](docs/plans/2026-12-30-beacon-design.md) and the [feature priorities](docs/research/workplace-features.md).

## Repository

| Path | Contents |
|---|---|
| `crates/` | Rust server |
| `apps/web` | Web app (React, Spectrum 2) |
| `apps/mobile` | iOS and Android app (Expo) |
| `packages/` | Shared TypeScript packages |
| `deploy/` | Docker image, Compose files, NAS updater |
| `scripts/` | Developer environment, releases, NAS deploys |
| `docs/` | Research, plans, operations |
| `fonts/` | Typefaces ([details](fonts/README.md)) |

## Type

- **Switzer** for text of 14px and above: body, headings, UI labels.
- **Geist Mono** for text of 12px and below: metadata, helper text, code and values.
- Nothing smaller than 11px.
- Fall back to the system UI font when Switzer isn't installed.

## Development

```sh
source scripts/dev/env.sh                          # Node 26 LTS + Rust on PATH
npm install                                        # JavaScript workspaces
docker compose -f deploy/compose.dev.yaml up -d    # Postgres for development
DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon cargo test   # server tests, incl. database tests
npm run dev:web                                    # web app on http://localhost:5173
```

`npm run dev:web` sends `/api` to a server on port 8080. To run one that also serves the built web app:

```sh
npm run build:web
BEACON_DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon BEACON_BIND=127.0.0.1:8080 \
  BEACON_WEB_DIR=apps/web/dist BEACON_MEDIA_DIR=.data/media BEACON_LOG_FORMAT=pretty \
  cargo run -p beacon-server
```

The server won't start without `BEACON_MEDIA_DIR`, where it keeps uploads. The command sets it explicitly, to the checkout's git-ignored `.data/media`. `scripts/dev/env.sh` exports the same directory, so in a shell that has sourced it you can leave that setting out.

## Running the server

`beacon-server` serves the API and the web app. It reads these environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `BEACON_DATABASE_URL` | none | Postgres URL. Without it the server starts but reports that it isn't ready. |
| `BEACON_BIND` | `0.0.0.0:8080` | Listen address |
| `BEACON_WEB_DIR` | `/app/web` | The built web app (`apps/web/dist` in development) |
| `BEACON_MEDIA_DIR` | none | Required to serve: the directory for uploaded photos and files and for link-preview images, such as a volume's mount point (`.data/media` in development). The server creates it if it can, and refuses to start when it's unset or can't be written to; `/api/ready` also answers 503 while it can't be written to. Other commands, such as `setup-token`, don't need it. |
| `BEACON_PUBLIC_URL` | none | Optional: where people reach Beacon, such as `https://beacon.example.com` (see below) |
| `BEACON_TRUSTED_PROXIES` | none | Reverse proxies whose `X-Forwarded-For` and `X-Forwarded-Proto` headers are believed: addresses or CIDR ranges separated by commas, such as `172.18.0.2` or `10.0.0.0/8`. Without it those headers are ignored, and rate limits and the signed-in devices list use the connecting address. |
| `BEACON_UPLOAD_MAX_MB` | `100` | The largest upload, in MiB: a whole number from 1 to 2048 (see [Limits](#limits)) |
| `BEACON_MEDIA_WORKER` | next to the server | The media worker, `beacon-media-worker`, which reads and decodes every image in a process of its own, under memory and time limits. By default it's the file of that name in the server executable's directory (`/app` in the image; `target/debug` or `target/release` when built with cargo). The server checks it before it starts listening, and refuses to start if it's missing, if others can change its file, or if it isn't contained. Run Beacon as its container's first process (no `init: true`): the server refuses to start if a worker could read the first process's environment. |
| `BEACON_MEDIA_WORKER_MEMORY_MB` | `1024` | The most address space a media worker gets, in MiB: a whole number from 256 to 4096. Each worker gets what its image needs (its file, its decoded size and 128 MiB), up to this; the default is above anything the image limits let through. Enforced on Linux; macOS ignores it. |
| `BEACON_LINK_PREVIEWS` | `on` | `on`, or `off` to fetch no link previews and show none |
| `BEACON_LINK_PREVIEW_DENY` | none | Addresses link previews never fetch from, on top of the built-in rules, which allow only public addresses on ports 80 and 443: addresses or CIDR ranges separated by commas, such as `203.0.113.7` or `198.51.100.0/24`. List the organisation's own public address, so a preview can't come back into the LAN through the router. |
| `BEACON_LOG` | `info` | Log filter, such as `info,beacon_server=debug` |
| `BEACON_LOG_FORMAT` | `json` | `json`, or `pretty` for development |
| `BEACON_GIT_SHA` | `dev` | The commit `/api/health` reports (set when the image is built) |
| `BEACON_SAMPLE_DATA` | `off` | `on` lets owners add sample data (see below). For staging and demos only; the NAS staging stack turns it on. |
| `BEACON_HSTS_MAX_AGE` | none | HSTS: seconds (0 to 63072000) browsers should reach Beacon over HTTPS only. `Strict-Transport-Security` is sent only when this is set, on requests Beacon takes to be HTTPS (an `https` `BEACON_PUBLIC_URL`, or a trusted proxy's `X-Forwarded-Proto`); a browser reaching the plain-HTTP port directly ignores it there. HSTS covers every port of the host name, so set it only when Beacon has a host name of its own. Start with `300`, then raise it (a year is `31536000`); `0` tells browsers to forget it. |

Blank values count as unset. The server refuses to start with a value it can't use, and says which.

Behind a reverse proxy, set `BEACON_TRUSTED_PROXIES` to the proxy's address, and usually `BEACON_PUBLIC_URL` too.

`BEACON_PUBLIC_URL` is an origin, without a path. When it's set:
- Requests from the web app that change something are accepted when their `Origin` header exactly matches it (scheme, host and port), even if the proxy rewrites the `Host` header. Without it, the `Origin` must match the `Host` the request was sent to.
- Invite links start with it. Without it, they use the address of the request that created the invite.
- Session cookies are `Secure` when it's an `https` URL. Without it, they're `Secure` only when a trusted proxy sends `X-Forwarded-Proto: https`.

### Sample data

With `BEACON_SAMPLE_DATA=on`, owners can fill Beacon with a made-up organisation from **Admin > Sample data**, to try it out or show it to others: 50, 300 or 3,000 people with job titles, departments, cities and one reporting tree; department, interest and secret groups; and posts from the last 30 days with comments, reactions, polls and views. It's the same every time (a fixed seed), and 3,000 people take a few seconds.
- Sample people can't sign in: they have no password or identity, and their email addresses end in `@sample.invalid`.
- Removing it deletes every sample person and group and everything they posted. Nothing real is deleted, except what real people did in sample groups or on sample posts: posts, comments, replies, reactions, votes and views, and memberships of and requests to join sample groups. Real posts and comments that mention a sample person stay as they are.
- Adding and removing are audited (`sample_data.added`, `sample_data.removed`), one at a time. The removal's entry counts sample and real rows apart, and names the real posts and comments that went, with their authors (up to 500 of each).

Off (the default), its endpoints answer 404. See `docs/plans/2027-01-01-sample-data.md`.

### First-run setup

A new Beacon has no organisation until someone completes setup at `/setup`. Setup asks for a one-time setup token, so nobody else on the network can claim the server:
- While setup is incomplete, the server logs a new token at startup, in the `setup_token` field.
- `beacon-server setup-token` prints a new token, which replaces any earlier one. It needs `BEACON_DATABASE_URL`. It prints only the token on stdout, so scripts can capture it, and it fails once setup is complete.

```sh
BEACON_DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon cargo run -p beacon-server -- setup-token
```

### Limits

Each person is limited as below, over a sliding minute. Past a limit, the server answers `429` with a `Retry-After` header. Sign-in, setup and accepting invites have limits of their own.

| What | Limit per person |
|---|---|
| Creating posts, comments and groups, together | 20 a minute |
| Editing posts | 30 a minute |
| Reactions and poll votes, set or taken back | 120 a minute |
| Reporting which posts they've seen | 60 a minute |
| Uploads | 30 a minute |
| Link previews | 30 a minute |

Uploads and images:
- An upload is one file, of at most `BEACON_UPLOAD_MAX_MB` MiB (100 by default); a bigger one gets `413`. Uploads get `507` when they would leave the media directory's volume with less than 2 GiB free, counting the uploads in progress.
- A post can have up to 10 photos and files, or a poll, not both.
- JPEG, PNG, GIF and WebP files are images: the server decodes each one and stores it again, with no metadata but its colour profile. It refuses images over 64 megapixels or 16,384 pixels on a side, GIFs over 1,000 frames or 250 megapixels across all frames, image files over 128 MiB (whatever `BEACON_UPLOAD_MAX_MB` allows), and images that take over 15 seconds to process. Each image is read and decoded in a separate process, `beacon-media-worker`, which gets an empty environment, no open files but its input and output, and limits on memory, CPU time and wall-clock time; on Linux it also can't grow files, start processes or look into other processes. An image that crashes it or runs it out of a limit is refused (`422`), and the server carries on. It runs as the server's user, though, so a worker taken over by a decoder bug could still read or delete what that user can (media files among them) and reach the network; `docs/plans/2027-01-01-gienah-image-sandbox.md` lists what's left. Other files are stored as uploaded and only ever served as downloads.
- The server processes at most 2 images at once, uploads and link-preview images alike, within 768 MiB of memory as it estimates it: each image's decoded size, from its header, plus its file. If you give the server a memory limit, leave room for that on top of what it uses otherwise.

## Branches and releases

| Branch | Purpose |
|---|---|
| `main` | Released versions only (tagged `vX.Y.Z`), deployed automatically to the staging NAS |
| `develop` | Integration |
| `feature/*` | Day-to-day work |

Versions follow SemVer, starting at 0.0.1. Releases are cut with `scripts/release.sh`. Before each release, run `scripts/security/audit-deps.sh` (npm's and RustSec's advisories for the dependencies; the Rust check runs in a throwaway container) and act on what it finds. See [CLAUDE.md](CLAUDE.md) for the full conventions.
