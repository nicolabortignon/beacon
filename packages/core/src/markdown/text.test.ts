import { describe, expect, it } from 'vitest';
import { isBlankAfterMarkers, isWhiteSpace, normaliseBlockTabs, trimWhiteSpace } from './text';

// Unicode's White_Space property, which Rust's char::is_whitespace follows.
const WHITE_SPACE = [
  '\t', '\n', '\v', '\f', '\r', ' ', '\u0085', '\u00a0', '\u1680', '\u2000', '\u2001', '\u2002', '\u2003', '\u2004',
  '\u2005', '\u2006', '\u2007', '\u2008', '\u2009', '\u200a', '\u2028', '\u2029', '\u202f', '\u205f', '\u3000',
];
// Invisible or space-like, but not White_Space.
const NOT_WHITE_SPACE = ['\u180e', '\u200b', '\u200c', '\u200d', '\u2060', '\ufeff', '\u200e', '\u0000', 'a'];

describe('isWhiteSpace', () => {
  it('is true for White_Space characters and nothing else', () => {
    for (const char of WHITE_SPACE) expect(isWhiteSpace(char), JSON.stringify(char)).toBe(true);
    for (const char of NOT_WHITE_SPACE) expect(isWhiteSpace(char), JSON.stringify(char)).toBe(false);
  });
});

describe('trimWhiteSpace', () => {
  it('removes White_Space from both ends', () => {
    const all = WHITE_SPACE.join('');
    expect(trimWhiteSpace(`${all}a b${all}`)).toBe('a b');
    expect(trimWhiteSpace(all)).toBe('');
    expect(trimWhiteSpace('')).toBe('');
    expect(trimWhiteSpace('a')).toBe('a');
  });

  it('keeps other characters at the ends', () => {
    for (const char of NOT_WHITE_SPACE) expect(trimWhiteSpace(` ${char} `)).toBe(char);
  });

  it('keeps whitespace inside the text', () => {
    expect(trimWhiteSpace(` a${' '.repeat(10)}\u3000b `)).toBe(`a${' '.repeat(10)}\u3000b`);
  });
});

// The same cases as normalise_block_tabs in beacon-content's prepare.rs: the two must agree.
const BLOCK_TABS: [string, string][] = [
  ["", ""],
  ["no tabs\n> here", "no tabs\n> here"],
  [">\tx", ">   x"],
  ["> >\tx", "> > x"],
  [">>\t\tx", ">>      x"],
  ["\t>\tx", "    >   x"],
  ["> -\tx", "> - x"],
  ["-\t>\tx", "-   >   x"],
  ["> 1.\tx", "> 1.    x"],
  ["> 123456789)\tx", "> 123456789)    x"],
  ["> 1234567890.\tx", "> 1234567890.\tx"],
  ["> -x\ty", "> -x\ty"],
  ["> x\t>\ty", "> x\t>\ty"],
  [">\t\r\n>\t\r>\tx\n-\tx", ">   \r\n>   \r>   x\n-\tx"],
  ["*\t>\t*", "*   >   *"],
  ["> \t", ">   "],
  [">  \t  >\t", ">     > "],
  ["    >\tcode", "    >   code"],
  ["+\t>\t+x", "+   >   +x"],
  ["> \u00e9\t", "> \u00e9\t"],
  ["\t>", "    >"],
  [" \t \t>x", "        >x"],
  ["\t-\t>x", "\t-   >x"],
  ["-\t\t>x", "-       >x"],
  ["1.\t>", "1.  >"],
  ["\t\t\t>", "            >"],
  ["> \t>\tx", ">   >   x"],
  ["\t\tx\n\t1.\tx", "\t\tx\n\t1.\tx"],
  ["x\t>", "x\t>"],
];

describe('isBlankAfterMarkers', () => {
  it.each([
    ['', true],
    ['>', true],
    ['> > ', true],
    ['\t>', true],
    ['- ', true],
    ['1.', true],
    ['>> - 1. ', true],
    ['>x', false],
    ['-x', false],
    ['  [r]: /u', false],
  ])('%j holds only markers: %s', (line, expected) => {
    expect(isBlankAfterMarkers(line)).toBe(expected);
  });
});

describe('normaliseBlockTabs', () => {
  it.each(BLOCK_TABS)('expands only the tabs before or after a > in the block prefix of %j', (input, expected) => {
    expect(normaliseBlockTabs(input)).toBe(expected);
  });
});
