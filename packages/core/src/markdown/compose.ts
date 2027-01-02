// Helpers for composers: writing mentions and image blocks as Beacon Markdown, and finding the
// mention or hashtag being typed at the caret so a composer can offer suggestions.

import { MAX_HASHTAG_LENGTH } from './hashtags';
import { codePointLength, isTokenBoundary, trimWhiteSpace } from './text';

// Every ASCII punctuation character. CommonMark lets a backslash escape any of them, and escaped
// they're plain text, so nothing in a name can become brackets, formatting, code, an autolink or a
// character reference.
const ASCII_PUNCTUATION = /[!-\/:-@[-`{-~]/g;
const LINE_BREAK = /\r\n?|\n/g;
// Control characters other than tab. None belong in a name, and parsers don't keep them all: NUL
// becomes U+FFFD.
const CONTROL = /[\0-\x08\x0b-\x1f\x7f-\x9f]/g;
// A UUID in the 8-4-4-4-12 hexadecimal form, as a mention's destination needs it.
const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Writes a mention as Beacon Markdown: `@[Name](user:<uuid>)`, with every ASCII punctuation
 * character in the name backslash-escaped and the UUID in lowercase. Parsing the result gives one
 * mention with exactly this name, whatever characters it holds.
 *
 * Names are single-line text without surrounding whitespace, which the parser would trim: line
 * breaks become spaces, other control characters except tab are dropped and the name is trimmed.
 * A name that is empty after that can't form a mention.
 *
 * @throws TypeError when `userId` isn't a UUID in the 8-4-4-4-12 hexadecimal form (in any case).
 * User IDs come from the directory, so that's a bug in the caller; written anyway, the link would
 * show as plain text rather than as a mention.
 */
export function serializeMention(name: string, userId: string): string {
  if (typeof userId !== 'string' || !USER_ID.test(userId)) {
    throw new TypeError('serializeMention needs a UUID as the user ID');
  }
  const clean = trimWhiteSpace(name.replace(LINE_BREAK, ' ').replace(CONTROL, ''));
  return `@[${clean.replace(ASCII_PUNCTUATION, '\\$&')}](user:${userId.toLowerCase()})`;
}

// Characters that break a line without being control characters (U+2028, U+2029), and invisible
// formatting the server refuses in an image's description: the zero-width space, direction marks
// (the Arabic letter mark too), embeddings, overrides and isolates, and the byte order mark.
// Joiners stay: emoji need them.
const SEPARATORS = /[\u2028\u2029\t]/g;
const INVISIBLE_FORMATTING = /[\u200b\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069\ufeff]/g;
// Noncharacters, which no text needs: the web composer's export uses them as stand-ins for
// Markdown characters in the text, and one in an alt text would come back as one of those.
const STAND_INS = /[\ufdd0-\ufdef]/g;

/** The longest description of an image placed in a post, in code points (the server's limit). */
export const MAX_IMAGE_ALT_LENGTH = 300;

/**
 * An image's description as a placed image keeps it, and as the server accepts it: one line
 * (line breaks and tabs become spaces), without control characters, invisible formatting or the
 * noncharacters U+FDD0 to U+FDEF, and trimmed. Composers clean what's typed with this, and keep
 * the attachment's description the same.
 */
export function cleanImageAlt(alt: string): string {
  return trimWhiteSpace(
    alt
      .replace(LINE_BREAK, ' ')
      .replace(SEPARATORS, ' ')
      .replace(CONTROL, '')
      .replace(INVISIBLE_FORMATTING, '')
      .replace(STAND_INS, ''),
  );
}

/**
 * Writes an image block as Beacon Markdown: `![alt](attachment:<uuid>)`, with the alt text cleaned
 * (see cleanImageAlt), every ASCII punctuation character in it backslash-escaped, and the UUID in
 * lowercase. On a line of its own, parsing the result gives one image block with exactly the
 * cleaned alt text, whatever characters it holds.
 *
 * @throws TypeError when `attachmentId` isn't a UUID in the 8-4-4-4-12 hexadecimal form (in any
 * case). Attachment IDs come from the server, so that's a bug in the caller; written anyway, the
 * image would show as its alt text.
 */
export function serializeImage(alt: string, attachmentId: string): string {
  if (typeof attachmentId !== 'string' || !USER_ID.test(attachmentId)) {
    throw new TypeError('serializeImage needs a UUID as the attachment ID');
  }
  return `![${cleanImageAlt(alt).replace(ASCII_PUNCTUATION, '\\$&')}](attachment:${attachmentId.toLowerCase()})`;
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

const HASHTAG_CHAR = /[\p{L}\p{M}\p{Nd}_\u200c\u200d]/u;
// Names are searched word by word: letters, marks, digits, zero-width (non-)joiners and the
// punctuation found inside names.
const MENTION_CHAR = /[\p{L}\p{M}\p{Nd}_.'\u2019\u200c\u200d-]/u;
// While a tag is being typed it may end with a joiner, which the next letter follows.
const HASHTAG_QUERY = /^(?:\p{L}[\p{L}\p{M}\p{Nd}_\u200c\u200d]*)?$/u;
/** Longest mention query, in code points. */
const MAX_MENTION_QUERY = 64;

/** The code point that ends at `index` (exclusive): one UTF-16 unit, or two for a surrogate pair. */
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
 * whitespace, one of `( [ { " ' “ ‘ «` or a direction mark (LRM, RLM, ALM). Returns null when the
 * caret isn't in one.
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
