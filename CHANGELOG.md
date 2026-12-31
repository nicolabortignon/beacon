# Changelog

All notable changes to Beacon are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.0.2] - 2026-12-31

### Added
- First-run setup: whoever opens a fresh Beacon with the one-time setup token (printed in the server log, or by `beacon-server setup-token`) creates the organisation and becomes its owner.
- Sign-in with email and password on web (HttpOnly session cookie) and mobile (bearer token kept in the device's secure storage), sign-out, and a list of signed-in devices where you can sign out of any of them.
- Invites: owners and admins create invite links to share by hand (no email yet); only owners can invite or revoke admins. Accepting an invite creates the account.
- Profiles you can edit, and a people directory with search, managers and direct reports, on web and mobile.
- An audit log of setup, invites, sign-outs and profile changes.
- Accounts are keyed on identity provider, tenant and subject, ready for Microsoft Entra ID sign-in.

### Security
- Passwords hashed with Argon2id, with length and common-password checks; one answer for every failed sign-in.
- Rate limits on sign-in, setup and invite acceptance. Repeated wrong passwords hold back only the addresses they came from, so nobody can lock a colleague out.
- Cookie sessions require the `X-Beacon-Client` header and a same-origin `Origin`; forwarded client addresses are trusted only from proxies listed in `BEACON_TRUSTED_PROXIES`.
- Names reject invisible and text-direction control characters; request bodies reject unknown fields.

## [0.0.1] - 2026-12-31

### Added
- Research notes (feature priorities and roles, Spectrum 2 implementation, client stack), system design and the v0.0.1 plan.
- Monorepo scaffold: Rust and npm workspaces, pinned toolchains, developer environment script.
- One-time NAS access bootstrap script.
- Server skeleton in Rust: health and readiness endpoints, configuration, database migrations on startup, the OpenAPI contract, security headers on every response and structured logs.
- Web app shell on React Spectrum 2, with Switzer and Geist Mono, responsive navigation and no third-party requests.
- Spectrum 2 design tokens, a React Native component kit and the mobile app shell, which connects to a Beacon server.
- Container image and Compose stack, NAS deploys from the Mac with backups and automatic rollback, an auto-updater on the NAS and the release script.
