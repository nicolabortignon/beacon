// Helpers for composers: writing mentions as Beacon Markdown, and finding the mention or hashtag
// being typed at the caret so a composer can offer suggestions.

import { MAX_HASHTAG_LENGTH } from './hashtags';
import { codePointLength, isTokenBoundary, trimWhiteSpace } from './text';

// Every character that could change how the name parses inside `[…]`: the escape character,
// brackets, emphasis and strikethrough delimiters, code spans, character references, and `<`
// (autolinks). CommonMark lets a backslash escape any ASCII punctuation.
const NAME_SPECIAL = /[\\[\]*_~`&<]/g;
const LINE_BREAK = /\r\n?|\n/g;

/**
 * Writes a mention as Beacon Markdown: `@[Name](user:<uuid>)`. The name is trimmed, line breaks
 * become spaces and Markdown punctuation is escaped, so parsing the result gives back exactly this
 * name and the lowercase UUID. A name that is empty after trimming can't form a mention.
 */
export function serializeMention(name: string, userId: string): string {
  const clean = trimWhiteSpace(name.replace(LINE_BREAK, ' '));
  return `@[${clean.replace(NAME_SPECIAL, '\\$&')}](user:${userId.toLowerCase()})`;
}

/** The mention or hashtag being typed at the caret. Indices are UTF-16 offsets into the text. */
export interface ActiveToken {
  kind: 'mention' | 'hashtag';
  /** What has been typed after the `@` or `#`, up to the caret. May be empty. */
  query: string;
  /** Index of the `@` or `#`. */
  start: number;
  /** End of the token: the caret, or the end of the word the caret is in. Replace `start`–`end`. */
  end: number;
}

const HASHTAG_CHAR = /[\p{L}\p{M}\p{Nd}_]/u;
// Names are searched word by word: letters, marks, digits and the punctuation found inside names.
const MENTION_CHAR = /[\p{L}\p{M}\p{Nd}_.'\u2019-]/u;
const HASHTAG_QUERY = /^(?:\p{L}[\p{L}\p{M}\p{Nd}_]*)?$/u;
/** Longest mention query, in code points. */
const MAX_MENTION_QUERY = 64;

/** The code point that ends at `index` (exclusive), and its length in UTF-16 units. */
function codePointBefore(text: string, index: number): string {
  const low = text.charCodeAt(index - 1);
  if (index >= 2 && low >= 0xdc00 && low <= 0xdfff) {
    const high = text.charCodeAt(index - 2);
    if (high >= 0xd800 && high <= 0xdbff) return text.slice(index - 2, index);
  }
  return text.charAt(index - 1);
}

function codePointAt(text: string, index: number): string {
  const codePoint = text.codePointAt(index);
  return codePoint === undefined ? '' : String.fromCodePoint(codePoint);
}

/**
 * Finds the mention (`@query`) or hashtag (`#query`) that the caret is in or right after, for
 * composer suggestions. Like hashtags in posts, the `@` or `#` must start the text or follow
 * whitespace or one of `( [ { " ' “ ‘ «`. Returns null when the caret isn't in one.
 */
export function activeTokenAt(text: string, caret: number): ActiveToken | null {
  if (typeof text !== 'string' || !Number.isInteger(caret) || caret < 0 || caret > text.length) return null;

  // Walk back over characters that can be part of a query, to the `@` or `#` before them.
  let queryStart = caret;
  let length = 0;
  while (queryStart > 0) {
    const char = codePointBefore(text, queryStart);
    if (!MENTION_CHAR.test(char)) break;
    queryStart -= char.length;
    if (++length > MAX_MENTION_QUERY) return null;
  }
  if (queryStart === 0) return null;
  const trigger = text.charAt(queryStart - 1);
  if (trigger !== '@' && trigger !== '#') return null;
  const start = queryStart - 1;
  if (start > 0 && !isTokenBoundary(text.charAt(start - 1))) return null;

  const kind = trigger === '@' ? 'mention' : 'hashtag';
  const query = text.slice(queryStart, caret);
  if (kind === 'hashtag' && (!HASHTAG_QUERY.test(query) || codePointLength(query) > MAX_HASHTAG_LENGTH)) return null;

  // The token runs on past the caret to the end of the word.
  const partOfToken = kind === 'mention' ? MENTION_CHAR : HASHTAG_CHAR;
  let end = caret;
  while (end < text.length) {
    const char = codePointAt(text, end);
    if (!partOfToken.test(char)) break;
    end += char.length;
  }
  return { kind, query, start, end };
}
