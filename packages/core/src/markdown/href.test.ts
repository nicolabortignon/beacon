import MarkdownIt from 'markdown-it';
import { describe, expect, it } from 'vitest';
import { createHrefEncoder, mapHost, toAscii } from './href';

// markdown-it converts a host with punycode.js in its own normalizeLink, which checks the port.
const reference = new MarkdownIt();

/** A small deterministic generator, so a failure names the same input each run. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 0x80000000;
    return state / 0x80000000;
  };
}

const PIECES = ['a', 'Z', '0', '-', '.', 'ü', 'ß', 'Σ', 'ς', 'İ', '例', 'テ', '😀', '\u3002', '\uff0e', '\uff61', 'ａ', 'ℌ'];

describe('toAscii', () => {
  it('converts as punycode.js converts', () => {
    const next = random(20270101);
    for (let run = 0; run < 2000; run++) {
      let domain = '';
      const length = Math.floor(next() * 12);
      for (let index = 0; index < length; index++) domain += PIECES[Math.floor(next() * PIECES.length)] ?? '';
      expect(`http://${toAscii(domain)}/`, JSON.stringify(domain)).toBe(reference.normalizeLink(`http://${domain}/`));
    }
  });

  it('converts only the host after a user name, as punycode.js does', () => {
    expect(toAscii('ü@ü.de')).toBe('ü@xn--tda.de');
    expect(toAscii('a@b@ü.de')).toBe('a@b');
    expect(toAscii('@ü')).toBe('@xn--tda');
    expect(toAscii('例@例え。テスト')).toBe('例@xn--r8jz45g.xn--zckzah');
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

  it('only lowercases a host that NFKC would give another full stop', () => {
    expect(mapHost('Good.test\u2024Evil.test')).toBe('good.test\u2024evil.test');
    expect(mapHost('good.test\u2488evil.test')).toBe('good.test\u2488evil.test');
    expect(mapHost('a\u2025b')).toBe('a\u2025b');
    expect(mapHost('a\uFE52b')).toBe('a\uFE52b');
    // Full stops punycode.js splits labels at already count, so these map.
    expect(mapHost('ＥＸＡＭＰＬＥ．com')).toBe('example.com');
    expect(mapHost('例え\uFF61テスト')).toBe('例え\u3002テスト');
  });
});

describe('createHrefEncoder', () => {
  const encode = createHrefEncoder(new MarkdownIt().utils.lib.mdurl);

  it('follows mdurl around IPv6 hosts and ports', () => {
    const cases: [destination: string, href: string][] = [
      ['https://[::1]/a', 'https://[::1]/a'],
      ['http://[2001:DB8::1]:8080/p[q]', 'http://[2001:db8::1]:8080/p%5Bq%5D'],
      ['https://[::1]:/a', 'https://[::1]:/a'],
      ['https://x.test/@ana?to=a@b#c@d', 'https://x.test/@ana?to=a@b#c@d'],
      ['https://x.test:/a', 'https://x.test:/a'],
      ['https://x.test:80', 'https://x.test:80'],
      ['https://x.test/a\\b', 'https://x.test/a%5Cb'],
      [`https://${'a'.repeat(63)}.test/`, `https://${'a'.repeat(63)}.test/`],
      ['mailto:Ana@Example.com', 'mailto:Ana@example.com'],
    ];
    for (const [destination, href] of cases) expect(encode(destination), destination).toBe(href);
  });

  it('refuses web links whose host URL parsers read differently', () => {
    for (const destination of [
      // mdurl drops the host, or finds none.
      'https://[]/x',
      'https://',
      'https://x.test@',
      'https:x.test/a',
      'https:/x.test',
      'https:///x.test',
      'http://`',
      `https://${Array(5).fill('a'.repeat(60)).join('.')}/evil.test/login`,
      // URL parsers end the authority at a backslash.
      'https://good.test\\@evil.test/',
      'https://good.test\\evil.test',
      // mdurl ends the host early, or keeps part of a label.
      'https://ex%61mple.test/',
      'https://good.test;evil.test/',
      'https://good.test|evil.test/',
      'https://x.test:8080:/',
      'https://[::1]`/',
      'https://[::1]:8a/',
      'https://a[b]:1/',
      'https://a.b[c].d/',
      'https://例え.テスト``/パス',
      `https://${'a'.repeat(64)}.test/`,
      // Brackets that hold no IPv6 address, which mdurl writes without them.
      'https://[abc]/',
      'https://[::1]]/',
      // A user name: the host is what follows the `@`, which readers easily miss.
      'https://good.test@evil.test/',
      'https://good.test%2F@evil.test/',
      'https://good.test;@evil.test/',
      'https://good.test\t@evil.test/',
      'https://u:p@[::1]:1/',
      'https://a@b@[::1]/',
      'https://[::1]@x.test/',
      'https://@x.test/',
    ]) {
      expect(encode(destination), destination).toBeNull();
    }
  });
});
