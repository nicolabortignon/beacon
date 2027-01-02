import { describe, expect, it } from 'vitest';
import { confirmsGroupName } from './groups';

describe('confirmsGroupName', () => {
  it('matches the name trimmed, whatever the case, as the server compares confirmName', () => {
    expect(confirmsGroupName('Design', 'Design')).toBe(true);
    expect(confirmsGroupName('  design ', 'Design')).toBe(true);
    expect(confirmsGroupName('DESIGN', 'Design')).toBe(true);
  });

  it('matches in Unicode NFC: an accent typed as its own character still counts', () => {
    expect(confirmsGroupName('Cafe\u0301', 'Caf\u00e9')).toBe(true);
    expect(confirmsGroupName('CAF\u00c9', 'Cafe\u0301')).toBe(true);
  });

  it('trims what the server trims: white space and the byte order mark, nothing else', () => {
    // The same cases as the server's groups_admin tests.
    expect(confirmsGroupName('Design\ufeff', 'Design')).toBe(true);
    expect(confirmsGroupName('\u0085Design\u00a0', 'Design')).toBe(true);
    expect(confirmsGroupName('\u3000Design\u2028', 'Design')).toBe(true);
    expect(confirmsGroupName('De\ufeffsign', 'Design')).toBe(false);
    // Zero-width characters aren't white space: a name with one isn't the name.
    expect(confirmsGroupName('Design\u200b', 'Design')).toBe(false);
  });

  it('trims exactly the set the server trims, listed in its test too', () => {
    const listed = [
      [0x09, 0x0d],
      [0x20, 0x20],
      [0x85, 0x85],
      [0xa0, 0xa0],
      [0x1680, 0x1680],
      [0x2000, 0x200a],
      [0x2028, 0x2029],
      [0x202f, 0x202f],
      [0x205f, 0x205f],
      [0x3000, 0x3000],
      [0xfeff, 0xfeff]
    ].flatMap(([from, to]) => Array.from({ length: to! - from! + 1 }, (_, n) => from! + n));
    const trimmed: number[] = [];
    for (let code = 0; code <= 0xffff; code++) {
      // Lone surrogates can't be typed; the rest of the planes hold no white space.
      if (code >= 0xd800 && code <= 0xdfff) continue;
      if (confirmsGroupName(`${String.fromCharCode(code)}x`, 'x')) trimmed.push(code);
    }
    expect(trimmed).toEqual(listed);
  });

  it('refuses anything else', () => {
    expect(confirmsGroupName('Desig', 'Design')).toBe(false);
    expect(confirmsGroupName('Design team', 'Design')).toBe(false);
    expect(confirmsGroupName('', 'Design')).toBe(false);
    expect(confirmsGroupName('Cafe', 'Caf\u00e9')).toBe(false);
  });

  it('refuses more than 200 characters, as the server does', () => {
    const name = 'a'.repeat(200);
    expect(confirmsGroupName(name, name)).toBe(true);
    expect(confirmsGroupName(`${name}a`, `${name}a`)).toBe(false);
  });
});
