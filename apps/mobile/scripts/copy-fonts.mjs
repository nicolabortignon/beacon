#!/usr/bin/env node
// Copies Beacon's typefaces into assets/fonts/ (gitignored); src/theme/fonts.ts loads whatever is there.
//
// - Geist Mono (SIL OFL): the repo tracks only a WOFF2 file, which expo-font can't load on iOS or
//   Android (it needs TTF or OTF). The static TTFs come from Vercel's `geist` npm package instead.
// - Switzer (licence pending, never committed): copied from fonts/Switzer_Complete/ when present.
//   Set BEACON_FONTS_DIR to use another fonts folder (for example the main checkout's from a worktree).
//
// React Native can't reliably pick weights from a variable font on both platforms, so one static
// file per weight is copied and registered as its own family (`Switzer-Bold`, `GeistMono-Regular`).
// A family is copied only when every weight Beacon uses is available; otherwise the app falls back
// to the system font for that family. Every build works without Switzer.

import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = fileURLToPath(new URL('..', import.meta.url));
const repoDir = join(appDir, '..', '..');
const fontsDir = process.env.BEACON_FONTS_DIR ?? join(repoDir, 'fonts');
const outDir = join(appDir, 'assets', 'fonts');

// Weights used by the type ramp and components (400 body, 500 detail, 700 titles and buttons, 800 headings).
const SWITZER_WEIGHTS = ['Regular', 'Medium', 'Bold', 'Extrabold'];
const SWITZER_DIRS = ['Switzer_Complete/Fonts/TTF', 'Switzer_Complete/Fonts/WEB/fonts', 'Switzer_Complete/Fonts/OTF'];
const GEIST_MONO_WEIGHTS = ['Regular', 'Medium'];

/** Finds `<family>-<weight>.ttf|otf` for every weight in the first directory that has them all. */
function findStatics(dirs, family, weights) {
  for (const dir of dirs) {
    const files = weights.map((weight) =>
      ['.ttf', '.otf'].map((ext) => join(dir, `${family}-${weight}${ext}`)).find((file) => existsSync(file)),
    );
    if (files.every(Boolean)) return files;
  }
  return null;
}

/** Looks for an installed package directory in this app's or the workspace root's node_modules. */
function findPackageDir(name) {
  return [appDir, repoDir].map((dir) => join(dir, 'node_modules', name)).find((dir) => existsSync(dir)) ?? null;
}

// Start clean, so removing a font from fonts/ really drops it from the app.
mkdirSync(outDir, { recursive: true });
for (const file of readdirSync(outDir)) {
  if (['.ttf', '.otf'].includes(extname(file).toLowerCase())) rmSync(join(outDir, file));
}

const copied = [];
function copyAll(files, family, weights) {
  files.forEach((file, index) => {
    const target = join(outDir, `${family}-${weights[index]}${extname(file).toLowerCase()}`);
    copyFileSync(file, target);
    copied.push(relative(appDir, target));
  });
}

const geist = findPackageDir('geist');
const geistMono = geist && findStatics([join(geist, 'dist', 'fonts', 'geist-mono')], 'GeistMono', GEIST_MONO_WEIGHTS);
if (geistMono) {
  copyAll(geistMono, 'GeistMono', GEIST_MONO_WEIGHTS);
} else {
  console.warn('copy-fonts: Geist Mono not found (is the `geist` dev dependency installed?); using the system monospace font.');
}

const switzer = findStatics(
  SWITZER_DIRS.map((dir) => join(fontsDir, dir)),
  'Switzer',
  SWITZER_WEIGHTS,
);
if (switzer) {
  copyAll(switzer, 'Switzer', SWITZER_WEIGHTS);
} else {
  console.log(`copy-fonts: Switzer not found under ${relative(process.cwd(), fontsDir) || '.'}; using the system font.`);
}

console.log(`copy-fonts: ${copied.length ? copied.join(', ') : 'no fonts copied'} -> ${relative(process.cwd(), outDir) || dirname(outDir)}`);
