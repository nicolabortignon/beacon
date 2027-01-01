// Bare URLs end before a direction mark (U+200E, U+200F or U+061C), as if the text ended there.
// Right-to-left text often puts one right after a URL, and linkify-it would take it into the host
// or path, which breaks the link. crates/content/src/linkify.rs ends URLs at the same marks.

import type { MarkdownIt, StateInline } from 'markdown-it';

/** The left-to-right, right-to-left and Arabic letter marks. */
const DIRECTION_MARK = /[\u200e\u200f\u061c]/g;

/** Where the direction marks are in each inline source, found once per source. */
const markPositions = new WeakMap<StateInline, number[]>();

/** The position of the first direction mark in `state.src` from `from` on, or `end` if none comes before it. */
function firstMark(state: StateInline, from: number, end: number): number {
  let marks = markPositions.get(state);
  if (marks === undefined) {
    marks = [];
    for (const mark of state.src.matchAll(DIRECTION_MARK)) marks.push(mark.index);
    markPositions.set(state, marks);
  }
  let low = 0;
  let high = marks.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((marks[middle] ?? end) < from) low = middle + 1;
    else high = middle;
  }
  return Math.min(marks[low] ?? end, end);
}

function isAsciiAlpha(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isSchemeChar(code: number): boolean {
  return isAsciiAlpha(code) || (code >= 0x30 && code <= 0x39) || code === 0x2b || code === 0x2d || code === 0x2e;
}

/**
 * markdown-it 15.3's inline linkify rule, which takes a bare URL at its `://` while inline
 * parsing runs, before emphasis, with one change: linkify-it reads the text only up to the next
 * direction mark. It used to read the rest of the paragraph at each `://`, and when marks kept
 * cutting the links short, the time grew with the square of the paragraph's length.
 */
function linkifyToDirectionMark(state: StateInline, silent: boolean): boolean {
  if (silent) return false;
  if (!state.md.options.linkify) return false;
  if (state.linkLevel > 0) return false;
  const pos = state.pos;
  const max = state.posMax;
  if (pos + 3 > max) return false;
  if (state.src.charCodeAt(pos) !== 0x3a) return false;
  if (state.src.charCodeAt(pos + 1) !== 0x2f) return false;
  if (state.src.charCodeAt(pos + 2) !== 0x2f) return false;
  const protoMin = pos - Math.min(10, state.pending.length, pos);
  let protoStart = pos;
  while (protoStart > protoMin && isSchemeChar(state.src.charCodeAt(protoStart - 1))) protoStart--;
  if (protoStart === pos || !isAsciiAlpha(state.src.charCodeAt(protoStart))) return false;
  const protoLength = pos - protoStart;
  const link = state.md.linkify.matchAtStart(state.src.slice(protoStart, firstMark(state, protoStart, max)));
  if (!link) return false;
  let url = link.url;
  if (url.length <= protoLength) return false;
  let urlEnd = url.length;
  while (urlEnd > 0 && url.charCodeAt(urlEnd - 1) === 0x2a) urlEnd--;
  if (urlEnd !== url.length) url = url.slice(0, urlEnd);
  const fullUrl = state.md.normalizeLink(url);
  if (!state.md.validateLink(fullUrl)) return false;
  state.pending = state.pending.slice(0, -protoLength);
  const open = state.push('link_open', 'a', 1);
  open.attrs = [['href', fullUrl]];
  open.markup = 'linkify';
  open.info = 'auto';
  const text = state.push('text', '', 0);
  text.content = state.md.normalizeLinkText(url);
  const close = state.push('link_close', 'a', -1);
  close.markup = 'linkify';
  close.info = 'auto';
  state.pos += url.length - protoLength;
  return true;
}

/**
 * Makes both linkify rules end a bare URL before a direction mark: the inline rule is replaced
 * (see linkifyToDirectionMark), and linkify-it's test and match, which the core rule calls on the
 * text left in a paragraph, read each run between marks on its own.
 */
export function endUrlsAtDirectionMarks(md: MarkdownIt): void {
  md.inline.ruler.at('linkify', linkifyToDirectionMark);
  const linkify = md.linkify;
  const test = linkify.test.bind(linkify);
  const match = linkify.match.bind(linkify);
  /** The runs of `text` between direction marks, and where each starts. */
  const runs = (text: string): Array<{ start: number; text: string }> => {
    const found: Array<{ start: number; text: string }> = [];
    let start = 0;
    for (const mark of text.matchAll(DIRECTION_MARK)) {
      found.push({ start, text: text.slice(start, mark.index) });
      start = mark.index + mark[0].length;
    }
    found.push({ start, text: text.slice(start) });
    return found;
  };
  linkify.test = (text) => (text.search(DIRECTION_MARK) < 0 ? test(text) : runs(text).some((run) => test(run.text)));
  linkify.match = (text) => {
    if (text.search(DIRECTION_MARK) < 0) return match(text);
    const found = runs(text).flatMap((run) =>
      (match(run.text) ?? []).map((link) =>
        Object.assign(Object.create(Object.getPrototypeOf(link) as object) as typeof link, link, {
          index: link.index + run.start,
          lastIndex: link.lastIndex + run.start,
        }),
      ),
    );
    return found.length > 0 ? found : null;
  };
}
