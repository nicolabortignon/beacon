// TEMPORARY: covers the stand-ins in coreSeam.ts; delete with them when feature/content lands.

import { describe, expect, it } from 'vitest';
import { activeTokenAt, countMentionsAndHashtags, serializeMention } from './coreSeam';

const ADA = '0190a5d0-ac96-774b-bcce-b302099a8057';
const BOB = '0190a5d0-ac96-774b-bcce-b302099a8058';

describe('activeTokenAt', () => {
  it('finds a mention or hashtag being typed, including the part after the caret', () => {
    expect(activeTokenAt('Hi @ad', 6)).toEqual({ kind: 'mention', query: 'ad', start: 3, end: 6 });
    expect(activeTokenAt('Hi @ada there', 5)).toEqual({ kind: 'mention', query: 'ada', start: 3, end: 7 });
    expect(activeTokenAt('#', 1)).toEqual({ kind: 'hashtag', query: '', start: 0, end: 1 });
    expect(activeTokenAt("(@o'brien", 9)).toEqual({ kind: 'mention', query: "o'brien", start: 1, end: 9 });
    expect(activeTokenAt('«#café', 6)).toEqual({ kind: 'hashtag', query: 'café', start: 1, end: 6 });
  });

  it('needs a word boundary before the trigger, so emails and C# are not tokens', () => {
    expect(activeTokenAt('ada@example', 11)).toBeNull();
    expect(activeTokenAt('C#', 2)).toBeNull();
    expect(activeTokenAt('page#top', 8)).toBeNull();
  });

  it('ends at whitespace and follows the hashtag rule', () => {
    expect(activeTokenAt('@ada ', 5)).toBeNull();
    expect(activeTokenAt('#1st', 4)).toBeNull();
    expect(activeTokenAt('#a-b', 4)).toBeNull();
    expect(activeTokenAt(`#${'a'.repeat(51)}`, 52)).toBeNull();
    expect(activeTokenAt(`#${'a'.repeat(50)}`, 51)).toMatchObject({ kind: 'hashtag' });
  });

  it('handles letters outside the Basic Multilingual Plane and right-to-left text', () => {
    expect(activeTokenAt('#𝒜x', 4)).toEqual({ kind: 'hashtag', query: '𝒜x', start: 0, end: 4 });
    expect(activeTokenAt('مرحبا @علي', 10)).toEqual({ kind: 'mention', query: 'علي', start: 6, end: 10 });
  });

  it('works at any distance into a long post', () => {
    const long = `${'x '.repeat(10_000)}@ad`;
    expect(activeTokenAt(long, long.length)).toMatchObject({ kind: 'mention', query: 'ad' });
  });
});

describe('serializeMention', () => {
  it('writes the mention syntax with a lowercase ID', () => {
    expect(serializeMention('Ada Lovelace', ADA.toUpperCase())).toBe(`@[Ada Lovelace](user:${ADA})`);
  });

  it('escapes backslashes and brackets in the name', () => {
    expect(serializeMention('a]b\\c[d', ADA)).toBe(`@[a\\]b\\\\c\\[d](user:${ADA})`);
  });
});

describe('countMentionsAndHashtags', () => {
  it('counts distinct people and normalised tags', () => {
    const source = `@[Ada](user:${ADA}) @[Ada](user:${ADA.toUpperCase()}) [Bob](user:${BOB}) #Design #design #ops`;
    expect(countMentionsAndHashtags(source)).toEqual({ mentions: 2, hashtags: 2 });
  });

  it('ignores code, tags that are too long, and # inside words', () => {
    const source = `\`#notag\`\n\`\`\`\n#nope @[Ada](user:${ADA})\n\`\`\`\nC# page#top #${'a'.repeat(51)}`;
    expect(countMentionsAndHashtags(source)).toEqual({ mentions: 0, hashtags: 0 });
  });
});
