import {describe, expect, it} from 'vitest';
import {hasVisibleCharacter} from './text';

describe('hasVisibleCharacter', () => {
  it('finds letters, digits, punctuation and emoji', () => {
    expect(hasVisibleCharacter('a')).toBe(true);
    expect(hasVisibleCharacter('  7 ')).toBe(true);
    expect(hasVisibleCharacter('?')).toBe(true);
    expect(hasVisibleCharacter('😀')).toBe(true);
    // A letter with a combining accent.
    expect(hasVisibleCharacter('e\u0301')).toBe(true);
  });

  it('finds nothing in what shows nothing, as the server decides', () => {
    expect(hasVisibleCharacter('')).toBe(false);
    // Whitespace, next line and the ideographic space included.
    expect(hasVisibleCharacter(' \t\n\u0085\u00a0\u3000')).toBe(false);
    // Zero-width spaces and joiners, the byte order mark, a variation selector, a tag character.
    expect(hasVisibleCharacter('\u200b\u200d\u2060\ufeff\ufe0f\u{e0041}')).toBe(false);
    // Bidirectional controls, the soft hyphen and a Hangul filler.
    expect(hasVisibleCharacter('\u202e\u2066\u00ad\u3164')).toBe(false);
    // Combining marks alone, and the blank Braille pattern.
    expect(hasVisibleCharacter('\u0301\u20dd')).toBe(false);
    expect(hasVisibleCharacter('\u2800')).toBe(false);
  });
});
