import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseDimension, resolveToken } from '../src/resolve';
import { GENERATED_FILE, buildSpectrumModel, loadSpectrumTokens, renderSpectrumModule } from './generate';

const source = loadSpectrumTokens();

describe('Spectrum token source', () => {
  it('is the pinned 15.9 release', () => {
    expect(source.version).toMatch(/^15\.9\.\d+$/);
  });

  it('resolves spacing-100 to 8', () => {
    const value = resolveToken(source.tokens, 'spacing-100', { colorScheme: 'light', scale: 'desktop' });
    expect(parseDimension(value)).toBe(8);
  });

  it('has numeric desktop and mobile values for font-size-100', () => {
    const desktop = parseDimension(resolveToken(source.tokens, 'font-size-100', { colorScheme: 'light', scale: 'desktop' }));
    const mobile = parseDimension(resolveToken(source.tokens, 'font-size-100', { colorScheme: 'light', scale: 'mobile' }));
    expect(desktop).toBe(14);
    expect(mobile).toBe(17);
  });

  it('resolves the base background per colour scheme', () => {
    expect(resolveToken(source.tokens, 'background-base-color', { colorScheme: 'light', scale: 'mobile' })).toBe(
      'rgb(255, 255, 255)',
    );
    expect(resolveToken(source.tokens, 'background-base-color', { colorScheme: 'dark', scale: 'mobile' })).toBe(
      'rgb(17, 17, 17)',
    );
  });
});

describe('generated module', () => {
  it('is up to date with the generator and the installed tokens (fix: npm run build -w @beacon/tokens)', () => {
    const expected = renderSpectrumModule(buildSpectrumModel(source));
    expect(readFileSync(GENERATED_FILE, 'utf8')).toBe(expected);
  });
});
