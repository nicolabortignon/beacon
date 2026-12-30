// @vitest-environment node
import {existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {copyFonts} from './copy-fonts.mjs';

const GEIST_MONO = 'GeistMono/GeistMono-Variable.woff2';
const SWITZER = 'Switzer_Complete/Fonts/WEB/fonts/Switzer-Variable.woff2';
const SWITZER_ITALIC = 'Switzer_Complete/Fonts/WEB/fonts/Switzer-VariableItalic.woff2';

describe('copyFonts', () => {
  /** @type {string} */
  let root;
  /** @type {string} */
  let fontsDir;
  /** @type {string} */
  let publicFontsDir;

  /** @param {string} relativePath */
  function addFont(relativePath) {
    const file = path.join(fontsDir, relativePath);
    mkdirSync(path.dirname(file), {recursive: true});
    writeFileSync(file, 'wOF2');
  }

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'beacon-fonts-'));
    fontsDir = path.join(root, 'fonts');
    publicFontsDir = path.join(root, 'public', 'fonts');
  });

  afterEach(() => {
    rmSync(root, {recursive: true, force: true});
  });

  it('copies Geist Mono and both Switzer files when they are all present', () => {
    [GEIST_MONO, SWITZER, SWITZER_ITALIC].forEach(addFont);

    const result = copyFonts({fontsDir, publicFontsDir});

    expect(result.missing).toEqual([]);
    expect(readdirSync(publicFontsDir).sort()).toEqual([
      'GeistMono-Variable.woff2',
      'Switzer-Variable.woff2',
      'Switzer-VariableItalic.woff2'
    ]);
  });

  it('works without Switzer, which is local-only, and reports what it skipped', () => {
    addFont(GEIST_MONO);

    const result = copyFonts({fontsDir, publicFontsDir});

    expect(readdirSync(publicFontsDir)).toEqual(['GeistMono-Variable.woff2']);
    expect(result.missing).toEqual(['Switzer-Variable.woff2', 'Switzer-VariableItalic.woff2']);
  });

  it('removes a previously copied Switzer file once its source is gone, so it is not shipped', () => {
    [GEIST_MONO, SWITZER, SWITZER_ITALIC].forEach(addFont);
    copyFonts({fontsDir, publicFontsDir});
    rmSync(path.join(fontsDir, 'Switzer_Complete'), {recursive: true});

    copyFonts({fontsDir, publicFontsDir});

    expect(existsSync(path.join(publicFontsDir, 'Switzer-Variable.woff2'))).toBe(false);
    expect(existsSync(path.join(publicFontsDir, 'Switzer-VariableItalic.woff2'))).toBe(false);
  });

  it('fails when Geist Mono, which is tracked in git, is missing', () => {
    expect(() => copyFonts({fontsDir, publicFontsDir})).toThrow(/GeistMono-Variable\.woff2/);
  });
});
