import { describe, expect, it } from 'vitest';
import { activeTokenAt, serializeMention } from './compose';
import { parseBeaconMarkdown } from './parse';

const ANA = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

describe('serializeMention', () => {
  it('writes the mention syntax with a lowercase UUID', () => {
    expect(serializeMention('Ana Lima', ANA.toUpperCase())).toBe(`@[Ana Lima](user:${ANA})`);
  });

  it('escapes backslashes and brackets', () => {
    expect(serializeMention('Ana [admin] \\o/', ANA)).toBe(`@[Ana \\[admin\\] \\\\o/](user:${ANA})`);
  });

  it('escapes the other characters that could change how the name parses', () => {
    expect(serializeMention('*a* _b_ ~~c~~ `d` &amp; <e@x.test>', ANA)).toBe(
      `@[\\*a\\* \\_b\\_ \\~\\~c\\~\\~ \\\`d\\\` \\&amp; \\<e@x.test>](user:${ANA})`,
    );
  });

  it('trims the name and turns line breaks into spaces', () => {
    expect(serializeMention('  Ana\r\nLima\n ', ANA)).toBe(`@[Ana Lima](user:${ANA})`);
  });

  const roundTrip = (name: string, expected = name) => {
    expect(parseBeaconMarkdown(serializeMention(name, ANA))).toStrictEqual([
      { type: 'paragraph', children: [{ type: 'mention', userId: ANA, name: expected }] },
    ]);
  };

  it.each([
    'Ana',
    'Ana Lima',
    'Ana [admin]',
    'Ana]',
    '[Ana',
    'back\\slash\\',
    '\\',
    '*Ana*',
    '**Ana**',
    '_Ana_',
    '~~Ana~~',
    '`Ana`',
    '``',
    'Tom &amp; Jerry',
    '&#35;tag',
    '<b>Ana</b>',
    '<https://example.com>',
    'https://example.com/#a',
    '#team',
    '@ana',
    '![img](x)',
    '[x](https://example.com)',
    '1. Ana',
    '> Ana',
    '# Ana',
    'O\u2019Neil-Smith',
    '\u05d3\u05e0\u05d4 \u05dc\u05d5\u05d9',
    '\u200fRTL\u200f',
    '\u{1d49c}na',
    'Ana\tLima',
  ])('round-trips the name %j', (name) => {
    roundTrip(name);
  });

  it('round-trips names with surrounding whitespace and line breaks as trimmed, single-line names', () => {
    roundTrip('  Ana  ', 'Ana');
    roundTrip('Ana\nLima', 'Ana Lima');
    roundTrip('Ana  \nLima', 'Ana   Lima');
    roundTrip('Ana\\\nLima', 'Ana\\ Lima');
  });

  it('round-trips random names', () => {
    const alphabet = ['a', 'Z', ' ', '\\', '[', ']', '(', ')', '*', '_', '~', '`', '&', ';', '#', '<', '>', '!', '@', ':', '/', '.', '\u00e9', '\u05d0', '\u{1f600}', '\n', '\t'];
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let run = 0; run < 500; run++) {
      let name = '';
      const length = 1 + Math.floor(random() * 24);
      for (let i = 0; i < length; i++) name += alphabet[Math.floor(random() * alphabet.length)];
      const expected = name.replace(/\r\n?|\n/g, ' ').replace(/^[\t ]+|[\t ]+$/g, '');
      if (expected === '') continue;
      roundTrip(name, expected);
    }
  });
});

describe('activeTokenAt', () => {
  it('finds a mention being typed at the caret', () => {
    expect(activeTokenAt('Hello @an', 9)).toEqual({ kind: 'mention', query: 'an', start: 6, end: 9 });
  });

  it('finds a hashtag being typed at the caret', () => {
    expect(activeTokenAt('Ship it #rel', 12)).toEqual({ kind: 'hashtag', query: 'rel', start: 8, end: 12 });
  });

  it('offers suggestions right after the trigger', () => {
    expect(activeTokenAt('@', 1)).toEqual({ kind: 'mention', query: '', start: 0, end: 1 });
    expect(activeTokenAt('a #', 3)).toEqual({ kind: 'hashtag', query: '', start: 2, end: 3 });
  });

  it('runs the token on to the end of the word when the caret is inside it', () => {
    expect(activeTokenAt('@anna lee', 3)).toEqual({ kind: 'mention', query: 'an', start: 0, end: 5 });
    expect(activeTokenAt('#release, then', 4)).toEqual({ kind: 'hashtag', query: 'rel', start: 0, end: 8 });
  });

  it('allows punctuation found in names in mention queries', () => {
    expect(activeTokenAt("x @o'neil-smith.jr", 18)).toEqual({ kind: 'mention', query: "o'neil-smith.jr", start: 2, end: 18 });
  });

  it('accepts the same boundaries as hashtags in posts', () => {
    expect(activeTokenAt('(#a', 3)).toEqual({ kind: 'hashtag', query: 'a', start: 1, end: 3 });
    expect(activeTokenAt('\u00ab@b', 3)).toEqual({ kind: 'mention', query: 'b', start: 1, end: 3 });
    expect(activeTokenAt('line\n#c', 7)).toEqual({ kind: 'hashtag', query: 'c', start: 5, end: 7 });
    expect(activeTokenAt('C#', 2)).toBeNull();
    expect(activeTokenAt('ana@example', 11)).toBeNull();
    expect(activeTokenAt('\\#tag', 5)).toBeNull();
  });

  it('only accepts valid hashtag queries', () => {
    expect(activeTokenAt('#1a', 3)).toBeNull();
    expect(activeTokenAt('#_a', 3)).toBeNull();
    expect(activeTokenAt('#tag.', 5)).toBeNull();
    expect(activeTokenAt(`#${'a'.repeat(50)}`, 51)).toEqual({ kind: 'hashtag', query: 'a'.repeat(50), start: 0, end: 51 });
    expect(activeTokenAt(`#${'a'.repeat(51)}`, 52)).toBeNull();
  });

  it('counts surrogate pairs as single characters', () => {
    expect(activeTokenAt('#\u{1d49c}b', 4)).toEqual({ kind: 'hashtag', query: '\u{1d49c}b', start: 0, end: 4 });
    expect(activeTokenAt('#\u{1d49c}', 2)).toBeNull();
  });

  it('returns null when the caret is not in a token', () => {
    expect(activeTokenAt('hello world', 5)).toBeNull();
    expect(activeTokenAt('@ana ', 5)).toBeNull();
    expect(activeTokenAt('@ana', 0)).toBeNull();
    expect(activeTokenAt('', 0)).toBeNull();
  });

  it('returns null for carets outside the text', () => {
    expect(activeTokenAt('@ana', -1)).toBeNull();
    expect(activeTokenAt('@ana', 5)).toBeNull();
    expect(activeTokenAt('@ana', 1.5)).toBeNull();
    expect(activeTokenAt('@ana', Number.NaN)).toBeNull();
  });
});
