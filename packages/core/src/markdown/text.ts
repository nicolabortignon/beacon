// Character classes shared by the parser and the composer helpers. They match the Rust crate
// (crates/content) exactly, so both sides agree on hashtag boundaries and trimming.

// Unicode White_Space, which is what Rust's char::is_whitespace uses. JavaScript's \s and trim()
// differ: they include U+FEFF and leave out U+0085.
// Every White_Space character is a single UTF-16 unit.
const WHITE_SPACE = /[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/;

/**
 * Characters after which a hashtag may start, besides whitespace: opening brackets and quotes, and
 * the invisible direction marks (LRM, RLM and the Arabic letter mark) that right-to-left text
 * often holds.
 */
const HASHTAG_OPENERS = '([{"\'\u201c\u2018\u00ab\u200e\u200f\u061c';

export function isWhiteSpace(char: string): boolean {
  return WHITE_SPACE.test(char);
}

/**
 * Removes White_Space from both ends. Loops rather than regular expressions: a pattern such as
 * `/\s+$/` is retried from every position of a long run of spaces inside the text, which takes
 * quadratic time.
 */
export function trimWhiteSpace(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && isWhiteSpace(text.charAt(start))) start++;
  while (end > start && isWhiteSpace(text.charAt(end - 1))) end--;
  return text.slice(start, end);
}

/** Whether a hashtag (or, in a composer, a mention) may start after `char`. */
export function isTokenBoundary(char: string): boolean {
  return isWhiteSpace(char) || HASHTAG_OPENERS.includes(char);
}

/**
 * Unicode NFC where the runtime supports it. Some Hermes builds have no (working)
 * String.prototype.normalize; there the text is returned unchanged, because the server's
 * normalisation is the one that counts.
 */
export function toNfc(text: string): string {
  try {
    return typeof text.normalize === 'function' ? text.normalize('NFC') : text;
  } catch {
    return text;
  }
}

/** Counts code points rather than UTF-16 units. */
export function codePointLength(text: string): number {
  let length = 0;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    // A high surrogate followed by a low one is a single code point.
    if (unit >= 0xd800 && unit <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
    }
    length++;
  }
  return length;
}
