# Changelog

All notable changes to Beacon are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

Each release opens with a one-line summary: a sentence under its heading, before its first section, which the web app's "What's new" page shows as the release's highlight. Write it under "Unreleased" with the entries; `scripts/release.sh` moves it to the new version with them. Leave web addresses out: the web app builds this whole file in, and its build refuses addresses of other sites.

## [Unreleased]

## [0.0.3] - 2026-12-31

Groups, posts in Beacon Markdown and feeds, on web and mobile.

### Added
- Groups: open groups anyone can join, closed groups people ask to join, and secret groups that only their members can find. Anyone can create a group and becomes its admin. Admins and moderators add people, answer requests and remove members; admins change roles and settings and archive groups. A group always keeps an admin.
- A company-wide "Everyone" group: setup creates it (instances set up earlier get it on upgrade), everyone is in it with their organisation role, and nobody can leave it.
- Posts in Beacon Markdown (CommonMark with strikethrough, bare links and chat-style line breaks; raw HTML shows as text and images as links), with @mentions of people and #hashtags. Authors edit their posts, and earlier versions are kept; authors, group admins and moderators delete them, and admins and moderators pin up to three per group.
- Feeds: a home feed of your groups' posts with a "New since you last looked" marker, a feed for each group with its pinned posts first, and a feed for each hashtag. Feeds check for new posts every minute and when you come back, without moving what you're reading.
- A WYSIWYG composer on the web, with Markdown shortcuts, a toolbar and suggestions for people and hashtags; a post the server refuses stays in the feed to send again, edit or discard. On mobile, a composer with a Markdown toolbar, suggestions above the keyboard and mentions shown as names.
- Group pages with posts, details and members, and screens to find, create and manage groups, on web and mobile.

### Security
- Who can see what is decided in one place. Secret groups, their posts, members and hashtags answer "not found" to everyone outside them, organisation owners and admins included, and stay out of feeds and hashtag counts. Closed groups show their posts to members only.
- Post bodies are checked on the server: up to 20,000 characters with something visible, no control characters but tab and newline, at most 50 mentions and 30 hashtags, and nothing the apps would show differently from what was written (lists and quotes nested 20 deep, or lines indented so they could show as code). Posts are never rendered as HTML, and only `http`, `https` and `mailto` links become links.
- Posting is safe to retry: repeating a request with its `Idempotency-Key` returns the original post, and a key reused for a different post is refused.
- Creating posts and groups shares a limit of 20 a minute per person. Group changes and moderators' actions on posts are audited.

### Fixed
- NAS deploys: PostgreSQL moves to the configured volume with Beacon stopped, whatever the Compose version. A database that can't be queried, or whose volume isn't recorded, is no longer taken for an empty one. Backups wait for an unfinished restore, a restore always tries its safety dump first and says when a failed restore left the database unchanged, and logs of background runs belong to the stack's owner.

## [0.0.2] - 2026-12-31

First-run setup, sign-in, invites, profiles and the people directory.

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

The walking skeleton: the server, the web shell, the mobile app and NAS deployment.

### Added
- Research notes (feature priorities and roles, Spectrum 2 implementation, client stack), system design and the v0.0.1 plan.
- Monorepo scaffold: Rust and npm workspaces, pinned toolchains, developer environment script.
- One-time NAS access bootstrap script.
- Server skeleton in Rust: health and readiness endpoints, configuration, database migrations on startup, the OpenAPI contract, security headers on every response and structured logs.
- Web app shell on React Spectrum 2, with Switzer and Geist Mono, responsive navigation and no third-party requests.
- Spectrum 2 design tokens, a React Native component kit and the mobile app shell, which connects to a Beacon server.
- Container image and Compose stack, NAS deploys from the Mac with backups and automatic rollback, an auto-updater on the NAS and the release script.
