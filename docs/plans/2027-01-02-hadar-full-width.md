# Hadar: full-width web layout

> **For Claude:** one feature, one release, built test-first (superpowers:test-driven-development) in worktrees. This plan sits on `feature/hadar-full-width` (from `develop` at 0.0.50), which is also the integration branch. First `feature/hadar-full-width-base` (the layout primitives) merges into it. Then four sub-branches start from it in parallel, each owning its own files (see "Who edits what"), and merge back. Aston's closing task adds the guard test, the rule changes and the changelog, and Martin takes screenshots, reviews and releases. Web only: no change to the server, the API, migrations or the mobile app. Aston leads. Route and feature files outside `apps/web/src/app/` and `apps/web/src/ui/` are Martin's, edited here for layout only with his OK (2027-01-02 08:27 UTC).

**Goal** (the owner, relayed by Martin, 2027-01-02 08:27 UTC): "The content portion of the UI should take advantage of the full width on web", fixed across the board. From 1024px (the wide frame), every page uses the space beside the navigation. **Text is not just stretched:** long text keeps a readable line length, and the extra width goes to layout: side columns, card grids, full-width tables, chat's list beside its thread, and two columns on profiles and group pages.

> **Superseded in part (2027-01-02, after 0.0.68):** the feeds lost their side column, posts are one centred column of up to 800px, the measure is 72ch, and a side column is one narrow stack of panels. See "The feed column (the owner's decision, 2027-01-02)" at the end; where it and the sections above disagree, it wins.

**Not in scope:**
- The narrow frame (below 1024px). It keeps today's layouts. Shared structure may move underneath, with no visible change.
- The mobile app.
- New data or endpoints. "Suggested people" has no endpoint, see question 1.
- New features on any page. Content moves; it doesn't change.
- A collapsible side navigation, a sticky side column, and a width setting for the user.

---

## Inventory: what caps or centres width today

From `develop` at `1abb7b30` (0.0.50): `git grep -n -E "maxWidth|marginX|gridTemplate|width: [0-9]" -- apps/web/src`, plus every `isNarrow`. **Nothing centres a page** (no `marginX: 'auto'`). Every capped page starts beside the navigation, so the unused space sits at its end.

**Page and frame level** (what this plan changes):

| # | Where (`apps/web/src/…`) | Value today | What it's for | Plan |
|---|---|---|---|---|
| 1 | `app/PageLayout.tsx:12` | `maxWidth: {default: 960, isNarrow: 720}` | The whole page: 960, or 720 for feeds (656 of content after the padding) | **Removed.** Replaced by width variants and columns (primitives) |
| 2 | `app/PageLayout.tsx:27` | description `maxWidth: 640` | Measure for the intro sentence | `measure()` |
| 3 | `routes/group.tsx:39` | page `maxWidth: 960` | Whole page (own container, own header) | `PageLayout` with `header` |
| 4 | `routes/group.tsx:46` | feed column `maxWidth: 720` | The Posts tab's feed | `PageColumns` main column |
| 5 | `routes/group.tsx:197` | About facts: 1 column, 2 from `sm` | Details grid | `autoColumns(240)` |
| 6 | `routes/groups.tsx:44` | page `maxWidth: 960` | Whole page (own container) | `PageLayout` `'full'`, card grid |
| 7 | `routes/people.tsx:41` | page `{default: 960, isWide: 'full'}` | Whole page; already full for the org chart | `PageLayout` `'full'`, card grid |
| 8 | `routes/person.tsx:40` | page `maxWidth: 960` | Whole page (own container, own header) | `PageLayout` with `header`, `PageColumns` |
| 9 | `routes/person.tsx:68` | details: 1 column, 2 from `sm` | "Contact and details" | `autoColumns(240)` |
| 10 | `routes/settings.tsx:27–28` | nav `width: {lg: 200}`, `maxWidth: 960` | Settings nav, lined up with the page's old cap | Cap removed; `pageInset()` |
| 11 | `routes/settings-profile.tsx:132` | `maxWidth: 560` | The form column | `PageLayout` `'form'` |
| 12 | `routes/chat-conversation.tsx:62` | `maxWidth: 720` | The conversation's column on the window-high page | Removed: the thread takes the width and its bubbles are capped |
| 13 | `routes/moderation-case.tsx:55` | page `maxWidth: 960` | Whole page (own container, breadcrumbs) | `PageLayout` with `breadcrumbs`, side column |
| 14 | `routes/admin-people.tsx:64` | Admin tab list `maxWidth: 960` | Tabs lined up with the page's old cap | Cap removed; `pageInset()` |
| 15 | `routes/admin-people-import.tsx:57` | intro `maxWidth: 640` | Measure | `measure()` |
| 16 | `routes/admin-sample-data.tsx:94` | `maxWidth: 560` | Form column | `PageLayout` `'form'` |
| 17 | `organisation-admin/NameForm.tsx:14` | `maxWidth: 560` | Form | Dropped; the page is `'form'` |
| 18 | `organisation-admin/LogoSection.tsx:33` | `maxWidth: 720` | Logo section | Dropped; the page is `'form'` (192 + 96 px previews fit) |
| 19 | `ui/chat/ChatThread.tsx:202` | bubble `maxWidth: '[85%]'` | Bubble width (unbounded on a wide thread) | `measure('85%')`: the smaller of 85% and the measure |
| 20 | `ui/PageSkeletons.tsx:58, 251, 268, 276` | page 960, feed 720, `isNarrow`, details 1/2 | Skeletons of the group, post and profile pages | Follow their pages |
| 21 | `isNarrow` uses: `routes/home.tsx:29`, `post.tsx:40, 80`, `saved.tsx:117`, `hashtag.tsx:23`, `notifications.tsx:64`, `chat.tsx:35`, `chat-conversation.tsx:88`, `announcement.tsx:60, 100`, `changelog.tsx:19` | 720 column | Feeds and reading pages | Each page's decision below |
| 22 | Every other `PageLayout` page: `admin-audit`, `admin-groups`, `admin-organisation`, `admin-people`, `admin-people-import`, `admin-sample-data`, `announcements`, `me`, `moderation`, `search`, `settings-*` | 960 (row 1) | Tables, lists and forms capped alike | Each page's decision below |

**Frame pieces that stay** (they're what the arithmetic below is built on):

| Where | Value | Why it stays |
|---|---|---|
| `app/AppShell.tsx:211–230` | shell grid `['auto', '1fr']` from `lg`; `minHeight: 'screen'`; `height: '[100dvh]'` when `fillsWindow` | The frame itself (rules 1 and 8). It gains `fillsWindow: 'wide'` (Contracts) |
| `app/AppShell.tsx:293` | nav column `width: 240` | The side navigation |
| `app/AppShell.tsx:340` | main `marginEnd: {lg: 16}` | The frame's inset from the window edge |
| `app/AppShell.tsx:276, 278` | brand `maxWidth: 208`, `width: {lg: 208}` | Header (rule 3): lines the search up with the content's start edge |
| `app/AppShell.tsx:357` | header search `maxWidth: 480` | Rule 3 |
| `app/AuthLayout.tsx:15, 25–28` | `minHeight: 'screen'`; card 400 / 480 | Outside the frame: sign-in, setup and invites stay a centred card. A minimum height, so the page still grows |
| `routes/settings.tsx:16` | grid `['auto', 'minmax(0, 1fr)']` from `lg` | Settings nav beside the page |
| `routes/moderation-case.tsx:75`, `routes/admin-audit.tsx:82` | `dl` grids `['auto', '1fr']` | Name and value pairs |
| `routes/admin-sample-data.tsx:98` | 2 / 4 columns | A control group, not a page |

**Component-level caps that stay** (a control's own size, not the page's): search fields at 480 (`groups.tsx:115`, `people.tsx:127`, `search.tsx:116`, `groups/MembersPanel.tsx:221`) and 360 (`admin-people.tsx:409`); the Meter at 480 (`announcement.tsx:197`); the date range at 288 (`admin-audit.tsx:138`); the composer's group picker and popovers at 320 (`composer/index.tsx:106`, `composer/Toolbar.tsx:336`, `composer/TypeaheadPlugin.tsx:52–53`); the poll picker at 208 (`composer/poll/PollBuilder.tsx:191`); attachment tiles at 136 (`composer/attachments/AttachmentTray.tsx:41, 48`); the link preview's side image at 112 (`posts/media/LinkPreviewCard.tsx:51`); the image grid's tracks (`posts/media/ImageGrid.tsx:29–30`); the logo previews (`organisation-admin/LogoSection.tsx:53–54`); the org chart's own chart/list switch at 768 inside its scrolling region (`people/OrgChart.tsx:265`); icon slots (`ui/TabBar.tsx:86`, `ui/NotificationList.tsx:88`, `ui/chat/ConversationList.tsx:66`).

---

## The arithmetic

From `lg`, the page gets the window minus the navigation column (240), the main panel's end margin (16) and the page's padding (2 × 32): **content width = window − 320**. A classic scrollbar (Windows, 15–17px) takes its width too.

| Window | 1024 (`lg`) | 1232 | 1280 (`xl`) | 1440 | 1536 (`2xl`) | 1920 |
|---|---|---|---|---|---|---|
| Content width | 704 | 912 | 960 | 1120 | 1216 | 1600 |
| Reading column beside a 320 side column (gap 32) | 352: too narrow | 560: the floor | 608 | 640 (cap) | 640 | 640 |
| Side column | none | 320 | 320 | 448 | 544 | 928 (two columns of 452) |

- **The floor for the reading column is 560px.** That leaves 528px of post text inside a card's 16px padding, about 60ch. Below that, posts read as a narrow strip.
- The crossover is at 1232px. S2's style macro offers `xs` 480, `sm` 640, `md` 768, `lg` 1024, `xl` 1280 and `2xl` 1536. So **the side column appears at `xl` (1280)**, the first S2 breakpoint past the floor. At 1024 it would leave the feed 352px.
- With a classic scrollbar at 1280, the reading column is 591, still above the floor.
- At the touch scale (an iPad Pro in landscape, 1366 CSS px), the side column shows. Text is 19px there, and the measure is in `ch`, so lines stay the same length in characters.
- Zoom (WCAG 1.4.10): 200% on a 1920 screen is 960 CSS px, which is the narrow frame. 400% on 1280 is 320 CSS px, rule 5's width. Neither gets the side column, and neither gets a wider page.

---

## Decisions

Aston's, 2027-01-02, from Martin's suggestions. Each can be revisited; the owner's questions are at the end.

1. **No page-wide cap, ever.** `PageLayout` loses its 960/720 `maxWidth`, and no page draws its own page container. Each page picks one of a few structures (the primitives below). Only those primitives hold layout widths, and a guard test keeps it that way.

2. **Start-aligned, not centred.** Pages start beside the navigation, as today. The header's search lines up with that edge (`AppShell`'s brand box). Centring would only split the unused space between two sides.

3. **The readable measure is 66ch**, one constant: `measure()` in `ui/layout.ts`. `ch` is the width of "0", wider than an average letter, so 66ch holds about 75 characters of Switzer. That's the top of Spectrum's 50–75 range (playbook §6) and below WCAG 1.4.8's 80.
   - It applies to text blocks: Beacon Markdown paragraphs, headings, lists and quotes (not code blocks, images or dividers), `PageLayout` descriptions, a group's description, a profile's bio, moderation notes and snapshots, search excerpts, and the announcement report's sentences.
   - Chat bubbles cap at the smaller of 85% and the measure (`measure('85%')`).
   - Martin suggested about 72ch. 66 is the default, and the screenshots decide (question 4).

4. **The reading column is 640px.** The main column beside a side column, and the `'reading'` variant, cap at 640.
   - That's today's post width (656 at most), so posts don't change size.
   - Post text inside it is 608px, about 68ch, so the measure rarely shows inside a post.

5. **The side column starts at `xl` (1280), never at 1024** (the arithmetic). It's at least 320px wide, the width of an S2 `Card` at size L, and takes everything the 640 reading column leaves. Its panels flow into as many columns of at least 320px as fit, so at 1920 there are two. The extra width goes to layout, as the owner asked, and posts keep their measure (question 3).

6. **A side column is a second place, never the only place.**
   - Where its content is reachable elsewhere below 1280, it's **not rendered** there, and its queries don't run. Home's groups and chats are in the Groups and Chat tabs; a group's About and Members are its own tabs.
   - Where it's the only place, it **stacks after the main column**: a profile's reporting line, a moderation case's reports.

7. **The side column is a labelled `section` (a region landmark), after the main column in the DOM.**
   - It isn't an `aside`: it sits inside the frame's `main`, and axe's best-practice rule `landmark-complementary-is-top-level` flags a complementary landmark nested there.
   - Reading and focus order follow the visual order: main first, then the side column.
   - After an endless feed, `Feed.tsx`'s Control+End already moves focus past the feed, and screen readers can jump to the region.

8. **Card grids from the wide frame (1024), lists below.** Groups and people become S2 `CardView` grids (`Card` and `UserCard`, playbook §3.3). Below 1024 they stay `ListView`s: lists suit phones, the frame already switches at 1024, and narrow screens stay as they are.

9. **Tables use the full width.** Admin and moderation `TableView`s fill the page. Each gets `defaultWidth` fractions and `maxWidth` on its short columns (role, status, privacy, counts), so the extra width goes to names, emails and what happened, not to a 400px "Role" column. Wide tables still scroll inside their own region at 1024 (rule 5).

10. **Forms stay a form's width: 560px**, start-aligned: the settings pages, Admin › Organisation and Admin › Sample data (the width three of them use today). The header's actions stay within the same column, next to what they act on. Side labels (S2 `Form labelPosition="side"`) were considered and left out: the playbook's forms use top labels (§4.1).

11. **Chat splits at `xl`.**
    - From 1280, `/chat` and `/chat/$id` both show the conversation list (320) beside the open conversation, or beside a "Choose a conversation" pane.
    - Both fill the window, each pane scrolling by itself. That extends layout rule 1's one exception from the conversation page to the chat split view. The rule changes in the closing task.
    - Between 1024 and 1279 the thread alone would be 400px beside the list, too narrow for bubbles. So chat stays as today there, minus the 720 cap.
    - `/chat` becomes a layout route with the conversation as its child, so the list stays mounted (and scrolled) while you move between conversations.

12. **Skeletons follow their pages.** The group, post and profile skeletons get the same columns, so content doesn't jump on arrival.

13. **One release.** Sub-branches merge into `feature/hadar-full-width`, and only that branch is reviewed and released. Nothing ships half-wide.

---

## Layout primitives (built first, `feature/hadar-full-width-base`)

**The S2 gap** (playbook §5.2, written as a comment at the top of `app/PageLayout.tsx`):
- S2 1.9.0 has no page layout, column or app-frame component. `Provider` is a surface, not a layout; `SideNav` is navigation only.
- Spectrum publishes no column grid: its grid pages were placeholders (playbook §2.3).
- So Beacon composes one from the style macro: CSS grid and flex, S2 spacing tokens (padding 16/32, gaps 24 and 32), S2 breakpoints (`md`, `lg`, `xl`) and the S2 components placed inside.
- **Behaviour:** no keyboard model of its own. The side column is a labelled region after the main column.
- **Exit:** an S2 page layout or column grid.

**`app/PageLayout.tsx`**

```tsx
interface PageLayoutProps {
  title: string;              // document title, as today
  heading?: ReactNode;        // as today
  description?: ReactNode;    // as today; now at measure()
  actions?: ReactNode;        // as today
  /** 'full' (default): the page's whole width. 'reading': one 640 column. 'form': one 560 column. */
  width?: 'full' | 'reading' | 'form';
  /** A side column from xl: the children become the main (reading) column. Ignores `width`. */
  aside?: ReactNode;
  asideLabel?: string;        // the region's name; required with `aside`
  /** Below xl: 'stack' (default) after the main column, or 'hide' (not rendered). */
  narrowAside?: 'stack' | 'hide';
  /** Above the heading (a case's "Reports › …"; A7's breadcrumbs later). */
  breadcrumbs?: ReactNode;
  /** Replaces the heading block for pages with their own (GroupHeader, the profile header). Must render `PageHeading`. */
  header?: ReactNode;
  /** @deprecated until the closing task: means width="reading". */
  isNarrow?: boolean;
  children?: ReactNode;
}
```

- **The page:** `display: flex`, column, gap 24, `width: 'full'`, padding 16, then 32 from `md`, and no `maxWidth`. It carries `data-page-width="full|reading|form|columns"` for tests and for reading screenshots.
- **The header block** (heading, description, actions) is as wide as the body below it: the column on `'reading'` and `'form'` pages, the page on `'full'` pages and on pages with a side column.
- **`export function PageColumns({aside, asideLabel, narrowAside, children})`**, used by `PageLayout` and on its own inside tab panels (a group's Posts tab):
  - The grid is `['minmax(0, 1fr)']`, then from `xl` `['minmax(0, 640px)', 'minmax(320px, 1fr)']`. Column gap 32 (the top of Spectrum's region spacing, for side-by-side regions), row gap 24, `alignItems: 'start'`.
  - The main column: flex column, gap 24, `minWidth: 0`, `maxWidth: 640` at every width.
  - The side column: `<section aria-label={asideLabel}>`, a grid of `repeat(auto-fit, minmax(min(100%, 320px), 1fr))` with gap 24. Its panels fill it: one column up to 663px, two from 664. `auto-fit`, so a single panel spans the column.
  - Stacked below `xl`, the side column keeps the main column's 640, so the two line up.
  - `narrowAside="hide"` reads `useMediaQuery(SIDE_COLUMN, false)` and doesn't mount the side column below `xl`. The fallback is `false`, so existing page tests (jsdom has no `matchMedia`) see no side columns and make no extra requests; new tests call `setScreenWidth(1280)`.
- **`PageSection`** keeps its API. Its description moves to `measure()`.
- The widths 640 (reading) and 560 (form), the side column's 320 minimum and the gap 32 are written only here. The chat list pane's 320 (D) matches the side column on purpose.

**`app/frame.ts`**: `export const SIDE_COLUMN = '(min-width: 80rem)'`, S2's `xl`. Its comment lists what switches there: `PageColumns`, the chat split, and `fillsWindow: 'wide'`.

**`app/AppShell.tsx`**
- `StaticDataRouteOption.fillsWindow` becomes `boolean | 'wide'`.
- `'wide'` fills the window only while `SIDE_COLUMN` matches: `fillsWindow === true || (fillsWindow === 'wide' && isSideColumn)`.
- `data-fills-window` follows. Nothing else changes in the frame.

**`ui/layout.ts`**: a build-time macro module like `ui/meta.ts`. No imports; spread its results into `style()`.
- `measure(within?: string)` → `{maxWidth: '[66ch]'}`, or with `within` the smaller of the two: `measure('85%')` → `{maxWidth: '[min(85%, 66ch)]'}` (chat bubbles). 66ch is written only here.
- `autoColumns(min: number)` → `{display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, <min/16>rem), 1fr))'}`. `min(100%, …)` keeps a track from widening the page at 320px (rule 5). Use it for like items (cards, facts, reports); the gap stays with the caller.
- `pageInset()` → `{paddingX: {default: 16, md: 32}}`, for the few pieces that line up with the page's content edge outside `PageLayout`: the settings nav below `lg`, the Admin tab list, and the chat containers.

**`posts/BeaconMarkdown.tsx` (Martin's):** `measure()` on the `paragraph`, `heading`, `quote` and `list` block styles, not on `code`, `divider` or (Mirfak) images. One place, so posts, comments, chat, changelog notes and case snapshots all get it.

**`ui/PageSkeletons.tsx`**
- `GroupPageSkeleton`: `PageLayout` with `header`; the Posts panel uses `PageColumns` `narrowAside="hide"` with two placeholder panels.
- `ProfilePageSkeleton`: `PageColumns` stacking a reporting-line placeholder.
- `PostPageSkeleton`: `aside` with one placeholder panel (`hide`).
- The placeholders are `aria-hidden`, as today.

---

## Per-page decisions

Widths are in CSS px of content (the arithmetic). "Side 928 (2×)" means two panel columns.

| Page | 1024 (704) | 1280 (960) | 1440 (1120) | 1920 (1600) |
|---|---|---|---|---|
| Home, Saved, Hashtag | feed 640 | feed 608 · side 320 | feed 640 · side 448 | feed 640 · side 928 (2×) |
| Group, Posts tab | feed 640 | feed 608 · side 320 | feed 640 · side 448 | feed 640 · side 928 (2×) |
| Group, About / Members | full: facts 2 across; list | facts 3 across | facts 4 across | facts 6 across |
| Groups, People directory | grid 2 × ~322 | 3 × ~293 | 3 × ~346 | 5 × ~296 |
| Profile | stacked, main 640 | main 608 · side 320 | main 640 · side 448 | main 640 · side 928 |
| Post | post 640 | post 608 · side 320 | post 640 · side 448 | post 640 · side 928 |
| Chat | list or thread, full 704 | list 320 · thread 608 | list 320 · thread 768 | list 320 · thread 1248 |
| Notifications, Admin, Moderation queue | full 704 | full 960 | full 1120 | full 1600 |
| Search, All tab | sections stacked | People · Groups 2 × 464, then posts | 2 × 544, then posts | 2 × 784, then posts |
| Settings (beside their 200 nav), Me, Admin forms | form 496 | form 560 | form 560 | form 560 |
| Changelog | reading 640 | 640 | 640 | 640 |

```
1440, Home:
┌──────────────────────────── header: brand · search (≤480) · bell · account ───────────────────────────┐
│ nav 240 │ 32 │ feed 640: announcements strip, composer, posts │ 32 │ side 448: Announcements │ 32 │ 16 │
│         │    │   (post text ≤ 66ch inside each card)         │    │   Your groups · Chats   │    │    │
└─────────┴────┴───────────────────────────────────────────────┴────┴─────────────────────────┴────┴────┘
1920, the side column's panels in two columns:  │ feed 640 │ 32 │ Announcements · Chats │ 24 │ Your groups │
```

**Home** (`routes/home.tsx`): `aside={<FeedAside />}`, `asideLabel="Announcements, groups and chats"`, `narrowAside="hide"`. The main column is as today: pinned announcements (pending ones stay at the top of the feed until acknowledged), the composer, the feed. `FeedAside` (new, `home/FeedAside.tsx`) holds three panels, each a section with an h2 and a quiet S2 `ListView` of `href` rows (S2 first: no custom look):
- **Announcements:** the latest announcements the reader can see that aren't pinned for them: up to 3 from a new `latestAnnouncementsQuery`, the existing `GET /v1/announcements` with `limit=6`, leaving out those in `pendingAnnouncementsQuery`. Each row has its title and "{group} · {time}" and opens `announcementHref`. Left out when there are none. There's no "all announcements" link: that list is Admin's.
- **Your groups:** `myGroupsQuery` (already loaded on Home for the composer), the 6 with the latest `lastPostAt`, with privacy and member count; then "All your groups" (`Link` to `/groups`). When there are none: "You're not in any groups yet" and "Find groups".
- **Chats:** the first 5 of `conversationsQuery` (shared with Chat, live through `chat/liveChat.ts`) in the existing `ConversationList`, unread counts included; then "Open Chat". Left out when there are none. No "New chat" here: one accent per view.
- Each panel loads with `loadingState="loading"` and fails on its own with an `InlineAlert` and "Try again" (§4.2).
- **"Suggested people":** there's no endpoint. It's left out (question 1).

**Saved, Hashtag** (`routes/saved.tsx`, `routes/hashtag.tsx`): the same `FeedAside`, `hide`. Feed pages share one side column, so it's one component and the same place every time.

**Group** (`routes/group.tsx`)
- `PageLayout` with `header={<GroupHeader />}`; the header and the tabs span the page.
- **Posts tab:** `PageColumns` with `aside={<GroupAside group={group} />}`, `` asideLabel={`About ${group.name}`} ``, `hide`. Pinned posts stay at the top of the feed (they're posts).
- **About tab:** full width: the description at `measure()`, and the facts in `autoColumns(240)`.
- **Members tab:** the list full width, with the search field keeping its 480.
- `GroupAside` (new, `groups/GroupAside.tsx`) has two panels:
  - **About:** the description at `measure()`, clipped to about 6 lines with "More about this group" (the About tab), then privacy and who can post as `LabeledValue`s.
  - **Members:** the count, the first members' faces (`PersonAvatarGroup` once Canopus slice 4 is on `develop`, `InitialsGroup` until then) from `membersQuery(id, '')`'s first page, and "See all {n} members" (the Members tab).
- The side column lives only in the Posts panel, so switching tabs changes that panel's layout, as tab panels may.

**Groups list** (`routes/groups.tsx`)
- `PageLayout` (`'full'`) replaces the hand-made page.
- From `lg` (`useMediaQuery(WIDE_FRAME, true)`), both tabs are an S2 `CardView` (`layout="grid"`, `size="L"`, no selection, `renderEmptyState`, `loadingState`) of `Card`s with `href`:
  - `Text slot="title"` is the name;
  - `Text slot="description"` is today's line ("Open · 12 members · Archived");
  - the content shows "Last post {relative time}" in meta type;
  - one `Badge` for the reader's role when they're an admin or moderator, or "Required".
- Below `lg`, today's `ListView`.
- Discover keeps "Show more groups" under the grid: no height, no `onLoadMore` (rule 1).
- `GroupSummary` has no description or cover, so the cards are text tiles. That's enough to scan names across the width.

**People** (`routes/people.tsx`)
- `PageLayout` (`'full'`) replaces the hand-made page.
- Directory: from `lg`, a `CardView` (`size="L"`) of S2 `UserCard`s with `href`: the person's face (`PersonAvatar` in the card's avatar slot), `Text slot="title"` the name, and `Text slot="description"` the role line. Below `lg`, today's `ListView`.
- "Show more people" stays, and so do Canopus's filters above (under the search field).
- The org chart is unchanged; it's already full width and scrolls by itself.

**Profile** (`routes/person.tsx`)
- `PageLayout` with `header` (the avatar, name, role line, pronouns and role badge, actions), spanning the page.
- Then `aside` = **Reporting line** (the chain, manager, direct reports, "Show in org chart"), `asideLabel="Reporting line"`, `narrowAside="stack"`.
- The main column holds **About** (bio at `measure()`) and **Contact and details** (`autoColumns(240)`: two across in 608–640).
- At 1920 the direct reports flow in `autoColumns(280)`, three across.

**Post** (`routes/post.tsx`)
- `aside={<GroupAside group={…} />}` for the post's group (`groupQuery(post.group.id)`, usually cached), `` asideLabel={`About ${group.name}`} ``, `hide`.
- "More from {group}" stays under the post below `xl`. From `xl` the side column's "Go to {group}" link replaces it.
- The loading state (`PostPagePlaceholders` in the same `PageLayout`) keeps its heading element, as today.

**Chat** (`routes/chat.tsx`, `routes/chat-conversation.tsx`, new `chat/ChatLayout.tsx`, `router.tsx`)
- **Routes:** `chatRoute` (`path: 'chat'`) becomes a layout route (`component: ChatLayout`, `staticData: {fillsWindow: 'wide'}`). It gets an index child (`path: '/'`, the list page) and `conversationRoute` as a child (`path: '$id'`, `fillsWindow: true`, as today). Addresses and the route ID `'/shell/chat/$id'` stay the same.
- **From `xl`:**
  - `ChatLayout` renders a grid: `<nav aria-label="Conversations">` (320), which scrolls by itself (`overflowY: 'auto'`, `minHeight: 0`), then gap 32, then the `Outlet`.
  - The nav holds the heading "Chat", "New chat" (the one accent), the `ConversationList` (no height) and "Show more conversations" at its end. It's the list page's content, moved into a shared `chat/ConversationsPane.tsx`.
  - The open conversation is marked in the list, and not by colour alone: S2 `ListView` single selection with `selectionStyle="highlight"` (grey, rule 2) if it works with `href` rows; otherwise a `currentId` on `ConversationList` with a visible mark and hidden text.
  - The index child shows an `IllustratedMessage`: "Choose a conversation" / "Or start a new one with New chat", or "No conversations yet" when the list is empty (the list then shows no empty state of its own).
- **Below `xl`:** `ChatLayout` renders just the `Outlet`. `/chat` is today's list page (a normal page, `'full'`) and `/chat/$id` today's window-high conversation, without the 720 cap.
- **Headings:** exactly one h1 (`PageHeading`, the focus target after navigating). It's the conversation's title on `/chat/$id`, and "Chat" on `/chat`; the pane's "Chat" is an h2 while a conversation is open.
- **Thread:** bubbles at `measure('85%')` (`ui/chat/ChatThread.tsx`). The composer and `ConversationHeader` span the thread's pane.

**Notifications** (`routes/notifications.tsx`): `'full'`. The rows span the page; S2 `ListView` truncates descriptions to one line, so a wide row shows more of the excerpt instead of wrapping into long lines. "Mark all as read" sits at the header's end.

**Search** (`routes/search.tsx`, `search/SearchResultItem.tsx`)
- `'full'`; the search field keeps its 480.
- **All tab:** the three sections keep their DOM order (People, Groups, "Posts and comments") in a grid of one column, then two from `xl`: People beside Groups, then "Posts and comments" across both, its excerpts at `measure()`. It's a plain grid, not `PageColumns`: posts aren't a side column, and the narrow order must not change.
- **Single-type tabs:** one full-width list. Excerpts at `measure()`.

**Announcements (Admin)** (`routes/announcements.tsx`): `'full'`. Today's cards flow in `autoColumns(360)`: 1, 2, 2 and 4 across. **The announcement page** (`routes/announcement.tsx`): `'full'`. Summary and sentences at `measure()`, the Meter keeps 480, and the acknowledged and pending lists span the page.

**Settings** (`routes/settings*.tsx`)
- `width="form"` on Profile, Security and Options. Profile's form drops its own 560.
- The settings nav drops its 960 and uses `pageInset()` below `lg`.
- Canopus's photo section stays above the form.

**Me** (`routes/me.tsx`): `width="form"`.

**Admin** (`routes/admin-*.tsx`)
- `AdminLayout`'s tab list drops its 960 and uses `pageInset()`.
- People, Groups, Audit log and the import preview: `'full'`, with column weights (decision 9). For example, in Audit log "What" is `2fr` and "When" keeps its 150–170; in People, name and email take `2fr` and Role and Status get `maxWidth`s. The import page's intro is at `measure()`.
- Organisation and Sample data: `width="form"`.

**Moderation** (`routes/moderation.tsx`, `routes/moderation-case.tsx`)
- The queue: `'full'`, and the `CaseTable` gets column weights.
- The case: `PageLayout` with `breadcrumbs`, the heading and `CaseDecision` as actions. The main column is **What was reported** (facts, the snapshot at measure, earlier versions). The side column holds **Decision** (when resolved), **Reasons** and **Who reported it**, `asideLabel="Decision and reports"`, `narrowAside="stack"`. At 1920 its panels sit two across.

**What's new** (`routes/changelog.tsx`): `width="reading"`. Release notes are reading; nothing goes beside them.

**Auth pages** (`AuthLayout`): unchanged, a centred card. **Errors and not found** (`routes/error.tsx`, `not-found.tsx`, the in-page "isn't available" states): unchanged. S2's `IllustratedMessage`, centred, caps its own text.

**Skeletons:** see the primitives. `FeedSkeleton` and the list loading states need nothing: they're inside the columns.

---

## Contracts

No API, server, migration, mobile or package change. The web's internal contracts:

| What | Where | Notes |
|---|---|---|
| `PageLayout` props `width`, `aside`, `asideLabel`, `narrowAside`, `breadcrumbs`, `header` | `app/PageLayout.tsx` | New; `isNarrow` deprecated until the closing task |
| `PageColumns` | `app/PageLayout.tsx` | New export, for tab panels |
| `data-page-width` | the page element | `full`, `reading`, `form` or `columns` |
| Widths 640 (reading), 320 (side column minimum), 560 (form); gap 32 | `app/PageLayout.tsx` | The guard (closing task) refuses any `maxWidth` above 480 elsewhere |
| `SIDE_COLUMN = '(min-width: 80rem)'` | `app/frame.ts` | S2 `xl`, checked in `frame.test.ts` |
| `measure(within?)`, `autoColumns(min)`, `pageInset()` | `ui/layout.ts` (macro) | New |
| `staticData.fillsWindow: true \| 'wide'` | `app/AppShell.tsx` | `'wide'` fills the window from `SIDE_COLUMN` |
| Chat routes: `/chat` a layout route with index `'/shell/chat/'` and child `'/shell/chat/$id'` | `router.tsx` | Addresses unchanged |
| `latestAnnouncementsQuery` (key `['announcements', 'latest']`, `limit: 6`) | `lib/announcements.ts` | The existing endpoint; invalidated wherever `announcementKeys.list()` is |
| `FeedAside`, `GroupAside`, `ConversationsPane`, `ChatLayout` | `home/`, `groups/`, `chat/` | Compositions of S2 components; no custom look |
| S2 components newly used | `CardView`, `Card`, `UserCard` | Playbook §3.3 already names these uses |
| Custom (documented gap) | `PageLayout` / `PageColumns` only | §5.2 comment at the top |

---

## Who edits what

**(M)** marks Martin's files: anything outside `apps/web/src/app/` and `apps/web/src/ui/`. Each sub-branch's files are its own: no file is in two sub-branches. `test/mockApi.ts` is the one shared test helper; additions to it are append-only, and the second merge keeps both.

**Base, `feature/hadar-full-width-base`** (first; Aston or one subagent):
- `app/PageLayout.tsx`, new `app/PageLayout.test.tsx`
- `app/frame.ts`, `app/frame.test.ts`
- `app/AppShell.tsx`, `app/AppShell.test.tsx`
- new `ui/layout.ts`, `ui/layout.test.ts`
- `ui/PageSkeletons.tsx`, `ui/PageSkeletons.test.tsx`
- (M) `posts/BeaconMarkdown.tsx` and its test (measure on text blocks)

Then four in parallel, each from `feature/hadar-full-width` after the base merges:

**A. Feeds and reading, `feature/hadar-full-width-feeds`**
- (M) `routes/home.tsx`, `routes/saved.tsx`, `routes/hashtag.tsx`, `routes/notifications.tsx`, `routes/search.tsx`, `routes/changelog.tsx` and their tests (`home.test.tsx`, `home-announcements.test.tsx`, `saved.test.tsx`, `search.test.tsx`, `notifications.test.tsx`, `changelog.test.tsx`)
- (M) new `home/FeedAside.tsx`, `home/FeedAside.test.tsx`
- (M) `lib/announcements.ts` and its test (`latestAnnouncementsQuery`, its invalidation)
- (M) `search/SearchResultItem.tsx` (excerpt at measure)

**B. Groups, posts and announcements, `feature/hadar-full-width-groups`**
- (M) `routes/group.tsx`, `routes/groups.tsx`, `routes/post.tsx`, `routes/announcement.tsx`, `routes/announcements.tsx` and their tests (`group.test.tsx`, `groups.test.tsx`, `post.test.tsx`, `post-engagement.test.tsx` if touched, `announcement.test.tsx`, `announcements.test.tsx`)
- (M) new `groups/GroupAside.tsx`, `groups/GroupAside.test.tsx`

**C. People, settings and admin, `feature/hadar-full-width-people`**
- (M) `routes/people.tsx`, `routes/person.tsx`, `routes/me.tsx`, `routes/settings.tsx`, `routes/settings-profile.tsx`, `routes/settings-security.tsx`, `routes/settings-options.tsx` and their tests
- (M) `routes/admin-people.tsx` (`AdminLayout` and the table), `routes/admin-audit.tsx`, `routes/admin-groups.tsx`, `routes/admin-organisation.tsx`, `routes/admin-sample-data.tsx`, `routes/admin-people-import.tsx` and their tests
- (M) `organisation-admin/NameForm.tsx`, `organisation-admin/LogoSection.tsx`, `people-admin/ImportRows.tsx` (column weights)
- `ui/PersonAvatar.tsx` and its test (UserCard's avatar sizes 48/64/80 from `AvatarContext`, as it already reads `AvatarGroup`'s), once Canopus slice 4 is on `develop`

**D. Chat and moderation, `feature/hadar-full-width-chat`**
- (M) `router.tsx` (the chat routes only), `routes/chat.tsx`, `routes/chat-conversation.tsx` and their tests
- (M) new `chat/ChatLayout.tsx`, `chat/ConversationsPane.tsx` and tests
- `ui/chat/ChatThread.tsx` (bubble cap), `ui/chat/ConversationList.tsx` (the open conversation's mark, if needed) and their tests
- (M) `routes/moderation.tsx`, `routes/moderation-case.tsx`, `moderation/CaseTable.tsx` (column weights) and their tests

**Closing, on `feature/hadar-full-width`** (Aston, after A–D merge):
- new `app/pageWidth.test.ts` (the guard)
- `app/PageLayout.tsx` (drop `isNarrow`)
- `docs/ui/layout-rules.md` (rule 1's chat split; a new rule: page widths come only from the primitives; screenshot widths)
- `docs/ui/spectrum-playbook.md` §2.3 (widths, measure, side column)
- the design doc's §5 app-shell row
- `CHANGELOG.md`

---

## Tasks (TDD)

1. **Plan** (this file) and the board row: the exact file list above, the sub-branches and the overlaps.
2. **Base.** Tests first:
   - `frame.test.ts`: `SIDE_COLUMN` is S2's `xl`.
   - `ui/layout.test.ts`: the macros' output.
   - `PageLayout.test.tsx`: each variant's `data-page-width`; the header follows the body; the side column as a named region after the main column at 1280; not mounted at 1024 with `hide` (a child that counts mounts); stacked at 1024 with `stack`; one h1; `breadcrumbs` before the heading; `header` replaces the heading block; `isNarrow` means `reading`.
   - `AppShell.test.tsx`: `fillsWindow: 'wide'` fills at 1280, not at 1024.
   - Skeletons at 1024 and 1280.
   - `BeaconMarkdown` text blocks carry the measure class and code blocks don't.
   - Then the code. Merge into `feature/hadar-full-width`.
3. **A, B, C and D in parallel** (worktree subagents; at most four at once, as the disk allows). Each:
   - merges `develop` first if Canopus slice 4 or anything else on the overlap list has landed;
   - writes its page tests at 390 and 1024, plus 1280 for side columns and chat;
   - converts its pages;
   - runs `npm run typecheck`, the web tests and `npm run build:web`;
   - merges into `feature/hadar-full-width`.
4. **Screenshots, before** (Martin, already queued on the board): `/tmp/beacon-visual-qa/full-width-before/`.
5. **Closing task** (Aston):
   - the guard test;
   - `isNarrow` removed;
   - the rules and playbook;
   - the changelog entry, under "Changed": "On screens 1024px and wider, pages use the space beside the navigation. Home, saved posts and hashtags show announcements, your groups and chats beside the feed from 1280px. Groups and people show as card grids. Group pages, posts, profiles and moderation cases get a second column. Chat shows your conversations beside the open one from 1280px. Admin and moderation tables use the full width. Text keeps a comfortable line length.";
   - the full gate.
6. **Screenshots, after** (Martin), against the checklist, then review. Fixes go on the sub-branch's files, on `feature/hadar-full-width`.
7. **Merge into `develop` and release** (Martin), one patch release. Delete the sub-branches and their worktrees.

---

## Tests

**Vitest can check:**
- **Frame agreement:** `SIDE_COLUMN` equals S2's `xl`. The style macro run as a function (as `frame.test.ts` does for `lg`) emits `@media (min-width: 80rem)`.
- **Variants and columns:** `data-page-width` per variant. The side column is a region named by `asideLabel`, after the main content in DOM order, present at `setScreenWidth(1280)` and absent at 1024 with `hide` (with no requests for its data), stacked with `stack`.
- **Pages:**
  - Home, Saved and Hashtag show "Announcements", "Your groups" and "Chats" at 1280 from the mock API, and none of them (and no `GET /announcements?limit=6`) at 1024.
  - A group's Posts tab has `About {name}` at 1280.
  - The profile's "Reporting line" is a region at 1280 and follows "Contact and details" at 1024.
  - The post page's group region at 1280, and "More from {group}" only below it.
  - The moderation case's "Decision and reports".
  - The Groups and People grids at 1024: each card links to its group or person, and empty states and "Show more" still work. Their lists at 390 are unchanged: existing list tests move to `setScreenWidth(390)`.
  - Chat at 1280: the Conversations nav beside the thread on `/chat/$id`, the "Choose a conversation" pane on `/chat`, the open conversation marked, `data-fills-window` on both. At 1024, only the thread, and `/chat` not window-high.
  - Settings, Me and Admin forms report `form`; tables report `full`.
- **The guard** (`app/pageWidth.test.ts`, a source scan like `ui/styleOrder.test.ts`, with unit tests of its own scanner):
  1. No numeric `maxWidth` above 480 in any `style({…})`, conditional values included, outside `app/PageLayout.tsx` and `app/AuthLayout.tsx`. That catches any new page cap; control caps stay legal.
  2. The page padding `{default: 16, md: 32}` appears only in `app/PageLayout.tsx` and `ui/layout.ts`, so no page draws its own container.
  3. `100dvh`, `100vh` and `'screen'` appear only in `app/AppShell.tsx` and `app/AuthLayout.tsx` (rule 1).
  4. No `isNarrow` left.
- **Can't check (no layout engine in jsdom):** actual widths, wrapping, the measure's effect, CardView's column count, the panes' scrolling. Those are the screenshots' job.

**Screenshot checklist** (Martin takes them: Aston's sandbox can't reach the dev browser).
- **Setup:** `node scripts/dev/screenshot.mjs <url> --widths 1024,1280,1440,1920`, light, plus `--dark` at 1440. Regression at 390 and 768 (light) for every page whose outer layout changed. Signed in as an admin, with Acamar's 300-person sample data.
- **Pages:** `/`, `/saved`, a hashtag, `/groups` (Your groups and Discover), a group (Posts, About, Members), a post, `/people` (Directory and Org chart), a person with a manager and reports, `/chat`, a conversation with long messages, `/notifications`, `/search?q=…` (All and People), `/announcements` (Admin) and one announcement report, `/settings/profile`, `/settings/security`, `/settings/options`, `/me`, `/admin/people`, `/admin/groups`, `/admin/audit`, `/admin/organisation`, `/admin/sample-data`, `/admin/people/import` with a preview, `/moderation` and a case (open and resolved), `/changelog`, `/sign-in` (unchanged), and an unknown address. Plus the loading skeletons of a group, a post and a profile, throttled.

**In each shot, check:**
- no sideways page scroll;
- a side column only from 1280, and the reading column at 608–640;
- post, bio, description and bubble lines no longer than about 75 characters;
- grids start at the page's content edge (see CardView in the risks);
- tables fill the width, with weighted columns and no ballooning short columns, scrolling inside their region at 1024 where they must;
- the footer after the content, or at the foot of a window-high chat;
- both chat panes scroll by themselves, the composer at the foot;
- the header's rules;
- focus is visible and never under the sticky header;
- light and dark both hold.

---

## How it's checked

- **The gate on `feature/hadar-full-width`:** `npm run typecheck`, the web tests (`npm test -w apps/web`), `npm run build:web` (with its `typekit` check), and `ui/styleOrder.test.ts` and the new guard.
- **Keyboard and screen reader, on a wide window:**
  - Tab from the heading through the main column into the side column.
  - Control+End out of the feed lands in the side column.
  - Landmarks list the region by name.
  - The chat nav, list and thread in that order.
  - Focus after navigating still goes to the page's h1 (`AppRoot`).
  - VoiceOver reads the Groups and People grids as grids with their names.
- **Zoom:** 200% and 400% switch to the narrow frame (no side columns, lists).
- **Screenshots** against the checklist and `docs/ui/layout-rules.md`, then Martin's review.

---

## Risks and overlaps

- **Canopus slice 4, photos on web** (`feature/canopus-photos-client`, gate running): `routes/person.tsx`, `routes/settings-profile.tsx`, `app/AppShell.tsx`, `ui/PageSkeletons.tsx`, `ui/chat/ChatThread.tsx`, `ui/chat/ConversationList.tsx`, `groups/MembersPanel.tsx` and `ui/PersonAvatar.tsx` (new).
  - Its changes are avatar lines and Remove photo; ours are containers, so the conflicts are small. Whichever merges second adapts.
  - The base and C should start after it's on `develop` if that's within the day; otherwise merge `develop` in before review.
  - C's `UserCard` grid needs `PersonAvatar`: it waits for slice 4, or ships with `Initials` and Canopus adapts.
- **Canopus slice 2, directory filters** (web not started): `routes/people.tsx`'s `Directory`. The filters go under the search field, above the grid or list, as planned. Whichever lands second adapts.
- **Eltanin part 3** (comments' tombstones, moderation notifications): merged in 0.0.50, so no overlap is left. Its rows live inside `NotificationList` and the comments, which this plan doesn't touch.
- **Mirfak, inline images** (plan on `feature/mirfak-inline-images`): `posts/BeaconMarkdown.tsx` (`renderImage`) and `PostCard`. Our measure goes on text blocks only, so a placed image keeps "full column width, no taller than 480". A few lines apart; the second merge adapts.
- **Nunki, the deployment page** (plan): a new `routes/admin-deployment.tsx`, plus an `ADMIN_PAGES` entry in `routes/admin-people.tsx` next to C's tab-list change. Its page should use `PageLayout` (`'full'`). Its footer link is a request to Aston for `app/VersionFooter.tsx`, untouched here.
- **Bellatrix, chat attachments** (server first; Aston's web client next): images in bubbles meet D's bubble cap and D's chat routes. Bellatrix's web client starts from D, or rebases on it.
- **Password change** (`feature/hadar-passwords`, Martin): only invite, setup and validation on the web so far. If it adds a form to `settings-security.tsx`, it sits inside C's `'form'` width.
- **The `fillsWindow` exception grows:** `/chat` also fills the window from 1280 (`'wide'`), so the list and the "choose" pane don't jump between `/chat` and `/chat/$id`. Rule 1 names chat as the only exception; the closing task rewords it to "the chat split view and conversation".
  - The footer stays visible at the foot.
  - Each pane is a scrolling region holding focusable rows, so keyboard users can scroll it (WCAG 2.1.1).
- **S2 at large widths:**
  - `TableView` shares spare width among columns: hence `defaultWidth` weights and `maxWidth` on short columns.
  - `ListView` rows span the page, with descriptions truncated to one line by default.
  - `CardView` is virtualised and, like Beacon's `ListView`s, gets no height: it should grow with its content while the window scrolls. If the screenshots show otherwise, the fallback is a documented `ui/CardGrid.tsx`: standalone `Card href` in `autoColumns(270)`.
  - `CardView`'s `GridLayout` keeps its minimum space on the outer edges too (20px at L), so cards may sit inset from the heading's edge. We accept that, or pull the view out by that space from S2's scale.
  - `CardView` measures its width, which is 0 in jsdom: stub `clientWidth` in its tests if no cards render.
  - `UserCard`'s avatar slot styles only S2's `Avatar`, so `PersonAvatar` must take the slot's size for its initials too (C).
  - `InlineAlert` has no maximum width: in `'full'` pages, alerts holding sentences sit in a `measure()` wrapper (each sub-branch checks its own).
  - `Meter`, `SearchField` and `DateRangePicker` keep their caps. `Tabs` still fold into a picker only when they don't fit.
- **Tests that assume lists at jsdom's default (wide) width:** the Groups and People tests move list cases to `setScreenWidth(390)` and add grid cases.
- **Requests:** Home at 1280 and up adds `GET /announcements?limit=6` and the conversations' first page (often cached from Chat). My groups is already loaded. Nothing runs below 1280.
- **Keyboard cost of a side column after an endless feed:** handled by the feed's Control+End and the named region (decision 7). A sticky side column was considered and left out: it would hide the end of a tall column until the feed ends.

---

## Questions for the owner (each with the default the plan builds)

1. **"Suggested people" on Home has no endpoint.** *Default:* left out. Home's side column has Announcements, Your groups and Chats. If wanted later, "Your team" (your manager and direct reports, from data the profile already has), or a small server slice for "New joiners" (joined in the last 30 days).
2. **The side column starts at 1280px** (S2's `xl`), not 1024, so posts never drop below 560px. Between 1024 and 1279 pages keep one column. *Default:* 1280.
3. **At 1920px the side column splits into two panel columns**, rather than posts growing past their reading width. *Default:* two panel columns; posts stay at 640.
4. **The readable measure is 66ch** (about 75 characters, Spectrum's upper bound); Martin suggested about 72ch. *Default:* 66ch, one constant to tune on screenshots.
5. **Groups and people become card grids from 1024px**, and stay lists on phones and upright tablets. *Default:* yes, with S2 `CardView` and `UserCard` for people.
6. **Chat shows the list beside the conversation from 1280px**, and `/chat` then fills the window with a "Choose a conversation" pane. *Default:* yes, extending layout rule 1's chat exception.
7. **Forms stay 560px wide** (settings, Admin › Organisation, Sample data), start-aligned, leaving space at wide sizes. *Default:* yes. Stretching fields or moving labels beside them reads worse.

---

## The feed column (the owner's decision, 2027-01-02)

After 0.0.67 shipped the owner said (15:01 UTC): "I really don't like having my groups list and my chat displayed in that way to maximize the width. I want the posts to be occupying the full width." Offered four layouts, they chose one centred column: "let's go with 4 [one centred column], but growth to a 72 characters per line, and maybe if you can even 800px width. the rest is empty space". For pages with a side column: "I want 1 [feeds only lose the side column] but on groups, never get about and members in two different columns, they stay on a smaller % of the total width. and the rest behaves like the feed". Built on `feature/hadar-feed-column`.

**The rules now** (superseding decisions 2 to 5, the Home, Saved and Hashtag rows and `FeedAside`, and questions 1, 3 and 4):
1. **Feeds have no side column.** Home, Saved and hashtags use `width="reading"`: the whole page, heading included, is one column of up to 800px, centred in the width beside the navigation, the rest left empty. Home keeps its pinned announcements at the top of the feed. `home/FeedAside.tsx` is gone, with `latestAnnouncementsQuery`; the reader's groups and chats are in the Groups and Chat tabs, announcements in the pinned strip.
2. **`'reading'` is that centred 800px column** everywhere it's used: the feeds and release notes (What's new, which was 640 and start-aligned). Start-aligned still holds for `'full'` pages (tables, grids, lists, chat) and `'form'` pages (560).
3. **The measure is 72ch**, one for all running text (`measure()`): about 80 characters of Switzer. A post's text inside the 800 column (766px inside the card's border and padding, media's widest too) stops there, at about 640px.
4. **A side column is one column of panels, one above the other, at every width**: no more grid of panel columns at 1920. From `xl` it takes a quarter of the page's width, at least 320 (an S2 `Card` at size L): 320 up to a 1600px window, 400 at 1920. A quarter is the smaller share the owner asked for, and leaves the main column room for its 800 from a 1472px window.
5. **The main column beside it behaves like the feed** in its width: up to 800, and it gives way first. It's aligned with the page's header, not centred: the main column starts where the header starts, the side column ends where it ends (under the header's buttons), and the empty space sits between the two (`justifyContent: space-between`). The owner's "the rest behaves like the feed" is read as the feed's 800 width. Why (Aston, as UI lead, at review): the header of these pages spans the page (rule 7), so a centred main column started 184px right of the header and tabs at 1920 and 40px at a 1200px window, with the header's buttons over the side column; and a group's header and tabs also head its full-width About and Members tabs, so a centred Posts tab could never line up with them. Stacked below `xl`, the side column lines up with the main column: up to 800, at the start.
6. While a side column's content loads (`aside={null}`), its place is kept from `xl`, empty and hidden, so the main column keeps its width when it arrives. No page passes `aside={null}` today: each side column shows its own loading state (a post's panel its skeleton text, a group's members a progress circle) or a skeleton's placeholders. The empty place is for a page whose side column's content loads separately from its main column's.
7. Unchanged: the side column still starts at `xl`, is a labelled region after the main column, is a second place (`hide`) or stacks (`stack`) as before; the heading block of a page with a side column (a group's or a profile's header and a group's tabs, a post's heading, a case's breadcrumbs) still spans the page, and the columns line up with its edges (rule 5).

| Window (content) | 1024 (704) | 1280 (960) | 1440 (1120) | 1920 (1600) |
|---|---|---|---|---|
| Home, Saved, Hashtag, What's new | column 704 | 800, 80 empty either side | 800, 160 either side | 800, 400 either side |
| Group Posts tab, post, profile, case | main 704 (side stacked or hidden) | main 608 · side 320 | main 768 · side 320 | main 800 · 368 empty · side 400 |
