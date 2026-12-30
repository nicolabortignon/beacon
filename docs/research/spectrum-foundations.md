# Spectrum foundations: research for Beacon

Research notes, 30 December 2026. Scope: the *foundations* of Adobe Spectrum 2 (principles, colour, type, space, shape, depth, motion, icons, states, accessibility, content). Components are covered in a separate document. Everything here was checked against live pages or files on the date above unless marked otherwise.

**Conventions**

- **L** = light theme, **D** = dark theme. Adobe's token files also contain a `wireframe` set, which Beacon can ignore.
- Hex values are my conversions of the `rgb()` strings in Adobe's token JSON files.
- **Computed** contrast ratios were calculated by me with the WCAG 2.x relative-luminance formula.
- **Beacon choice** marks a recommendation that goes beyond what Spectrum says. **Unverified** marks anything I could not confirm from a live source.
- Spectrum is written in US English. This document uses British spelling in prose and keeps token names as Adobe spells them (`color`).
- Fonts: Beacon uses **Switzer** (text of 14px and above) and **Geist Mono** (text of 12px and below), with nothing below 11px. Adobe Clean is not used.

---

## 0. Key findings

1. **The docs have moved and are incomplete.** spectrum.adobe.com is now "Spectrum Hub", release 1.0 dated 30 September 2026 (https://spectrum.adobe.com/getting-started/whats-new). Foundations are documented for the web. Mobile documentation is listed as planned. Old Spectrum 1 URLs such as `/page/platform-scale/` now open the hub home page, and ten foundation pages are empty placeholders (§11). Where the prose is missing, values come from Adobe's token repository (`adobe/spectrum-design-data`, formerly `spectrum-tokens`) and the React Spectrum S2 source.
2. **Spectrum 2 is friendlier and more expressive, with the same rigour.** It has rounder corners (pill buttons, 16px dialogs), heavier headings (ExtraBold), grey rather than white button fills, higher-contrast greys, and outline icons on a 20px grid with a 1.5px stroke. Adobe describes it as "more approachable, expressive, and adaptable" (https://spectrum.adobe.com/getting-started/introduction).
3. **Attention hierarchy is the organising idea.** Each view should have one high-attention element or group. The accent (blue) colour is reserved for that element. Selection defaults to neutral grey, not blue (https://spectrum.adobe.com/foundations/attention-hierarchy, https://spectrum.adobe.com/foundations/behavior/states).
4. **Colour scales are built to contrast targets.** Each hue has 16 steps (100–1600). Greys run from 25 to 1000. Index 900 of every semantic hue gives about 4.8:1 on white (computed), which makes it the text-safe step. Accent and informative are blue, negative is red, notice is orange, positive is green and neutral is grey.
5. **Type sits on a Major Second scale (×1.125) from 14px.** Headings are ExtraBold, titles Bold, body Regular at 1.5 line height, and detail Medium in gray-600. Letter spacing is 0. The touch (large) scale starts at 17px.
6. **There are two platform scales.** The medium scale is for fine pointers. On coarse-pointer (touch) devices everything grows by ×1.25. In React Spectrum S2 this is `--s2-scale: 1.25` with a 17px base.
7. **Motion is short and purposeful.** Most transitions run 100–300ms and UI motion stays at or under 500ms. Entrances use ease-out, exits ease-in and on-screen moves ease-in-out. With reduced motion on, movement becomes a simple fade.
8. **Gaps to fill ourselves:**
   - Spectrum publishes no minimum touch target, so use the platform values: 44pt on iOS, 48dp on Android, 24px minimum and about 44px recommended for touch on the web.
   - The S2 token package has no motion tokens.
   - There is no accessibility guidance for data visualisation.
   - The Spectrum icon and illustration assets need a licence check before Beacon uses them.

---

## 1. Principles and philosophy

### 1.1 The four principles

Spectrum uses these to build, decide and validate work (https://spectrum.adobe.com/getting-started/principles):

| Principle | Meaning (paraphrased) |
|---|---|
| **Rational** | Grounded in the real contexts a product serves. A flexible toolkit, not a rigid rulebook. |
| **Human** | People first: inclusive, accessible, honest and respectful. Practical but also pleasant. |
| **Focused** | Give people what they need when they need it. Decoration must have a purpose. Craft the details. |
| **Collaborative** | Built and refined collectively, from several perspectives, in continuous iteration. |

Spectrum's voice principles pair with these: Clear with Rational, Genuine with Human, Concise with Focused, and Upfront with Collaborative (https://spectrum.adobe.com/content/voice-and-tone).

### 1.2 Attention hierarchy

Source: https://spectrum.adobe.com/foundations/attention-hierarchy

- Spectrum treats an interface as a communication system that should respect the user's attention. It manages signal and noise in the way typographic hierarchy works, but applies the idea to colour, shape, elevation and motion.
- **Levels:**
  - **Low:** blends into the background, e.g. a light-grey pill button.
  - **Medium:** a dark-grey or black pill button.
  - **High:** a solid accent-blue button, or a container with a deeper shadow.
- **Rules:**
  - Use high attention sparingly. As a rule, give only one element or group high attention per page.
  - Reserve the accent colour for high-attention elements, because spreading it dilutes its meaning.
  - Secondary states, such as the selected navigation item, must not compete with the primary action.
- **The same idea recurs elsewhere:**
  - One emphasised container group per page (https://spectrum.adobe.com/foundations/layout-and-structure/containers).
  - One gradient background per page (https://spectrum.adobe.com/foundations/app-frame/content-area-browsing-context).
  - One gradient illustration per view (https://spectrum.adobe.com/foundations/icons-and-illustrations/illustration).
  - One high-attention motion per view (https://spectrum.adobe.com/foundations/motion/motion-fundamentals).

### 1.3 What Spectrum 2 changed compared with Spectrum 1

S2 was announced in December 2023. The date comes from article URLs; the Adobe blog post itself now returns 404. S2 merges the original Spectrum language with the friendlier theme Adobe built for Express (https://adobe.design/ideas/introducing-spectrum-2).

| Area | Change in Spectrum 2 | Source |
|---|---|---|
| Tone | Moves from minimal and serious to brighter, lighter, more expressive and approachable. Goals: platform-native, accessible and inclusive, "functional and joyful". | https://adobe.design/ideas/introducing-spectrum-2 |
| Shape | Panels, toolbars and icons get softer, rounder corners. Buttons become fully rounded, with bolder labels and a grey instead of white fill. | adobe.design (above); https://spectrum.adobe.com/getting-started/introduction |
| Colour | Higher-contrast greys. Colours built around Adobe brand colours. Palettes tuned for colour-vision deficiency. Data-visualisation colours overhauled. Extra highlight colour removed from common controls. Colour plays a bigger role in product UI. | adobe.design (above); https://spectrum.adobe.com/foundations/brand |
| Greys and themes | Based on the 11-value neutral system from Spectrum 6.0.0, with one dark theme (no "darkest"). The token files expose 13 grey steps, 25–1000. | https://spectrum.adobe.com/foundations/color/grays |
| Background | gray-25 is the base colour in browsing contexts. | https://spectrum.adobe.com/foundations/color/background-layers |
| Typography | Adobe Clean Spectrum VF, a variable font with updated baseline metrics so text aligns better with icons, components and avatars. | https://spectrum.adobe.com/foundations/typography/overview |
| Icons | 20px canvas (S1 was 18px). A single 1.5px stroke (S1 used 1px or 2px). Outline is the default (S1 was filled). Rounder corners. A more playful, familiar character. | https://spectrum.adobe.com/foundations/icons-and-illustrations/icon-fundamentals |
| Illustration | Linear illustrations use gray-800 (S1 used gray-500). Three fixed sizes. Gradient illustrations replace the S1 filled style. | https://spectrum.adobe.com/foundations/icons-and-illustrations/illustration |
| States | The pressed state can be a "pressed-in" size change instead of a colour change. Selected defaults to a neutral gray-800 fill, with an optional accent. | https://spectrum.adobe.com/foundations/behavior/states |
| Accessibility | More contrast for text, icons and components. Adaptive palettes. A target beyond the WCAG minimum. Users can adjust density, contrast, brightness and dark mode. | https://adobe.design/ideas/introducing-spectrum-2 |

---

## 2. Colour

Full values are in the token sheet (§10.2). This section covers how the colours are meant to be used.

### 2.1 Principles and themes

- **Principles:** colour should be accessible, scalable and purposeful. It creates hierarchy, signals meaning and guides attention, and unnecessary colour should be avoided (https://spectrum.adobe.com/foundations/color/color).
- **Themes:** light and dark. S2 has a single dark theme, used both for the dark colour theme and for dark device mode (https://spectrum.adobe.com/foundations/color/grays). The token files define `light`, `dark` and `wireframe` sets (https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/color-palette.json). Spectrum Web Components lists the old `lightest` and `darkest` themes as deprecated (https://opensource.adobe.com/spectrum-web-components/tools/styles/).
- **Indexes run the other way in dark mode.** In light, a higher index is darker. In dark, a higher index is lighter, so the same token keeps the same contrast role in both themes (https://developer.adobe.com/express/add-ons/docs/guides/learn/how-to/tutorials/spectrum-workshop/part3).

### 2.2 How the palette is built

- Scales are generated with Adobe's open-source Leonardo tool. Leonardo takes key colours and target contrast ratios. Each hue has **16 steps, indexed 100 to 1600**, spanning contrast of about 1.06:1 to 19.5:1 (https://spectrum.adobe.com/foundations/color/colors).
- Hue families in the tokens and in React Spectrum S2: gray, red, orange, yellow, chartreuse, celery, green, seafoam, cyan, blue, indigo, purple, fuchsia, magenta, pink, turquoise, cinnamon, brown and silver (https://react-spectrum.adobe.com/style-macro). The site's prose lists 15 hues with slightly different names, such as teal and crimson. **Treat the token names as authoritative.**
- **Semantic ramps alias the hue ramps step for step:** `accent-color-N` and `informative-color-N` map to `blue-N`, `negative-color-N` to `red-N`, `notice-color-N` to `orange-N`, and `positive-color-N` to `green-N` (https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/semantic-color-palette.json).
- **Token tiers:**
  - Primitive, e.g. `blue-900`.
  - Semantic, e.g. `accent-background-color-default`.
  - Component, e.g. `tooltip-maximum-width`.
  - Names read from broad to specific: what is communicated, what it affects, when, where and which option (https://spectrum.adobe.com/foundations/design-data/design-tokens).
  - Consumers should prefer semantic tokens.
- **Never alter tokens** with colour functions such as lighten or darken, and never invent new colours. The steps are tuned to be perceptually even (https://spectrum.adobe.com/foundations/color/colors).
- **Contrast anchors** from the S1 v6 colour rebuild that S2 builds on (https://adobe.design/ideas/reinventing-adobe-spectrum-s-colors):
  - Index 700 was tuned for 3:1, which suits large text and graphics.
  - Index 900 was tuned for 4.5:1, which suits small text.
  - My computed check on S2 values: every semantic 900 step gives 4.79–4.81:1 on white.

### 2.3 Greys

Source: https://spectrum.adobe.com/foundations/color/grays

- **Background layers:** gray-25, gray-50 and gray-75. The default background is gray-25.
- **Low-contrast component fills and borders:** gray-100, gray-200 and gray-300.
- **High-contrast fills, text and active borders:** gray-800 and gray-900.
- Example from the page: a text field has a gray-25 background, a gray-300 border, and a darker border and value text in gray-800 or gray-900.

### 2.4 Accent and semantic colours

- **Accent (blue)** is for the single primary action, links, selection controls and the focus ring.
  - Accent fill: `blue-900` in L and `blue-800` in D.
  - Hover and pressed: `blue-1000` in L and `blue-700` in D.
  - Source: https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/color-aliases.json
- **Each semantic family exposes three kinds of token:**
  - `*-background-color-*` for solid fills.
  - `*-content-color-*` for text.
  - `*-visual-color` for icons and indicators.
  - Theme-aware `*-subtle-background-color-default` uses step 200 in L and 300 in D (https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/semantic-color-palette.json).
- **Notice (orange)** is the exception. Its light fill is orange-600, which needs **dark text**: white on it gives only 2.6:1 (computed).
  - Spectrum lists orange, yellow, chartreuse and celery as colours that take black text (https://spectrum.adobe.com/foundations/color/colors).
- **Neutral (grey)** carries most of the interface:
  - Primary or neutral fills use gray-800.
  - Selected states use gray-800.
  - Secondary or low-attention fills use gray-100 or gray-200.
  - Subdued text uses gray-700.

### 2.5 Background layers

Source: https://spectrum.adobe.com/foundations/color/background-layers. Token aliases: https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/color-aliases.json

| Layer | L | D | Use |
|---|---|---|---|
| Base | gray-25 | gray-25 | Primary content in browsing contexts (Home, Files). Gives a blank, high-contrast canvas. |
| Layer 1 | gray-50 | gray-50 | App frame in professional apps that need extra depth. |
| Layer 2 | gray-25 | gray-75 | Groups related content, such as the app frame in browsing contexts and the canvas in editing contexts. |
| Elevated | gray-25 + shadow | gray-75 + shadow | Menus, popovers, tooltips and floating panels only. Use sparingly. In dark theme, elevated items also get a border. |
| Pasteboard | gray-100 | gray-25 | Editing-only area behind artboards. |

- Spectrum advises against generic names like "Layer 1" in user-facing design specs; the layer names above are token names. A view needs a clear visual change between containers, either colour or space (https://spectrum.adobe.com/foundations/layout-and-structure/containers).
- **Beacon choice:**
  - Chat, lists and settings follow the browsing model: content on **base**, frame on **layer 2**.
  - For a feed of post cards, consider page on **layer 1** and cards on **layer 2**: #F8F8F8 behind #FFFFFF in L, #1B1B1B behind #222222 in D. This keeps cards readable without borders.
  - The UX/design track should decide.

### 2.6 Using colour: rules

Sources: https://spectrum.adobe.com/foundations/color/colors and https://spectrum.adobe.com/foundations/color/color

- **Never use colour alone.** Pair every colour state with a label and/or an icon. Spectrum's example is a red border plus a warning icon plus a message.
- **Solid colour backgrounds** (e.g. status tags):
  - Use sparingly.
  - Use opaque colours from the static palette.
  - Always pair with a text label of the meaning.
  - For multi-series data, use the categorical palette instead.
- **Two-tone pairs** (tinted tile with an icon):
  - Background at step 100.
  - Graphic at step 900 in light theme, or between steps 700 and 1200 in dark theme.
  - These pairs are not safe for colour-vision deficiency, so add text.
- **Avoid vibration.** Don't put high-hue-contrast colours of similar lightness or saturation next to each other (chromostereopsis).
- **Colour over images.** On colour or image backgrounds, use the static white or static black variants of components rather than coloured ones.
- **Semantic colour must match meaning.** For example, never a red check (https://spectrum.adobe.com/foundations/icons-and-illustrations/using-icons).
- **Don't refer to controls by colour** in UI copy (https://spectrum.adobe.com/content/language-and-inclusivity/writing-with-visuals). Colour meanings also vary by culture, e.g. red and green are reversed in some financial UIs (https://spectrum.adobe.com/foundations/inclusivity/internationalization).

### 2.7 Contrast

**Rules**

- Small text needs at least 4.5:1, which Spectrum says it never relaxes. Active non-text parts of components need at least 3:1 against adjacent colours.
- Disabled, decorative and logotype items are exempt (https://spectrum.adobe.com/foundations/color/grays). This matches WCAG 1.4.3 and 1.4.11 at AA:
  - https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html
  - https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html
- "Large text" for the 3:1 allowance means about 24px regular or 18.5px bold.
- Spectrum's text and colour tokens are designed to pass on the background-layer colours, but lower indexes or other backgrounds can fail. Check every theme.

**Computed checks** (my calculation, WCAG formula)

| Pair | L | D | Verdict |
|---|---|---|---|
| Body text gray-800 on base gray-25 | 14.55:1 | 13.64:1 | Pass |
| Subdued text gray-700 on gray-25 | 8.06:1 | 8.61:1 | Pass |
| Detail text gray-600 on gray-25 / gray-50 | 4.88 / 4.60 | 5.47 / 4.99 | Pass |
| Detail text gray-600 on gray-75 / gray-100 | **4.40 / 4.02** | 4.61 / n.a. | **Fails 4.5:1 in L.** Use gray-700 for small text on gray-75 or gray-100. |
| gray-500 on gray-25 | 3.23:1 | 3.65:1 | Non-text only. Never small text. |
| Accent text blue-900 on gray-25 | 4.81:1 | 5.38:1 (4.53 on gray-75) | Pass |
| White on accent fill | 4.81:1 (blue-900) | 4.51:1 (blue-800) | Pass, D is tight |
| Focus ring blue-800 on gray-25 / gray-75 | 3.97 / 3.58 | 4.19 / 3.53 | Pass (3:1 non-text) |
| White on negative fill | 4.81:1 | 4.51:1 | Pass |
| White on positive fill | 4.81:1 | 4.52:1 | Pass |
| White / black on notice fill | **2.60** / 8.07 | **3.50** / 5.99 | Use dark text on notice in both themes |

### 2.8 Data visualisation

- **Spectrum 2 site:** describes a categorical palette but gives no data-visualisation page. The old S1 page now opens the hub home.
- **React Spectrum Charts (S2) palettes** (https://opensource.adobe.com/react-spectrum-charts/s2/docs/docs/guides/color-palettes):
  - **Categorical** sets of 6, 12, 16 and 20 colours. The default is 20. Use the smallest set that covers the series. Each token has L and D values.
  - The first six:
    - indigo-1100: #5424DB / #99A1FF
    - magenta-900: #D92361 / #FF3377
    - orange-700: #E86A00 / #B94900
    - blue-700: #5D89FF / #345BF8
    - purple-900: #9A47E2 / #AD69E9
    - pink-700: #F24CB8 / #C4278A
  - **Sequential** palettes (5, 9 or 16 steps): viridis, magma, rose, cerulean, forest.
  - **Diverging** palettes (5, 9 or 15 steps): orange–yellow–seafoam, red–blue, red–yellow–blue. Sequential and diverging colours are the same in both themes and marked "under review".
- **Theme:** charts render their own provider, so the app's colour scheme must be passed in explicitly (https://opensource.adobe.com/react-spectrum-charts/s2/docs/docs/guides/colors-and-theming).
- **Unverified / missing:** I found no S2 accessibility rules for charts. **Beacon choice:** always label series directly or in a legend with text. Don't rely on hue alone; use line style or shape as a second encoding. Keep semantic red, green and orange out of categorical charts where they could be misread as status.

---

## 3. Typography

### 3.1 Typeface (Spectrum) and fallbacks

Source: https://spectrum.adobe.com/foundations/typography/typography-system

- **Default typeface:** Adobe Clean Spectrum VF, a variable font.
- **Web fallbacks:** Adobe Clean, Source Sans Pro, San Francisco, Roboto, Segoe UI and others.
- **Native and CJK:** iOS and Android use system fonts for non-Latin scripts. Adobe Clean Han covers CJK on the web.
- **Code:** Source Code Pro, web only.
- **Size note:** Spectrum notes that Adobe Clean renders about one size smaller than SF Pro, Segoe UI or Roboto.
- **Beacon:** none of these faces apply; Switzer and Geist Mono replace them. The note above matters for us, because Switzer may look a little larger at the same pixel size. Check this visually (§11).

### 3.2 Weights and formatting

Source: https://spectrum.adobe.com/foundations/typography/typography-system

| Weight | Spectrum use |
|---|---|
| Black (900) | Brand moments only. Headings only, 18px and above. |
| ExtraBold (800) | Default for headings. The heaviest weight for most uses. |
| Bold (700) | Titles, file and user names, button labels, selected UI. |
| Medium (500) | Action buttons, badges, tags, and detail text next to icons. Balances the 1.5px icon stroke. |
| Regular (400) | Body, components, and anything the user typed. |
| Light and Semi Light | Not used. |

- Bold marks primary focus and names UI elements in running text.
- **Underline is only for links.**
- Emphasis is italic, except in CJK, where weight is used instead.
- React Spectrum S2 maps the weight names to 400, 500, 700, 800 and 900 (https://raw.githubusercontent.com/adobe/react-spectrum/main/packages/@react-spectrum/s2/style/spectrum-theme.ts).

### 3.3 Size scale for each platform scale

The scale is a Major Second (×1.125) starting at 14px, rounded to whole pixels. Custom text must use a size from it (https://spectrum.adobe.com/foundations/typography/typography-system). Values for the medium (desktop) and large (mobile) scales: https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/typography.json

| Token | 25 | 50 | 75 | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900 | 1000 | 1100 | 1200 | 1300 | 1400 | 1500 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Medium (px) | 10 | 11 | 12 | 14 | 16 | 18 | 20 | 22 | 25 | 28 | 32 | 36 | 40 | 45 | 51 | 58 | 65 | 73 |
| Large (px) | 12 | 13 | 15 | 17 | 19 | 22 | 24 | 27 | 31 | 34 | 39 | 44 | 49 | 55 | 62 | 70 | 79 | 88 |
| Line height, medium (px) | 12 | 14 | 16 | 18 | 20 | 22 | 24 | 26 | 30 | 32 | 36 | 42 | 46 | 52 | 58 | 66 | 74 | 84 |
| Line height, large (px) | 14 | 16 | 20 | 22 | 24 | 26 | 28 | 32 | 36 | 40 | 44 | 50 | 56 | 64 | 72 | 80 | 90 | 102 |

### 3.4 Line height

- **Headings, titles, detail and component text:** use the per-size `line-height-font-size-*` tokens above. These run from about 1.3 at small sizes down to 1.15 at large sizes, rounded to even pixels (https://spectrum.adobe.com/foundations/typography/typography-system). React Spectrum S2 computes the same values with:

  `round(1em × (1.15 + (1 − (min(32, size) − 10) / 22) × 0.15), 2px)`

  Source: https://raw.githubusercontent.com/adobe/react-spectrum/main/packages/@react-spectrum/s2/style/spectrum-theme.ts. I checked it against the tokens from 11px to 44px; the only mismatches are the smallest token steps, where the tokens are tighter.
- **Body and code:** `line-height-200` = 1.5.
- **CJK:** `cjk-line-height-100` = 1.5 and `cjk-line-height-200` = 1.7 (https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/typography.json).
- **iOS:** use automatic line height. **Android:** line height in sp.

### 3.5 Letter spacing

- The `letter-spacing` token is 0em, and the typography page states no letter spacing for headings on web and Android.
- Android body text uses slight positive tracking: L 0.0075em, M 0.015em, S 0.0225em, XS and XXS 0.03em.
- Spectrum's iOS letter-spacing column appears to contain a data error (https://spectrum.adobe.com/foundations/typography/typography-system).
- The old uppercase detail treatment (`detail-letter-spacing` 0.06em, `text-transform: uppercase`) is **deprecated** (https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/detail.json).

### 3.6 Style families

Tokens:

- https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/heading.json
- https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/title.json
- https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/body.json
- https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/detail.json
- https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/code.json

| Family | Role | Sizes (size → font-size token) | Weight (strong) | Line height | Colour | Margins (multiple of font size) |
|---|---|---|---|---|---|---|
| Heading | Broadest idea, e.g. the page title | XXXXL 1500, XXXL 1300, XXL 1100, XL 900, L 700, M 500, S 400, XS 300 | ExtraBold (Black) | Per size (`line-height-100` family) | gray-900 | Top 0.889, bottom 0.25 |
| Title | Need-to-know names: files, cards, users, panels | XXXL 600, XXL 500, XL 400, L 300, M 200, S 100, XS 75 | Bold (ExtraBold) | Per size | gray-900 | Top 0.889, bottom 0.25 |
| Body | Multi-line content | XXXL 600 … M 200, S 100, XS 75, XXS 50 | Regular (Bold) | 1.5 | gray-800 | 0.75 |
| Detail | Supporting context | XL 300, L 200, M 100, S 75, XS 50 | Medium (Bold) | Per size | gray-600 | Top 0.889, bottom 0.25 |
| Code | Code, web only | XL 400, L 300, M 200, S 100, XS 75 | Regular (Bold) | 1.5 | gray-800 | n.a. |
| Component / UI | Text inside controls, web only | XS 50 … 3XL 500. React Spectrum S2 `ui` = font-size-100. | Regular for fields, Medium for action buttons, Bold for buttons | Per size | Body colour | n.a. |

- React Spectrum S2 exposes these as presets (`heading-*`, `title-*`, `body-*`, `detail-*`, `code-*`, `ui-*`). Each preset sets family, size, weight, line height and colour (https://react-spectrum.adobe.com/style-macro).
- Native apps add **monospace-number** styles for timers and counters.

### 3.7 Applying type

Sources: https://spectrum.adobe.com/foundations/typography/applying-the-type-system and https://spectrum.adobe.com/foundations/inclusivity/inclusive-design

- **Give each style one role.** Body is lighter and smaller than titles so it supports them without competing. Spectrum's examples:
  - Card: Title S over Body XS in gray-700.
  - Feature section: Title M eyebrow, Heading XXL, Body M, a Body S byline, and component M buttons.
- **Use only scale sizes.** For example, `font-size-200`, never 17px on desktop.
- **Sentence case everywhere. No all-caps in UI components**, which Spectrum treats as an accessibility problem. All-caps is tolerated for single words in long-form marketing only.
- **Numbers:** use tabular lining figures in components, tables, timestamps and progress. Right-align numeric table columns.
- **Line length:** aim for about 70 characters, within 50–120 (typography page). The inclusive-design page is stricter: 50–75 characters, at most 80 (or 40 CJK characters), in a single column.
- **Alignment:** left-align running text (mirrored in RTL). Never justify, and don't mix alignments in one view.

### 3.8 CJK and international text

- **CJK typesetting:**
  - Line height 1.5 for headings and titles, 1.7 for body and code.
  - Emphasis by weight or emphasis dots, not italics.
  - CJK title and detail sizes sit one step smaller than Latin.
  - Sources: https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/title.json and https://spectrum.adobe.com/foundations/inclusivity/internationalization
- **Text expansion** when translated (https://spectrum.adobe.com/foundations/inclusivity/internationalization):
  - Strings up to 10 characters can grow 300%.
  - 11–20 characters: 200%.
  - 21–30 characters: 180%.
  - 31–50 characters: 160%.
  - 51–70 characters: 140%.
  - Longer text: 130%.
  - Layouts must flex.
- **RTL:** mirror the layout and directional icons. Don't mirror clocks, media timelines, checkmarks or slashes (https://spectrum.adobe.com/foundations/inclusivity/bi-directionality).
- **Beacon:**
  - Switzer covers Latin; I did not verify its other scripts.
  - Fall back to system fonts for scripts it lacks: PingFang or Hiragino on Apple, Noto Sans CJK elsewhere.
  - Keep the 1.5 and 1.7 CJK line heights.

### 3.9 Beacon type system (Switzer + Geist Mono)

**Font facts, read from the files in `fonts/`**

- **Switzer** (`Switzer-Variable.ttf`):
  - Weight axis 100–900, with static Thin through Black and italics.
  - x-height 0.531em, cap height 0.75em.
  - OpenType features: frac, liga, locl, ordn, salt, sups and kern. **No `tnum`**, but its default digits all share one advance width (576/1000 at weight 400), so figures line up without feature settings.
- **Geist Mono** (`GeistMono-Variable.woff2`):
  - Variable, fixed-width by design.
  - I could not read its metrics because the file is WOFF2 and I had no decompressor. Unverified.

**Mapping rules (Beacon choice, derived from Spectrum)**

1. **Size decides the face.**
   - 14px and above: Switzer.
   - 11–12px: Geist Mono.
   - **13px is never used**; it falls between the two rules.
   - Below 11px is never used, so Spectrum's 10px `font-size-25` on desktop is dropped.
2. **Spectrum roles at 12px or below become fixed mono roles.** These are Title XS, Body XS and XXS, Detail S and XS, component S and XS text, and code. In Beacon they become `meta`, `meta-strong`, `meta-xs` and `code`.
   - They keep **the same size on both scales**: 12px everywhere, with 11px allowed on desktop only.
   - This keeps a role's typeface constant across devices. It also matches iOS caption sizes (11–12pt) and Apple's 11pt minimum (https://developer.apple.com/tutorials/data/design/human-interface-guidelines/accessibility.json).
3. **Switzer roles follow Spectrum's medium and large tokens exactly** (§3.3).
4. **Weights map one to one:** 400, 500, 700, 800 and 900.
5. **Line heights:**
   - Headings, titles, UI and detail use Spectrum's per-size tokens.
   - Body uses 1.5.
   - Mono text uses 16px for 12px type and 14px for 11px type.
   - Code uses 1.5.
6. **Letter spacing is 0.**
   - Optional Beacon tweak, not from Spectrum: −0.01em for headings of 28px and above, −0.02em at 45px and above. Keep it only if it looks better in review.
   - No all-caps, so no tracked caps.
7. **Colour:**
   - Headings and titles: gray-900.
   - Body: gray-800.
   - Subdued text: gray-700.
   - Meta and detail: gray-600, **only on gray-25 or gray-50 in light theme**. Elsewhere use gray-700 (§2.7).

**Desktop (medium scale; web with a fine pointer)**

| Beacon style | Spectrum source | Font | Size (px) | Line height (px) | Weight | Tracking | Typical Beacon use |
|---|---|---|---|---|---|---|---|
| heading-2xl | Heading XXL (1100) | Switzer | 45 | 52 | 800 | −0.02em (opt.) | Onboarding and announcements only |
| heading-xl | Heading XL (900) | Switzer | 36 | 42 | 800 | −0.01em (opt.) | Rare page hero |
| heading-lg | Heading L (700) | Switzer | 28 | 32 | 800 | −0.01em (opt.) | Page titles (group, profile) |
| heading | Heading M (500) | Switzer | 22 | 26 | 800 | 0 | Section titles |
| heading-sm | Heading S (400) | Switzer | 20 | 24 | 800 | 0 | Dialog titles |
| heading-xs | Heading XS (300) | Switzer | 18 | 22 | 800 | 0 | Panel and sub-section titles |
| title-xl | Title XL (400) | Switzer | 20 | 24 | 700 | 0 | Large card titles |
| title-lg | Title L (300) | Switzer | 18 | 22 | 700 | 0 | Event and article card titles |
| title | Title M (200) | Switzer | 16 | 20 | 700 | 0 | Post author name, card title |
| title-sm | Title S (100) | Switzer | 14 | 18 | 700 | 0 | List item names, chat sender |
| body-lg | Body L (300) | Switzer | 18 | 27 (1.5) | 400 | 0 | Long-form articles |
| body | Body M (200) | Switzer | 16 | 24 (1.5) | 400 | 0 | Post and comment text |
| body-sm | Body S (100) | Switzer | 14 | 21 (1.5) | 400 | 0 | Chat messages, descriptions |
| ui-lg | Component L (200) | Switzer | 16 | 20 | 400 / 500 / 700 | 0 | Large controls |
| ui | Component M (100) | Switzer | 14 | 18 | 400 fields and menus; 500 action buttons and tabs; 700 buttons | 0 | Default control text |
| detail | Detail M (100) | Switzer | 14 | 18 | 500 | 0 | Supporting labels at 14px |
| meta | Body XS / Detail S (75) | Geist Mono | 12 | 16 | 400 | 0 | Timestamps, counts, helper text, file sizes |
| meta-strong | Detail S / Title XS (75) | Geist Mono | 12 | 16 | 500 (600 for emphasis) | 0 | Badges, tags, counters, labels next to icons |
| meta-xs | Body XXS / Detail XS (50) | Geist Mono | 11 | 14 | 400 / 500 | 0 | Dense tables, shortcut hints. Desktop only. |
| code | Code XS (75) | Geist Mono | 12 | 18 (1.5) | 400 (700 strong) | 0 | Inline code and code blocks |

**Mobile (large scale; touch web and default text size in native apps)**

| Beacon style | Spectrum token | Font | Size (px) | Line height (px) | Weight | Tracking |
|---|---|---|---|---|---|---|
| heading-2xl | 1100 | Switzer | 55 | 64 | 800 | −0.02em (opt.) |
| heading-xl | 900 | Switzer | 44 | 50 | 800 | −0.01em (opt.) |
| heading-lg | 700 | Switzer | 34 | 40 | 800 | −0.01em (opt.) |
| heading | 500 | Switzer | 27 | 32 | 800 | 0 |
| heading-sm | 400 | Switzer | 24 | 28 | 800 | 0 |
| heading-xs | 300 | Switzer | 22 | 26 | 800 | 0 |
| title-xl | 400 | Switzer | 24 | 28 | 700 | 0 |
| title-lg | 300 | Switzer | 22 | 26 | 700 | 0 |
| title | 200 | Switzer | 19 | 24 | 700 | 0 |
| title-sm | 100 | Switzer | 17 | 22 | 700 | 0 |
| body-lg | 300 | Switzer | 22 | 33 (1.5) | 400 | 0 |
| body | 200 | Switzer | 19 | 28.5 (1.5) | 400 | 0 |
| body-sm | 100 | Switzer | 17 | 25.5 (1.5) | 400 | 0 |
| ui-lg | 200 | Switzer | 19 | 24 | 400 / 500 / 700 | 0 |
| ui | 100 | Switzer | 17 | 22 | 400 / 500 / 700 | 0 |
| detail | 100 | Switzer | 17 | 22 | 500 | 0 |
| meta | fixed | Geist Mono | 12 | 16 | 400 | 0 |
| meta-strong | fixed | Geist Mono | 12 | 16 | 500 | 0 |
| meta-xs | not used on mobile; use `meta` | n.a. | n.a. | n.a. | n.a. | n.a. |
| code | fixed | Geist Mono | 12 | 18 | 400 | 0 |

**Notes**

- **Role mapping on mobile:** posts and chat should use **body-sm (17px)**, which equals the iOS default body size of 17pt (Apple HIG above). Keep `body` (19px) for long reading.
- **Native platform scaling:** native apps should scale these values with Dynamic Type on iOS and `sp` on Android, which Spectrum requires (https://spectrum.adobe.com/foundations/typography/typography-system).
- **Spectrum's native iOS table differs.** It uses the desktop numbers, e.g. Heading XL 36 and Body M 16, with automatic line height. Decide whether native apps follow that table or this large-scale ramp (§11).

---

## 4. Space, size, shape, depth and layout

### 4.1 Spacing scale

- The scale is a geometric progression, not linear, rounded to familiar numbers so it feels like an 8px grid. Steps should be perceptually even. Spectrum notes that a 72px versus 80px difference is barely visible (https://spectrum.adobe.com/foundations/layout-and-structure/spacing/layout-spacing).
- **Values:** 1, 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, (56), 64, 80 and 96px (full table in §10.2).
- Spacing tokens are single values; they don't change with platform scale (https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/layout.json). Component-internal tokens do scale.
- **Principles** (https://spectrum.adobe.com/foundations/layout-and-structure/spacing/overview):
  - Relational: proximity signals relationship.
  - Proportional: separate scales for layout and component spacing.
  - Perceptual.
  - More negative space means calmer, more focused screens.

### 4.2 Component spacing and density

Source: https://spectrum.adobe.com/foundations/layout-and-structure/spacing/component-spacing

- Layout spacing applies between components, patterns and regions. Component spacing applies inside a component. The two scale at different rates.
- **Density:** move every spacing token one step down for compact, or one step up for spacious. For example, compact 8px, regular 12px, spacious 16px.
  - In collections (lists, tables) density changes only the gaps.
  - In containers (cards, toolbars) it changes all padding.
  - Basic controls have no density variants.
- **Container padding** (https://spectrum.adobe.com/foundations/layout-and-structure/containers):

  | Padding | Use |
  |---|---|
  | 8px | XS cards |
  | 12px | High-density panels, small cards |
  | 16px | Medium panels and cards |
  | 24px | Low-density panels, large cards, mobile dialogs |
  | 32px | Desktop dialogs |
  | 40px | Takeover dialogs |

### 4.3 Platform scale, control sizes and touch targets

- **Two scales:**
  - **Medium** for desktop.
  - **Large** for mobile and touch.
  - Spectrum Web Components switches them with `scale="medium|large"` (https://opensource.adobe.com/spectrum-web-components/tools/styles/).
  - React Spectrum S2 chooses automatically. It sets `--s2-scale: 1` and a 14px base, which become **1.25** and **17px** under the media query `not ((hover: hover) and (pointer: fine))` (https://raw.githubusercontent.com/adobe/react-spectrum/main/packages/@react-spectrum/s2/src/page.macro.ts).
  - Components with their own t-shirt size still follow the page scale (https://developer.adobe.com/express/add-ons/docs/guides/learn/how-to/tutorials/spectrum-workshop/part3).
- **Control heights**, `base-height-*` (medium / large) (https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/layout.json):

  | Size | Medium | Large |
  |---|---|---|
  | XS | 20 | 26 |
  | S | 24 | 30 |
  | **M (default)** | **32** | **40** |
  | L | 40 | 50 |
  | XL | 48 | 60 |
  | 2XL | 56 | 70 |
  | 3XL | 64 | 80 |

- **Gap between text and icon** (`text-to-visual`): 6px on medium and 8px on large for M controls. The full range is 5–9px and 7–11px.
- **Touch targets:**
  - Spectrum publishes **no** minimum; I found none in the docs or tokens. Its large M control is 40px, which is smaller than platform guidance.
  - Platform guidance:
    - Apple: default 44×44pt, minimum 28×28pt (https://developer.apple.com/tutorials/data/design/human-interface-guidelines/accessibility.json).
    - Android: at least 48×48dp (https://developer.android.com/guide/topics/ui/accessibility/apps).
    - WCAG 2.5.8 (AA): at least 24×24 CSS px (https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html).
    - WCAG 2.5.5 (AAA): 44×44 (https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced.html).
  - **Beacon choice:** keep Spectrum's visual sizes but extend hit areas to 44pt on iOS, 48dp on Android, and 44px on touch web. Never go below 24px with a pointer.

### 4.4 Corner radius

Source: https://spectrum.adobe.com/foundations/styles/object-styles/rounding. Tokens: https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/layout.json

- Round corners are the rule. Square corners are reserved for precision, e.g. the fill of a slider or progress bar.
- Radii follow the same Major Second scale as type.

| Style | Token | Value | Used for |
|---|---|---|---|
| Small | `corner-radius-small-default` | 4px | Checkbox, in-field button |
| Medium (default) | `corner-radius-medium-default` | 8px | Most components, XS and S cards |
| Large | `corner-radius-large-default` | 10px | M and L cards, panels, toolbars, select boxes |
| Extra-large | `corner-radius-extra-large-default` | 16px | Dialogs |
| Full | no token; height ÷ 2 | pill | Buttons, avatars, floating action button, search field |

- **Primitive scale:** 0, 3, 4, 5, 6, 7, 8, 9, 10, 16px. Some sizes have their own radius, e.g. medium-size-S 7px and medium-size-XL 10px.
- **Nesting:** inner radius = outer radius − gap, which also applies to focus rings. Smaller objects get smaller radii. Adjust by eye when the gap is large rather than forcing the formula.
- **iOS:** use Apple's continuous corners and concentric shapes.
- React Spectrum S2 names the radii `none`, `sm`, `default`, `lg`, `xl`, `full` and `pill` (https://raw.githubusercontent.com/adobe/react-spectrum/main/packages/@react-spectrum/s2/style/spectrum-theme.ts).

### 4.5 Elevation and drop shadows

Source: https://spectrum.adobe.com/foundations/styles/object-styles/drop-shadow

- **Four shadows:**
  - **Emphasized:** a raised container that needs attention. Use sparingly.
  - **Emphasized hover:** the whole interactive container is hovered.
  - **Elevated:** menus, popovers, tooltips and floating panels.
  - **Dragged:** applied while dragging.
- Containers have no shadow by default.
- **No shadow behind a dialog**, because the scrim already creates depth.
- In dark theme, elevated components also get a border.
- **Composition:** each shadow has three layers.
  - Key: defines the edge.
  - Transition: smooths the step between key and ambient.
  - Ambient: sets depth.
  - All layers use x = 0 and spread = 0, on black.
  - Dark opacities are **3×** the light values.
  - CSS values are in §10.2.
- **Scrim:** black at 40% in L and 60% in D (`overlay-opacity`) (https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/color-aliases.json).
- **Discrepancy:** `layout.json` still holds older single-layer tokens, e.g. y 1/2/6px and blur 6/8/16px with `drop-shadow-color-100/200/300`. The website's three-layer spec is newer and is what I used.

### 4.6 Borders and dividers

Source: https://spectrum.adobe.com/foundations/styles/object-styles/border-width

- **Widths:** `border-width-100` 1px, `border-width-200` 2px, `border-width-400` 4px.
  - **2px is the default:** bordered controls such as checkbox, radio, switch and outlined button use it, and so does the focus ring.
  - **1px** is for dense patterns such as tables and accordions.
  - Spectrum gives no use case for 4px.
- Use borders only when necessary. Prefer space and section titles. Keep one width across the UI, and change thickness only to signal state (focus, selection).
- **Dividers** separate action groups, e.g. global actions from view actions.
  - Square ends when the divider runs edge to edge.
  - Round ends when it has gaps.
- A full-width vertical divider can separate large panel sections (https://spectrum.adobe.com/foundations/layout-and-structure/containers).

### 4.7 Containers

Source: https://spectrum.adobe.com/foundations/layout-and-structure/containers

- **Four ways to separate a container**, from most to least emphasis:
  1. Drop shadow (emphasized).
  2. Background colour (the default).
  3. Border.
  4. Space alone.
- Containers in a group share one intent. Generally only one group per page is emphasised.
- Interactive emphasised containers get the hover shadow on hover and the dragged shadow while dragging.
- The app frame's content area uses a subtle shadow to separate it from navigation.

### 4.8 Layout, app frame and breakpoints

- **App frame (browsing context):**
  - A **header** with brand, global actions, search and the user, **56px high**. It is required.
  - An optional **side navigation**, holding workflow categories with icons on first-level items. Labels can show or hide.
  - The **content area**.
  - There should be one primary call to action in the header; combine the rest into a menu.
  - Add a skip-to-content link as the first stop when tabbing.
  - Sources:
    - https://spectrum.adobe.com/foundations/app-frame/overview
    - https://spectrum.adobe.com/foundations/app-frame/header-browsing-context
- **Side navigation** (https://spectrum.adobe.com/foundations/app-frame/side-navigation-browsing-context):
  - Minimum expanded width depends on nesting depth: 160px for one level, 200px for two, 240px for three.
  - The default width fits the longest label, which allows for translation.
  - It collapses either to icons only or to hidden.
  - Below **768px** it becomes an overlay opened from the header's hamburger. 768px is the recommended starting point; product teams choose their own breakpoint.
  - Selected item: grey-800 bar, bold label.
  - Only one toggle control: hamburger or panel button, never both.
- **Breakpoints** in React Spectrum S2, all `min-width` (https://raw.githubusercontent.com/adobe/react-spectrum/main/packages/@react-spectrum/s2/style/spectrum-theme.ts):

  | Name | Width |
  |---|---|
  | xs | 480px |
  | sm | 640px |
  | md | 768px |
  | lg | 1024px |
  | xl | 1280px |
  | 2xl | 1536px |

- **Minimum width:** support page widths down to 320px (https://spectrum.adobe.com/foundations/inclusivity/inclusive-design).
- **Content area** (https://spectrum.adobe.com/foundations/app-frame/content-area-browsing-context):
  - The page scrolls as one unit; sections don't scroll separately.
  - Put the most important content first and plan how sections reflow.
  - Gradients may appear only as a content-area background, at most one per page.
- **Unverified:** Spectrum's pages on grids, columns, gutters and margins are placeholders. I found no S2 column-grid specification.

---

## 5. Motion

**Principles** (https://spectrum.adobe.com/foundations/motion/overview)

- **Intentional:** motion guides attention, shows relationships and confirms actions, without distracting.
- **Tactile:** motion accelerates and decelerates with believable momentum.
- **Inclusive:** motion respects user preferences and stays usable when reduced or off.

**Durations by attention level** (https://spectrum.adobe.com/foundations/motion/motion-fundamentals)

| Attention | Duration | Typical use |
|---|---|---|
| Low | 0–160ms | Hover, press, toggle, selection |
| Medium | 160–220ms | Tooltips, menus, popovers, accordions |
| High | 220–500ms | Dialogs, panels, layout changes |
| Extra | 500ms+ | Branded or illustrative moments only |

- Most interface motion falls between 100 and 300ms, and UI motion stays at or under 500ms.
- Use the short end for frequent actions and exits, and the long end for large distances or rare moments.
- Actions repeated hundreds of times should feel almost instant.

**Easing** (same source)

| Easing | Curve | Use | Suggested duration |
|---|---|---|---|
| Ease-out | `cubic-bezier(0, 0, 0.4, 1)` | Entrances, feedback | 220ms |
| Ease-in | `cubic-bezier(0.5, 0, 1, 1)` | Exits that leave the screen | 190ms |
| Ease-in-out | `cubic-bezier(0.45, 0, 0.4, 1)` | Moving or resizing on screen, reordering, expand and collapse | 300ms |
| Linear | none | Looping loaders, plain opacity or colour changes | n.a. |

- Elements that move together, such as a dialog and its scrim, share one curve.
- Native apps should use platform springs tuned so they settle without visible bounce, close to these durations.

**Duration tokens**

- The S2 token package has no motion tokens; none of its 91 files covers motion (https://github.com/adobe/spectrum-design-data/tree/main/packages/tokens/src).
- The older Spectrum global tokens define 0, 130, 160, 190, 220, 250, 300, 350, 400, 450, 500, 1000 and 2000ms, with the same three curves (https://app.unpkg.com/@react-spectrum/theme-dark@3.5.10/files/dist/spectrum-global.00695d7a.css.map).
- S2's suggested 220, 190 and 300ms values sit on that ladder.

**What to animate** (https://spectrum.adobe.com/foundations/motion/motion-fundamentals, https://spectrum.adobe.com/foundations/motion/motion-behaviors)

- **Opacity:** pair it with a small scale or position change.
- **Scale:** start at about 95%, **never from 0**.
- **Position:** move a short distance from the origin, e.g. from the trigger or the attached edge. Reverse the same path on exit.
- **Colour:** use it for state changes, always with another cue.
- **Rotation:** rarely, mainly for icons and loaders.
- Animate only what is needed, with few properties at once.
- Exits are simpler and faster than entrances.
- **Never block the user.** Motion must be interruptible. When reversed, an element animates from where it is, without jumping.
- Microinteractions (hover, press, focus, toggle, validation, drag feedback) use the smallest change that reads, short and with ease-out.

**Choreography** (https://spectrum.adobe.com/foundations/motion/choreography)

- One element or group leads each transition.
- **Simultaneous:** for parts of one unit.
- **Sequential:** for cause and effect, e.g. the dialog before its content. Keep it short and let users act before it finishes.
- **Staggered:** for related items such as results or thumbnails. Use short delays and a short total. Animate long lists as one group.
- Spectrum gives no numbers for any of these.
- **Beacon choice:** stagger steps of 20–30ms, capped at about 150ms in total. This is approximate.

**Accessibility** (https://spectrum.adobe.com/foundations/motion/motion-accessibility)

- **Follow the operating system's reduced-motion setting:**
  - Web: `prefers-reduced-motion`.
  - iOS: `accessibilityReduceMotion`.
  - Android: `areAnimatorsEnabled()`.
  - Consider an app-level setting as well.
- **What reduced motion means:**
  - Reduced motion does not mean no feedback. Swap movement, scale and rotation for a short fade.
  - Staggered and sequential motion becomes one fade.
  - Motion already running must respond if the setting changes mid-session.
- **Hard limits:**
  - Anything that autoplays for more than **5 seconds** needs pause, stop or hide (WCAG 2.2.2).
  - Never more than **3 flashes per second** (WCAG 2.3.1).
  - Don't pulse or flash saturated red, even for errors.
- **Defensive motion:**
  - Every loop has a time or repeat limit, after which it shows a static message with a next step such as retry.
  - Loaders stop and show an error instead of spinning forever.
- **Keep motion close to the focus point and away from text you are reading** (https://spectrum.adobe.com/foundations/inclusivity/inclusive-design).

---

## 6. Iconography and illustration

### 6.1 Icon style

Source: https://spectrum.adobe.com/foundations/icons-and-illustrations/icon-fundamentals

- **Grid and stroke:**
  - 20px canvas.
  - One **1.5px** stroke for the whole set, aligned to quarter pixels.
  - Built from three key shapes: square, circle and wide rectangle.
- **Shape:**
  - Rounder corners: angled corners get a 1.5px rounding.
  - Round line caps.
  - Pointed corners only where the metaphor needs them (https://spectrum.adobe.com/foundations/icons-and-illustrations/using-icons).
- **Style:**
  - Outline is the default.
  - Fill and stroke are combined only to clarify meaning, e.g. a filled favourite star.
  - Duotone is rare, used for flip, exclusion, transition or speed.
- **Colour:** mostly monochrome. Colour appears in status badges.
- **Metaphors:**
  - Simple and accurate; overly detailed icons break down at small sizes.
  - Platform-standard icons, such as share, follow iOS and Android conventions.
- **Modifiers and badges:**
  - Modifiers sit bottom-right and notification dots top-right.
  - Outlined modifiers are the default. Filled badges only for add, remove, check, close and lock.
  - Don't mix in icons with other stroke weights or fills (https://spectrum.adobe.com/foundations/icons-and-illustrations/using-icons).

### 6.2 Sizes and pairing with text

- **React Spectrum S2 icon sizes:**

  | Size | px |
  |---|---|
  | XS | 14 |
  | S | 16 |
  | M | 18 |
  | L | 20 |
  | XL | 22 |

  Custom icons must be square with a 20×20 viewBox (https://react-spectrum.adobe.com/icons.md).
- **Workflow-icon tokens** (medium / large) (https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/layout.json):

  | Token | Medium | Large |
  |---|---|---|
  | 2XS | 12 | 14 |
  | XS | 14 | 16 |
  | S | 16 | 18 |
  | M | 18 | 24 |
  | L | 20 | 28 |
  | XL | 22 | 30 |
  | 2XL | 24 | 32 |

  React Spectrum's ×1.25 scaling would give 22.5px for M on touch. **This discrepancy is unverified.**
- **Labels next to icons** use **Medium** weight to balance the 1.5px stroke. For example, 14px Medium text sitting on the icon's baseline (https://spectrum.adobe.com/foundations/icons-and-illustrations/using-icons).
- **Icon-to-text gap:** `text-to-visual` (§4.3).
- **Contrast:** icons on colour fills need at least 3:1.

### 6.3 Illustration

Source: https://spectrum.adobe.com/foundations/icons-and-illustrations/illustration

- **Two styles:**
  - **Linear:** monochrome gray-800, i.e. #292929 in L and #DBDBDB in D. Low attention, so it can repeat. Use it for empty states, errors, drop zones and messages.
  - **Gradient:** brand colours with geometric shapes. High attention, **at most one per view**. Never for errors or critical messages, where its colours could read as status.
- **Sizes:** S 48, M 96 and L 160px.
- **Rules:**
  - Never scale, because stroke and radius are preset for each size.
  - Never recolour.
  - Never build custom illustrations; Adobe forbids this for its own products.
- **Beacon:**
  - We cannot use Adobe's illustrations, product gradients or brand shapes.
  - Commission an original linear set on the same principles: 1.5px line, rounded, three fixed sizes, gray-800 line.
  - Optionally add a small set of gradient "moment" illustrations in Beacon's own brand colours.

### 6.4 Licensing (open)

- The `@react-spectrum/s2` package declares Apache-2.0 and includes the icons (https://raw.githubusercontent.com/adobe/react-spectrum/main/packages/@react-spectrum/s2/package.json). I found no separate licence for the icon artwork.
- **Get a legal check before shipping Spectrum icons in Beacon.** Otherwise use an open-source outline set tuned to a 20px grid with a 1.5px stroke.

---

## 7. States

Source: https://spectrum.adobe.com/foundations/behavior/states, unless noted.

- **Colour change is the main way to show state.** The user-driven sequence is **default → hover → down (pressed) → keyboard focus**. Selected, disabled and dragged are small style options.
- **Hover:** one step stronger in colour.
  - React Spectrum S2 implements hover, focus and pressed by moving to the **next step** on the same ramp, e.g. gray-100 → gray-200 or gray-800 → gray-900 (https://raw.githubusercontent.com/adobe/react-spectrum/main/packages/@react-spectrum/s2/style/spectrum-theme.ts).
  - Accent: blue-900 → blue-1000 in L, blue-800 → blue-700 in D (§10.2).
  - Interactive containers use the emphasized-hover shadow instead.
- **Down / pressed:** some S2 components shrink slightly instead of changing colour, a "pressed-in" effect.
  - React Spectrum S2 applies `perspective(max(height, width ÷ 3, 24px)) translate3d(0, 0, −2px)`. For a 48px-high button this looks like a scale of about 0.96 (https://raw.githubusercontent.com/adobe/react-spectrum/main/packages/@react-spectrum/s2/src/pressScale.ts).
  - The motion guidance lets 95% scale reinforce a pressed state.
- **Keyboard focus:**
  - A **2px** ring (`focus-indicator-thickness`) with a **2px** gap (`focus-ring-gap`), in `focus-indicator-color`, which is blue-800: #4B75FF in L and #4069FD in D (https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/layout.json, https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/color-aliases.json).
  - Ring radius = component radius + gap.
  - Show it only for keyboard focus.
  - In forced-colours mode, React Spectrum S2 switches the ring to the system `Highlight` colour.
  - Over colour or images, use `static-white-focus-indicator-color` or `static-black-focus-indicator-color`.
  - The ring meets WCAG 2.4.13's 2px-perimeter benchmark (https://www.w3.org/WAI/WCAG22/Understanding/focus-appearance.html).
- **Selected:**
  - Default is **neutral**: a gray-800 fill, or an inverted style in navigation.
  - An **accent** (emphasised) option suits narrow contexts, such as one clear call to action or a dialog.
  - Panels with many equal control groups use non-emphasised selection.
  - In React Spectrum S2, ToggleButton exposes `isEmphasized` (https://react-spectrum.adobe.com/ToggleButton.md).
- **Emphasised vs non-emphasised:** an extension of attention hierarchy (§1.2).
- **Quiet:**
  - ActionButton and ToggleButton have `isQuiet` variants, a lower-attention style without the default fill. Spectrum suggests action buttons for task options that shouldn't draw attention (https://react-spectrum.adobe.com/ActionButton.md).
  - The S2 pages I read don't describe the quiet look in detail. **Unverified:** whether the background appears only on hover.
- **Disabled:**
  - Muted grey: text and graphics `disabled-content-color` (gray-400), fill `disabled-background-color` (gray-100), border `disabled-border-color` (gray-300).
  - Disabled controls are exempt from contrast rules.
  - S2 keeps the field outline visible when a field is disabled.
- **Invalid:**
  - `negative-border-color-default`, which is red-900, plus an icon and a message (§2.6).
  - Hover and focus move to red-1000 (https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/color-aliases.json).
- **Pending** (React Spectrum S2 Button):
  - The button stays focusable but ignores press.
  - After about 1 second a spinner replaces the label, and the state is announced to screen readers (https://react-spectrum.adobe.com/Button.md).
- **Dragged:** the dragged shadow.

---

## 8. Accessibility and inclusive design

- **Targets:**
  - Spectrum treats WCAG 2.x AA as the floor (4.5:1 for text, 3:1 for non-text) and aims beyond it (§2.7, §1.3).
  - **Beacon choice:** WCAG 2.2 AA everywhere, plus AAA-style 44px touch targets and the 2px focus ring.
- **Users adjust; we respect their settings.**
  - Products should let users change contrast, colour, size and motion (https://spectrum.adobe.com/foundations/color/grays).
  - Respect system settings for large text, high contrast and captions.
  - Support Windows High Contrast / forced colours. Spectrum documents components in the high-contrast black theme (https://spectrum.adobe.com/foundations/inclusivity/inclusive-design).
- **Inclusive design practices** (https://spectrum.adobe.com/foundations/inclusivity/inclusive-design):
  - Expect errors: prevent them and give clear fixes.
  - Make targets large enough and label everything.
  - Support mouse, keyboard, pen, touch, voice and assistive technology.
  - Lay out pages responsively down to 320px.
  - **Every task must be possible with the keyboard alone, in a logical order**, including on tablets with keyboards.
  - Prefer common components and consistent shortcuts.
  - Test with disabled users.
  - Document accessibility features.
- **Structure and labels:**
  - Logical reading and tab order.
  - Persistent field labels; placeholders are not labels.
  - Native `label` first, otherwise `aria-label` or `aria-labelledby`.
  - Short alternative text for meaningful images. Decorative images get none.
  - Don't put "clear" or "reset" buttons on forms.
  - Let people save forms and come back.
  - Put keywords at the start of link text.
- **Motion:** see §5.
- **Text:**
  - Spectrum type and colour tokens.
  - One column, 50–75 characters per line.
  - Left-aligned, never justified.
- **Mobile:**
  - iOS Dynamic Type and Android `sp` must work.
  - Platform text contrast rules match WCAG (Apple: https://developer.apple.com/tutorials/data/design/human-interface-guidelines/accessibility.json; Android: https://developer.android.com/guide/topics/ui/accessibility/apps).
- **Placeholders:** Spectrum's own "Visual", "Assistive" and "Interaction" pages are empty, so screen reader and keyboard patterns must come from WAI-ARIA practice and the React Aria behaviours built into React Spectrum.

---

## 9. Content standards

### 9.1 Voice and tone

Sources: https://spectrum.adobe.com/content/voice-and-tone and https://spectrum.adobe.com/content/voice-framework

- **Decide first, then write.** Work out what people must understand, what choices and consequences to show, and what happens next.
- **Voice stays constant:**
  - **Clear:** plain words, one idea per sentence, consistent terms.
  - **Genuine:** no hype, and the product has no feelings.
  - **Concise:** no padding, no hedging.
  - **Upfront:** say what the system did, why, and where its limits are.
- **Tone shifts with the moment:**

  | Tone | Moment | Avoid |
  |---|---|---|
  | Instructive | Routine tasks | Pleasantries, forced enthusiasm |
  | Inviting | Discovery | Pressure, fear of missing out |
  | Affirming | Completion | Exaggeration |
  | Reassuring | Recovering from a system fault | Blame, vague apologies |
  | Supportive | High-stakes decisions | Downplaying, hidden consequences |

### 9.2 Grammar and mechanics

Source: https://spectrum.adobe.com/content/grammar-and-mechanics

- **Capitalisation:**
  - **Sentence case** for all UI text, including titles, buttons, menus and tabs.
  - Title case only for official names.
  - All caps only for acronyms and file extensions.
- **Punctuation:**
  - Full sentences end with a full stop. Headers, buttons, labels, toasts and alert titles don't.
  - Avoid exclamation marks, semicolons and emoji.
  - Write "and", not "&". Use the serial comma.
  - Ellipses only for truncation, progress, or a menu item that needs more input before it completes.
  - No colon at the end of form labels.
  - Mark required fields, not optional ones.
- **Pronouns and voice:**
  - "You" for the user.
  - "We" only for apologies after serious failures or when asking for feedback.
  - Singular "they".
  - Active voice by default; passive only to soften sensitive news.
- **Contractions** are fine, except in legal, payment and security text.
- **Numbers:**
  - Spell out zero to nine in running text; use numerals from 10 and for times and ranges.
  - Use "%", and thousands separators.
- **Time:**
  - Drop ":00", e.g. "9am".
  - Lowercase am/pm with no space before it; 24-hour time where the locale uses it.
  - Relative times: "just now", then "5 minutes ago".
  - Remaining time: "About 3 minutes remaining".
  - Show times in the user's own time zone.
  - **Beacon:** localise date and time formats per user locale. Spectrum's MM/DD/YYYY is a US default.

### 9.3 Labels and words

- **Buttons:** a verb plus a noun where needed, sentence case, no full stop, e.g. "Post", "Save changes".
- **Menus:** sentence case. Use the "more" icon, not a typed "…", for overflow menus.
- **Preferred words** (https://spectrum.adobe.com/content/in-product-word-list):

  | Use | Not |
  |---|---|
  | Select | Click, tap |
  | Turn on / turn off | Enable / disable, toggle |
  | Open | Launch |
  | Close | Quit |
  | Refresh | Reload |
  | OK | Got it |
  | Settings | Preferences |
  | Name | Title |
  | View | See |
  | Allow list / block list, descriptive names such as "Blocked users" | Whitelist / blacklist |
  | Primary / secondary | Master / slave |

- **Reading level:** aim for US grade 6 (Flesch-Kincaid).
- **Plain words:** "help", not "assist"; "buy", not "purchase".
- **Avoid idioms and symbols.**
- Spell out uncommon acronyms on first use.
- Sources: https://spectrum.adobe.com/content/language-and-inclusivity/writing-for-readability and https://spectrum.adobe.com/content/language-and-inclusivity/inclusive-ux-writing

### 9.4 Errors

Source: https://spectrum.adobe.com/content/writing-for-errors

- **The best error is the one prevented.** Use inline validation, constraints and automatic correction.
- **Structure:**
  1. What happened, in plain words.
  2. Why, only if it helps.
  3. How to fix it, with a clear action.
  - Error codes go last, and only if they help.
- **No blame, no jargon.**
  - Match tone to severity: matter-of-fact, then reassuring, then supportive.
  - Apologise only for serious failures such as data loss.
  - Use "we" for the system and "you" for the user.
- **One message per cause**, in generic wording without file names. Generic wording localises better.
- **Choosing a component:**

  | Component | Use |
  |---|---|
  | Help text | Hint for one field |
  | Inline alert | Several field errors |
  | Toast | Low-consequence notice, ideally with an action |
  | Alert banner | System-wide issues such as lost connection |
  | Alert dialog | Blocking errors that must be acknowledged. Use rarely. |

### 9.5 Empty states, onboarding and notifications

- **Empty states:**
  - Explain why the view is empty and show how to add the first item, with one action.
  - Use a linear illustration (https://spectrum.adobe.com/content/writing-for-onboarding, https://spectrum.adobe.com/foundations/icons-and-illustrations/illustration).
- **Onboarding:**
  - Tours and tutorials have fewer than 10 steps.
  - Start by setting expectations: outcome, number of steps, time.
  - Use inviting words ("try", "explore") rather than "lesson" or "course".
  - Use at most one technical term per sentence.
- **Notifications and toasts:** Spectrum has no dedicated page. Apply the grammar rules (no full stop in toasts, sentence case) and the error component choice above.
- **Alt text and visuals** (https://spectrum.adobe.com/content/language-and-inclusivity/writing-with-visuals):
  - Short, and describing what the image communicates.
  - Icon-only buttons are named by their action.
  - Never refer to colour.
- **People** (https://spectrum.adobe.com/content/language-and-inclusivity/writing-about-people):
  - Gender-neutral language. Respect pronouns.
  - Ask before using disability terms.
  - Collect personal data only when needed, with self-description and an opt-out.
  - Don't use AI to infer identity traits.

---

## 10. Beacon design language brief

### 10.1 Rules (testable)

1. **One high-attention element per view.**
   - At most one accent-filled (blue) control or emphasised group per screen.
   - Everything else is neutral grey.
   - Test: count `accent-background-*` fills per view; the count must be 1 or less.
2. **Accent blue is functional only.**
   - Use it for the primary action, links, selection controls, progress and the focus ring.
   - Never for headings, illustrations, large surfaces or decoration.
3. **Selection is neutral by default.** Selected items use the gray-800 fill or the inverted style. Accent selection only in narrowly scoped contexts.
4. **Never rely on colour alone.**
   - Every status colour comes with an icon and/or text.
   - Copy never refers to colour, as in "the red button".
5. **Contrast.**
   - All text: at least 4.5:1, or 3:1 at 24px+ regular or 18.5px+ bold.
   - Non-text UI (field borders, icons, focus ring): at least 3:1.
   - Both themes.
   - gray-600 meta text only on gray-25 or gray-50 in light theme; otherwise gray-700.
   - Notice (orange) fills always carry dark text.
6. **Tokens only.** No ad-hoc hex values, no colour functions or opacity tricks on tokens, and no sixth surface colour beyond base, layer 1, layer 2, elevated and pasteboard.
7. **Two themes, always.** Every screen and component is designed and tested in light and dark. Semantic tokens change step between themes; never hard-code a step.
8. **Shadows mean elevation.**
   - `elevated` for menus, popovers and tooltips. `dragged` while dragging.
   - `emphasized` for at most one container group per page.
   - No shadow under modals, where the scrim does the job.
   - Elevated surfaces get a 1px border in dark theme.
9. **Rounded by size.**
   - 4px checkbox, 8px default, 10px cards and panels, 16px dialogs.
   - Pills for buttons, avatars, search and tags.
   - Inner radius = outer radius − gap.
   - Square corners only for precision fills.
10. **Spacing from the scale.**
    - Only 1, 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 56, 64, 80 and 96px.
    - Density changes by exactly one step.
11. **Type from the ramp.**
    - Only §3.9 styles.
    - Switzer at 14px and above, Geist Mono at 11–12px.
    - Never 13px, never below 11px.
12. **Typography hygiene.**
    - Sentence case. No all-caps labels.
    - Underline only for links.
    - No justified text.
    - Body lines 50–75 characters, at most 80.
    - Numbers in tables right-aligned. Switzer digits are already equal-width; values in Geist Mono.
13. **Platform scale.**
    - Fine pointer: medium scale, with M controls 32px high.
    - Touch: large scale (×1.25), with M controls 40px high and 17px UI text.
14. **Hit areas.**
    - At least 44×44pt on iOS, 48×48dp on Android, 44×44px on touch web.
    - Never below 24×24px with a pointer.
    - Visual size may be smaller if the hit area is padded.
15. **Focus is always visible.**
    - Keyboard focus (`:focus-visible`) draws a 2px blue-800 ring with a 2px gap.
    - It is never removed or hidden behind sticky UI.
    - Forced-colours mode uses the system `Highlight` colour.
16. **Full state set.** Every interactive component specifies default, hover, pressed, focus-visible and disabled, plus selected, invalid and pending where they apply.
    - Hover: one step stronger.
    - Pressed: the next step, or a 2px press-in.
    - Disabled: gray-400 text, gray-100 fill, gray-300 border, no hover.
17. **Motion budget.**
    - UI transitions at or under 500ms, mostly 100–300ms.
    - Enter with ease-out at about 220ms.
    - Exit with ease-in at about 190ms; exits are faster than entrances.
    - Move or resize with ease-in-out at about 300ms.
    - Scale from 95%, never from 0.
    - Animations are interruptible.
    - One high-attention motion per view.
18. **Reduced motion.**
    - Follow the OS setting.
    - Movement becomes a short fade; staggers become one fade.
    - Every loop has a limit.
    - Nothing flashes more than 3 times per second.
    - Autoplay longer than 5 seconds has pause.
19. **One icon family.**
    - Outline style, 20px grid, 1.5px stroke, round caps.
    - Sizes 14/16/18/20/22px on desktop.
    - Monochrome unless the icon carries semantic meaning.
20. **Icon-only controls are named.** Every icon-only button has an accessible name (its action verb) and a tooltip on pointer devices.
21. **Icons and text pair in Medium.**
    - Labels next to icons use weight 500.
    - The gap is 6px on desktop and 8px on mobile for M controls.
22. **Illustrations.**
    - Linear style for empty, error and drop-zone states, sized 48, 96 or 160px only.
    - At most one colourful illustration per view, never on errors.
    - Original Beacon artwork only.
23. **Plain, honest copy.**
    - Sentence case. No full stops on buttons, headers or toasts.
    - No exclamation marks or emoji in UI chrome.
    - "You" for the user.
    - Buttons start with a verb.
    - Follow the word list (§9.3).
24. **Errors explain and fix.**
    - Say what happened, then how to fix it.
    - No blame. Error code last.
    - Inline help text for fields, toasts for minor issues, alert dialogs only for blocking issues.
    - Apologise only for serious failures.
25. **Layout.**
    - Header 56px.
    - Side navigation at least 160px wide when expanded; it becomes an overlay below 768px.
    - Reflow at 640, 768, 1024, 1280 and 1536px.
    - Works at 320px wide.
    - One reading column.
    - The page scrolls as one unit.

### 10.2 Token sheet

All colour values: aliases from https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/color-aliases.json, resolved with https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/color-palette.json, and converted to hex by me.

**Neutral (grey) scale**

| Token | L | D | Main roles |
|---|---|---|---|
| gray-25 | #FFFFFF | #111111 | Base background. L: layer 2 and elevated. D: pasteboard. |
| gray-50 | #F8F8F8 | #1B1B1B | Layer 1 |
| gray-75 | #F3F3F3 | #222222 | D: layer 2 and elevated |
| gray-100 | #E9E9E9 | #2C2C2C† | Secondary control fill, disabled fill, L subtle neutral fill, L pasteboard |
| gray-200 | #E1E1E1 | #323232 | Hover of secondary fill |
| gray-300 | #DADADA | #393939 | Field border, disabled border, track, D subtle neutral fill |
| gray-400 | #C6C6C6 | #444444 | Disabled text and graphics |
| gray-500 | #8F8F8F | #6D6D6D | L neutral graphic; D subdued neutral fill (non-text) |
| gray-600 | #717171 | #8A8A8A | Detail and meta text, D neutral graphic |
| gray-700 | #505050 | #AFAFAF | Subdued text, L subdued neutral fill |
| gray-800 | #292929 | #DBDBDB | Body text, neutral fill (primary and selected), icons |
| gray-900 | #131313 | #F2F2F2 | Headings and titles, neutral hover |
| gray-1000 | #000000 | #FFFFFF | Maximum contrast |

† The D value of gray-100 was read across a boundary between two fetch chunks of the token file. It is consistent with neighbouring steps, but re-check it against the file.

**Accent ramp (blue)**

| Step | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900 | 1000 | 1100 | 1200 | 1300 | 1400 | 1500 | 1600 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| L | #F5F9FF | #E5F0FE | #CBE2FE | #ACCFFD | #8EB9FC | #729EFD | #5D89FF | #4B75FF | #3B63FB | #274DEA | #1D3ECF | #1532AD | #10288C | #0C1F69 | #0E1843 | #070B1E |
| D | #0E173F | #0F1C52 | #0C2175 | #122D9A | #1A3AC3 | #2549E5 | #345BF8 | #4069FD | #5681FF | #6995FE | #7CA9FC | #98C0FC | #B5D5FD | #D5E7FE | #EEF5FF | #FFFFFF |

**Semantic colours**

| Role | Token | L | D |
|---|---|---|---|
| Accent fill (primary call to action) | `accent-background-color-default` | blue-900 #3B63FB | blue-800 #4069FD |
| Accent fill hover / pressed / key focus | `accent-background-color-hover`, `-down`, `-key-focus` | blue-1000 #274DEA | blue-700 #345BF8 |
| Accent text and links | `accent-content-color-default` (hover) | blue-900 #3B63FB (#274DEA) | blue-900 #5681FF (#6995FE) |
| Accent graphic | `accent-visual-color` | blue-800 #4B75FF | blue-900 #5681FF |
| Accent subtle fill | `accent-subtle-background-color-default` | blue-200 #E5F0FE | blue-300 #0C2175 |
| Informative | `informative-*` | same as accent | same as accent |
| Negative fill | `negative-background-color-default` (hover) | red-900 #D73220 (red-1000 #B72818) | red-800 #DF3422 (red-700 #CD2E1D) |
| Negative text and invalid border | `negative-content-color-default`, `negative-border-color-default` | red-900 #D73220 | red-900 #FC432E |
| Negative border hover / focus | `negative-border-color-hover`, `-focus`, `-key-focus` | red-1000 #B72818 | red-1000 #FF6756 |
| Negative graphic | `negative-visual-color` | red-800 #F03823 | red-900 #FC432E |
| Negative subtle fill | `negative-subtle-background-color-default` | red-200 #FFEBE8 | red-300 #571107 |
| Positive fill | `positive-background-color-default` (hover) | green-900 #05834E (green-1000 #036E45) | green-800 #068850 (green-700 #047C4B) |
| Positive text (Beacon choice: step 900, by analogy with negative) | n.a. | green-900 #05834E | green-900 #099D59 |
| Positive graphic | `positive-visual-color` | green-800 #079355 | green-900 #099D59 |
| Positive subtle fill | `positive-subtle-background-color-default` | green-200 #D7F7E1 | green-300 #003326 |
| Notice fill (**dark text**) | `notice-background-color-default` | orange-600 #FC7D00 | orange-900 #E06400 |
| Notice text (Beacon choice: step 900) | n.a. | orange-900 #C24E00 | orange-900 #E06400 |
| Notice graphic | `notice-visual-color` | orange-800 #D45B00 | orange-900 #E06400 |
| Notice subtle fill | `notice-subtle-background-color-default` | orange-200 #FFECCF | orange-300 #501B00 |
| Neutral fill (primary button, selected) | `neutral-background-color-default`, `-selected-default` | gray-800 #292929 | gray-800 #DBDBDB |
| Neutral fill hover / pressed | `neutral-background-color-hover`, `-down` | gray-900 #131313 | gray-900 #F2F2F2 |
| Neutral subdued fill | `neutral-subdued-background-color-default` | gray-700 #505050 | gray-500 #6D6D6D |
| Neutral subtle fill | `neutral-subtle-background-color-default` | gray-100 #E9E9E9 | gray-300 #393939 |
| Neutral graphic | `neutral-visual-color` | gray-500 #8F8F8F | gray-600 #8A8A8A |
| Focus ring | `focus-indicator-color` | blue-800 #4B75FF | blue-800 #4069FD |
| Disabled text / fill / border | `disabled-content-color`, `-background-color`, `-border-color` | #C6C6C6 / #E9E9E9 / #DADADA | #444444 / #2C2C2C / #393939 |
| Scrim | `overlay-color` + `overlay-opacity` | #000000 at 40% | #000000 at 60% |

The positive and notice text rows are Beacon choices: I did not find `positive-` or `notice-content-color` tokens in the parts of the file I read.

**Text colours** (https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/heading.json, body.json, detail.json, code.json)

| Role | Token | L | D |
|---|---|---|---|
| Headings and titles | `heading-color`, `title-color` = gray-900 | #131313 | #F2F2F2 |
| Body and code | `body-color`, `code-color` = gray-800 | #292929 | #DBDBDB |
| Subdued | `neutral-subdued-content-color-default` = gray-700 | #505050 | #AFAFAF |
| Detail and meta | `detail-color` = gray-600 | #717171 | #8A8A8A |

**Background layers**

| Layer | Token | L | D |
|---|---|---|---|
| Base | `background-base-color` | #FFFFFF | #111111 |
| Layer 1 | `background-layer-1-color` | #F8F8F8 | #1B1B1B |
| Layer 2 | `background-layer-2-color` | #FFFFFF | #222222 |
| Elevated (+ shadow) | `background-elevated-color` | #FFFFFF | #222222 |
| Pasteboard | `background-pasteboard-color` | #E9E9E9 | #111111 |

**Spacing** (https://spectrum.adobe.com/foundations/layout-and-structure/spacing/layout-spacing; the same values for both scales)

| Token | 25 | 50 | 75 | 85 | 100 | 200 | 300 | 350 | 400 | 500 | 600 | 700 | 750* | 800 | 900 | 1000 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| px | 1 | 2 | 4 | 6 | 8 | 12 | 16 | 20 | 24 | 32 | 40 | 48 | 56 | 64 | 80 | 96 |

\*`spacing-750` (56px) appears on the website, but the token JSON only has `size-750` = 56px.

**Radii** (https://spectrum.adobe.com/foundations/styles/object-styles/rounding)

| Name | px |
|---|---|
| none | 0 |
| small | 4 |
| medium (default) | 8 |
| large | 10 |
| extra-large | 16 |
| full | height ÷ 2 |

**Borders:** 1px (dense), 2px (default and focus), 4px (https://spectrum.adobe.com/foundations/styles/object-styles/border-width).

**Shadows** (https://spectrum.adobe.com/foundations/styles/object-styles/drop-shadow; CSS assembled by me from the published layers)

| Token | L | D |
|---|---|---|
| `emphasized` | `0 0 1px rgb(0 0 0/.08), 0 1px 4px rgb(0 0 0/.04), 0 2px 8px rgb(0 0 0/.08)` | `0 0 1px rgb(0 0 0/.24), 0 1px 4px rgb(0 0 0/.12), 0 2px 8px rgb(0 0 0/.24)` |
| `emphasized-hover` and `elevated` | `0 0 2px rgb(0 0 0/.12), 0 2px 6px rgb(0 0 0/.04), 0 4px 12px rgb(0 0 0/.08)` | `0 0 2px rgb(0 0 0/.36), 0 2px 6px rgb(0 0 0/.12), 0 4px 12px rgb(0 0 0/.24)` |
| `dragged` | `0 0 6px rgb(0 0 0/.16), 0 6px 8px rgb(0 0 0/.04), 0 12px 16px rgb(0 0 0/.08)` | `0 0 6px rgb(0 0 0/.48), 0 6px 8px rgb(0 0 0/.12), 0 12px 16px rgb(0 0 0/.24)` |

**Motion**

- Curves from https://spectrum.adobe.com/foundations/motion/motion-fundamentals; duration ladder from the older Spectrum global tokens (§5).
- **Durations:**

  | Token | ms |
  |---|---|
  | 0 | 0 |
  | 100 | 130 |
  | 200 | 160 |
  | 300 | 190 |
  | 400 | 220 |
  | 500 | 250 |
  | 600 | 300 |
  | 700 | 350 |
  | 800 | 400 |
  | 900 | 450 |
  | 1000 | 500 |
  | 2000 | 1000 |
  | 4000 | 2000 |

- **Curves:**
  - Ease-out: `cubic-bezier(0, 0, 0.4, 1)`.
  - Ease-in: `cubic-bezier(0.5, 0, 1, 1)`.
  - Ease-in-out: `cubic-bezier(0.45, 0, 0.4, 1)`.
  - Linear: `linear`.
- **Defaults** (Beacon choice):

  | Motion | Duration | Curve |
  |---|---|---|
  | Hover and press | 130ms | ease-out |
  | Tooltip, menu, popover in | 160–220ms | ease-out |
  | Tooltip, menu, popover out | 130ms | ease-in |
  | Dialog or sheet in | 220–300ms | ease-out |
  | Dialog or sheet out | 190ms | ease-in |
  | Layout move or resize | 300ms | ease-in-out |
  | Reduced motion | 130–190ms | opacity only |

**Focus ring:** 2px solid `focus-indicator-color`, 2px offset, radius = component radius + 2px, `Highlight` in forced colours (https://raw.githubusercontent.com/adobe/spectrum-design-data/main/packages/tokens/src/layout.json).

**Sizes**

- Control heights, M: 32px medium, 40px large.
- Full ladder: 20/24/32/40/48/56/64 medium and 26/30/40/50/60/70/80 large.
- Icons: 14/16/18/20/22px on desktop.
- Header: 56px.
- Side navigation: at least 160px wide.

**Minimum touch target** (Beacon choice; Spectrum has none):

| Platform | Minimum |
|---|---|
| iOS | 44×44pt |
| Android | 48×48dp |
| Touch web | 44×44px |
| Pointer web | 24×24px (absolute floor) |

---

## 11. Open questions and unverified items

1. **13px gap and mobile meta size.** Keeping Geist Mono roles fixed at 12px on mobile (§3.9) keeps identity consistent but makes the jump to 17px body larger. The alternative is to switch detail roles to Switzer 15px on touch. **Decision needed.**
2. **Code at 14px and above.** The font rule puts code at 12px (Geist Mono). Should code blocks or inline code inside 16px body text be allowed Geist Mono at 14px as an exception?
3. **Switzer weight and size.**
   - Spectrum's ExtraBold (800) headings may look heavy in Switzer below 20px.
   - Switzer may also look larger than Adobe Clean at the same size (Spectrum notes Adobe Clean renders small).
   - Review a rendered specimen; fall back to 700 for heading-xs and heading-sm if needed.
4. **Native type ramp.** Spectrum's native iOS table uses desktop-like sizes (e.g. Heading XL 36, Body M 16) with Dynamic Type, while this document gives the 1.25× large scale. Pick one for the iOS and Android apps.
5. **Accent colour.**
   - Keep Spectrum blue as Beacon's accent, or re-key a Beacon brand hue?
   - If re-keyed, regenerate it with Leonardo against the same contrast targets: about 3:1 at 700 and 4.5:1 or more at 900.
6. **Icon and illustration licensing.**
   - The S2 icons ship in an Apache-2.0 package but are Adobe artwork. Legal check needed.
   - Adobe illustrations and brand gradients are off-limits.
7. **UI English variant.** Spectrum writes US English, but the organisation writes British English. Choose en-GB or en-US for UI strings.
8. **No published values in Spectrum for:**
   - Minimum touch target (§4.3).
   - Column grid, gutters and margins (§4.8).
   - Stagger and choreography timings (§5).
   - Accessibility rules for data visualisation (§2.8).
   - The quiet-variant visual (§7).
9. **Spectrum pages that are empty placeholders** (checked today):
   - `/foundations/behavior/feedback`
   - `/foundations/behavior/interaction`
   - `/foundations/inclusivity/visual`
   - `/foundations/inclusivity/assistive`
   - `/foundations/system/theming`
   - `/foundations/system/layout`
   - `/foundations/system/elevation`
   - `/foundations/composition/surface`
   - `/foundations/composition/density-and-rhythm`
   - `/foundations/visual-language/expression`
10. **Source inconsistencies noted:**
    - Shadows: the website's three-layer spec differs from the single-layer tokens in `layout.json`.
    - `spacing-750`: on the website, missing from the token JSON.
    - Hue names: the site's prose differs from the tokens.
    - Android Title weight: Regular in the prose, SemiBold in the table.
    - Mobile icon M: 24px token versus 22.5px React Spectrum scaling.
    - One contrast example on the colour page has its pass/fail icons swapped.
11. **Values to re-check:**
    - gray-100 dark (#2C2C2C), read across two fetch chunks.
    - Geist Mono metrics, which I couldn't read because the font is WOFF2-only.

---

## 12. Sources (all accessed 30 December 2026)

- **Spectrum Hub:**
  - https://spectrum.adobe.com/ and its sitemap, https://spectrum.adobe.com/sitemap.xml
  - Getting started: https://spectrum.adobe.com/getting-started/whats-new, https://spectrum.adobe.com/getting-started/introduction, https://spectrum.adobe.com/getting-started/principles
  - Foundations index: the pages under `/foundations/` cited inline, covering attention hierarchy, colour, typography, spacing, containers, object styles, motion, states, icons and illustration, inclusivity, design tokens, app frame and brand
  - Content: the pages under `/content/` cited inline, covering voice and tone, voice framework, grammar and mechanics, errors, onboarding, word list, and language and inclusivity
- **Token data (Apache-2.0)**, https://github.com/adobe/spectrum-design-data (formerly https://github.com/adobe/spectrum-tokens). Files under `packages/tokens/src/`:
  - `color-palette.json`
  - `semantic-color-palette.json`
  - `color-aliases.json`
  - `layout.json`
  - `typography.json`
  - `heading.json`, `title.json`, `body.json`, `detail.json`, `code.json`
- **React Spectrum S2:**
  - Docs: https://react-spectrum.adobe.com/style-macro, https://react-spectrum.adobe.com/styling.md, https://react-spectrum.adobe.com/getting-started.md, https://react-spectrum.adobe.com/icons.md, https://react-spectrum.adobe.com/Button.md, https://react-spectrum.adobe.com/ActionButton.md, https://react-spectrum.adobe.com/ToggleButton.md
  - Source files under `packages/@react-spectrum/s2/` in https://github.com/adobe/react-spectrum: `style/spectrum-theme.ts`, `src/page.macro.ts`, `src/pressScale.ts` and `package.json` (version 1.9.0)
- **Other Adobe:**
  - https://opensource.adobe.com/spectrum-web-components/tools/styles/
  - https://opensource.adobe.com/react-spectrum-charts/s2/docs/docs/guides/color-palettes
  - https://opensource.adobe.com/react-spectrum-charts/s2/docs/docs/guides/colors-and-theming
  - https://adobe.design/ideas/introducing-spectrum-2
  - https://adobe.design/ideas/reinventing-adobe-spectrum-s-colors
  - https://developer.adobe.com/express/add-ons/docs/guides/learn/how-to/tutorials/spectrum-workshop/part3
  - The older global tokens via https://app.unpkg.com/@react-spectrum/theme-dark@3.5.10/files/dist/spectrum-global.00695d7a.css.map
- **Standards and platforms:**
  - W3C: https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html, https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html, https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html, https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced.html, https://www.w3.org/WAI/WCAG22/Understanding/focus-appearance.html
  - Apple HIG accessibility: https://developer.apple.com/design/human-interface-guidelines/accessibility, read via its JSON at https://developer.apple.com/tutorials/data/design/human-interface-guidelines/accessibility.json
  - Android: https://developer.android.com/guide/topics/ui/accessibility/apps
- **Local:** font metrics and features read from `fonts/Switzer_Complete/Fonts/TTF/Switzer-Variable.ttf` in this repository.
