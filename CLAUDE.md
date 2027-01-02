# Beacon: notes for coding agents

Beacon is an original, self-hosted company communications platform: groups, feeds, announcements, chat, a people directory and admin governance, for web, iOS and Android.

Read before working:
- `docs/plans/2026-12-30-beacon-design.md`: architecture and decisions
- the current plan in `docs/plans/`, especially its **Contracts** table
- `docs/research/`: feature priorities and roles, Spectrum 2, client and backend stacks

## Environment (owner's Mac)
- Run `source scripts/dev/env.sh` first, in every shell. It puts Node 26 LTS (`~/.local/node26`) and Rust (`~/.cargo`) on PATH, and works around Docker config access in sandboxes.
- Don't install anything with Homebrew (its prefix isn't writable), don't install global npm packages, and don't use `sudo`. Use npm workspaces (no pnpm or yarn).
- **Never run Docker commands** that start, stop, change or enter containers: `docker run`, `exec`, `start`, `stop`, `rm`, `update`, `compose up`/`down`/`run`, `buildx`. That includes running them over ssh on the NAS. Each one waits for the owner's approval. Read-only `docker ps`, `logs` and `inspect` are fine.
- **Development and test Postgres** is always on at `localhost:5432`, from `deploy/compose.dev.yaml` with `restart: unless-stopped`. The owner starts it once with `docker compose -f deploy/compose.dev.yaml up -d`. Every agent shares it: `#[sqlx::test]` gives each test its own temporary database, so nobody needs a container of their own. Don't use or drop databases you didn't create. If it isn't reachable, stop and say so; don't start a container.
- **Dev browser for screenshots.** The same compose file runs a headless browser (service `browser`, Playwright at `ws://127.0.0.1:3300/`), because no browser can start in the agents' macOS sandbox. `node scripts/dev/screenshot.mjs <url>` saves full-page screenshots at 390, 768 and 1280 px; look at them with the Read tool. Every layout change gets checked this way, against `docs/ui/layout-rules.md`. If the browser isn't reachable, say so; don't start it yourself.
- **SQL by hand** (inspecting, seeding, `EXPLAIN ANALYZE`): there's no psql here, and `docker exec … psql` is off limits. Use `cargo run -q -p beacon-devtools --bin sql -- "<SQL>"`, which reads `DATABASE_URL` and also accepts SQL on standard input. Point `DATABASE_URL` at your own scratch database (create it with the tool first).
- **Deploying to the NAS** goes through `scripts/deploy-nas.sh` or the NAS auto-updater (a new release on `main`), never through hand-typed Docker commands.
- The NAS (staging, linux/amd64): connection settings are in `~/.config/beacon/nas.env`. Touch only Beacon's stack in `/volume1/docker/beacon-staging`; the NAS also runs the owner's other apps.

## Layout
`crates/` Rust workspace · `apps/web` · `apps/mobile` · `packages/{api,core,realtime,tokens,ui-native,i18n}` · `deploy/` · `scripts/` · `docs/` · `fonts/`

## Commands
- Rust: `cargo fmt --all`, `cargo clippy --all-targets -- -D warnings`, `cargo test`. Database tests are skipped unless `DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon` is set; with it, each test gets its own temporary database (`#[sqlx::test]`).
- TypeScript: `npm install`, `npm run typecheck`, `npm test`, `npm run build:web`, `npm run dev:web`
- After changing API types: `UPDATE_CONTRACTS=1 cargo test -p beacon-server --test openapi_drift`, then regenerate `packages/api`.

## Git
- **Branches.** `main` holds releases only (tagged `vX.Y.Z`, auto-deployed to the NAS). `develop` is for integration. Work on `feature/<codename>-<topic>` (for example `feature/adhara-link-preview-client`) branched from `develop`; hotfixes on `hotfix/X.Y.Z` from `main`.
- **No direct commits.** Never commit straight to `main` or `develop`: work on a feature branch and merge with `--no-ff`. The one sanctioned exception is `scripts/release.sh`, whose `chore(release): vX.Y.Z` commit goes straight onto develop before it is merged into main.
- **Commits.** Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`, `refactor:`, `test:`). Keep them small and push after each.
- **Staging.** Stage explicit paths; never `git add -A` or `git add .`.
- **Worktrees.** Remove a branch's worktrees, yours and your subagents', as soon as it's merged into `develop` (the owner, 2027-01-01). Each holds its own `target/` and `node_modules`, and finished ones once filled the Mac's disk to 99%.
- **History.** Never force-push or rewrite `main` or `develop`.
- **Lockfile conflicts.** If `package-lock.json` conflicts on merge, take `develop`'s copy, re-run `npm install` and commit.
- **Releases.** Only through `scripts/release.sh X.Y.Z`, which bumps `VERSION` and every manifest, updates the changelog and tags, then pushes develop, main and the tag in one atomic push.
- **Cadence: one feature per release.** Once a feature is reviewed and green, merge it into `develop` and release it straight away (a patch bump); the NAS picks it up. No release waits for another feature, and there are no multi-track milestone batches. Plan work as small vertical slices (server, web, mobile), and split big or risky work into dark server-first releases followed by UI releases.
- **Codenames, not versions, for planning.** Every queue item has a codename, a navigational star (design doc section 10: the queue, the list of names and the rules). Plans, branches and board rows use the codename. A version number is attached only when the item ships, and it's recorded in the queue's "Released as" column.

## Working in parallel
- **Two agents.**
  - **Martin**, the coordinator, keeps the feature queue (design doc section 10), reviews, merges into `develop` and releases, and leads the features on Martin's list. Track agents that Martin starts work under Martin's name.
  - **Aston** leads whole features too, server included (the owner, 2027-01-01), and still owns the UI building blocks: the web app shell, shared custom web components, `packages/ui-native` and `packages/tokens`.
  - Who leads which queue item, and how a feature is built (plan, TDD, contracts, gate, review, merge), is on the claims board under "Who leads what" and rule 10.
- **Claims board.** `CLAIMS.md` on the `coordination` branch says who is working on what right now. Read it before starting: `git fetch origin coordination && git show origin/coordination:CLAIMS.md`. Claim your work there before writing code, and don't start anything that overlaps someone else's claim. The board explains how to edit it.
- **Commit trailer.** Both agents commit as the owner, so end every commit message with `Agent: Martin` or `Agent: Aston`.

## Product rules
- **Design.**
  - Adobe Spectrum 2 throughout. Read `docs/ui/spectrum-playbook.md` before any UI work.
  - S2 first: use an S2 component, or compose S2 components; build custom only for a documented gap (the playbook says what to document).
  - Web: use React Spectrum S2 components and its style macro; no other CSS frameworks; custom pieces go on React Aria Components.
  - Mobile: use `packages/ui-native`, themed from `packages/tokens`.
- **Typography.**
  - Switzer for text of 14px and up; Geist Mono for 12px and below (metadata, helper text, code, values); never below 11px.
  - Switzer files are local-only (licence pending), so every build must work without them.
- **No third-party calls at runtime.** No CDNs, web fonts, analytics or trackers. S2's Adobe font loader is stubbed out, and the web build fails if `typekit` appears in its output.
- **Security.**
  - No secrets in git; use rustls (no OpenSSL).
  - Validate every input; permission checks live in the policy module; every admin action is audited.
- **Content.** Posts, comments and messages use "Beacon Markdown" (see the design doc). Never render raw HTML from users.
- **Accessibility.** WCAG 2.2 AA: every interactive element works with keyboard and screen readers.
- **Testing.** TDD. Rust integration tests run against real Postgres; TypeScript uses Vitest. Keep all checks green before pushing.
