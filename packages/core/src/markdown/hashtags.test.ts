import { afterEach, describe, expect, it } from 'vitest';
import { normaliseHashtag } from './hashtags';
import { parseBeaconMarkdown } from './parse';

const nativeNormalize = String.prototype.normalize;

afterEach(() => {
  String.prototype.normalize = nativeNormalize;
});

describe('normaliseHashtag', () => {
  it('lowercases, with or without the leading #', () => {
    expect(normaliseHashtag('Rust')).toBe('rust');
    expect(normaliseHashtag('#Beacon_2')).toBe('beacon_2');
  });

  it('applies NFC before lowercasing', () => {
    expect(normaliseHashtag('Cafe\u0301')).toBe('caf\u00e9');
    expect(normaliseHashtag('\u212b')).toBe('\u00e5');
  });

  it('keeps non-Latin tags', () => {
    expect(normaliseHashtag('\u65e5\u672c\u8a9e')).toBe('\u65e5\u672c\u8a9e');
    expect(normaliseHashtag('\u0395\u03bb\u03bb\u03ac\u03b4\u03b1')).toBe('\u03b5\u03bb\u03bb\u03ac\u03b4\u03b1');
  });

  it('accepts up to 50 characters, counted in code points', () => {
    expect(normaliseHashtag('a'.repeat(50))).toBe('a'.repeat(50));
    expect(normaliseHashtag('a'.repeat(51))).toBeNull();
    expect(normaliseHashtag('\u{1d49c}'.repeat(50))).toBe('\u{1d49c}'.repeat(50));
  });

  it('keeps zero-width joiners and non-joiners inside a tag', () => {
    expect(normaliseHashtag('#\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645')).toBe(
      '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645',
    );
    expect(normaliseHashtag('Ab\u200dC\u200c\u200cD')).toBe('ab\u200dc\u200c\u200cd');
  });

  it('counts joiners towards the 50 characters', () => {
    expect(normaliseHashtag(`${'a\u200c'.repeat(24)}ab`)).toBe(`${'a\u200c'.repeat(24)}ab`);
    expect(normaliseHashtag(`${'a\u200c'.repeat(25)}a`)).toBeNull();
  });

  it.each(['', '#', '##a', '1a', '_a', '\u0301a', 'a b', 'a-b', 'a.', ' a', 'a\n', '\u200ca', '\u200da', 'a\u200c', 'a\u200d', '\u200fa'])(
    'rejects %j',
    (input) => {
      expect(normaliseHashtag(input)).toBeNull();
    },
  );
});

describe('without a working String.prototype.normalize (some Hermes builds)', () => {
  it('only lowercases when normalize is missing', () => {
    String.prototype.normalize = undefined as unknown as typeof nativeNormalize;
    expect(normaliseHashtag('Cafe\u0301')).toBe('cafe\u0301');
  });

  it('only lowercases when normalize throws', () => {
    String.prototype.normalize = () => {
      throw new RangeError('normalize is not supported');
    };
    expect(normaliseHashtag('Cafe\u0301')).toBe('cafe\u0301');
    expect(parseBeaconMarkdown('#Cafe\u0301')).toStrictEqual([
      { type: 'paragraph', children: [{ type: 'hashtag', tag: 'cafe\u0301', text: 'Cafe\u0301' }] },
    ]);
  });
});
