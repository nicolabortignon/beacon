// Excerpts of message bodies, as the server makes them for notifications and chat list previews
// (`notifications::excerpt` and `content::excerpt_lines` in crates/server). The apps make their own
// for a message that arrives live, and it must read the same as the server's once the list reloads.
// contracts/beacon-markdown/excerpts.json holds the cases both sides test.

import { CHAT_LIMITS } from './chat';
import type { AttachmentKind } from './media';
import { beaconMarkdownBlockTexts } from './markdown/extract';
import { parseBeaconMarkdown } from './markdown/parse';
import { codePointLength, isWhiteSpace } from './markdown/text';

/** Most characters (code points) of a body read for its excerpt, as on the server. */
const EXCERPT_SOURCE = 2_000;

/** What joins two lines of an excerpt when the first doesn't end in a `PAUSES` character. */
const SEPARATOR = ' · ';

/**
 * Punctuation that ends a line of an excerpt with a pause already, so a plain space is enough before
 * the next: sentence punctuation, the ellipsis and the comma, in their ASCII, full-width,
 * ideographic, Arabic and Devanagari forms. Each is a single UTF-16 unit.
 */
const PAUSES = new Set('.!?:;,…。｡．！？：；，、؟،؛۔।॥');

/** Closing quotes and brackets, which may follow the punctuation that ends a line: `"Yes."`. */
const CLOSERS = new Set('"\')]}”’»›）］｝」』〉》】');

/** Bidi embeddings, overrides and isolates. Bidi marks stay: right-to-left text needs them. */
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/u;
const CONTROL = /\p{Cc}/u;

/** A space or zero-width joiner would be left dangling before the ellipsis, as would a separator. */
const DANGLING = new Set([' ', '\u200D']);

/**
 * A message's excerpt, exactly as the server makes it for chat list previews and notifications: its
 * Beacon Markdown plain text (mentions as `@Name`, links as their text, no markup), from at most its
 * first 2,000 characters (cut at a line break when there's one), without control characters or bidi
 * embeddings, overrides and isolates, on one line. Its headings, paragraphs, list items and line
 * breaks are joined with " · ", or with a space after sentence punctuation or a comma (closing
 * quotes and brackets aside), and whitespace is collapsed. At most 140 characters (code points), the
 * last being "…" when cut, which never follows a dangling " ·". Null when no text is left.
 */
export function chatExcerpt(body: string): string | null {
  const max = CHAT_LIMITS.excerptMaxLength;
  // Hidden characters go first, so a line holding nothing else is skipped, and punctuation before
  // one still ends its line.
  const blocks = beaconMarkdownBlockTexts(parseBeaconMarkdown(excerptSource(body))).map(withoutHidden);
  return shorten(excerptLines(blocks, max), max);
}

/**
 * What stands in for a chat message's text when it has attachments and no text: in the list's
 * preview, labels and announcements. "Photo" or "3 photos" when they're all images, "File" or
 * "2 files" when they're all files, otherwise "Attachment" or "4 attachments": for a mix, and when
 * only the count is known (a list preview has `attachmentCount` alone). `kinds`, the attachments'
 * kinds in any order, counts only when it has `count` of them. Null for no attachments.
 */
export function attachmentSummary(count: number, kinds?: readonly AttachmentKind[]): string | null {
  if (!Number.isInteger(count) || count <= 0) return null;
  const known = kinds !== undefined && kinds.length === count ? kinds : [];
  const allAre = (kind: AttachmentKind) => known.length > 0 && known.every((each) => each === kind);
  if (allAre('image')) return count === 1 ? 'Photo' : `${count} photos`;
  if (allAre('file')) return count === 1 ? 'File' : `${count} files`;
  return count === 1 ? 'Attachment' : `${count} attachments`;
}

/** The start of `body` an excerpt reads: its first 2,000 code points, cut at a line break if any. */
function excerptSource(body: string): string {
  let end = 0;
  for (let count = 0; count < EXCERPT_SOURCE && end < body.length; count++) {
    end += (body.codePointAt(end) ?? 0) > 0xffff ? 2 : 1;
  }
  if (end >= body.length) return body;
  const head = body.slice(0, end);
  const lineEnd = head.lastIndexOf('\n');
  return lineEnd > 0 ? head.slice(0, lineEnd) : head;
}

function withoutHidden(text: string): string {
  let kept = '';
  for (const character of text) {
    if (isWhiteSpace(character) || !(CONTROL.test(character) || BIDI_CONTROLS.test(character))) kept += character;
  }
  return kept;
}

/** `text` split at runs of White_Space (as Rust's `split_whitespace`), without empty words. */
function words(text: string): string[] {
  const found: string[] = [];
  let start = -1;
  for (let index = 0; index <= text.length; index++) {
    // Every White_Space character is a single UTF-16 unit.
    if (index === text.length || isWhiteSpace(text.charAt(index))) {
      if (start !== -1) found.push(text.slice(start, index));
      start = -1;
    } else if (start === -1) {
      start = index;
    }
  }
  return found;
}

/** Whether `text` ends in `PAUSES` punctuation, closing quotes and brackets aside. */
function endsWithPause(text: string): boolean {
  let index = text.length - 1;
  while (index >= 0 && CLOSERS.has(text.charAt(index))) index--;
  return index >= 0 && PAUSES.has(text.charAt(index));
}

/**
 * The lines a reader sees in `blocks` (block texts, in order) on one line, as the server's
 * `content::excerpt_lines` puts them.
 *
 * - Each line (a block, or a line of one after a line break, `\n`) has its whitespace collapsed to
 *   single spaces. Lines with nothing else are skipped.
 * - Lines are joined with " · ", or with a plain space after a line that ends in `PAUSES`
 *   punctuation, closing quotes and brackets aside.
 * - It stops after the line that takes it past `enough` characters (code points).
 *
 * Exported for tests only.
 */
export function excerptLines(blocks: Iterable<string>, enough: number): string {
  let text = '';
  let length = 0;
  for (const block of blocks) {
    for (const line of block.split('\n')) {
      const found = words(line);
      if (found.length === 0) continue;
      if (text !== '') {
        const join = endsWithPause(text) ? ' ' : SEPARATOR;
        text += join;
        length += join.length;
      }
      const joined = found.join(' ');
      text += joined;
      length += codePointLength(joined);
      if (length > enough) return text;
    }
  }
  return text;
}

function trimEndWhiteSpace(text: string): string {
  let end = text.length;
  while (end > 0 && isWhiteSpace(text.charAt(end - 1))) end--;
  return text.slice(0, end);
}

function trimEndDangling(text: string): string {
  let end = text.length;
  while (end > 0 && DANGLING.has(text.charAt(end - 1))) end--;
  return text.slice(0, end);
}

/**
 * `text`, the start of an `excerptLines` cut for an ellipsis, without the separator the cut may
 * have left dangling at its end, or the whitespace around it. Exported for tests only.
 */
export function trimDanglingSeparator(text: string): string {
  const trimmed = trimEndWhiteSpace(text);
  // " ·": a "·" that ends a word is the word's.
  const separator = SEPARATOR.trimEnd();
  return trimEndWhiteSpace(trimmed.endsWith(separator) ? trimmed.slice(0, -separator.length) : trimmed);
}

/** `text`, cut to `max` code points, the last being "…". Null when it's empty. */
function shorten(text: string, max: number): string | null {
  if (text === '') return null;
  const characters = Array.from(text);
  if (characters.length <= max) return text;
  const cut = characters.slice(0, max - 1).join('');
  return `${trimEndDangling(trimDanglingSeparator(trimEndDangling(cut)))}…`;
}
