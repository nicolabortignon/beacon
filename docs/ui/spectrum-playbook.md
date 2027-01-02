# Spectrum 2 playbook for Beacon

**Required reading before any UI work** (web and mobile). It tells you what Adobe Spectrum 2 already gives us, how Beacon applies it, and when a custom piece is allowed.

- **S2 first.** Use an S2 component, or compose S2 components. Build custom only for a documented gap (§5).
- **Versions.** `@react-spectrum/s2` 1.9.0 and `react-aria-components` 1.23.0, as pinned in `apps/web/package.json`. Props below were read from `node_modules/@react-spectrum/s2/src/*.tsx`. When the source and this page disagree, the source wins; fix this page.
- **Sources.** The Spectrum site (https://spectrum.adobe.com/, now "Spectrum Hub"), its component guidance fragments (`https://spectrum.adobe.com/fragments/components/<name>/usage-guidelines`), the React Spectrum S2 docs (https://react-spectrum.adobe.com/s2/), and Beacon's research (`docs/research/spectrum-foundations.md`, `docs/research/spectrum-implementation.md`). URLs are for people to read. The app never loads anything from them: no runtime calls, CDNs or web fonts.
- **Marks.** *[site]* = checked on the Spectrum site on 2027-01-01. *[research]* = checked live on 2026-12-30 for `spectrum-foundations.md`. *[source]* = read from the S2 1.9.0 source. *Beacon* = a Beacon decision that goes beyond Spectrum.
- Mobile uses `packages/ui-native`, themed from `packages/tokens`. The principles, foundations, writing rules and patterns here apply there too; the component entries name the S2 web component, and the native kit mirrors it.

Contents: [0 The ten rules](#0-the-ten-rules) · [1 Principles](#1-principles-and-fundamentals) · [2 Foundations](#2-foundations) · [3 Components](#3-every-s2-190-component) · [4 Patterns](#4-patterns-beacon-needs) · [5 S2 first](#5-s2-first-decision-rules) · [6 Audit](#6-audit-of-the-web-app-2027-01-01) · [7 Verification](#7-verification-status)

---

## 0. The ten rules

1. **Reach for S2 first.** Before writing a styled `div`, search §3 for the job. Beacon already uses about 50 S2 components; most "custom" needs are a prop you haven't found yet.
2. **One high-attention element per view.** At most one `variant="accent"` button or emphasised group per screen. Everything else is neutral. Selection is grey, never blue.
3. **Tokens only.** Colours, spacing, radii, shadows and fonts come from the style macro (`@react-spectrum/s2/style`). No hex values, no `UNSAFE_style` except for a documented Beacon rule (the Geist Mono size rule).
4. **Both themes, both scales.** Every screen works in light and dark, and at the medium (pointer) and large (touch, ×1.25) scales that S2 switches automatically.
5. **Never colour alone.** Status colour always comes with text or an icon. Copy never says "the red button".
6. **Keyboard and screen reader first.** S2 and React Aria give you focus management, roles and announcements for free; custom pieces must match them (WCAG 2.2 AA).
7. **Sentence case, plain words, no full stop on short phrases.** Buttons are verbs. Errors say what happened and how to fix it.
8. **Empty, loading and error states are designed, not afterthoughts.** `IllustratedMessage`, `Skeleton`, `InlineAlert`, `Toast` (§4.2).
9. **People look like people.** S2 `Avatar` for photos; Beacon's initials only as the documented fallback (§4.6).
10. **Custom pieces are documented.** The S2 gap, what it composes, its tokens and its keyboard model, in a comment at the top of the file (§5.2).

---

## 1. Principles and fundamentals

### 1.1 The four principles

From https://spectrum.adobe.com/page/principles/ *[site]*:

| Principle | What Spectrum means | What it means on Beacon's screens |
|---|---|---|
| **Rational** | Grounded in real contexts; flexible guidance, not a rigid rulebook. | Start from the job (read the feed, answer a colleague, acknowledge an announcement). Pick the S2 component built for that job; deviate only with a reason written down. |
| **Human** | People first: inclusive, accessible, honest, respectful; practical and pleasant. | WCAG 2.2 AA on every screen. Honest copy: say what happened and what it means ("It will be removed for everyone. You can't undo this."). No dark patterns around notifications or acknowledgements. |
| **Focused** | Only what's useful and meaningful; crafted details. | One primary action per view. No decorative colour, shadow or motion. Metadata is quiet (Geist Mono, grey); content leads. |
| **Collaborative** | Built collectively, refined through review. | Web and mobile look and behave alike; custom pieces are shared in `apps/web/src/ui/` or `packages/ui-native`, not re-invented per feature. |

Spectrum's voice pairs with them: **Clear** (Rational), **Genuine** (Human), **Concise** (Focused), **Upfront** (Collaborative) *[research]* (https://spectrum.adobe.com/content/voice-and-tone).

### 1.2 Attention hierarchy (the organising idea)

https://spectrum.adobe.com/foundations/attention-hierarchy *[research]*

- Treat the interface as a communication system with a limited attention budget. Three levels: **low** (light-grey fills, quiet buttons), **medium** (dark-grey `primary` buttons), **high** (accent-blue button, or a container with a deep shadow).
- **One high-attention element or group per page.** The same rule recurs: one emphasised container group per page, one gradient illustration per view, one high-attention motion per view.
- Secondary states (selected nav item, selected tab) must not compete with the primary action, which is why S2 selection is neutral grey.
- **Beacon:** the home feed's accent action is "Post" in the composer; announcement banners use `variant="primary"` (neutral) for Acknowledge (`AnnouncementBanner.tsx` does this correctly). A dialog's accent button is its one high-attention element; the page behind it is blocked.

### 1.3 Accessibility and inclusive design

https://spectrum.adobe.com/foundations/inclusivity/inclusive-design *[research]*

- **Floor:** WCAG 2.x AA; Spectrum aims beyond it. Text 4.5:1, non-text UI 3:1, in both themes.
- **Every task works with the keyboard alone**, in a logical order, including on tablets with keyboards. Support mouse, touch, pen, voice and assistive tech.
- **Respect user settings:** reduced motion, forced colours (S2 switches focus rings to `Highlight`), large text, dark mode.
- **Reflow at 320 CSS px** with no sideways page scroll.
- **Labels are persistent**; placeholders are not labels. Every icon-only control has an accessible name and a tooltip on pointer devices.
- **Expect errors:** prevent them (constraints, validation), then explain how to fix them.
- **Don't hide essential information** in tooltips or contextual help.
- **Beacon specifics:** target size at least 24×24 px with a pointer (WCAG 2.5.8), 44pt iOS / 48dp Android in the native apps (design doc decision 7). Focus moves to the page heading after navigation (`AppRoot`). The shared announcer (`apps/web/src/ui/announce.ts`) speaks outcomes that have no visible focus change.

### 1.4 What Spectrum 2 changed from Spectrum 1

https://spectrum.adobe.com/getting-started/introduction, https://adobe.design/ideas/introducing-spectrum-2 *[research]*

| Area | Spectrum 2 | Consequence for Beacon |
|---|---|---|
| Tone | Friendlier, more expressive, "functional and joyful", same rigour. | Warm copy is fine; decoration still needs a purpose. |
| Shape | Rounder: pill buttons, 8px default radius, 10px cards, 16px dialogs. | Use the macro's `borderRadius` values (`sm`, `default`, `lg`, `xl`, `full`, `pill`), never pixel radii. |
| Buttons | Fully rounded, bolder labels, **grey** (not white) fills; `primary` is dark grey, `accent` is blue. | "Primary" in S2 is not the blue one. Use `accent` for the single main action. |
| Colour | Higher-contrast greys; 16-step hue ramps (100–1600) built to contrast targets; one dark theme (no "darkest"). | Semantic tokens only; index 900 is the text-safe step. |
| Selection | Neutral (gray-800) by default, accent only when narrowly scoped. | Beacon rule: selection is grey everywhere. |
| States | "Pressed-in" scale instead of colour change on many components. | Custom controls use S2's `pressScale` (exported) or the same colour step rules. |
| Type | Adobe Clean Spectrum VF; ExtraBold headings; 14px base (17px touch). | Beacon swaps in Switzer and Geist Mono (§2.2); keeps the weights. |
| Icons | 20px canvas, single 1.5px stroke, outline by default (S1: 18px, filled). | Use the S2 workflow icons; never mix in filled or other-stroke sets. |
| Illustration | Linear (gray-800 line) and gradient families; three fixed sizes. | See §2.5: Beacon's illustration policy is an open owner decision. |
| Platform scale | Medium (pointer) and large (touch, ×1.25) chosen by media query. | Nothing to do on web: `page.css` switches `--s2-scale`. Native uses the mobile token set. |

---

## 2. Foundations

### 2.1 Colour

https://spectrum.adobe.com/foundations/color/colors, …/grays, …/background-layers *[research]*; token names *[source]* (`style/spectrum-theme.ts`).

**Semantic colours.** Use the meaning, not the hue.

| Meaning | Style macro tokens | Beacon use |
|---|---|---|
| Accent (blue) | `backgroundColor: 'accent'`, `'accent-subtle'`; `color: 'accent'`; `focus-ring` | The one primary action, links, selection controls (`isEmphasized`), progress. Never headings, decoration or "new" markers. |
| Neutral (grey) | `backgroundColor: 'neutral'`, `'neutral-subdued'`, `'neutral-subtle'`; `color: 'neutral'`, `'neutral-subdued'` | Almost everything: `primary` and `secondary` buttons, selected nav items, tab indicators. |
| Informative (blue) | `'informative'`, `'informative-subtle'` | Informational `InlineAlert`s, `StatusLight`s ("Scheduled"). Sparingly: blue is read as "clickable". |
| Positive (green) | `'positive'`, `'positive-subtle'` | "Active", "Acknowledged", success toasts. |
| Notice (orange) | `'notice'`, `'notice-subtle'` | Warnings ("Only admins can post"). Needs dark text: S2 components handle it. |
| Negative (red) | `'negative'`, `'negative-subtle'`; `color: 'negative'` | Errors, destructive actions (`variant="negative"` or `AlertDialog variant="destructive"`). |
| Categorical hues | `gray`, `red`, `orange`, `yellow`, `chartreuse`, `celery`, `green`, `seafoam`, `cyan`, `blue`, `indigo`, `purple`, `fuchsia`, `magenta`, `pink`, `turquoise`, `cinnamon`, `brown`, `silver` (+ `-subtle`) | Categories with no semantic meaning: person hues for initials (Menkar), group colours, tags. Never red/green/orange where it could be read as status. |
| Text roles | `color: 'heading' \| 'title' \| 'body' \| 'detail' \| 'code' \| 'disabled'` | Use these, not raw greys, for text. |

**Backgrounds and layers.** `backgroundColor: 'base' | 'layer-1' | 'layer-2' | 'elevated' | 'pasteboard'`, and the S2 `Provider background` prop (`'base' | 'layer-1' | 'layer-2'`).

- Base: primary content in browsing contexts. Layer 1: app frame in apps that need depth. Layer 2: groups related content. Elevated: menus, popovers, tooltips only (S2 adds the shadow and, in dark, a border). Pasteboard: editing canvases only.
- **Beacon:** the frame (header, side nav, tab bar) is `layer-1`; `main` is a `Provider background="layer-2"`, so S2 components inside pick the right fills automatically. Don't invent a sixth surface.
- Containers are separated by **one** method, in order of emphasis: drop shadow, background colour (default), border, space alone (https://spectrum.adobe.com/foundations/layout-and-structure/containers *[research]*).

**Accent versus neutral.** Ask: "Is this *the* action on this screen?" Yes → `accent`. Otherwise `primary` (dark grey, medium attention), `secondary` (light grey, low) or an `ActionButton` (task options that shouldn't draw attention). Checkboxes, radios, switches and sliders are grey unless `isEmphasized`; Beacon leaves them grey except in narrow contexts such as a poll you're voting in.

**Static colours.** On images, video or a colour fill, use `staticColor="white"` or `"black"` (or `"auto"`, which picks by the background): `Button`, `ActionButton`, `ActionButtonGroup`, `Link`, `Divider`, `CloseButton`, `Meter`, `ProgressBar`, `ProgressCircle` all take it *[source]*. **Beacon:** the lightbox controls use `staticColor="white"` on the black stage (correct).

**Dark mode.** S2 colours are `light-dark()` pairs; the same token keeps its contrast role in both themes. `Provider colorScheme` forces a scheme; Beacon passes the person's choice and otherwise follows the system (Menkent). Never hard-code a step that only works in one theme; test both (layout rule 7).

**Rules.** Never alter tokens (no lighten/darken, no opacity tricks). Never use colour alone. gray-600 small text passes only on gray-25/50 in light; use `color: 'detail'`/`'neutral-subdued'` or gray-700. Notice fills take dark text.

### 2.2 Typography

https://spectrum.adobe.com/foundations/typography/typography-system *[research]*; presets *[source]*.

**Scale.** Major Second (×1.125) from 14px on the medium scale (17px on large): 11, 12, 14, 16, 18, 20, 22, 25, 28, 32, 36, 40, 45 px… S2's `font` presets set family, size, weight, line height and colour together: `heading-2xs…3xl`, `title-xs…3xl`, `body-2xs…3xl`, `detail-sm…xl`, `code-xs…xl`, `ui-xs…3xl`.

**Pitfall: `font` sets more than the font.** The macro expands `font: '…'` into `fontFamily`, `fontSize`, `fontWeight`, `lineHeight` and `color`, so any of those written *before* `font` in the same style object is silently overridden. That hid the skip link (dark text on a dark pill) and the initials' hue colours. Write overrides after `font`: `{font: 'ui', color: 'gray-25'}`. `apps/web/src/ui/styleOrder.test.ts` checks every `style({…})` in the web app.

| Family | Role | Weight | Beacon examples |
|---|---|---|---|
| Heading | The broadest idea: page and section titles | ExtraBold 800 | `PageLayout` h1 (`heading-xl`), dialog titles (S2 `Heading slot="title"`) |
| Title | Need-to-know names: people, groups, cards, panels | Bold 700 | Announcement title (`title-lg`), link-preview title (`title-sm`), author names |
| Body | Running text, 1.5 line height | Regular 400 | Post and comment bodies (`body`), descriptions (`body-sm`) |
| Detail | Supporting context | Medium 500 | S2 uses it in components; Beacon's own detail text is "meta" (below) |
| UI / component | Text inside controls | 400 fields, 500 action buttons, 700 buttons | Set by S2 components; use `ui` for custom controls |
| Code | Code | 400 | Geist Mono (global rule) |

**Emphasis.** Bold marks names and primary focus; italic for emphasis (weight in CJK); underline only for links. Sentence case everywhere; never all caps in UI (the uppercase detail style is deprecated). Left-align; never justify. Body lines about 50–80 characters: running text stops at the 72ch measure (§2.3).

**Beacon's rule** (design doc decisions 1–3, `styles/global.css`):
- **Switzer** for text of 14px and up, through S2's own hook `--s2-font-family-sans`. Every S2 component follows.
- **Geist Mono** for 12px and below: metadata, helper text, values, counts, code. It stays 12px at both scales (S2 would scale it to 15px on touch).
- **Never below 11px. Never 13px.** S2's smallest presets (`ui-xs`, `body-2xs`) are 11px at the medium scale and `detail-sm`/`ui-sm` are 12px: in Beacon's own text, 12px and below is Geist Mono, not those presets.
- Weights unchanged: 800 headings, 700 titles, 400 body.

**Where S2's defaults differ, and how Beacon handles it:**

| S2 default | Beacon | Where it's handled |
|---|---|---|
| Adobe Clean via Typekit | Switzer, self-hosted; Typekit loader stubbed | `src/vendor/s2-fonts-stub.ts`; the build fails if `typekit` appears |
| No page font: text in a plain element whose style has no `font` gets the browser's serif | `body` in the text face, as a safety net; styles still set their own `font` | `global.css` `body` |
| Help text and errors at 12px in the sans (`ui-sm`) | Geist Mono 12/16 | `global.css` `[slot="description"]`, `[slot="errorMessage"]` |
| Tooltips at 12px sans | Geist Mono 12/16 | `global.css` `[role="tooltip"]` |
| `NotificationBadge` count in the sans at 11–12px | Geist Mono 12px | `ui/unread.tsx` (`UNSAFE_style`, documented) |
| Detail/metadata at `detail-sm` (12px sans, scales to 15px) | Geist Mono 12/16 fixed | `ui/meta.ts`: spread `...metaFont()` (a macro) into `style()`; pressable counts and times are `ui/MetaButton.tsx` (audit A11, A25) |
| `code-*` in Source Code Pro | Geist Mono | `global.css` `code, kbd, pre` |
| Some tiny S2 internals (badge text, calendar cells) at 12px sans | Accepted; fixed case by case | `spectrum-implementation.md` "Known exception" |

### 2.3 Spacing and layout

https://spectrum.adobe.com/foundations/layout-and-structure/spacing/overview, …/containers, …/app-frame/overview *[research]*

- **Spacing scale** (style macro numbers are pixels on this scale): 0, 2, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 56, 64, 80, 96. Spacing is relational: closer means related. Don't use arbitrary values (`'[13px]'`).
- **Layout vs component spacing.** Between regions: 16–32px (Beacon: page gap 24, page padding 16 → 32 from `md`, 32 between side-by-side columns). Inside components: let S2 do it.
- **Density** moves every gap one step: compact / regular / spacious. S2 exposes `density` on `Accordion`, `Disclosure`, `ActionButtonGroup`, `Card`, `CardView`, `ColorSwatchPicker`, `TableView`, `Tabs` *[source]*. Beacon uses regular everywhere except dense admin tables (`density="compact"` allowed) and reaction tabs (`Tabs density="compact"`).
- **Container padding:** 8 (XS cards), 12 (dense panels, small cards), 16 (medium panels and cards: Beacon's post cards), 24 (large cards, mobile dialogs), 32 (desktop dialogs; S2 does this), 40 (takeover dialogs).
- **Breakpoints** (S2 macro, min-width): `xs` 480, `sm` 640, `md` 768, `lg` 1024, `xl` 1280, `2xl` 1536. Beacon switches the frame at `lg` (1024px): phones and tablets held upright keep the tab bar and give the page the whole width (layout rule 8). It adds the side column and chat's split view at `xl` (1280px). Spectrum publishes no column grid *[research: grid pages were placeholders]*; Beacon uses flex/grid with these breakpoints.
- **App frame (browsing context):** a 56px header (brand, search, global actions, the user), an optional side navigation (icons on first-level items; 160/200/240px minimum by depth), the content area. One primary call to action in the header. Skip link first. Below 768px Spectrum turns the side nav into an overlay from a hamburger; **Beacon deviates** with a bottom tab bar to match the native app (documented gap, §6), and keeps it up to 1024px, where a side nav would leave the page too narrow.
- **Page widths: no page-wide cap** (Hadar, layout rule 9). From 1024px the content is the window minus 320 (the 240px navigation, the main panel's 16px end margin and 2 × 32 padding): 704 at 1024, 960 at 1280, 1120 at 1440, 1600 at 1920. Tables, card grids, lists and chat take all of it, start-aligned; posts are one centred column of up to 800px, the rest of the width left empty (the owner, 2027-01-02). S2 has no page layout, so `app/PageLayout.tsx` is a documented gap (§5.2). Page widths are written only there and in `ui/layout.ts`, and a guard test (`app/pageWidth.test.ts`) refuses page caps anywhere else. A control keeps its own cap (search fields at 480, the Meter at 480). Pieces that line up with the page's edge outside `PageLayout` (the settings navigation, the Admin tab list, chat's panes) take `pageInset()`. A page picks one structure:
  - `width="full"` (the default): the whole width. Lists, grids, Notifications, Search, Admin tables and the moderation queue.
  - `width="reading"`: one column of up to 800px, centred, heading included. Home, Saved, hashtags and release notes.
  - `width="form"`: one 560px column, start-aligned, with top labels (§4.1). Settings, Me, Admin › Organisation and Sample data.
  - `aside`: a main column of up to 800px at the start, lined up with the page's header, with a side column from `xl` (below). `PageColumns` does the same inside a tab panel.
- **The measure: 72ch** (`measure()` in `ui/layout.ts`, the one place it's written), the owner's 72 per line (2027-01-02; it was 66ch). `ch` is the width of "0", wider than the average letter, so 72ch holds about 80 characters of Switzer: past Spectrum's 50–75 (§2.2) by the owner's choice, and at WCAG 1.4.8's 80 (a AAA criterion; Beacon's bar is AA). Being in `ch`, lines keep their length in characters at the touch scale too. It caps text blocks, not columns: Beacon Markdown paragraphs, headings, lists and quotes (not code, images or dividers), page and section descriptions, a group's description, a bio, search excerpts, moderation notes and snapshots. Chat bubbles stop at the smaller of 85% and the measure (`measure('85%')`). A post's text inside the 800 column has 766px (inside the card's 1px border and 16px padding; `MEDIA_MAX_WIDTH`, media's widest, is the same), so the measure is what stops it, at about 640px. `InlineAlert` has no cap of its own: on a `full` page, an alert holding sentences sits in a `measure()` wrapper.
- **The side column from `xl` (1280px)**, `SIDE_COLUMN` in `app/frame.ts`: a group's posts, a post, a profile and a moderation case have one; the feeds don't. A main column needs at least 560px (about 60ch of post text inside a card's padding). At 1024 a side column would leave it 352; the two fit from 1232, and `xl` is the first S2 breakpoint past that. The side column takes a quarter of the page's width, at least 320 (an S2 `Card` at size L); the main column takes up to 800 and gives way first: 608 beside 320 at 1280, 768 beside 320 at 1440, 800 beside 400 at 1920. Both line up with the page's header, which spans them: the main column at its start, the side column at its end, the empty space between them (368 at 1920). Centring the main column would leave it out of line with the header, and with a group's header and tabs, which also head the full-width About and Members tabs. Its panels, `PageSection`s around quiet S2 components (`groups/GroupAside.tsx`), sit one above the other at every width, never in two columns. It's a labelled region after the main column, and never the only place unless it stacks below 1280 (layout rule 9). Chat's split view switches at the same width, its list pane 320 to match (layout rule 1).
- **Card grids from 1024px.** Groups and the people directory are an S2 `CardView` (`layout="grid"`, `size="L"`, with `Card` and `UserCard`, §3.3) in the wide frame, and `ListView`s below it, which suit phones. Smaller grids of like items (a group's facts, announcement cards, a profile's details) use `autoColumns(min)`, with the gap left to the caller.
- **Tables fill the width, with weighted columns.** S2 `TableView` shares spare width among its columns, so a short column would balloon on a wide page. Give long columns `defaultWidth` fractions and short ones (role, status, privacy, counts, dates) a `maxWidth` that holds their values: in the moderation queue What is `3fr`, and Where, Reasons and the date stop at 240, 320 and 200. Keep the columns' least widths within 704 (the content at 1024) where you can, and contain the table's width so it scrolls inside its own region (layout rule 5).
- **The page scrolls as one unit**; sections don't scroll separately (Spectrum content-area guidance, Beacon layout rule 1). S2's virtualised collections (`ListView`, `TableView`, `TreeView`, `CardView`) scroll inside themselves when you give them a height; in Beacon give them **no height** and paginate with "Show more" (`lib/useShowMore.ts`). The one exception: a `TableView` without rows takes `styles={tableHeight(rows.length)}` (`ui/table.ts`), as S2 draws its empty state inside it, sized to its height.
- See `docs/ui/layout-rules.md` for the checked rules and screenshot widths.

### 2.4 Iconography

https://spectrum.adobe.com/foundations/icons-and-illustrations/icon-fundamentals, …/using-icons *[research]*

- **Use the S2 workflow icons**: 417 components at `@react-spectrum/s2/icons/<Name>` *[source]*, inline SVG, themed through `--iconPrimary`. Licensed Apache-2.0 with the package; credited in NOTICE (design doc decision 9).
- **Sizes** via `iconStyle({size})`: `XS` 14, `S` 16, `M` 18 (default in most components), `L` 20, `XL` 22 px on the medium scale; they scale on touch. Inside S2 components (Button, ActionButton, MenuItem, Tab, SideNavItemLink, ListViewItem…) don't size icons: the component's slot does.
- **Colour:** monochrome; semantic colour only when it carries meaning (`iconStyle({color: 'negative'})`). Never a red check.
- **Pair icons with labels** by default (nav items, menu items, the tab bar). **Icon-only** is for well-known, repeated actions in tight spaces (close, more actions, formatting toolbar, reactions): it needs `aria-label` and a `TooltipTrigger`. Don't mix icon and text-only items in one group (tabs, segmented controls).
- Labels next to icons use Medium weight (S2 components do this). The text-to-icon gap is 6px medium / 8px large (S2 does this inside components).
- Custom icons: only through `createIcon` with a 20×20 viewBox, outline, 1.5px stroke, round caps. Prefer an existing S2 icon.
- Decorative icons get `aria-hidden`; meaningful standalone icons get `aria-label`.

### 2.5 Illustration (open decision)

- S2 ships linear and gradient illustrations (`@react-spectrum/s2/illustrations/linear/*`, 194 linear components *[source]*). Spectrum: linear for empty/error states, never scaled, at most one gradient illustration per view, never gradient on errors (https://spectrum.adobe.com/fragments/components/illustrated-message/usage-guidelines *[site]*).
- **Beacon today:** `IllustratedMessage` is used **without** an illustration (`routes/coming-soon.tsx` says "Adobe's illustrations are off limits for Beacon until it has its own set"). `spectrum-implementation.md` found them inside the Apache-2.0 package and usable on web; `spectrum-foundations.md` rule 22 asks for original artwork. **The owner should decide**; until then, no illustrations, and `IllustratedMessage` with heading, content and one action.

### 2.6 Motion

https://spectrum.adobe.com/foundations/motion/motion-fundamentals, …/motion-accessibility *[research]*

- S2 components animate themselves (overlays, toasts, press scale, skeleton shimmer). Custom pieces follow: low attention 0–160ms (hover, press, toggle), medium 160–220ms (tooltips, menus, popovers, accordions), high 220–500ms (dialogs, panels). Enter ease-out ~220ms, exit ease-in ~190ms, move/resize ease-in-out ~300ms. Scale from 95%, never from 0. Use the macro's `transition: 'default'`.
- One high-attention motion per view; motion is interruptible; nothing blocks input.
- **Reduced motion:** movement becomes a short fade; staggers become one fade. S2's toasts already honour it. Never more than 3 flashes a second; anything autoplaying over 5 seconds needs pause (the lightbox's animated images have Play/Pause: correct).
- Loaders have limits: after a timeout, show an error with a retry instead of spinning forever.

### 2.7 States

https://spectrum.adobe.com/foundations/behavior/states *[research]*

- Sequence: default → hover → pressed → keyboard focus; plus selected, disabled, invalid, pending, dragged.
- Hover and pressed move one step along the same ramp (gray-100 → 200 → 300); S2 components use a press-in scale (`pressScale`, exported for custom controls).
- **Focus ring:** 2px, 2px gap, `focus-ring` colour, keyboard focus only. Custom pieces spread `...focusRing()` from the macro; never remove outlines.
- **Selected:** neutral gray-800 by default (Beacon rule). Accent only with `isEmphasized` in narrow contexts.
- **Disabled:** don't use disabled controls to explain a restriction: hide the action, or keep it enabled and explain on press. If disabled, say why nearby (help text or `ContextualHelp`).
- **Pending:** `Button isPending` keeps focus, ignores presses and announces progress; use it for actions up to about 5 seconds, a `ProgressBar`/`ProgressCircle` beside it for longer ones (https://spectrum.adobe.com/fragments/components/button/usage-guidelines *[site]*).

### 2.8 Content and UX writing

https://spectrum.adobe.com/content/grammar-and-mechanics *[site]*; https://spectrum.adobe.com/content/voice-and-tone, …/writing-for-errors, …/in-product-word-list, …/writing-for-onboarding *[research]*. Beacon writes **British English** (en-GB, design doc decision 8); Spectrum's pages are US English.

**Voice and tone.** The voice is constant: clear, genuine, concise, upfront. The tone shifts: instructive for routine tasks, inviting for discovery, affirming on completion (no exaggeration), reassuring after a system fault (no blame, no vague apology), supportive for high-stakes decisions (state consequences plainly).

**Capitalisation.** Sentence case for every title, heading, button, menu item, tab, label and toast. Title case only for official names. All caps only for acronyms and file extensions.

**Punctuation** *[site]*.
- Full sentences take a full stop. **Short, direct phrases take none, standalone or inside a toast or alert banner.** No full stops in headers or buttons. → "Post deleted", not "Post deleted."; but "You left Design. You can rejoin from Groups." keeps its stops.
- No exclamation marks, no semicolons, no emoji in interface language.
- Ellipsis: for truncation, in-progress text ("Uploading…"), picker prompts, and a button or menu item that opens a more complex step ("Delete…" opening a confirmation). Not otherwise.
- No colon after form labels. Smart quotes and apostrophes (’ “ ”), only for quoting people and names; bold, not quotes, for UI elements in running text.

**Button labels.** A verb, plus a noun when the verb alone is ambiguous: "Post", "Save changes", "Add 3 people", "Acknowledge". The confirm button repeats the action in the dialog title ("Delete this post?" → "Delete"). Cancel is "Cancel" (or the safe alternative: "Keep", "Stay"). Never "OK" for a destructive action, never "Yes/No". One action per toast; no "Dismiss" in toasts (they have a close button) *[site]*.

**Preferred words** *[research]*: select (not click/tap), turn on/off (not enable/disable), open (not launch), settings (not preferences), name (not title), view (not see), "Blocked people" (not blacklist), primary/secondary (not master/slave). Aim for reading age 11–12 (US grade 6). Spell out uncommon acronyms.

**Error messages.** Prevent first (constraints, inline validation). Then: what happened, in plain words → why, only if it helps → how to fix it, with an action. No blame, no jargon; error codes last. Apologise only for serious failures (data loss). Match the component to the severity:

| Component | When |
|---|---|
| Field help text (`errorMessage`, `validate`) | One field is wrong |
| `InlineAlert variant="negative"` | A form has several problems, or a section failed to load |
| `Toast` negative, with one action ("Try again") | A background action failed and is low-consequence |
| Alert banner (Beacon: not built) | System-wide issues such as a lost live connection |
| `AlertDialog variant="error"` | Blocking errors that must be acknowledged. Rarely |

**Empty states.** Explain why it's empty and show the one way forward: heading ("No posts yet"), a sentence ("Posts from your groups appear here."), one button ("Find groups"). Calm and neutral for errors; no upsells.

**Confirmations.** Title as a question naming the object ("Delete this post?"); body says the consequence and whether it can be undone; the primary action repeats the verb. Confirm only destructive or hard-to-undo actions; excessive confirmations are a Spectrum "don't" *[site]*. Prefer an undo toast for reversible actions.

**Numbers, dates and times** *[site]*.
- Spell out zero to nine in running text; numerals from 10, and always in counts, times, ranges and UI values ("3 comments"). Thousands separators. "%", not "percent".
- Elapsed time: "just now", "5 minutes ago", switching units at the threshold ("1 day", not "24 hours"). Remaining time: "About 3 minutes remaining".
- Times: no ":00", lowercase am/pm without a space, or 24-hour where the locale uses it. Show the reader's time zone; avoid UTC offsets.
- **Beacon:** format with `Intl` (via `lib/format.ts`, S2's `LabeledValue` or the date components) in the person's locale; never hand-format dates. Counts in badges cap at "99+".

**Pronouns.** "You" for the person; "we" only for apologies after serious failures; singular "they". Contractions are fine except in legal, payment and security text.

---

## 3. Every S2 1.9.0 component

All 91 capitalised `.tsx` files in `node_modules/@react-spectrum/s2/src/`, grouped as Spectrum groups them. Each public entry gives: **For / not for**, **Props** (S2's own props from the source; each also takes the React Aria props it wraps, `styles` from the style macro within S2's allowed overrides, and `UNSAFE_*` escape hatches Beacon avoids), **A11y**, and **Beacon** (the screens that should use it).

- Spectrum's page for each component: `https://spectrum.adobe.com/web/rsp/components/<kebab-name>`; its usage guidance: `https://spectrum.adobe.com/fragments/components/<kebab-name>/usage-guidelines`. Entries marked *[site]* had that guidance read on 2027-01-01; the rest come from the S2 source (its doc comments and props) and the React Spectrum S2 docs, marked *[source]*.
- **Not exported in 1.9.0** (the package's `exports/index.ts` omits them, and `./private/*` is blocked): `ListBox`, `Toolbar`, `CoachMark`, plus the internals `ClearButton`, `ColorHandle`, `Field`, `Fonts`, `Modal`, `TabsPicker`. Don't import them; use the public component that wraps them, or React Aria Components.
- Import everything from `@react-spectrum/s2`; icons from `@react-spectrum/s2/icons/<Name>`; styles from `@react-spectrum/s2/style` with `{type: 'macro'}`.

### 3.1 Actions

**Button** (`Button.tsx`; also exports `LinkButton`) *[site]*
- For: the actions that move a task forward: submit, post, save, confirm. Not for: navigation (use `LinkButton` or `Link`), task options in a toolbar (use `ActionButton`), decoration.
- Props: `variant` `'primary' | 'secondary' | 'accent' | 'negative' | 'premium' | 'genai'` (default `primary`, dark grey), `fillStyle` `'fill' | 'outline'`, `size` `S–XL`, `staticColor`, RAC `isPending`, `isDisabled`, `onPress`, `type`, `form`. Children: text, optional `Icon` + `Text`.
- A11y: native `<button>`; `isPending` keeps focus, ignores presses and announces progress; icon-only buttons need `aria-label`. Don't customise colours.
- Beacon: composer "Post" (`accent`, the page's one), form submits, "Try again" in error states (`secondary`), "Show more …" pagination (`secondary`), Acknowledge (`primary`). Never `premium`/`genai`.

**LinkButton** (in `Button.tsx`)
- For: navigation that should look like a button ("Create a group" going to a page). Not for: actions.
- Props: `Button`'s style props plus RAC `Link` props (`href`, `target`, `rel`, `routerOptions`). A11y: a real link, so it opens in new tabs and is announced as a link.
- Beacon: empty-state actions that navigate ("Find groups"), the lightbox's Download.

**ButtonGroup** (`ButtonGroup.tsx`)
- For: two or three related `Button`s (dialog footers, form actions); it switches to vertical when they don't fit. Not for: toolbars of icon buttons (`ActionButtonGroup`).
- Props: `orientation`, `align` `'start' | 'end' | 'center'`, `size`, `isDisabled`. A11y: a plain group; order matters (secondary before primary, primary at the end).
- Beacon: every `Dialog` and `IllustratedMessage` action row.

**ActionButton** (`ActionButton.tsx`)
- For: task-based options that shouldn't draw attention (reply, react, attach, close, previous/next). Not for: the main action of a view (`Button`), navigation (it's a button).
- Props: `size` `XS–XL`, `isQuiet`, `staticColor`, RAC `onPress`, `isDisabled`, `isPending`. Slots: `Icon`, `Text`, `Avatar` (sized to one line), `NotificationBadge` (positioned on the corner automatically), `Image`.
- A11y: icon-only needs `aria-label` and a `TooltipTrigger`; press scale and focus ring built in.
- Beacon: comment/reply actions, attach (`AttachButton`), reaction trigger, lightbox controls (`staticColor="white"`). An icon button with an unread count: `ActionButton` + `NotificationBadge` (when it needn't be a link).

**ActionButtonGroup** (`ActionButtonGroup.tsx`)
- For: a set of related `ActionButton`s acting on the same object. Not for: mutually exclusive choices (`ToggleButtonGroup`/`SegmentedControl`).
- Props: `size`, `density` `'compact' | 'regular'`, `isQuiet`, `isJustified`, `staticColor`, `orientation`, `isDisabled`. A11y: renders a React Aria `Toolbar` (role `toolbar`, arrow keys move between buttons); give it `aria-label`.
- Beacon: a post's action row (react, comment, share) if it grows beyond two actions; lightbox top bar.

**ActionMenu** (`ActionMenu.tsx`)
- For: "more actions" overflow on an object. Not for: primary actions, or options that need a label visible.
- Props: `menuSize`, `size`, `isQuiet`, `align`, `direction`, `shouldFlip`, `items`, `disabledKeys`, `onAction`, `shouldCloseOnSelect`, `isOpen`/`onOpenChange`. Children: `MenuItem`s.
- A11y: defaults its button's name to "More actions"; give a specific `aria-label` ("Actions for the post by Maya"). Menu keyboard model from React Aria.
- Beacon: post, comment, group and member menus (already used). Destructive items end with "…" when they open a confirmation.

**CloseButton** (`CloseButton.tsx`)
- For: dismissing a dialog or panel. Props: `size`, `staticColor`, `onPress`, `isDisabled`. A11y: named "Dismiss" by default. Beacon: S2 `Dialog isDismissible` renders it for you; use directly only in custom panels.

**ToggleButton** (`ToggleButton.tsx`)
- For: an on/off option (bold, pin a filter). Not for: settings that apply immediately app-wide (`Switch`).
- Props: `ActionButton`'s style props plus `isEmphasized`, RAC `isSelected`, `defaultSelected`, `onChange`. A11y: `aria-pressed`. Beacon: composer formatting (`composer/Toolbar.tsx`), the quick Like (`ReactionControls`).

**ToggleButtonGroup** (`ToggleButtonGroup.tsx`)
- For: a set of toggles with single or multiple selection. Not for: switching views (`SegmentedControl`) or pages (`Tabs`).
- Props: `ActionButtonGroup` props plus `isEmphasized`, RAC `selectionMode` `'single' | 'multiple'`, `selectedKeys`, `onSelectionChange`, `disallowEmptySelection`. A11y: React Aria toggle group (arrow keys).
- Beacon: candidate for the reaction picker's row and composer block formats (verify the keyboard model against the current picker first, §6).

**ActionBar** (`ActionBar.tsx`) *[site]*
- For: single and bulk actions on selected items in a list, table, tree or card view; it stays until selection clears. Not for: actions without a selection; don't make it draggable.
- Props: `selectedItemCount` (number or `'all'`), `onClearSelection`, `isEmphasized`, `scrollRef`; children `ActionButton`s. Usually passed via a collection's `renderActionBar`.
- A11y: announces the selected count, Escape clears the selection, focus order from the collection into the bar.
- Beacon: admin people and groups tables (Enif, Fomalhaut: suspend, change role, archive, with an `AlertDialog` for destructive bulk actions), moderation queue (Eltanin), members panel bulk remove.

**Toolbar** (`Toolbar.tsx`): not exported in 1.9.0. Use React Aria's `Toolbar` with S2 buttons inside, as `composer/Toolbar.tsx` does, or `ActionButtonGroup`.

**ClearButton** (`ClearButton.tsx`): internal; the "×" inside `SearchField` and `ComboBox`.

### 3.2 Navigation

**Link** (`Link.tsx`)
- For: navigation, inline in text or standalone. Not for: actions (`Button`/`ActionButton`).
- Props: `variant` `'primary' | 'secondary'`, `staticColor`, `isStandalone`, `isQuiet`, RAC `href`, `target`, `rel`, `routerOptions`. A11y: real `<a>`; keep link text meaningful out of context, keywords first. Standalone links set their own font.
- Beacon: author and group names in bylines (`isStandalone isQuiet`), links in posts (Beacon Markdown), "What's new". Metadata links in Geist Mono are a Beacon variant (§6, A11).

**Breadcrumbs** (`Breadcrumbs.tsx`; `Breadcrumb`)
- For: showing where a page sits in a hierarchy and going up it. Not for: a flat app, or step-by-step flows.
- Props: `size` `'M' | 'L'`, `isDisabled`, RAC `onAction`, `items`; `Breadcrumb` takes `href` and `routerOptions`. Overflowing items collapse into a menu.
- A11y: an ordered list whose last item is the current page (`aria-current="page"`). S2 renders no landmark: wrap it in `<nav aria-label="Breadcrumbs">`, with `className={breadcrumbsBox}` (`ui/breadcrumbs.ts`): S2 1.9.0 measures the crumbs with a hidden copy as wide as all of them, which otherwise widens the page (layout rule 5).
- Beacon: not used yet. Use on deep pages: a post page ("Design team › Post"), an announcement report ("Announcements › Title"), admin subpages, group settings.

**SideNav** (`SideNav.tsx`; `SideNavItem`, `SideNavItemContent`, `SideNavItemLink`, `SideNavSection`, `SideNavHeader`) *[site]*
- For: an app's main, hierarchical navigation on wide screens. Labels of one or two words; icons on level one only; at most three levels. Not for: in-page sections (`Tabs`).
- Props: `selectedRoute`, RAC navigation tree props (`items`, `expandedKeys`, `onExpandedChange`); `SideNavItem`: `href`, `textValue`, `hasChildItems`; `SideNavItemLink` holds `Icon`, `Text`, and an `ActionMenu`/`ActionButtonGroup`.
- A11y: a navigation tree of links; the selected route is marked current; items are named by their text (put counts inside the text, as `LabelWithUnread` does).
- Beacon: the main navigation from 1024px (`AppShell.tsx`, used). Admin's pages could be nested items (§6, A8).

**SideNavPanel** (`SideNavPanel.tsx`)
- For: a container for `SideNav` and app chrome that collapses to an icon rail. Props: `isCollapsed`, `defaultCollapsed`, `onCollapsedChange`, labelling props. Beacon: not used; below `lg` the tab bar takes the side nav's place. Optional later, for a nav people can collapse on wide screens.

**Tabs** (`Tabs.tsx`; `TabList`, `Tab`, `TabPanel`) *[site]*
- For: sections of equal importance within one view. Not for: content of different importance, step-by-step flows, or nested levels (use side navigation). Don't truncate tab labels; don't mix icon and text-only tabs.
- Props: `density` `'compact' | 'regular'`, `labelBehavior` `'show' | 'hide'`, RAC `selectedKey`, `onSelectionChange`, `orientation`, `keyboardActivation`; `Tab` takes `id` and RAC `href` (tabs that are links, for routed tabs). Horizontal tabs that don't fit collapse into a picker.
- Don't put `Tabs` inside another `Tabs`' panel: S2 1.9.0's don't nest. The inner `Tabs` builds its collection under the outer's collapse context, so its hidden copy of the tab list (in a `<template>`) becomes the one the outer measures, and the outer never folds (Admin's on Reports, 2027-01-02). Inside Admin's tabs, switch views with `SegmentedControl`.
- A11y: ARIA tabs, arrow keys move, panels labelled by their tab; put `aria-label` on `Tabs`.
- Beacon: group (Posts, About, Members), groups (Mine, Discover), search result types, people (Directory, Org chart), announcement report (Acknowledged, Not yet), reaction list. Admin subpages can be routed tabs (§6, A8).

**SegmentedControl** (`SegmentedControl.tsx`; `SegmentedControlItem`)
- For: switching the view of the same content (chart/list, day/week). Not for: navigation or filtering data sets (`Tabs`, `Picker`).
- Props: `selectedKey`, `defaultSelectedKey`, `onSelectionChange`, `isJustified`, `isDisabled`; items need `id`. A11y: built on React Aria's `ToggleButtonGroup`; needs `aria-label`.
- Beacon: org chart Chart/List (`OrgChart.tsx`, used); Reports' Open/Resolved (`moderation.tsx`, used: the page is an Admin tab panel, where `Tabs` can't nest); a future feed density or chat list filter.

**TabsPicker** (`TabsPicker.tsx`): internal; the picker `Tabs` collapses into.

### 3.3 Containers

**Card** (`Card.tsx`; `CardPreview`, `CollectionCardPreview`, `AssetCard`, `UserCard`, `ProductCard`) *[site]*
- For: a preview of an object the user can select or navigate to ("a taste of the available information"). Not for: full content, or more information than a preview needs; buttons only in a standard card's footer, never in quiet cards.
- Props: `size` `XS–XL` (standalone widths 112/192/240/320/400px, default M), `density`, `variant` `'primary' | 'secondary' | 'tertiary' | 'quiet'`, RAC `href`, `id`, `textValue`. Slots: `CardPreview` + `Image`, `Avatar`, `Text slot="title"`, `Text slot="description"`, `Content`, `Footer` (buttons), `ActionMenu`.
- A11y: standalone with `href` it renders a link and **must not contain interactive elements**; standalone without `href` it's a plain `div`; inside `CardView` it's a grid cell with selection.
- Beacon: link previews, group discovery tiles, saved posts and search results as previews, `UserCard` for people in a card layout. **Not** the post itself (§4.8).

**CardView** (`CardView.tsx`)
- For: a collection of cards with selection and bulk actions. Props: `layout` `'grid' | 'waterfall'`, `size`, `density`, `variant`, `selectionStyle` `'checkbox' | 'highlight'`, `loadingState`, `onLoadMore`, `renderActionBar`, RAC `items`, `selectionMode`, `onAction`, `renderEmptyState`.
- A11y: React Aria `GridList` (arrow keys across the grid); virtualised. Beacon: Groups (Your groups and Discover) and the people directory from 1024px (§2.3), media/files tabs on groups (P1). Give it no fixed height (layout rule 1) or accept its own scroll only in a dedicated panel.

**Accordion** (`Accordion.tsx`; `AccordionItem`, `AccordionItemHeader`, `AccordionItemTitle`, `AccordionItemPanel`)
- For: several collapsible sections. Props: `size`, `density`, `isQuiet`, `allowsMultipleExpanded`, `expandedKeys`, `defaultExpandedKeys`, `onExpandedChange`, `isDisabled`; title `level` (default 3); panel `role` `'group' | 'region'`.
- A11y: headings with buttons, `aria-expanded`. Beacon: settings help, FAQ-like admin pages.

**Disclosure** (`Disclosure.tsx`; `DisclosureTitle`, `DisclosureHeader`, `DisclosurePanel`)
- For: one collapsible section. Props: `size`, `density`, `isQuiet`, RAC `isExpanded`, `defaultExpanded`, `onExpandedChange`; title `level`. Beacon: release notes on What's new (`ReleaseList`, used), "Show details" on audit entries.

**Divider** (`Divider.tsx`)
- For: separating groups of content or actions when space alone isn't enough. Props: `size` `'S' | 'M' | 'L'`, `orientation`, `staticColor`. A11y: a separator (decorative in toolbars). Beacon: composer toolbar groups (used), the "New since you last looked" line (§6, A19).

**Content** (`Content.tsx`: `Heading`, `Header`, `Content`, `Footer`, `Text`, `Keyboard`)
- The slot components S2 containers read: `Heading` (`level`), `Header`, `Content`, `Footer`, `Text` (with `slot="label" | "description" | "title"`), `Keyboard` (shortcut hints). Use them inside `Dialog`, `IllustratedMessage`, `InlineAlert`, `ContextualHelp`, `MenuItem`, `Card`, `ListViewItem`; each parent styles them.

**Provider** (`Provider.tsx`)
- For: the S2 root (theme, locale, router) and nested surface changes. Props: `locale` (default `en-US`), `router`, `colorScheme`, `background` `'base' | 'layer-1' | 'layer-2'`, `elementType`, `styles`.
- Beacon: `AppRoot` sets `locale="en-GB"` and the person's `colorScheme`; `main` is `<Provider background="layer-2" elementType="main">` (used).

**CenterBaseline** (`CenterBaseline.tsx`, exported): vertically centres an icon or inline element on the surrounding text baseline. Use it for an icon beside custom text (a "Pinned" label) instead of hand-tuned margins.

### 3.4 Inputs

**Form** (`Form.tsx`)
- For: grouping fields with shared size, label position and validation. Props: `size`, `isDisabled`, `isEmphasized`, `labelPosition` `'top' | 'side'`, `labelAlign`, `necessityIndicator` `'icon' | 'label'`, RAC `validationBehavior`, `validationErrors`, `onSubmit`.
- A11y: native form; server errors through `validationErrors` appear on the right fields. Beacon: every settings and admin form (used); `focusFirstInvalid` on submit.

**TextField / TextArea** (`TextField.tsx`)
- For: short text / multi-line text. Props: `size`, `prefix`, `label`, `description`, `errorMessage`, `isRequired`, `necessityIndicator`, `contextualHelp`, `labelPosition`, RAC `validate`, `value`, `onChange`, `type`, `inputMode`, `autoComplete`, `maxLength`. A11y: label, description and error wired to the input.
- Beacon: profile fields, group name and description, invite email, alt text. Never a placeholder as the label.

**SearchField** (`SearchField.tsx`)
- For: searching. Props: `size`, `label`/`aria-label`, `description`, RAC `onSubmit`, `onClear`, `value`, `onChange`. A11y: `type="search"`, Escape clears. Beacon: header search (inside a `search` landmark), directory filter, "Find people" (used).

**NumberField** (`NumberField.tsx`)
- For: numbers with formatting and steppers. Props: `hideStepper`, `size`, `prefix`, RAC `minValue`, `maxValue`, `step`, `formatOptions`. Beacon: admin limits (required groups, retention days).

**Picker** (`Picker.tsx`; `PickerItem`, `PickerSection`)
- For: choosing from a short list (about 6 to 15) without typing. Fewer than 6: `RadioGroup`. Long or searchable: `ComboBox` *[site]*.
- Props: `size`, `isQuiet`, `direction`, `align`, `menuWidth`, `loadingState`, `renderValue`, `onLoadMore`, RAC `selectionMode` (single or multiple), `selectedKey(s)`, `items`, `placeholder` ("Select a role…").
- A11y: a button opening a listbox popover, with typeahead. Beacon: the composer's group choice, invite role, poll closing choice, audit action filter (used).

**ComboBox** (`ComboBox.tsx`; `ComboBoxItem`, `ComboBoxSection`) *[site]*
- For: a long list people search or filter, with autocomplete. Not for: short lists (`Picker`, `RadioGroup`).
- Props: `size`, `prefix`, `direction`, `align`, `menuWidth`, `loadingState` (`'loading'`, `'loadingMore'`, `'filtering'`: S2 shows and announces progress), RAC `items`, `inputValue`, `onInputChange`, `selectedKey`, `onSelectionChange`, `allowsCustomValue`, `menuTrigger` `'input' | 'focus' | 'manual'`, `onLoadMore`. Items take `Avatar`, `Icon`, `Text slot="label"`/`"description"`.
- A11y: ARIA combobox with virtual focus. Beacon: time zone (used), audit person filter (used), picking a manager in admin. **Not** for choosing several people: clearing a `ComboBox` after each pick reopens an empty "No results" list that hides the rest of a dialog from screen readers (S2 1.9.0); use Beacon's `PeoplePicker` (§4.6).

**Checkbox / CheckboxGroup** (`Checkbox.tsx`, `CheckboxGroup.tsx`)
- For: independent on/off options; multiple selection from a list. Props: `size`, `isEmphasized`, RAC `isSelected`, `isIndeterminate`, `value`; group `orientation`, `label`, `description`, `errorMessage`, `isRequired`. Beacon: multi-answer polls (used), notification settings lists, terms.

**RadioGroup / Radio** (`RadioGroup.tsx`)
- For: one choice from 2 to 5 visible options. Props: `size`, `orientation`, `isEmphasized`, label and help props; `Radio` takes `description`. Beacon: single-answer polls, group privacy and who can post, theme choice (all used).

**Switch** (`Switch.tsx`)
- For: a setting that takes effect immediately. Props: `size`, `isEmphasized`, RAC `isSelected`, `onChange`, `description`. Beacon: "Allow multiple answers" on polls and "Ask everyone to acknowledge" on announcements (used), notification settings. Label says what's on ("Email me about mentions"), not "Enable…".

**TagGroup / Tag** (`TagGroup.tsx`)
- For: a set of removable or selectable keywords or people. Props: `size`, `isEmphasized`, `maxRows` (with a show-all button), `groupActionLabel`, `onGroupAction`, `renderEmptyState`, `isInvalid`, `errorMessage`, RAC `onRemove`, `selectionMode`; tags take `Avatar` and `Icon`. A11y: grid with Delete/Backspace to remove.
- Beacon: the people chosen in `PeoplePicker` (New chat, Add members; used), hashtags on a post, directory filters (Canopus: department, location).

**SelectBoxGroup / SelectBox** (`SelectBoxGroup.tsx`)
- For: a few rich, card-like choices (icon, title, description). Props: `selectionMode` `'single' | 'multiple'`, `orientation`, `isDisabled`, RAC `selectedKeys`. Beacon: "What do you want to post?" (post, poll, announcement), setup wizard choices.

**DropZone** (`DropZone.tsx`)
- For: a visible area to drop files or objects into. Not for: hidden drop handling on a bigger surface. Props: `isFilled`, `replaceMessage` (default "Drop file to replace"), `size` `'S' | 'M' | 'L'`, RAC `onDrop`, `getDropOperation`; child usually an `IllustratedMessage` with a `FileTrigger` button.
- A11y: a React Aria drop target: keyboard and screen-reader users can paste instead of dragging, and drops are announced. Beacon: profile photo (Canopus), group cover, admin CSV import. Composer-wide drops: React Aria `useDrop` (§6, A16).

**Date and time: DateField, DatePicker, DateRangePicker, TimeField, Calendar, RangeCalendar** (six files)
- For: entering dates and times with locale-aware segments, or picking from a calendar. Props: `size`; pickers `maxVisibleMonths`, `firstDayOfWeek`, `isDateUnavailable`, `pageBehavior`; calendars `visibleMonths`, `errorMessage`; RAC `granularity`, `hourCycle`, `minValue`, `maxValue`, `placeholderValue`.
- A11y: each segment is a spinbutton; calendar grid with arrow keys. Beacon: poll closing date (`DatePicker`, used), audit range (`DateRangePicker`, used), scheduled announcements (`DatePicker` with `granularity="minute"`).

**Slider / RangeSlider / SliderInput** (three files)
- For: choosing a value or range along a track when the exact number matters less. Props: `size`, `isEmphasized`, `trackStyle` `'thin' | 'thick'`, `thumbStyle` `'default' | 'precise'`, `fillOffset`; `SliderInput` child adds a text field; range adds `startName`/`endName`. Beacon: image crop zoom (Canopus photo), none today.

**Colour: ColorArea, ColorField, ColorSlider, ColorSwatch, ColorSwatchPicker, ColorWheel** (six files)
- For: choosing or showing colours. Props: `ColorSwatch` `size`, `rounding`; `ColorSwatchPicker` `density`, `size`, `rounding`; `ColorField` `size`, `prefix`; `ColorWheel` `size` (default 192). Beacon: only for org branding (F74: per-org accent) in admin; pick from a `ColorSwatchPicker` of tested swatches rather than free colour.

**ColorHandle** (`ColorHandle.tsx`) and **Field** (`Field.tsx`: field label, group, help text): internal building blocks of the inputs above.

### 3.5 Status

**Avatar** (`Avatar.tsx`) *[site]*
- For: a thumbnail of a person or organisation. Spectrum: a generic (gradient) avatar when no image is set; initials only for Latin-script names; a guest avatar for people without an account.
- Props: `src`, `alt` (default `''`), `size` `16 | 20 | 24 | 28 | 32 | 36 | 40 | 44 | 48 | 56 | 64 | 80 | 96 | 112` or any number or `'<n>lh'` (default 24), `isOverBackground`. **No initials fallback and no error fallback** in 1.9.0 *[source]*.
- A11y: renders S2 `Image`; `alt=""` is decorative (right when the name is next to it); give `alt` the name when it stands alone.
- Beacon: every place `Initials` appears today once photos exist (§4.6).

**AvatarGroup** (`AvatarGroup.tsx`)
- For: a few related people shown together. Props: `label` (visible, e.g. "+12"), `size` `16–40`, labelling props. A11y: role `group`; label it ("Seen by Maya, Ben and 12 others").
- Beacon: "Seen by" and reactors on a post, group members preview on a group header, chat participants.

**Badge** (`Badge.tsx`) *[site]*
- For: a small piece of colour-categorised metadata, with a text label. One per item. Avoid blue (confused with accent buttons) and yellow (deals only).
- Props: `size` `S–XL` (default S), `variant` semantic or categorical hue (default `neutral`), `fillStyle` `'bold' | 'subtle' | 'outline'`, `overflowMode` `'wrap' | 'truncate'`. Icon-only badges need a tooltip.
- Beacon: "Admin"/"Owner" role, "You" on your own profile, "This device" (used), release labels (used), "Announcement" kind on the banner (§6, A17).

**NotificationBadge** (`NotificationBadge.tsx`)
- For: an unread count or a dot on a control. Props: `value` (positive integer; `null`/absent = dot; above 99 shows "99+"), `size` `S–XL`. A11y: role `img` with a label only when it's a dot; Beacon hides it and puts the count in the control's name instead (`ui/unread.tsx`).
- Beacon: nav, tab bar and bell unread counts (used), chat list rows.

**StatusLight** (`StatusLight.tsx`) *[site]*
- For: the status of an object, always with a text label. Not for: categories or labels; never recolour the label text.
- Props: `variant` (semantic or categorical hue, default `neutral`), `size`, `role="status"` when it changes live. Beacon: announcement Active/Ended (used), member Suspended, invite Pending/Expired, presence text in chat lists ("Online").

**Meter** (`Meter.tsx`)
- For: a quantity within a known range set by user actions or limits (not system progress). Props: `variant` `'informative' | 'positive' | 'notice' | 'negative'`, `size`, `staticColor`, `labelPosition`, `label`, RAC `value`, `minValue`, `maxValue`, `valueLabel`, `formatOptions`. Beacon: acknowledgement progress (used), storage use.

**ProgressBar** (`ProgressBar.tsx`)
- For: system operations with progress: uploads, imports. Props: `size`, `isIndeterminate`, `staticColor`, `labelPosition`, `label`, RAC `value`, `valueLabel`. A11y: `progressbar` role, value announced. Beacon: sample data (used), attachment uploads ("Uploading… 40%").

**ProgressCircle** (`ProgressCircle.tsx`)
- For: short or unknown waits inside a component or region. Not for: whole pages whose layout is known (`Skeleton`). Props: `size` `'S' | 'M' | 'L'`, `staticColor`, `isIndeterminate`, RAC `value`; needs `aria-label`. Beacon: "Loading more posts", comment threads (used).

**Skeleton** (`Skeleton.tsx`; `useIsSkeleton`)
- For: placeholders in the shape of content while it loads. Props: `isLoading`; children are real S2 components (`Text`, `Image`, `Card`, `Avatar`…) that render as shimmering shapes and become inert.
- A11y: placeholders are inert; announce loading separately (a `role="status"` line, as `FeedSkeleton` does). Beacon: feed (used), link previews (used), group, post and profile pages (`ui/PageSkeletons.tsx`: the routes' `pendingComponent` and the pages' own loading state; §6, A5).

**SkeletonCollection** (`SkeletonCollection.tsx`)
- For: placeholder cards inside a `CardView` (in 1.9.0 only `CardView` renders it; `ListView`, `TableView` and `TreeView` show progress through `loadingState` instead) *[source]*. Props: `children` (a function returning one placeholder item, cached per node). Beacon: a "Discover groups" card grid while its first page loads.

### 3.6 Feedback

**InlineAlert** (`InlineAlert.tsx`)
- For: a non-modal message tied to a view or form: several field errors, a section that failed, an explanation. Not for: transient confirmations (`Toast`).
- Props: `variant` `'informative' | 'positive' | 'notice' | 'negative' | 'neutral'` (default neutral), `fillStyle` `'border' | 'subtleFill' | 'boldFill'` (default border), `autoFocus`; children `Heading` + `Content`.
- A11y: role `alert`; `autoFocus` when it appears after a submit. Beacon: load errors, "No reporting lines yet" (used), form failures in dialogs (used).

**Toast** (`Toast.tsx`: `ToastContainer`, `ToastQueue`) *[site]*
- For: confirmations, simple notifications and low-priority alerts. Not for: anything critical or needing a response (`AlertDialog`); several at once; a "Dismiss" action.
- API: `ToastQueue.neutral | positive | negative | info(message, {actionLabel, onAction, shouldCloseOnAction, timeout, onClose})`, returns a close function. **A timeout is clamped to at least 5000ms, and a toast with an action never times out** *[source]*. `ToastContainer placement` `'top' | 'top end' | 'bottom' | 'bottom end'` (default bottom). At most one action.
- A11y: a React Aria toast region (a landmark; new toasts are announced). Beacon: `lib/toast.ts` wraps the queue (used); errors stay until dismissed. `toast(variant, message, {actionLabel, onAction, shouldCloseOnAction})` adds the action (closing on press unless `shouldCloseOnAction: false`); `tryAgain(error, retry)` gives failed actions "Try again" unless the server refused (4xx) (§6, A4).

**IllustratedMessage** (`IllustratedMessage.tsx`) *[site]*
- For: empty states, errors, confirmations and onboarding moments that communicate a state and offer a next step. Not for: promotion or upsells; hands-on tasks like uploading (`DropZone`).
- Props: `size` `'S' | 'M' | 'L'`, `orientation` `'vertical' | 'horizontal'`; children: optional illustration, `Heading`, `Content`, `ButtonGroup` (buttons, not links, for next steps).
- Beacon: every empty list and failed page (used, without illustrations, §2.5).

**CoachMark** (`CoachMark.tsx`): not exported in 1.9.0. For onboarding tips, wait for S2 or use a `Popover` with a `ContextualHelp`-style heading; keep tours under 10 steps.

### 3.7 Data display

**ListView** (`ListView.tsx`; `ListViewItem`) *[site]*
- For: flat collections of items at one level, with navigation, selection or actions. Nested data: `TreeView`. Many columns: `TableView`.
- Props: `isQuiet`, `selectionStyle` `'checkbox' | 'highlight'`, `overflowMode` `'truncate' | 'wrap'`, `loadingState`, `onLoadMore`, `renderActionBar`, `hideLinkOutIcon`, RAC `items`, `selectionMode`, `onAction`, `renderEmptyState`; items: `href`, `textValue`, `hasChildItems`; slots `Text`, `Text slot="description"`, `Icon`, `Image`, `ActionMenu`, `ActionButtonGroup`.
- A11y: React Aria `GridList`; arrow keys between rows, Tab into row actions; virtualised with estimated row heights.
- Beacon: directory, groups, notifications (used), chat conversation list (Atria's blocks), the matches in `PeoplePicker` (used), search results (§6, A24).

**TableView** (`TableView.tsx`; `TableHeader`, `TableBody`, `Row`, `Column`, `Cell`, `EditableCell`, `TableFooter`)
- For: scanning, sorting and acting on many items with several attributes. Props: `isQuiet`, `density`, `overflowMode`, `onAction`, `onResize*`, `loadingState`, `onLoadMore`, `renderActionBar`, `selectionStyle`, RAC `sortDescriptor`, `onSortChange`, `selectionMode`; `Column`: `isRowHeader`, `allowsSorting`, `allowsResizing`, `showDivider`, `align`, `menuItems`, widths; `Cell isSticky`; `EditableCell` with `renderEditing`, `onSubmit`, `isSaving`.
- A11y: ARIA grid with row headers; announced sorting. Beacon: audit log and pending invites (used), admin people and groups, moderation queue. Right-align numeric columns. Weight the columns: `defaultWidth` fractions on long ones, `maxWidth` on short ones (§2.3). No `maxHeight` (§6, A9); without rows, `tableHeight` (`ui/table.ts`) so the `renderEmptyState` message shows.

**TreeView** (`TreeView.tsx`; `TreeViewItem`, `TreeViewItemContent`, `TreeViewLoadMoreItem`) *[site]*
- For: navigating nested hierarchies (folders, categories); chevrons at every level; "Show more" or a spinner for large levels. Not for: flat lists.
- Props: `selectionStyle`, `onAction`, `renderActionBar`, RAC `items`, `expandedKeys`, `onExpandedChange`, `selectionMode`; items `hasChildItems`, `href`, `textValue`; `TreeViewLoadMoreItem` `onLoadMore`, `loadingState`. Rows are a **fixed 40px (50px touch)**, virtualised; content slots `Text`, `Icon`, `ActionMenu`, `ActionButtonGroup` (no `Avatar` slot) *[source]*.
- Beacon: not a fit for the org chart (§6, A15); use for topic or folder hierarchies if they come.

**LabeledValue** (`LabeledValue.tsx`)
- For: read-only values with a label, formatted for the locale (numbers, dates, lists, strings or elements). Props: `label`, `value`, `formatOptions`, `size`, `labelPosition`, `contextualHelp`. Beacon: profile details and group About (used). Use it for every read-only "label: value" pair.

**Image** (`Image.tsx`) and **ImageCoordinator** (`ImageCoordinator.tsx`)
- For: images with a loading shimmer, an error fallback and coordinated reveal. Props: `src` (string or `ImageSource[]` with `srcSet`, `sizes`, `media`, `type`, `colorScheme`), `alt`, `width`, `height`, `loading`, `decoding`, `fetchPriority`, `crossOrigin`, `referrerPolicy`, `renderError`, `group`; `ImageCoordinator` `timeout` (default 5000ms), `group`.
- A11y: `alt` is required in spirit: `''` when decorative. Beacon: attachment images, link preview images, group covers (§6, A6).

**Icon** (`Icon.tsx`: `createIcon`, `createIllustration`, `IconContext`, `IllustrationContext`)
- Props: `aria-label` or `aria-hidden`, `styles` via `iconStyle`; illustrations `size` `'S' | 'M' | 'L'`. See §2.4.

**DragPreview** (`DragPreview.tsx`)
- For: the preview shown while dragging collection items. Props: `items`, `overflowMode`. Beacon: reordering poll options or pinned posts, if drag and drop comes (`useDragAndDrop`).

### 3.8 Overlays

**Dialog** (`Dialog.tsx`)
- For: a focused task or information that interrupts: create a group, add members, edit profile. Props: `size` `S–XL`, `isDismissible` (adds the close button), `isKeyboardDismissDisabled`; slots `Heading slot="title"`, `Header`, `Content`, `Footer`, `ButtonGroup`, hero `Image`.
- A11y: modal dialog, focus trapped and restored, Escape closes, labelled by its heading. Beacon: used widely (create group, add members, voters, describe image).

**AlertDialog** (`AlertDialog.tsx`) *[site]*
- For: important information the user must acknowledge before continuing; confirmations of destructive actions. Not for: low-priority notices or excessive confirmations; never one alert dialog from another.
- Props: `variant` `'confirmation' | 'information' | 'destructive' | 'error' | 'warning'`, `title`, `primaryActionLabel`, `secondaryActionLabel`, `cancelLabel`, `isPrimaryActionDisabled`, `onPrimaryAction`, `onSecondaryAction`, `onCancel`, `autoFocusButton`, `size`.
- A11y: `alertdialog`; with no `autoFocusButton` focus goes to the dialog itself, so screen readers read the title and message first. Beacon: delete post, leave group, revoke invite, end announcement (used).

**CustomDialog** (`CustomDialog.tsx`)
- For: a modal with a layout S2's `Dialog` slots don't fit. Props: `size` `'S' | 'M' | 'L' | 'fullscreen' | 'fullscreenTakeover'`, `isDismissible`, `isKeyboardDismissDisabled`, `padding` `'default' | 'none'`. Beacon: the media lightbox (`fullscreenTakeover`, `padding="none"`) is a candidate (§6, A14).

**FullscreenDialog** (`FullscreenDialog.tsx`)
- For: takeover workflows: complex, multi-section tasks. Props: `variant` `'fullscreen' | 'fullscreenTakeover'`, `isKeyboardDismissDisabled`; the same slots as `Dialog`. Beacon: the setup wizard, writing a long announcement on a phone.

**DialogTrigger** (`DialogTrigger.tsx`) and **DialogContainer** (`DialogContainer.tsx`)
- `DialogTrigger` links a trigger to a `Dialog` or `Popover` (RAC `isOpen`, `onOpenChange`). `DialogContainer` shows a dialog with no trigger or whose trigger unmounts (menu item actions); `onDismiss`. Beacon: menu → confirmation flows use `DialogContainer` (used).

**Popover** (`Popover.tsx`)
- For: non-modal or light-dismiss content anchored to a trigger. Props: `hideArrow`, `size` `'S' | 'M' | 'L'`, `padding`, `placement`, `isNonModal`, `triggerRef`, `offset`, `shouldFlip`, `styles`. A11y: a dialog in a popover, focus managed. Beacon: link insertion in the composer (used), the reaction picker's container (§6, A13).

**ContextualHelp** (`ContextualHelp.tsx`; `ContextualHelpPopover`) *[site]*
- For: extra explanation of a view, a setting, or why something is disabled. Not for: a few words (tooltip) or essential information (help text).
- Props: `variant` `'help' | 'info'`, `placement` (default `'bottom start'`), `size` `'XS' | 'S'`, `isOpen`/`onOpenChange`; children `Heading`, `Content`, `Footer` (a link to more help). Most fields take it through their `contextualHelp` prop.
- A11y: a quiet icon-only button named "Help"/"Information", opening a popover dialog. Beacon: "Who can post", group privacy, "Ask everyone to acknowledge", audit retention, admin roles (§6, A26).

**Tooltip / TooltipTrigger** (`Tooltip.tsx`)
- For: a short label or hint for a focusable element (icon-only buttons, truncated text, absolute times). Not for: essential information or interactive content. Props: trigger `placement` (default `top`), RAC `delay`, `trigger`, `shouldFlip`, `isDisabled`.
- A11y: shown on hover and keyboard focus; describes the trigger. Beacon: icon-only buttons, relative times (used). Text in Geist Mono (global rule).

**Menu** (`Menu.tsx`; `MenuTrigger`, `MenuItem`, `MenuSection`, `SubmenuTrigger`, `UnavailableMenuItemTrigger`)
- For: lists of actions or options from a trigger. Props: `MenuTrigger` `align`, `direction`, `shouldFlip`, RAC `trigger` (`'press' | 'longPress'`); `Menu` `size`, `items`, `selectionMode`, `onAction`, `loadingState`, `onLoadMore`, `isVirtualized`, `hideLinkOutIcon`; `MenuItem` `href`, `textValue`, slots `Icon`, `Text slot="label"`/`"description"`, `Keyboard`, `Image`; `UnavailableMenuItemTrigger` `isUnavailable` with a contextual-help popover.
- A11y: ARIA menu, typeahead, submenus with arrow keys. Beacon: the account menu (used), post and member menus, "why can't I?" items through `UnavailableMenuItemTrigger`.

**ListBox** (`ListBox.tsx`): not exported in 1.9.0. For an inline list of options use `ListView`; for choosing one, `Picker`/`ComboBox`.

**Modal** (`Modal.tsx`): internal; the overlay under `Dialog`, `AlertDialog`, `CustomDialog`, `FullscreenDialog`.

### 3.9 Infrastructure

**Fonts** (`Fonts.tsx`): internal; loads Adobe Clean from Typekit. **Stubbed out in Beacon** (`src/vendor/s2-fonts-stub.ts`); the build fails if `typekit` appears. Never remove the stub.

Also exported and useful: `pressScale` (the press-in effect for custom controls), `FileTrigger` (file picker behind any button: `AttachButton`), `Autocomplete` (React Aria's, for search-over-a-list), `useListData`, `useTreeData`, `useAsyncList`, `useDragAndDrop`, `useLocale`.

**Style macro traps** (found by the visual QA of 2027-01-01; each one shipped a bug):
- **`font` sets more than the font** (the colour too): see the pitfall in §2.2; `apps/web/src/ui/styleOrder.test.ts` fails on any new case.
- **Variant values match as strings.** `style<{level: 1 | 2 | 3}>({font: {level: {1: …, 2: …}}})` never matches the number `1`, so no class applies (post headings fell back to the browser's 13px h5). Name the variants (`size: 'xl' | 'lg' | 'md'`) and map numbers to names.
- **Boolean conditions start with `is`.** A custom boolean condition named `ordered` isn't treated as one; `isOrdered` is, and the style becomes a function.
- **`display: 'flex'` on an `li` drops its bullet or number.** Keep `display: 'list-item'` and put a flex column inside it.

---

## 4. Patterns Beacon needs

Each pattern names the S2 pieces and the rules. Native screens follow the same structure with `packages/ui-native`.

### 4.1 Forms and validation
- **Structure:** S2 `Form` (shared `size`, `labelPosition="top"`, `necessityIndicator`) around `TextField`, `TextArea`, `Picker`, `ComboBox`, `RadioGroup`, `CheckboxGroup`, `Switch`, `DatePicker`; a `ButtonGroup` at the end with the accent submit last. A form page is one 560px column, start-aligned (`PageLayout width="form"`, §2.3).
- **Labels** always visible, sentence case, no colon. Mark the minority: "(optional)" when most fields are required, or the required indicator when most are optional *[site, combo box guidance]*.
- **Help text** (`description`) says what's expected; it shares its requirements with the error text. **Error text** (`errorMessage`, `validate`) is a hint in one or two short sentences ending with a full stop: "Enter a name of 80 characters or fewer." No exclamation marks.
- **When to validate:** on submit, then live on fields already shown as invalid. Server errors map to fields through `Form validationErrors`; anything not field-specific goes in an `InlineAlert variant="negative" autoFocus` above the fields. After a failed submit, focus the first invalid field (`app/focusFirstInvalid.ts`).
- **Submitting:** `Button isPending` on the submit; don't disable the form. Success: a positive toast ("Profile saved") or navigation, not both.
- **Don't:** placeholders as instructions, clear/reset buttons, disabling submit to signal errors (say what's wrong instead).

### 4.2 Empty, loading and error states
| State | Use | Rules |
|---|---|---|
| First load of a page with known layout (feed, profile, group, post) | `Skeleton isLoading` around the real components; `SkeletonCollection` inside `CardView`; `loadingState="loading"` on `ListView`/`TableView` | Announce "Loading …" once in a `role="status"` line; placeholders are inert |
| Short or unknown wait in a region ("more posts", a thread, a dialog list) | `ProgressCircle isIndeterminate` with `aria-label` | Centre it where the content will appear; stop after a timeout and show an error |
| Operation with progress (upload, import) | `ProgressBar` with `label` and value | "Uploading… 40%"; cancel next to it |
| Nothing there yet | `IllustratedMessage`: `Heading` + `Content` + one `Button`/`LinkButton` | Say why it's empty and the one next step ("No posts yet" → "Write the first post") |
| No results | `IllustratedMessage` via the collection's `renderEmptyState` | Repeat the query; suggest what to change ("Check the spelling…") |
| Section or page failed | `IllustratedMessage` (whole area) or `InlineAlert variant="negative"` (part of a page) with "Try again" | What failed, in plain words ("Posts couldn't be loaded"), then `errorMessage(error)`, then retry |
| Background action failed | `Toast` negative with one action | "The post wasn't pinned" + action "Try again"; stays until dismissed |
| Action succeeded | `Toast` positive, short phrase, no full stop | "Post deleted"; add "Undo" as the action when reversible |

### 4.3 Confirmation dialogs
- Use `AlertDialog` (through `DialogContainer` when opened from a menu) only for destructive or hard-to-undo actions: delete, leave, revoke, end, remove, discard. Prefer undo for reversible ones.
- `variant="destructive"` for deletions (red primary), `"confirmation"` for neutral commitments ("Send this version?"), `"warning"` when proceeding has a risk, `"error"` for blocking failures, `"information"` for acknowledgements.
- Title: a question with the object ("Leave Design team?"). Body: the consequence and whether it can be undone ("You'll stop seeing its posts. You can ask to rejoin."). Primary label: the verb from the title ("Leave"). Cancel: "Cancel" or the safe alternative ("Keep", "Stay").
- Never chain alert dialogs; never confirm low-consequence actions.

### 4.4 Lists and pagination
- **Flat lists of objects** (people, groups, notifications, conversations, search results): `ListView` with `href` items, `Text` + `Text slot="description"`, `renderEmptyState`, `loadingState`. From 1024px, groups and people are a `CardView` grid instead (§2.3). **Tabular data with several attributes** (admin): `TableView`. **Hierarchies:** `TreeView`, or a documented gap (the org chart).
- **Pagination:** no fixed height and no `onLoadMore` (layout rule 1); a secondary "Show more …" `Button` under the list (`lib/useShowMore.ts`, `useListShowMore.ts`) that keeps focus sensibly and shows `isPending`. Failed pages get an `InlineAlert` with "Try again" in place of the button.
- **Selection and bulk actions:** `selectionMode="multiple"`, `selectionStyle="checkbox"`, and `renderActionBar` (§4.9).
- **Feeds of posts** are a different pattern (§4.8).

### 4.5 Navigation
- **App level:** `SideNav` in the side column from 1024px (icons on first-level items, one-word labels, unread counts inside the link text); below 1024px Beacon's `TabBar` (documented gap, §6 A22). Header: brand, `SearchField` (max 480px), then the bell and the account menu at the far end; skip link first.
- **Within a page:** `Tabs` for sections of equal importance (group Posts/About/Members; people Directory/Org chart). Keep labels short; never truncate; icons on all tabs or none. Tabs whose content has its own URL use `Tab href` (routed tabs) so the back button and links work.
- **Where am I:** `Breadcrumbs` on pages below a section root (post, announcement report, admin subpages, group settings). The page heading still names the page. Not where the section's list sits beside the page: from 1280px a conversation has none, as the chat list's "Chat" heading beside it is the way back up.
- **View switches:** `SegmentedControl` (chart/list). **Filters:** `Picker`, `ComboBox`, `TagGroup`, `SearchField`, not tabs.
- After navigation, focus goes to the page's `PageHeading` (done in `AppRoot`).

### 4.6 Person display
- **Photo:** S2 `Avatar src={photoUrl} alt=""` when the name is shown next to it; `alt={name}` when it stands alone. Sizes from Avatar's list: 24 (dense rows, comments), 32 (post headers, list rows), 40–48 (member lists), 80–96 (profile header).
- **No photo (fallback):** Beacon's coloured initials (`app/Initials.tsx`, Menkar), a documented gap: S2's `Avatar` has no initials or error fallback in 1.9.0. Follow Spectrum's avatar guidance *[site]*: initials only for names in Latin script; otherwise a generic avatar (neutral circle with the S2 `User` icon). One or two characters, from the first and last names.
- **One component:** `PersonAvatar({name, id, photo, size})` in `apps/web/src/ui/` (Canopus) draws the photo (`thumb` at M, `large` at L) over the initials, which show while it loads and in its place if it fails, so no screen chooses by itself; `ui/personAvatarOnly.test.ts` fails if anything else imports `Initials`. S2's `Avatar` doesn't follow the touch scale, so `PersonAvatar` gives it the scaled size to match the initials. The native kit has its own (`packages/ui-native`).
- **Inside S2 components**, use their avatar slots: `ActionButton` (sized to one line), `TagGroup` tags, `ComboBox`/`Picker` items, `UserCard`. The account menu trigger stays a 32px button (§6 A23) with the avatar inside.
- **Groups of people:** `AvatarGroup` with a `label` ("+12") and an accessible name listing the first names ("Seen by Maya, Ben and 12 others"); the full list opens in a `Dialog`. Count "+N" from everyone the group stands for, not only the people listed (the kit's `total`). The web's is `ui/PersonAvatarGroup` (a documented gap, decorative): S2's `AvatarGroup` of `PersonAvatar`s, photos or initials alike, with Beacon's "+N" under it. A group conversation shows its first three other members this way, in the chat list and the thread's header, on web and mobile (`ConversationAvatar`); one-to-ones show the one person. In the chat list, the leading slot is as wide as three avatars at size 20 (50px) in every row, with the one-person avatar centred in it, so names line up.
- **Names** are `Link isStandalone isQuiet` to the profile; job and department in Geist Mono meta text.
- **Picking people:** one shared `PeoplePicker` (`apps/web/src/ui/PeoplePicker.tsx`, a documented gap: S2 has no people picker) for every "choose several people" task (New chat, a group's Add people). It composes S2 `SearchField`, a `ListView` of matches (name, and job title and department as the description) and a `TagGroup` of the people chosen; each caller passes its own search endpoint, the people to leave out, a limit and help text. Screen readers hear how many people a search found and who was added or removed (`ui/announce.ts`). Don't build another; when `PersonAvatar` lands, its rows and tags take it.

### 4.7 Notifications and badges
- **Unread counts:** `NotificationBadge` (numbers; "99+" from 100; a dot for "something new" with no count), placed by the control; the control's accessible name carries the count ("Chat, 3 unread"), the badge itself is hidden (`ui/unread.tsx`).
- **Status of an object:** `StatusLight` with a label ("Active", "Ended", "Suspended"). **Category or role:** `Badge` with a label ("Admin", "Announcement"), one per item, neutral or a categorical hue, not blue or yellow.
- **The notifications list:** `ListView` with `href` items, the actor's avatar, a title line and the relative time in meta text; unread rows bold or marked with a dot plus hidden text, never colour alone (`ui/NotificationList.tsx`).
- **Transient news:** `Toast` (one at a time, one action). **System-wide state** (offline, reconnecting): an alert banner, not a toast; Beacon has none yet (custom gap when needed, built from `InlineAlert` styling).

### 4.8 Feeds of posts
- **Not S2 `Card`.** Spectrum's card is a preview ("don't overload cards"); a standalone S2 Card is 112–400px wide, and a linked card must not contain interactive elements. A post is full content with reactions, comments and an inline editor.
- **So:** Beacon's `PostCard` is a documented gap: an `article` in a WAI-ARIA `feed` (`aria-posinset`/`aria-setsize`, Page Up/Down handled in `Feed.tsx`) styled with S2 tokens: 16px padding, `lg` radius, one separation method, `layer-2`.
- **Inside it, S2 everything:** `Link` for names, `ActionMenu` for post actions, `AlertDialog` for delete, `ActionButton`/`ToggleButton` for reactions, `Tooltip` on times, `Image` for attachments, S2 `Card href` for link previews, `Skeleton` while loading, `IllustratedMessage` when empty.
- **Cards are right for previews of posts** elsewhere: saved posts, search results, "pinned" summaries.

### 4.9 Bulk actions
- Collections that support selection (`ListView`, `TableView`, `TreeView`, `CardView`) take `renderActionBar={keys => <ActionBar …>}`; S2 places the bar over the collection, announces the count and clears on Escape.
- Actions are `ActionButton`s with icon and label ("Remove", "Change role"); destructive ones confirm with an `AlertDialog` that states the count ("Remove 4 people from Design team?").
- Don't offer bulk actions without a real selection model; don't make the bar draggable *[site]*. Admin consoles (Enif, Fomalhaut, Eltanin) use this from the start.

### 4.10 Uploads
- **Pick files:** `FileTrigger` around an `ActionButton` ("Attach", with a tooltip) (`AttachButton`, used).
- **Dedicated drop areas** (profile photo, group cover, CSV import): S2 `DropZone` containing an `IllustratedMessage` ("Drag and drop your photo") and a `FileTrigger` button; `isFilled` once a file is in; `replaceMessage` for replacing.
- **Dropping onto a larger surface** (the composer): React Aria `useDrop` so keyboard and screen-reader users get the paste path and announcements; outline the surface with `focus-ring` while dragging.
- **Progress and failure:** `ProgressBar` per file with "Uploading… 40%", a Cancel `ActionButton`, and on failure an inline message plus "Try again" (`ActionButton isQuiet size="S"`).
- Images need a description: prompt with a `Dialog` holding a `TextArea` ("Describe this image").

### 4.11 Help
- **Tooltip** for a few words on a focusable element (icon-only buttons, absolute time on relative times).
- **Help text** (`description`) for what every user needs to fill in a field.
- **ContextualHelp** (via a field's `contextualHelp` prop, or beside a heading) for explanations people may want but don't need: what "Who can post" means, why acknowledgement is required, who can see the audit log. `variant="info"` for information, `"help"` for guidance; `Heading`, one or two sentences of `Content`, an optional `Footer` link to more help.
- **Unavailable actions:** `UnavailableMenuItemTrigger` in menus to explain why an item can't be used, instead of hiding or silently disabling it.
- Never put essential information only in a tooltip or contextual help.

---

## 5. "S2 first" decision rules

### 5.1 The ladder

Go down only when the rung above can't do the job. Write down why (§5.2).

1. **An S2 component as it is.** Search §3 by job, not by name (a "user circle" is `Avatar`; "more options" is `ActionMenu`; "which view" is `SegmentedControl`). Check its props and slots in the source: S2 components take children through slots (`Text slot="description"`, `Avatar`, `NotificationBadge`, `ActionMenu`) that cover most "I need a variant" cases.
2. **Compose S2 components.** A new Beacon block made of S2 parts: `PersonAvatar` (Avatar or initials), an empty state (`IllustratedMessage` + `ButtonGroup`), a post header (`Avatar` + `Link`s + meta + `ActionMenu`). Composition keeps S2's accessibility and theming intact. Style the layout around them with the macro (`styles` on S2 components takes layout properties only).
3. **React Aria Components styled with the S2 style macro.** When S2 has no component for the interaction, or an S2 component can't be made to fit: build on RAC (`Link`, `Button`, `Toolbar`, `GridList`, `Tree`, `Popover`, `ModalOverlay`, `useDrop`…) and style with `style()` tokens, `focusRing()`, `baseColor()`, `pressScale`. The keyboard and screen-reader model stays React Aria's.
4. **Fully custom.** Only when React Aria has no primitive either (Lexical's editor and its typeahead). Follow the WAI-ARIA pattern exactly, test with a keyboard and VoiceOver/NVDA, and keep it small.

**Signs you've skipped a rung:** `<div onClick>`, `<button className=…>` copying an S2 look, a hand-drawn badge, circle, divider or spinner, a colour outside the token names, `'[13px]'`-style arbitrary values, `UNSAFE_className`, re-implementing Escape or focus return.

**Legitimate reasons to go down a rung:** S2 gives the wrong semantics (a button where Beacon needs a link: `NotificationsLink`); S2's layout can't hold Beacon's content (the org chart's two-line person rows; TreeView rows are a fixed single line); a Beacon rule S2 doesn't follow (Geist Mono at 12px); a pattern S2 doesn't have (bottom tab bar, reaction picker, chat bubbles, lightbox, mention typeahead). "It looks slightly different from the design" is not a reason: change the design.

### 5.2 What a custom piece must document

A comment block at the top of the component (and a line in its plan's Contracts table):

1. **The S2 gap:** the S2 component(s) considered and why each didn't fit, with the S2 version ("S2 1.9.0 `TreeView` rows are a fixed 40px single line and have no `Avatar` slot").
2. **What it composes:** the S2 components and RAC primitives inside it.
3. **Its tokens:** the style-macro tokens it uses for colour, type, spacing, radius and shadow, and any Beacon rule it applies (Geist Mono meta).
4. **Its behaviour:** the keyboard model and ARIA pattern it follows, focus handling, and what screen readers hear.
5. **Its exit:** what would let Beacon replace it with S2 (a future S2 component, a prop).

Shared custom pieces live in `apps/web/src/ui/` (web) or `packages/ui-native` (native), owned by Aston's lane; feature folders don't grow their own look-alikes. Review checks the comment exists.

---

## 6. Audit of the web app (2027-01-01)

Scope: `apps/web/src` on `develop` at `6d298b2` (v0.0.27). Chat (Atria) wasn't on develop yet. Effort: **S** under an hour, **M** up to a day, **L** more. "Justified" means a documented gap that should stay, with its reason.

**Overall:** Beacon is already mostly S2. About 50 S2 components are in use (`Button` in 38 files, `InlineAlert` in 27, `IllustratedMessage` in 22, `SideNav`, `TableView`, `ListView`, `TagGroup`, `Tabs`, `LabeledValue`, `ToastQueue`…). React Aria Components are imported in about 25 files, many only for `VisuallyHidden`, `Link` or `RouterProvider`; most direct uses are justified gaps, a few should move to S2. The biggest gaps are people (no `Avatar`), missing wayfinding (`Breadcrumbs`, `ContextualHelp`), loading states and small copy rules.

| # | Where | What's custom or off-guideline | Use instead | Effort |
|---|---|---|---|---|
| A1 | `apps/web/src/app/Initials.tsx:94` (13 call sites) | No `Avatar`/`AvatarGroup` anywhere; every person is a hand-styled initials circle | `PersonAvatar` wrapping S2 `Avatar` (photos, Canopus) with `Initials` as the documented fallback (§4.6) | M |
| A2 | `apps/web/src/app/Initials.tsx:74` | `initialsOf` takes the first character of any script; Spectrum says no initials for non-Latin names | Generic avatar (neutral circle, S2 `User` icon) when the name has no Latin letters | S |
| A3 | `apps/web/src/posts/PostCard.tsx:260,276`; `engagement/poll/usePollMenu.tsx:38`; `engagement/comments/CommentItem.tsx:131`; `composer/Composer.tsx:304`; `groups/GroupDialogs.tsx:66,100`; `groups/MembersPanel.tsx:316`; `groups/GroupHeader.tsx:99,127`; `announcements/useAnnouncementMenu.tsx:160`; `routes/admin-people.tsx:286,388`; `routes/announcement.tsx:229,246`; `routes/settings-profile.tsx:98,123` | Short-phrase toasts end with a full stop ("Post deleted.") | Spectrum punctuation: no full stop on short phrases in toasts ("Post deleted"); keep stops in full sentences ("You left Design.") | S |
| A4 | `apps/web/src/lib/toast.ts:11` (15 negative toasts, e.g. `posts/PostCard.tsx:268`) | The wrapper can't pass an action, so failed actions have no "Try again" and successes no "Undo" | Expose `actionLabel`/`onAction`/`shouldCloseOnAction` from `ToastQueue` (a toast with an action doesn't time out) | S |
| A5 | `apps/web/src/routes/group.tsx:56`, `routes/post.tsx:40`, `routes/person.tsx:92`, `router.tsx:84` | Whole pages load behind a centred `ProgressCircle`, though their layout is known | `Skeleton` around the real header and body (as `FeedSkeleton` does), one `role="status"` line | M |
| A6 | `apps/web/src/posts/media/MediaImage.tsx:62` | Raw `<img>` with no error state: a failed image is a broken box | S2 `Image` (`renderError`, `srcSet` via `ImageSource`, `loading`) inside the existing ThumbHash frame; `ImageCoordinator` for grids | M |
| A7 | `apps/web/src/routes/post.tsx:77`, `routes/announcement.tsx:96` (and admin subpages) | No `Breadcrumbs`: deep pages offer no way up except Back | `Breadcrumbs` above the page heading ("Design team › Post", "Announcements › Title") | M |
| A8 | `apps/web/src/routes/admin-people.tsx:104` | `AdminNav` is hand-styled underline links imitating tabs | S2 `Tabs` with `Tab href` (routed tabs), or nested `SideNavItem`s under Admin | M |
| A9 | `apps/web/src/routes/admin-people.tsx:346` | Pending invites `TableView` has `maxHeight: 480`: a list scrolling inside the page (layout rule 1) | No height; "Show more" like the audit log (`routes/admin-audit.tsx:182`) | S |
| A10 | `apps/web/src/composer/attachments/AttachmentTray.tsx:247,259` | "Try again" and "Add description" are actions drawn as custom text buttons | `ActionButton isQuiet size="S"` | S |
| A11 | `posts/RelativeTime.tsx:19`, `announcements/shared.tsx:9`, `posts/engagement/styles.ts:22`, `ui/AnnouncementBanner.tsx:56,64`, `posts/media/LinkPreviewCard.tsx:61`, `ui/TabBar.tsx:115`, `posts/PostCard.tsx:64`, `posts/media/Lightbox.tsx:50` (all under `apps/web/src/`) | Beacon's "meta" type (Geist Mono 12/16) is redefined in at least 9 places with arbitrary values | One shared `meta` style (and `metaStrong`) in `apps/web/src/ui/`, imported everywhere | S |
| A12 | `apps/web/src/groups/AddMembersDialog.tsx:147` | React Aria `Autocomplete` + a hand-styled React Aria `ListBox` for picking people (S2's `ListBox` isn't exported) | **Done:** one shared `PeoplePicker` (`apps/web/src/ui/PeoplePicker.tsx`: S2 `SearchField` + `ListView` + `TagGroup`, §4.6), used by Add people and New chat. Not `ComboBox`: clearing it after each pick reopens an empty list that hides the dialog from screen readers | M |
| A13 | `apps/web/src/posts/engagement/ReactionPicker.tsx:82,187` | React Aria `Toolbar`, `ToggleButton` and `Popover` styled by hand | **Justified** (a design-doc gap: pill-shaped emoji bar). Optional: S2 `ToggleButtonGroup` for the row once its Home/End behaviour is checked | M |
| A14 | `apps/web/src/posts/media/Lightbox.tsx:116` | React Aria `ModalOverlay`/`Modal`/`Dialog` with a black stage | **Justified** (S2 has no media viewer). Optional: S2 `CustomDialog size="fullscreenTakeover" padding="none"` around the same stage, for S2's modal motion | M |
| A15 | `apps/web/src/people/OrgChart.tsx:488` | React Aria `Tree` positioned by a custom layout, for both Chart and List | **Justified.** S2 `TreeView` can't do the List layout: fixed 40/50px single-line rows (no job line), no `Avatar` slot, virtualised in a fixed-height box (breaks layout rule 1), and Chart needs absolute positions | none |
| A16 | `apps/web/src/composer/attachments/useFileDrop.ts:20` (`composer/Composer.tsx:552`) | Hand-rolled HTML drag events for dropping files on the composer | React Aria `useDrop` (paste path for keyboard and screen readers, announcements); S2 `DropZone` for dedicated upload areas | M |
| A17 | `apps/web/src/ui/AnnouncementBanner.tsx:118` | The "Announcement" kind is plain grey text | S2 `Badge variant="neutral" fillStyle="subtle"`. The container itself stays custom (it needs focus management a `Card` can't take) | S |
| A18 | `apps/web/src/posts/PostCard.tsx:32` | Custom post container | **Justified** (§4.8: a post isn't a preview card). Keep one separation method | none |
| A19 | `apps/web/src/posts/PostCard.tsx:64` | "New since you last looked" divider drawn in accent blue | Neutral: S2 `Divider` lines with meta text in `neutral-subdued`; accent is for the primary action | S |
| A20 | `apps/web/src/posts/media/LinkPreviewCard.tsx:141` | Hand-built link card | S2 `Card href` with `CardPreview` + `Image`, `Text slot="title"`/`"description"` for the wide layout; keep custom only for the side-image layout | M |
| A21 | `apps/web/src/ui/NotificationsLink.tsx:55` | React Aria `Link` styled as a quiet icon button | **Justified:** S2 `ActionButton` is a button (no `aria-current`, no open-in-new-tab); `LinkButton` has only `Button` looks | none |
| A22 | `apps/web/src/ui/TabBar.tsx:132` | Custom bottom tab bar | **Justified** (design-doc gap). Deviates from Spectrum's small-screen answer (side nav as an overlay from a hamburger) to match the native app; S2 `Tabs` are ARIA tabs, not page links | none |
| A23 | `apps/web/src/app/AppShell.tsx:405` | Account button is a React Aria `Button` around `Initials` | **Justified:** an S2 `ActionButton` shrinks an `Avatar` to one line (about 18px). Put S2 `Avatar size={32}` inside the same button once photos land | S |
| A24 | `apps/web/src/search/SearchResultItem.tsx:75` | Search results are a hand-styled `ul` of links | S2 `ListView` with `href` items (as people and groups do), keeping `HighlightedText` in `Text` | M |
| A25 | `apps/web/src/posts/engagement/styles.ts:7` (used at `PostEngagement.tsx:97`, `SeenBy.tsx:26`, `poll/PollView.tsx:313`, `ReactionSummary.tsx:57`; and `routes/admin-audit.tsx:401`) | "Metadata buttons" (counts and times you can press) are styled per file | **Justified gap** (S2 has no text-style button in Geist Mono), but make it one documented `MetaButton` in `apps/web/src/ui/` | S |
| A26 | `apps/web/src/groups/GroupForm.tsx:71,85` | No `ContextualHelp` anywhere; "Privacy" and "Who can post" explain nothing beyond help text | `contextualHelp` on those fields (and on "Ask everyone to acknowledge", audit retention, admin roles) | S |
| A27 | `apps/web/src/routes/admin-people.tsx:346`, `routes/admin-audit.tsx:182` | Admin tables have no selection or bulk actions (the design doc plans them) | `selectionMode="multiple"` + `renderActionBar` + `ActionBar` in Enif and Fomalhaut | M |
| A28 | `apps/web/src/routes/coming-soon.tsx:28` (all empty states) | `IllustratedMessage` without illustrations | **Owner decision** (§2.5): S2's linear illustrations (Apache-2.0) or an original Beacon set | — |
| A29 | `apps/web/src/app/PageLayout.tsx:86` | Section headings (h2) use `title-lg` (Bold); Spectrum uses heading styles for sections and titles for object names | Consider `heading-xs` for `PageSection`; check on screenshots | S |
| A30 | `apps/web/src/composer/TypeaheadPlugin.tsx:244` | Custom listbox for mentions and hashtags | **Justified:** it follows the editor's caret inside Lexical; S2 `ComboBox` needs its own input | none |
| A31 | `apps/web/src/composer/Toolbar.tsx:183` | React Aria `Toolbar` around S2 buttons | **Justified:** S2's `Toolbar` isn't exported in 1.9.0 | none |
| A32 | `apps/web/src/routes/changelog.tsx:17` | "What's new" with a straight apostrophe; the rest of the UI uses ’ | "What’s new" | S |
| A33 | `apps/web/src/posts/Feed.tsx:75`, `posts/engagement/styles.ts:35`, `composer/TypeaheadPlugin.tsx:97` | Three copies of a visually-hidden style | React Aria's `VisuallyHidden` (already used in five files) | S |

**Copy check.** Sampled every `Heading`, `AlertDialog`, toast and button label: sentence case throughout, verbs on buttons, confirmations repeat the verb, errors say what failed and offer "Try again", no exclamation marks, no "click", "enable" or "please". The only systematic issue is A3; A32 is a one-off.

**Top 10 by user impact:**
1. A1: no real avatars; people are hard to recognise (Canopus).
2. A5: full-page spinners on group, post and profile pages; content jumps in.
3. A4: failed actions can't be retried from the toast; no undo.
4. A7: no breadcrumbs on deep pages.
5. A6: broken images show as empty boxes.
6. A16: dropping files on the composer has no keyboard or screen-reader equivalent beyond the attach button, and no announcements.
7. A12: adding members uses a hand-made list instead of the S2 people picker. Done: `ui/PeoplePicker.tsx`.
8. A26: no contextual help on privacy and posting permissions.
9. A9: the pending-invites table scrolls inside the page.
10. A2: wrong initials for non-Latin names.

**`docs/ui/layout-rules.md` against Spectrum.**
- Rule 1 (pages grow, the window scrolls): agrees with Spectrum's content-area guidance ("the page scrolls as one unit"). Note for S2 collections: give `ListView`/`TableView`/`TreeView`/`CardView` no height; A9 breaks this.
- Rule 2 (footer after content): Spectrum is silent; fine.
- Rule 3 (header): agrees with Spectrum's browsing header (56px; brand, search, global actions, the user at the end; one primary call to action).
- Rule 4 (sticky bars and scroll padding): agrees with WCAG 2.4.11 and Spectrum's inclusive-design guidance.
- Rule 5 (nothing widens the page, 320px): agrees (Spectrum supports 320px; too many tabs scroll or collapse, as S2 `Tabs` does).
- Rule 6 (sizes): the 24×24 px minimum is WCAG AA; Spectrum publishes no minimum, and the foundations research recommends 44px hit areas on touch web. S2's large scale already gives 40px controls. Open point for the owner, not a conflict.
- Rule 7 (themes, tokens): agrees.
- Rule 9 (page widths from the layout primitives; added with Hadar): Spectrum publishes no page layout or column grid, so `PageLayout` is a documented gap; the 72ch measure (about 80 characters) is the owner's choice, a little past Spectrum's 50–75 (§2.3).
- **Not in the rules but in Spectrum:** containers separated by one method, spacing from the scale only, and the side nav becoming an overlay below 768px (Beacon's tab bar replaces it on purpose, A22).

---

## 7. Verification status

- **Checked on the Spectrum site on 2027-01-01:** the principles (`/page/principles/`); grammar and mechanics; usage guidance for avatar, badge, button, cards, action bar, alert dialog, contextual help, illustrated message, tabs, toast, tree view, side navigation, list view, combo box and status light.
- **Not reachable on 2027-01-01:** the usage-guidance fragments for inline alert and skeleton returned 404. Those entries, and every component entry without *[site]*, are **from the S2 source; Spectrum site not consulted for that component** (props and doc comments in S2 1.9.0, plus the React Spectrum S2 docs).
- **Foundations** (colour, type, spacing, icons, motion, states, voice and tone, errors, word list) come from `docs/research/spectrum-foundations.md`, checked live on 2026-12-30, with token names re-read from the S2 1.9.0 style macro. Spectrum's grid and several accessibility sub-pages were placeholders then.
- **Verified in the S2 source:** every prop list in §3; that `ListBox`, `Toolbar` and `CoachMark` aren't exported; `Avatar` has no initials or error fallback; `ToastQueue` clamps timeouts to 5 seconds and never times out a toast with an action; `TreeView` rows are fixed-height and virtualised; a standalone `Card` is fixed-width and, with `href`, a link that must not contain interactive elements; `ActionButtonGroup` renders a React Aria `Toolbar`.
- **Open owner decisions:** illustrations (§2.5); touch-target minimum on web (§6, layout rule 6).
