import {describe, expect, it} from 'vitest';

// Hadar, full width (docs/plans/2027-01-02-hadar-full-width.md; layout rule 9): a page's width
// comes only from the layout primitives: `PageLayout`'s `width` and `PageColumns` (this folder),
// and `measure()`, `autoColumns()` and `pageInset()` (ui/layout.ts). No page draws its own
// container with a `maxWidth`. A control may still cap its own size (a search field at 480, a
// popover, an icon slot), so caps up to 480px are a control's, and anything wider is a page's.

/** The widest cap a control may give itself: a search field's. */
const CONTROL_CAP = 480;

/** The files that hold page widths: the primitives. */
const PRIMITIVES = ['app/PageLayout.tsx', 'ui/layout.ts'];

/**
 * Arbitrary `maxWidth` values (`'[…]'`) outside the primitives, each a control's own: the
 * mention and hashtag popover keeps inside a phone's window.
 */
const ARBITRARY_CAPS: Record<string, string[]> = {
  'composer/TypeaheadPlugin.tsx': ['[calc(100vw - 32px)]']
};

/** The page-wide caps in `source`: numeric `maxWidth`s over `CONTROL_CAP`. */
function pageCaps(source: string): number[] {
  return [...source.matchAll(/\bmaxWidth:\s*(\d+)/g)]
    .map(match => Number(match[1]))
    .filter(width => width > CONTROL_CAP);
}

/** The arbitrary `maxWidth` values in `source` (`maxWidth: '[…]'`, or a template literal). */
function arbitraryCaps(source: string): string[] {
  return [...source.matchAll(/\bmaxWidth:\s*['"`](\[[^'"`]*\])['"`]/g)].map(match => match[1]!);
}

// Every source file in the web app, as text, keyed by its path from this folder: "./AppShell.tsx"
// for this folder's own, "../routes/home.tsx" for the rest.
const sources = import.meta.glob<string>(
  ['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}', '!../**/generated/**'],
  {query: '?raw', import: 'default', eager: true}
);

/** A source's path from `src/`: "app/AppShell.tsx", "routes/home.tsx". */
const fromSrc = (path: string) => (path.startsWith('./') ? `app/${path.slice(2)}` : path.slice(3));

const files = Object.entries(sources).map(([path, source]) => [fromSrc(path), source] as const);

describe('pageCaps and arbitraryCaps', () => {
  it('find caps wider than a control’s, and arbitrary ones', () => {
    expect(pageCaps("style({display: 'flex', maxWidth: 960})")).toEqual([960]);
    expect(pageCaps('style({maxWidth: 480, width: 320})')).toEqual([]);
    expect(pageCaps('style({maxWidth:560})')).toEqual([560]);
    expect(arbitraryCaps("style({maxWidth: '[66ch]'})")).toEqual(['[66ch]']);
    expect(arbitraryCaps('style({maxWidth: 640})')).toEqual([]);
  });
});

describe('page widths in the web app', () => {
  it('come from the primitives alone: no page draws a cap wider than a control’s', () => {
    expect(files.length).toBeGreaterThan(100);
    const offenders = files
      .filter(([path, source]) => !PRIMITIVES.includes(path) && pageCaps(source).length > 0)
      .map(([path, source]) => `${path}: ${pageCaps(source).join(', ')}`);
    expect(offenders).toEqual([]);
  });

  it('take arbitrary caps only in the primitives, and the listed controls', () => {
    const offenders = files
      .filter(([path]) => !PRIMITIVES.includes(path))
      .flatMap(([path, source]) =>
        arbitraryCaps(source)
          .filter(cap => !(ARBITRARY_CAPS[path] ?? []).includes(cap))
          .map(cap => `${path}: ${cap}`)
      );
    expect(offenders).toEqual([]);
  });

  it('have no `isNarrow` left: a page picks `width="reading"` instead', () => {
    const users = files.filter(([, source]) => /\bisNarrow\b/.test(source)).map(([path]) => path);
    expect(users).toEqual([]);
  });
});
