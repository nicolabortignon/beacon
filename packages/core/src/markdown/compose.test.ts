import { describe, expect, it } from 'vitest';
import { activeTokenAt, cleanImageAlt, serializeImage, serializeMention } from './compose';
import { extractBeaconMarkdown } from './extract';
import { parseBeaconMarkdown } from './parse';

const ANA = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const ASCII_PUNCTUATION = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';

/** A small seeded PRNG (mulberry32), so random tests are reproducible. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('serializeMention', () => {
  it('writes the mention syntax with a lowercase UUID', () => {
    expect(serializeMention('Ana Lima', ANA.toUpperCase())).toBe(`@[Ana Lima](user:${ANA})`);
  });

  it.each([
    ['a name', 'ana'],
    ['an empty string', ''],
    ['a UUID in braces', `{${ANA}}`],
    ['a UUID without hyphens', ANA.replaceAll('-', '')],
    ['a UUID with a final newline', `${ANA}\n`],
    ['a UUID with surrounding spaces', ` ${ANA} `],
    ['a mention destination', `user:${ANA}`],
    ['a UUID with a non-hexadecimal digit', `${ANA.slice(0, -1)}g`],
  ])('rejects %s as the user ID', (_name, userId) => {
    // Written anyway, it would show as plain text rather than as a mention.
    expect(() => serializeMention('Ana', userId)).toThrow(TypeError);
  });

  it('escapes every ASCII punctuation character in the name', () => {
    expect(serializeMention('Ada [Lovelace]', ANA)).toBe(`@[Ada \\[Lovelace\\]](user:${ANA})`);
    expect(serializeMention('A*B*C', ANA)).toBe(`@[A\\*B\\*C](user:${ANA})`);
    expect(serializeMention("O'Brien & Co <x>", ANA)).toBe(`@[O\\'Brien \\& Co \\<x\\>](user:${ANA})`);
    expect(serializeMention('back\\slash', ANA)).toBe(`@[back\\\\slash](user:${ANA})`);
    const escaped = [...ASCII_PUNCTUATION].map((char) => `\\${char}`).join('');
    expect(serializeMention(ASCII_PUNCTUATION, ANA)).toBe(`@[${escaped}](user:${ANA})`);
  });

  it('leaves letters, digits, spaces and other characters as they are', () => {
    const name = 'Zo\u00eb 2 \u05d3\u05e0\u05d4 \u{1f469}\u200d\u{1f4bb} \u00bfqu\u00e9?';
    expect(serializeMention(name, ANA)).toBe(`@[Zo\u00eb 2 \u05d3\u05e0\u05d4 \u{1f469}\u200d\u{1f4bb} \u00bfqu\u00e9\\?](user:${ANA})`);
  });

  it('trims the name, turns line breaks into spaces and drops control characters other than tab', () => {
    expect(serializeMention('  Ana\r\nLima\n ', ANA)).toBe(`@[Ana Lima](user:${ANA})`);
    expect(serializeMention('Ana\rLima', ANA)).toBe(`@[Ana Lima](user:${ANA})`);
    expect(serializeMention('\u0000A\u0001n\u001fa\u007f\u0085\tLima\u000b', ANA)).toBe(`@[Ana\tLima](user:${ANA})`);
  });

  const roundTrip = (name: string, expected = name) => {
    const source = serializeMention(name, ANA.toUpperCase());
    expect(parseBeaconMarkdown(source)).toStrictEqual([
      { type: 'paragraph', children: [{ type: 'mention', userId: ANA, name: expected }] },
    ]);
    expect(extractBeaconMarkdown(source)).toStrictEqual({
      mentions: [ANA],
      hashtags: [],
      links: [],
      plainText: `@${expected}`,
      images: [],
      tooDeep: false,
      ambiguousIndentLine: null,
    });
  };

  it.each([
    'Ana',
    'Ana Lima',
    'Ada [Lovelace]',
    'Ana]',
    '[Ana',
    'A*B*C',
    "O'Brien & Co <x>",
    'back\\slash',
    'back\\slash\\',
    '\\',
    ASCII_PUNCTUATION,
    '*Ana*',
    '**Ana**',
    '_Ana_',
    '~~Ana~~',
    '~Ana~',
    '`Ana`',
    '``',
    'Tom &amp; Jerry',
    '&#35;tag',
    '<b>Ana</b>',
    '<!-- x -->',
    '<https://example.com>',
    'https://example.com/#a',
    'www.example.com',
    'ana@example.com',
    '#team',
    '@ana',
    '![img](x)',
    '[x](https://example.com)',
    '[x]: https://example.com',
    '1. Ana',
    '> Ana',
    '# Ana',
    '---',
    'O\u2019Neil-Smith',
    '\u05d3\u05e0\u05d4 \u05dc\u05d5\u05d9',
    '\u0644\u064a\u0644\u0649 (\u0639\u0644\u064a)',
    '\u200fRTL\u200f',
    '\u{1f469}\u200d\u{1f4bb}',
    '\u{1d49c}na',
    'Ana\tLima',
    'Ana\u00a0Lima',
  ])('round-trips the name %j', (name) => {
    roundTrip(name);
  });

  it('round-trips names with surrounding whitespace and line breaks as trimmed, single-line names', () => {
    roundTrip('  Ana  ', 'Ana');
    roundTrip('\u3000Ana\u00a0', 'Ana');
    roundTrip('Ana\nLima', 'Ana Lima');
    roundTrip('Ana  \nLima', 'Ana   Lima');
    roundTrip('Ana\\\nLima', 'Ana\\ Lima');
  });

  // Names are made of these pieces. A name never starts or ends with whitespace, which the parser
  // trims, and holds no line breaks or control characters other than tab.
  const PIECES = [
    ...'aZ7\u00e9\u03a9\u00df\u0130',
    ...ASCII_PUNCTUATION,
    '\u{1f600}', // emoji
    '\u{1f469}\u200d\u{1f4bb}', // ZWJ sequence
    '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}',
    '\u{1f1e7}\u{1f1f7}', // flag
    '\u{1f44d}\u{1f3fd}', // skin tone
    '1\ufe0f\u20e3', // keycap
    '\u05d3\u05e0\u05d4', // Hebrew
    '\u0644\u064a\u0644\u0649', // Arabic
    '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645', // Persian with ZWNJ
    '\u200d', // ZWJ
    '\u200c', // ZWNJ
    '\u200e', // LRM
    '\u200f', // RLM
    '\u061c', // Arabic letter mark
    '\u202b', // RLE
    '\u202c', // PDF
    '\u2067', // RLI
    '\u2069', // PDI
    'e\u0301', // combining acute
    '\u0308', // combining diaeresis
    '\u{1d49c}', // astral letter
    '\u200b', // zero width space
    '\ufeff', // byte order mark
    '\ufffd',
  ];
  const INNER_SPACES = [' ', '  ', '\t', '\u00a0', '\u2009', '\u3000', '\u2028'];

  it('round-trips random names with punctuation, emoji, right-to-left text and joiners', () => {
    const random = seededRandom(20261231);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
    for (let run = 0; run < 2_000; run++) {
      let name = pick(PIECES);
      const length = Math.floor(random() * 16);
      for (let i = 0; i < length; i++) name += random() < 0.2 ? pick(INNER_SPACES) : pick(PIECES);
      if (length > 0) name += pick(PIECES);
      roundTrip(name);
    }
  });
});

describe('serializeImage', () => {
  const PHOTO = '01940000-0000-7000-8000-00000000000a';

  /** `alt`, written as an image block between two paragraphs, reads back as one image block. */
  const roundTrip = (alt: string, expected = alt) => {
    const source = `Before\n${serializeImage(alt, PHOTO.toUpperCase())}\nAfter`;
    expect(parseBeaconMarkdown(source)).toStrictEqual([
      { type: 'paragraph', children: [{ type: 'text', text: 'Before' }] },
      { type: 'image', attachmentId: PHOTO, alt: expected },
      { type: 'paragraph', children: [{ type: 'text', text: 'After' }] },
    ]);
    const extracted = extractBeaconMarkdown(source);
    expect(extracted.images).toStrictEqual([{ attachmentId: PHOTO, alt: expected }]);
    expect(extracted.plainText).toBe('Before\nAfter');
    expect(extracted.mentions).toStrictEqual([]);
    expect(extracted.hashtags).toStrictEqual([]);
  };

  it('writes the image syntax with a lowercase UUID', () => {
    expect(serializeImage('The new office', PHOTO.toUpperCase())).toBe(`![The new office](attachment:${PHOTO})`);
    expect(serializeImage('', PHOTO)).toBe(`![](attachment:${PHOTO})`);
  });

  it.each([
    ['a name', 'photo'],
    ['an empty string', ''],
    ['a UUID in braces', `{${PHOTO}}`],
    ['a UUID without hyphens', PHOTO.replaceAll('-', '')],
    ['an attachment destination', `attachment:${PHOTO}`],
  ])('rejects %s as the attachment ID', (_name, attachmentId) => {
    expect(() => serializeImage('x', attachmentId)).toThrow(TypeError);
  });

  it('escapes every ASCII punctuation character in the alt text', () => {
    const escaped = [...ASCII_PUNCTUATION].map((char) => `\\${char}`).join('');
    expect(serializeImage(ASCII_PUNCTUATION, PHOTO)).toBe(`![${escaped}](attachment:${PHOTO})`);
    roundTrip(ASCII_PUNCTUATION);
  });

  it.each([
    'A *nice* view',
    '#launch day with @[Ana](user:0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b)',
    'https://example.com/photo.png',
    '![nested](attachment:01940000-0000-7000-8000-00000000000b)',
    '`code` and <b>html</b> &amp; &#35;',
    'Zo\u00eb \u05d3\u05e0\u05d4 \u{1f469}\u200d\u{1f4bb}',
    'back\\slash at the end \\',
  ])('round-trips the alt text %j', (alt) => {
    roundTrip(alt);
  });

  it('keeps alt text on one line, without control characters or invisible formatting', () => {
    expect(cleanImageAlt('  Two\r\nlines\nand\ta tab\u2028and more  ')).toBe('Two lines and a tab and more');
    expect(cleanImageAlt('a\u0000b\u0007c\u007fd')).toBe('abcd');
    expect(cleanImageAlt('left\u202eright\u2067iso\u2069\u200b\u200e\u200f\ufeff')).toBe('leftrightiso');
    // The Arabic letter mark is a direction mark too.
    expect(cleanImageAlt('\u0645\u061c(1)')).toBe('\u0645(1)');
    // Joiners stay: emoji sequences and Persian need them.
    expect(cleanImageAlt('\u{1f469}\u200d\u{1f4bb} \u0645\u06cc\u200c\u062e')).toBe('\u{1f469}\u200d\u{1f4bb} \u0645\u06cc\u200c\u062e');
    roundTrip('  Two\nlines\u202e  ', 'Two lines');
  });

  it('drops noncharacters U+FDD0 to U+FDEF, which composers use as stand-ins', () => {
    expect(cleanImageAlt('a\ufdd0b\ufddfc\ufdefd\ufdcf\ufdf0')).toBe('abcd\ufdcf\ufdf0');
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

  it('allows joiners in hashtag and mention queries, also at the end while typing', () => {
    expect(activeTokenAt('#\u0645\u06cc\u200c\u062e\u0648', 6)).toEqual({ kind: 'hashtag', query: '\u0645\u06cc\u200c\u062e\u0648', start: 0, end: 6 });
    expect(activeTokenAt('#\u0645\u06cc\u200c', 4)).toEqual({ kind: 'hashtag', query: '\u0645\u06cc\u200c', start: 0, end: 4 });
    expect(activeTokenAt('@\u0639\u0644\u06cc\u200c\u0631\u0636\u0627', 8)).toEqual({
      kind: 'mention',
      query: '\u0639\u0644\u06cc\u200c\u0631\u0636\u0627',
      start: 0,
      end: 8,
    });
    expect(activeTokenAt('#\u200ca', 3)).toBeNull();
  });

  it('accepts direction marks as boundaries, like hashtags in posts', () => {
    expect(activeTokenAt('\u200f#a', 3)).toEqual({ kind: 'hashtag', query: 'a', start: 1, end: 3 });
    expect(activeTokenAt('\u200e#a', 3)).toEqual({ kind: 'hashtag', query: 'a', start: 1, end: 3 });
    expect(activeTokenAt('\u061c@b', 3)).toEqual({ kind: 'mention', query: 'b', start: 1, end: 3 });
    expect(activeTokenAt('\u200d#a', 3)).toBeNull();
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
