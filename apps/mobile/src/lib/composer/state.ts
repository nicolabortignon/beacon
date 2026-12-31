// The composer screen's state, without React: segments, the selections the input reported, and the
// selection the input must be moved to when the composer changed the text itself (a mention removed
// whole, a suggestion, a toolbar action). Pure, so it can be unit-tested in Node.

import {
  applyEdit,
  applyTextChange,
  displayText,
  inferEdit,
  insertHashtag,
  insertMention,
  mentionRanges,
  type EditResult,
  type Range,
  type Segment,
  type Selection,
  type TextEdit,
} from './segments';
import { applyFormat, type ToolbarFormat } from './toolbar';

/**
 * After the composer removed a mention whole, until the input shows the new text: what the input
 * showed, and where the mention's remaining characters sit in it. The input drops the composer's
 * text when another keystroke got there first (holding Backspace), and that keystroke is based on
 * this text, not on the composer's.
 */
export interface PendingRemoval {
  readonly native: string;
  readonly remnant: Range;
}

export interface ComposerState {
  readonly segments: readonly Segment[];
  readonly selection: Selection;
  /** The selection before `selection`, for platforms that report the new caret before the new text. */
  readonly previousSelection: Selection | null;
  /** For the input's `setSelection`; a new `version` each time the composer moves the caret itself. */
  readonly forced: { readonly selection: Selection; readonly version: number } | null;
  readonly pending: PendingRemoval | null;
}

export type ComposerAction =
  /** A post being edited: its text, with the caret at the end. */
  | { readonly type: 'load'; readonly segments: readonly Segment[] }
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'selection'; readonly selection: Selection }
  | { readonly type: 'mention'; readonly token: Range; readonly person: { readonly id: string; readonly displayName: string } }
  | { readonly type: 'hashtag'; readonly token: Range; readonly tag: string }
  | { readonly type: 'format'; readonly format: ToolbarFormat };

export const initialComposerState: ComposerState = {
  segments: [],
  selection: { start: 0, end: 0 },
  previousSelection: null,
  forced: null,
  pending: null,
};

function force(state: ComposerState, selection: Selection): ComposerState['forced'] {
  return { selection, version: (state.forced?.version ?? 0) + 1 };
}

function withResult(state: ComposerState, result: EditResult): ComposerState {
  return {
    segments: result.segments,
    selection: result.selection,
    previousSelection: null,
    forced: result.adjusted ? force(state, result.selection) : state.forced,
    pending: null,
  };
}

const editSize = (edit: TextEdit) => edit.end - edit.start + edit.text.length;

/**
 * A keystroke the input applied to its own text while the composer's text hadn't reached it yet.
 * It's mapped onto the composer's text, where the removed mention's characters are gone: deleting
 * more of them changes nothing, and edits elsewhere land in the same place.
 */
function followNative(state: ComposerState, pending: PendingRemoval, edit: TextEdit, next: string): ComposerState {
  const { remnant } = pending;
  const size = remnant.end - remnant.start;
  const toComposer = (offset: number) => (offset <= remnant.start ? offset : offset >= remnant.end ? offset - size : remnant.start);
  const result = applyEdit(state.segments, { start: toComposer(edit.start), end: toComposer(edit.end), text: edit.text });
  let nextRemnant: Range | null = null;
  if (!result.adjusted) {
    if (edit.end <= remnant.start) {
      const shift = edit.text.length - (edit.end - edit.start);
      nextRemnant = { start: remnant.start + shift, end: remnant.end + shift };
    } else if (edit.start >= remnant.end) {
      nextRemnant = remnant;
    } else if (edit.text === '') {
      // A deletion reaching into the mention's characters: fewer of them are left.
      const start = Math.min(remnant.start, edit.start);
      const left = size - (Math.min(remnant.end, edit.end) - Math.max(remnant.start, edit.start));
      nextRemnant = { start, end: start + left };
    }
  }
  return {
    segments: result.segments,
    selection: result.selection,
    previousSelection: null,
    // The input shows something else: give it the composer's caret with the composer's text.
    forced: force(state, result.selection),
    // Typing among the mention's characters, or reaching another mention, is too tangled to follow:
    // the next change is read against the composer's text again.
    pending: nextRemnant !== null && nextRemnant.end > nextRemnant.start ? { native: next, remnant: nextRemnant } : null,
  };
}

export function composerReducer(state: ComposerState, action: ComposerAction): ComposerState {
  switch (action.type) {
    case 'load': {
      const end = displayText(action.segments).length;
      const selection = { start: end, end };
      return { segments: action.segments, selection, previousSelection: null, forced: force(state, selection), pending: null };
    }
    case 'text': {
      const { pending } = state;
      if (pending !== null) {
        // Which text was this keystroke applied to: the composer's, or the input's own?
        const onComposer = inferEdit(displayText(state.segments), action.text, state.selection.start, mentionRanges(state.segments));
        const onNative = inferEdit(pending.native, action.text, state.selection.start);
        if (editSize(onNative) < editSize(onComposer)) return followNative(state, pending, onNative, action.text);
      }
      const result = applyTextChange(state.segments, action.text, state.selection, state.previousSelection);
      const next = withResult(state, result);
      return result.remnant !== null ? { ...next, pending: { native: action.text, remnant: result.remnant } } : next;
    }
    case 'selection':
      return { ...state, previousSelection: state.selection, selection: action.selection };
    case 'mention':
      return withResult(state, insertMention(state.segments, action.token, action.person));
    case 'hashtag':
      return withResult(state, insertHashtag(state.segments, action.token, action.tag));
    case 'format':
      return withResult(state, applyFormat(state.segments, state.selection, action.format));
  }
}
