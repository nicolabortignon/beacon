import { describe, expect, it } from 'vitest';
import { mapHost, toAscii } from './href';

// punycode.js is markdown-it's dependency; this checks the port against it.
const punycode = ((await import('punycode.js' as string)) as { default: { toASCII(input: string): string } }).default;

/** A small deterministic generator, so a failure names the same input each run. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 0x80000000;
    return state / 0x80000000;
  };
}

const PIECES = ['a', 'Z', '0', '-', '.', '@', 'ü', 'ß', 'Σ', 'ς', 'İ', '例', 'テ', '😀', '\u3002', '\uff0e', '\uff61', 'ａ', 'ℌ'];

describe('toAscii', () => {
  it('converts as punycode.js converts', () => {
    const next = random(20270101);
    for (let run = 0; run < 2000; run++) {
      let domain = '';
      const length = Math.floor(next() * 12);
      for (let index = 0; index < length; index++) domain += PIECES[Math.floor(next() * PIECES.length)] ?? '';
      expect(toAscii(domain), JSON.stringify(domain)).toBe(punycode.toASCII(domain));
    }
  });

  it('converts each label with anything but ASCII, keeping the case of ASCII letters', () => {
    expect(toAscii('münchen.de')).toBe('xn--mnchen-3ya.de');
    expect(toAscii('MÜNCHEN.de')).toBe('xn--MNCHEN-psa.de');
    expect(toAscii('例え。テスト')).toBe('xn--r8jz45g.xn--zckzah');
  });
});

describe('mapHost', () => {
  it('lowercases each letter on its own, after NFKC', () => {
    expect(mapHost('MÜNCHEN.de')).toBe('münchen.de');
    expect(mapHost('ΟΔΟΣ.gr')).toBe('οδοσ.gr');
    expect(mapHost('İstanbul')).toBe('i\u0307stanbul');
    expect(mapHost('ＥＸＡＭＰＬＥ．com')).toBe('example.com');
    expect(mapHost('ℌost')).toBe('host');
    expect(mapHost('X.test')).toBe('x.test');
  });

  it('only lowercases a host that NFKC would turn into punctuation', () => {
    expect(mapHost('A.test＠B.test')).toBe('a.test＠b.test');
    expect(mapHost('Evil.test／x')).toBe('evil.test／x');
    expect(mapHost('2001:DB8::1')).toBe('2001:db8::1');
  });
});
