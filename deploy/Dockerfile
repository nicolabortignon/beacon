# syntax=docker/dockerfile:1
#
# Beacon container image: the web app (static files) and the beacon-server binary on distroless,
# with beacon-media-worker next to it: the server runs it to read and decode each image in a
# process of its own, and refuses to start without it.
#
# Build from the repository root:
#
#   docker buildx build --platform linux/amd64 --provenance=false --sbom=false --load \
#     --build-arg VERSION="$(cat VERSION)" --build-arg GIT_SHA="$(git rev-parse HEAD)" \
#     -t beacon:dev -f deploy/Dockerfile .
#
# - The web and Rust stages run on the build machine's own architecture ($BUILDPLATFORM). Rust
#   cross-compiles a static musl binary with cargo-zigbuild, so an arm64 Mac builds the amd64
#   NAS image without emulation. The final stage only copies files: it has no RUN.
# - Dependency layers are cached apart from source code (npm manifests first, cargo-chef).
# - The Switzer font files are optional: without them the web app uses the system UI font.
# - /var/lib/beacon/media is there, owned by the nonroot user, for the media volume. The image
#   doesn't set BEACON_MEDIA_DIR: the compose files do, with the volume, and the server refuses
#   to start without it, so a stack without the volume can't keep uploads in the container.
#
# Build args:
#   VERSION, GIT_SHA   build identity (labels, and the commit reported by /api/health)
#   BUILD_SOURCE       who built the image: mac, nas or manual
#   CARGO_BUILD_JOBS   parallel rustc jobs; empty means all cores (the NAS updater passes 2)
#   CARGO_PROFILE_RELEASE_LTO  overrides the release profile's LTO setting; empty keeps it (the
#                      NAS updater passes "off" to keep memory use low)

ARG NODE_VERSION=26
# Keep in step with rust-toolchain.toml.
ARG RUST_IMAGE_TAG=1.101

# ---------------------------------------------------------------- web app (static files)
FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-alpine AS web
WORKDIR /src
# Every workspace manifest (the mobile app's too) keeps `npm ci` in sync with the lockfile,
# but only the web app's dependencies get installed: no Expo or React Native packages.
COPY --parents package.json package-lock.json .npmrc* apps/*/package.json packages/*/package.json ./
RUN --mount=type=cache,target=/root/.npm,sharing=locked \
    npm ci --workspace @beacon/web --include-workspace-root --no-audit --no-fund
COPY --exclude=apps/mobile --exclude=crates --exclude=Cargo.toml --exclude=Cargo.lock . .
RUN npm run build --workspace @beacon/web

# ---------------------------------------------------------------- Rust toolchain
FROM --platform=$BUILDPLATFORM rust:${RUST_IMAGE_TAG} AS chef
# Use the image's toolchain ($RUST_VERSION comes from the base image, e.g. 1.101.0). Without
# this, rust-toolchain.toml would make rustup download the same release a second time.
ENV RUSTUP_TOOLCHAIN=${RUST_VERSION}
# Zig is the C compiler and linker for the musl targets. The checksums belong to ZIG_VERSION
# (from https://ziglang.org/download/index.json): update them together.
ARG ZIG_VERSION=0.15.2
ARG ZIG_SHA256_X86_64=02aa270f183da276e5b5920b1dac44a63f1a49e55050ebde3aecc9eb82f93239
ARG ZIG_SHA256_AARCH64=958ed7d1e00d0ea76590d27666efbf7a932281b3d7ba0c6b01b0ff26498f667f
RUN set -eu; \
    arch="$(uname -m)"; \
    case "$arch" in \
      x86_64) sum="$ZIG_SHA256_X86_64" ;; \
      aarch64) sum="$ZIG_SHA256_AARCH64" ;; \
      *) echo "no pinned Zig checksum for $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/zig.tar.xz "https://ziglang.org/download/${ZIG_VERSION}/zig-${arch}-linux-${ZIG_VERSION}.tar.xz"; \
    echo "${sum}  /tmp/zig.tar.xz" | sha256sum -c -; \
    mkdir -p /opt/zig; \
    tar -xJf /tmp/zig.tar.xz -C /opt/zig --strip-components=1; \
    rm /tmp/zig.tar.xz; \
    ln -s /opt/zig/zig /usr/local/bin/zig; \
    zig version
RUN rustup target add x86_64-unknown-linux-musl aarch64-unknown-linux-musl
ARG CARGO_CHEF_VERSION=0.1.79
ARG CARGO_ZIGBUILD_VERSION=0.25.1
# The job limit applies here too: compiling these tools is as hungry as compiling Beacon.
ARG CARGO_BUILD_JOBS=""
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/usr/local/cargo/git,sharing=locked \
    if [ -z "$CARGO_BUILD_JOBS" ]; then unset CARGO_BUILD_JOBS; fi; \
    cargo install --locked "cargo-chef@${CARGO_CHEF_VERSION}" "cargo-zigbuild@${CARGO_ZIGBUILD_VERSION}"
# Docker's TARGETARCH -> Rust target triple.
RUN printf '%s\n' '#!/bin/sh' \
      'case "$1" in' \
      '  amd64) echo x86_64-unknown-linux-musl ;;' \
      '  arm64) echo aarch64-unknown-linux-musl ;;' \
      '  *) echo "unsupported TARGETARCH: $1" >&2; exit 1 ;;' \
      'esac' > /usr/local/bin/rust-target \
    && chmod 0755 /usr/local/bin/rust-target
WORKDIR /src

FROM chef AS planner
# The changelog is only for the web app: editing it doesn't rebuild the server.
COPY --exclude=apps --exclude=packages --exclude=fonts --exclude=CHANGELOG.md . .
RUN cargo chef prepare --recipe-path recipe.json

FROM chef AS builder
ARG TARGETARCH
ARG CARGO_BUILD_JOBS=""
ARG CARGO_PROFILE_RELEASE_LTO=""
# Compile-time checked queries use the committed .sqlx data; the build never needs a database.
ENV SQLX_OFFLINE=true
COPY --from=planner /src/recipe.json recipe.json
# The recipe holds only the workspace's own manifests. The crates that [patch.crates-io] points at
# (vendor/) come in whole, or cargo chef cook can't resolve the patch.
COPY vendor vendor
# Dependencies only: this layer stays cached until Cargo.toml, Cargo.lock or vendor/ change.
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/usr/local/cargo/git,sharing=locked \
    set -eu; \
    target="$(rust-target "$TARGETARCH")"; \
    if [ -z "$CARGO_BUILD_JOBS" ]; then unset CARGO_BUILD_JOBS; fi; \
    if [ -z "$CARGO_PROFILE_RELEASE_LTO" ]; then unset CARGO_PROFILE_RELEASE_LTO; fi; \
    cargo chef cook --release --zigbuild --target "$target" --recipe-path recipe.json
COPY --exclude=apps --exclude=packages --exclude=fonts --exclude=CHANGELOG.md . .
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/usr/local/cargo/git,sharing=locked \
    set -eu; \
    target="$(rust-target "$TARGETARCH")"; \
    if [ -z "$CARGO_BUILD_JOBS" ]; then unset CARGO_BUILD_JOBS; fi; \
    if [ -z "$CARGO_PROFILE_RELEASE_LTO" ]; then unset CARGO_PROFILE_RELEASE_LTO; fi; \
    cargo zigbuild --release --locked --target "$target" -p beacon-server; \
    install -D -m 0755 "target/$target/release/beacon-server" /out/beacon-server; \
    install -D -m 0755 "target/$target/release/beacon-media-worker" /out/beacon-media-worker

# ---------------------------------------------------------------- media directory
# The media volume is mounted on /var/lib/beacon/media (BEACON_MEDIA_DIR in the compose files). A
# new, empty volume takes the owner and mode of the directory it's mounted on, so the image has
# that directory, owned by the nonroot user. The runtime stage has no shell to make it: it's made
# here, empty, and copied. (COPY makes it 0755, whatever the mode here.)
FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-alpine AS media-dir
RUN mkdir -p /out/media

# ---------------------------------------------------------------- runtime
FROM gcr.io/distroless/static-debian13:nonroot AS runtime
COPY --from=builder /out/beacon-server /app/beacon-server
COPY --from=builder /out/beacon-media-worker /app/beacon-media-worker
COPY --from=web /src/apps/web/dist /app/web
COPY --from=media-dir --chown=65532:65532 /out/media /var/lib/beacon/media
ENV BEACON_BIND=0.0.0.0:8080 \
    BEACON_WEB_DIR=/app/web \
    BEACON_LOG_FORMAT=json
# distroless's "nonroot" user, given numerically so runtimes can check it isn't root.
USER 65532:65532
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=2s --retries=3 \
  CMD ["/app/beacon-server", "healthcheck"]
ENTRYPOINT ["/app/beacon-server"]
CMD ["serve"]
# Build identity comes last, so a new commit doesn't invalidate the layers above.
ARG VERSION=dev
ARG GIT_SHA=dev
ARG BUILD_SOURCE=manual
ARG SOURCE_URL=https://github.com/nicolabortignon/beacon
LABEL org.opencontainers.image.title="beacon-server" \
      org.opencontainers.image.description="Self-hosted company communications: web app and API server" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${GIT_SHA}" \
      org.opencontainers.image.source="${SOURCE_URL}" \
      io.beacon.build.source="${BUILD_SOURCE}"
ENV BEACON_GIT_SHA=${GIT_SHA}
