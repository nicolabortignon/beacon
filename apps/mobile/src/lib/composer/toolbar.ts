// The composer's Markdown toolbar, without React: bold, italic, bulleted and numbered lists, quote,
// code, link and the text style (paragraph or heading 1 to 3). Each action becomes insertions (and, to
// toggle off, deletions) of Markdown characters around the selection, so mentions in the selection
// stay mentions. Pure, so it can be unit-tested in Node.

import { mentionRanges, replaceRange, type EditResult, type Range, type Segment, type Selection, type TextEdit, displayText } from './segments';

/** A line's block style, as the web editor's Text style picker offers it. */
export type TextStyle = 'paragraph' | 'h1' | 'h2' | 'h3';

export type ToolbarFormat = 'bold' | 'italic' | 'list' | 'numbered' | 'quote' | 'code' | 'link' | TextStyle;

export interface FormatPlan {
  /** In the original text's offsets, ascending and not overlapping. */
  readonly edits: readonly TextEdit[];
  readonly selection: Selection;
}

/** Grows a selection that ends inside a mention to cover it, so markers never split a mention. */
export function expandToMentions(selection: Selection, mentions: readonly Range[]): Selection {
  let { start, end } = selection;
  for (const mention of mentions) {
    if (mention.start < start && start < mention.end) start = mention.start;
    if (mention.start < end && end < mention.end) end = mention.end;
  }
  return { start, end };
}

const insertAt = (at: number, text: string): TextEdit => ({ start: at, end: at, text });
const deleteRange = (start: number, end: number): TextEdit => ({ start, end, text: '' });

/** Wraps the selection in `marker`, or unwraps it when it's already wrapped in exactly that marker. */
function wrap(text: string, selection: Selection, marker: string): FormatPlan {
  const { start, end } = selection;
  const size = marker.length;
  const markerChar = marker.charAt(0);
  const wrapped =
    start >= size &&
    text.slice(start - size, start) === marker &&
    text.slice(end, end + size) === marker &&
    // `*` inside `**bold**` is part of the bold marker, not italic.
    text.charAt(start - size - 1) !== markerChar &&
    text.charAt(end + size) !== markerChar;
  if (wrapped && start !== end) {
    return { edits: [deleteRange(start - size, start), deleteRange(end, end + size)], selection: { start: start - size, end: end - size } };
  }
  if (start === end) return { edits: [insertAt(start, marker + marker)], selection: { start: start + size, end: start + size } };
  return { edits: [insertAt(start, marker), insertAt(end, marker)], selection: { start: start + size, end: end + size } };
}

function lineStart(text: string, offset: number): number {
  return text.lastIndexOf('\n', offset - 1) + 1;
}

function lineEnd(text: string, offset: number): number {
  const newline = text.indexOf('\n', offset);
  return newline === -1 ? text.length : newline;
}

/** Starts of the lines the selection touches; a selection ending at a line's start leaves that line out. */
function touchedLineStarts(text: string, selection: Selection): number[] {
  const last = selection.end > selection.start && text.charAt(selection.end - 1) === '\n' ? selection.end - 1 : selection.end;
  const starts: number[] = [];
  let offset = lineStart(text, selection.start);
  for (;;) {
    starts.push(offset);
    const end = lineEnd(text, offset);
    if (end >= last || end === text.length) break;
    offset = end + 1;
  }
  return starts;
}

/** Where an offset ends up after edits (ascending, original offsets); insertions at it push it on. */
export function mapOffset(offset: number, edits: readonly TextEdit[]): number {
  let delta = 0;
  for (const edit of edits) {
    if (edit.start > offset) break;
    if (edit.end <= offset) {
      delta += edit.text.length - (edit.end - edit.start);
      continue;
    }
    return edit.start + delta + edit.text.length;
  }
  return offset + delta;
}

/** The lines a block action applies to: those the selection touches, less blank ones when there are several. */
function blockLines(text: string, selection: Selection): number[] {
  const all = touchedLineStarts(text, selection);
  // In a selection of several lines, blank lines stay blank (they separate paragraphs).
  const starts = all.length > 1 ? all.filter((start) => lineEnd(text, start) > start) : all;
  return starts.length > 0 ? starts : all;
}

const BULLET = /^- /;
const NUMBER = /^(\d{1,9})\. /;
const HEADING = /^(#{1,6}) /;
const QUOTE = /^> /;

/** The first of `patterns` that the line at `start` begins with, or ''. */
function prefixAt(text: string, start: number, patterns: readonly RegExp[]): string {
  const line = text.slice(start, lineEnd(text, start));
  for (const pattern of patterns) {
    const match = pattern.exec(line);
    if (match) return match[0];
  }
  return '';
}

/** Starts each line with `prefixFor(its index)`, in place of any prefix matching `replaces`. */
function setPrefixes(text: string, selection: Selection, lines: readonly number[], prefixFor: (index: number) => string, replaces: readonly RegExp[]): FormatPlan {
  const edits: TextEdit[] = [];
  lines.forEach((start, index) => {
    const current = prefixAt(text, start, replaces);
    const next = prefixFor(index);
    if (current !== next) edits.push({ start, end: start + current.length, text: next });
  });
  return { edits, selection: { start: mapOffset(selection.start, edits), end: mapOffset(selection.end, edits) } };
}

/** Adds `prefix` to every touched line, or removes it when every touched line has it already. */
function prefixLines(text: string, selection: Selection, prefix: string): FormatPlan {
  const lines = blockLines(text, selection);
  const remove = lines.every((start) => text.startsWith(prefix, start));
  const edits = remove
    ? lines.map((start) => deleteRange(start, start + prefix.length))
    : lines.filter((start) => !text.startsWith(prefix, start)).map((start) => insertAt(start, prefix));
  return { edits, selection: { start: mapOffset(selection.start, edits), end: mapOffset(selection.end, edits) } };
}

/** The number on the line above `start`, when it's a numbered list item; otherwise 0. */
function numberAbove(text: string, start: number): number {
  if (start === 0) return 0;
  const match = NUMBER.exec(prefixAt(text, lineStart(text, start - 1), [NUMBER]));
  return match ? Number(match[1]) : 0;
}

/**
 * A bulleted or numbered list of the touched lines, or plain lines again when they're all that kind
 * of list already. A list item of the other kind, or a heading, becomes an item of this one, as in the
 * web editor; a numbered list carries on from a numbered item just above.
 */
function list(text: string, selection: Selection, ordered: boolean): FormatPlan {
  const lines = blockLines(text, selection);
  const own = ordered ? NUMBER : BULLET;
  if (lines.every((start) => prefixAt(text, start, [own]) !== '')) return setPrefixes(text, selection, lines, () => '', [own]);
  const first = ordered ? numberAbove(text, lines[0] ?? 0) + 1 : 1;
  return setPrefixes(text, selection, lines, (index) => (ordered ? `${first + index}. ` : '- '), [BULLET, NUMBER, HEADING]);
}

/** Makes the touched lines paragraphs or headings; a list item or a quote becomes one too, as in the web editor. */
function textStyle(text: string, selection: Selection, style: TextStyle): FormatPlan {
  const prefix = style === 'paragraph' ? '' : `${'#'.repeat(Number(style.slice(1)))} `;
  return setPrefixes(text, selection, blockLines(text, selection), () => prefix, [HEADING, BULLET, NUMBER, QUOTE]);
}

/** The text style of the selected lines, for the Text style menu; null for list items, quotes, smaller headings or a mix. */
export function textStyleAt(text: string, selection: Selection): TextStyle | null {
  const ordered = { start: Math.min(selection.start, selection.end), end: Math.max(selection.start, selection.end) };
  const styles = new Set(
    blockLines(text, ordered).map((start): TextStyle | null => {
      const heading = HEADING.exec(prefixAt(text, start, [HEADING]));
      if (heading) return (['h1', 'h2', 'h3'] as const)[(heading[1] ?? '').length - 1] ?? null;
      return prefixAt(text, start, [BULLET, NUMBER, QUOTE]) === '' ? 'paragraph' : null;
    }),
  );
  return styles.size === 1 ? ([...styles][0] ?? null) : null;
}

/** Inline code for part of a line; a fenced code block when the selection spans lines. */
function code(text: string, selection: Selection): FormatPlan {
  const selected = text.slice(selection.start, selection.end);
  if (!selected.includes('\n')) return wrap(text, selection, '`');
  const blockStart = lineStart(text, selection.start);
  const blockEnd = lineEnd(text, selection.end - (text.charAt(selection.end - 1) === '\n' ? 1 : 0));
  const open = '```\n';
  const close = '\n```';
  return {
    edits: [insertAt(blockStart, open), insertAt(blockEnd, close)],
    selection: { start: selection.start + open.length, end: Math.min(selection.end, blockEnd) + open.length },
  };
}

/** `[selection](https://)` with the caret after `https://`; `[](https://)` with the caret in the brackets. */
function link(selection: Selection): FormatPlan {
  const { start, end } = selection;
  const tail = '](https://';
  if (start === end) return { edits: [insertAt(start, `[${tail})`)], selection: { start: start + 1, end: start + 1 } };
  const caret = end + 1 + tail.length;
  return { edits: [insertAt(start, '['), insertAt(end, `${tail})`)], selection: { start: caret, end: caret } };
}

export function planFormat(text: string, selection: Selection, mentions: readonly Range[], format: ToolbarFormat): FormatPlan {
  const ordered = { start: Math.min(selection.start, selection.end), end: Math.max(selection.start, selection.end) };
  const expanded = expandToMentions(ordered, mentions);
  switch (format) {
    case 'bold':
      return wrap(text, expanded, '**');
    case 'italic':
      return wrap(text, expanded, '*');
    case 'code':
      return code(text, expanded);
    case 'link':
      return link(expanded);
    case 'list':
      return list(text, expanded, false);
    case 'numbered':
      return list(text, expanded, true);
    case 'quote':
      return prefixLines(text, expanded, '> ');
    case 'paragraph':
    case 'h1':
    case 'h2':
    case 'h3':
      return textStyle(text, expanded, format);
  }
}

/** Applies a toolbar action to the segments; the input must then be given the new selection. */
export function applyFormat(segments: readonly Segment[], selection: Selection, format: ToolbarFormat): EditResult {
  const plan = planFormat(displayText(segments), selection, mentionRanges(segments), format);
  let next: readonly Segment[] = segments;
  // From the end, so earlier offsets stay valid.
  for (const edit of [...plan.edits].reverse()) next = replaceRange(next, edit, [{ kind: 'text', text: edit.text }]).segments;
  return { segments: [...next], selection: plan.selection, adjusted: true, remnant: null };
}
