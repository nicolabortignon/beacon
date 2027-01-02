import {describe, expect, it} from 'vitest';

// Hadar, full width (docs/plans/2027-01-02-hadar-full-width.md, "The guard"; layout rule 9): a
// page's width comes only from the layout primitives: `PageLayout`'s `width` and `PageColumns`,
// `AuthLayout`, and `measure()`, `autoColumns()` and `pageInset()` (ui/layout.ts). No page draws
// its own container. A control may still cap its own size (a search field at 480, a popover, an
// icon slot), so caps up to 480px are a control's, and anything wider is a page's.

/** The widest cap a control may give itself: a search field's. */
const CONTROL_CAP = 480;

/** The files that hold page widths and the page padding: the primitives. */
const PRIMITIVES = ['app/PageLayout.tsx', 'app/AuthLayout.tsx', 'ui/layout.ts'];

/** The files that may size a page to the window (layout rule 1). */
const WINDOW_HEIGHT = ['app/AppShell.tsx', 'app/AuthLayout.tsx'];

/**
 * Quoted `maxWidth` values outside the primitives, each a control's own: the mention and hashtag
 * popover keeps inside a phone's window. `'full'` (the container's width) is always fine.
 */
const QUOTED_CAPS: Record<string, string[]> = {
  'composer/TypeaheadPlugin.tsx': ['[calc(100vw - 32px)]']
};

/** `source` without its comments, so a comment quoting an old cap doesn't count. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;,{}()])\/\/.*$/gm, '$1');
}

/**
 * The values given to `property` in `source`: a number, a quoted value, or each value of a
 * conditional object (`{default: 960, isWide: 'full'}`), as written.
 */
function valuesOf(source: string, property: 'maxWidth' | 'width'): string[] {
  const values: string[] = [];
  // Not a media query's `min-width:` (a string), only the style property.
  const pattern = new RegExp(`(?<![-\\w])${property}:\\s*`, 'g');
  for (const match of source.matchAll(pattern)) {
    const start = match.index + match[0].length;
    if (source[start] === '{') {
      const end = source.indexOf('}', start);
      const body = source.slice(start + 1, end === -1 ? undefined : end);
      for (const [, value] of body.matchAll(/:\s*('[^']*'|"[^"]*"|`[^`]*`|\d+)/g)) {
        values.push(value!);
      }
    } else {
      const value = /^('[^']*'|"[^"]*"|`[^`]*`|\d+)/.exec(source.slice(start))?.[1];
      if (value) values.push(value);
    }
  }
  return values;
}

const isNumber = (value: string) => /^\d+$/.test(value);
const unquoted = (value: string) => value.slice(1, -1);

/** The page-wide caps in `source`: numeric `maxWidth`s and `width`s over `CONTROL_CAP`. */
function pageCaps(source: string): number[] {
  const code = withoutComments(source);
  return [...valuesOf(code, 'maxWidth'), ...valuesOf(code, 'width')]
    .filter(isNumber)
    .map(Number)
    .filter(width => width > CONTROL_CAP);
}

/** The quoted `maxWidth` values in `source` other than `'full'`, unquoted. */
function quotedCaps(source: string): string[] {
  return valuesOf(withoutComments(source), 'maxWidth')
    .filter(value => !isNumber(value))
    .map(unquoted)
    .filter(value => value !== 'full');
}

/** Whether `source` draws the page padding itself. */
const drawsPagePadding = (source: string) =>
  /\{\s*default:\s*16,\s*md:\s*32\s*\}/.test(withoutComments(source));

/** Whether `source` sizes something to the window's height. */
const sizesToWindow = (source: string) =>
  /100dvh|100vh|'screen'/.test(withoutComments(source));

// Every source file in the web app, as text, keyed by its path from this folder: "./AppShell.tsx"
// for this folder's own, "../routes/home.tsx" for the rest. Tests and their helpers are left out.
const sources = import.meta.glob<string>(
  ['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}', '!../test/**', '!../**/generated/**'],
  {query: '?raw', import: 'default', eager: true}
);

/** A source's path from `src/`: "app/AppShell.tsx", "routes/home.tsx". */
const fromSrc = (path: string) => (path.startsWith('./') ? `app/${path.slice(2)}` : path.slice(3));

const files = Object.entries(sources).map(([path, source]) => [fromSrc(path), source] as const);
const pages = files.filter(([path]) => !PRIMITIVES.includes(path));

describe('the guard’s scanner', () => {
  it('finds caps wider than a control’s, conditional values included', () => {
    expect(pageCaps("style({display: 'flex', maxWidth: 960})")).toEqual([960]);
    expect(pageCaps('style({maxWidth:560})')).toEqual([560]);
    expect(pageCaps('style({maxWidth: {default: 960, isNarrow: 720}})')).toEqual([960, 720]);
    expect(pageCaps("style({maxWidth: {default: 960, isWide: 'full'}})")).toEqual([960]);
    expect(pageCaps("style({width: 960, margin: 'auto'})")).toEqual([960]);
    expect(pageCaps("useMediaQuery('(min-width: 768px)')")).toEqual([]);
  });

  it('leaves controls’ own sizes, and comments, alone', () => {
    expect(pageCaps('style({maxWidth: 480, width: 320})')).toEqual([]);
    expect(pageCaps('// Was maxWidth: 960 before full width.\nconst a = 1;')).toEqual([]);
    expect(pageCaps('/* maxWidth: {default: 960} */')).toEqual([]);
  });

  it('finds quoted caps, in style() or inline, but not `full`', () => {
    expect(quotedCaps("style({maxWidth: '[66ch]'})")).toEqual(['[66ch]']);
    expect(quotedCaps("<div style={{maxWidth: '60rem'}} />")).toEqual(['60rem']);
    expect(quotedCaps("style({width: 288, maxWidth: 'full'})")).toEqual([]);
    expect(quotedCaps('style({maxWidth: 640})')).toEqual([]);
  });

  it('spots the page padding and window heights', () => {
    expect(drawsPagePadding("style({padding: {default: 16, md: 32}})")).toBe(true);
    expect(drawsPagePadding('style({padding: {default: 16, md: 24}})')).toBe(false);
    expect(sizesToWindow("style({minHeight: 'screen'})")).toBe(true);
    expect(sizesToWindow("style({height: '[100dvh]'})")).toBe(true);
    expect(sizesToWindow("style({height: 'full'})")).toBe(false);
  });
});

describe('page widths in the web app', () => {
  it('come from the primitives alone: no page draws a cap wider than a control’s', () => {
    expect(files.length).toBeGreaterThan(100);
    const offenders = pages
      .filter(([, source]) => pageCaps(source).length > 0)
      .map(([path, source]) => `${path}: ${pageCaps(source).join(', ')}`);
    expect(offenders).toEqual([]);
  });

  it('take quoted caps only in the primitives, and the listed controls', () => {
    const offenders = pages.flatMap(([path, source]) =>
      quotedCaps(source)
        .filter(cap => !(QUOTED_CAPS[path] ?? []).includes(cap))
        .map(cap => `${path}: ${cap}`)
    );
    expect(offenders).toEqual([]);
  });

  it('have the page padding only in the primitives: no page draws its own container', () => {
    expect(pages.filter(([, source]) => drawsPagePadding(source)).map(([path]) => path)).toEqual(
      []
    );
  });

  it('size to the window only in the app shell and the sign-in layout', () => {
    const sizing = files
      .filter(([path, source]) => !WINDOW_HEIGHT.includes(path) && sizesToWindow(source))
      .map(([path]) => path);
    expect(sizing).toEqual([]);
  });

  it('have no `isNarrow` left: a page picks `width="reading"` instead', () => {
    const users = files.filter(([, source]) => /\bisNarrow\b/.test(source)).map(([path]) => path);
    expect(users).toEqual([]);
  });
});
