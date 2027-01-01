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
| Text roles | `color: 'heading' | 'title' | 'body' | 'detail' | 'code' | 'disabled'` | Use these, not raw greys, for text. |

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

| Family | Role | Weight | Beacon examples |
|---|---|---|---|
| Heading | The broadest idea: page and section titles | ExtraBold 800 | `PageLayout` h1 (`heading-xl`), dialog titles (S2 `Heading slot="title"`) |
| Title | Need-to-know names: people, groups, cards, panels | Bold 700 | Announcement title (`title-lg`), link-preview title (`title-sm`), author names |
| Body | Running text, 1.5 line height | Regular 400 | Post and comment bodies (`body`), descriptions (`body-sm`) |
| Detail | Supporting context | Medium 500 | S2 uses it in components; Beacon's own detail text is "meta" (below) |
| UI / component | Text inside controls | 400 fields, 500 action buttons, 700 buttons | Set by S2 components; use `ui` for custom controls |
| Code | Code | 400 | Geist Mono (global rule) |

**Emphasis.** Bold marks names and primary focus; italic for emphasis (weight in CJK); underline only for links. Sentence case everywhere; never all caps in UI (the uppercase detail style is deprecated). Left-align; never justify. Body lines 50–75 characters (`PageLayout`'s 720px feed column; descriptions cap at 640px).

**Beacon's rule** (design doc decisions 1–3, `styles/global.css`):
- **Switzer** for text of 14px and up, through S2's own hook `--s2-font-family-sans`. Every S2 component follows.
- **Geist Mono** for 12px and below: metadata, helper text, values, counts, code. It stays 12px at both scales (S2 would scale it to 15px on touch).
- **Never below 11px. Never 13px.** S2's smallest presets (`ui-xs`, `body-2xs`) are 11px at the medium scale and `detail-sm`/`ui-sm` are 12px: in Beacon's own text, 12px and below is Geist Mono, not those presets.
- Weights unchanged: 800 headings, 700 titles, 400 body.

**Where S2's defaults differ, and how Beacon handles it:**

| S2 default | Beacon | Where it's handled |
|---|---|---|
| Adobe Clean via Typekit | Switzer, self-hosted; Typekit loader stubbed | `src/vendor/s2-fonts-stub.ts`; the build fails if `typekit` appears |
| Help text and errors at 12px in the sans (`ui-sm`) | Geist Mono 12/16 | `global.css` `[slot="description"]`, `[slot="errorMessage"]` |
| Tooltips at 12px sans | Geist Mono 12/16 | `global.css` `[role="tooltip"]` |
| `NotificationBadge` count in the sans at 11–12px | Geist Mono 12px | `ui/unread.tsx` (`UNSAFE_style`, documented) |
| Detail/metadata at `detail-sm` (12px sans, scales to 15px) | Geist Mono 12/16 fixed | Today: redefined per file (audit A11). Use one shared `meta` style |
| `code-*` in Source Code Pro | Geist Mono | `global.css` `code, kbd, pre` |
| Some tiny S2 internals (badge text, calendar cells) at 12px sans | Accepted; fixed case by case | `spectrum-implementation.md` "Known exception" |

### 2.3 Spacing and layout

https://spectrum.adobe.com/foundations/layout-and-structure/spacing/overview, …/containers, …/app-frame/overview *[research]*

- **Spacing scale** (style macro numbers are pixels on this scale): 0, 2, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 56, 64, 80, 96. Spacing is relational: closer means related. Don't use arbitrary values (`'[13px]'`).
- **Layout vs component spacing.** Between regions: 16–32px (Beacon: page gap 24, page padding 16 → 32 from `md`). Inside components: let S2 do it.
- **Density** moves every gap one step: compact / regular / spacious. S2 exposes `density` on `Accordion`, `Disclosure`, `ActionButtonGroup`, `Card`, `CardView`, `ColorSwatchPicker`, `TableView`, `Tabs` *[source]*. Beacon uses regular everywhere except dense admin tables (`density="compact"` allowed) and reaction tabs (`Tabs density="compact"`).
- **Container padding:** 8 (XS cards), 12 (dense panels, small cards), 16 (medium panels and cards: Beacon's post cards), 24 (large cards, mobile dialogs), 32 (desktop dialogs; S2 does this), 40 (takeover dialogs).
- **Breakpoints** (S2 macro, min-width): `xs` 480, `sm` 640, `md` 768, `lg` 1024, `xl` 1280, `2xl` 1536. Beacon switches the frame at `md`. Spectrum publishes no column grid *[research: grid pages were placeholders]*; Beacon uses flex/grid with these breakpoints.
- **App frame (browsing context):** a 56px header (brand, search, global actions, the user), an optional side navigation (icons on first-level items; 160/200/240px minimum by depth), the content area. One primary call to action in the header. Skip link first. Below 768px Spectrum turns the side nav into an overlay from a hamburger; **Beacon deviates** with a bottom tab bar to match the native app (documented gap, §6).
- **The page scrolls as one unit**; sections don't scroll separately (Spectrum content-area guidance, Beacon layout rule 1). S2's virtualised collections (`ListView`, `TableView`, `TreeView`, `CardView`) scroll inside themselves when you give them a height; in Beacon give them **no height** and paginate with "Show more" (`lib/useShowMore.ts`).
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
