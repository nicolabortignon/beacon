import { extractBeaconMarkdown } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import {
  activeToken,
  applyEdit,
  applyTextChange,
  displayText,
  inferEdit,
  insertHashtag,
  insertMention,
  mentionRanges,
  prepareBody,
  segmentsFromSource,
  serializeSegments,
  type Segment,
  type Selection,
} from './segments';

const ADA = '0190a5d0-ac96-774b-bcce-b302099a8057';
const BOB = '0190a5d0-ac96-774b-bcce-b302099a8058';
const text = (value: string): Segment => ({ kind: 'text', text: value });
const ada: Segment = { kind: 'mention', userId: ADA, name: 'Ada Lovelace' };
const ann: Segment = { kind: 'mention', userId: BOB, name: 'Ann' };
const caret = (at: number): Selection => ({ start: at, end: at });

/**
 * The order of TextInput events differs by platform: the selection can be reported just before the
 * new text (so the composer knows the caret from before the change) or just after (the caret from
 * after it). Every simulated keystroke runs both ways.
 */
type Order = 'selection-first' | 'text-first';
const ORDERS: Order[] = ['text-first', 'selection-first'];

function type(segments: readonly Segment[], at: number, typed: string, order: Order) {
  const shown = displayText(segments);
  const next = shown.slice(0, at) + typed + shown.slice(at);
  return applyTextChange(segments, next, caret(order === 'text-first' ? at : at + typed.length));
}

function backspace(segments: readonly Segment[], at: number, order: Order) {
  const shown = displayText(segments);
  const next = shown.slice(0, at - 1) + shown.slice(at);
  return applyTextChange(segments, next, caret(order === 'text-first' ? at : at - 1));
}

describe('displayText', () => {
  it('shows mentions as @Name, never as Markdown', () => {
    expect(displayText([text('Thanks '), ada, text('!')])).toBe('Thanks @Ada Lovelace!');
    expect(mentionRanges([text('Thanks '), ada, text('!')])).toEqual([{ start: 7, end: 20 }]);
  });
});

describe('inferEdit', () => {
  it('finds typing, Backspace, forward delete and replacements', () => {
    expect(inferEdit('helo', 'hello', 3)).toEqual({ start: 3, end: 3, text: 'l' });
    expect(inferEdit('hello', 'helo', 4)).toEqual({ start: 3, end: 4, text: '' });
    expect(inferEdit('hello world', 'hello', 5)).toEqual({ start: 5, end: 11, text: '' });
    expect(inferEdit('teh cat', 'the cat', 3)).toEqual({ start: 1, end: 3, text: 'he' });
  });

  it('places an edit among repeated characters next to the caret, not where the texts first differ', () => {
    // Backspace at 1 in "aaaa": the caret is 1 before and 0 after. Plain diffing would say the last "a".
    for (const hint of [1, 0]) {
      const edit = inferEdit('aaaa', 'aaa', hint);
      expect(edit.end - edit.start).toBe(1);
      expect([edit.start, edit.end]).toContain(hint);
    }
    // Typing "a" at 1 in "aaa": the caret is 1 before and 2 after.
    for (const hint of [1, 2]) {
      const edit = inferEdit('aaa', 'aaaa', hint);
      expect(edit.text).toBe('a');
      expect([edit.start, edit.start + 1]).toContain(hint);
    }
  });

  it('prefers a place that leaves a mention intact when both fit the caret', () => {
    // "@Ann" then "n" typed straight after it: "@Annn" could be typing inside the mention.
    expect(inferEdit('@Ann', '@Annn', 4, [{ start: 0, end: 4 }])).toEqual({ start: 4, end: 4, text: 'n' });
    expect(inferEdit('@Ann', '@Annn', 5, [{ start: 0, end: 4 }])).toEqual({ start: 4, end: 4, text: 'n' });
  });

  it('never splits an emoji in two', () => {
    expect(inferEdit('a😀', 'a😀😀', 3)).toEqual({ start: 3, end: 3, text: '😀' });
    expect(inferEdit('😀', '😁', 2)).toEqual({ start: 0, end: 2, text: '😁' });
  });

  it('reports no change as an empty edit at the caret', () => {
    expect(inferEdit('same', 'same', 9)).toEqual({ start: 4, end: 4, text: '' });
  });
});

describe('typing around mentions', () => {
  const body = [text('Hi '), ada, text(' there')]; // "Hi @Ada Lovelace there", mention at [3, 16)

  it.each(ORDERS)('removes the whole mention when Backspace reaches into it (%s)', (order) => {
    const result = backspace(body, 16, order);
    expect(result.segments).toEqual([text('Hi  there')]);
    expect(result.selection).toEqual(caret(3));
    expect(result.adjusted).toBe(true);
  });

  it.each(ORDERS)('removes the whole mention when a selection deletes part of it (%s)', (order) => {
    const shown = displayText(body);
    const next = shown.slice(0, 1) + shown.slice(6);
    const result = applyTextChange(body, next, order === 'text-first' ? { start: 1, end: 6 } : caret(1));
    expect(displayText(result.segments)).toBe('H there');
    expect(result.segments.some((segment) => segment.kind === 'mention')).toBe(false);
  });

  it.each(ORDERS)('keeps the mention when typing right before or after it (%s)', (order) => {
    const after = type(body, 16, ',', order);
    expect(after.segments).toEqual([text('Hi '), ada, text(', there')]);
    expect(after.adjusted).toBe(false);
    const before = type(body, 3, 'dear ', order);
    expect(before.segments).toEqual([text('Hi dear '), ada, text(' there')]);
  });

  it.each(ORDERS)('turns a mention back into text when typing inside it (%s)', (order) => {
    const result = type(body, 7, 'x', order);
    expect(result.segments).toEqual([text('Hi @Adax Lovelace there')]);
    expect(result.adjusted).toBe(false);
  });

  it.each(ORDERS)('deletes text before a mention without touching it (%s)', (order) => {
    const result = backspace([text('a@'), ann], 2, order);
    expect(result.segments).toEqual([text('a'), ann]);
  });

  it('removes only the mention that was reached into when two sit side by side', () => {
    const result = applyEdit([ann, ada], { start: 4, end: 5, text: '' });
    expect(result.segments).toEqual([ann]);
  });

  it('keeps exactly what the input shows when text replaces part of a mention', () => {
    const result = applyEdit(body, { start: 2, end: 10, text: '—' });
    expect(result.segments).toEqual([text('Hi—velace there')]);
    expect(result).toMatchObject({ selection: caret(3), adjusted: false, remnant: null });
  });

  it.each(ORDERS)('keeps what is typed or pasted over a selected mention, even when it matches the mention (%s)', (order) => {
    const segments = [text('Hi '), ann, text(' there')]; // "Hi @Ann there", the mention at [3, 7)
    for (const typed of ['@', 'Ann', '@Bob']) {
      const next = `Hi ${typed} there`;
      const result =
        order === 'text-first'
          ? applyTextChange(segments, next, { start: 3, end: 7 })
          : applyTextChange(segments, next, caret(3 + typed.length), { start: 3, end: 7 });
      expect(result.segments).toEqual([text(next)]);
    }
  });

  it('keeps what autocorrect wrote over the end of a mention', () => {
    const nicola: Segment = { kind: 'mention', userId: ADA, name: 'Nicola Bortignon' };
    const result = applyTextChange([text('Thanks '), nicola], 'Thanks @Nicola Bourguignon,', caret(24));
    expect(result.segments).toEqual([text('Thanks @Nicola Bourguignon,')]);
  });

  it('ignores an earlier selection when the change happened somewhere else', () => {
    // "@Ann" was selected, then the person tapped the end and typed "!".
    const result = applyTextChange([text('Hi '), ann, text(' there')], 'Hi @Ann there!', caret(14), { start: 3, end: 7 });
    expect(result.segments).toEqual([text('Hi '), ann, text(' there!')]);
  });

  it('says where the removed mention’s characters still sit in the input', () => {
    // Backspace at the end of "@Ada Lovelace": the input shows "Hi @Ada Lovelac there".
    expect(applyEdit(body, { start: 15, end: 16, text: '' }).remnant).toEqual({ start: 3, end: 15 });
  });
});

describe('activeToken', () => {
  it('finds the @ or # word at the caret, in the shown text offsets', () => {
    const segments = [ada, text(' and @bo')];
    expect(activeToken(segments, caret(21))).toEqual({ kind: 'mention', query: 'bo', start: 18, end: 21 });
    expect(activeToken([text('Love #des')], caret(9))).toEqual({ kind: 'hashtag', query: 'des', start: 5, end: 9 });
  });

  it('never treats a mention as a word being typed', () => {
    expect(activeToken([text('Hi '), ada], caret(16))).toBeNull();
    expect(activeToken([ann, ada], caret(4))).toBeNull();
  });

  it('starts a new word right after a mention, as the parser starts a new text node there', () => {
    expect(activeToken([ann, text('#x')], caret(6))).toEqual({ kind: 'hashtag', query: 'x', start: 4, end: 6 });
  });

  it('has no word while text is selected', () => {
    expect(activeToken([text('@ada')], { start: 1, end: 4 })).toBeNull();
  });
});

describe('suggestions', () => {
  it('never mentions someone whose ID isn’t a UUID, so sending can’t fail on it', () => {
    const segments = [text('Thanks @ad')];
    const result = insertMention(segments, { start: 7, end: 10 }, { id: 'not-a-uuid', displayName: 'Ada Lovelace' });
    expect(result.segments).toEqual(segments);
    expect(serializeSegments(result.segments)).toBe('Thanks @ad');
  });

  it('replaces the typed @word with the mention and a space, with the caret after it', () => {
    const result = insertMention([text('Thanks @ad')], { start: 7, end: 10 }, { id: ADA, displayName: 'Ada Lovelace' });
    expect(result.segments).toEqual([text('Thanks '), ada, text(' ')]);
    expect(result.selection).toEqual(caret(21));
    expect(result.adjusted).toBe(true);
  });

  it('reuses a space that already follows the word', () => {
    const result = insertMention([text('@ad and more')], { start: 0, end: 3 }, { id: ADA, displayName: 'Ada Lovelace' });
    expect(result.segments).toEqual([ada, text(' and more')]);
    expect(result.selection).toEqual(caret(14));
  });

  it('replaces the typed #word with the chosen tag', () => {
    const result = insertHashtag([text('Go #des')], { start: 3, end: 7 }, 'design');
    expect(displayText(result.segments)).toBe('Go #design ');
    expect(result.selection).toEqual(caret(11));
  });
});

describe('serialising', () => {
  it('writes mentions as Beacon Markdown and text as typed', () => {
    expect(serializeSegments([text('Thanks '), ada, text(' for **this**')])).toBe(`Thanks @[Ada Lovelace](user:${ADA}) for **this**`);
  });

  it('escapes brackets and backslashes in names', () => {
    const odd: Segment = { kind: 'mention', userId: ADA.toUpperCase(), name: 'Ann [Ops] \\ Co' };
    expect(serializeSegments([odd])).toBe(`@[Ann \\[Ops\\] \\\\ Co](user:${ADA})`);
  });

  it('prepares the body as the server stores it', () => {
    expect(prepareBody('  Hello\r\nworld\r\u0000\u0007\tend \n')).toBe('Hello\nworld\n\tend');
  });
});

describe('segmentsFromSource', () => {
  it('turns mentions back into mentions for editing', () => {
    expect(segmentsFromSource(`Thanks @[Ada Lovelace](user:${ADA})!`)).toEqual([text('Thanks '), ada, text('!')]);
    expect(segmentsFromSource(`@[Ann \\[Ops\\]](user:${BOB})`)).toEqual([{ kind: 'mention', userId: BOB, name: 'Ann [Ops]' }]);
  });

  it('leaves mention syntax in code, and anything that would not come back the same, as text', () => {
    const inCode = `\`@[Ada](user:${ADA})\` and\n\`\`\`\n@[Ada](user:${ADA})\n\`\`\``;
    expect(segmentsFromSource(inCode)).toEqual([text(inCode)]);
    const upper = `@[Ada](user:${ADA.toUpperCase()})`;
    expect(segmentsFromSource(upper)).toEqual([text(upper)]);
    const empty = `@[ ](user:${ADA})`;
    expect(segmentsFromSource(empty)).toEqual([text(empty)]);
  });

  it('gives back exactly the source when serialised again', () => {
    const sources = [
      `Hi @[Ada Lovelace](user:${ADA}) and @[Ann](user:${BOB}), see #design`,
      `[Ada](user:${ADA}) without the at sign`,
      `\`\`\`\n@[Ada](user:${ADA})\n\`\`\`\nthen @[Ada](user:${ADA})`,
      'مرحبا @[علي](user:' + BOB + ') ✨',
      '',
    ];
    for (const source of sources) expect(serializeSegments(segmentsFromSource(source))).toBe(source);
  });

  it('keeps images placed in the text exactly as written, so editing a post keeps them where they are', () => {
    const PHOTO = '0190a5d0-ac96-774b-bcce-b302099a8059';
    const PLAN = '0190a5d0-ac96-774b-bcce-b302099a805a';
    const source = `Our new office:\n![The reception](attachment:${PHOTO})\nThanks @[Ada Lovelace](user:${ADA})!\n\n> ![](attachment:${PLAN})`;
    const segments = segmentsFromSource(source);
    expect(segments).toEqual([text(`Our new office:\n![The reception](attachment:${PHOTO})\nThanks `), ada, text(`!\n\n> ![](attachment:${PLAN})`)]);
    expect(serializeSegments(segments)).toBe(source);
    expect(extractBeaconMarkdown(prepareBody(serializeSegments(segments))).images).toEqual([
      { attachmentId: PHOTO, alt: 'The reception' },
      { attachmentId: PLAN, alt: '' },
    ]);
  });
});
