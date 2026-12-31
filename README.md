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

## Branches and releases

| Branch | Purpose |
|---|---|
| `main` | Released versions only (tagged `vX.Y.Z`), deployed automatically to the staging NAS |
| `develop` | Integration |
| `feature/*` | Day-to-day work |

Versions follow SemVer, starting at 0.0.1. Releases are cut with `scripts/release.sh`. See [CLAUDE.md](CLAUDE.md) for the full conventions.
