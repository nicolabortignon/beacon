import { describe, expect, it } from 'vitest';
import {
  TokenResolutionError,
  mergeTokenFiles,
  parseDimension,
  parseFontWeight,
  resolveAliases,
  resolveInvariant,
  resolveToken,
  type TokenDictionary,
} from './resolve';

const lightDesktop = { colorScheme: 'light', scale: 'desktop' } as const;
const darkDesktop = { colorScheme: 'dark', scale: 'desktop' } as const;
const lightMobile = { colorScheme: 'light', scale: 'mobile' } as const;
const darkMobile = { colorScheme: 'dark', scale: 'mobile' } as const;

// A small dictionary in the same shape as @adobe/spectrum-tokens/src/*.json.
const tokens: TokenDictionary = {
  'gray-800': {
    sets: {
      light: { value: 'rgb(41, 41, 41)' },
      dark: { value: 'rgb(219, 219, 219)' },
      wireframe: { value: 'rgb(25, 46, 93)' },
    },
  },
  'gray-900': {
    sets: {
      light: { value: 'rgb(19, 19, 19)' },
      dark: { value: 'rgb(242, 242, 242)' },
    },
  },
  'neutral-content-color-default': { value: '{gray-800}' },
  'body-color': { value: '{neutral-content-color-default}' },
  'accent-background-color-default': {
    sets: { light: { value: '{gray-900}' }, dark: { value: '{gray-800}' } },
  },
  'spacing-100': { value: '8px' },
  'font-size-100': { sets: { desktop: { value: '14px' }, mobile: { value: '17px' } } },
  'line-height-200': { value: 1.5 },
  'nested-dimension': {
    sets: {
      light: { sets: { desktop: { value: '1px' }, mobile: { value: '2px' } } },
      dark: { sets: { desktop: { value: '3px' }, mobile: { value: '4px' } } },
    },
  },
  'drop-shadow-test': {
    value: [{ x: '0px', y: '2px', blur: '8px', spread: '0px', color: '{gray-800}' }],
  },
};

describe('resolveToken', () => {
  it('returns plain values unchanged', () => {
    expect(resolveToken(tokens, 'spacing-100', lightDesktop)).toBe('8px');
    expect(resolveToken(tokens, 'line-height-200', lightDesktop)).toBe(1.5);
  });

  it('resolves a {gray-800} style reference to its value', () => {
    expect(resolveToken(tokens, 'neutral-content-color-default', lightDesktop)).toBe('rgb(41, 41, 41)');
  });

  it('follows chains of aliases', () => {
    expect(resolveToken(tokens, 'body-color', lightDesktop)).toBe('rgb(41, 41, 41)');
  });

  it('resolves light and dark colour sets per scheme', () => {
    expect(resolveToken(tokens, 'gray-800', lightDesktop)).toBe('rgb(41, 41, 41)');
    expect(resolveToken(tokens, 'gray-800', darkDesktop)).toBe('rgb(219, 219, 219)');
    expect(resolveToken(tokens, 'body-color', darkDesktop)).toBe('rgb(219, 219, 219)');
  });

  it('resolves aliases that differ per scheme', () => {
    expect(resolveToken(tokens, 'accent-background-color-default', lightDesktop)).toBe('rgb(19, 19, 19)');
    expect(resolveToken(tokens, 'accent-background-color-default', darkDesktop)).toBe('rgb(219, 219, 219)');
  });

  it('resolves desktop and mobile sets per scale', () => {
    expect(resolveToken(tokens, 'font-size-100', lightDesktop)).toBe('14px');
    expect(resolveToken(tokens, 'font-size-100', lightMobile)).toBe('17px');
  });

  it('resolves nested sets', () => {
    expect(resolveToken(tokens, 'nested-dimension', lightDesktop)).toBe('1px');
    expect(resolveToken(tokens, 'nested-dimension', lightMobile)).toBe('2px');
    expect(resolveToken(tokens, 'nested-dimension', darkDesktop)).toBe('3px');
    expect(resolveToken(tokens, 'nested-dimension', darkMobile)).toBe('4px');
  });

  it('resolves references inside composite values', () => {
    expect(resolveToken(tokens, 'drop-shadow-test', darkDesktop)).toEqual([
      { x: '0px', y: '2px', blur: '8px', spread: '0px', color: 'rgb(219, 219, 219)' },
    ]);
  });

  it('throws a TokenResolutionError for unknown tokens', () => {
    expect(() => resolveToken(tokens, 'gray-9999', lightDesktop)).toThrow(TokenResolutionError);
  });

  it('throws for references to unknown tokens, naming the chain', () => {
    const broken: TokenDictionary = { a: { value: '{b}' }, b: { value: '{missing}' } };
    expect(() => resolveToken(broken, 'a', lightDesktop)).toThrow(/a -> b -> missing/);
  });

  it('throws for circular references', () => {
    const circular: TokenDictionary = { a: { value: '{b}' }, b: { value: '{a}' } };
    expect(() => resolveToken(circular, 'a', lightDesktop)).toThrow(/circular/i);
  });

  it('throws when no set matches the context', () => {
    const onlyWireframe: TokenDictionary = { a: { sets: { wireframe: { value: '1px' } } } };
    expect(() => resolveToken(onlyWireframe, 'a', lightDesktop)).toThrow(TokenResolutionError);
  });
});

describe('resolveAliases', () => {
  it('turns every {alias} reference into a value for the given context', () => {
    const resolved = resolveAliases(tokens, darkMobile);
    expect(resolved['neutral-content-color-default']).toBe('rgb(219, 219, 219)');
    expect(resolved['accent-background-color-default']).toBe('rgb(219, 219, 219)');
    expect(resolved['font-size-100']).toBe('17px');
    expect(resolved['drop-shadow-test']).toEqual([
      { x: '0px', y: '2px', blur: '8px', spread: '0px', color: 'rgb(219, 219, 219)' },
    ]);
    // No string value is still a "{reference}".
    expect(JSON.stringify(resolved)).not.toMatch(/"\{[^"]*\}"/);
  });

  it('can be limited to some tokens', () => {
    const resolved = resolveAliases(tokens, lightDesktop, ['body-color']);
    expect(resolved).toEqual({ 'body-color': 'rgb(41, 41, 41)' });
  });
});

describe('mergeTokenFiles', () => {
  it('merges token files into one dictionary', () => {
    const merged = mergeTokenFiles([{ a: { value: '1px' } }, { b: { value: '{a}' } }]);
    expect(resolveToken(merged, 'b', lightDesktop)).toBe('1px');
  });

  it('rejects duplicate token names', () => {
    expect(() => mergeTokenFiles([{ a: { value: '1px' } }, { a: { value: '2px' } }])).toThrow(/duplicate/i);
  });
});

describe('parseDimension', () => {
  it('reads pixel values as numbers', () => {
    expect(parseDimension('8px')).toBe(8);
    expect(parseDimension('0px')).toBe(0);
    expect(parseDimension('1.5px')).toBe(1.5);
    expect(parseDimension(0)).toBe(0);
  });

  it('rejects other units and malformed values', () => {
    expect(() => parseDimension('2em')).toThrow();
    expect(() => parseDimension('auto')).toThrow();
    expect(() => parseDimension('')).toThrow();
  });
});

describe('parseFontWeight', () => {
  it('maps Spectrum weight names to numbers', () => {
    expect(parseFontWeight('light')).toBe(300);
    expect(parseFontWeight('regular')).toBe(400);
    expect(parseFontWeight('medium')).toBe(500);
    expect(parseFontWeight('bold')).toBe(700);
    expect(parseFontWeight('extra-bold')).toBe(800);
    expect(parseFontWeight('black')).toBe(900);
  });

  it('accepts numeric weights and rejects unknown names', () => {
    expect(parseFontWeight(600)).toBe(600);
    expect(() => parseFontWeight('heavy')).toThrow();
  });

  it('does not treat inherited object properties as weight names', () => {
    expect(() => parseFontWeight('constructor')).toThrow();
    expect(() => parseFontWeight('toString')).toThrow();
  });
});

describe('resolveInvariant', () => {
  it('returns the value of a token that is the same for every scheme and scale', () => {
    expect(resolveInvariant(tokens, 'spacing-100')).toBe('8px');
    const sameEverywhere: TokenDictionary = { a: { sets: { desktop: { value: '4px' }, mobile: { value: '4px' } } } };
    expect(resolveInvariant(sameEverywhere, 'a')).toBe('4px');
  });

  it('fails loudly when desktop and mobile differ', () => {
    expect(() => resolveInvariant(tokens, 'font-size-100')).toThrow(/font-size-100.*desktop.*mobile|differs/);
  });

  it('fails loudly when light and dark differ', () => {
    expect(() => resolveInvariant(tokens, 'gray-800')).toThrow(TokenResolutionError);
  });
});
