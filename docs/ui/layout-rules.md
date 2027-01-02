# Layout rules (web)

Tests run without a layout engine, so they can't see these. Check them in the code and in screenshots. They come from bugs the owner found on staging.

These rules sit on top of Spectrum 2's layout guidance and components: read `docs/ui/spectrum-playbook.md` (foundations §2.3, patterns §4, and its check of these rules in §6).

1. **Pages grow with their content, and the window scrolls.**
   - Never size a page to the viewport (`100vh`/`100dvh`, `height: 'screen'`) or scroll a list inside the page.
   - Paginate with a "Show more" button (`lib/useShowMore.ts`). A fixed-height Groups page once let its list spill over the footer.
   - **An S2 `TableView` without rows is the exception**: it gets a height of its own, `styles={tableHeight(rows.length)}` (`ui/table.ts`). S2 draws the empty state and the first-load spinner inside the table, sized to its height, so a table with no height and no rows was 2px tall and cut its message off (the moderation queue, Admin searches that found no one).
   - **The one exception: chat** (Atria; the split view from Hadar). The app frame sizes its grid to the window (`100dvh`, the page's row `minmax(0, 1fr)`) for a route that asks, and the footer stays at the window's foot. Nothing else uses it.
     - **A conversation** (`/chat/$id`) sets `staticData: {fillsWindow: true}` and fills the window at every width: the thread scrolls inside the page and the composer stays at its foot.
     - **The split view, from 1280px** (`SIDE_COLUMN`, `chat/ChatLayout.tsx`): the conversation list, a 320px pane, beside the open conversation, or beside a "Choose a conversation" pane on `/chat`. The chat route sets `fillsWindow: 'wide'`, so `/chat` fills the window too from 1280px, and the list doesn't jump between `/chat` and a conversation. Each pane scrolls by itself; the list pane is a scrolling region of focusable rows, so the keyboard reaches all of it. Beside the list, a conversation has no "Chat" breadcrumbs: the list's "Chat" heading is the way back up.
     - **Below 1280px**, the list or the thread, not both: `/chat` is the list, a normal page that grows with its content, and `/chat/$id` the conversation on its own.
2. **The version footer comes after the content** on every page.
3. **The header:**
   - the brand and menu at the start;
   - search in the middle, at most 480px wide;
   - the account button at the far end, so the first item after the search gets `marginStart: 'auto'`. The account button once drifted next to the search field.
4. **Sticky bars have matching scroll padding.** The 56px header everywhere, and the tab bar (up to 64px) below 1024px, are matched in `styles/global.css`. Anything new and sticky updates it, so keyboard focus is never hidden (WCAG 2.2 SC 2.4.11).
5. **Nothing widens the page.**
   - At 320 CSS px there's no sideways page scroll (WCAG 1.4.10).
   - Wide content (tables, charts, tab bars) scrolls inside its own region, with `minWidth: 0` on its grid or flex parent.
   - Tables contain their own width: the table's region is `width: 'full'`, `minWidth: 0` and `contain: 'inline-size'`, so its width never depends on the table's and the table scrolls inside it. With `minWidth: 0` alone, the moderation queue's table once pushed into the page's padding at 1024px.
   - Grids of like items use `autoColumns(min)` (rule 9), whose `min(100%, …)` keeps one track from widening the page at 320px.
   - S2 `Breadcrumbs` sit in `breadcrumbsBox` (`ui/breadcrumbs.ts`), which clips sideways: S2 1.9.0 measures them with a hidden copy as wide as every crumb side by side, and a profile's four-person reporting line once widened the page at every width.
6. **Sizes:** touch targets at least 24×24 px. Switzer at 14px and up, Geist Mono at 12px and below, never under 11px.
7. **Themes:** light and dark both hold up. Use tokens, not raw colours.
8. **The frame switches at 1024px** (S2's `lg`).
   - Below it (phones, and tablets held upright): the header (brand and search) and the tab bar along the bottom, and the page has the whole width. From it: the side navigation column, with the notifications link and the account menu in the header.
   - At 768px a side navigation left the page about 500px, which clipped the audit log's columns.
   - Everything that depends on the frame switches together: the shell's `lg` style conditions, `WIDE_FRAME` in `app/frame.ts` for code (the navigation, the header's items, where toasts appear), and the tab bar's scroll padding in `styles/global.css`. `app/frame.test.ts` checks that they agree.
   - Page padding still steps up at `md` (16, then 32): it follows the page's width, not the frame.
9. **Page widths come only from the layout primitives** (Hadar, `docs/plans/2027-01-02-hadar-full-width.md`).
   - **No page-wide cap.** A page takes the whole width beside the navigation. Tables, card grids, lists and chat use all of it, start-aligned. **Posts are one centred column** (the owner, 2027-01-02): up to 800px, in the middle of the page, the rest of the width left empty; nothing sits beside a feed.
   - **A page picks a structure in `PageLayout`** (`app/PageLayout.tsx`): `width` `'full'` (the default, the whole width), `'reading'` (one column of up to 800px, centred, heading included: Home, Saved, hashtags, release notes) or `'form'` (one 560px column at the page's start: settings, Me, Admin forms); or `aside`, a main column with a side column (a group's posts, a post, a profile, a moderation case). A tab panel uses `PageColumns` on its own (a group's Posts tab).
   - **Inside a page**, from `ui/layout.ts`: `measure()` for running text (72ch, the owner's 72 per line: about 80 characters of Switzer), `autoColumns(min)` for grids of like items, and `pageInset()` for the few pieces that line up with the page's edge outside `PageLayout` (the settings navigation below 1024px, the Admin tab list, the chat panes).
   - **So no page draws its own container, padding or `maxWidth`.** A control's own cap stays: search fields (480, 360), the Meter (480), the date range (288), the composer's pickers and popovers (320), and the others the plan's inventory lists. A grid that splits the page's width into equal columns (Search's All tab from 1280px) sets no width and is fine.
   - **A guard test enforces it:** `apps/web/src/app/pageWidth.test.ts` refuses a numeric `maxWidth` above 480 outside `PageLayout` and `AuthLayout`, the page padding outside `PageLayout` and `ui/layout.ts`, a viewport height outside `AppShell` and `AuthLayout` (rule 1), and any `isNarrow`.
   - **The side column starts at 1280px** (S2's `xl`, `SIDE_COLUMN` in `app/frame.ts`), never at 1024, where it would leave a feed 352px, under its 560px floor. It takes **a quarter of the page's width, at least 320px**, the smaller share at every width. The main column has a feed's width, up to 800px, and gives way first (608 beside 320 at 1280, 768 beside 320 at 1440, 800 beside 400 at 1920).
   - **The columns line up with the page's header, not centred.** The main column starts where the header starts (a group's header and tabs, a profile's header, a post's heading, a case's breadcrumbs), the side column ends where it ends, under its buttons, and the empty space sits between the two (368px at 1920). A centred main column started 184px right of the header at 1920, and a group's header and tabs also head its full-width About and Members tabs, so centring could never line up there.
   - **Its panels sit one above the other, never in two columns**, however wide the window (the owner: a group's About and Members never side by side). Stacked below 1280px, the side column lines up with the main column: up to 800px, at the start.
   - **It's a labelled region after the main column:** a `section` named by `asideLabel` (not an `aside`, which axe flags inside `main`), after the main column in the DOM, so reading and focus order follow the screen.
   - **It's never the only place, unless it stacks below.** Below 1280px, content that's also elsewhere isn't rendered and its queries don't run (`narrowAside="hide"`: a group's About and Members, beside its posts or one of its posts). Content that's nowhere else stacks after the main column (`narrowAside="stack"`: a profile's reporting line, a moderation case's reports).
   - Everything that switches at 1280px switches together: `PageColumns`' `xl` conditions, `SIDE_COLUMN` for `narrowAside="hide"`, the chat split view and `fillsWindow: 'wide'` (rule 1). `app/frame.test.ts` checks the macro's `xl` against `SIDE_COLUMN`. The chat list pane's 320px matches the side column on purpose.
   - **Tables fill the width, with weighted columns.** Long columns take `defaultWidth` fractions, and short ones (role, status, privacy, counts, dates) stop at a `maxWidth` that holds their values, so the extra width goes to names and what happened. Each table contains its own width and scrolls inside itself (rule 5).

## Checking layout

Any change to `apps/web/src/app/`, `apps/web/src/styles/`, or a page's outer layout gets screenshots before it's marked ready, and its review lists them:
- widths of 390, 768, 1024, 1280, 1440 and 1920 (`--widths 390,768,1024,1280,1440,1920`; the script's default is only 390, 768 and 1280):
  - 390 and 768 have the narrow frame;
  - 1024 is the narrowest wide frame, with no side column, where tables are tightest;
  - 1280 is the first with a side column and the chat split view;
  - 1440 and 1920 show where the extra width goes (empty space either side of the 800px column of posts; beside a side column, the empty space between the columns; the side column widens to a quarter of the page, its panels still one above the other);
- `--dark` too when colours change.

Take them with the dev browser (`deploy/compose.dev.yaml`, service `browser`):

```sh
node scripts/dev/screenshot.mjs http://192.168.1.103:8100/groups            # staging
npm run dev:web -- --host & node scripts/dev/screenshot.mjs http://localhost:5173/
```

Look at each PNG (agents: with the Read tool) against the rules above. On wide shots, also check that post, bio, description and bubble lines run no longer than about 80 characters (72ch), the reading column is at most 800px and centred (608–800px beside a side column, starting where the page's header starts, the side column ending where it ends), a side column's panels sit one above the other, and no short table column balloons. Each `PageLayout` page reports its structure in `data-page-width` (`full`, `reading`, `form` or `columns`).
