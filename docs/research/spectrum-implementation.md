# Implementing Spectrum 2 in Beacon (web and mobile)

> Status: written 2026-12-30. The facts marked **[verified]** come from inspecting the published npm packages: `@react-spectrum/s2@1.9.0`, `@adobe/spectrum-tokens@15.9.1` and `@adobe/spectrum-design-data@4.28.1`, downloaded from registry.npmjs.org and read as text. Anything else is marked **[to verify at scaffold time]**.

Beacon uses Spectrum, Adobe's open-source design system, under its Apache-2.0 licence, with Beacon's own name, logo and typefaces. Beacon is not an Adobe product and must not be branded as "Spectrum".

## 1. Web: React Spectrum S2

**Package [verified].**
- `@react-spectrum/s2` 1.9.0, "Spectrum 2 UI components in React", Apache-2.0.
- Peer dependencies are React and React DOM ^19.
- Exports: `.`, `./page.css`, `./style` (the style macro), `./icons/*` and `./illustrations/*`.
- The tarball is ~86 MB unpacked, mostly icons and illustrations. These are tree-shaken per import.

**Components in 1.9.0 [verified].** Accordion, ActionBar, ActionButton, ActionButtonGroup, ActionMenu, AlertDialog, Avatar, AvatarGroup, Badge, Breadcrumbs, Button, ButtonGroup, Calendar, Card, CardView, Checkbox, CheckboxGroup, CloseButton, CoachMark, Color* (area, field, slider, swatch, wheel), ComboBox, ContextualHelp, CustomDialog, DateField, DatePicker, DateRangePicker, Dialog, DialogContainer, DialogTrigger, Disclosure, Divider, DropZone, Form, FullscreenDialog, Icon, IllustratedMessage, Image, InlineAlert, LabeledValue, Link, ListBox, ListView, Menu, Meter, NotificationBadge, NumberField, Picker, Popover, ProgressBar, ProgressCircle, Provider, RadioGroup, RangeCalendar, RangeSlider, SearchField, SegmentedControl, SelectBoxGroup, SideNav, Skeleton, SkeletonCollection, Slider, StatusLight, Switch, TableView, Tabs, TagGroup, TextField (and TextArea), TimeField, Toast, ToggleButton, ToggleButtonGroup, Toolbar, Tooltip, TreeView, and `useDragAndDrop`.

**Gaps Beacon must build itself:**
- Chat message list, bubbles and composer
- Rich text editor
- Reaction picker
- Mention/hashtag autocomplete
- Media lightbox
- Mobile bottom tab bar (web on small screens)

Build these on React Aria Components (see §2), styled with the S2 style macro, so they share S2's tokens and behaviour.

### Fonts: override supported, Adobe's font loader must go

**[verified]** Every component stylesheet declares:

`font-family: var(--s2-font-family-sans, adobe-clean-spectrum-vf), adobe-clean-variable, adobe-clean, ui-sans-serif, system-ui, sans-serif`

So setting `--s2-font-family-sans` (and `--s2-font-family-serif`) on `:root` swaps the typeface everywhere. This is S2's own customisation hook.

**[verified]** `Provider` always renders an internal `Fonts` component (`dist/private/Fonts.mjs`) that:
- imports `font-faces.css`, which has 16 `@font-face` sources on `use.typekit.net` (Adobe Clean Spectrum VF, its serif, Arabic and Hebrew cuts, Source Code Pro);
- adds a `<link rel=preload>` for the Adobe Clean VF file in English locales;
- injects Typekit scripts for Japanese, Korean and Chinese locales.

Beacon can't ship that:
- Adobe Clean is Adobe's proprietary typeface.
- A self-hosted company app must not call a third-party CDN (privacy, air-gapped installs).
- Beacon already chose Switzer and Geist Mono.

**Decision:**
1. In Vite, alias the internal `Fonts` module (the `.mjs` and `.cjs` builds) to a stub exporting `Fonts = () => null`. This removes both the CSS import and the preload/script injection. **[to verify at scaffold time: exact resolved path and that nothing else imports `font-faces.css`]**
2. Self-host `Switzer-Variable.woff2` and `GeistMono-Variable.woff2` from the Rust server, and set:
   ```css
   :root {
     --s2-font-family-sans: "Switzer", ui-sans-serif, system-ui, sans-serif;
     --beacon-font-mono: "Geist Mono", ui-monospace, monospace;
   }
   ```
3. Backstop: the server sends a strict CSP (`default-src 'self'; font-src 'self'; script-src 'self'; connect-src 'self'`). Even if a Typekit request slipped through, the browser would block it. A CI check greps the built bundle for `typekit`.

### Beacon's small-text rule (Geist Mono at 12px and below)

S2 has one sans variable for all sizes and no monospace variable **[verified]**. Code styles reference `source-code-pro`. To honour "Geist Mono for text of 12px and below":

- **Beacon's own components.** A `Meta` text style (timestamps, counts, "seen by", helper/metadata text, values, code) uses `--beacon-font-mono` at 12px or 11px.
- **S2 help text.** React Aria renders field descriptions and errors with `slot="description"` / `slot="errorMessage"`. A global rule sets those to Geist Mono. **[to verify at scaffold time]**
- **Code.** `code`, `kbd` and `pre` map to Geist Mono.
- **Minimum size.** Never use an S2 font preset that resolves below 11px. Catch this with an ESLint rule or review checklist on the `font:` values used.
- **Known exception.** A few S2 internals may still render 12px text in Switzer, such as tiny badges. That's acceptable; we fix them case by case when noticed.

### Platform scale, colour scheme, layers

**[verified]** `page.css`:
- sets `--s2-scale: 1` and `--s2-font-size-base: 14`;
- switches to `1.25` and `17` on devices without a fine pointer plus hover, i.e. touch.

So the web app automatically follows Spectrum's *medium* scale on desktop and *large* scale on touch devices.

Colour scheme:
- Colours use CSS `light-dark()`.
- `data-color-scheme="light|dark"` on the root forces a scheme.
- `data-background="layer-1|layer-2"` selects background layers.

Beacon follows the system setting by default, with a per-user override.

### Style macro on our own components

- The style macro (`import {style} from '@react-spectrum/s2/style' with {type: 'macro'}`) compiles token-based styles to atomic CSS at build time.
- Its font presets are `heading-*`, `title-*`, `body-*`, `detail-*`, `code-*` and `ui-*`, from `2xs` to `3xl` **[verified]**.
- In Vite it needs `unplugin-parcel-macros` (0.2.0 on npm), registered before the React plugin. S2's docs also recommend bundling S2's CSS into a single chunk. **[to verify at scaffold time: exact Vite config from the S2 docs]**
- Using the macro for Beacon's custom components (chat bubbles, reaction picker) keeps colours, spacing, radii and states identical to S2.

### Icons and illustrations

**[verified]**
- 417 icons ship as React components (inline SVG, 20×20 grid, colours via `--iconPrimary` with `light-dark()` fallbacks).
- Illustrations come in "linear" and "gradient" families.
- They're inside the Apache-2.0 package; source files carry Adobe's Apache-2.0 header, and no separate restrictive licence was found.
- So Beacon may use them on web, and port the artwork to React Native, keeping attribution (NOTICE / third-party licences screen).

## 2. React Aria Components

`react-aria-components` 1.23.0 (Apache-2.0) is the accessible, unstyled layer under S2. We use it for the gap components listed above: GridList for message lists, ComboBox/Autocomplete for mentions, Popover/Dialog for the reaction picker and lightbox, and Toolbar for composer formatting. Keyboard, focus, screen-reader and i18n behaviour then matches S2.

## 3. Design tokens (for mobile and non-S2 code)

**[verified]**
- `@adobe/spectrum-tokens` 15.9.1 (Apache-2.0), "Design tokens for Spectrum", has `src/*.json` with S2 tokens:
  - `color-palette.json` (gray/blue/... scales with light and dark sets)
  - `color-aliases.json` and `semantic-color-palette.json` (accent, neutral, negative, ...)
  - `layout.json` (e.g. `spacing-100` = 8px, `corner-radius-medium-default` → `{corner-radius-500}`)
  - `typography.json` (`font-size-*` as desktop/mobile sets)
  - `icons.json`
  - one file per component (button, tabs, side-navigation, toast, tray, ...).
- Tokens have `$schema`, `uuid`, `sets` (`light`/`dark` or `desktop`/`mobile`) and `{alias}` references.
- `@adobe/spectrum-design-data` 4.28.1 is "the canonical source of truth" behind them, in a "cascade" format with component visuals and behaviour patterns.

**Decision:** `packages/tokens` runs a small build script (Node, no Style Dictionary needed at first) that:
- resolves aliases from `@adobe/spectrum-tokens/src/*.json`;
- emits `tokens.native.ts` (light/dark colour objects, the mobile/large dimension set, radii, shadows) for React Native;
- emits `tokens.css` for the few web places outside S2 (e.g. emails, the server's error pages);
- adds Beacon's typography ramp (Switzer / Geist Mono).

The generated files are committed so the mobile build doesn't depend on running the script.

## 4. Spectrum Web Components / Spectrum CSS

Not needed. We're on React for web, and S2 is the official React implementation. Skip.

## 5. React Native: a "Spectrum-native" kit

There's no official React Native implementation of Spectrum that we know of **[to verify]**. Beacon builds `packages/ui-native`:

- **Theme:** generated tokens (large/mobile scale); light/dark from the OS with a user override.
- **Typography:** Switzer for 14px and above, Geist Mono for 12px and below, bundled with `expo-font`.
- **First primitives (~25):**
  - Text styles and Heading
  - Button (accent/primary/secondary/negative; fill/outline)
  - ActionButton, IconButton, TextField/TextArea, SearchField, Switch, Checkbox, RadioGroup, Picker (native sheet)
  - Avatar/AvatarGroup, Badge/NotificationBadge, StatusLight, Divider, Card, ListItem/ListView
  - Tray (bottom sheet), Dialog/AlertDialog, Toast, InlineAlert, ProgressCircle/Bar, Skeleton, IllustratedMessage (empty state)
  - Tabs/SegmentedControl, TagGroup, Menu (native context menu where possible), and the bottom tab bar
- **Platform conventions:** keep native navigation (stack push/pop, swipe back on iOS, Android back), native sheets and haptics. Apply Spectrum's colour, type, spacing, radii and states on top. Spectrum's own guidance turns popovers into trays on mobile, which matches native sheets.
- **Icons:** port the S2 icon artwork we use (about 60) into `react-native-svg` components with a script. Keep the Apache-2.0 notice. Colours come from the theme instead of `light-dark()`.

## 6. Licensing

| Item | Licence | Obligations / notes |
|---|---|---|
| `@react-spectrum/s2` (incl. icons, illustrations) | Apache-2.0 | Keep the licence text; credit in NOTICE / in-app third-party licences |
| `react-aria-components` | Apache-2.0 | Same |
| `@adobe/spectrum-tokens`, `@adobe/spectrum-design-data` | Apache-2.0 | Same |
| Adobe Clean typeface | Adobe proprietary | **Not used**; its loader is stubbed out |
| Switzer (Fontshare / Indian Type Foundry) | Fontshare's own licence (ITF FFL) | **Open item:** confirm it allows self-hosting in a web app and bundling in mobile apps before any external distribution. Fine for the private NAS test bed meanwhile. |
| Geist Mono | SIL OFL 1.1 | Keep OFL.txt; don't sell the font on its own |
| "Adobe", "Spectrum" names | Trademarks | Don't brand Beacon with them; a factual credit is fine |

## 7. Risks

- **Package internals.** S2 internals (the Fonts module path) can move between versions. Pin S2 and keep a build-time check that the stub still applies and the bundle has no `typekit` reference.
- **Restricted styling.** S2 deliberately limits styling. Custom looks go through the style macro or React Aria, never by overriding S2 class names.
- **Two UI layers.** Mobile parity depends on our own React Native kit. Keep the kit small and token-driven, and review web and mobile screens side by side.
