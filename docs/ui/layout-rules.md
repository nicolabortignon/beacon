# Layout rules (web)

Tests run without a layout engine, so they can't see these. Check them in the code and in screenshots. They come from bugs the owner found on staging.

These rules sit on top of Spectrum 2's layout guidance and components: read `docs/ui/spectrum-playbook.md` (foundations §2.3, patterns §4, and its check of these rules in §6).

**Coming with Hadar's full-width layout** (`docs/plans/2027-01-02-hadar-full-width.md`): a new rule that page widths come only from `PageLayout`'s variants and the readable measure; a change to rule 1, so the chat split view from 1280px also fills the window on `/chat`; and 1440 and 1920 added to the screenshot widths. Until that plan's closing task lands, the rules below stand as written.

1. **Pages grow with their content, and the window scrolls.**
   - Never size a page to the viewport (`100vh`/`100dvh`, `height: 'screen'`) or scroll a list inside the page.
   - Paginate with a "Show more" button (`lib/useShowMore.ts`). A fixed-height Groups page once let its list spill over the footer.
   - **The one exception: a chat conversation** (`/chat/$id`, Atria). Its route sets `staticData: {fillsWindow: true}`, and the app frame then sizes its grid to the window (`100dvh`, the page's row `minmax(0, 1fr)`), so the thread scrolls inside the page and the composer stays at its foot. Nothing else uses it.
2. **The version footer comes after the content** on every page.
3. **The header:**
   - the brand and menu at the start;
   - search in the middle, at most 480px wide;
   - the account button at the far end, so the first item after the search gets `marginStart: 'auto'`. The account button once drifted next to the search field.
4. **Sticky bars have matching scroll padding.** The 56px header everywhere, and the tab bar (up to 64px) below 1024px, are matched in `styles/global.css`. Anything new and sticky updates it, so keyboard focus is never hidden (WCAG 2.2 SC 2.4.11).
5. **Nothing widens the page.**
   - At 320 CSS px there's no sideways page scroll (WCAG 1.4.10).
   - Wide content (tables, charts, tab bars) scrolls inside its own region, with `minWidth: 0` on its grid or flex parent.
6. **Sizes:** touch targets at least 24×24 px. Switzer at 14px and up, Geist Mono at 12px and below, never under 11px.
7. **Themes:** light and dark both hold up. Use tokens, not raw colours.
8. **The frame switches at 1024px** (S2's `lg`).
   - Below it (phones, and tablets held upright): the header (brand and search) and the tab bar along the bottom, and the page has the whole width. From it: the side navigation column, with the notifications link and the account menu in the header.
   - At 768px a side navigation left the page about 500px, which clipped the audit log's columns.
   - Everything that depends on the frame switches together: the shell's `lg` style conditions, `WIDE_FRAME` in `app/frame.ts` for code (the navigation, the header's items, where toasts appear), and the tab bar's scroll padding in `styles/global.css`. `app/frame.test.ts` checks that they agree.
   - Page padding still steps up at `md` (16, then 32): it follows the page's width, not the frame.

## Checking layout

Any change to `apps/web/src/app/`, `apps/web/src/styles/`, or a page's outer layout gets screenshots before it's marked ready, and its review lists them:
- widths of 390, 768 and 1280 (768 has the narrow frame, 1280 the wide one);
- 1024 too, the narrowest wide frame, when the change touches the frame or wide content such as tables (`--widths 390,768,1024,1280`);
- `--dark` too when colours change.

Take them with the dev browser (`deploy/compose.dev.yaml`, service `browser`):

```sh
node scripts/dev/screenshot.mjs http://192.168.1.103:8100/groups            # staging
npm run dev:web -- --host & node scripts/dev/screenshot.mjs http://localhost:5173/
```

Look at each PNG (agents: with the Read tool) against the rules above.
