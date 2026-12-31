import { codePointLength, isTokenBoundary, toNfc } from './text';

/** The longest hashtag, in code points after the `#`, as written. */
export const MAX_HASHTAG_LENGTH = 50;

// A letter, then letters, combining marks, decimal digits, underscores or zero-width (non-)joiners,
// which Persian and other scripts need inside words. A tag never ends with a joiner: trailing ones
// are left out. Sticky, so it matches exactly at lastIndex. Maximal runs are matched and their
// length checked afterwards: a run longer than the limit is not a hashtag at all, rather than a
// truncated one.
const HASHTAG_BODY = /\p{L}[\p{L}\p{M}\p{Nd}_\u200c\u200d]*/uy;
const TRAILING_JOINERS = /[\u200c\u200d]+$/;
const WHOLE_HASHTAG_BODY = /^\p{L}(?:[\p{L}\p{M}\p{Nd}_\u200c\u200d]*[\p{L}\p{M}\p{Nd}_])?$/u;

/** NFC, then lowercase (Unicode's default, locale-independent mapping). */
function normaliseTag(body: string): string {
  return toNfc(body).toLowerCase();
}

/**
 * Normalises a tag typed by a person, with or without its leading `#`: NFC, then lowercase.
 * Returns null when it isn't a valid hashtag: a letter, then letters, marks, digits, `_` or
 * zero-width (non-)joiners, not ending with a joiner, at most 50 characters (joiners count).
 */
export function normaliseHashtag(input: string): string | null {
  const body = input.startsWith('#') ? input.slice(1) : input;
  if (!WHOLE_HASHTAG_BODY.test(body) || codePointLength(body) > MAX_HASHTAG_LENGTH) return null;
  return normaliseTag(body);
}

/** A piece of a text node: plain text, or a hashtag found in it. */
export type TextPiece = { type: 'text'; text: string } | { type: 'hashtag'; tag: string; text: string };

/**
 * Splits a merged text node into text and hashtags. `literal` holds the UTF-16 indices of
 * characters written as backslash escapes or character references; a `#` there is never a hashtag.
 */
export function splitHashtags(text: string, literal: ReadonlySet<number>): TextPiece[] {
  const pieces: TextPiece[] = [];
  let pending = 0;
  let from = 0;
  for (;;) {
    const hash = text.indexOf('#', from);
    if (hash === -1) break;
    from = hash + 1;
    if (literal.has(hash)) continue;
    // Every boundary character is in the BMP, so one UTF-16 unit is enough to check.
    if (hash > 0 && !isTokenBoundary(text.charAt(hash - 1))) continue;
    HASHTAG_BODY.lastIndex = hash + 1;
    const match = HASHTAG_BODY.exec(text);
    if (match === null) continue;
    const body = match[0].replace(TRAILING_JOINERS, '');
    from = hash + 1 + body.length;
    if (codePointLength(body) > MAX_HASHTAG_LENGTH) continue;
    if (hash > pending) pieces.push({ type: 'text', text: text.slice(pending, hash) });
    pieces.push({ type: 'hashtag', tag: normaliseTag(body), text: body });
    pending = from;
  }
  if (pending < text.length) pieces.push({ type: 'text', text: text.slice(pending) });
  return pieces;
}
