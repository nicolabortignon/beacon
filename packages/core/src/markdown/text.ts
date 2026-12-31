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

/** The length of a list marker at `index` (`-`, `*`, `+`, or 1–9 digits and `.` or `)`) followed by
 * a space, a tab or the end of the line, or 0. */
function listMarkerLength(text: string, index: number, end: number): number {
  let length = 0;
  const first = text.charCodeAt(index);
  if (first === 0x2d || first === 0x2a || first === 0x2b) {
    length = 1;
  } else {
    while (length < 9 && index + length < end && isAsciiDigit(text.charCodeAt(index + length))) length++;
    const delimiter = text.charCodeAt(index + length);
    if (length === 0 || index + length >= end || (delimiter !== 0x2e && delimiter !== 0x29)) return 0;
    length++;
  }
  const next = index + length;
  return next >= end || text.charCodeAt(next) === 0x20 || text.charCodeAt(next) === 0x09 ? length : 0;
}

/** Whether `line` holds nothing but spaces, tabs, `>` and list markers. */
export function isBlankAfterMarkers(line: string): boolean {
  let index = 0;
  while (index < line.length) {
    const unit = line.charCodeAt(index);
    if (unit === 0x20 || unit === 0x09 || unit === 0x3e) {
      index++;
      continue;
    }
    const marker = listMarkerLength(line, index, line.length);
    if (marker === 0) return false;
    index += marker;
  }
  return true;
}

function isAsciiDigit(unit: number): boolean {
  return unit >= 0x30 && unit <= 0x39;
}

/**
 * Expands to spaces, up to the next tab stop (every 4 columns from the start of the line), every
 * tab in a line's block prefix that comes after a `>`, or that a `>` follows with only spaces and
 * tabs between. The block prefix is the leading run of spaces, tabs, `>` and list markers (`-`,
 * `*`, `+`, or 1–9 digits and `.` or `)`) followed by a space, a tab or the end of the line. Every
 * other tab stays. Lines end at `\n`, `\r\n` or `\r`.
 *
 * Both parsers get tabs next to a `>` wrong. markdown-it 15.3 counts tab stops inside a block quote
 * nested in another from the wrong column: its blockquote rule sets `bsCount` without the columns
 * of the quotes around it. pulldown-cmark 0.13, on the server, takes a `>` that a tab pushes to
 * the fourth column or beyond as continuing a block quote: it skips three columns of indentation,
 * splitting the tab, then accepts the `>` without checking what is left of the tab. Either makes
 * quotes and lists nest differently, so the clients and the server could disagree about what a
 * post holds. With the tabs expanded first they read the same blocks. `parseBeaconMarkdown` and
 * `extractBeaconMarkdown` do it before anything else, as `beacon_content::extract` does; posts are
 * stored as written.
 */
export function normaliseBlockTabs(source: string): string {
  if (!source.includes('\t')) return source;
  let output = '';
  let copied = 0;
  let lineStart = 0;
  while (lineStart <= source.length) {
    let end = lineStart;
    while (end < source.length && source.charCodeAt(end) !== 0x0a && source.charCodeAt(end) !== 0x0d) end++;
    let column = 0;
    let quoted = false;
    // The end of the run of spaces and tabs holding the current tab, and whether a `>` follows it.
    let blanksEnd = lineStart;
    let blanksBeforeQuote = false;
    let index = lineStart;
    while (index < end) {
      const unit = source.charCodeAt(index);
      if (unit === 0x20) {
        column++;
        index++;
      } else if (unit === 0x09) {
        if (index >= blanksEnd) {
          blanksEnd = index;
          while (blanksEnd < end && (source.charCodeAt(blanksEnd) === 0x20 || source.charCodeAt(blanksEnd) === 0x09)) {
            blanksEnd++;
          }
          blanksBeforeQuote = blanksEnd < end && source.charCodeAt(blanksEnd) === 0x3e;
        }
        const width = 4 - (column % 4);
        if (quoted || blanksBeforeQuote) {
          output += `${source.slice(copied, index)}${' '.repeat(width)}`;
          copied = index + 1;
        }
        column += width;
        index++;
      } else if (unit === 0x3e) {
        quoted = true;
        column++;
        index++;
      } else {
        const marker = listMarkerLength(source, index, end);
        if (marker === 0) break;
        column += marker;
        index += marker;
      }
    }
    lineStart = end + 1;
  }
  return copied === 0 ? source : output + source.slice(copied);
}
