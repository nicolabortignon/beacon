// The composer's Markdown toolbar, without React: bold, italic, list, quote, code and link. Each
// action becomes insertions (and, to toggle off, deletions) of Markdown characters around the
// selection, so mentions in the selection stay mentions. Pure, so it can be unit-tested in Node.

import { mentionRanges, replaceRange, type EditResult, type Range, type Segment, type Selection, type TextEdit, displayText } from './segments';

export type ToolbarFormat = 'bold' | 'italic' | 'list' | 'quote' | 'code' | 'link';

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

/** Adds `prefix` to every touched line, or removes it when every touched line has it already. */
function prefixLines(text: string, selection: Selection, prefix: string): FormatPlan {
  const all = touchedLineStarts(text, selection);
  // In a selection of several lines, blank lines stay blank (they separate paragraphs).
  const starts = all.length > 1 ? all.filter((start) => lineEnd(text, start) > start) : all;
  const lines = starts.length > 0 ? starts : all;
  const remove = lines.every((start) => text.startsWith(prefix, start));
  const edits = remove
    ? lines.map((start) => deleteRange(start, start + prefix.length))
    : lines.filter((start) => !text.startsWith(prefix, start)).map((start) => insertAt(start, prefix));
  return { edits, selection: { start: mapOffset(selection.start, edits), end: mapOffset(selection.end, edits) } };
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
      return prefixLines(text, expanded, '- ');
    case 'quote':
      return prefixLines(text, expanded, '> ');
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
