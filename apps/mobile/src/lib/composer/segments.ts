// The composer's model, without React. The TextInput shows plain text with mentions as a styled
// `@Name`, never as Markdown; alongside it the composer keeps a list of segments (text and
// mentions). Every change the input reports is turned back into one edit and applied to the
// segments: deleting into a mention removes the whole mention, and typing inside one turns it back
// into plain text. On send, the segments are serialised to Beacon Markdown. Pure, so it can be
// unit-tested in Node.

import { activeTokenAt, parseBeaconMarkdown, serializeMention, type ActiveToken, type Block, type Inline } from '@beacon/core';

export type Segment =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'mention'; readonly userId: string; readonly name: string };

/** Offsets in the text the input shows, in UTF-16 code units as React Native reports them. */
export interface Selection {
  readonly start: number;
  readonly end: number;
}

/** Replace `[start, end)` of the shown text with `text`. */
export interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface Range {
  readonly start: number;
  readonly end: number;
}

export interface SegmentSpan extends Range {
  readonly segment: Segment;
}

/** How a mention reads in the input and in posts. */
export function mentionLabel(name: string): string {
  return `@${name}`;
}

export function segmentText(segment: Segment): string {
  return segment.kind === 'text' ? segment.text : mentionLabel(segment.name);
}

/** The text the input shows. */
export function displayText(segments: readonly Segment[]): string {
  return segments.map(segmentText).join('');
}

/** Each segment with its offsets in the shown text. */
export function segmentSpans(segments: readonly Segment[]): SegmentSpan[] {
  let offset = 0;
  return segments.map((segment) => {
    const start = offset;
    offset += segmentText(segment).length;
    return { segment, start, end: offset };
  });
}

export function mentionRanges(segments: readonly Segment[]): Range[] {
  return segmentSpans(segments).flatMap(({ segment, start, end }) => (segment.kind === 'mention' ? [{ start, end }] : []));
}

/** Adjacent text segments merged and empty ones dropped, so every edit sees one shape. */
export function normalizeSegments(segments: readonly Segment[]): Segment[] {
  const result: Segment[] = [];
  for (const segment of segments) {
    if (segment.kind === 'text') {
      if (segment.text === '') continue;
      const last = result[result.length - 1];
      if (last?.kind === 'text') {
        result[result.length - 1] = { kind: 'text', text: last.text + segment.text };
        continue;
      }
    }
    result.push(segment);
  }
  return result;
}

// Working out what changed

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;
/** True when `index` falls between the two halves of an emoji or other astral character. */
const splitsPair = (text: string, index: number) =>
  index > 0 && index < text.length && isHighSurrogate(text.charCodeAt(index - 1)) && isLowSurrogate(text.charCodeAt(index));

function touchesMention(edit: TextEdit, mentions: readonly Range[]): boolean {
  return mentions.some((mention) =>
    edit.end > edit.start ? edit.start < mention.end && edit.end > mention.start : mention.start < edit.start && edit.start < mention.end,
  );
}

/**
 * The single edit that turns `previous` into `next`. When characters repeat, an insertion or
 * deletion could have happened at several places; `caretHint` (the last selection reported, which
 * on some platforms arrives just before the text and on others just after) picks the place nearest
 * the caret, then one that leaves mentions intact.
 */
export function inferEdit(previous: string, next: string, caretHint: number, mentions: readonly Range[] = []): TextEdit {
  const minLength = Math.min(previous.length, next.length);
  let prefix = 0;
  while (prefix < minLength && previous.charCodeAt(prefix) === next.charCodeAt(prefix)) prefix++;
  let suffix = 0;
  while (suffix < minLength && previous.charCodeAt(previous.length - 1 - suffix) === next.charCodeAt(next.length - 1 - suffix)) suffix++;

  if (previous === next) {
    const caret = Math.min(Math.max(caretHint, 0), previous.length);
    return { start: caret, end: caret, text: '' };
  }

  if (prefix + suffix < minLength) {
    // One region was replaced (autocorrect, a paste over a selection, a predictive suggestion).
    while (prefix > 0 && (splitsPair(previous, prefix) || splitsPair(next, prefix))) prefix--;
    while (suffix > 0 && (splitsPair(previous, previous.length - suffix) || splitsPair(next, next.length - suffix))) suffix--;
    return { start: prefix, end: previous.length - suffix, text: next.slice(prefix, next.length - suffix) };
  }

  // A pure insertion or deletion of `size` units, starting anywhere in [low, high].
  const deleting = previous.length > next.length;
  const size = Math.abs(previous.length - next.length);
  const low = Math.max(0, minLength - suffix);
  const high = Math.min(prefix, minLength);
  let best: TextEdit | null = null;
  let bestScore: readonly number[] = [];
  for (let start = low; start <= high; start++) {
    if (splitsPair(previous, start) || splitsPair(next, start) || splitsPair(deleting ? previous : next, start + size)) continue;
    const edit: TextEdit = deleting ? { start, end: start + size, text: '' } : { start, end: start, text: next.slice(start, start + size) };
    // The hint is the caret either before the change (start for typing, start + size for Backspace)
    // or after it (start + size for typing, start for Backspace).
    const distance = Math.min(Math.abs(start - caretHint), Math.abs(start + size - caretHint));
    const score = [distance, touchesMention(edit, mentions) ? 1 : 0, start === caretHint ? 0 : 1];
    if (best === null || compareScores(score, bestScore) < 0) {
      best = edit;
      bestScore = score;
    }
  }
  // Only reachable if every place splits a character, which a real input never reports.
  return best ?? { start: prefix, end: previous.length - suffix, text: next.slice(prefix, next.length - suffix) };
}

function compareScores(a: readonly number[], b: readonly number[]): number {
  for (let index = 0; index < a.length; index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

// Applying edits

export interface EditResult {
  readonly segments: Segment[];
  /** Where the caret goes: after the inserted text. */
  readonly selection: Selection;
  /**
   * True when the result isn't simply the edit applied to the shown text, because the edit reached
   * into a mention and the whole mention went. The input must then be given the caret.
   */
  readonly adjusted: boolean;
  /**
   * When a mention went whole: where its remaining characters sit in the text the input shows (the
   * edit applied as typed), until the composer's text reaches the input.
   */
  readonly remnant: Range | null;
}

/**
 * Replaces `[start, end)` of the shown text with `replacement`. A deletion that reaches into a
 * mention grows to cover all of it. Anything that puts text into a mention (typing inside it, typing
 * or pasting over part of it, autocorrect) turns that mention back into the text it shows, edited,
 * so the result is exactly what the input shows.
 */
export function replaceRange(segments: readonly Segment[], range: Range, replacement: readonly Segment[]): EditResult {
  const spans = segmentSpans(segments);
  let { start, end } = range;
  if (end > start && displayText(replacement) === '') {
    for (const span of spans) {
      if (span.segment.kind === 'mention' && start < span.end && end > span.start) {
        start = Math.min(start, span.start);
        end = Math.max(end, span.end);
      }
    }
  }
  const before: Segment[] = [];
  const after: Segment[] = [];
  for (const span of spans) {
    if (span.end <= start) before.push(span.segment);
    else if (span.start >= end) after.push(span.segment);
    else {
      // Text cut by the range keeps what lies outside it. A mention here either lies inside the
      // range (removed) or contains the insertion point (kept as the text it showed).
      const text = segmentText(span.segment);
      before.push({ kind: 'text', text: text.slice(0, Math.max(0, start - span.start)) });
      after.push({ kind: 'text', text: text.slice(Math.max(0, end - span.start)) });
    }
  }
  const inserted = displayText(replacement).length;
  const caret = start + inserted;
  const adjusted = start !== range.start || end !== range.end;
  return {
    segments: normalizeSegments([...before, ...replacement, ...after]),
    selection: { start: caret, end: caret },
    adjusted,
    // Only deletions grow, so the input shows the mention's characters outside the deleted range.
    remnant: adjusted ? { start, end: start + (range.start - start) + (end - range.end) } : null,
  };
}

export function applyEdit(segments: readonly Segment[], edit: TextEdit): EditResult {
  return replaceRange(segments, edit, [{ kind: 'text', text: edit.text }]);
}

/**
 * The edit when `range` was replaced by whatever now stands in its place, or null when the texts
 * outside the range don't match (so the change happened somewhere else).
 */
export function selectionReplacement(previous: string, next: string, range: Selection): TextEdit | null {
  const { start, end } = range;
  if (end <= start || end > previous.length) return null;
  const insertedEnd = next.length - (previous.length - end);
  if (insertedEnd < start) return null;
  if (previous.slice(0, start) !== next.slice(0, start) || previous.slice(end) !== next.slice(insertedEnd)) return null;
  return { start, end, text: next.slice(start, insertedEnd) };
}

/**
 * Applies a change the input reported: its new text, given the last selection reported and the one
 * before it. When text was selected, typing or pasting replaces exactly that selection: plain diffing
 * can't tell typing "@" over a selected "@Ann" from deleting "Ann". Platforms that report the new
 * caret before the new text leave the selection in `previousSelection`, with the caret just after
 * what was typed.
 */
export function applyTextChange(
  segments: readonly Segment[],
  next: string,
  selection: Selection,
  previousSelection: Selection | null = null,
): EditResult {
  const shown = displayText(segments);
  const fromSelection = selectionReplacement(shown, next, selection);
  const fromPrevious = fromSelection === null && previousSelection !== null && selection.start === selection.end ? selectionReplacement(shown, next, previousSelection) : null;
  const edit =
    fromSelection ??
    (fromPrevious !== null && fromPrevious.start + fromPrevious.text.length === selection.start ? fromPrevious : null) ??
    inferEdit(shown, next, selection.start, mentionRanges(segments));
  return applyEdit(segments, edit);
}

// Suggestions

/** The `@` or `#` word at the caret, found within the text around it (never inside a mention). */
export function activeToken(segments: readonly Segment[], selection: Selection): ActiveToken | null {
  if (selection.start !== selection.end) return null;
  const caret = selection.start;
  for (const span of segmentSpans(segments)) {
    if (span.segment.kind !== 'text' || caret < span.start || caret > span.end) continue;
    const token = activeTokenAt(span.segment.text, caret - span.start);
    return token === null ? null : { ...token, start: token.start + span.start, end: token.end + span.start };
  }
  return null;
}

/**
 * Replaces the typed `@query` with a mention and a space, unless a space already follows. Someone who
 * can't be mentioned (see canMention) leaves the text as typed.
 */
export function insertMention(segments: readonly Segment[], token: Range, person: { readonly id: string; readonly displayName: string }): EditResult {
  if (!canMention(person)) return { segments: [...segments], selection: { start: token.end, end: token.end }, adjusted: false, remnant: null };
  const spaceFollows = /^\s/.test(displayText(segments).slice(token.end, token.end + 1));
  const mention: Segment = { kind: 'mention', userId: person.id, name: person.displayName };
  const result = replaceRange(segments, token, spaceFollows ? [mention] : [mention, { kind: 'text', text: ' ' }]);
  const caret = result.selection.start + (spaceFollows ? 1 : 0);
  return { ...result, selection: { start: caret, end: caret }, adjusted: true };
}

/** Replaces the typed `#query` with the chosen tag and a space, unless a space already follows. */
export function insertHashtag(segments: readonly Segment[], token: Range, tag: string): EditResult {
  const spaceFollows = /^\s/.test(displayText(segments).slice(token.end, token.end + 1));
  const result = replaceRange(segments, token, [{ kind: 'text', text: spaceFollows ? `#${tag}` : `#${tag} ` }]);
  const caret = result.selection.start + (spaceFollows ? 1 : 0);
  return { ...result, selection: { start: caret, end: caret }, adjusted: true };
}

// Beacon Markdown

/** The Markdown source for the segments: text as typed, mentions as `@[Name](user:<uuid>)`. */
export function serializeSegments(segments: readonly Segment[]): string {
  return segments.map((segment) => (segment.kind === 'text' ? segment.text : serializeMention(segment.name, segment.userId))).join('');
}

/** Control characters the server refuses: C0 except tab and newline (a lone CR becomes a newline). */
const REFUSED_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g;

/** The body as it is sent: `\r\n` stored as `\n`, refused control characters dropped, trimmed. */
export function prepareBody(source: string): string {
  return source.replace(/\r\n?/g, '\n').replace(REFUSED_CONTROLS, '').trim();
}

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const MENTION_SOURCE = new RegExp(`@\\[((?:\\\\[\\s\\S]|[^\\\\\\]\\n])+)\\]\\(user:(${UUID})\\)`, 'g');
const USER_ID = new RegExp(`^${UUID}$`);

/**
 * Whether a mention of this person can be written: Beacon Markdown needs a UUID as the user ID
 * (serializeMention throws otherwise). The directory's IDs always are; this keeps a malformed one
 * from reaching the composer's text.
 */
export function canMention(person: { readonly id: string }): boolean {
  return USER_ID.test(person.id);
}

/** The mentions a reader of the post sees, in order. */
function parsedMentions(blocks: readonly Block[]): { readonly userId: string; readonly name: string }[] {
  const inInlines = (nodes: readonly Inline[]): { userId: string; name: string }[] =>
    nodes.flatMap((node) => (node.type === 'mention' ? [{ userId: node.userId, name: node.name }] : 'children' in node ? inInlines(node.children) : []));
  return blocks.flatMap((block) => {
    switch (block.type) {
      case 'paragraph':
      case 'heading':
        return inInlines(block.children);
      case 'quote':
        return parsedMentions(block.children);
      case 'list':
        return block.items.flatMap((item) => parsedMentions(item));
      default:
        return [];
    }
  });
}

/**
 * Segments for a post being edited: each mention becomes a mention segment again, but only where
 * serialising it gives back exactly the same characters, so editing never changes text the person
 * didn't touch. The parser decides what's a mention (not code, not escaped), as for every reader;
 * each one is matched, in order, with the next `@[…](user:…)` in the source for the same person.
 */
export function segmentsFromSource(source: string): Segment[] {
  const mentions = parsedMentions(parseBeaconMarkdown(source));
  const segments: Segment[] = [];
  let offset = 0;
  let next = 0;
  for (const match of source.matchAll(MENTION_SOURCE)) {
    const mention = mentions[next];
    if (mention === undefined) break;
    // Mention syntax that isn't a mention for readers (in code, say) is for someone else here: skip
    // it. (Code holding the very same mention ahead of the real one is taken as it, harmlessly:
    // both serialise to the same characters.)
    if ((match[2] ?? '').toLowerCase() !== mention.userId) continue;
    next++;
    if (serializeMention(mention.name, mention.userId) !== match[0]) continue;
    segments.push({ kind: 'text', text: source.slice(offset, match.index) }, { kind: 'mention', userId: mention.userId, name: mention.name });
    offset = match.index + match[0].length;
  }
  segments.push({ kind: 'text', text: source.slice(offset) });
  return normalizeSegments(segments);
}
