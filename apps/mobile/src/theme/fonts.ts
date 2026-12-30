// Font files copied into assets/fonts/ by scripts/copy-fonts.mjs. Switzer is optional (local only),
// so the files are found with require.context instead of fixed requires: whatever is there at
// bundle time is loaded, and anything missing falls back to the system font. The context starts at
// assets/ (always present), so bundling works even before the fonts have been copied.

import type { TypeWeight } from '@beacon/tokens';
import type { FontFamilies } from '@beacon/ui-native';

const files = require.context('../../assets', true, /^\.\/fonts\/[^/]+\.(ttf|otf)$/);

/** Font sources keyed by family name, which is the file name without its extension (`Switzer-Bold`). */
export const fontSources: Record<string, number> = Object.fromEntries(
  files.keys().map((key) => [key.replace(/^\.\/fonts\//, '').replace(/\.(ttf|otf)$/, ''), files(key) as number]),
);

const WEIGHT_NAMES: Record<TypeWeight, string> = { 400: 'Regular', 500: 'Medium', 700: 'Bold', 800: 'Extrabold' };

function familiesFor(prefix: string): Partial<Record<TypeWeight, string>> {
  const families: Partial<Record<TypeWeight, string>> = {};
  for (const [weight, name] of Object.entries(WEIGHT_NAMES)) {
    const family = `${prefix}-${name}`;
    if (family in fontSources) families[Number(weight) as TypeWeight] = family;
  }
  return families;
}

/** The registered family for each weight of Switzer and Geist Mono that is bundled. */
export const bundledFamilies: FontFamilies = { sans: familiesFor('Switzer'), mono: familiesFor('GeistMono') };
