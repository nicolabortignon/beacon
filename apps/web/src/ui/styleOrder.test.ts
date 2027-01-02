import {describe, expect, it} from 'vitest';

// The S2 style macro's `font` shorthand sets fontFamily, fontSize, fontWeight, lineHeight and
// color together. Any of those written *before* `font` in the same style object is silently
// overridden. That hid the skip link (dark text on a dark pill) and the initials' hue colours.
// So this test reads every `style({…})` in the web app and fails when one of them comes first.
const SET_BY_FONT = ['color', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight'];

/** The top-level keys of the object literal whose `{` is at `start`, in source order. */
function topLevelKeys(source: string, start: number): string[] {
  const keys: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  for (let i = start; i < source.length; i++) {
    const c = source[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') quote = c;
    else if (c === '/' && source[i + 1] === '/') i = source.indexOf('\n', i);
    else if (c === '/' && source[i + 1] === '*') i = source.indexOf('*/', i) + 1;
    else if (c === '{' || c === '[' || c === '(') depth++;
    else if (c === '}' || c === ']' || c === ')') {
      if (--depth === 0) break;
    } else if (depth === 1 && /[\s{,]/.test(source[i - 1] ?? '')) {
      const key = /^([A-Za-z_$][\w$]*)\s*:/.exec(source.slice(i, i + 40))?.[1];
      if (key) {
        keys.push(key);
        i += key.length - 1;
      }
    }
  }
  return keys;
}

/** Problems in one file: "line N: color before font". */
function fontOrderProblems(source: string): string[] {
  const problems: string[] = [];
  for (const match of source.matchAll(/\bstyle(?:<[^>]*>)?\(\s*\{/g)) {
    const lineStart = source.lastIndexOf('\n', match.index) + 1;
    if (source.slice(lineStart, match.index).includes('//')) continue;
    const keys = topLevelKeys(source, match.index + match[0].length - 1);
    const font = keys.indexOf('font');
    if (font < 0) continue;
    const early = keys.slice(0, font).filter((key) => SET_BY_FONT.includes(key));
    if (early.length > 0) {
      const line = source.slice(0, match.index).split('\n').length;
      problems.push(`line ${line}: ${early.join(', ')} before font`);
    }
  }
  return problems;
}

// Every source file in the web app, as text, keyed by its path from this folder ("../app/AppShell.tsx").
const sources = import.meta.glob<string>(['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}', '!../**/generated/**'], {
  query: '?raw',
  import: 'default',
  eager: true
});

describe('fontOrderProblems', () => {
  it('flags a colour written before font', () => {
    const source = "const a = style({\n  color: 'gray-25',\n  font: 'ui'\n});";
    expect(fontOrderProblems(source)).toEqual(['line 1: color before font']);
  });

  it('flags every property font sets, in generic and conditional styles', () => {
    const source = [
      'const a = 1;',
      "const b = style<{size: 'M'}>({",
      "  fontWeight: 'bold',",
      "  lineHeight: 'body',",
      "  font: {size: {M: 'ui'}}",
      '});'
    ].join('\n');
    expect(fontOrderProblems(source)).toEqual(['line 2: fontWeight, lineHeight before font']);
  });

  it('accepts overrides written after font, nested keys and styles without font', () => {
    const source = [
      "const a = style({font: 'ui', color: 'gray-25', fontWeight: 'bold'});",
      "const b = style({color: {default: 'neutral', isHovered: 'accent'}});",
      "const c = style({backgroundColor: {color: 'x'}, font: 'ui'});",
      "// style({color: 'red', font: 'ui'})",
      "const d = style({label: 'color: red', font: 'ui'});"
    ].join('\n');
    expect(fontOrderProblems(source)).toEqual([]);
  });
});

describe('style objects in the web app', () => {
  it('write color and font properties after font', () => {
    const files = Object.entries(sources);
    expect(files.length).toBeGreaterThan(100);
    const problems = files.flatMap(([path, source]) =>
      fontOrderProblems(source).map((problem) => `${path.replace('../', '')} ${problem}`)
    );
    expect(problems).toEqual([]);
  });
});
