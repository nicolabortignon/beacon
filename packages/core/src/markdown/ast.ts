/**
 * The Beacon Markdown syntax tree, as described in the v0.0.3 plan
 * (docs/plans/2026-12-31-v0.0.3-groups-posts.md) and contracts/beacon-markdown/README.md.
 * Renderers on web and mobile map it to their own components; nothing in it is HTML.
 */

export type Block =
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'heading'; level: 1 | 2 | 3; children: Inline[] }
  | { type: 'quote'; children: Block[] }
  | { type: 'list'; ordered: boolean; start: number | null; items: Block[][] }
  | { type: 'code'; lang: string | null; text: string }
  | { type: 'divider' };

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'strong' | 'em' | 'del'; children: Inline[] }
  | { type: 'code'; text: string }
  /** `href` is percent-encoded and only ever uses `http:`, `https:` or `mailto:`. */
  | { type: 'link'; href: string; children: Inline[] }
  /** `userId` is a lowercase UUID; `name` is plain text. */
  | { type: 'mention'; userId: string; name: string }
  /** `tag` is normalised (NFC, then lowercase); `text` is as written, without the `#`. */
  | { type: 'hashtag'; tag: string; text: string }
  | { type: 'break' };

/** What the server stores for a post, and what search and notifications show. */
export interface BeaconMarkdownExtract {
  /** Unique user IDs (lowercase UUIDs), in order of first appearance. */
  mentions: string[];
  /** Unique normalised tags, in order of first appearance. */
  hashtags: string[];
  /**
   * Unique `http(s)` link destinations outside code, in order of first appearance: explicit links,
   * autolinks, bare URLs and images, which render as links. Each is the link's `href` as the tree
   * has it: percent-encoded, with a lowercase scheme and a host mapped as URL parsers map it (NFKC,
   * lowercase) and in punycode (see href.ts). Mentions and `mailto:` links are left out. A post's
   * link preview is for the first one. The server's list is the same, string for string.
   */
  links: string[];
  /** What a reader sees: blocks, list items and line breaks separated by `\n`, trimmed. */
  plainText: string;
  /**
   * Whether block quotes, lists and list items nest 20 levels deep, counting each of them.
   * markdown-it hides content in such a post, so the server rejects it and composers should warn
   * before sending.
   */
  tooDeep: boolean;
  /**
   * The 1-based line where markdown-it ended a paragraph at a line indented 4 or more columns and
   * showed that line as code, or null. CommonMark never lets indented code interrupt a paragraph:
   * the line continues it, as on the server. markdown-it 15.3 measures the indentation wrongly
   * when the line starts like a list item, quote, fence, heading or break and the paragraph sits in
   * nested quotes or a list item. What follows can then nest differently or disappear, such as a
   * link definition. The server rejects such a post, so composers should warn: "Line {n} has extra
   * spaces before a list or quote marker, so it can't be shown reliably. Remove them."
   */
  ambiguousIndentLine: number | null;
}
