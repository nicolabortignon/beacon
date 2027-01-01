import { describe, expect, it } from 'vitest';
import { activeToken, displayText, serializeSegments } from './segments';
import { composerReducer, initialComposerState, type ComposerAction, type ComposerState } from './state';

const ADA = { id: '0190a5d0-ac96-774b-bcce-b302099a8057', displayName: 'Ada Lovelace' };

/** Types each character at the caret, as the input reports it: new text first, then the caret. */
function typeText(state: ComposerState, typed: string): ComposerState {
  let next = state;
  for (const character of typed) {
    const shown = displayText(next.segments);
    const at = next.selection.start;
    next = composerReducer(next, { type: 'text', text: shown.slice(0, at) + character + shown.slice(at) });
    next = composerReducer(next, { type: 'selection', selection: { start: at + 1, end: at + 1 } });
  }
  return next;
}

function backspace(state: ComposerState): ComposerState {
  const shown = displayText(state.segments);
  const at = state.selection.start;
  const next = composerReducer(state, { type: 'text', text: shown.slice(0, at - 1) + shown.slice(at) });
  return composerReducer(next, { type: 'selection', selection: { start: at - 1, end: at - 1 } });
}

const run = (actions: ComposerAction[], from = initialComposerState) => actions.reduce(composerReducer, from);

describe('composerReducer', () => {
  it('writes a post with a mention: suggestions, the styled @Name, whole-mention deletion and Markdown on send', () => {
    let state = typeText(initialComposerState, 'Thanks @ad');
    const token = activeToken(state.segments, state.selection);
    expect(token).toEqual({ kind: 'mention', query: 'ad', start: 7, end: 10 });

    state = composerReducer(state, { type: 'mention', token: token!, person: ADA });
    expect(displayText(state.segments)).toBe('Thanks @Ada Lovelace ');
    expect(state.forced).toEqual({ selection: { start: 21, end: 21 }, version: 1 });
    expect(activeToken(state.segments, state.selection)).toBeNull();

    state = typeText(state, 'for this');
    expect(serializeSegments(state.segments)).toBe(`Thanks @[Ada Lovelace](user:${ADA.id}) for this`);

    // Back to just after the mention, then Backspace into it.
    state = composerReducer(state, { type: 'selection', selection: { start: 20, end: 20 } });
    state = backspace(state);
    expect(displayText(state.segments)).toBe('Thanks  for this');
    expect(state.forced).toEqual({ selection: { start: 7, end: 7 }, version: 2 });
  });

  it('moves the caret itself only when the text it shows differs from what was typed', () => {
    const typed = typeText(initialComposerState, 'abc');
    expect(typed.forced).toBeNull();
  });

  it('applies toolbar actions to the selection and selects the result', () => {
    const state = run([{ type: 'selection', selection: { start: 0, end: 5 } }, { type: 'format', format: 'bold' }], typeText(initialComposerState, 'hello'));
    expect(displayText(state.segments)).toBe('**hello**');
    expect(state.forced?.selection).toEqual({ start: 2, end: 7 });
  });

  it('loads a post for editing with the caret at the end', () => {
    const state = composerReducer(initialComposerState, { type: 'load', segments: [{ kind: 'text', text: 'Draft' }] });
    expect(state.selection).toEqual({ start: 5, end: 5 });
    expect(state.forced?.selection).toEqual({ start: 5, end: 5 });
  });

  it('keeps a removed mention removed when Backspace repeats before the input shows the new text', () => {
    const lovelace = { kind: 'mention' as const, userId: ADA.id, name: ADA.displayName };
    let state = composerReducer(initialComposerState, { type: 'load', segments: [{ kind: 'text', text: 'Hi ' }, lovelace, { kind: 'text', text: ' there' }] });
    state = composerReducer(state, { type: 'selection', selection: { start: 16, end: 16 } });
    state = composerReducer(state, { type: 'text', text: 'Hi @Ada Lovelac there' });
    expect(displayText(state.segments)).toBe('Hi  there');

    // The input dropped that text: the next Backspace reached it first.
    state = composerReducer(state, { type: 'text', text: 'Hi @Ada Lovela there' });
    expect(displayText(state.segments)).toBe('Hi  there');
    expect(state.forced?.selection).toEqual({ start: 3, end: 3 });

    // Typing at the end meanwhile lands at the end of the composer's text.
    state = composerReducer(state, { type: 'text', text: 'Hi @Ada Lovela there!' });
    expect(displayText(state.segments)).toBe('Hi  there!');

    // Once the input shows the composer's text, changes are read against it again.
    state = composerReducer(state, { type: 'text', text: 'Hi  there!?' });
    expect(displayText(state.segments)).toBe('Hi  there!?');
    expect(state.pending).toBeNull();
  });

  it('replaces a typed #word with the chosen hashtag', () => {
    let state = typeText(initialComposerState, 'Ship it #rel');
    const token = activeToken(state.segments, state.selection)!;
    state = composerReducer(state, { type: 'hashtag', token, tag: 'release' });
    expect(displayText(state.segments)).toBe('Ship it #release ');
  });
});
