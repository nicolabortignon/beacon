/*
 * TEMPORARY: remove when feature/content lands.
 *
 * The Beacon Markdown parser (`parseBeaconMarkdown`, `normaliseHashtag`, `serializeMention`,
 * `activeTokenAt`) is being written in @beacon/core by the content track (E3). Until it's merged,
 * this file holds:
 * - a local copy of the AST types, exactly as the v0.0.3 plan writes them
 *   (docs/plans/2026-12-31-v0.0.3-groups-posts.md, Contracts → Beacon Markdown → AST);
 * - stand-ins for the functions, so the app runs. They do not parse Markdown.
 *
 * Once @beacon/core exports them, replace this file's contents with re-exports from
 * @beacon/core and delete the stand-ins.
 */

/** TEMPORARY copy of the plan's AST; @beacon/core will export it. */
export type Block =
  | {type: 'paragraph'; children: Inline[]}
  | {type: 'heading'; level: 1 | 2 | 3; children: Inline[]}
  | {type: 'quote'; children: Block[]}
  | {type: 'list'; ordered: boolean; start: number | null; items: Block[][]}
  | {type: 'code'; lang: string | null; text: string}
  | {type: 'divider'};

/** TEMPORARY copy of the plan's AST; @beacon/core will export it. */
export type Inline =
  | {type: 'text'; text: string}
  | {type: 'strong' | 'em' | 'del'; children: Inline[]}
  | {type: 'code'; text: string}
  | {type: 'link'; href: string; children: Inline[]}
  | {type: 'mention'; userId: string; name: string}
  | {type: 'hashtag'; tag: string; text: string} // tag: normalised; text: as written, without '#'
  | {type: 'break'};

/**
 * TEMPORARY stand-in for @beacon/core's `parseBeaconMarkdown`. It interprets no Markdown: the
 * source is shown as plain text, with blank lines separating paragraphs and single newlines as
 * line breaks. Nothing in it can become a link or markup, so it's safe, just plain.
 */
export function parseBeaconMarkdown(source: string): Block[] {
  return source
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n/)
    .map(paragraph => paragraph.trim())
    .filter(paragraph => paragraph !== '')
    .map(paragraph => ({
      type: 'paragraph',
      children: paragraph
        .split('\n')
        .flatMap((line, index): Inline[] =>
          index === 0 ? [{type: 'text', text: line}] : [{type: 'break'}, {type: 'text', text: line}]
        )
    }));
}

/**
 * TEMPORARY stand-in for @beacon/core's `normaliseHashtag`: Unicode NFC, then lowercase. The
 * server's normalisation is the one that counts; `normalize` is guarded because not every
 * JavaScript engine has it.
 */
export function normaliseHashtag(tag: string): string {
  const composed = typeof tag.normalize === 'function' ? tag.normalize('NFC') : tag;
  return composed.toLowerCase();
}

/**
 * TEMPORARY stand-in for @beacon/core's `serializeMention`: `@[Name](user:<id>)`. The plan has it
 * escape `]` and `\`; this also escapes `[`, since an unmatched one would keep the link label
 * open (CommonMark balances brackets in labels).
 */
export function serializeMention(name: string, userId: string): string {
  return `@[${name.replace(/[[\]\\]/g, character => `\\${character}`)}](user:${userId})`;
}
