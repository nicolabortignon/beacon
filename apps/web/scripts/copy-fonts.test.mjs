// @vitest-environment node
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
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

  /** The generated stylesheet that declares the copied fonts. */
  function fontFaces() {
    return readFileSync(path.join(publicFontsDir, 'fonts.css'), 'utf8');
  }

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'beacon-fonts-'));
    fontsDir = path.join(root, 'fonts');
    publicFontsDir = path.join(root, 'public', 'fonts');
  });

  afterEach(() => {
    rmSync(root, {recursive: true, force: true});
  });

  it('copies and declares Geist Mono and both Switzer files when they are all present', () => {
    [GEIST_MONO, SWITZER, SWITZER_ITALIC].forEach(addFont);

    const result = copyFonts({fontsDir, publicFontsDir});

    expect(result.missing).toEqual([]);
    expect(readdirSync(publicFontsDir).sort()).toEqual([
      'GeistMono-Variable.woff2',
      'Switzer-Variable.woff2',
      'Switzer-VariableItalic.woff2',
      'fonts.css'
    ]);
    const css = fontFaces();
    expect(css).toContain('url("/fonts/GeistMono-Variable.woff2")');
    expect(css).toContain('url("/fonts/Switzer-Variable.woff2")');
    expect(css).toContain('url("/fonts/Switzer-VariableItalic.woff2")');
    expect(css).toContain('font-style: italic');
  });

  it('works without Switzer, which is local-only, and declares only Geist Mono', () => {
    addFont(GEIST_MONO);

    const result = copyFonts({fontsDir, publicFontsDir});

    expect(readdirSync(publicFontsDir).sort()).toEqual(['GeistMono-Variable.woff2', 'fonts.css']);
    expect(result.missing).toEqual(['Switzer-Variable.woff2', 'Switzer-VariableItalic.woff2']);
    expect(fontFaces()).toContain('url("/fonts/GeistMono-Variable.woff2")');
    expect(fontFaces()).not.toContain('Switzer');
  });

  it('drops a previously copied Switzer once its source is gone, so it is neither shipped nor declared', () => {
    [GEIST_MONO, SWITZER, SWITZER_ITALIC].forEach(addFont);
    copyFonts({fontsDir, publicFontsDir});
    rmSync(path.join(fontsDir, 'Switzer_Complete'), {recursive: true});

    copyFonts({fontsDir, publicFontsDir});

    expect(existsSync(path.join(publicFontsDir, 'Switzer-Variable.woff2'))).toBe(false);
    expect(existsSync(path.join(publicFontsDir, 'Switzer-VariableItalic.woff2'))).toBe(false);
    expect(fontFaces()).not.toContain('Switzer');
  });

  it('fails when Geist Mono, which is tracked in git, is missing', () => {
    expect(() => copyFonts({fontsDir, publicFontsDir})).toThrow(/GeistMono-Variable\.woff2/);
  });
});
