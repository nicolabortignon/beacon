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
