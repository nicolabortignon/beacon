# Workplace from Meta: feature inventory and Beacon prioritisation

> Status: written 2026-12-30 from product knowledge, without live verification. The research agent assigned to this topic was blocked, and Workplace's own help centre has been offline since the shutdown. Treat specific claims about Workplace as "to the best of our knowledge". The prioritisation is Beacon's own.

Beacon is an original product. Workplace is a reference for **which capabilities a company relied on**, not for its look, names, artwork or wording.

## Context

- Workplace was Meta's enterprise social network: Facebook-style groups and feeds, plus Workplace Chat, live video and admin tooling.
- Meta announced in 2024 that it would wind the product down: usable until the end of August 2025, read-only until the end of May 2026, then closed. This is from memory and wasn't re-verified.
- Organisations that ran their internal comms on it (often frontline-heavy: retail, manufacturing, hospitality) needed a replacement. Beacon targets that gap, self-hosted.

## 1. Inventory

Complexity notes assume a self-hosted rebuild in Rust plus TypeScript clients.

### Identity and access
- **Email invites and claim links.** Admins invite by email or CSV, and users claim their account. Simple.
- **SSO.** SAML 2.0 with the usual identity providers (Entra ID/Azure AD, Okta, OneLogin, Ping, ADFS, Google). In Rust, OIDC is mature (`openidconnect`); SAML is weaker, so start with OIDC, which every major IdP also supports.
- **Automated provisioning.** SCIM / account-management API, plus Entra ID and Okta connectors that create, update and deactivate people. Medium: SCIM's core user and group endpoints are well defined.
- **Frontline access.** Access codes and username logins for people without corporate email, and shared devices. Medium; important for deskless workforces.
- **Guests and multi-company groups.** External people limited to the specific groups and chats they're added to, clearly marked as external. Large: it touches every permission check.
- **Security controls.** 2FA, password policy, session duration, "log out all sessions", MDM integration for the mobile apps.
- **Account lifecycle.** Invited, active, deactivated (content kept), deleted (with a content-handling choice).

### People
- **Profiles.** Photo, cover, title, department, division, location, manager and direct reports, start date, contact details, pronouns, about/skills, and admin-defined custom fields.
- **Directory and org chart.** Search and filters, manager chains, an interactive chart.
- **Signals.** Online presence in chat, work anniversaries (and optionally birthdays).

### Groups (the core unit of Workplace)
- **Privacy.** Open (visible, anyone can join), closed (visible, content for members, join by request), secret (invisible to non-members).
- **Posting modes.** Everyone, admins only (announcement groups), or post approval by moderators.
- **Membership automation.** Default/mandatory groups filled automatically from profile attributes; company-wide groups.
- **Multi-company groups** shared with partner organisations.
- **Roles.** Group admin and moderator. Settings: name, description, cover, privacy, membership approval, posting permissions, linked sub-groups.
- **Within a group.** Pinned/announcement posts, a files tab, an events tab, group chat, insights for group admins, topics/hashtags, learning units in learning-type groups.

### Posts and content
- **Composer.** Text with formatting (bold, italic, headings, lists, quotes, code), @mentions, #hashtags, link previews, multiple photos, videos, GIFs, files, polls.
- **Long-form.** Long-form posts/notes with a title and cover.
- **Lifecycle.** Scheduled posts, drafts, edit and delete, share to another group or into chat.
- **Engagement.** Save posts, follow/unfollow a post's notifications, "seen by" lists, automatic translation into the reader's language.
- **Company announcements.** Important posts pushed to everyone's feed, some requiring acknowledgement.
- **Moderation.** Report a post or comment to group admins or company admins; approval queues in moderated groups.

### Comments and reactions
- Comments with one level of replies, mentions, photos/GIFs, reactions on comments, edit/delete.
- A fixed reaction set (Facebook's six). Beacon uses its own set.

### Feeds and notifications
- **Home feed.** Ranked by default with a "recent" option. Important posts are surfaced first, with unseen indicators.
- **Notifications.** In-app, mobile push and email digests. Per-group levels (roughly: all posts / highlights / off), and priority notifications admins can use for critical messages.

### Workplace Chat
- **Messaging.** 1:1 and group chats, group-linked chats, attachments, voice messages, reactions, replies, edits/unsend, read receipts, typing, presence, in-chat search.
- **Calls.** Audio/video calls, screen share, and persistent video rooms (very large to build: needs an SFU such as LiveKit).
- **Bots and chat policies.** Bots and integrations in chat; admin controls over chat retention and over who can message whom.

### Broadcast and engagement tools
- **Live video.** Broadcasts with Q&A, captions and recordings. Very large.
- **Events.** RSVP, reminders, calendar export, event posts.
- **Knowledge Library.** Curated, permissioned pages/articles in categories with nominated editors.
- **Surveys.** Admin-run, anonymous options, targeting, results.
- **Safety Check.** Crisis check-in with a dashboard of who is safe or needs help.
- **Recognition.** Badges and kudos.
- **Learning and journeys.** Course units with completion tracking, plus automated onboarding sequences for new hires.

### Integrations
- **Graph API, webhooks and bots.** A content and admin API, webhooks, and custom integrations/bots with scoped permissions.
- **Third-party apps.** Directory integrations (Microsoft 365/SharePoint/OneDrive, Google Drive, Dropbox, Box, ServiceNow, HR systems) and rich link previews for document links.

### Admin panel
- **People management.** Invite/import, edit profiles, deactivate/reactivate/delete, reset sessions, frontline codes, guests.
- **Admin roles.** A full-access admin plus custom admin roles assembled from permissions: people management, content moderation, security settings, integrations, analytics, company settings. The exact Workplace list wasn't verified.
- **Groups oversight.** All groups, archive/delete, change group admins, default groups.
- **Content moderation.** A reported-content queue, removals, keyword alerts/monitoring, later automated detection.
- **Data governance.** Retention policies per content type, data export, legal hold, eDiscovery, GDPR requests, admin audit log.
- **Settings.** Company settings, branding, feature toggles, security settings.
- **Analytics.** Company engagement dashboard, group insights, post reach, survey results.

### Platform
- **Apps.** iOS/Android apps (for a time a separate chat app), desktop web, desktop chat app.
- **Platform services.** Search across people, groups, posts, files, chats and knowledge, with filters. Accessibility (alt text, captions), 100+ UI languages, auto-translation.

## 2. Core MVP

What a ~3,000-person company needs on day one to run its internal comms on Beacon:

1. **Identity from Microsoft Entra ID** (owner requirement). Entra sign-in (OIDC) plus directory sync from Microsoft Graph, so people, attributes, managers and leavers are managed in Entra. Local accounts with invites cover first-run setup, break-glass access and orgs without Entra.
2. **People.** Profiles and a searchable directory with manager and department info.
3. **Groups.** Open/closed/secret, group admins and moderators, announcement-only groups, and an "everyone" group everyone is automatically in.
4. **Posts that carry real comms.** Formatting, mentions, hashtags, photos, files, link previews, polls, comments with replies, reactions, "seen by".
5. **Company announcements.** Important posts that reach everyone and track acknowledgement.
6. **A home feed** that doesn't hide things: chronological, with announcements pinned until read.
7. **Chat.** 1:1 and group, realtime, receipts, presence, attachments.
8. **Notifications.** In-app, mobile push and essential emails, with per-group control.
9. **Search** over people, groups, posts and chats that respects permissions.
10. **Admin and safety.** Admin console, report/moderation queue, audit log.
11. **Web, iOS and Android apps** with the above (admin console on web only at first).
12. **Operations.** Easy Docker deployment, backups, health checks, auto-update.

Calls/live video, Knowledge Library, events, surveys, SCIM, guests and retention/eDiscovery follow soon after (P1/P2). They matter, but a company can start without them.

## 3. Prioritised feature table

Priority: **P0** = MVP (v0.1.0), **P1** = soon after MVP, **P2** = later, **P3** = probably never.
Difficulty (rough, agent-assisted): **S** ≤ 1 day, **M** 2–4 days, **L** 1–2 weeks, **XL** > 2 weeks.
Ordered by priority, then by build order.

| ID | Feature | Area | Pri | Diff | Depends on | Notes |
|---|---|---|---|---|---|---|
| F01 | Local accounts: email + password (argon2id), invite links/emails, password reset | Identity | P0 | M | SMTP optional | Admin-issued reset links when SMTP isn't set up |
| F02 | Sessions: web cookie + mobile bearer, session list, log out everywhere | Identity | P0 | S | F01 | Opaque tokens, hashed at rest |
| F03 | Microsoft Entra ID sign-in (OIDC + PKCE, handled by the server for web and mobile); generic OIDC (Google, Okta) on the same code path | Identity | P0 | M | F01 | Primary identity provider (owner requirement); SAML deferred (F71) |
| F04 | Org roles and permissions (owner, admin, granular admin roles, member, guest) | Governance | P0 | M | — | See section 4 |
| F05 | Profiles: photo, cover, title, department, location, manager, contact, pronouns, bio, time zone | People | P0 | M | media | |
| F06 | Directory: search and filters, profile pages, manager chain on profile | People | P0 | S | F05, F22 | |
| F07 | Groups: open/closed/secret, join/request/approve, invite, leave, archive | Groups | P0 | M | F04 | |
| F08 | Group roles (admin/moderator/member) and posting modes (everyone, admins only) | Groups | P0 | M | F07 | |
| F09 | Default/mandatory groups (all-company auto-join; admin-assigned required groups) | Groups | P0 | S | F07 | |
| F10 | Posts: rich text (Markdown subset), edit/delete, pin in group | Content | P0 | M | — | One canonical content format on all platforms |
| F11 | @mentions (people) and #hashtags (link to search) | Content | P0 | M | F10 | Group mentions later |
| F12 | Attachments: multiple images (thumbnails, EXIF/GPS stripped), files with previews | Content | P0 | L | media pipeline | Size limits; MIME sniffing |
| F13 | Link previews (OpenGraph, SSRF-safe) | Content | P0 | M | F10 | |
| F14 | Polls in posts (single/multiple choice, closing date, results) | Content | P0 | M | F10 | |
| F15 | Comments with one level of replies, mentions, image attachments | Content | P0 | M | F10 | |
| F16 | Reactions on posts and comments (fixed set), "who reacted" | Content | P0 | S | F10, F15 | Beacon's own reaction set |
| F17 | Seen-by counts (list visible to author and admins) | Content | P0 | S | F10 | |
| F18 | Company announcements: pinned atop every feed until acknowledged, acknowledgement tracking | Comms | P0 | M | F10, F04 | Comms admin role |
| F19 | Home feed (followed groups + announcements, chronological, unread markers) and group feeds | Feed | P0 | M | F10 | Ranked option later (F40) |
| F20 | Save posts; follow/unfollow post notifications; mute | Feed | P0 | S | F10 | |
| F21 | In-app notification centre (realtime) with per-group levels | Notifications | P0 | M | F27 | |
| F22 | Search: people, groups, posts, comments, chats (permission-aware), typeahead | Search | P0 | L | — | Postgres FTS + trigram first |
| F23 | Chat: 1:1 and group, formatted text, attachments, reactions, replies, edit/delete | Chat | P0 | L | F27 | |
| F24 | Chat: typing, read receipts, presence, unread counts across devices | Chat | P0 | M | F23, F27 | |
| F25 | Mobile push (APNs/FCM sent directly by the server) | Notifications | P0 | M | F21 | No third-party push relay |
| F26 | Essential email: invites, password reset, missed-activity summary | Notifications | P0 | M | SMTP | |
| F27 | Realtime: WebSocket event stream with resume, multi-device sync | Platform | P0 | L | — | Foundation for chat and live updates |
| F28 | Report content → moderation queue; remove/restore with reason; author notified | Moderation | P0 | M | F04 | Soft removal |
| F29 | Admin console: people (invite, CSV import, deactivate, roles), groups oversight, org settings (name, logo, domains, SSO, SMTP, features) | Admin | P0 | L | F04 | Web only at first |
| F30 | Audit log (immutable, filterable, exportable) | Governance | P0 | S | F04 | Every admin/moderator action |
| F31 | Web app: responsive, keyboard-accessible, light/dark | Clients | P0 | XL | — | React Spectrum S2 |
| F32 | iOS and Android apps: feed, groups, chat, notifications, profiles, search, composer | Clients | P0 | XL | — | Expo / React Native |
| F33 | Self-hosting: Docker Compose, scheduled backups + restore, health/metrics, auto-update | Ops | P0 | L | — | NAS is the test bed |
| F34 | Security baseline: rate limits, CSP/headers, CSRF, upload validation, lockout, password policy | Security | P0 | M | — | |
| F35 | Accessibility (WCAG 2.2 AA) and i18n-ready strings (English first) | Clients | P0 | M | — | Ongoing |
| F77 | Entra directory sync via Microsoft Graph: users, attributes, manager, photo, enabled state, group-scoped; deprovisioning revokes sessions | Identity | P0 | L | F03, F05 | Pull-based (outbound HTTPS only), so it works behind NAT; SCIM (F36) is the push alternative |
| F36 | SCIM 2.0 provisioning (users and groups) | Identity | P1 | L | F04 | For IdPs other than Entra, or Entra when the server is reachable from Microsoft's cloud |
| F37 | Auto-membership rules (groups by department/location/custom field) | Groups | P1 | M | F36 or F39 | |
| F38 | Interactive org chart | People | P1 | M | F05 | |
| F39 | Custom profile fields (admin-defined) | People | P1 | M | F05 | |
| F40 | Follow people; optional ranked "top posts" feed | Feed | P1 | M | F19 | Chronological stays default |
| F41 | Scheduled posts and drafts | Content | P1 | M | F10, jobs | |
| F42 | Post approval queue for moderated groups | Groups | P1 | M | F08 | |
| F43 | Keyword alerts for moderators | Moderation | P1 | M | F28 | |
| F44 | Email digests, quiet hours, notification schedules | Notifications | P1 | M | F26 | |
| F45 | Knowledge Library: pages, categories, audience permissions, editors | Knowledge | P1 | L | F04 | |
| F46 | Events: create, RSVP, reminders, .ics invites | Events | P1 | M | F10 | |
| F47 | Video uploads: poster frames, transcoding, streaming playback | Content | P1 | L | F12 | ffmpeg |
| F48 | Voice messages; chats linked to groups | Chat | P1 | M | F23 | |
| F49 | Guests/external users and multi-company groups | Identity | P1 | L | F04, F07 | Touches every permission check |
| F50 | MFA for local accounts (TOTP), passkeys (WebAuthn) | Security | P1 | M | F01 | SSO users get MFA from their IdP |
| F51 | Retention policies per content type; soft-delete windows | Governance | P1 | M | jobs | |
| F52 | Data export (personal GDPR export, org export); account deletion with content handling | Governance | P1 | M | — | |
| F53 | Analytics: company dashboard, group insights, post reach, acknowledgement rates | Analytics | P1 | M | — | |
| F54 | Integrations: API tokens, outgoing and incoming webhooks, bot accounts | Integrations | P1 | M | F04 | |
| F55 | Installable PWA and web push | Clients | P1 | M | F31 | iOS Safari limits apply |
| F56 | Surveys (anonymous option, targeting, results) | Comms | P1 | L | F04 | |
| F57 | Safety Check (crisis check-in) | Comms | P1 | M | F25 | |
| F58 | Recognition: kudos posts and profile badges | Culture | P1 | S | F10 | |
| F59 | Post/comment translation via an optional self-hosted engine | Content | P1 | M | — | e.g. LibreTranslate |
| F60 | UI localisation (multiple languages) | Clients | P1 | M | F35 | |
| F61 | Group files tab and file search | Groups | P1 | M | F12, F22 | |
| F62 | Share a post to another group or into chat | Content | P1 | S | F10, F23 | |
| F63 | Mobile offline: cached feed and chats, outbox for posts/messages | Clients | P1 | L | F32 | Idempotency keys server-side |
| F64 | Audio/video calls and screen share (self-hosted LiveKit SFU) | Chat | P2 | XL | F23 | Optional extra container |
| F65 | Live broadcasts with Q&A and recordings | Comms | P2 | XL | F64 | |
| F66 | Legal hold and eDiscovery search/export | Governance | P2 | L | F51 | Compliance role only |
| F67 | Automated moderation assistance (optional local classifiers) | Moderation | P2 | L | F28 | |
| F68 | Learning: courses, modules, completion tracking | Learning | P2 | L | F45 | |
| F69 | Onboarding journeys for new hires | Comms | P2 | M | F36 | |
| F70 | Frontline access: access codes, no-email accounts, shared devices | Identity | P2 | M | F01 | |
| F71 | SAML 2.0 SSO | Identity | P2 | L | F03 | |
| F72 | Desktop app wrapper (Tauri) with native notifications | Clients | P2 | M | F31 | |
| F73 | Horizontal scale-out: replicas, NATS fan-out, S3 media, read replicas | Ops | P2 | L | — | Design for it now, build later |
| F74 | Org branding: accent colour, logo, app name | Admin | P2 | S | F29 | Within Spectrum's rules |
| F75 | Goals/OKRs | Culture | P2 | L | — | |
| F76 | Optional AI assistance (summaries, smart search) with a self-hosted model | Platform | P2 | L | F22 | Opt-in only |
| F78 | Microsoft 365 integrations: Teams notifications/links, Outlook calendar for events, SharePoint/OneDrive link previews | Integrations | P2 | L | F03, F46 | |
| — | Marketplace, fundraisers, stories, VR rooms | — | P3 | — | — | Out of scope |

## 4. Recommended role model

### Org-level roles

A person can hold several of the granular roles.

| Role | Purpose |
|---|---|
| **Owner** (1–3 people) | Ultimate control: manage admins and owners, security/SSO, compliance and destructive org-wide operations. Break-glass account. |
| **Admin** | Day-to-day administration across people, groups, settings and moderation. Can't manage owners or run compliance actions. |
| **People admin** | Invite/import, edit profiles, deactivate/reactivate, reset sessions, manage guests. |
| **Comms admin** | Company announcements, mandatory groups, scheduled company posts, Knowledge Library, branding. |
| **Moderator** | Moderation queue, remove/restore content, keyword alerts, temporary posting restrictions. |
| **Security admin** | SSO/SCIM, session and MFA policy, API tokens, audit log. |
| **Compliance officer** | Retention, exports, legal hold, eDiscovery, including access to private content. Every access is audited and visible to owners. |
| **Analyst** | Read-only analytics. |
| **Integrations admin** | Bots, webhooks, API tokens. |
| **Member** | Employees. Can create groups (org setting: everyone, or admins only). |
| **Guest** (P1) | External. Only sees what they're explicitly added to; can't browse the directory; "External" badge everywhere. |
| **Frontline** (P2) | Member without corporate email (access code), possibly on shared devices. |
| **Bot / service account** (P1) | Token-scoped and owned by an integrations admin. |

### Group-level roles
- **Group admin:** settings, membership, roles, pin, archive.
- **Group moderator:** approve members/posts, remove posts/comments, mute members.
- **Member.**

Announcement groups restrict posting to group admins (and comms admins for company-wide groups).

### Chat roles
- Group-chat admin (rename, add/remove people) and members. 1:1 chats have no roles.

### Permission matrix (✓ = allowed, ◐ = scoped/limited)

| Capability | Owner | Admin | People | Comms | Mod | Security | Compliance | Analyst | Integrations | Member | Guest |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Manage owners/admin roles | ✓ | ◐ (non-owner, non-admin roles) | | | | | | | | | |
| Org settings, features, branding | ✓ | ✓ | | ◐ (branding) | | | | | | | |
| SSO / SCIM / session & MFA policy | ✓ | | | | | ✓ | | | | | |
| Invite, import, edit, deactivate people | ✓ | ✓ | ✓ | | | | | | | | |
| Groups oversight (archive, transfer, default groups) | ✓ | ✓ | | ✓ | | | | | | | |
| Company announcements / mandatory groups | ✓ | ✓ | | ✓ | | | | | | | |
| Moderation queue, remove/restore content | ✓ | ✓ | | | ✓ | | | | | ◐ (own groups if group mod) | |
| Audit log | ✓ | ✓ | | | | ✓ | ✓ | | | | |
| Retention, export, legal hold, eDiscovery | ✓ | | | | | | ✓ | | | | |
| Read private chats / secret groups (audited) | ◐ (via compliance flow) | | | | | | ◐ (audited) | | | | |
| Analytics | ✓ | ✓ | | ✓ | | | | ✓ | | ◐ (own posts/groups) | |
| Bots, webhooks, API tokens | ✓ | ✓ | | | | ✓ | | | ✓ | | |
| Create groups | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ (org setting) | |
| Post / comment / chat | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ (joined spaces only) |

*Note (2027-01-02, Peacock): the row "Read private chats / secret groups" now holds for private chats only; Beacon's owners and admins read every group, secret ones included (see principle 4 below).*

### Governance safeguards (common sense for running a whole company's comms)
1. **Audit everything.** Every admin and moderator action lands in an append-only audit log (who, what, when, from where, before/after). It's visible to owners and security admins and can be exported.
2. **Never orphan the org.** The last owner can't be demoted or deactivated. Owner changes notify every owner.
3. **Undo before delete.** Removals, group deletions and deactivations are soft and restorable for 30 days. Only retention jobs hard-delete.
4. **Private stays private.** Admins can't read 1:1 chats or secret groups. Access happens only through an explicit compliance flow, which is audited and surfaced to owners. *(2027-01-02, Peacock: by the owner's decision, organisation owners and admins read every group, secret ones included, without joining; joining a secret group is audited and told to its members, and opening one they aren't in is audited. Private chats stay private. See `docs/plans/2027-01-02-peacock-admins-see-secret-groups.md`.)*
5. **Least privilege.** Use granular roles over blanket admin. Mass actions (bulk deactivate, company-wide announcement) need the matching role and an explicit confirmation.
6. **Transparent moderation.** Removed content shows a placeholder with the reason category, and the author is notified.
7. **Scoped automation.** Service tokens are scoped, expiring and attributable to the person who created them.
8. **Clear audiences.** External people are always visibly marked, and "who can see this" is shown before posting.

## 5. UX lessons

These come from widely reported user and admin feedback (general knowledge, not re-verified):

- **Loved:**
  - Felt familiar from day one, so it needed almost no training.
  - Mobile-first, which suited frontline staff.
  - Groups as the unit of organisation.
  - Live video for all-hands.
  - Chat built into the same product.
- **Disliked:**
  - The ranked feed hid important posts.
  - Notification overload.
  - Search was weak.
  - Chat lived in a separate app for a long time.
  - File handling was thin.
  - Office documents weren't integrated deeply.
  - Admin analytics were limited.
  - People were uneasy about a social-media company holding company data.
  - The shutdown stranded customers.
- **What Beacon does about it:**
  - Chronological feed by default, with announcements pinned until acknowledged.
  - Calm notifications: sensible defaults, digests, per-group control.
  - Fast, permission-aware search as a first-class feature.
  - Chat and feed in one app.
  - Excellent file previews.
  - Strong admin and governance tooling.
  - Self-hosted data ownership, so no vendor can switch it off.
