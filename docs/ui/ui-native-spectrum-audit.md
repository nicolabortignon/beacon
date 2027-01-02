# `packages/ui-native` against Spectrum 2: audit

Aston, 2027-01-01. This audit does for the native kit what §6 of the playbook (`docs/ui/spectrum-playbook.md`) does for the web app, in the same format. IDs are `N1`, `N2`, … so they don't clash with the web's `A1`…. Section numbers (§) are the playbook's, and `Use instead` points to its §3 component entries and §4 patterns. This version reformats the first one (`81a0c23`, with a foundations table, a component table, missing components and a migration list) and keeps all of its findings.

---

## Audit of the native kit (2027-01-01)

Scope:
- **What was read.** `packages/ui-native/src` and the tokens it uses (`packages/tokens/scripts/generate.ts`, `src/typography.ts`, the generated `src/generated/spectrum.ts`) on `develop` at `2200042` (v0.0.29; the kit hasn't changed since v0.0.27, `6d298b2`). Also the chat blocks and Avior's kit changes on `feature/avior-chat-mobile` at `aa36c71`, which aren't on develop yet; rows marked *(Avior)* cite that branch. The app's own components (`apps/mobile/src/`) appear where they stand in for a kit piece.
- **Paths.** Kit paths are relative to `packages/ui-native/src/`.
- **Sources.** `@react-spectrum/s2` 1.9.0 and `@adobe/spectrum-tokens` 15.9.1 (the versions in `package-lock.json`), the playbook, and `docs/research/spectrum-foundations.md` (cited as "foundations §n").
- **Effort.** **S** under an hour, **M** up to a day, **L** more.
- **Justified** means a documented gap that should stay, with its reason: Beacon's type rules, native hit areas, or platform conventions (native navigation, sheets, alerts, the system switch; `spectrum-implementation.md` §5).
- **Done** means committed on a branch that's on origin; the row names the branch and the commit. **In progress** means being built now but not yet pushed (2027-01-01).

**Overall:**
- **What's right.** The kit is built on the right foundations. Every colour, spacing step, radius, border width, shadow and font size comes from the generated Spectrum tokens, in light and dark, at the touch ("large") scale. Selection is neutral, never the accent. Pressed states move one step along the ramp. Button has S2's press-in scale and its one-second pending spinner. Tray moves on Spectrum's curves and fades instead when Reduce Motion is on. Accessibility goes further than S2's own: one label per row, queued announcements, and labels that wrap with Dynamic Type.
- **By component** (the first version's count): 5 faithful (Text, NotificationBadge, Meter, StatusLight, Tray), 15 with minor gaps, and 3 needing work (ActionButton, ProgressCircle, Avatar).
- **The biggest gaps:**
  - no keyboard focus ring (N6);
  - colour alone in two places (N7, N8);
  - icons that aren't S2's (N11);
  - ActionButton's anatomy (N12);
  - avatars without photos or stacks (N1, N5);
  - a platform spinner for progress (N15);
  - components the next features need: Picker, AvatarGroup, Image, determinate progress, ToggleButton, Toast, Skeleton and Card.
- **Status.** Of 52 items, 4 are done on Avior's branch, 7 are in progress and 6 are justified.

| # | Where | What's custom or off-guideline | Use instead | Effort |
|---|---|---|---|---|
| N1 | `Avatar.tsx:5` (every avatar in the kit and the app) | Initials only. No photo, no `isOverBackground` outline for stacks, and no disabled look (`theme.opacity` exists and is unused) | One native `PersonAvatar` with the same API as the web's (§4.6, the web's A1). It draws the photo through `expo-image` over the initials, and shows the initials while the photo loads and when it fails (Beacon's documented fallback). Adds `isOverBackground` and the disabled opacity | M |
| N2 | `NotificationListItem.tsx:69` (called from `apps/mobile/src/app/(tabs)/notifications.tsx:102`) | No actor ID is passed, so every notification avatar is grey, unlike the web and the rest of the app | An `actorId` passed to `Avatar`, for the person's hue (§4.6). **In progress** | S |
| N3 | `ChatThread.tsx:394` *(Avior)* | No author ID was passed, so every avatar in a chat thread was grey | **Done** on `feature/avior-chat-mobile` (`8eb0c06`): `messageAvatar()` passes the author's ID | S |
| N4 | `componentModel.ts:34` | `initials()` takes the first character of any script. Spectrum uses initials only for names in Latin script | A generic avatar (a neutral circle with S2's `User` icon) when the name has no Latin letters (§3.5 Avatar, §4.6, the web's A2). **In progress** | S |
| N5 | `ConversationListItem.tsx:75` *(Avior)*; `componentModel.ts:54` | No `AvatarGroup`. Group conversations show one grey circle, and seen-by and reaction faces (Canopus) have nothing to build on. Initials have a 14px floor, which doesn't fit below about 28px; S2's group sizes go down to 16 | A kit `AvatarGroup` (§3.5, §4.6 "Groups of people"): avatars overlap by a quarter of their size, each outlined in the container colour, with a `label` ("+12") and one accessible name ("Seen by Maya, Ben and 12 others"). Add a rule for 28px and below: one letter, or Geist Mono 12 | M |
| N6 | `themeModel.ts:91` (the theme carries `focusRing`; no component reads it) | No keyboard focus indicator anywhere. With an iPad keyboard, an Android keyboard or Switch Access, custom `Pressable`s show nothing on Android and only the system highlight on iOS (WCAG 2.4.7) | A shared focus wrapper that draws S2's ring (§2.7: 2px with a 2px gap, radius plus gap, `focus-indicator` colour) on keyboard focus only, on every kit pressable. **In progress** | M |
| N7 | `InlineAlert.tsx:27-28` | Notice and negative alerts share the alert triangle, so only colour tells them apart (§2.1 "Never colour alone") | S2's icons: `NoticeSquare` for notice, `AlertTriangle` for negative (§3.6 InlineAlert). **In progress** | S |
| N8 | `selectionControlModel.ts:50-51` | The Switch's off track is gray-300 with a white thumb, about 1.4:1 on white; WCAG 1.4.11 asks for 3:1. Disabled is gray-400 when on and gray-100 when off | S2's off switch (§3.4 Switch): a gray-25 track with a 2px gray-800 border and a gray-800 handle. Or a track at 3:1. **In progress** | S |
| N9 | `SelectionControls.tsx:98`; its call sites `apps/mobile/src/app/announcements/new.tsx:134` and `apps/mobile/src/components/engagement/PollBuilder.tsx:163` | The kit's Switch is the bare platform control (51×31pt on iOS) with no label. Each screen builds its own label row, and only the switch itself responds to a tap. That clears WCAG's 24px, but not the 44pt hit area every other kit control has (design doc decision 7; Martin's 44px rule) | A kit `Switch` that takes `label` and `description` and draws the row, as S2's Switch includes its label (§3.4). The row is at least `minTouchTarget` tall and the whole row toggles, as `ChoiceRow` does for Checkbox and Radio | S |
| N10 | `TextField.tsx:50,100-104`; `SearchField.tsx:32,35` | Both fields: the focus border is gray-800 (S2: gray-900). Help text is gray-600 (S2: `neutral-subdued`, gray-700) and stays the same colour when the field is disabled. An invalid field has a red border and message but no alert icon (S2 shows one in the field and beside the error). There's no necessity indicator, side label or character count (the chat composer counts on its own), and SearchField's start padding is 16 (S2: half the height). A search field without a visible label is fine: S2 allows it | §3.4 TextField and SearchField; §4.1, which says to mark only the minority of fields as required or optional. **In progress** | S |
| N11 | `Glyph.tsx:7`; the app's `apps/mobile/src/components/Icon.tsx:46`, `media/MediaIcon.tsx:33`, `engagement/EngagementIcon.tsx:16` | Hand-drawn icons: 7 kit glyphs (8 with Avior's `send`) and about 50 in the app. They follow S2's rules (20px grid, 1.5px stroke) but aren't S2's artwork, so icons differ between web and mobile | S2 workflow icons (§2.4). A script generates `react-native-svg` components from the S2 icons the web imports, credited in `NOTICE` as on the web; the licence check in foundations §6.4 applies as on the web. The app's sets move over screen by screen | M |
| N12 | `ActionButton.tsx:14` | A quiet circle with only an icon. S2's ActionButton is a rounded rectangle (8px radius at M) with an icon, a label or both, and an avatar slot. It's filled by default with `isQuiet` as an option, and comes in sizes XS to XL. It also has a disabled look (here the caller colours the icon), the press-in scale and `staticColor` | §3.1 ActionButton, drawn at its S2 size with the hit area kept at `minTouchTarget` | M |
| N13 | `ActionButton.tsx:14` (no selected state); the app's `apps/mobile/src/components/engagement/ReactionPicker.tsx:26` | No `ToggleButton`, `ToggleButtonGroup` or `ActionButtonGroup`, so reactions, follow and mute, and a formatting toolbar have nothing to build on | §3.1 ToggleButton (neutral selection, `isEmphasized` only in narrow contexts), ToggleButtonGroup and ActionButtonGroup | M |
| N14 | `buttonStyle.ts:48-51`; `Button.tsx:70,92,104` | Outline buttons are offered for accent and negative; S2 outlines only primary and secondary (a Spectrum 1 leftover). No icon slot, one size, and no `staticColor` for use over photos (the media viewer). The button stretches by default (`alignSelf: 'stretch'`), so callers wrap it. While pending it keeps its colours under a platform spinner, where S2 switches to the disabled colours. Horizontal padding is 24 (S2: half the height, 20 at 40px) | §3.1 Button. Remove the accent and negative outlines once call sites are checked. Add an icon slot, `staticColor`, an explicit `isFullWidth` and S2's pending look | M |
| N15 | `ActionButton.tsx:46-49` (also the Button's pending spinner, `Button.tsx:92`, and the chat's loading pill) | ProgressCircle is the platform `ActivityIndicator` in `neutral-subdued`. It has only the platform's two sizes, no determinate value and no `staticColor`, and it lives in the ActionButton file. There's no ProgressBar, though Canopus's photo upload and Bellatrix's attachments need determinate progress | §3.5 ProgressCircle (a blue-900 arc on a gray-300 track, S/M/L, determinate or indeterminate, static with Reduce Motion) and ProgressBar (accent fill); §4.2, and §4.10 for "Uploading… 40%" | M |
| N16 | `buttonStyle.ts:63` (used only at `Button.tsx:75`) | Only Button has the press-in scale. S2 also uses it on ActionButton, Checkbox, Radio, Switch, SegmentedControl, menu items, Card and TagGroup | §2.7 and §1.4 (pressed-in states): share `pressInScale` across the kit's pressables | S |
| N17 | `Badge.tsx:14,24`; `componentModel.ts:21-29` | Subtle fill only; S2's default is `bold`, and it also has `outline`. Subtle text uses the semantic content colour (S2: gray-1000). No accent and none of S2's categorical hues, which departments and tags could use. Radius 4 (S2: about 7). About 20px tall (S2's S is 24, 30 on touch). No icon slot or sizes. The Geist Mono 12 label is deliberate (§2.2) | §3.5 Badge: `fillStyle` bold, subtle and outline, plus categorical hues generated in `packages/tokens` (not blue or yellow, per Spectrum) | M |
| N18 | `InlineAlert.tsx:49`; `componentModel.ts:21-27` | Padding is 16 (S2: 24). Border colours are a step off: neutral is gray-500 (S2: gray-700), and positive and notice use step 800 (S2: 700). No `subtleFill` or `boldFill` | §3.6 InlineAlert | S |
| N19 | `Meter.tsx:42`; `StatusLight.tsx:30` | Both are otherwise faithful. Meter's label size doesn't follow `size`, and there's no side label or `staticColor`. StatusLight's S and M share `ui`, and L and XL share `uiLg` (S2 steps the font with each size); it has none of S2's categorical colours | §3.5 Meter and StatusLight | S |
| N20 | `SelectionControls.tsx:51-86`; `selectionControlModel.ts:21,35` | Checkbox and Radio have no invalid state, no indeterminate checkbox and no `isEmphasized` | §3.4 Checkbox and RadioGroup | S |
| N21 | `SelectionControls.tsx:76` (leaves the `radiogroup` to callers); the app's `apps/mobile/src/components/ChoiceList.tsx:21` | No RadioGroup or CheckboxGroup with a label, description and error | §3.4 RadioGroup and CheckboxGroup; §4.1. **In progress** (RadioGroup) | S |
| N22 | `SegmentedControl.tsx:38,42,60,67`; `segmentedControlModel.ts:29` | The track's radius is 10 (S2: 8, with a 10px selection). Pressing an unselected segment fills it gray-200, where S2 only darkens the text. The selection jumps; S2 slides it in 200ms ease-out, or not at all with Reduce Motion. No icons and no disabled state. The segments are tabs (buttons that say "tab, 1 of 2" on iOS) where S2's are a radio group; either is defensible, but the choice isn't written down | §3.2 SegmentedControl; §2.6 motion. Write the tabs-or-radio choice in the component's gap comment (§5.2) | S |
| N23 | the app's `apps/mobile/src/components/ChoiceList.tsx:21` | No Picker. Directory filters (Canopus slice 2), and later report reasons and settings, have nothing to use | §3.4 Picker in a native shape: a field-like button ("Department: All") that opens a Tray of options marked with N31's checkmark, with a label, a description per option and an error | M |
| N24 | `ListItem.tsx:33` | No selection (checkbox or highlight) and no disabled row | **Done** on `feature/avior-chat-mobile` (`f5291bd`): `selected` draws S2's checkbox and makes the row a checkbox for screen readers (§3.7 ListView, `selectionStyle="checkbox"`); `disabled` dims the row | S |
| N25 | `ListItem.tsx:18-22,64` | No actions slot (S2's `ActionMenu`) and no rich title (search's `HighlightedText`). The title is `neutral`, where S2's unselected label is `neutral-subdued`. Rows are 44 to 48 tall (S2's touch ListView: 50), which is fine | §3.7 ListView's slots (`ActionMenu`, `Text`); §4.4 | S |
| N26 | `ListItem.tsx:126` (ListGroup); `ChatThread.tsx:336` and `ChatComposer.tsx:100` *(Avior)* | Separators are `StyleSheet.hairlineWidth` (0.33 to 0.5pt) in gray-300: thinner than any Spectrum border, and faint on layer 1. ListGroup insets them by 16 (as in iOS Settings), where S2's ListView has full-width 1px dividers. There's no Divider | §3.3 Divider: a kit `Divider` (S 1px, M 2px, L 4px) for ListGroup, day separators and the composer's top edge | S |
| N27 | `Tag.tsx:20` *(Avior; the people chosen for a new chat)* | No tag for chosen items | **Done** on `feature/avior-chat-mobile` (`3ce88d6`, `7027796`): S2's removable tag (§3.4 TagGroup), one "Remove …" button whose hit area reaches `minTouchTarget` and which grows with larger text | S |
| N28 | the app's `apps/mobile/src/components/search/TypeFilter.tsx:21` | The search type filter is made of hand-built pills | §3.4 TagGroup with `selectionMode`, building on N27's Tag, once a second screen needs it | S |
| N29 | `AnnouncementBanner.tsx:68-69,92`; the app's `apps/mobile/src/components/media/LinkPreviewCard.tsx:26` | No kit Card. The banner is bespoke: a 1px gray-200 border, where S2's Card uses the `emphasized` shadow (secondary) or a 2px gray-100 ring (tertiary). Its "Announcement" eyebrow is plain text. Link previews and polls are hand-built cards too | A kit `Card` (§3.3: primary, secondary, tertiary and quiet; sizes and density; press-in when pressable). The banner becomes a tertiary Card with the same calm look, and the eyebrow a neutral subtle `Badge` (the web's A17). Posts stay custom (§4.8) | M |
| N30 | `Tray.tsx:79` | A custom bottom sheet, with no grabber and no swipe down to dismiss | **Justified:** S2 1.9.0 has no tray (`Popover.tsx`: "TODO: add tray back in"), and Spectrum turns popovers into trays on mobile. Optional: a grabber and swipe-down, as iOS and Android sheets have, keeping Back and the escape gesture | M |
| N31 | `ActionSheet.tsx:109-137` | Rows have no icon, description, section or selected checkmark; a native Picker needs the checkmark | §3.8 Menu (`MenuItem` slots `Icon` and `Text slot="description"`, and `selectionMode`) | S |
| N32 | none yet (needed for "Saved", "Message deleted", "Couldn't send", "Link copied") | No Toast | §3.6 Toast and §4.2: neutral, informative, positive and negative; at least 5 seconds, and no timeout when it has an action; one at a time; announced; above the tab bar and the keyboard | M |
| N33 | `apps/mobile/src/app/(tabs)/notifications.tsx:56`; `apps/mobile/src/components/FeedList.tsx:155` | First loads show a centred spinner, though the layout is known | §3.5 Skeleton and §4.2 (the web's A5): S2's shimmer around Text, Avatar and rows, static with Reduce Motion, and one announced "Loading …" | M |
| N34 | the app's `apps/mobile/src/components/media/AttachmentGrid.tsx:8`, `media/LinkPreviewCard.tsx:8`, `composer/ComposerAttachments.tsx:8` | `expo-image` is used directly, with no shared placeholder, failure state or cache policy | §3.7 Image (the web's A6): a kit `Image` with a placeholder, a failure state, alt text and a cache policy per use (chat images in memory only) | M |
| N35 | `ChatThread.tsx:295` *(Avior)* | The floating "New messages" button had no `elevated` shadow | **Done** on `feature/avior-chat-mobile` (`8eb0c06`), matching the feed's new-posts pill (`apps/mobile/src/components/FeedList.tsx:222`) | S |
| N36 | `ChatThread.tsx:303` *(Avior)* | The floating "Loading older messages" pill has no shadow; no kit component uses the `elevated` shadow | The `elevated` shadow on floating controls (§2.1, backgrounds and layers), as in N35 | S |
| N37 | `Tray.tsx:43-45,53`; the app's `apps/mobile/src/components/media/hooks.ts:13` | Spectrum's durations and curves live inside `Tray.tsx`, and its `useReduceMotion` is private, so the app keeps its own | §2.6: a kit motion module that exports the durations, the curves and `useReduceMotion`, for Tray and N22's slide | S |
| N38 | `trayModel.ts:7`; `packages/tokens/scripts/generate.ts:49` | The scrim is hard-coded: the values are right, but `overlay-opacity` isn't generated. In dark mode the accent fill is `accent-background-color-default` (blue-800), where S2 web's Button uses accent-700, and pressed is a step lighter too. So web and native accent buttons differ by a step | §2.1, tokens only: generate `overlay-opacity`, and pick one dark accent step for both platforms | S |
| N39 | `apps/mobile/src/app/(auth)/connect.tsx:79`; `apps/mobile/src/components/composer/ComposerAttachments.tsx:167,211` | `metaSmall` (Geist Mono 11) is used on mobile, though foundations §3.9 keeps 11px for desktop | `meta` (12px) on mobile, or amend foundations §3.9 (§2.2) | S |
| N40 | `themeModel.ts:92` (`controlHeight`, read only by Avior's `Tag`); `SearchField.tsx:20`; `badgeModel.ts:53-54` | No component has S2's sizes (S, M, L, XL), because none reads the Spectrum heights. A few sizes are fixed inside components: SearchField's 32px clear button, the badge's 16 and 8, avatar sizes | `size` props where a component needs them, mapped to `controlHeight`, with hit areas kept at `minTouchTarget` (N48); other sizes from tokens | M |
| N41 | `chatThreadModel.ts:389,420` *(Avior)* | Your own messages sit on `informative-subtle`, and the unread line is informative: semantic colours used with non-semantic meanings | Neutral steps for both (§2.1: informative sparingly, because blue reads as clickable; the web's A19); alignment already shows whose message it is. Aston decided on the claims board (2027-01-01 23:19 UTC) that the unread line goes neutral on web and native | S |
| N42 | `ChatThread.tsx:450` *(Avior)* | "Try again" on a failed message is hand-underlined text in a `Pressable`: an action drawn as a link | A quiet `ActionButton` at size S (§3.1, the web's A10), once N12 lands | S |
| N43 | the app's `apps/mobile/src/components/BeaconMarkdown.tsx:146` | No kit Link. Beacon Markdown styles its own links (underlined and coloured, with the `link` role) | §3.2 Link: a kit `Link`, inline and standalone, primary and secondary, for Markdown links and names in bylines | S |
| N44 | `ChatComposer.tsx:142` *(Avior)* | The field's radius is 16 (S2 TextArea: 8). There's no slot for an attach button or attachment previews (Bellatrix) | §3.4 TextArea's radius. §4.10 uploads in a native shape: an attach ActionButton that opens the photo or file picker, then removable attachments (N27's Tag). Phones have no drop target | M |
| N45 | the app's `apps/mobile/src/components/EmptyState.tsx:15` | Empty states are an app component with a 48px icon above the heading | A kit IllustratedMessage (§3.6, §4.2): a heading, content and one action, with **no illustration** (Martin's decision: no Adobe illustrations for now, §2.5). Drop the icon too: it stands in for an illustration, and the web shows none | S |
| N46 | the app's `apps/mobile/src/components/OrgChartLevel.tsx:41` | No Disclosure or Accordion for collapsible sections (candidates: org chart levels, long settings sections) | §3.3 Disclosure or Accordion, once a screen needs one | S |
| N47 | `apps/mobile/src/app/announcements/new.tsx:134` ("Ask everyone to acknowledge") | No ContextualHelp for settings that need explaining | §3.8 ContextualHelp and §4.11 in a native shape: an info ActionButton that opens a Tray with a heading and a sentence or two (the web's A26) | S |
| N48 | `theme.tsx:10` (`MIN_TOUCH_TARGET`, applied by `minHeight` or `hitSlop` in every kit pressable) | Hit areas are 44pt (iOS) and 48dp (Android), above Spectrum's 40px touch controls. TextField is as tall as a touch target, and rows are 44 to 48 | **Justified:** design doc decision 7 (§1.3), and it meets Martin's rule (24px minimum everywhere, WCAG 2.5.8; 44px hit areas on coarse pointers for custom controls). Every kit pressable was checked; the one exception is N9 | none |
| N49 | `packages/tokens/src/typography.ts:106` (`typeRamp.mobile`); `themeModel.ts:72`; `fontStyle.ts` | Switzer roles sit on Spectrum's large (touch) tokens: `ui`, `bodySm` and `titleSm` 17, `title` 19, `heading` 27…. Geist Mono 12/16 is used for meta at every scale, including small component text (Badge, NotificationBadge) where S2 uses `ui-sm` and `ui-xs`. The system font stands in when Switzer isn't bundled | **Justified** (Beacon's type rules, §2.2; Switzer is local-only). Spectrum's own native iOS table uses desktop sizes, and foundations §11 leaves that open, so record the choice of the large ramp | none |
| N50 | `Avatar.tsx:40`; `NotificationBadge.tsx:43`; `Button.tsx:86`; `SegmentedControl.tsx:87` | Labels wrap at large Dynamic Type sizes, where S2 keeps one line. Avatar initials and badge digits don't scale | **Justified:** Spectrum requires Dynamic Type (foundations §8). Fixed initials and digits match the platforms' own badges, and the name or label beside them scales | none |
| N51 | `SelectionControls.tsx:102`; `ActionSheet.tsx:15,94-98`; `apps/mobile/src/app/compose.tsx:166`; `badgeModel.ts:21` | Platform conventions instead of S2 components: the system switch (recoloured); an iOS action sheet's negative colour and Cancel button; native alerts and modal screens instead of `Dialog`, `AlertDialog` and `FullscreenDialog`. Separately, NotificationBadge hides at zero where S2 throws | **Justified** (`spectrum-implementation.md` §5; the zero case is documented in `badgeModel.ts`). The Switch's contrast and hit area are still gaps (N8, N9) | none |
| N52 | none | No Breadcrumbs, Tooltip or ActionBar | **Justified** for now. The navigation stack is the trail, and Canopus's manager chain is a vertical list of `ListItem`s. Names are spoken, so touch needs no tooltips (an iPad pointer could show them later). Admin and moderation lists are web-first (Enif, Fomalhaut, Eltanin) | none |

**Martin's decisions, applied.** Martin made these on the claims board (2027-01-01 23:17 UTC); the playbook's §7 still lists both as open.
- **Touch targets:** at least 24px everywhere (WCAG 2.5.8), and 44px hit areas on coarse pointers for custom controls. On native every pointer is coarse and every kit control is custom, so the bar is 44. The kit's `MIN_TOUCH_TARGET` meets it: 44pt on iOS and 48dp on Android (design doc decision 7). Every pressable in the kit and the chat blocks was checked, and all reach the target:
  - rows, buttons, segments, choice rows and ActionSheet rows through `minHeight`;
  - ActionButton and Send through their size;
  - SearchField's 32px clear button and Avior's Tag through `hitSlop`;
  - the chat's "Try again" through `minWidth` and `minHeight`.

  The one miss is the Switch (N9). The first version's notes still hold: rows of 44 to 48 are a little denser than S2's 50, which is fine, and N12's sizes keep the hit area at the target.
- **Illustrations:** none for now. The native IllustratedMessage (N45) has a heading, content and one action, and the first version's illustration sizes (48, 96, 160) are dropped.

**Top 10 by user impact:**
1. N6: no visible keyboard focus on any control (in progress).
2. N8: the Switch's off state is nearly invisible at 1.4:1 (in progress).
3. N7: notice and negative alerts differ only by colour (in progress).
4. N9: on iOS the Switch's hit area is 31pt tall, and tapping its label doesn't toggle it.
5. N1: no photos, so people are hard to recognise (Canopus).
6. N2: every avatar in notifications is grey (in progress; chat's are done, N3).
7. N15: uploads can't show progress, and every wait is a grey platform spinner.
8. N32: no toasts, so background actions can't confirm, offer a retry or undo.
9. N23: no Picker for the directory filters (Canopus).
10. N4: wrong initials for names in non-Latin scripts (in progress).

---

## Migration list

The ordered plan of releases:
- **One item per branch and release**, shipped with, or just ahead of, the feature that needs it.
- **Order:** what's done or in progress first, then Canopus, then Bellatrix, then Hadar's accessibility pass and mobile polish.
- **Every new custom piece** starts with the comment §5.2 asks for (the S2 gap, what it composes, its tokens, its behaviour, its exit) and keeps its tests in its model file.

| # | Release | Covers | Risk | First needed by |
|---|---|---|---|---|
| 1 | **Chat block polish.** Done: person colours in threads, selectable rows, removable tags, the New messages shadow. Still to do: neutral chat colours, and the shadow on the loading pill | N3, N24, N27, N35 (**Done** on `feature/avior-chat-mobile`); N41, N36 | Low | **Avior** (ships with it) |
| 2 | **Keyboard focus ring and contrast:** the shared focus wrapper, the Switch's off state, the notice icon | N6, N8, N7 (**In progress**) | Medium (focus events differ between iOS and Android; test with an iPad keyboard and Android's keyboard navigation) | Now; otherwise Hadar's accessibility pass |
| 3 | **Notification avatar colours** | N2 (**In progress**) | Low | Now |
| 4 | **Initials fallback** for non-Latin names, with the web's A2 | N4 (**In progress**) | Low | Now |
| 5 | **RadioGroup and field fixes** | N21, N10 (**In progress**) | Low | Now; Eltanin's report form on mobile |
| 6 | **Switch row:** label, description, whole-row toggle | N9 | Low | Now (it's small); otherwise Hadar |
| 7 | **Picker**, promoting the app's `ChoiceList`; ActionSheet rows with icons, descriptions and checkmarks | N23, N31 | Low to medium | **Canopus** slice 2 (directory filters) |
| 8 | **Avatar photos** (`PersonAvatar`) | N1 | Medium (a new peer dependency, `expo-image`; chat images in memory only, per Bellatrix) | **Canopus** slice 4 |
| 9 | **AvatarGroup** | N5 | Low | **Canopus** slices 4 and 5; Avior's group rows |
| 10 | **ProgressCircle and ProgressBar** | N15 | Low to medium (animation on the native driver) | **Canopus** slice 4; Bellatrix |
| 11 | **S2 icons on native:** the script, the kit's glyphs, the chat icons | N11 | Medium (visible everywhere) | **Bellatrix** |
| 12 | **ActionButton and ToggleButton**, with the shared press-in scale; then "Try again" as a quiet ActionButton | N12, N13, N16, N42 | Medium (every header button changes shape) | **Bellatrix** (reactions, message actions) |
| 13 | **Image** | N34 | Low | **Bellatrix** (chat attachments) |
| 14 | **Chat extras blocks:** the attach slot and removable previews, images and files in bubbles, a reactions row of ToggleButtons, message actions in an ActionSheet, the reaction picker promoted from the app | N44, N13 | Medium | **Bellatrix** (needs 10 to 13) |
| 15 | **Toast** | N32 | Medium (placement around safe areas and the keyboard) | **Bellatrix**; Alpheratz's saves |
| 16 | **Selection controls, the rest:** invalid, indeterminate, `isEmphasized`, CheckboxGroup | N20, N21 (CheckboxGroup) | Low | Hadar; Eltanin |
| 17 | **InlineAlert to S2** | N18 | Low | Hadar; Eltanin |
| 18 | **Button cleanup** | N14 | Medium (every call site that relies on stretching) | Hadar |
| 19 | **Badge, Meter and StatusLight** | N17, N19 | Low to medium (token regeneration; existing call sites pass `fillStyle="subtle"` to keep their look) | The first screen with department tags or moderation labels; otherwise Hadar |
| 20 | **Card, and the banner on it** | N29 | Medium (the banner's approved look must stay) | Hadar, or the next feature with a card |
| 21 | **Skeleton** | N33 | Low | Hadar (or Avior's chat list) |
| 22 | **Motion module, SegmentedControl, Tray gestures** | N37, N22, N30 (optional) | Low | Hadar |
| 23 | **Divider and list rows** | N26, N25 | Low | Hadar |
| 24 | **Tokens and sizes** | N38, N39, N40 | Low | Anytime; with 22 |
| 25 | **Promote the app's look-alikes**, each when a second screen needs it | N28, N43, N45, N46, N47 | Low | When first reused |

**Dependencies:**
- 8 before 9: the group reads the avatar's size and outline.
- 10 to 13 before 14.
- 11 before 12's icons look right. The notice icon from 2 is redrawn by 11.
- 2 touches the same components as 6, 12, 16 and 22, so land it first or rebase them on it.
- 5, 6 and 16 all edit `SelectionControls.tsx`, in that order.
