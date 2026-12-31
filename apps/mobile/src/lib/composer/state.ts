// The composer screen's state, without React: segments, the last selection the input reported,
// and the selection the input must be moved to when the composer changed the text itself (a
// mention removed whole, a suggestion, a toolbar action). Pure, so it can be unit-tested in Node.

import { displayText, applyTextChange, insertHashtag, insertMention, type EditResult, type Range, type Segment, type Selection } from './segments';
import { applyFormat, type ToolbarFormat } from './toolbar';

export interface ComposerState {
  readonly segments: readonly Segment[];
  readonly selection: Selection;
  /** For the input's `setSelection`; a new `version` each time the composer moves the caret itself. */
  readonly forced: { readonly selection: Selection; readonly version: number } | null;
}

export type ComposerAction =
  /** A post being edited: its text, with the caret at the end. */
  | { readonly type: 'load'; readonly segments: readonly Segment[] }
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'selection'; readonly selection: Selection }
  | { readonly type: 'mention'; readonly token: Range; readonly person: { readonly id: string; readonly displayName: string } }
  | { readonly type: 'hashtag'; readonly token: Range; readonly tag: string }
  | { readonly type: 'format'; readonly format: ToolbarFormat };

export const initialComposerState: ComposerState = { segments: [], selection: { start: 0, end: 0 }, forced: null };

function withResult(state: ComposerState, result: EditResult): ComposerState {
  return {
    segments: result.segments,
    selection: result.selection,
    forced: result.adjusted ? { selection: result.selection, version: (state.forced?.version ?? 0) + 1 } : state.forced,
  };
}

export function composerReducer(state: ComposerState, action: ComposerAction): ComposerState {
  switch (action.type) {
    case 'load': {
      const end = displayText(action.segments).length;
      const selection = { start: end, end };
      return { segments: action.segments, selection, forced: { selection, version: (state.forced?.version ?? 0) + 1 } };
    }
    case 'text':
      return withResult(state, applyTextChange(state.segments, action.text, state.selection));
    case 'selection':
      return { ...state, selection: action.selection };
    case 'mention':
      return withResult(state, insertMention(state.segments, action.token, action.person));
    case 'hashtag':
      return withResult(state, insertHashtag(state.segments, action.token, action.tag));
    case 'format':
      return withResult(state, applyFormat(state.segments, state.selection, action.format));
  }
}
