import { describe, expect, it } from 'vitest';
import { displayText, type Segment, type Selection } from './segments';
import { applyFormat, mapOffset, planFormat, type ToolbarFormat } from './toolbar';

const text = (value: string): Segment => ({ kind: 'text', text: value });
const ada: Segment = { kind: 'mention', userId: '0190a5d0-ac96-774b-bcce-b302099a8057', name: 'Ada' };

/** The text and selection after a toolbar action on plain text. */
function format(value: string, selection: Selection, action: ToolbarFormat) {
  const result = applyFormat([text(value)], selection, action);
  return { text: displayText(result.segments), selection: result.selection };
}

const sel = (start: number, end = start): Selection => ({ start, end });

describe('bold, italic and inline code', () => {
  it('wraps the selection and keeps it selected', () => {
    expect(format('make this bold', sel(5, 9), 'bold')).toEqual({ text: 'make **this** bold', selection: sel(7, 11) });
    expect(format('make this lean', sel(5, 9), 'italic')).toEqual({ text: 'make *this* lean', selection: sel(6, 10) });
    expect(format('run npm test', sel(4, 12), 'code')).toEqual({ text: 'run `npm test`', selection: sel(5, 13) });
  });

  it('puts the caret between empty markers when nothing is selected', () => {
    expect(format('a  b', sel(2), 'bold')).toEqual({ text: 'a **** b', selection: sel(4) });
  });

  it('unwraps text that already has exactly that marker', () => {
    expect(format('make **this** bold', sel(7, 11), 'bold')).toEqual({ text: 'make this bold', selection: sel(5, 9) });
    expect(format('a *b* c', sel(3, 4), 'italic')).toEqual({ text: 'a b c', selection: sel(2, 3) });
  });

  it('adds italic inside bold instead of breaking the bold marker', () => {
    expect(format('**b**', sel(2, 3), 'italic').text).toBe('***b***');
  });
});

describe('lists and quotes', () => {
  it('prefixes the current line', () => {
    expect(format('one\ntwo', sel(5), 'list')).toEqual({ text: 'one\n- two', selection: sel(7) });
    expect(format('wise words', sel(0), 'quote')).toEqual({ text: '> wise words', selection: sel(2) });
  });

  it('prefixes every selected line but leaves blank lines alone', () => {
    expect(format('a\n\nb\nc', sel(0, 6), 'list').text).toBe('- a\n\n- b\n- c');
  });

  it('leaves out a line the selection only touches at its start', () => {
    expect(format('a\nb\nc', sel(0, 4), 'quote').text).toBe('> a\n> b\nc');
  });

  it('removes the prefix when every selected line has it', () => {
    expect(format('- a\n- b', sel(0, 7), 'list')).toEqual({ text: 'a\nb', selection: sel(0, 3) });
  });

  it('only adds the prefix to lines missing it when some have it', () => {
    expect(format('- a\nb', sel(0, 5), 'list').text).toBe('- a\n- b');
  });
});

describe('code blocks and links', () => {
  it('fences a selection of several lines', () => {
    expect(format('see\nlet a\nlet b\nend', sel(4, 15), 'code')).toEqual({ text: 'see\n```\nlet a\nlet b\n```\nend', selection: sel(8, 19) });
  });

  it('links the selection and puts the caret where the address goes', () => {
    expect(format('read the docs', sel(9, 13), 'link')).toEqual({ text: 'read the [docs](https://)', selection: sel(24) });
    expect(format('', sel(0), 'link')).toEqual({ text: '[](https://)', selection: sel(1) });
  });
});

describe('mentions', () => {
  it('stay mentions when the selection includes them', () => {
    const result = applyFormat([text('hi '), ada, text(' there')], sel(3, 7), 'bold');
    expect(result.segments).toEqual([text('hi **'), ada, text('** there')]);
  });

  it('are never split: a selection ending inside one grows to cover it', () => {
    const plan = planFormat('hi @Ada', sel(5, 6), [{ start: 3, end: 7 }], 'italic');
    expect(plan.edits).toEqual([
      { start: 3, end: 3, text: '*' },
      { start: 7, end: 7, text: '*' },
    ]);
  });
});

describe('mapOffset', () => {
  it('moves offsets past insertions at or before them and into the start of deleted ranges', () => {
    const edits = [
      { start: 0, end: 0, text: '- ' },
      { start: 4, end: 6, text: '' },
    ];
    expect(mapOffset(0, edits)).toBe(2);
    expect(mapOffset(5, edits)).toBe(6);
    expect(mapOffset(8, edits)).toBe(8);
  });
});
