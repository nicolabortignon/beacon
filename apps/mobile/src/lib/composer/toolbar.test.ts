import { describe, expect, it } from 'vitest';
import { displayText, type Segment, type Selection } from './segments';
import { applyFormat, mapOffset, planFormat, textStyleAt, type ToolbarFormat } from './toolbar';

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

describe('numbered lists', () => {
  it('numbers the current line', () => {
    expect(format('one\ntwo', sel(5), 'numbered')).toEqual({ text: 'one\n1. two', selection: sel(8) });
  });

  it('numbers the selected lines in order, leaving blank lines alone', () => {
    expect(format('a\n\nb\nc', sel(0, 6), 'numbered').text).toBe('1. a\n\n2. b\n3. c');
  });

  it('carries on the numbered list above', () => {
    expect(format('1. a\n2. b\nc', sel(10), 'numbered').text).toBe('1. a\n2. b\n3. c');
  });

  it('removes the numbers when every selected line has one', () => {
    expect(format('1. a\n2. b', sel(0, 9), 'numbered')).toEqual({ text: 'a\nb', selection: sel(0, 3) });
  });

  it('turns a bulleted list into a numbered one, and back', () => {
    expect(format('- a\n- b', sel(0, 7), 'numbered').text).toBe('1. a\n2. b');
    expect(format('1. a\n2. b', sel(0, 9), 'list').text).toBe('- a\n- b');
  });

  it('turns a heading into a list item', () => {
    expect(format('## a', sel(4), 'list').text).toBe('- a');
  });
});

describe('headings', () => {
  it('makes the current line a heading', () => {
    expect(format('Launch plan\nDetails', sel(3), 'h2')).toEqual({ text: '## Launch plan\nDetails', selection: sel(6) });
  });

  it('changes a heading’s level, and turns it back into a paragraph', () => {
    expect(format('# Title', sel(7), 'h3')).toEqual({ text: '### Title', selection: sel(9) });
    expect(format('### Title', sel(9), 'paragraph')).toEqual({ text: 'Title', selection: sel(5) });
  });

  it('leaves a heading of the chosen level as it is', () => {
    expect(format('## a', sel(4), 'h2')).toEqual({ text: '## a', selection: sel(4) });
  });

  it('makes every selected line a heading, leaving blank lines alone', () => {
    expect(format('a\n\nb', sel(0, 4), 'h1').text).toBe('# a\n\n# b');
  });

  it('turns a list item or a quote into a heading, as the web editor does', () => {
    expect(format('- item', sel(6), 'h1').text).toBe('# item');
    expect(format('2. item', sel(7), 'h2').text).toBe('## item');
    expect(format('> said', sel(6), 'paragraph').text).toBe('said');
  });

  it('starts an empty line as a heading, with the caret after the marker', () => {
    expect(format('a\n', sel(2), 'h3')).toEqual({ text: 'a\n### ', selection: sel(6) });
  });
});

describe('textStyleAt', () => {
  it('names the style of the line the caret is on', () => {
    expect(textStyleAt('Intro\n## Plan', sel(2))).toBe('paragraph');
    expect(textStyleAt('Intro\n## Plan', sel(9))).toBe('h2');
    expect(textStyleAt('# Big', sel(0))).toBe('h1');
    expect(textStyleAt('### Small', sel(5))).toBe('h3');
  });

  it('names none for list items, quotes, deeper headings and mixed selections', () => {
    expect(textStyleAt('- item', sel(3))).toBeNull();
    expect(textStyleAt('1. item', sel(3))).toBeNull();
    expect(textStyleAt('> said', sel(3))).toBeNull();
    expect(textStyleAt('#### Tiny', sel(6))).toBeNull();
    expect(textStyleAt('# a\nb', sel(0, 5))).toBeNull();
    expect(textStyleAt('## a\n## b', sel(0, 9))).toBe('h2');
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
