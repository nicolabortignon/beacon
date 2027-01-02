#!/usr/bin/env bash
# Dependency advisories, before each release (security baseline F7). The agents don't install
# tools, so the Rust check runs cargo-audit in a throwaway rust container: only Cargo.lock goes
# in (read-only), and a named volume keeps the cargo-audit build and the RustSec database
# between runs. npm's own audit needs nothing extra.
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 1
status=0

echo "==> npm audit --omit=dev (production dependencies of every workspace)"
npm audit --omit=dev || status=1

echo "==> cargo audit (RustSec advisories for Cargo.lock, in a container)"
docker run --rm \
  -v "$PWD/Cargo.lock:/src/Cargo.lock:ro" \
  -v beacon-cargo-audit:/cache \
  -e CARGO_HOME=/cache/cargo \
  rust:1.101-bookworm \
  sh -c 'test -x /cache/bin/cargo-audit || cargo install --locked --quiet --root /cache cargo-audit; /cache/bin/cargo-audit audit --file /src/Cargo.lock --db /cache/advisory-db' \
  || status=1

exit $status
