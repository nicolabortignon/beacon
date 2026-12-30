// Copies Beacon's self-hosted fonts from the repository's fonts/ folder into public/fonts/
// (gitignored). Vite serves that folder in dev and copies it to dist/fonts/ on build.
//
// Geist Mono is tracked in git and required. Switzer is local-only while its licence is pending,
// so it's optional: without it the app falls back to the system UI font.
import {copyFileSync, existsSync, mkdirSync, rmSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const FONTS = [
  {source: 'GeistMono/GeistMono-Variable.woff2', required: true},
  {source: 'Switzer_Complete/Fonts/WEB/fonts/Switzer-Variable.woff2', required: false},
  {source: 'Switzer_Complete/Fonts/WEB/fonts/Switzer-VariableItalic.woff2', required: false}
];

/**
 * Copies the fonts and returns the names of the optional ones that weren't found. An optional
 * font whose source has gone is also removed from `publicFontsDir`, so a stale copy is never
 * shipped.
 *
 * @param {{fontsDir: string, publicFontsDir: string}} dirs
 * @returns {{copied: string[], missing: string[]}}
 */
export function copyFonts({fontsDir, publicFontsDir}) {
  mkdirSync(publicFontsDir, {recursive: true});
  /** @type {string[]} */
  const copied = [];
  /** @type {string[]} */
  const missing = [];
  for (const font of FONTS) {
    const from = path.join(fontsDir, font.source);
    const name = path.basename(font.source);
    const to = path.join(publicFontsDir, name);
    if (existsSync(from)) {
      copyFileSync(from, to);
      copied.push(name);
    } else if (font.required) {
      throw new Error(`copy-fonts: ${from} is missing, and ${name} is required.`);
    } else {
      rmSync(to, {force: true});
      missing.push(name);
    }
  }
  return {copied, missing};
}

function main() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const {copied, missing} = copyFonts({
    fontsDir: path.resolve(here, '../../../fonts'),
    publicFontsDir: path.resolve(here, '../public/fonts')
  });
  console.log(`copy-fonts: copied ${copied.join(', ')}`);
  if (missing.length > 0) {
    console.log(`copy-fonts: not found, using the system UI font instead: ${missing.join(', ')}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
