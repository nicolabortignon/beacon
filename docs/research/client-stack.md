# Client stack (web, iOS, Android)

> Status: written 2026-12-30. Versions were checked against registry.npmjs.org that day (`/latest`). The comparison is our own analysis; the research agent assigned to this topic was blocked.

## Requirements recap

- Polished, fast UX with realtime chat and feeds.
- Offline tolerance: cached content, and an outbox for posts and messages.
- Push notifications.
- Images, video and files.
- A rich composer with @mentions, #hashtags and links.
- Accessibility (WCAG 2.2 AA), i18n, light/dark.
- Spectrum 2 design language.
- Mobile apps connect to a self-hosted server URL chosen at sign-in, with no vendor cloud at runtime.
- Most code is written by AI agents, so type safety, mainstream tooling and shared code matter.

## Mobile: options compared

| Option | UX ceiling | Sharing with web | Spectrum fidelity | Velocity | Risk |
|---|---|---|---|---|---|
| **React Native + Expo** | High (New Architecture, Reanimated, native navigation and sheets) | High: TypeScript API client, domain logic, content parser, i18n, tokens | Good: our own kit built on Spectrum tokens | High: one codebase, huge ecosystem, agents know it well | Low; Expo is mature and backs native modules |
| Native (SwiftUI + Compose) | Highest | None (two more languages) | Good, but built twice | Low: three UI codebases | Low tech risk, high effort |
| Flutter | High | None with a React web app | Medium: Flutter's own rendering, no React Spectrum | Medium | Medium; Dart island |
| Kotlin/Compose Multiplatform | High on Android, maturing on iOS | Low with a React web app | Medium | Medium | Medium |

**Decision: React Native with Expo.**

- One TypeScript codebase serves iOS and Android and shares everything except UI components with the web app.
- The UX ceiling is close to native for this kind of app: lists, sheets, gestures, haptics.
- Native modules remain available when needed.

## Recommended stack

| Concern | Choice | Version (npm, 2026-12-30) | Why |
|---|---|---|---|
| Mobile framework | Expo SDK 58 / React Native 0.89 / React 19.3 | expo 58.1.5, react-native 0.89.1, react 19.3.1 | Current, New Architecture by default |
| Mobile navigation | Expo Router | 58.1.2 | File-based, typed routes, deep links, native stacks |
| Web framework | React 19.3 + Vite 8 | vite 8.4.6, @vitejs/plugin-react 6.4.0 | The Rust server serves a static SPA behind auth, so no SSR is needed |
| Web routing | TanStack Router | 1.172.1 | Fully typed routes and search params, loaders, code splitting |
| Web UI | React Spectrum S2 + React Aria Components | 1.9.0 / 1.23.0 | Official Spectrum 2 implementation; React Aria for custom pieces |
| Data fetching/cache (both) | TanStack Query | 5.109.0 | Caching, optimistic updates, persistence (MMKV on mobile, IndexedDB on web) |
| API client (both) | openapi-typescript + openapi-fetch, generated from the Rust OpenAPI spec | 7.13.0 / 0.17.0 | Tiny runtime, types straight from the spec; Rust stays the source of truth |
| Realtime (both) | Own `packages/realtime`: one WebSocket per device, resume from last event ID, exponential backoff, pause in background/resume in foreground | — | Few moving parts; the server owns ordering |
| Mobile storage | react-native-mmkv (cache, prefs), expo-secure-store (tokens), expo-sqlite (message cache, P1) | mmkv 4.3.2 | Fast synchronous KV; tokens in the Keychain/Keystore |
| Lists | FlashList v2 for feeds; Legend List for chat (built for chat-style lists that stick to the bottom) | 2.3.3 / 3.10.0 | Decide on chat after a spike; one library if it covers both |
| Animation | Reanimated | 4.9.0 | Gestures, sheet and list transitions |
| Media | expo-image, expo-video, expo-image-picker, expo-document-picker, uploads with progress | SDK 58 | First-party, maintained together |
| Push | expo-notifications for native APNs/FCM device tokens; the Rust server sends directly to APNs/FCM | SDK 58 | No dependency on Expo's hosted push service |
| OTA updates | Store/TestFlight releases at first; optional self-hosted `expo-updates` server later (P2) | — | Keeps the first releases simple |
| i18n (both) | i18next + react-i18next, ICU-style messages in `packages/i18n` | 27.2 / 18.0 | Works on web and React Native; shared strings |
| Web composer | Lexical (WYSIWYG) with Markdown round-trip and a mentions plugin | 0.54.0 | MIT, by Meta, robust; serialises to our canonical format |
| Mobile composer | MVP: native `TextInput` with a formatting toolbar that writes Markdown, mention/hashtag autocomplete and a live preview; later evaluate `react-native-enriched` for native WYSIWYG | enriched 0.8.1 | Reliable now, upgradable later |
| Testing | Vitest + React Testing Library; Playwright (web E2E); Maestro (mobile E2E) | vitest 5.1.2, @playwright/test 1.66.1 | Fast, mainstream |
| Language | TypeScript (strict) | 7.1.2 latest | **Check at scaffold time** that Expo/ESLint tooling accepts TS 7 (the native compiler); otherwise pin the newest supported version |

## Canonical content format: "Beacon Markdown"

Posts, comments, messages and Knowledge pages are stored as text in one format that every platform can render and the server can parse:

- **Base syntax.** A CommonMark subset: paragraphs, **bold**, *italic*, ~~strike~~, `code`, fenced code, quotes, ordered and unordered lists, links, line breaks. No raw HTML; it's always escaped.
- **Mentions:** `@[Display Name](user:01J…)` and later `@[Group](group:01J…)`. The ID is authoritative, so renames don't break mentions; the display name is a fallback.
- **Hashtags:** `#word` (Unicode letters, digits, `_`), linked to search.
- **Attachments, polls and link previews** are structured fields beside the text, not embedded markup.
- **Shared parser.** A small TypeScript parser in `packages/core` produces an AST that both web and React Native render. The Rust server has an equivalent parser for notifications, email, search indexing and mention extraction. Conformance tests share one fixture set between TypeScript and Rust.

Why not a JSON AST (Lexical/ProseMirror state)? It ties storage to one editor, is heavy to render natively, and makes search indexing and emails harder. Markdown stays readable, diffable and portable.

## Monorepo layout (npm workspaces)

```
apps/web            React + Vite + S2 (served by the Rust server)
apps/mobile         Expo app (iOS + Android)
packages/api        generated OpenAPI types + typed fetch client
packages/core       domain types, Beacon Markdown parser/renderer model, formatting, permissions helpers
packages/realtime   WebSocket client (resume, backoff, app-state aware)
packages/tokens     Spectrum tokens → CSS + React Native theme; Beacon type ramp
packages/ui-native  Spectrum-style React Native components
packages/i18n       strings + i18next setup
```

Notes:
- Expo's Metro config handles npm-workspace monorepos. Keep a single React/React Native version across the repo, and don't nest `node_modules` copies of React.
- Node 25 is installed locally and there's no corepack, so we use npm workspaces. Docker builds use Node 24 LTS. If Expo tooling misbehaves on Node 25, install Node 24 with a version manager (fnm).
- Android builds need a JDK and the Android SDK, which aren't installed yet. iOS builds use the installed Xcode 27.3 with CocoaPods 1.16.
