# shellcheck shell=bash
# Source this before running project commands:
#
#   source scripts/dev/env.sh
#
# - Puts the pinned toolchains first on PATH when they're installed in the home folder:
#   Node 26 LTS (~/.local/node26) and Rust (~/.cargo).
# - Inside sandboxes that can't read ~/.docker/config.json, points the Docker CLI at Docker
#   Desktop's socket and uses a throwaway config dir with Docker Desktop's CLI plugins linked
#   in, so `docker buildx` and `docker compose` keep working. A normal terminal is unaffected.

if [ -d "$HOME/.local/node26/bin" ]; then PATH="$HOME/.local/node26/bin:$PATH"; fi
if [ -d "$HOME/.cargo/bin" ]; then PATH="$HOME/.cargo/bin:$PATH"; fi
export PATH

# No existence test first: some sandboxes hide the file entirely, so `[ -e ]` is false there too.
# Where there is no config at all, the throwaway dir changes nothing.
if ! cat "$HOME/.docker/config.json" >/dev/null 2>&1; then
  export DOCKER_CONFIG="${TMPDIR:-/tmp}/beacon-docker-config"
  mkdir -p "$DOCKER_CONFIG"
  _beacon_plugins="/Applications/Docker.app/Contents/Resources/cli-plugins"
  if [ -d "$_beacon_plugins" ] && [ ! -e "$DOCKER_CONFIG/cli-plugins" ]; then
    ln -s "$_beacon_plugins" "$DOCKER_CONFIG/cli-plugins"
  fi
  unset _beacon_plugins
  if [ -z "${DOCKER_HOST:-}" ] && [ -S "$HOME/.docker/run/docker.sock" ]; then
    export DOCKER_HOST="unix://$HOME/.docker/run/docker.sock"
  fi
fi
