# Build, deploy and release system

> Research for Beacon, 2026-12-30. Finalises §8 of `docs/plans/2026-12-30-beacon-design.md` and Track D of `docs/plans/2026-12-30-v0.0.1-walking-skeleton.md`.
> Every fact was checked against a live source on 2026-12-30 and is cited inline.
> - **[verified]**: official docs or a primary source.
> - **[community]**: third-party reports.
> - **[estimate]**: my own extrapolation.
> - **[unverified]**: could not be confirmed.
> §8 lists where this changes the current plan. §9 lists open questions.

---

## 0. Summary

| Area | Recommendation |
|---|---|
| Image | One multi-stage Dockerfile. The SPA and Rust stages run on `$BUILDPLATFORM`. Rust cross-compiles to `x86_64-unknown-linux-musl` with cargo-zigbuild. Dependencies are cached with cargo-chef 0.1.79 plus BuildKit cache mounts for the registry. mimalloc is the allocator. Runtime is `gcr.io/distroless/static-debian13:nonroot` (static ffmpeg copied in later). The amd64 stage has no `RUN`, so the Mac never emulates. |
| Attestations | Build with `--provenance=false --sbom=false` on both machines. |
| Compose | One project per stack: `postgres:18-trixie` and `beacon`. `restart: always`, healthchecks, `depends_on: service_healthy`, log rotation, file-based secrets. Postgres data on a named volume mounted at **`/var/lib/postgresql`** (18+ layout). Media and backups as bind mounts under `/volume1/docker/…`. |
| Stacks on the NAS | `beacon-staging` tracks `main` (port 8100). `beacon-preview` takes manual pushes of any branch and has a disposable DB (port 8101). `beacon-ops` holds the updater, the only container with Docker access. |
| Mac → NAS | `docker save \| gzip \| ssh` into an inbox folder. The updater loads and deploys. No registry. Routine deploys need no docker group or sudoers rule. |
| Updater | Polls `main` with `git ls-remote` over SSH (read-only deploy key, pinned host keys) every 60 s plus jitter. Builds with 2 cargo jobs. One executor handles NAS builds and Mac requests in order. It acts when `main` has moved since it last handled it, not when the running commit differs from `main`. |
| Deploy | Lock → back up (`pg_dump -Fc`) → stop old → migrate (one-shot, new image) → start new → wait for healthy and a matching commit. On failure, restore the dump if migrations ran, then start the previous image. Nothing writes between dump and failure, so this loses no data. |
| Branching | Keep the light git-flow already chosen: `main` (released, tagged, auto-deployed), `develop`, `feature/*`, optional `release/*`, `hotfix/*`. |
| Versions | `VERSION` is the only source. `release.sh` syncs it into the Cargo workspace, npm workspaces and Expo. Each branch adds changelog fragments, compiled into Keep a Changelog at release. Conventional Commits; annotated `vX.Y.Z` tags. |
| CI (optional) | GitHub Actions on Linux runners only (Free plan: $12/month ≈ 2,000 minutes). Cancel superseded runs. No macOS runners. |

---

## 1. Container image

### 1.1 Cross-compiling to linux/amd64 from an arm64 Mac without QEMU

**Docker's guidance [verified]** ([multi-platform builds](https://docs.docker.com/build/building/multi-platform/))
- Docker describes three strategies: QEMU emulation, native builder nodes, and cross-compilation.
- It warns that emulation can be much slower for compute-heavy work such as compiling.
- `FROM --platform=$BUILDPLATFORM` pins a stage to the builder's native architecture.

**How that applies here**
- **On the Mac:** the Node and Rust stages run as arm64 and emit amd64 output. The final stage is amd64 but only runs `COPY`, so nothing executes under emulation. Any `RUN` in the final stage (for example `apt-get install ffmpeg` on a Debian base) would bring emulation back, so avoid it.
- **On the NAS:** `BUILDPLATFORM` and `TARGETPLATFORM` are both amd64, and the same Dockerfile builds natively.

**cargo-zigbuild or tonistiigi/xx**

| | cargo-zigbuild (planned) | tonistiigi/xx (fallback) |
|---|---|---|
| How | Uses Zig as the cross C compiler and linker. Can pin a glibc version with a target suffix such as `.2.17`. Musl targets give fully static binaries; static glibc is unsupported ([README](https://github.com/rust-cross/cargo-zigbuild)) [verified] | `xx-cargo` sets up the target triple, pkg-config and the C compiler. Needs clang and lld on the build platform ([README](https://github.com/tonistiigi/xx)) [verified] |
| With cargo-chef | `cargo chef cook … --zigbuild --target …` works; [vladkens.me](https://vladkens.me/fast-multi-arch-docker-for-rust/) uses exactly that [community] | Call `xx-cargo` for both cook and build |
| Measured | Compared with QEMU, that author's first multi-arch build fell from about 50 to 13 min, and a code-only update from 7 to 3 min ([vladkens.me](https://vladkens.me/fast-multi-arch-docker-for-rust/)) [community] | n/a |

**Recommendation:** keep cargo-zigbuild. Switch to xx only if a C dependency won't build under zig.

**musl or glibc.** Keep musl, as planned.
- Musl gives a static binary that runs on `distroless/static`. A static ffmpeg later fits the same base.
- The known catch is musl's malloc, which serialises threads. In one measurement a service ran slower on 4 cores than on 2 until mimalloc replaced the allocator ([uptimepage.dev](https://uptimepage.dev/blog/rust-musl-vs-glibc-malloc)) [community]. The plan already uses mimalloc.

**TLS crypto provider.** Stay on aws-lc-rs.
- rustls 0.23.48 marked its `ring` provider deprecated for lacking post-quantum support ([issue citing it](https://github.com/fishloa/rust-broadcast/issues/5317)) [community].
- Non-FIPS `aws-lc-sys` on Linux needs only a C/C++ compiler: no CMake, Go or bindgen ([aws-lc-rs requirements](https://aws.github.io/aws-lc-rs/requirements/linux.html)) [verified].
- It should therefore build with zig as the C compiler. **Prove this on day one** by building the full dependency set for amd64 on the Mac [unverified].

**Toolchain**
- Rust 1.101.0 was released 2026-12-24 ([Rust blog](https://blog.rust-lang.org/releases/)) [verified].
- Since 1.90, `x86_64-unknown-linux-gnu` links with LLD by default ([1.90 notes](https://blog.rust-lang.org/2025/09/18/Rust-1.90.0/)) [verified]. That only matters for native glibc builds; with zigbuild, zig does the linking.

### 1.2 Caching

**cargo-chef [verified]** ([README](https://github.com/LukeMathWalker/cargo-chef); current version 0.1.79, [image tags](https://hub.docker.com/r/lukemathwalker/cargo-chef/tags))
- A `planner` stage writes `recipe.json`. `cook` builds the dependencies in their own layer, which stays cached until the dependencies change.
- Every stage must use the same Rust version.
- `cook` and `build` must run from the same directory.

**BuildKit cache mounts**
- Use them for the cargo registry and git directories (`/usr/local/cargo/registry`, `/usr/local/cargo/git`, with `sharing=locked`) and for `/root/.npm`.
- Don't put `target/` in a cache mount when using cargo-chef: the cooked dependencies must live in the image layer to be reused. The cargo-chef README doesn't discuss cache mounts; this is my reasoning.

**SQLx offline [verified]** ([sqlx-cli README](https://github.com/launchbadge/sqlx/blob/main/sqlx-cli/README.md))
- Compile-time query macros need either a live database or a committed `.sqlx` directory.
- Run `cargo sqlx prepare --workspace` and commit the result. Set `SQLX_OFFLINE=true` in the Dockerfile so the build never tries a database.
- `cargo sqlx prepare --check` fails when `.sqlx` is stale. Run it in CI or in `release.sh`.

**`rust-toolchain.toml`.** With a pinned toolchain file, rustup downloads the listed components (rustfmt, clippy) inside the build. Setting `ENV RUSTUP_TOOLCHAIN=<image version>` in the build stages avoids this. This is my reasoning: check the build log for component downloads.

### 1.3 Runtime base image

| Option | Notes |
|---|---|
| **`gcr.io/distroless/static-debian13:nonroot`** (recommended) | Distroless is now based on Debian 13. The README lists `static`, `base`, `cc` and others, each with `latest`, `nonroot`, `debug` and `debug-nonroot` tags, and says tags not listed are deprecated and no longer updated ([README](https://github.com/GoogleContainerTools/distroless)) [verified]. **So the plan's `static-debian12` should change.** Use `:debug-nonroot` (busybox shell) only for troubleshooting. |
| `cgr.dev/chainguard/static` | Free tier recommends `:latest` / `:latest-glibc` or pinning by digest. Single `nonroot` user, UID 65532 ([Chainguard](https://images.chainguard.dev/directory/image/static/overview)) [verified]. Fine, but pin by digest. |
| `alpine` | Has a shell, useful for debugging, but adds surface. Not needed with a static binary. |
| `debian:trixie-slim` + apt ffmpeg | Large, and the `RUN apt-get` would be emulated on the Mac. Avoid. |

**Running as non-root.** Set `USER 65532:65532` explicitly (numeric), so it doesn't depend on how the base names its user. Bind-mounted writable directories (media) must be owned by 65532 on the host.

**ffmpeg later (P1)** ([wader/static-ffmpeg](https://github.com/wader/static-ffmpeg)) [verified]
- `mwader/static-ffmpeg` ships hardened, static PIE `/ffmpeg` and `/ffprobe` binaries for amd64 and arm64.
- Copy them in with `COPY --from=mwader/static-ffmpeg:<pinned> /ffmpeg /ffprobe /usr/local/bin/`. This works in `distroless/static` and needs no `RUN`.
- No hardware acceleration. The README also advises running the binaries as non-root on untrusted input.
- Check which codecs and licences you ship before distributing the image outside the company [unverified].

### 1.4 Labels, health check, attestations

**OCI labels** ([image-spec annotations](https://github.com/opencontainers/image-spec/blob/main/annotations.md)) [verified]
- Set `org.opencontainers.image.version`, `.revision` (full SHA), `.created` (must be RFC 3339), `.source`, `.title`, and `.licenses` once decided.
- Add a custom `io.beacon.build.source=mac|nas` to show which path built the running image.
- Put the `ARG`s and `LABEL`s at the end of the runtime stage so they don't invalidate earlier layers.

**HEALTHCHECK** ([reference](https://dockerbuild.com/reference/healthcheck)) [community]
- Use the exec form `CMD ["/app/beacon-server","healthcheck"]`, since distroless has no shell.
- `--start-interval` needs Engine 25+. The NAS has 29.6.2, so it's fine.

**Attestations** ([Docker docs](https://docs.docker.com/build/metadata/attestations/)) [verified]
- buildx adds minimal provenance by default.
- With the `docker` driver, attestations need the containerd image store; the classic store can't hold image indexes.
- Disable them with `--provenance=false --sbom=false` or `BUILDX_NO_DEFAULT_ATTESTATIONS=1`.
- On Docker 29 hosts that use the containerd store, the default attestation also changes the image ID on every build, so Compose recreates unchanged containers ([report](https://homelabfixlog.com/blog/docker-29-compose-build-new-image-id-provenance-snapshot-not-found/)) [community].
- Disable attestations on both machines. That also keeps `docker save` → `docker load` simple when the NAS uses the classic store.

### 1.5 Build time and memory

**Relative speed.** The N100's multi-core throughput is about one eighth to one ninth of the M3 Max: Geekbench 6 multi-core 2,314 vs 21,164, Cinebench R23 2,921 vs 24,002 ([topcpu.net](https://www.topcpu.net/en/cpu-c/intel-processor-n100-vs-apple-m3-max)) [community numbers].

**Expected build times [estimate]** (measure on day one and record in `docs/ops/nas.md`)

| | Mac (Docker Desktop) | N100, 2 jobs |
|---|---|---|
| Clean build | 3–6 min | 25–45 min |
| Code-only change (cached dependency layer) | 1–2 min | 4–10 min, mostly compiling workspace crates and linking |

**Memory on the N100**
- 8 GB is shared by UGOS, Postgres and the running app.
- Start with `CARGO_BUILD_JOBS=2`. Avoid fat LTO (use `lto = "thin"` or none) and keep `debug = false`. Try 3 jobs if there's no OOM.
- The DXP2800 has one DDR5 SO-DIMM slot: 8 GB stock, 16 GB official maximum. 32 GB is vendor-certified but not endorsed by UGREEN ([nasdrives.ca](https://nasdrives.ca/ugreen-nasync-dxp2800/)) [community]. **A 16 GB module is the cheapest fix if builds OOM.**

**Docker Desktop memory.** Its VM has 8 GB. Raise it to 12–16 GB (Settings → Resources) for parallel rustc and zig linking [estimate].

### 1.6 Dockerfile sketch (`deploy/Dockerfile`)

```dockerfile
# syntax=docker/dockerfile:1
ARG RUST_VERSION=1.101.0
ARG NODE_VERSION=26

# --- SPA: output is platform-independent, so always build natively ---
FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-alpine AS web
WORKDIR /src
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
COPY packages/api/package.json packages/api/          # one line per workspace the web needs (or COPY --parents)
RUN --mount=type=cache,target=/root/.npm npm ci
COPY . .
RUN npm run build -w @beacon/web

# --- Rust toolchain on the build platform ---
# (lukemathwalker/cargo-chef:0.1.79-rust-1.101.0-slim-trixie is an alternative base that already has cargo-chef)
FROM --platform=$BUILDPLATFORM rust:${RUST_VERSION}-slim-trixie AS chef
ARG RUST_VERSION
ENV RUSTUP_TOOLCHAIN=${RUST_VERSION}
RUN rustup target add x86_64-unknown-linux-musl aarch64-unknown-linux-musl
# Install a pinned Zig (official tarball with SHA-256 check, or the `ziglang` wheel) and pinned tools:
RUN cargo install --locked cargo-chef@0.1.79 cargo-zigbuild   # pin cargo-zigbuild too
WORKDIR /src

FROM chef AS planner
COPY . .
RUN cargo chef prepare --recipe-path recipe.json

FROM chef AS builder
ARG TARGETARCH
ARG JOBS
ENV SQLX_OFFLINE=true
COPY --from=planner /src/recipe.json recipe.json
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/usr/local/cargo/git,sharing=locked \
    case "$TARGETARCH" in amd64) T=x86_64-unknown-linux-musl;; arm64) T=aarch64-unknown-linux-musl;; *) exit 1;; esac; \
    [ -n "$JOBS" ] && export CARGO_BUILD_JOBS="$JOBS"; \
    cargo chef cook --release --zigbuild --target "$T" --recipe-path recipe.json
COPY . .
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/usr/local/cargo/git,sharing=locked \
    case "$TARGETARCH" in amd64) T=x86_64-unknown-linux-musl;; arm64) T=aarch64-unknown-linux-musl;; esac; \
    [ -n "$JOBS" ] && export CARGO_BUILD_JOBS="$JOBS"; \
    cargo zigbuild --release --locked --target "$T" -p beacon-server && \
    install -D "target/$T/release/beacon-server" /out/beacon-server

# --- Runtime: COPY only, so the amd64 stage never executes on the Mac ---
FROM gcr.io/distroless/static-debian13:nonroot
COPY --from=builder /out/beacon-server /app/beacon-server
COPY --from=web /src/apps/web/dist /app/web
# P1: COPY --from=mwader/static-ffmpeg:<pinned> /ffmpeg /ffprobe /usr/local/bin/
ARG VERSION GIT_SHA BUILD_DATE BUILD_SOURCE=unknown
LABEL org.opencontainers.image.title="Beacon" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${GIT_SHA}" \
      org.opencontainers.image.created="${BUILD_DATE}" \
      org.opencontainers.image.source="https://github.com/<owner>/beacon" \
      io.beacon.build.source="${BUILD_SOURCE}"
ENV BEACON_BIND=0.0.0.0:8080 BEACON_WEB_DIR=/app/web BEACON_LOG_FORMAT=json BEACON_GIT_SHA=${GIT_SHA}
USER 65532:65532
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=30s --start-interval=2s --retries=3 \
  CMD ["/app/beacon-server", "healthcheck"]
ENTRYPOINT ["/app/beacon-server"]
CMD ["serve"]
```

**Notes on the sketch**
- `.dockerignore` must exclude `target/`, `**/node_modules`, `**/dist`, `apps/mobile/{ios,android}` and `.git`. It must **not** exclude `.sqlx/` or `fonts/`.
- The build must succeed without the local-only Switzer files.
- `COPY --parents` keeps workspace paths when copying manifests. It needs a recent Dockerfile frontend; check it works with `# syntax=docker/dockerfile:1` before relying on it [unverified].
- Node 26 has been Active LTS since 2026-10-28 ([Node.js releases](https://nodejs.org/en/about/previous-releases)) [verified]. Corepack is no longer bundled ([summary](https://dev.to/viveks0530/before-you-upgrade-to-nodejs-26-dates-removals-and-five-checks-2hgj)) [community]. That doesn't affect npm workspaces.

---

## 2. Docker Compose (app + PostgreSQL)

### 2.1 Services

**Health and start order**
- Postgres: `pg_isready` healthcheck every 5 s.
- beacon: `depends_on: postgres: condition: service_healthy`, plus the image's HEALTHCHECK.
- Deploys run `docker compose up -d --wait --wait-timeout 180`, which blocks until services are running or healthy ([compose up](https://docs.docker.com/reference/cli/docker/compose/up/)) [verified].

**Restart policy: `always` on the NAS**
- `unless-stopped` doesn't restart a container that was stopped before the daemon restarted ([restart values](https://docs.docker.com/reference/compose-file/services/)) [verified].
- UGOS firmware updates stop every app service and reboot ([hostwarden notes](https://git.pwlski.de/hostwarden/hostwarden/src/commit/3bf233fb9e773c10b0cf8e72897ddda97acdbffc/rules/appliance/ugos.md)) [community]. Whether that counts as a "stop" for Docker is unknown [unverified].
- `always` is the safe choice. Pause the updater with a hold file (§5.5), not by stopping it.

**Other settings**
- `init: true` on beacon: cheap insurance once it spawns ffmpeg children.
- `stop_grace_period`: 30 s for beacon (WebSocket drain), 60 s for Postgres.
- Logging: `json-file` with `max-size: 10m`, `max-file: 5` so logs can't fill the NAS.
- Ports: publish only beacon. Postgres stays on the internal network; use `docker compose exec` for maintenance.
- Set a top-level `name:` in every compose file. Project names then don't depend on the working directory, which matters because the updater runs compose from elsewhere.

### 2.2 Named volumes or bind mounts on `/volume1`

| Data | Recommendation | Why |
|---|---|---|
| Postgres data | **Named volume** (`pgdata`) mounted at `/var/lib/postgresql` | Avoids UID and ACL issues on UGOS shared folders. Keeps live database files away from file-level backup and indexing tools, which can't copy a running cluster consistently. Protect it with logical dumps. If you want snapshot protection on a Btrfs volume, a bind mount at the same path is acceptable: a snapshot is crash-consistent and Postgres recovers from that. |
| Media | Bind mount `./data/media` → `/data/media`, owned by `65532:65532` | Visible to NAS backup tools; the app writes as 65532 |
| Backups | Bind mount `./backups` | Dumps land in the shared folder, where UGOS backup and sync jobs can copy them off the NAS |

- The engine's data root, where named volumes live, is usually `/volume1/@docker` ([hostwarden](https://git.pwlski.de/hostwarden/hostwarden/src/commit/3bf233fb9e773c10b0cf8e72897ddda97acdbffc/rules/appliance/ugos.md)) [community]. Confirm with `docker info`.
- Snapshots exist only on Btrfs volumes (same source).

### 2.3 Environment and secrets

- **`.env`** (per stack, mode 600): non-secret interpolation only: `BEACON_IMAGE_TAG`, `BEACON_HOST_PORT`, `COMPOSE_PROJECT_NAME`.
- **Compose `secrets:` without Swarm**: a file secret is a read-only bind mount of the host file. `uid`, `gid` and `mode` are ignored, so the file keeps its host owner and mode. A non-root container user can't read a host file with mode 600 ([tested write-up](https://dev.to/pavel-hostim/docker-compose-secrets-without-swarm-what-actually-happens-tested-on-compose-v55-38li)) [community].
  - Put the secret files in `secrets/` with mode 700, owned by the NAS user, and give each file mode 444.
  - The directory keeps other host users out. Inside the container only the file itself is mounted, so the directory's mode doesn't apply.
- **Postgres** reads `POSTGRES_PASSWORD_FILE` (also `_USER`, `_DB`, `_INITDB_ARGS`) ([image README](https://github.com/docker-library/docs/blob/HEAD/postgres/README.md)) [verified].
- **Beacon** should accept `BEACON_DATABASE_URL_FILE`. The design already says env or `*_FILE`.

### 2.4 PostgreSQL version and the major-upgrade story

**Current versions [verified]**
- The official image lists 19 (19.0, `latest`), 18 (18.7), 17, 16 and 15. The default variant is `trixie`; `bookworm` and `alpine3.25` also exist ([README](https://github.com/docker-library/docs/blob/HEAD/postgres/README.md)).
- PostgreSQL 19 was released 2026-11-19 ([announcement](https://pg.ddx.io/m/pgsql-announce/179509743099.855213.9406244346618599085@wrigleys.postgresql.org/)).

**The 18+ layout change [verified]**
- From 18, `PGDATA` is `/var/lib/postgresql/<major>/docker` and the declared volume is `/var/lib/postgresql`. Mount the parent directory, not `/data`.
- The README notes this layout allows the faster `pg_upgrade --link` when the whole of `/var/lib/postgresql` is mounted.
- UGREEN's own Postgres guide still maps `./data:/var/lib/postgresql/data` with an untagged `postgres` image ([UGREEN KB](https://support.ugnas.com/detail/article/en-US/468)). That now pulls 19 and mounts the wrong path. **Don't copy it.**

**Decision.** Use `postgres:18-trixie` (pinned major) now. Before real data exists (around 0.1.0), decide between staying on 18 and moving to 19 once 19 has a few minor releases. Until real data exists, changing major version just means dropping the volume.

**Later upgrades**
1. **Dump and restore** (`pg_dumpall` into a fresh volume on the new major). Simplest, and fine for a few GB.
2. **[pgautoupgrade](https://hub.docker.com/r/pgautoupgrade/pgautoupgrade)** [verified]:
   - Runs `pg_upgrade --link` in place. It lists support for 9.5–19.
   - Has a `-trixie` variant for Debian-based data.
   - `PGAUTO_ONESHOT=yes` upgrades and exits.
   - Its README insists on a backup first and on mounting `/var/lib/postgresql` for 18+.

**Minor updates.** Re-pull the pinned major tag monthly, after a backup. `beaconctl pg-update` does `pull` + `up -d postgres`.

### 2.5 Compose sketch (`deploy/nas/staging/compose.yaml`; preview is identical except name and port)

```yaml
name: beacon-staging
services:
  postgres:
    image: postgres:18-trixie
    restart: always
    environment:
      POSTGRES_USER: beacon
      POSTGRES_DB: beacon
      POSTGRES_PASSWORD_FILE: /run/secrets/postgres_password
    secrets: [postgres_password]
    volumes:
      - pgdata:/var/lib/postgresql          # 18+: the parent, not .../data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U beacon -d beacon"]
      interval: 5s
      timeout: 3s
      retries: 10
      start_period: 20s
    stop_grace_period: 60s
    shm_size: 256mb
    logging: { driver: json-file, options: { max-size: 10m, max-file: "5" } }

  beacon:
    image: beacon:${BEACON_IMAGE_TAG:?written by beaconctl}
    restart: always
    init: true
    depends_on:
      postgres: { condition: service_healthy }
    environment:
      BEACON_DATABASE_URL_FILE: /run/secrets/database_url
    secrets: [database_url]
    ports: ["${BEACON_HOST_PORT:-8100}:8080"]
    volumes:
      - ./data/media:/data/media
    read_only: true
    tmpfs: [/tmp]
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    stop_grace_period: 30s
    logging: { driver: json-file, options: { max-size: 10m, max-file: "5" } }

secrets:
  postgres_password: { file: ./secrets/postgres_password }
  database_url:      { file: ./secrets/database_url }
volumes:
  pgdata: {}
```

---

## 3. Getting images from the Mac to the NAS

| | `docker save \| ssh \| docker load` | Registry (`registry:2`) on the NAS via SSH tunnel | `docker pussh` (unregistry) |
|---|---|---|---|
| **What moves** | The whole image every time. Beacon is roughly 30–50 MB uncompressed, 15–25 MB gzipped; add tens of MB once static ffmpeg arrives [estimate]. About 1–3 s on gigabit LAN. | Only changed layers, usually the app layer | Only missing layers, "like rsync" ([README](https://github.com/psviderski/unregistry)) [verified] |
| **NAS side** | Nothing extra. `docker load` reads gzip, bzip2, xz or zstd from stdin ([docs](https://docs.docker.com/reference/cli/docker/image/load/)) [verified] | A permanent registry container, its own storage (layers stored twice: registry plus engine), registry garbage collection, and a pull step that needs Docker access | A temporary container (ghcr.io image on first use). Needs the docker group or **passwordless `sudo docker`**. Without the containerd image store on the NAS, it pulls into Docker and stores images twice ([README](https://github.com/psviderski/unregistry); script v0.4.3, [source](https://raw.githubusercontent.com/psviderski/unregistry/main/docker-pussh)) [verified] |
| **Docker Desktop quirk** | None | The daemon runs in a VM, so its `localhost:5000` isn't the Mac's tunnel. pussh's script says macOS "almost always needs a proxy" and relays through a socat container to `host.docker.internal` ([script](https://raw.githubusercontent.com/psviderski/unregistry/main/docker-pussh)) [verified]. Since Engine 29.10, loopback registries are no longer insecure by default once `insecure-registries` is set explicitly ([release notes](https://docs.docker.com/engine/release-notes/29/)) [verified]. | Handled by the socat proxy |
| **Failure modes** | A broken stream means a failed load, never a partial image. Disk use is the size of one image. | Tunnel or socat setup, registry down, TLS or insecure-registry configuration, garbage collection | Remote permissions, double storage, an extra dependency |
| **Complexity** | Lowest | Highest | Low to use, but opaque |

**Recommendation: save/load into an inbox, executed by the updater**
- The Mac streams `docker save beacon:TAG | gzip -1` over SSH into `/volume1/docker/beacon-ops/inbox/TAG.tar.gz`: write to `.part`, then `mv`.
- It then drops a small JSON request next to it.
- The updater container loads the image and runs the same `beaconctl deploy` it uses for its own builds.

**Why the inbox**
1. **No privileged SSH user.** Routine deploys need neither docker group membership nor a sudoers rule, and UGOS doesn't document whether either survives firmware updates (§4).
2. **One executor.** NAS builds and Mac requests run one after another, with no cross-process races.
3. **Same path either way.** Deploy, rollback and reporting behave the same whichever side built the image.

**Fine print**
- `docker save --platform linux/amd64` exists from API 1.48 ([docs](https://docs.docker.com/reference/cli/docker/image/save/)) [verified], which both ends support. With attestations off it isn't needed.
- Revisit pussh if images grow large or deploys ever go over a WAN.

---

## 4. UGREEN UGOS Pro: what's verified and what isn't

| Topic | Finding | Confidence and source |
|---|---|---|
| Base | Debian 12 (bookworm) userland. UGREEN's GPL repo is named `ugospro-debian12`. | [community] ([GPL sources review](https://geoffdavis.com/posts/ugreen-gpl-sources-verified/), [hostwarden](https://git.pwlski.de/hostwarden/hostwarden/src/commit/3bf233fb9e773c10b0cf8e72897ddda97acdbffc/rules/appliance/ugos.md)) |
| Debian 12 support | Regular support ended 2026-07-11; LTS runs to 2028-06-30 | [verified] ([debian.org](https://www.debian.org/releases/bookworm/)) |
| Kernel | 6.12.30 in UGREEN's April 2026 GPL source drop. 6.18.15 reported on UGOS Pro 1.21.1.0016 (2026-11-05). Check `uname -r`. | [community] ([GPL review](https://geoffdavis.com/posts/ugreen-gpl-sources-verified/), [mariushosting](https://mariushosting.com/ugreen-nas-ugos-pro-1-21-1-0016-released/)) |
| Firmware | Four-part versions. Latest seen: 1.22.1.0022, in Europe from 2026-12-08. | [community] ([mariushosting](https://mariushosting.com/self-hosted-nas-news-mid-december-2026/)) |
| Root filesystem | Read-only image with a writable layer. UGOS rewrites its nginx config and crontab. | [community] ([hostwarden](https://git.pwlski.de/hostwarden/hostwarden/src/commit/3bf233fb9e773c10b0cf8e72897ddda97acdbffc/rules/appliance/ugos.md)) |
| Docker install | App Center app (`/volume<n>/@appstore/com.ugreen.docker`), updated through App Center, **not apt**. Don't install docker-ce. | [community] (hostwarden) |
| Docker version | Engine 29.6.2, shipped with UGOS Pro 1.19.1.0126 (around 2026-08-31). Upstream is at 29.10.2 (2026-12-10). | [community] ([mariushosting](https://mariushosting.com/ugreen-nas-new-docker-engine-29-6-2/)); [verified] ([Docker notes](https://docs.docker.com/engine/release-notes/29/)) |
| Image store | Engine 29 defaults to the containerd image store only on fresh installs; upgraded hosts keep their store. Check `docker info`. | [community] ([jamesainslie.dev](https://jamesainslie.dev/blog/docker-engine-containerd-storage-default)); NAS state [unverified] |
| Compose projects | The UI creates `docker/<project>` in the `docker` shared folder ([UGREEN guide](https://support.ugnas.com/knowledgecenter/detail/article/en-US/411)) [verified]. The Projects page reads its own SQLite DB, so CLI-managed stacks don't appear there; don't edit our stacks in the UI. | [community] ([write-up](https://tessl.io/registry/jbaruch/nanoclaw-host/0.6.81/files/skills/host-contracts/references/ugos-compose-projects.md)) |
| Docker app updates | May leave container apps deactivated until reactivated. Check the stacks after each Docker app update. | [community] (hostwarden) |
| SSH | Control Panel → Terminal. Port, auto-disable time, LAN-only and SFTP options. Log in as an admin, then `sudo -i` with the admin password. | [verified] ([UGREEN KB 481](https://support.ugnas.com/detail/article/en-US/481)) |
| SSH keys | Enable the admin's **Personal Folder** first. `~` must not be group- or world-writable, `~/.ssh` 700, `authorized_keys` 600. Retest after major updates. | [verified] ([UGREEN blog](https://ai.ugreen.com/blogs/how-to/connect-nas-ssh-root-access)) |
| Key permission resets | A community project reports UGOS resetting these permissions | [community] (hostwarden) |
| docker group | Guides for UGREEN use `sudo usermod -aG docker $USER` ([example](https://github.com/iamtheyza/ultimate-arr-stack/blob/HEAD/docs/SETUP.md)). Whether it survives firmware updates is **undocumented**, and so is a sudoers drop-in (hostwarden). In one report, linger and systemd drop-ins survived updates ([trickspanda](https://www.trickspanda.com/ugreen-nas-cron-jobs/)). | [community] / [unverified] |
| Scheduling | No task scheduler for user scripts, and normal users can't save a crontab. A long-running container is the most update-proof scheduler. | [community] ([trickspanda](https://www.trickspanda.com/ugreen-nas-cron-jobs/)) |
| Ports | Web UI defaults to 9999 (HTTP) and 9443 (HTTPS); SSH 22. Already taken locally: 8080, 8090. Use **8100** (staging) and **8101** (preview), after checking with `ss -ltn`. | [verified] ([UGREEN firewall guide](https://ai.ugreen.com/blogs/how-to/nas-firewall-setup-guide)) |
| Hardware | DXP2800: one SO-DIMM, 8 GB stock, 16 GB official maximum | [community] ([nasdrives.ca](https://nasdrives.ca/ugreen-nasync-dxp2800/)) |

**Gotchas to design around**
- **SSH auto-disable.** It would silently break push deploys. Turn it off, or set it long, and keep SSH LAN-only.
- **Firmware updates reboot the box.** That's why every container uses `restart: always`.
- **Pulls don't need SSH.** Only the Mac push path does.
- **Don't modify UGOS system files.** No `/etc/docker/daemon.json` edits. Keep all logic in containers and in `/volume1/docker/*`.

---

## 5. The NAS auto-updater

### 5.1 GitHub access

**Deploy key** ([GitHub docs](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys)) [verified]
- Covers one repository and is read-only by default. It doesn't expire and belongs to the repo, not a user.
- Usually has no passphrase, so a compromised NAS exposes read access to this one repo.
- GitHub suggests GitHub Apps when you need finer control.

**Fine-grained PAT** ([GitHub docs](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)) [verified]
- Works over HTTPS only, not SSH.
- Lifetime is 1–366 days or none, subject to policy.
- Can't call the **Checks API** or access **Packages**.

**Decision**
- Use a **deploy key** for git.
- Pin GitHub's host keys from the [published fingerprints](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints) (Ed25519 `SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU`) [verified]. Use `StrictHostKeyChecking=yes`.
- Add a PAT only if you later want to gate on CI or report deploy status on commits. For CI gating, the "list workflow runs" endpoint accepts `head_sha` ([REST docs](https://docs.github.com/en/rest/actions/workflow-runs)) [verified]. For commit statuses, check the permission name when creating the token [unverified].

### 5.2 Polling

- Poll every 60 s plus 0–15 s of jitter, with `git ls-remote <repo> refs/heads/main`.
- For comparison, Argo CD's default is roughly 3 minutes (120 s plus up to 60 s jitter) ([Argo FAQ](https://argo-cd.readthedocs.io/en/release-3.3/faq/)) [verified].
- GitHub doesn't publish a specific limit for this kind of polling [unverified]. One cheap `ls-remote` a minute is conventional.
- Webhooks would mean exposing the NAS or adding a relay. Not worth it.

### 5.3 Building on the N100 (8 GB)

- **Engine.** Build through the host daemon, so the BuildKit cache persists between builds:
  `docker buildx build --load --provenance=false --sbom=false --build-arg JOBS=2 …`
- The `docker:29.10-cli` image already includes the buildx and compose plugins ([Docker Hub](https://hub.docker.com/_/docker)) [verified]. The NAS daemon's own CLI plugins don't matter.
- **Skip the build** when `beacon:<version>-<sha7>` already exists with `org.opencontainers.image.revision == sha`, for example after a Mac fast-path push.
- **Avoid duplicate work.** When the Mac starts a staging push, it writes `inbox/intent-<sha>`. The updater defers its own build of that SHA for up to 15 minutes.
- **Disk guard.** Before building, require at least 10 GB free on the Docker volume; prune and retry, otherwise fail loudly.
- **Pruning** (daily):
  - Images: keep the stack's `current` and `previous` plus the 3 newest `beacon:*`; remove dangling images.
  - Build cache: `docker buildx prune -f --max-used-space 20GB` (also `--reserved-space`, `--min-free-space` and `--filter until=…`) ([docs](https://docs.docker.com/reference/cli/docker/buildx/prune/)) [verified].
  - Daemon-level GC exists in `daemon.json` under `builder.gc` ([docs](https://docs.docker.com/build/cache/garbage-collection/)) [verified], but on UGOS that file belongs to the Docker app. Prune from the updater instead.

### 5.4 Deploy sequence (`beaconctl --stack <s> deploy <image>`; shared by both paths)

1. **Lock.** `flock` on `beacon-ops/state/<stack>.lock` (wait up to 30 min). Write `state/<stack>.json` with status `deploying`.
2. **Preflight.**
   - The image exists, is amd64, and its labels match the request.
   - Postgres is healthy, starting it if needed.
   - Enough disk is free.
   - If the image is already running and healthy, finish as a no-op success.
3. **Pending migrations?** Run `BEACON_IMAGE_TAG=<new> docker compose run --rm --no-deps beacon migrate --status`. Exit 0 means none, 3 means pending; anything else counts as pending. This needs a small server addition (§8).
4. **Back up**, if migrations are pending (or always, for simplicity at 0.0.x):
   - `docker compose exec -T postgres pg_dump -U beacon -d beacon -Fc > backups/<stack>-<UTC>-<from>-to-<to>.dump`
   - Sanity check: the file isn't empty and `pg_restore --list` reads it.
5. **Stop the old container.** `docker compose stop beacon`. Downtime starts, and nothing writes after the dump.
6. **Migrate** with the new image: `docker compose run --rm --no-deps beacon migrate`. SQLx applies each migration in a transaction and Postgres DDL is transactional, so a failed migration leaves the schema unchanged. On failure, start the old container again, mark the deploy failed, and stop.
7. **Start the new version.**
   - Write `BEACON_IMAGE_TAG=<new>` to `.env` atomically (temp file + `mv`).
   - Run `docker compose up -d --no-deps --wait --wait-timeout 180 beacon`.
8. **Verify.**
   - `docker compose exec -T beacon /app/beacon-server healthcheck --print` must report `commit == sha`.
   - `/api/ready` must return 200, for example via `healthcheck --path /api/ready`.
   - Exec runs the binary directly, so it works without a shell in distroless.
9. **On success.**
   - Tag `beacon:<stack>-previous` = old image and `beacon:<stack>-current` = new image.
   - Write the state JSON: version, sha, source, timings, backup file.
   - Append to the log, notify, prune.
10. **On failure.**
    - Save `docker compose logs --tail 300 beacon` to `logs/failed-<sha7>.log`, then stop the new container.
    - If migrations ran, **restore the dump into a fresh database**: drop with `FORCE`, recreate, `pg_restore --exit-on-error`. Restoring over the existing database would leave tables that the new migrations created.
    - Restore `.env`, `up --wait` the previous image, verify it, and record the SHA as failed. It won't be retried until `main` moves or someone runs `beaconctl retry`.
11. **Downtime** is a few seconds, plus dump and migration time when there are migrations [estimate].

**Why restore instead of keeping a newer schema**
- With stop-before-migrate, nothing writes between the dump and the failure, so restoring is lossless and always correct.
- SQLx's `Migrator` has `set_ignore_missing`, which allows applied migrations that the binary doesn't know ([docs.rs](https://docs.rs/sqlx/latest/sqlx/migrate/struct.Migrator.html)) [verified]. Together with expand-then-contract migrations, that lets a previous binary run on a newer schema.
- That's the production path for later, with blue/green behind a proxy. [docker-rollout](https://github.com/wowu/docker-rollout) needs a reverse proxy, no `container_name` and no host port mapping [verified].

**Other commands**
- `beaconctl rollback` redeploys `<stack>-previous`. It restores a dump only with an explicit `--restore-db <file>`, since writes may have happened in the meantime.
- `beaconctl recover` runs at updater start-up and fixes stale `deploying` states, for example after a reboot mid-deploy.

### 5.5 Concurrency: which deploy wins

- **One executor.** The updater runs inbox requests and `main` deploys one at a time. `beaconctl` still takes a per-stack `flock`, so manual runs are safe too (`docker exec beacon-ops-updater-1 beaconctl …`).
- **Staging tracks `main`.**
  - The updater deploys when `main`'s HEAD differs from `state/staging.last_main_sha`.
  - It does **not** compare against the running commit. Otherwise any manual deploy would be overwritten within one poll.
  - A Mac push to staging is accepted only when its SHA equals `origin/main` HEAD. That's a fast path that saves the N100 build; the updater then finds the image already present and running.
- **Preview takes everything else.** Feature and develop builds go to `beacon-preview`, which has its own database, so a feature branch's migrations never touch staging. Preview is manual-only, and `--reset-db` wipes it.
- **Holds.** `beaconctl hold 4h "reason"` pauses automatic deploys to staging; `beaconctl resume` lifts it. A new `main` commit during a hold is deployed when the hold ends.
- **Optional.** `WATCH_DEVELOP=1` lets the updater also build `develop` into preview. It's off by default because N100 builds are slow and the Mac path is faster.

### 5.6 Reporting

- **Files.** `beacon-ops/state/<stack>.json` holds current, previous, last result and timings. `logs/deploy.log` has one JSON line per step, tagged with the request ID. `logs/build-<sha7>.log` holds build output.
- **Heartbeat.** `state/updater.json`, rewritten every loop, lets the Mac script check that the updater is alive.
- **Webhook (optional).** A `NOTIFY_URL` that receives a JSON POST on success or failure (ntfy, Slack-compatible, and so on).
- **Commit status (optional).** Post a commit status to GitHub, which needs a PAT.
- **Version endpoint.** Keep `/api/health` as the contract (version, commit, startedAt). Add `buildSource`, and if wanted, an `/api/version` alias. The web footer already shows the version.

### 5.7 Security of an updater that mounts the Docker socket

**The risk**
- OWASP: socket access is effectively root on the host, and a read-only mount doesn't help ([cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html)) [verified].
- A socket proxy such as [Tecnativa's](https://github.com/Tecnativa/docker-socket-proxy) filters by API section [verified]. Deploys need build, containers and exec, and those sections already allow escalation (for example creating a privileged container). So the proxy adds little here.

**Treat the updater as root and shrink its surface**
- **No inbound ports.** Outbound traffic goes only to github.com.
- **Pinned base image** (`docker:29.10-cli`, by digest), plus `bash git openssh-client curl jq util-linux`.
- **Run as the NAS user** (`user: "1000:10"` with `group_add: [<docker socket GID>]`). Files it creates are then not root-owned, and with `cap_drop: [ALL]` it can still read the 600 deploy key. Fall back to root only if the socket isn't group-accessible [unverified on UGOS: check `stat /var/run/docker.sock`].
- **Hardening:** `read_only: true`, tmpfs `/tmp` (`HOME=/tmp`), `no-new-privileges`, `cap_drop: [ALL]`.
- **Same paths inside and out.** Mount `/volume1/docker/beacon-{ops,staging,preview}` at identical paths in the container. Compose resolves bind paths on the client but the host daemon uses them, so mismatched paths break silently.
- **Compose policy check.** Stack files from the repo pass a policy check before they're applied: `docker compose config --format json | jq -e -f policy.jq`.
  - The policy rejects `privileged`, `cap_add`, host network or PID, devices, Docker socket mounts (except for `updater` in `beacon-ops`), and bind mounts outside the stack directory.
  - Without it, a malicious commit on `main` would turn "code runs in an unprivileged container" into root on the NAS.
- **Build scripts stay contained.** `build.rs` and npm scripts run inside the BuildKit sandbox, not in the updater, so they never see the socket.
- **Optional: verify signatures.** `git verify-commit` on `main`'s HEAD against an allowed-signers file. GitHub signs web-UI commits with its web-flow key, and SSH signing needs git 2.34+ ([GitHub docs](https://docs.github.com/en/authentication/managing-commit-signature-verification/about-commit-signature-verification)) [verified]. Verifying HEAD covers the deployed tree.
- **Optional: restrict the Mac's key** with an `authorized_keys` forced command plus `restrict`. The key used by agents can then only upload images or stack bundles, submit requests and read status. Keep the owner's interactive admin login separate.

### 5.8 Alternatives considered

| Option | Verdict |
|---|---|
| Watchtower | Archived on 2025-12-17 ([linuxiac](https://linuxiac.com/docker-update-tool-watchtower-reaches-end-of-maintenance/)) [verified], and it only watches registries |
| Komodo | Builds and deploys from git, but git-driven redeploys use webhooks ([docs](https://komo.do/docs/deploy/compose)) [verified], and it adds a Core and an agent. More than one repo needs. |
| UGOS Projects "update detection" | Watches image updates, not commits ([UGREEN guide](https://support.ugnas.com/knowledgecenter/detail/article/en-US/411)) [verified] |
| CI builds the image, pushes to GHCR, NAS pulls | Fastest NAS deploys and no N100 build. But it costs Actions minutes, and GHCR pulls need a classic PAT, since fine-grained PATs can't access Packages ([docs](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)) [verified]. The owner asked for NAS builds; keep this as plan B if N100 builds hurt. |

---

## 6. Release engineering (solo developer + AI agents, NAS deploys `main`)

### 6.1 Branching

- **What git-flow's author says.** His 2020 note: git-flow still fits explicitly versioned software or several supported versions; continuously delivered web apps are better served by something simpler like GitHub flow ([nvie.com](https://nvie.com/posts/a-successful-git-branching-model/)) [verified].
- **Why Beacon is both.** The mobile apps are explicitly versioned and store-reviewed. The server is continuously deployed to the NAS.
- **Recommendation: keep the light git-flow the design already chose.** `main` means "released, tagged, auto-deployed to staging", which maps cleanly onto the updater.

**Rules**
- Never commit directly to `main`. Only `release.sh` and `hotfix.sh` write to it, and every `main` commit is a tagged release.
- `feature/<topic>` branches from `develop` and merges back with `--no-ff` once checks pass. One agent per branch and worktree. Delete the branch after merging.
- `develop` builds go to the NAS through the preview stack (Mac push).
- Use `release/X.Y.Z` only when a release needs stabilising.
- `hotfix/X.Y.Z` branches from `main` and is merged into both `main` and `develop`.
- **Protection.** Protected branches for private repos need GitHub Pro or higher ([plans](https://docs.github.com/en/get-started/learning-about-github/githubs-plans)) [verified]. On Free, add a local `pre-push` hook that refuses pushes to `main` unless `release.sh` or `hotfix.sh` set a flag.

### 6.2 SemVer before 1.0 and tags

**What the rules allow [verified]**
- SemVer item 4: anything may change in 0.y.z. The FAQ suggests starting at 0.1.0, but 0.0.1 is legal ([semver.org](https://semver.org/)).
- Cargo treats every 0.0.z release as breaking and, for 0.y.z, `y` as major ([Cargo SemVer](https://doc.rust-lang.org/cargo/reference/semver.html)). That only matters if crates are published, and they won't be.

**Policy**

| Range | Rule |
|---|---|
| 0.0.x | Each meaningful increment towards the MVP. Patch bumps for fixes between increments. |
| 0.1.0 | The MVP. |
| 0.y.z after the MVP | Bump `y` for features or anything that breaks API, schema or mobile compatibility; bump `z` for fixes. |
| 1.0.0 | When the company relies on Beacon in production, which matches the SemVer FAQ's test. |

**Pre-releases and image tags**
- Use `X.Y.Z-rc.N` for release candidates; it sorts before `X.Y.Z`.
- Build metadata (`+sha`) doesn't affect precedence ([semver.org](https://semver.org/)), and Docker tags can't contain `+`.
- Image tags therefore use `0.0.1-abc1234`. Document that it's an image tag, not a SemVer pre-release.

**Git tags**
- Annotated tags: `git tag -a vX.Y.Z -m "Beacon X.Y.Z"` (add `-s` once signing is set up). Never move a tag.
- Push with `git push --atomic origin main vX.Y.Z`.

### 6.3 One `VERSION` source

**What `scripts/release.sh` syncs**
- **Cargo:** `[workspace.package] version` in the root `Cargo.toml`, with members using `version.workspace = true`. Then `cargo update -w` refreshes the lockfile.
- **npm:** `npm version X.Y.Z --no-git-tag-version --workspaces --include-workspace-root`. npm documents all three flags for `version` and updates `package-lock.json` too ([npm docs](https://docs.npmjs.com/cli/v11/commands/npm-version)) [verified]. A jq loop works as well.
- **Expo:** `version` comes from `VERSION`. A dynamic `app.config.ts` that reads `../../VERSION` avoids syncing at all.

**Expo build numbers** ([EAS docs](https://docs.expo.dev/build-reference/app-versions/)) [verified]
- `version` is the user-facing version. `ios.buildNumber` and `android.versionCode` are developer-facing.
- EAS recommends `cli.appVersionSource: "remote"` with `autoIncrement` (since EAS CLI 12). It avoids store rejections for duplicate build numbers; with it, local build numbers are ignored.
- The plan's formula (`major·10⁶ + minor·10³ + patch`) is fine until store builds start. It can't express two uploads of the same version, so switch to remote build numbers then.

### 6.4 Changelog and commits

- **Keep a Changelog 1.1.0** ([site](https://keepachangelog.com/en/1.1.0/)) [verified]:
  - sections Added, Changed, Deprecated, Removed, Fixed, Security;
  - an `Unreleased` section at the top;
  - ISO dates;
  - compare links per version.
- **Conventional Commits 1.0.0** ([spec](https://www.conventionalcommits.org/en/v1.0.0/)) [verified]: `fix` → patch, `feat` → minor, `!` or a `BREAKING CHANGE` footer → major. Use scopes: `server`, `web`, `mobile`, `deploy`, `docs`.
- **Changelog fragments.** Many agents merge in parallel, and editing one `CHANGELOG.md` section causes constant conflicts.
  - Each branch adds `changes/unreleased/<branch-slug>.<added|changed|fixed|removed|deprecated|security>.md`, one or two lines written for humans.
  - `release.sh` compiles them into the new version section and deletes them.
- **git-cliff (optional).** v2.14.0 ([docs](https://git-cliff.org/docs/)) [verified] can draft or check the section from commits.
  - In its `[bump]` config, `features_always_bump_minor` and `breaking_always_bump_major` control 0.x behaviour, and `--bumped-version` prints the next version ([bump docs](https://git-cliff.org/docs/configuration/bump)) [verified].
  - Use it as a suggestion; the human or agent picks the version.
- **release-please (later).** Release PRs from Conventional Commits; the `simple` strategy uses `version.txt` ([README](https://github.com/googleapis/release-please)) [verified]. Worth it only if releases move into CI.

### 6.5 GitHub Actions (optional, private repo)

**Budget** ([billing docs](https://docs.github.com/en/billing/concepts/product-billing/github-actions)) [verified]

| Item | Cost |
|---|---|
| Free plan, included compute | $12/month (≈ 2,000 minutes) |
| Pro or Team, included compute | $18/month (≈ 3,000 minutes) |
| Linux 2-core | $0.006/min |
| macOS | $0.062/min (about 10×) |
| Self-hosted runners | Free. A planned $0.002/min fee was postponed in December 2025, not cancelled ([2026 review](https://www.matthewswong.com/en/blog/github-actions-2026-year-in-review/)) [community]. |

**What to run** (on pull requests to `develop`, and on pushes to `main`)
- Rust: `cargo fmt --check`, `clippy -D warnings`, `cargo test` with a Postgres service container, and `cargo sqlx prepare --check --workspace`.
- Web: `npm ci`, typecheck, lint, test, build.
- Mobile: typecheck and jest.
- Skip Docker image builds in CI: the NAS builds them anyway. At most run one weekly.

**Keeping it cheap**
- `concurrency: { group: ci-${{ github.ref }}, cancel-in-progress: true }`, path filters, and a Rust cache action.
- Expect about 8–12 minutes per full run [estimate], so roughly 150–250 runs a month on Free.
- Agents must still run checks locally before merging. CI is the safety net.
- Gating NAS deploys on CI is possible (§5.1) but adds about 10 minutes. Off by default.

---

## 7. Concrete proposal

### 7.1 Repository layout

```
VERSION                     CHANGELOG.md            changes/unreleased/*.md
.dockerignore               cliff.toml (optional)
deploy/
  Dockerfile                # §1.6
  compose.yaml              # generic self-hosting: beacon + postgres (+ build:)
  compose.dev.yaml          # Postgres only, for local dev and tests
  nas/
    staging/compose.yaml    # §2.5 (name: beacon-staging, port 8100)
    preview/compose.yaml    # same, name: beacon-preview, port 8101
    ops/compose.yaml        # the updater (socket, identical-path mounts, hardening)
    updater/Dockerfile      # FROM docker:29.10-cli@sha256:… + bash git openssh-client curl jq util-linux
    updater/updater.sh      # poll loop + inbox
    beaconctl               # deploy | rollback | recover | backup | restore | status | logs | hold | resume | prune | pg-update | reset-db
    policy.jq               # compose policy (§5.7)
    known_hosts             # pinned github.com keys
    ssh-gate (optional)     # forced command for the restricted Mac key
scripts/
  deploy-nas.sh             # Mac → NAS push (§7.3)
  release.sh                # §7.6
  hotfix.sh
  lib/version.sh            # VERSION parsing, comparison, syncing
  lib/nas.sh                # nas.env loading, ssh ControlMaster options
  nas/bootstrap.sh          # one-time NAS setup (interactive sudo)
  test/release_test.sh
docs/ops/nas.md             # runbook, measured build times
.github/workflows/ci.yml    # optional
```

### 7.2 NAS layout (all owned by uid 1000, except `data/media`, owned by 65532)

```
/volume1/docker/beacon-ops/       compose.yaml  .env (DOCKER_GID, NOTIFY_URL…)
    updater/  deploy_key (600)  known_hosts  src/ (updater build context)
    inbox/    *.tar.gz  req-*.json  intent-*  stack-<id>/
    state/    staging.json  preview.json  updater.json  requests/  *.lock  hold
    logs/     deploy.log  build-*.log  failed-*.log
    src/      git checkout of main (build context)
    fonts/    local-only Switzer files copied into src/ before each build
/volume1/docker/beacon-staging/   compose.yaml  .env  secrets/ (700; files 444)  data/media/  backups/
/volume1/docker/beacon-preview/   same as staging, disposable DB
```

### 7.3 `scripts/deploy-nas.sh` (Mac; the agent can run it)

Usage: `deploy-nas.sh [--target preview|staging] [--allow-dirty] [--reset-db] [--sync-stack] [--no-wait]`

1. **Load settings and open SSH.** Read `~/.config/beacon/nas.env` (`NAS_HOST`, `NAS_USER`, `NAS_KEY`, `NAS_ROOT=/volume1/docker`). Open one SSH ControlMaster (`ControlPersist=120`, `ServerAliveInterval=15`).
2. **Identify the build.** `VERSION`, `SHA`, `SHA7`.
   - A dirty tree needs `--allow-dirty`, which forces `preview` and uses a tag suffix `-dirty-<UTC>`.
3. **Choose the target.** The default is `preview`. `staging` is allowed only if, after `git fetch origin main`, `SHA == origin/main`; otherwise refuse and explain.
4. **Preflight the NAS.** The inbox is writable and `state/updater.json` is younger than 2 minutes. Otherwise stop with "updater not running".
5. **Announce intent.** For staging, write `inbox/intent-<SHA>`.
6. **Build:**
   `docker buildx build --platform linux/amd64 --provenance=false --sbom=false --build-arg VERSION --build-arg GIT_SHA --build-arg BUILD_DATE=$(date -u +%FT%TZ) --build-arg BUILD_SOURCE=mac -f deploy/Dockerfile -t beacon:$TAG --load .`
7. **Check the image.** `docker image inspect` must report amd64 and `revision == SHA`.
8. **Upload**, unless `state/images.txt` already lists the tag:
   `docker save beacon:$TAG | gzip -1 | ssh … "cat > inbox/$TAG.tar.gz.part && mv inbox/$TAG.tar.gz.part inbox/$TAG.tar.gz"`
   Print size and duration.
9. **Stack files.** With `--sync-stack`, or when they changed: tar `deploy/nas/<target>/compose.yaml`, `beaconctl` and `policy.jq` over SSH into `inbox/stack-<ID>/`. The updater checks them against the policy before applying them.
10. **Request.** Write `inbox/req-<ID>.json` atomically: `{id, target, image, sha, version, source:"mac", reset_db, sync_stack, requested_at}`.
11. **Wait.** Every 3 s, poll `state/requests/<ID>.json` (20 min timeout) and stream the matching lines of `logs/deploy.log`.
    - Exit 0 on `succeeded`.
    - On `failed` or `rejected`, print the last 50 lines of `logs/failed-*.log` and exit 1.
12. **Confirm from the Mac.** `curl -fsS http://$NAS_HOST:$PORT/api/health`, then print the version, commit and URL.

### 7.4 `updater.sh` (in `beacon-ops`, loops every 5 s)

- **Start-up**
  - Check Docker access, git, known_hosts and directories.
  - Run `beaconctl recover` for both stacks.
  - Write the heartbeat every loop.
- **A. Inbox** (oldest request first)
  1. Validate the request:
     - target ∈ {preview, staging};
     - image matches `^beacon:\d+\.\d+\.\d+-[0-9a-f]{7}(-dirty-\d+)?$`;
     - sha is 40 hex characters.
  2. Load the tarball with `docker load -i`, check its revision label and architecture, then delete the tarball.
  3. For staging, require `sha == ls-remote main`.
  4. Check and apply any stack bundle.
  5. Run `beaconctl --stack <target> deploy <image> --source mac --request <id> [--reset-db]` (reset only for preview).
  6. Write `state/requests/<id>.json` and notify.
- **B. Poll** (every 60 s plus jitter): `sha = git ls-remote … refs/heads/main`
  1. Skip if `sha` equals `last_main_sha` or `failed_sha`, or if a hold is active.
  2. If a fresh `intent-<sha>` exists and the image hasn't arrived, defer for up to 15 min.
  3. `git fetch` and `checkout --force --detach <sha>` in `src/`. Optionally `git verify-commit`.
  4. Set `TAG = $(cat VERSION)-${sha:0:7}`. If the image already exists, skip the build.
  5. Otherwise check disk, copy the fonts, and build with `JOBS=$CARGO_BUILD_JOBS` (log to `build-<sha7>.log`). On failure, set `failed_sha` and notify.
  6. If `src/deploy/nas/staging/` differs from the live stack, run the policy check, then install the new files (keeping `.prev` copies).
  7. Run `beaconctl --stack staging deploy beacon:$TAG --source nas`. On success, `last_main_sha = sha`; on failure, `failed_sha = sha`.
  8. If `deploy/nas/updater/**` or `ops/compose.yaml` changed, update the updater itself through a sibling one-shot `docker:cli` container: `docker compose up -d --build updater` after a 5 s delay.
- **C. Daily at 03:30**
  - `beaconctl --stack staging backup --label nightly`.
  - Backup retention: 14 nightly, 8 weekly and 14 pre-deploy dumps on staging; 3 on preview.
  - Prune images (§5.3) and run `buildx prune --max-used-space 20GB`.
  - Refresh `state/images.txt`.

### 7.5 `beaconctl`

| Command | What it does |
|---|---|
| `deploy` | §5.4 |
| `rollback [--restore-db <file>]` | Redeploys `<stack>-previous` |
| `recover` | Reconciles a stale `deploying` state: make sure the service runs the tag in `.env`; if it's unhealthy, roll back |
| `backup [--label]` / `restore <file>` | `restore` goes into a fresh database with the app stopped |
| `status [--json]` | Running version, commit, health, last result, hold, disk |
| `logs [-f]` | Service logs |
| `hold <dur> [reason]` / `resume` | Pause and resume automatic deploys |
| `prune` | Images and build cache (§5.3) |
| `pg-update` | Pull the pinned Postgres tag and recreate, after a backup |
| `reset-db` | Preview only; refuses on staging |

### 7.6 `scripts/release.sh X.Y.Z [--dry-run]` and `hotfix.sh`

1. **Preconditions.**
   - On `develop` with a clean tree, equal to `origin/develop`.
   - `origin/main` is an ancestor of `develop`.
   - `X.Y.Z` is greater than `VERSION`.
   - At least one changelog fragment exists. Offer `git cliff --unreleased` to draft one.
2. **Bump.** Write `VERSION` and sync Cargo, npm and Expo (§6.3). Run `cargo update -w` and `npm install --package-lock-only`.
3. **Changelog.** Compile the fragments into `## [X.Y.Z] - YYYY-MM-DD` and update the compare links. Delete the fragments.
4. **Quick checks.** `cargo fmt --check`, `cargo sqlx prepare --check --workspace`, `npm run typecheck`. Full tests are CI's job, or the local pre-merge routine.
5. **Commit.** `chore(release): vX.Y.Z` on `develop`; push.
6. **Merge and tag.**
   - `git switch main && git pull --ff-only && git merge --no-ff develop -m "release: vX.Y.Z"`.
   - `git tag -a vX.Y.Z -m "Beacon X.Y.Z"`.
   - `git push --atomic origin main vX.Y.Z`.
7. **Realign develop.** `git switch develop && git merge --ff-only main` (main's merge commit has `develop` as a parent, so this fast-forwards). Push. The precondition then holds for the next release.
8. **Optional.** `gh release create vX.Y.Z` with that changelog section.
9. **Deploy.** The NAS updater deploys within about 1–2 minutes plus build time. `deploy-nas.sh --target staging` is the fast path.
- **`hotfix.sh X.Y.Z`:** branch from `main`, then finish the same way: tag on `main`, and merge `main` back into `develop`.

### 7.7 One-time setup

**Owner, manually** (credentials or UI)
1. **NAS UI → Control Panel → Terminal:**
   - SSH on, port 22, LAN-only;
   - auto-disable off (or a long timer);
   - auto-block on.
   Also enable the admin's **Personal Folder**.
2. **GitHub:** add the updater's public key as a **read-only deploy key** on the private repo. Alternatively, authenticate `gh` once so the agent can run `gh repo deploy-key add`.
3. **Bootstrap:** run `scripts/nas/bootstrap.sh` once in an interactive terminal (`ssh -t`) and type the sudo password once.
4. **Docker Desktop:** raise the memory to 12–16 GB.
5. **Decisions:** RAM upgrade to 16 GB (optional), notification target (optional), GitHub plan (Pro if you want branch protection on a private repo), commit signing (optional).

**Automatable** (`bootstrap.sh` and the scripts)
- Create the three stack directories and their ownership: `chown 65532:65532 data/media` needs sudo, once.
- Generate the Postgres password and the `database_url` secret files (mode 444 in a 700 directory).
- Generate the updater deploy key (ed25519). Write `known_hosts` from GitHub's published keys and check the fingerprint.
- Detect the Docker socket's GID; check that ports 8100 and 8101 are free; write the `.env` files.
- Build and start `beacon-ops`. This is the one `sudo docker compose up -d`, unless the user is already in the docker group.
- Write `~/.config/beacon/nas.env` on the Mac. Optionally install the restricted deploy key with its forced command.
- Smoke test: deploy the current `develop` to preview through the inbox; `beaconctl status`.

---

## 8. Changes to the current plan (`docs/plans/*`)

1. **Runtime base:** `distroless/static-debian12` → **`static-debian13:nonroot`**, because distroless is now Debian 13 based. Add an explicit `USER 65532:65532`.
2. **Attestations:** add `--provenance=false --sbom=false` to both build paths.
3. **Postgres:** pin `postgres:18-trixie`. Mount at **`/var/lib/postgresql`**, not `…/data`. Prefer a named volume for the data directory.
4. **Updater trigger:** deploy when `main`'s HEAD differs from `state/last_main_sha`, not when it differs from the running commit. The planned "skip if that commit is already running" check would overwrite any manual deploy within 60 s.
5. **Preview stack:** non-`main` builds go to `beacon-preview` (port 8101, its own DB). Staging only takes `main` commits, including the Mac fast path.
6. **Single executor:** the Mac uploads the image and a request to an inbox, and the updater does every load and deploy. The SSH user needs no docker access for routine deploys. The updater moves to its own `beacon-ops` project.
7. **Deploy sequence:** stop old → dump → explicit `migrate` with the new image → start new → verify via `docker exec … healthcheck --print` (commit) plus readiness. On failure, restore the dump into a fresh database.
   - Server contract additions: `migrate --status` (exit 0 or 3), and `healthcheck --print` / `--path`.
   - Support `BEACON_DATABASE_URL_FILE`.
   - Add `buildSource` to `/api/health`.
8. **Restart policy** `always` on the NAS; log rotation on every service.
9. **Updater hardening:**
   - runs as uid 1000 with the socket's GID;
   - read-only root filesystem, `cap_drop: [ALL]`, `no-new-privileges`;
   - pinned `known_hosts`;
   - compose policy check;
   - identical-path mounts;
   - base `docker:29.10-cli` pinned by digest, which already includes buildx and compose.
10. **Changelog fragments** instead of agents editing `CHANGELOG.md` directly.
11. **`release.sh`:** `git push --atomic`, then fast-forward `develop` to `main`.
12. **Expo:** EAS remote build numbers with `autoIncrement` once store builds begin.
13. **Validate early:** an amd64 cross-build of the full dependency set (aws-lc-sys under zig) on day one.

---

## 9. Open questions and unverified items

**For the owner**
- **RAM:** upgrade the NAS to 16 GB? Builds will likely be slow but workable at 8 GB with 2 jobs [estimate].
- **Storage:** is `/volume1` Btrfs (snapshots)? Is there an SSD pool to hold the Docker data and stacks?
- **SSH:** OK to keep SSH on permanently (LAN-only, keys, auto-block)?
- **Notifications:** where should deploy notifications go (ntfy, Slack, email, none)?
- **GitHub plan:** Free or Pro? That decides branch protection for the private repo, and the CI budget ($12 vs $18).
- **Preview stack:** run it (a second small Postgres) on the NAS?
- **Signing:** sign commits and tags, so the updater can verify `main`?

**Could not verify**
- Whether docker group membership or a sudoers drop-in survives UGOS firmware updates. The design avoids needing either.
- How UGOS stops containers during updates. `restart: always` is the hedge.
- Whether the NAS daemon uses the containerd image store, and the Docker socket's group and mode. Check `docker info` and `stat /var/run/docker.sock`.
- Actual Rust build time and peak memory on the N100. The figures here come from benchmark ratios.
- That aws-lc-sys and mimalloc cross-compile under zig for musl. Expected to work: aws-lc-sys needs only a C compiler.
- GitHub's tolerance for one `ls-remote` per minute. Conventional, not documented.
- Kernel version on the owner's NAS: 6.12.x and 6.18.x both reported.
- Whether CLI-created containers behave normally in the UGOS Docker UI's container list.
- The exact fine-grained PAT permission names for posting commit statuses (optional feature).
- `COPY --parents` support in the pinned Dockerfile frontend.
