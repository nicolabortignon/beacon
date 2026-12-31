# Beacon NAS updater: polls the repository's main branch, builds new commits with the NAS's
# Docker daemon and deploys them through /stack/beaconctl. See deploy/nas/compose.yaml.
FROM alpine:3.25

# GNU tools instead of BusyBox's (coreutils, diffutils, findutils, gawk, grep, gzip, sed), so
# updater.sh and beaconctl run against the same userland here as on the NAS host (Debian).
# util-linux brings flock.
RUN apk add --no-cache \
      bash ca-certificates curl docker-cli docker-cli-buildx docker-cli-compose \
      git jq openssh-client util-linux \
      coreutils diffutils findutils gawk grep gzip sed

# Pin GitHub's published Ed25519 host key (fingerprint SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU),
# so a first connection can't be intercepted. Other git hosts are trusted on first use and
# remembered in /stack/updater/known_hosts.
RUN echo 'github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl' \
      > /etc/ssh/ssh_known_hosts \
    # The checkout belongs to whoever created it on the NAS; let git use it anyway.
    && git config --system --add safe.directory /stack/src

COPY --chmod=0755 updater.sh /usr/local/bin/updater.sh

ENTRYPOINT ["/usr/local/bin/updater.sh"]
