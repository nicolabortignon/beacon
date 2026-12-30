#!/usr/bin/env bash
#
# One-time NAS setup so Beacon's deploy scripts can reach the NAS without prompts.
# Run it yourself in a terminal (it asks for your NAS password and sudo password):
#
#   ./scripts/nas/bootstrap.sh
#
# What it does:
#   1. Creates a dedicated deploy key at ~/.config/beacon/nas_ed25519 (no passphrase,
#      used only for the NAS).
#   2. Authorises that key on the NAS.
#   3. Lets your NAS user run Docker without a password prompt (docker group if the
#      Docker socket is group-owned, otherwise a sudoers rule limited to the docker binary).
#   4. Saves the settings to ~/.config/beacon/nas.env and checks everything works.
#
# Safe to re-run. Defaults can be overridden: NAS_HOST=... NAS_USER=... ./scripts/nas/bootstrap.sh
set -euo pipefail

CONF_DIR="$HOME/.config/beacon"
CONF="$CONF_DIR/nas.env"
# shellcheck disable=SC1090
[ -f "$CONF" ] && . "$CONF"
NAS_HOST="${NAS_HOST:-192.168.1.103}"
NAS_USER="${NAS_USER:-Nicola}"
NAS_KEY="${NAS_KEY:-$CONF_DIR/nas_ed25519}"

if [ -t 0 ]; then
  read -r -p "NAS address [$NAS_HOST]: " answer; NAS_HOST="${answer:-$NAS_HOST}"
  read -r -p "NAS SSH user [$NAS_USER]: " answer; NAS_USER="${answer:-$NAS_USER}"
fi
TARGET="$NAS_USER@$NAS_HOST"

mkdir -p "$CONF_DIR"
chmod 700 "$CONF_DIR"
if [ ! -f "$NAS_KEY" ]; then
  echo "==> Creating deploy key $NAS_KEY"
  ssh-keygen -q -t ed25519 -N "" -C "beacon-deploy@$(hostname -s)" -f "$NAS_KEY"
fi

KEY_SSH=(ssh -i "$NAS_KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=8 -o StrictHostKeyChecking=accept-new)

# 1-2. Key login
if "${KEY_SSH[@]}" "$TARGET" true 2>/dev/null; then
  echo "✓ Deploy key already works"
else
  echo "==> Authorising the deploy key on $TARGET (enter your NAS password when asked)"
  if command -v ssh-copy-id >/dev/null 2>&1; then
    ssh-copy-id -i "$NAS_KEY.pub" -o StrictHostKeyChecking=accept-new "$TARGET"
  else
    ssh -o StrictHostKeyChecking=accept-new "$TARGET" \
      'mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys' < "$NAS_KEY.pub"
  fi
  if ! "${KEY_SSH[@]}" "$TARGET" true 2>/dev/null; then
    # sshd refuses keys when the home folder or ~/.ssh is group/world-writable.
    echo "==> Key login refused; tightening home and ~/.ssh permissions on the NAS (password again)"
    ssh -o StrictHostKeyChecking=accept-new "$TARGET" \
      'chmod go-w "$HOME" && chmod 700 "$HOME/.ssh" && chmod 600 "$HOME/.ssh/authorized_keys"'
    "${KEY_SSH[@]}" "$TARGET" true || {
      echo "✗ Key login still fails. Check that public-key SSH login is allowed in the NAS settings." >&2
      exit 1
    }
  fi
  echo "✓ Key login works"
fi

# 3. Password-less Docker
docker_mode() {
  "${KEY_SSH[@]}" "$TARGET" \
    'if docker info >/dev/null 2>&1; then echo docker; elif sudo -n docker info >/dev/null 2>&1; then echo "sudo -n docker"; fi'
}
NAS_DOCKER="$(docker_mode)"
if [ -n "$NAS_DOCKER" ]; then
  echo "✓ Docker already usable without a password ($NAS_DOCKER)"
else
  echo "==> Granting $NAS_USER password-less Docker (enter your NAS sudo password when asked)"
  REMOTE_SCRIPT='set -e
sock=/var/run/docker.sock
group="$(stat -c %G "$sock" 2>/dev/null || true)"
if [ "$group" = "docker" ]; then
  sudo usermod -aG docker "$USER"
  echo "✓ Added $USER to the docker group"
else
  docker_bin="$(command -v docker)"
  rule="$USER ALL=(root) NOPASSWD: $docker_bin"
  printf "%s\n" "$rule" | sudo tee /etc/sudoers.d/beacon-docker >/dev/null
  sudo chmod 440 /etc/sudoers.d/beacon-docker
  sudo visudo -cf /etc/sudoers.d/beacon-docker >/dev/null
  echo "✓ Added sudoers rule: $rule"
fi'
  encoded="$(printf '%s' "$REMOTE_SCRIPT" | base64 | tr -d '\n')"
  # -t gives sudo a terminal for the password prompt; the script arrives on bash's stdin.
  ssh -t -i "$NAS_KEY" -o IdentitiesOnly=yes "$TARGET" "echo $encoded | base64 -d | bash"
  NAS_DOCKER="$(docker_mode)"
  [ -n "$NAS_DOCKER" ] || { echo "✗ Docker still needs a password on the NAS." >&2; exit 1; }
  echo "✓ Docker usable without a password ($NAS_DOCKER)"
fi

# 4. Save settings and report
cat > "$CONF" <<EOF
# Written by scripts/nas/bootstrap.sh — read by Beacon's NAS deploy scripts.
NAS_HOST=$NAS_HOST
NAS_USER=$NAS_USER
NAS_KEY=$NAS_KEY
NAS_DOCKER="$NAS_DOCKER"
EOF
chmod 600 "$CONF"

echo
echo "==> NAS summary"
"${KEY_SSH[@]}" "$TARGET" "
  echo \"host:    \$(hostname) (\$(uname -m))\"
  . /etc/os-release 2>/dev/null && echo \"os:      \$PRETTY_NAME\"
  echo \"docker:  \$($NAS_DOCKER version --format '{{.Server.Version}}' 2>/dev/null)\"
  echo \"compose: \$($NAS_DOCKER compose version --short 2>/dev/null)\"
  echo \"memory:  \$(free -h 2>/dev/null | awk '/^Mem:/{print \$2\" total, \"\$7\" available\"}')\"
  echo \"disk:    \$(df -h /volume1 2>/dev/null | awk 'NR==2{print \$4\" free of \"\$2}')\"
"
echo
echo "✓ Done. Settings saved to $CONF"
