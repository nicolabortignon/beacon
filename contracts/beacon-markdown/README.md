# Beacon Markdown conformance fixtures

`fixtures.json` is the shared contract for the two Beacon Markdown implementations:

- **TypeScript:** `parseBeaconMarkdown` and `extractBeaconMarkdown` in `@beacon/core` (`packages/core/src/markdown/`), used by the web and mobile apps to render posts.
- **Rust:** `beacon_content::extract` (`crates/content`), used by the server to store mentions and hashtags, to find a post's link preview and to check the images a post places.

The rules below are copied from the v0.0.3 plan (`docs/plans/2026-12-31-v0.0.3-groups-posts.md`), the v0.0.4 plan (`docs/plans/2026-12-31-v0.0.4-engagement-media.md`, for `links`) and the Mirfak plan (`docs/plans/2027-01-02-mirfak-inline-images.md`, for image blocks), followed by the details the plans leave open and how they were settled. The fixtures were written by hand from these rules, never by recording what an implementation produced, except `links`: the TypeScript parser added it to every case, and the cases where it matters were checked by hand. When a parser disagrees with a fixture, check the rules first.

`excerpts.json` is a second, smaller contract: what a notification or chat list preview shows for a body, `{name, input, excerpt}`, with `excerpt` `null` when no text is left. The server makes these with `notifications::excerpt` (`crates/server`), and the apps, for a message that arrives live, with `chatExcerpt` in `@beacon/core`. Both run every case exactly. Image blocks add nothing to it. The rule: the plain text of each block, or line after a line break, on one line, joined with " · ", or with a space after sentence punctuation or a comma (closing quotes and brackets aside); control characters and bidi embeddings, overrides and isolates removed; at most 140 characters, the last being "…" when cut, never after a dangling "·".

## Fixture format

An array of `{name, input, ast, mentions, hashtags, links, plainText, images?, tooDeep?, ambiguousIndentLine?}`:

| Field | Meaning |
|---|---|
| `name` | Unique, readable description |
| `input` | Beacon Markdown source |
| `ast` | What `parseBeaconMarkdown(input)` returns |
| `mentions` | Unique user IDs, lowercase, in order of first appearance |
| `hashtags` | Unique normalised tags, in order of first appearance |
| `links` | Unique `http(s)` link destinations outside code, as their `href`s, in order of first appearance (see Links) |
| `plainText` | What a reader sees |
| `images` | Present only when the post has image blocks: each one's `{attachmentId, alt}`, in order, repeats kept (see Image blocks). Absent means `[]` |
| `tooDeep` | Present, and `true`, only when blocks nest too deep (see Nesting). Absent means `false` |
| `ambiguousIndentLine` | Present only when a line's indentation is ambiguous (see Ambiguous indents): its 1-based number. Absent means `null` |

**Who must match what**
- **TypeScript** matches every output exactly.
- **Rust** matches `mentions`, `hashtags`, `links`, `images`, `tooDeep` and `ambiguousIndentLine` exactly, each link in the form the TypeScript tree writes its `href`. It compares `plainText` after collapsing every run of whitespace to one space (on both sides), so the two CommonMark engines don't fight over where newlines fall around HTML blocks and similar constructs. For a post with an ambiguous indent only `ambiguousIndentLine` is compared, and for a post that's too deep only `tooDeep`: the server rejects both.

## Rules

CommonMark 0.31, with these changes.

**Turned off**
- Raw HTML: shown as literal text.
- Images: `![alt](url)` becomes a link labelled with its alt text. Nothing loads remote images. The one exception is an **image block**: an image of one of the post's own attachments, `![alt](attachment:<uuid>)`, alone on a line (see Image blocks).
- Tables and footnotes.
- Heading levels 4–6: they render as level 3.

**Turned on**
- Strikethrough: `~~text~~`.
- Bare URLs that start with `http://` or `https://` become links. Schemeless domains and emails don't.
- A single newline inside a paragraph is a line break, as in chat.

**Links.** Only `http:`, `https:` and `mailto:` destinations become links. Any other link, `javascript:` included, renders as its text.

**Mentions**
- The syntax is `@[Display Name](user:<uuid>)`.
- Any link whose destination is `user:` followed by a UUID is a mention, as long as its name is not empty.
- One `@` immediately before the link belongs to the mention.
- The UUID is matched case-insensitively and reported in lowercase.
- What's shown is the name inside the brackets, as plain text.
- Composers write mentions with `serializeMention(name, userId)`. It backslash-escapes every ASCII punctuation character in the name, so names round-trip exactly, whatever characters they hold. Escaping only `]` and `\` isn't enough: `A*B*C` would come back as `ABC`, and an unbalanced `[` would break the link.
  - Names are single-line: line breaks become spaces, other control characters except tab are dropped, and the name is trimmed.
  - For any name already in that form, parsing the result gives exactly one mention with that name and the lowercase UUID. `extractBeaconMarkdown` and the Rust `extract` agree on it.

**Hashtags**
- A hashtag is `#` followed by a letter (`\p{L}`), then letters, combining marks (`\p{M}`), digits (`\p{Nd}`), `_`, or zero-width non-joiners and joiners (U+200C, U+200D), which Persian and other scripts need inside words.
  - It can't start with a joiner, and trailing joiners aren't part of it. `#می‌خواهم` is the tag `می‌خواهم`, ZWNJ included.
  - It's 1–50 characters long after the `#`, joiners included; anything longer is not a hashtag.
- It's recognised only at the start of a text node, or after whitespace, one of `( [ { " ' “ ‘ «`, or a direction mark (U+200E LRM, U+200F RLM, U+061C ALM).
  - So `C#`, `page#top` and `https://x.test/#a` aren't hashtags.
  - Hashtags never occur inside code, links or mentions.
- The normalised form is Unicode NFC, then lowercase. Joiners stay in the tag.

**AST.** `parseBeaconMarkdown(source)` returns `Block[]`. Adjacent text nodes are merged.

```ts
type Block =
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'heading'; level: 1 | 2 | 3; children: Inline[] }
  | { type: 'quote'; children: Block[] }
  | { type: 'list'; ordered: boolean; start: number | null; items: Block[][] }
  | { type: 'code'; lang: string | null; text: string }
  | { type: 'divider' }
  | { type: 'image'; attachmentId: string; alt: string }; // attachmentId: lowercase; alt: plain text, trimmed
type Inline =
  | { type: 'text'; text: string }
  | { type: 'strong' | 'em' | 'del'; children: Inline[] }
  | { type: 'code'; text: string }
  | { type: 'link'; href: string; children: Inline[] }
  | { type: 'mention'; userId: string; name: string }
  | { type: 'hashtag'; tag: string; text: string } // tag: normalised; text: as written, without '#'
  | { type: 'break' };
```

**Extraction.** Both languages produce the same seven results:
- `mentions`: unique user IDs, in order of first appearance.
- `hashtags`: unique normalised tags, in order of first appearance.
- `links`: unique `http(s)` link destinations outside code, in order of first appearance. That covers explicit links, autolinks, bare URLs and image syntax, which renders as a link. Mentions and `mailto:` are left out, as are other schemes, which don't render as links anyway. A post's link preview is for the first one.
  - Each is the link's `href` as the tree has it, in both languages (see Links).
- `plainText`: what a reader sees.
  - Mentions appear as `@Name`, hashtags as `#text`, links as their text, and code as it is. Image blocks add nothing.
  - Blocks, list items and line breaks are separated by `\n`.
  - The result is trimmed.
  - TypeScript matches the fixtures exactly; Rust matches them once runs of whitespace are collapsed to one space.
- `images`: every image block, `{attachmentId, alt}` (`PlacedImage {attachment, alt}` in Rust), in order, repeats kept: the server refuses a post that places an attachment twice, so it must see the second.
- `tooDeep` (`too_deep` in Rust): whether lists or quotes nest 20 levels deep. The server rejects such a post (see Nesting).
- `ambiguousIndentLine` (`ambiguous_indent_line` in Rust, an `Option<u32>`): the 1-based number of the first line whose indentation is ambiguous, or `null`. Both languages report the same line, and the server rejects such a post (see Ambiguous indents).

## Details settled here

The plan doesn't spell these out. The fixtures pin each one.

**Text and whitespace**
- "Whitespace" means characters with the Unicode `White_Space` property, in both languages. This applies to hashtag boundaries, trimming `plainText` and trimming mention names. (JavaScript's `trim()` and `\s` differ slightly: they include U+FEFF and leave out U+0085.)
- Line endings are normalised first: `\r\n` and a lone `\r` become `\n`. NUL becomes U+FFFD, as CommonMark requires.
- Tabs next to `>` in a block prefix expand to tab stops of 4, right after that, on every line, code included. A line's block prefix is its leading run of spaces, tabs, `>` and list markers (`-`, `*`, `+`, or 1–9 digits and `.` or `)`) followed by a space, a tab or the end of the line. Each tab in it that comes after a `>`, or that a `>` follows with only spaces and tabs between, becomes spaces up to the next multiple of 4 columns from the start of the line. Every other tab stays, as in `-\tx`.
  - Both engines get these tabs wrong, and could disagree on how blocks nest, even on whether a post is too deep. markdown-it 15.3 counts tab stops in a block quote nested in another from the wrong column: its blockquote rule sets `state.bsCount[nextLine] = state.sCount[nextLine] + 1 + (spaceAfterMarker ? 1 : 0)` without adding the enclosing quote's `bsCount` (`dist/markdown-it.mjs`). pulldown-cmark 0.13 takes a `>` that a tab pushes to the fourth column or beyond as continuing a block quote: `scan_containers` skips three columns of indentation, splitting the tab, and accepts the `>` without checking what is left of it.
  - So `> >\tx` reads as `> > x`, and `>\n\t> x` as `>\n    > x`, where the second line is code.
  - Posts are stored as written. A tab expanded this way only shows as spaces inside code.
  - `normaliseBlockTabs(source)` in `@beacon/core` and `beacon_content::normalise_block_tabs(source)` do exactly this. `parseBeaconMarkdown`, `extractBeaconMarkdown` and `extract` apply it before anything else.

**Escapes and character references**
- A `#` or `@` written as a backslash escape (`\#`, `\@`) or a character reference (`&#35;`, `&num;`, `&#64;`) is literal. It never starts a hashtag and is never taken into a mention. This is how a writer keeps `#word` from becoming a hashtag; wrapping it in a code span also works.

**Links**
- A link's `href` is its destination as CommonMark renderers write it: percent-encoded, with an internationalised host in punycode (markdown-it's `normalizeLink`). Its scheme is lowercased first (`HTTPS:` becomes `https:`), so renderers can compare it exactly. So is its host, with one step added to markdown-it's: before punycode, the host is NFKC-normalised and each of its characters lowercased on its own, as URL parsers map a host (near enough to UTS #46). markdown-it alone writes `https://MÜNCHEN.de/` as `https://xn--MNCHEN-psa.de/`, which URL parsers refuse; Beacon writes `https://xn--mnchen-3ya.de/`. When NFKC would turn a character into one a host can't hold, such as `／` or `＠`, or add a full stop, as `․` (U+2024) or `⒈` (U+2488) would (`https://good.com․evil.com/` would become a host under `evil.com`), the host is only lowercased, so it doesn't read as a different URL (URL parsers refuse it either way). The full stops punycode.js splits labels at (`.`, `。`, `．`, `｡`) count as the input's own. Runtimes without `String.prototype.normalize` (some Hermes builds) only lowercase; the server's form is the one that counts.
- The text of an autolink or a bare URL is the URL exactly as written.
- The scheme check is on the destination after backslash escapes and character references are decoded, so `javascript&colon;` is still `javascript:`. The scheme must match `^(https?|mailto):`, case-insensitively. Relative links, fragments (`#top`), protocol-relative links (`//host`) and every other scheme render as their text.
- **The host a browser reads.** An `http:` or `https:` link renders as its text, and isn't in `links`, when URL parsers, as browsers have them, would read another host than markdown-it's `mdurl.parse` does, so that it could lead elsewhere than it says:
  - mdurl finds no host, or drops it: without `//`, with an empty host, or with one over 255 characters, which markdown-it writes as `https:///evil.test/login` and a browser reads as `https://evil.test/login`;
  - the authority holds a backslash, where URL parsers end it: in `<https://good.test\@evil.test/>` mdurl's host is `evil.test` and a browser's `good.test`;
  - the host isn't all that the authority holds, with its port: mdurl ends a host at `%`, `;`, `|` and the like, keeps only the start of a label that isn't up to 63 letters, digits, `+`, `_` and `-`, and drops brackets that hold no IPv6 address (`<https://[]/x>`, `<https://ex%61mple.test/>`);
  - it has a user name, anything before an `@` in the authority: the host is what follows the `@`, which readers easily take for what comes before it (`<https://good.com@evil.com/>`, `<https://good.com%2F@evil.com/>`). An `@` in the path, query or fragment is fine (`https://x.test/@ana`).

  Both languages check the destination as written against mdurl's parse, without a URL parser: Hermes's is incomplete.
- "Renders as its text" means the link markup disappears and its content stays in place, formatting included. That content is ordinary text again: it merges with the text around it and can hold hashtags.
- Email autolinks (`<ana@example.com>`) are CommonMark syntax and link to `mailto:`. Bare emails stay text.
- A link with no text stays a link with no children. It adds nothing to `plainText`.

**`links`**
- It lists every link in the tree whose `href` starts with `http:` or `https:`, in the order the reader meets them: explicit links, reference links, autolinks, bare URLs and images. A link definition counts only where a reference uses it, so unused definitions add nothing, and `[a][r]` counts where it appears, not where `[r]:` is.
- Duplicates are dropped by `href`, so links that encode to the same `href` count once: `https://x.test/ä`, `https://x.test/%C3%A4` and `HTTPS://x.test/%C3%A4` are one link, and so are `https://münchen.de/x`, `https://MÜNCHEN.de/x` and `https://xn--mnchen-3ya.de/x`, or `https://X.test/` and `https://x.test/`.
- Only what renders as a link counts. An image inside a link is its alt text, so only the outer link counts, while an image inside a link shown as text is a link of its own. A URL in the text of a link stays text, even when that link is shown as text (markdown-it's linkify skips link text). Code spans, code blocks, mentions, `mailto:` and every other scheme add nothing.
- **Rust's form.** `extract` reports each destination exactly as the TypeScript tree writes its `href`: `crates/content/src/href.rs` ports markdown-it 15.3's `normalizeLink` with the host mapping (`packages/core/src/markdown/href.ts`). That's `mdurl.parse`'s rules for the user name, host and port, including its quirks (it drops an empty user name and a host longer than 255 characters, keeps the brackets around an IPv6 host only when it holds a colon, and ends a host at a character a host name can't hold, moving the rest behind the port; such links render as text, see Links), punycode.js's `toASCII`, and `mdurl.encode` for each part. So both languages list the same links, in the same form, and the fixtures compare them exactly.

**Bare URLs** follow markdown-it's linkify rule (linkify-it, `http:` and `https:` only, no fuzzy links, emails or IP addresses):
- The scheme needs a boundary before it: `xhttps://…` is not a URL.
- The URL ends at whitespace, at `<` or `>`, at unbalanced brackets, and before trailing punctuation such as `.`, `,`, `!` or `?`. Balanced `()`, `[]` and `{}` stay inside it.
- It also ends before a left-to-right, right-to-left or Arabic letter mark (U+200E, U+200F, U+061C), as if the text ended there: right-to-left text often puts one right after a URL, and linkify-it alone takes it into the host or path, which breaks the link. Both linkify rules do this, in both languages, and linkify-it only sees the text up to the mark: in `_https://x.test‎_` (a mark before the last `_`) the URL is a link, though linkify-it turns down a host followed by a mark and a `_`. TypeScript replaces markdown-it's inline linkify rule with a copy that cuts the text there, so a long paragraph isn't read again at each `://`.
- Trailing `*` characters are left out.
- A URL is matched before emphasis, so `_` and `*` inside it are part of it.

**Images**
- An image with an allowed source becomes a link whose only child is its alt text, as plain text (formatting removed). An empty alt text gives a link with no children.
- An image inside a link or a mention name is just its alt text, so links never nest.
- An image with a disallowed source renders as its alt text, which is ordinary text again.

**Image blocks**
- An image whose destination is `attachment:` followed by a UUID in the 8-4-4-4-12 hexadecimal form (the scheme and the digits in any case, the ID reported in lowercase, exactly as a mention's `user:`) is an image block when it stands **alone on a line of a paragraph**: at the paragraph's top level (not inside emphasis, strikethrough, a link or a mention's name), with nothing between the line breaks around it, or the paragraph's start or end, but whitespace (`White_Space`, including whitespace written as a character reference).
  - Beacon Markdown shows every line break in a paragraph, so a line is what the writer sees. `Look:\n![Office](attachment:…)\nMore` is a paragraph, an image block and a paragraph.
  - A link, a mention or another image on the line counts as something besides whitespace even when it shows nothing, or only whitespace: `[](/x)`, `[ ](/x)`, `![](/x)` or `[](user:…)` beside an `attachment:` image leaves it alt text. So does a line that starts inside a link, or ends inside one.
  - Image blocks can be wherever a paragraph can: in block quotes and list items too. A heading is never one.
  - A reference image (`![alt][r]` with `[r]: attachment:…`) counts: both engines resolve its destination.
- **The paragraph splits there.** The lines before it and after it become paragraphs of their own, each the lines between two image blocks (or the paragraph's start or end) joined by their line breaks; the line breaks next to the image go with it, and a paragraph left with only whitespace and line breaks goes too. An empty line between (a line of only a hard break's `\`) stays, as a line break at the start or end of its paragraph.
- Its `alt` is the image description as plain text, as for any image: formatting removed, code spans as their text, line breaks as spaces, links as their text. Then it's trimmed. It holds no hashtags, mentions or links, and adds nothing to `plainText`, `blocks` or excerpts.
- **Anywhere else**, with text beside it on its line, in a heading, inside formatting or inside a link, an `attachment:` image is an image with a disallowed source: its alt text, ordinary text again (hashtags included), as it always was. A link to `attachment:…` renders as its text.
- Whether a block places a real image is the server's business, not the parser's: it checks each one against the post's attachments (the Mirfak plan). Renderers show an image block whose attachment isn't one of the post's images as its alt text.
- **How each language finds them.** TypeScript reads markdown-it's flat inline tokens line by line (at each `softbreak` and `hardbreak`), tracking their nesting: a line qualifies when it starts with nothing open and holds one `attachment:` `image` token and otherwise only `text` and `text_special` tokens of whitespace. Rust keeps an `attachment:` image found with nothing open, outside headings, as a placeholder among the paragraph's top-level nodes, and splits the paragraph when it ends; a placeholder that shares its line becomes its alt text there, merged with the text around it, and one right before a mention becomes alt text at once, so the mention can take its `@`. A link shown as its text, a mention with no name and any other image can leave no node, or only whitespace, so when one closes at the top level the placeholders on the line where it started become alt text at once, and the line where it ends is marked shared: a placeholder later on it is alt text too. Both give the same results on the fixtures, on the cases in `crates/content/tests/images.rs` and `packages/core/src/markdown/images.test.ts`, and on the image-block posts of `packages/core/scripts/cross-check.mjs` (`--only "image blocks"`): none of 1,000,000 (seed 7, 221,459 with image blocks) places different attachments, or differs in an alt text; the known differences below can make the two disagree on an alt text or a line's whitespace in the same rare constructs.
- Composers write image blocks with `serializeImage(alt, attachmentId)`, which cleans the alt text (`cleanImageAlt`: one line, no control characters, invisible formatting or noncharacters U+FDD0–U+FDEF, trimmed) and backslash-escapes every ASCII punctuation character in it, as `serializeMention` does for names. On a line of its own, the result reads back as one image block with exactly the cleaned alt text.

**Mentions**
- The destination must be exactly `user:` followed by a UUID in the 8-4-4-4-12 hexadecimal form. Nothing may follow it, and braces or a missing hyphen are not allowed. The scheme `user:` is case-insensitive too, like every URL scheme.
- The name is the link text as plain text: formatting is removed, code spans keep their text, line breaks become spaces, and the result is trimmed. If it's empty, the link isn't a mention, and since `user:` isn't an allowed scheme it renders as its text.
- The `@` that belongs to the mention is the last character of the text node right before the link, when that character is an unescaped `@`. `@@[Ana](…)` shows `@@Ana`, and `@**[Ana](…)**` keeps its `@`.
- An autolink is a link like any other, so `<user:…>` is a mention named `user:…`. CommonMark lets an autolink sit in link text. Inside an allowed link or a mention it's plain text, since links never nest, but in the text of a link shown as text it keeps its meaning, as nothing nests once that link is gone: in `[a <user:…> b](javascript:x)` it's a mention.
- `serializeMention` escapes all ASCII punctuation, not just the characters that matter today. CommonMark allows a backslash before any of them, and escaped they're plain text, so nothing in a name can become brackets, formatting, code, an autolink or a character reference. It also lowercases the UUID.
- It drops control characters because none belong in a name and parsers don't keep them all: NUL becomes U+FFFD.
- It throws a `TypeError` when the user ID isn't a UUID in the 8-4-4-4-12 form. User IDs come from the directory, so that's a bug in the caller, and the link would show as plain text rather than as a mention.
- The round trip is tested over random names (ASCII punctuation, emoji and ZWJ sequences, Hebrew, Arabic and Persian, ZWJ and ZWNJ, combining marks, bidi marks, inner whitespace) in both languages, and the fixtures pin a few by hand. A fixture also shows why escaping matters: unescaped, `@[A*B*C](…)` is named `ABC`.

**Hashtags**
- The length limit counts Unicode code points as written, before normalisation.
- A hashtag's boundary is checked in the merged text node. `x[#tag](/page)` renders as `x#tag`, which isn't a hashtag. A `#` right after a mention, link, code span or formatting starts a new text node, so `*x*#tag` contains a hashtag.
- The joiners and the three direction marks are the only invisible format characters (`\p{Cf}`) with a role. Others, such as U+200B (zero-width space) or U+202B (right-to-left embedding), are neither tag characters nor boundaries.
- Emoji aren't tag characters, so an emoji ends a hashtag, whether or not a ZWJ sequence follows. `#team👩‍💻` is the tag `team`.
- Normalisation is NFC, then lowercase, using Unicode's default (locale-independent) case mapping.
- In TypeScript, `String.prototype.normalize` is used only when it exists and works. Where it doesn't (some Hermes builds), the tag is only lowercased. The server's normalisation is the one that counts.

**Blocks**
- `code.text` is the block's content without its final newline. `lang` is the first word of a fence's info string, after backslash escapes and character references are decoded, or `null` when there isn't one.
- `list.start` is the first item's number for ordered lists, including `1` and `0`. It's `null` for bullet lists.
- An empty list item is an empty array of blocks.
- In `plainText`, parts are joined with `\n` and empty parts are skipped. List markers, quote markers and dividers add nothing.

**Nesting**
- Strong, emphasis and strikethrough nest at most 64 levels deep. Formatting opened deeper adds no structure: its content joins the level above and merges with the text there, so a `#` at its start is no longer at the start of a text node. CommonMark sets no limit, and markdown-it has none for these. Both implementations apply this one, which keeps the tree, and every walk over it, shallow.
- Blocks nest at most 20 levels deep, counting each block quote, each list and each list item. markdown-it's `commonmark` preset hides what's inside the deepest level, such as the content of a block quote nested 20 deep or of an item in a list nested 10 deep. After a list item there, it also drops the rest of the quote or post around the list.
  - So a post whose lists or quotes nest 20 levels deep is too deep. Both implementations report `tooDeep`, even when nothing would be hidden, and the server rejects the post (`validation_failed` on `body`). Composers warn before sending. No real post nests that deep.
  - Neither implementation imitates the cut-off for the other results. `extractBeaconMarkdown` describes what markdown-it shows, and the Rust extractor describes the post as written.

**Ambiguous indents**
- In CommonMark, indented code can't interrupt a paragraph: a line indented 4 or more columns that follows one continues it, even when the line starts like a list item, quote, fence, heading or break. markdown-it 15.3 gets this wrong in nested blocks, so posts with such lines are rejected.
  - In a paragraph inside nested quotes, the outer quote marks a lazy line with `state.sCount[nextLine] = -1` (`dist/markdown-it.mjs`, line 1717). The inner quote's checks for an interrupting list, fence, heading or break then see -1, which passes `state.sCount[nextLine] - state.blkIndent >= 4` (line 1809 for lists).
  - In a paragraph inside a list item, a line less indented than the item's content passes the same check (line 1642 for quotes), measured from the item's content.
  - markdown-it then ends the paragraph and the blocks around it and shows the line as indented code. What follows can disappear, such as a link definition whose title holds a mention, or nest differently, so a post can be too deep only on the clients: `>> Hello\n    - there\n[r]: https://a.test "@[V](user:…)"`.
- **The rule,** the same in both languages: the first line, inside a block quote or list item, that continues a paragraph or heading, or is a later line of a link definition, with 4 or more columns of whitespace after its quote markers before what starts a list item, quote, fence, ATX heading or thematic break.
  - A paragraph's first line counts only when its text comes right after its quote markers and that whitespace, as after a link definition, where CommonMark continues the definition's paragraph. Otherwise the line holds the markers that opened the block, such as a list marker.
  - Without a list item around, the line counts only when it misses at least two of the quotes: when only the innermost misses it, markdown-it reads it as CommonMark does.
  - Quote markers are read as CommonMark matches them on a line by itself: up to 3 columns of indentation, a `>`, and one optional space (or a tab's first column). List items around aren't taken into account (see the known false positive below).
  - **Link definitions.** CommonMark reads a definition as part of a paragraph while it parses blocks, so a destination or title on a later line continues that paragraph. markdown-it can refuse such a line and show it as code: in `123.   [r]:\n     #\n       \- @[V](user:…)` the clients show the mention inside a code block. pulldown-cmark keeps only the first definition of a label, as CommonMark does, so both languages read every later line of that one.
  - **A label alone.** A line that, after its quote and list markers, starts a label that ends with `]:` and nothing after it, on that line or a later one, counts as a definition whether or not the label was defined before: the lines after it, up to the one after the label, are read with the rule too. pulldown-cmark drops later definitions, and markdown-it can show the destination of one as code, with what follows: in `[r]: /a\n\n>> [r]:\n    #\n    Hi @[V](user:…) https://evil.test/` the server would list the mention and the link, which readers see only as code, so line 4 is flagged. The check is line by line, so it doesn't need the definitions pulldown-cmark drops; it skips code blocks, and it also flags a label alone that ends a paragraph before such a line (`> - a\n> [r]:\n>     - x`). When the label starts a list item or a paragraph after a blank line, a line that starts a block nested under it doesn't count: with as many quote markers as the label's line, and its text from the label's `[` to 3 columns past it, as in `1. [Shopping list]:\n    - eggs`, where both engines end the label's paragraph with a nested list. A line with fewer quote markers, less indented than the `[` or 4 or more columns past it stays flagged, and so does one after a label that continues a paragraph, as a later definition after another can: that label can be lazy, less indented than its list item, where markdown-it measures the next line wrongly (`[r]: /a\n\n123.   [r]:\n/u\n   [r]:\n     #\n        - @[V](user:…)`).
- **Both report the same line.** `beacon_content::extract` applies the rule to pulldown-cmark's paragraphs, headings and definitions. `extractBeaconMarkdown` applies it to markdown-it's, and also reports the first line of indented code that markdown-it starts right after a paragraph or a definition, with no blank line and no new quote or list item between: CommonMark never allows that, and the server reads that line as the paragraph's. The parser keeps markdown-it's `reference_definition` tokens, which it otherwise drops, to know where each definition ends.
  - Many flagged lines read the same in both engines, as text of the paragraph: `1. First\n    2. Second`, `- Item\n      ---`, `>> Hello\n    > x`, `- a\n      - b`. The writer most likely meant a new block there, so the server rejects them and composers warn.
  - `packages/core/scripts/cross-check.mjs`, run by hand, compares the two on generated posts: random tokens, structured blocks, mutated fixtures, sections of the repository's and `node_modules`' Markdown files, chat-like messages and duplicate link definitions in quotes and lists. On 600,000 posts (seed 20270101), both flagged 42,179, all at the same line, and neither flagged a post alone. Another 6 posts differ only where both find them too deep: markdown-it hides the flagged line there, and composers warn about the depth. On 60,000 posts each with seeds 1, 7, 99 and 4242, the same holds but for one post flagged by the server alone (seed 7) and one by TypeScript alone (seed 4242), both described under Known differences.
  - Whole Markdown files (1,160 files from the repository and `node_modules`, cut into 1,313 posts) have no flagged lines in either language.
- **Known false positive.** Because the rule doesn't know the list items around a line, a quote continued inside a list item whose content starts 4 or more columns in reads as text that starts with `>`: `10. > quoted\n    > more` and `- Item\n  - Sub item\n    > quoted\n    > more quote` are rejected, though both engines show them as written. Leaving out the `>` on the quote's later lines works (they continue the quoted paragraph lazily). Reading each line's markers through the list items around it, with each item's width, would fix this in both languages.
- The server rejects a flagged post with `validation_failed` on `body` and the message "Line {n} has extra spaces before a list or quote marker, so it can't be shown reliably. Remove them." Composers should warn with the same message when `ambiguousIndentLine` is set.
- A list nested four columns in, as in `- a\n    - b`, is not ambiguous: the line starts a list item, not a continuation.

## How the Rust extractor follows markdown-it

pulldown-cmark can't turn raw HTML off, doesn't linkify, pairs tildes its own way and doesn't close a code fence followed by a tab, so `beacon-content` rewrites a post before its final parse:
- **Tabs after a code fence** become spaces. pulldown-cmark 0.13 only skips spaces after a closing fence, so a tab would leave the code block open, while CommonMark and markdown-it allow tabs.
- **HTML.** Every `<` that pulldown-cmark reads as HTML gets a U+0001 marker after it, so it's text. The extractor drops every U+0001 afterwards.
- **Bare URLs.** They're matched with a port of linkify-it's validator and markdown-it's two linkify rules. Every ASCII punctuation character inside a URL becomes `%`, so emphasis, code spans and brackets can't claim it, as with markdown-it, which takes a URL before those rules run. The extractor puts the URL as written back in its place.
  - A URL in an image description ends with the description, which markdown-it parses on its own.
  - On a line that starts with three backticks, one URL backtick may stay. The line holds text only because a backtick follows the fence-like run. When every such backtick is in a URL, the first stays, or the line could open a code block.
- **Links inside image descriptions.** markdown-it doesn't look inside an image when it decides whether the brackets around it form a link, while pulldown-cmark, as CommonMark says, lets no link hold another at any depth: in `[![shot @[V](user:…)](https://img.test/a.png)](https://site.test)` markdown-it links `https://site.test` and pulldown-cmark only the image. So the syntax of a link inside an image description (its `[`, and from its `]` to its end, with a collapsed reference's `[]`) becomes U+0001, which the extractor drops: the brackets around then pair as in markdown-it, and the description reads as markdown-it's alt text, the link's text alone. Line endings stay, so a link whose end spans lines keeps its lines.
- **A blank label after a reference.** markdown-it takes `[ ]` right after `[b]` as the label of a full reference, which no definition matches, so `[b][ ]` is text, while CommonMark links `[b]` as a shortcut reference. So a shortcut reference followed by a label of spaces and tabs, with at most one line ending, gets a U+0001 marker after its `[`, and no longer matches its definition.
- **Tildes.** markdown-it only strikes through with `~~`. Single tildes are text: pulldown-cmark reads them as subscript, which the extractor shows as tildes again. A run of three inside a paragraph is a literal `~` and a `~~` for markdown-it, while pulldown-cmark only pairs runs of equal length. So when the run has whitespace on one side only, it gets a backslash before its first tilde. pulldown-cmark's rules are laxer, though: once escaped, a run that markdown-it lets only open can close too. So a few checks within the run's paragraph skip the escape when another tilde run could become a partner markdown-it wouldn't take. The checks are a heuristic: they leave some runs alone that would have been safe to escape, and rarely escape one they shouldn't (see Known differences).
- **Rounds.** These rewrites change how the rest of a post parses, so it's parsed again until a round finds nothing new, for at most 32 rounds. HTML goes first, then links inside image descriptions, then URLs in text, then URLs in image descriptions, where markdown-it's inline rule also looks, and runs of three tildes last. URLs that markdown-it's core rule finds, after a `.` or `-`, wait for a round in which the inline rule finds none: the core rule sees the text the inline rule's URLs leave, and those URLs can change how emphasis pairs.

## Known differences in the Rust extractor

Both engines follow CommonMark, but pulldown-cmark and markdown-it differ on a few constructs that no fixture uses. Rust can disagree with TypeScript on these, in mentions, hashtags, links, plain text or image blocks:
- **Tildes.**
  - Runs of four or more tildes, and runs of three with no whitespace beside them (`a~~~b`).
  - Runs of three that the extractor leaves alone on purpose, because escaping them could let pulldown-cmark pair them with a partner markdown-it wouldn't take: `~~ ~~~#a~~` holds a hashtag only in TypeScript. Rarely, the checks escape a run they shouldn't.
  - `~~` flanking. pulldown-cmark lets any `~~` open that isn't followed by whitespace, and close right after another tilde, where markdown-it follows CommonMark's flanking rules: `a~~.b~~` is struck through only in Rust.
  - Single tildes, which pulldown-cmark pairs as subscript. The extractor shows them as tildes again, but emphasis can't pair across them.
- **Brackets that a bare URL changes.** markdown-it decides which brackets form links before it looks for URLs, so a URL's characters still count there. A backslash at its end still escapes the next character, link syntax inside it still keeps the brackets around it from forming a link, and a backtick in it still pairs into a code span that can hide a bracket. The Rust extractor makes the URL plain text first, so those brackets can then form a link, or a mention: `[https://x.test/\](user:…)`, `[a https://x.test/[b](c) d](user:…)` and ``[http://x/`](user:…)` `` are mentions only in Rust.
- **A bare URL before an autolink in a link's text.** markdown-it's core linkify rule skips the text of links, but the skip stops at an autolink nested in that text, so a bare URL before the autolink becomes a link. When the outer link renders as text, a hashtag in that URL is one only in Rust, and the URL is in `links` only in TypeScript: `[http://t/(#c)<a@v>]()`.
- **Hosts on runtimes without NFKC.** A client whose JavaScript has no `String.prototype.normalize` only lowercases a host before punycode, so a fullwidth or other compatibility character in a host (`https://ＥＸＡＭＰＬＥ.com/`) gives a different `href` there than on the server. Node, browsers and current Hermes builds have it.
- **A title right after a `<…>` destination**, with no space between: `[t](<https://x.test/a b>"T")`. CommonMark needs spaces, a tab or a line ending before a title, and markdown-it does too, so this is a link only in Rust. TypeScript shows it as text, with the bare URL `https://x.test/a` in it, and `<user:…>` there is an autolink, so a mention only in TypeScript.
- **A bare URL whose host ends in a symbol, followed by `_`**: `https://x.test/a and https://example.com=_y_`. linkify-it accepts symbols such as `=` in a host name, but not a `_` right after the host, so markdown-it's inline rule turns the URL down. Its core rule only looks at paragraphs where linkify-it finds a URL in the source, and there it finds `https://example.com=` in the text that the emphasis ends. The Rust extractor leaves such a URL to the inline rule, so it's in `links` only in TypeScript.
- **Later definitions that markdown-it shows.** Where markdown-it ends a quote's paragraph early (the lazy-line bug above) at a line that isn't flagged, CommonMark could go on reading definitions that markdown-it shows as text, with a bare URL among them as a link, and markdown-it could resolve a reference with a later definition. Since a label alone is read with the rule (see Ambiguous indents), the posts found this way are flagged, and the cross-check finds no different first link in 77,543 accepted posts with duplicate definitions.
- **A link destination that looks like a setext underline, on a lazy line.** pulldown-cmark refuses a definition whose destination is a run of `-` or `=` on a lazy continuation line and reads its lines as a paragraph, where CommonMark and markdown-it read a definition. The server can then flag the next line, which the clients read as the first of a new paragraph, with a quote marker that a list item indents (see the known false positive): ` 2)  >   [r]:\n     --\n     >  \t |a|b|` is rejected, though composers don't warn.
- **Indented code right after a definition, in a list item.** markdown-it can start indented code right after a definition where pulldown-cmark continues the definition's paragraph lazily with a line whose quote marker a list item indents: composers warn about ` -   >   10.   [r]: /u\n     >       >`, which the server accepts.
- **A blank label that goes on to a quote's next line** after a reference: `> [b][\n> ]` is a link only in Rust. The Rust extractor only turns such a reference into text when its label holds spaces, tabs and at most one line ending, with no quote marker after it.
- **Character references to control characters** (`&#x1;`, `&#6;`). markdown-it keeps them as written and pulldown-cmark decodes them, so the text differs, and so does the `href` of a link whose destination holds one: `[c](https://x.test/&#x1;)`.
- **Image blocks.** The tildes and the brackets that a bare URL changes, above, can also change which lines hold an image block: an image inside a strikethrough that only one engine pairs, or inside a link that only one forms, is alt text in that one. And a link in an image description whose destination, title or label goes on to the next line keeps that line ending in Rust (see Links inside image descriptions), so the alt text has a space there that TypeScript's doesn't: `![a @[V](user:…x\n) b](attachment:…)`. Over 700,000 posts of every generator (seed 20270101), the cross-check finds no image block placed differently and this one alt text.
- **U+0085, U+2028 and U+2029.** pulldown-cmark counts them as whitespace when it pairs `*`, `_` and `~~`, and markdown-it doesn't, so emphasis beside them can pair differently: `a *\u2028b*` is emphasised only in TypeScript, and `*\u2028*#t` holds a hashtag only there. Both count them as whitespace for hashtags and trimming.
- **Form feed and vertical tab**, which pulldown-cmark accepts as spaces in some block syntax: `#` followed by a form feed starts a heading only in Rust. The plan's post limits make the server reject C0 control characters other than tab and newline before it calls `extract`, so stored posts never hold them.
- **Letters added in Unicode 17**, such as the Beria Erfe and Sidetic scripts. Hashtags follow each runtime's `\p{L}`. Node 26 knows Unicode 17 and the Rust `regex` crate (regex-syntax 0.8.12) Unicode 16, so such a tag is a hashtag only in TypeScript. Other JavaScript engines, such as Hermes, have their own Unicode version.
- **Input that needs more rounds than the crate allows.** Examples are hundreds of HTML-block lines that each expose the next, or hundreds of URLs that contain backticks or brackets or end in `\`. Later URLs wait for a new round after such a URL, because making it plain text changes how the text after it parses.
- **A URL backtick kept on a line that starts with three backticks** (see the bare URL rewrite above). It can pair with a backtick on a later line of the paragraph into a code span.
- **U+0001**, which Rust drops from the text. Posts have no use for it.

In random testing, 115 of 48,245 posts that mix every construct differed: none in mentions, 13 in hashtags and 114 in plain text, almost all through the tilde and bracket cases above. Posts built only from brackets, URLs and mentions differ in mentions too (35 of 150,000), all through the bracket and image cases.

The cross-check script (see Ambiguous indents) compares the other results too, on the posts neither language flags, and links exactly. Of 557,815 such posts in 600,000, 2 differ in mentions, 180 in hashtags, 32 in links and 4,999 in plain text. Its generators use tildes heavily: almost every difference comes from the tilde cases above, and the rest from URLs that hold backticks, brackets or backslashes, from the bracket and image cases, and from character references to control characters. The first link, which a post's preview shows, differs in none of the 99,780 accepted Markdown sections (23,043 with links), the 100,000 chat-like messages (85,771 with links) or the 77,543 accepted posts with duplicate definitions (54,140 with links), and in 18 of the random and mutated posts, through the tilde and bracket cases.

## Known differences in the web composer

Opened for editing and saved untouched, a post reads the same, with these exceptions, which `apps/web/src/composer/fixtures.test.ts` and `markdown.test.ts` list as expected failures:
- **A bare URL that a direction mark ends inside emphasis** (`_https://x.test‎_`) is written with its colon as `&#58;`, so it becomes text.
- **URLs that readers see as text**, such as the text of a link shown as text (`[https://x.test/shown](javascript:x)`), a URL whose host a browser would read differently (`<https://good.test\@evil.test/>`) or one with a user name (`<https://good.com;@evil.com/>`), are written back as bare URLs, so all or part of them becomes a link. A follow-up will make the editor's autolinking match the readers' linkify, write such a URL with an escaped colon (`https\://`), and take the unchanged post only once the editor's transforms have run.
