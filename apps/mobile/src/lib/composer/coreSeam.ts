// TEMPORARY stand-ins for functions that Track E3 (`feature/content`) adds to `@beacon/core`.
// The rest of the composer imports them from here only, so the swap is this one file. When that
// branch lands, replace the body of this file with:
//
//   import { extractBeaconMarkdown } from '@beacon/core';
//   export { activeTokenAt, serializeMention, type ActiveToken } from '@beacon/core';
//   export function countMentionsAndHashtags(source: string): BodyCounts {
//     const { mentions, hashtags } = extractBeaconMarkdown(source);
//     return { mentions: mentions.length, hashtags: hashtags.length };
//   }
//
// and delete coreSeam.test.ts (the core suite covers these). Nothing here parses Markdown: the
// renderer and the server use the real parsers.

/** The `@` or `#` word being typed at the caret, as the plan defines it for composers. */
export interface ActiveToken {
  readonly kind: 'mention' | 'hashtag';
  /** The text after `@` or `#`, possibly empty. */
  readonly query: string;
  /** Index of the `@` or `#`. */
  readonly start: number;
  /** End of the word, which may continue after the caret. */
  readonly end: number;
}

export interface BodyCounts {
  /** Distinct people mentioned. */
  readonly mentions: number;
  /** Distinct hashtags, normalised. */
  readonly hashtags: number;
}

/** Characters a mention query may contain: names, with apostrophes and hyphens. */
const MENTION_CHARS = "[\\p{L}\\p{M}\\p{Nd}_'’-]";
/** Characters after a hashtag's first letter (the contract's rule). */
const HASHTAG_CHARS = '[\\p{L}\\p{M}\\p{Nd}_]';
const MAX_QUERY = 50;
/** A token starts at the beginning of the text or after one of these (the contract's hashtag rule). */
const BOUNDARY = /[\s([{"'“‘«]/u;

const TOKEN_BEFORE_CARET = new RegExp(`([@#])((?:${MENTION_CHARS})*)$`, 'u');
const MENTION_AFTER_CARET = new RegExp(`^(?:${MENTION_CHARS})*`, 'u');
const HASHTAG_AFTER_CARET = new RegExp(`^(?:${HASHTAG_CHARS})*`, 'u');
const HASHTAG_QUERY = new RegExp(`^(?:\\p{L}${HASHTAG_CHARS}*)?$`, 'u');

/** How far back from the caret a token can start: 50 code points, each up to two UTF-16 units. */
const WINDOW = 2 * MAX_QUERY + 1;

export function activeTokenAt(text: string, caret: number): ActiveToken | null {
  if (caret < 0 || caret > text.length) return null;
  const windowStart = Math.max(0, caret - WINDOW);
  const before = TOKEN_BEFORE_CARET.exec(text.slice(windowStart, caret));
  if (before === null) return null;
  const start = windowStart + before.index;
  // A single UTF-16 unit is enough: every boundary character is in the Basic Multilingual Plane.
  if (start > 0 && !BOUNDARY.test(text.charAt(start - 1))) return null;
  const kind = before[1] === '@' ? 'mention' : 'hashtag';
  const after = (kind === 'mention' ? MENTION_AFTER_CARET : HASHTAG_AFTER_CARET).exec(text.slice(caret, caret + WINDOW))?.[0] ?? '';
  const end = caret + after.length;
  const query = text.slice(start + 1, end);
  if (Array.from(query).length > MAX_QUERY) return null;
  if (kind === 'hashtag' && !HASHTAG_QUERY.test(query)) return null;
  return { kind, query, start, end };
}

/**
 * `@[Name](user:<uuid>)`. Backslashes and both brackets in the name are escaped, so names such as
 * "Ann [Contractor]" stay one mention. (The plan names only `]` and `\`; an unescaped `[` would
 * split the link, so it's escaped here too, and flagged for the content track.)
 */
export function serializeMention(name: string, userId: string): string {
  return `@[${name.replace(/[\\[\]]/g, (character) => `\\${character}`)}](user:${userId.toLowerCase()})`;
}

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const MENTION_LINK = new RegExp(`\\[((?:\\\\[\\s\\S]|[^\\\\\\]])+)\\]\\(user:(${UUID})\\)`, 'g');
const HASHTAG = new RegExp(`(^|[\\s([{"'“‘«])#(\\p{L}${HASHTAG_CHARS}*)`, 'gu');
/** Fenced code blocks and code spans, which hold no mentions or hashtags. */
const CODE = /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*$|(?![\s\S]))|(`+)[^`\n][\s\S]*?\2/gm;

/** Approximate counts for the composer's limit check; the server's count is the one that counts. */
export function countMentionsAndHashtags(source: string): BodyCounts {
  const text = source.replace(CODE, ' ');
  const mentions = new Set<string>();
  for (const match of text.matchAll(MENTION_LINK)) mentions.add((match[2] ?? '').toLowerCase());
  const hashtags = new Set<string>();
  for (const match of text.matchAll(HASHTAG)) {
    const tag = match[2] ?? '';
    if (Array.from(tag).length <= MAX_QUERY) hashtags.add(normalise(tag));
  }
  return { mentions: mentions.size, hashtags: hashtags.size };
}

function normalise(tag: string): string {
  // Hermes may lack normalize; the server's normalisation is the one that counts.
  const composed = typeof tag.normalize === 'function' ? tag.normalize('NFC') : tag;
  return composed.toLowerCase();
}
