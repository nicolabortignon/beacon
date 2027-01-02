# Mirfak: images anywhere in a post

> **For Claude:** one branch, `feature/mirfak-inline-images` (from `develop` at 0.0.50), built test-first (superpowers:test-driven-development): the shared Beacon Markdown contract first (`crates/content`, `packages/core`, `contracts/beacon-markdown/`), then the server's checks and search, then the web renderer, the web composer and mobile. It extends the v0.0.4 attachments (`docs/plans/2026-12-31-v0.0.4-engagement-media.md`): uploads, the image grid and the viewer are reused as they are.

**Goal:** the owner, 2027-01-02: "images can be added in different parts of a post". Today a post's images are attachments shown in a grid below its text. With Mirfak a writer places any of the post's own images between its paragraphs, where the text talks about them; the images they don't place stay in the grid.

**Not in scope:** inserting images inline from the mobile composer (it keeps attaching to the grid; Follow-ups); images inside a paragraph, beside text; external images (no third-party calls, no hotlinking, ever); images in comments and chat messages; captions; resizing or aligning images.

---

## Decisions

Martin's (2027-01-02), with the details building it needed. Each can be revisited.

1. **Syntax: an image block.** `![alt text](attachment:<attachmentId>)` on a line of its own places one of the post's image attachments there. Today `![…](…)` already has a meaning: an image with an `http(s)` source renders as a **link** labelled with its alt text, and one with any other source (so `attachment:` too) as its alt text. Both stay exactly as they are; only an `attachment:` image alone on its line becomes an image block (the rule is under Contracts). So:
   - No image inside a paragraph: an `attachment:` image with text beside it on its line, in a heading, inside emphasis or inside a link stays its alt text, as today.
   - No external images: `![…](https://…)` stays a link. Nothing in a post ever makes a reader's app contact another site.
   - The paragraph splits around an image block, so `Look at this:` / `![The new office](attachment:…)` / `More text` on three lines of one paragraph reads as a paragraph, the image, a paragraph. Beacon Markdown shows every line break, so "a line of its own" is what the writer sees.
   - Image blocks are recognised wherever a paragraph can be (in quotes and list items too), so the rule has no special cases; the composer only writes them at the top level.
   - A reference image (`![alt][label]` with `[label]: attachment:…`) counts too: both CommonMark engines resolve it to the same destination.
2. **Only the post's own images.** On create and edit the server refuses, with `422 validation_failed` on `body` and a message a writer can act on:
   - an image block whose attachment isn't an **image** attachment of the same post, in the same request (create) or as the post will be after the edit;
   - the same attachment placed twice;
   - a file placed (files stay in the file list);
   - alt text over 300 characters, or holding line breaks, control characters or invisible formatting (bidi embeddings, overrides, isolates and marks, zero-width space, BOM): `validate::image_description`, built from `validate.rs`'s helpers.
   - **Comments and chat messages** can't place images: an image block there is refused ("Images can only be placed in posts."), so image blocks only ever exist in posts. Bellatrix can lift this for chat when it wants inline images.
3. **Display.**
   - A placed image renders where it is, at its `large` variant (the grid's single image uses the same), full column width at its own shape, no taller than 480 pixels, with its alt text as its accessible name; an empty alt is read as "Image".
   - Tapping or clicking opens the existing viewer with the post's images **in body order, then the grid's**.
   - Images not placed stay in the grid below, as today; files stay in the file list.
   - An image block whose attachment isn't one of the post's images (an old post that happened to contain the syntax, or one written before a check) renders as its alt text in a paragraph, as before: nothing broken, nothing loaded.
4. **Plain text, excerpts, search and notifications.**
   - Image blocks add **nothing** to plain text or excerpts: `plainText` and `blocks` of the extract, announcement banners, notification excerpts, chat-style previews (`excerpts.json`) and link previews (the image isn't a link).
   - Alt text is **indexed for search**: a new column `posts.image_text` holds what a post's images say (placed images' alt texts in body order, then the grid's descriptions, each once), and the search vector covers it with `plain_text`. Grid descriptions weren't indexed before; indexing the two differently would make an image findable only while it's placed. A match only in alt text finds the post; its snippet is the start of its text, unhighlighted (snippets are `plain_text`).
   - Alt text adds no hashtags or mentions: it's plain text, as an image description always was.
5. **Editing.**
   - Taking an image out of the text but keeping it attached returns it to the grid (the client works this out from the body; nothing is stored).
   - Removing an attachment while the text still places it is refused: `422` on `body` when the request sends a body, or on `attachments` when it only changes the list ("An image you removed is still in the text. Take it out of the text too."). The web composer removes both together.
   - An old post (no image blocks) renders exactly as before. The AST gains a block type; every renderer and walker handles it.
6. **The web composer.**
   - An **Insert image** toolbar button (S2 `ImageAdd` icon, tooltip "Insert image") opens the file picker (images only). Pasting or dropping an image into the text inserts it at the caret; dropping elsewhere on the composer, or a file that isn't an image, attaches it as today.
   - It uploads through the existing uploads API, with the existing progress and error states, then the image is an `ImageNode` (a Lexical `DecoratorNode`) on its own line.
   - The node shows the image (the local copy while uploading), its progress or error, an **Alt text** button that opens an S2 dialog with a `TextField` ("Describe the image for people who can't see it", at most 300 characters) and a **Remove** button. It's focusable; Delete or Backspace removes it; arrow keys move past it.
   - The node's alt text is written into the Markdown and also kept as the attachment's description, so the image keeps it if it goes back to the grid, and older apps (which show every image in the grid) show it too.
   - The attachment tray keeps working, for the images not placed and for files; a placed image shows its own state in the text instead.
   - Export and import go through the Markdown transformers (`markdown.ts`, `importAst.ts`), with round-trip tests.
7. **Mobile.** Renders placed images in posts (announcements show excerpts, not bodies), opening the existing viewer in the same order; the renderer lives in `apps/mobile/src/components/BeaconMarkdown.tsx`, not in Aston's kit, so no request is needed. The mobile composer keeps attaching to the grid (Follow-ups).
8. **Moderation.** A case's snapshot (`CaseSnapshot.tsx`) keeps attachments by name only, never the files ("a report doesn't keep the files"), and has no attachment IDs. So a placed image in a snapshot renders as a **placeholder**: an image icon and "Image: {alt text}", or "Image (no description)"; never an `<img>`, never a request.
9. **Limits.** The limit of 10 attachments per post stays; placed images are attachments, so they count within it. No new limits beyond the alt text's 300 characters.

---

## Contracts

### Beacon Markdown (`contracts/beacon-markdown/README.md`, fixtures shared by both parsers)

**The rule.** An image whose destination is `attachment:` followed by a UUID in the 8-4-4-4-12 form (scheme and hexadecimal case-insensitive, reported in lowercase, exactly as `user:` for mentions) is an **image block** when it stands alone on a line of a paragraph: at the paragraph's top level (not inside emphasis, strikethrough, a link or a mention name), with nothing between the line breaks around it (or the paragraph's start or end) but whitespace (`White_Space`, as elsewhere in the contract).
- The paragraph splits there: the lines before and after it become paragraphs of their own, the line breaks next to it go, and a part left with only whitespace goes too.
- Its `alt` is the image description as plain text, as the alt text of any image: formatting removed, code spans as their text, line breaks as spaces; then trimmed.
- Anywhere else, an `attachment:` image is an image with a disallowed source: its alt text, ordinary text again (hashtags included), as today.

**AST** (`packages/core/src/markdown/ast.ts`):

```ts
type Block =
  | …
  /** An image attachment of the post, placed here. `attachmentId` is a lowercase UUID; `alt` plain text, trimmed. */
  | { type: 'image'; attachmentId: string; alt: string };
```

**Extraction**, both languages:
- `images` (`BeaconMarkdownExtract.images`; `Extracted::images: Vec<PlacedImage { attachment: Uuid, alt: String }>`): every image block in order, **repeats kept** (the server refuses a second placement, so it must see it).
- `plainText`, Rust's `blocks` (so excerpts), `mentions`, `hashtags` and `links`: image blocks add nothing.

**Fixtures:** `fixtures.json` gains an optional `images` (absent means `[]`), compared exactly by both (`attachmentId` lowercase; Rust compares the UUID and the alt). New cases: alone; lowercase and uppercase IDs and scheme; a paragraph split before and after; two images on consecutive lines; whitespace around; in a quote and a list item; with text on its line (alt text, with a hashtag); in a heading; inside emphasis; inside a link; a malformed UUID; an `https` image (still a link); a reference image; empty alt; alt with formatting, a code span and a line break; the same attachment twice. `excerpts.json` gains a body with an image block between two paragraphs, and one with only an image (`null`).

### Server (`crates/server`)

| What | Where | Rule |
|---|---|---|
| Alt text | `posts::check_body` (posts only) via `validate::image_description` | Each image block's alt: at most 300 characters after trimming; no control characters, U+2028/U+2029 or invisible formatting. `422` on `body`: "Keep each image's description on one line, without invisible formatting characters." / "Describe each image in the text in at most 300 characters." |
| Comments, messages | `posts::check_markdown` (comments, chat) | Any image block: `422` on `body`, "Images can only be placed in posts." |
| Placement, create | `posts::create`, after `attach::check_uploads` | Every placed ID is in the request's `attachments` and is an image; none twice. `422` on `body`: "An image in the text isn't attached to this post. Attach it, or take it out of the text." / "Only images can go in the text. Files stay in the list below the post." / "Each image can be in the text only once." |
| Placement, edit | `posts::update`, under the post's lock | The same, against the post as it will be: the new body (or the current one) and the new list (or the current one). A removed attachment still placed by an unchanged body: `422` on `attachments`, "An image you removed is still in the text. Take it out of the text too." |
| Order of answers | unchanged | `404`, `403`, `422` (all body, attachment and poll problems in one answer, as today), `429`. |
| Search | migration **0026** `0026_image_text.sql` | `posts.image_text text not null default ''`; `search_vector` regenerated as `to_tsvector('english', coalesce(plain_text, '') \|\| E'\n' \|\| image_text)` with its partial GIN index; existing posts' grid descriptions backfilled in the migration. Written with every body or attachment change (create, edit). |
| API | `openapi.rs` docs only | `CreatePostRequest.body` and `UpdatePostRequest.body` document the syntax and the rules. No new fields, codes or responses: the client finds placed images in the body. |

### Shared client helper (`packages/core/src/media.ts`)

`placedImages(blocks, attachments): {placed: Attachment[]; grid: Attachment[]}`: `placed` is the image attachments the body places, in body order (the first placement of each); `grid` the post's other images, in display order. Files aren't in either. Web and mobile both use it, so they agree on the viewer's order.

### Web

- `BeaconMarkdown` gains `renderImage?: (block, key) => ReactNode`. Without it (comments, chat, the changelog), an image block renders as its alt text in a paragraph, as before.
- `PostCard` (and `UnsentPostCard`) pass a renderer: `PlacedImage` (new, `posts/media/`) for a placed image, the fallback for one that isn't the post's. `PostMedia` shows only `grid` images; one viewer, lifted into `usePostImageViewer`, serves both with `[...placed, ...grid]`.
- The composer: `composer/images/` (the node, its component, its plugin: insert command, paste and drop, keyboard), transformers in `markdown.ts`, import in `importAst.ts`, `nodes.ts`, one button at the end of `Toolbar.tsx`, and the attachment hooks (the node's upload and alt text go through `useDraftAttachments`).
- `CaseSnapshot` passes a placeholder renderer.

### Mobile

- `components/BeaconMarkdown.tsx` gains `renderImage`; `PostCard` passes a `PlacedImage` (new, `components/media/`) that opens the existing viewer; the grid shows `grid` only.

### Spectrum

- **Insert image:** S2 `ActionButton` (quiet, size S) in `TooltipTrigger`/`Tooltip`, the S2 `ImageAdd` icon, around RAC `FileTrigger` (`acceptedFileTypes` images), as `AttachButton` does.
- **Alt text:** S2 `DialogTrigger` + `Dialog` (title "Alt text", `TextField` labelled "Describe the image for people who can't see it", with `description` and a 300 maximum, `ButtonGroup` with "Cancel" and "Save"), the node's remove button an S2 `ActionButton` with the `Delete` icon and a tooltip; progress an S2 `ProgressCircle`; an upload error an S2 `InlineAlert`-style line with "Try again", as the tray has.
- **Custom pieces:**
  - `PlacedImage` (web): a RAC `Button` around `MediaImage`, as `ImageGrid`'s single image. S2 `Image` was considered: it has no ThumbHash placeholder and no button behaviour, and the grid already uses `MediaImage`; S2 has no lightbox trigger component.
  - The composer's image node: Lexical needs its own DOM for a decorator; inside it, only S2 components. S2 has no rich-text editor.
  - The snapshot placeholder: an S2 icon (`Image`) and text in a bordered box; S2 has no "missing image" component (`IllustratedMessage` is for empty states, too large here).
  - Mobile `PlacedImage`: a `Pressable` around `expo-image`, as `AttachmentGrid`'s single image.

### Accessibility

- A placed image is a button named by its alt text ("Image" when it has none), which opens the viewer; keyboard and screen readers reach it in reading order, between the paragraphs it sits between.
- The composer's image node is one focusable stop; Delete and Backspace remove it (focus goes to the text where it was); arrow keys move past it; its alt-text and remove buttons are reachable with Tab inside it. Removing an image is announced. The node without alt text shows "Add alt text", so writers are encouraged to describe it.
- The snapshot placeholder is text, read as "Image: …".

### Performance

- No new queries on read: the client derives placements from the body it already has.
- Writes: one `update posts set image_text` with the body or attachments, in the same transaction. Parsing is already done once per body (`check_body` on a blocking thread).
- The migration rewrites `posts` once to regenerate the search vector (one table scan; staging has at most the 3,000-person sample's posts).

---

## Settled while building

Where the decisions above were silent, building them settled these (2027-01-02):

- **Placed once.** An image placed twice (the server refuses it; an old post could hold it) shows at its first block only; later blocks read as their alt text, on the web and on mobile alike.
- **The viewer names a placed image** by its block's alt text when it has one (the attachment's description otherwise), so the viewer and the post say the same.
- **Order of refusals on create.** "Isn't attached" needs no database, so it joins the body, attachment and poll problems in the one answer before the group's lock (someone else's upload placed but not listed reads as "isn't attached"; listed, it's the usual unavailable upload); "is a file" is checked after `check_uploads`, under the lock. "Twice" and the alt text are part of `check_body`.
- **Edits.** With a body sent, it's checked in full against the post's attachments as they will be. With only `attachments` sent, the edit is refused only when it drops an image the unchanged body places; an old body that places an unknown ID or a file doesn't block an edit of the list.
- **`image_text`** holds every placed alt text (invalid placements in old posts included, since they show as text), then the attachments' descriptions. Tabs in alt text count as control characters.
- **The web composer.**
  - Only the post editors (new post, edit, a post that wasn't published) have image nodes (`POST_COMPOSER_NODES`); the comment editor keeps `COMPOSER_NODES`, and an image block opens there as its alt text.
  - What's written: each uploaded image attachment once, at its first node; a node still uploading, failed, or whose attachment is gone writes nothing. Editing a post, a block that isn't one of its images, or a second placement, opens as its alt text, as readers see it.
  - Images in quotes or list items (which Lexical can't hold) move to just after that quote or list.
  - Inserting on an empty line puts the image before it and keeps the line for typing; inside a paragraph, quote or list, the block splits at the caret; a post ending with an image keeps an empty line after it.
  - **Removing.** The Remove button, or Delete and Backspace on a selected image, removes its attachment too (decision 5). Other edits that take a node out (deleting or cutting a selection, undoing an insert) return the image to the tray instead, so cut and paste and undo lose nothing; a node brought back after its attachment was removed says so and writes nothing. Backspace or Delete beside an image selects it first; a second press removes it.
  - A pasted copy of an image already in the text says it won't be posted twice; an upload the server says is a file leaves the text for the tray, announced.
  - `inputs()` keeps the order attachments were added in, not body order, so an untouched edit stays unchanged.
  - S2 1.9.0's `Dialog` renders its content once per slot, so state kept inside its render function is duplicated: the alt text draft lives outside the dialog.
- **Mobile** has no report or snapshot view, so decision 8 is web-only; its announcement banner shows server excerpts, which skip image blocks. The mobile composer edits Markdown as text, so image blocks survive an edit there untouched. Mobile gained component tests (a Vitest config with the `@/` aliases and React Native stubs).

## Tests

- **Contract (both languages):** the new fixtures and excerpts; Rust unit tests for `images` order, repeats and uppercase IDs; TypeScript robustness (random posts with image blocks never throw; `placedImages`).
- **Server:** `check_body` unit tests (alt length, control and bidi characters); comments and chat refuse image blocks; integration (`tests/inline_images.rs`): create with a placed image (`201`), one not in the request, a file, one twice, someone else's upload; edit that removes the attachment but keeps the text (`422` on `attachments`), that removes both (`200`, the image back to nothing), that places a grid image (`200`), that places an image without sending attachments (checked against the current ones); search finds a post by its alt text and by a grid description, and stops when the image is removed; notification and announcement excerpts skip image blocks.
- **Web:** `BeaconMarkdown` renders an image block through `renderImage`, and its alt text without one; `PostCard` shows a placed image in place, the rest in the grid, opens the viewer at body order then grid; an old post renders as before; `CaseSnapshot` shows the placeholder and no `<img>`. Composer: the transformer exports `![alt](attachment:id)` on its own line and imports it back (round trip with paragraphs around); toolbar button inserts; paste and drop of an image insert at the caret; Delete removes the node and its attachment; removing the attachment from the tray removes the node; alt text dialog saves to both; the Markdown written by the composer passes the server's rules.
- **Mobile:** the renderer draws an image block through `renderImage`; `PostCard` passes placed images and opens the viewer at the right index; an old post renders as before.

## Tasks (TDD)

1. Plan (this document).
2. Contract: fixtures and README; `crates/content` (`images`, split paragraphs); `packages/core` (AST, parser, extract, `placedImages`).
3. Server: `validate::image_description`, `check_body` and `check_markdown`, placement on create and edit, migration 0026 and `image_text`, OpenAPI docs and regenerated `packages/api`.
4. Web renderer: `renderImage`, `PlacedImage`, the lifted viewer, `PostCard`, `UnsentPostCard`, `CaseSnapshot`.
5. Web composer: the node, plugin, toolbar button, transformers, attachment hooks.
6. Mobile renderer and `PostCard`.
7. CHANGELOG, the full gate, review.

## Follow-ups

- **Inserting images inline on mobile:** a toolbar action in the Markdown composer that uploads and inserts `![](attachment:…)` at the caret, with an alt text sheet.
- Images in chat messages (Bellatrix), if wanted: lift the refusal in `check_markdown` for messages, with the message's own attachments.
- Search snippets that show the alt text that matched (today: the start of the text).
- Captions (a visible line under an image), if writers ask for them.
- **From the review (2027-01-02), left for later:**
  - A manual browser pass on the arrow keys onto an image from a line of text, above and below it (jsdom can't move a caret across lines, so the tests select the image from the line next to it).
  - Mobile: editing a placed image's description in the composer changes only the attachment's description, not the block's alt text in the body, which is what readers of the post see.
  - Web: in the editor of a post that wasn't published, an image's "Remove image" only takes it out of the text (its attachment goes back to the grid, as attachments can't change there); its name should say so.
