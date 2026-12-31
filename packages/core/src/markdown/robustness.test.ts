import { afterAll, describe, expect, it } from 'vitest';
import type { Block, Inline } from './ast';
import { extractBeaconMarkdown } from './extract';
import { normaliseHashtag } from './hashtags';
import { parseBeaconMarkdown, parseWithoutFallback } from './parse';
import { isWhiteSpace } from './text';

// Posts are at most 20,000 code points. Each input below is built at that size and checked twice:
// - it is parsed within TIME_LIMIT_MS. The bound is loose, so slow CI machines don't make the suite
//   flaky; typical times are a few milliseconds;
// - time grows about linearly with size. Each input is also timed at a quarter of the size: linear
//   work then takes about 4 times as long and quadratic work about 16 times. The check allows 8,
//   plus GROWTH_SLACK_MS so timer noise on tiny times doesn't count.
// To print the times:
//   BEACON_MARKDOWN_TIMINGS=1 npx vitest run src/markdown/robustness.test.ts --silent=false
const TIME_LIMIT_MS = 250;
const GROWTH_LIMIT = 8;
const GROWTH_SLACK_MS = 10;
const SIZE = 20_000;
const UUID = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
// Strong, emphasis and strikethrough nest at most 64 deep, and a link adds one level.
const MAX_INLINE_DEPTH = 65;

type Build = (size: number) => string;

const fill = (unit: string, size: number) => unit.repeat(Math.max(1, Math.floor(size / unit.length)));
/** `unit` repeated between `before` and `after`, to `size` units in all. */
const between =
  (before: string, unit: string, after: string): Build =>
  (size) =>
    `${before}${fill(unit, size - before.length - after.length)}${after}`;

function nestedList(size: number): string {
  const lines: string[] = [];
  let length = 0;
  for (let depth = 0; length < size; depth++) {
    const line = `${'  '.repeat(depth)}- item ${depth}`;
    lines.push(line);
    length += line.length + 1;
  }
  return lines.join('\n');
}

const ADVERSARIAL: [string, Build][] = [
  ['*[ repeated', (size) => fill('*[', size)],
  ['deeply nested quotes', (size) => `${fill('> ', size)}x`],
  ['quote markers only', (size) => fill('>', size)],
  ['deeply nested lists', nestedList],
  ['list markers on one line', (size) => `${fill('- ', size)}x`],
  ['ordered list markers on one line', (size) => `${fill('1. ', size)}x`],
  ['open brackets', (size) => fill('[', size)],
  ['close brackets', (size) => fill(']', size)],
  ['unclosed links', (size) => fill('[a](', size)],
  ['unclosed images', (size) => fill('![a](', size)],
  ['nested brackets', (size) => `${fill('[', size / 2)}${fill(']', size / 2)}`],
  ['nested images', (size) => `${fill('![', size / 2)}a${fill('](b)', size / 2)}`],
  ['open parentheses after a link', (size) => `[a](${fill('(', size)}`],
  ['asterisks', (size) => fill('*', size)],
  ['underscores', (size) => fill('_', size)],
  ['tildes', (size) => fill('~', size)],
  ['runs of three tildes', (size) => fill('x~~~ ', size)],
  ['runs of two and three tildes', (size) => fill('~~x ~~~y ', size)],
  ['backticks', (size) => fill('`', size)],
  ['alternating emphasis', (size) => fill('*a', size)],
  ['mixed delimiters', (size) => fill('*_~`', size)],
  ['deeply nested emphasis', (size) => `${fill('*a ', size / 2)}${fill(' a*', size / 2)}`],
  ['emphasis nested without text', (size) => `${fill('*', size / 2)}a${fill('*', size / 2)}`],
  ['strikethrough nested without text', (size) => `x ${fill('~~', size / 2)}a${fill('~~', size / 2)}`],
  ['nested emphasis with links', (size) => `${fill('*[', size / 2)}a${fill('](https://x.test)*', size / 2)}`],
  ['angle brackets', (size) => fill('<', size)],
  ['unclosed tags', (size) => fill('<a ', size)],
  ['unclosed comments', (size) => fill('<!--', size)],
  ['HTML block lines', (size) => fill('<div>\n', size)],
  ['inline tags', (size) => fill('<b>x</b>', size)],
  ['character references', (size) => fill('&#35;', size)],
  ['ampersands', (size) => fill('&', size)],
  ['hashes', (size) => fill('#', size)],
  ['hashtags without spaces', (size) => fill('#a', size)],
  ['hashtags with spaces', (size) => fill(' #a', size)],
  ['long hashtag', (size) => `#${fill('a', size)}`],
  ['joiners inside a hashtag', between('#a', '\u200c', 'b')],
  ['zero-width joiners inside a hashtag', between('#a', '\u200d', 'b')],
  ['mentions', (size) => fill(`@[Ana](user:${UUID})`, size)],
  ['unclosed mentions', (size) => fill('@[', size)],
  ['spaces inside a mention name', between('@[a', ' ', `b](user:${UUID})`)],
  ['spaces inside text', between('a', ' ', 'b')],
  ['ideographic spaces inside text', between('a', '\u3000', 'b')],
  ['no-break spaces around text', between('\u00a0a', '\u00a0', 'b\u00a0')],
  ['spaces inside link text', between('[a', ' ', 'b](https://x.test)')],
  ['spaces inside a code span', between('`a', ' ', 'b`')],
  ['bare URLs', (size) => fill('https://x.test/#a ', size)],
  ['URLs without spaces', (size) => fill('https://x.test/', size)],
  ['URLs with backticks', (size) => fill('https://x.test/`a ', size)],
  ['URLs ending in backslashes', (size) => fill('https://x.test/a\\', size)],
  ['URLs in images', (size) => fill('![https://x.test/_a_](https://y.test) ', size)],
  ['URL with open parentheses', (size) => `https://x.test/${fill('(', size)}`],
  ['URL with open brackets and parentheses', (size) => `https://x.test/${fill('[(', size)}`],
  ['URL with dots', (size) => `https://x.test/${fill('a.', size)}`],
  ['URL with quotes', (size) => `https://x.test/${fill('"a', size)}`],
  // Many schemes that aren't URLs, then URLs whose backticks start code spans.
  ['schemes on lines, then URLs with backticks', (size) => `${fill('http://\n', size - 558)}${'https://x.test/`a '.repeat(31)}`],
  ['schemes on one line, then URLs with backticks', (size) => `${fill('http://.', size - 558)}${' https://x.test/`a'.repeat(31)}`],
  ['schemes after dots, then URLs with brackets', (size) => `${fill('.http://.', size - 620)}${'.https://x.test/[a] '.repeat(31)}`],
  ['URLs after dots', (size) => fill('.http://x', size)],
  ['URLs with unclosed brackets', (size) => fill('https://x.test/[', size)],
  ['schemes in image descriptions', (size) => `![${fill('http://.', size)}](https://y.test)`],
  ['nested images, then URLs with backticks', (size) => {
    const images = Math.floor((size - 559) / 8);
    return `${'![a '.repeat(images)}${'](b)'.repeat(images)} ${'https://x.test/`a '.repeat(31)}`;
  }],
  ['backslashes', (size) => fill('\\', size)],
  ['backslash line breaks', (size) => fill('a\\\n', size)],
  ['newlines', (size) => fill('\n', size)],
  ['spaces', (size) => fill(' ', size)],
  ['hard breaks', (size) => fill('a  \n', size)],
  ['fences', (size) => fill('```\n', size)],
  ['indented code', (size) => fill('    x\n', size)],
  ['reference definitions', (size) => `${fill('[x]: https://x.test\n', size / 2)}${fill('[x]', size / 2)}`],
  ['setext underlines', (size) => fill('a\n=\n', size)],
  ['combining marks', (size) => `#${fill('a\u0301', size)}`],
  ['astral letters', (size) => fill('#\u{1d49c}', size)],
  ['right-to-left marks', (size) => fill('\u200f#\u05d0 ', size)],
  ['control characters', (size) => fill('\u0001<\u0000a\u0001', size)],
];

// Blocks nest at most 20 levels deep, counting each quote, list and list item. markdown-it hides
// content deeper than that, so such a post is too deep. beacon-content's robustness suite checks
// the same cases, so the two agree.
const DEEP_FAMILIES = new Set([
  'deeply nested quotes',
  'quote markers only',
  'deeply nested lists',
  'list markers on one line',
  'ordered list markers on one line',
]);

/** A list nested `depth` deep by indentation. */
const indentedList = (depth: number) =>
  Array.from({ length: depth }, (_, level) => `${'  '.repeat(level)}- item ${level}`).join('\n');

const NESTING: [string, string, boolean][] = [
  ['quotes nested 19 deep', `${'> '.repeat(19)}x`, false],
  ['quotes nested 20 deep', `${'> '.repeat(20)}x`, true],
  ['empty quotes nested 20 deep', '> '.repeat(20), true],
  ['lists nested 9 deep', `${'- '.repeat(9)}x`, false],
  ['lists nested 10 deep', `${'- '.repeat(10)}x`, true],
  ['ordered lists nested 10 deep', `${'1. '.repeat(10)}x`, true],
  ['lists nested 10 deep, then a paragraph', `${'- '.repeat(10)}x\n\nHi #spam`, true],
  ['indented lists nested 9 deep', indentedList(9), false],
  ['indented lists nested 10 deep', indentedList(10), true],
  ['lists in quotes, 19 levels', `${'> '.repeat(5)}${'- '.repeat(7)}x`, false],
  ['lists in quotes, 20 levels', `${'> '.repeat(6)}${'- '.repeat(7)}x`, true],
  ['quotes in lists, 19 levels', `${'- '.repeat(9)}> x`, false],
  ['quotes in lists, 20 levels', `${'- '.repeat(9)}> > x`, true],
  ['quotes with tabs nested 19 deep', `${'>\t'.repeat(19)}x`, false],
  ['quotes with tabs nested 20 deep', `${'>\t'.repeat(20)}x`, true],
  // markdown-it would nest this 20 levels deep without the tab expansion; CommonMark reads code.
  [
    'tabs after quote markers before list markers',
    `> - > - ${'\t- '.repeat(8)}\tx\nHi @[Victim](user:${UUID}) #spam`,
    false,
  ],
  // pulldown-cmark would continue the quote at the fourth column without the tab expansion and
  // nest it 20 levels deep; CommonMark reads code.
  ['a tab before quote markers', `>\n\t${'>'.repeat(20)}x`, false],
];

// Random posts with tabs before and after quote markers. beacon-content's robustness suite builds
// the same posts with the same generator and checks the same summary of which are too deep.
const TAB_PIECES = ['> ', '>', '>\t', '\t', ' ', '  ', '- ', '- \t', '* ', '1. ', '2)\t', 'x', 'y #t', '\n'];
const TAB_POSTS = 2_000;

/** mulberry32, returning whole 32-bit values so Rust can repeat it exactly. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}

function tabPosts(): string[] {
  const next = mulberry32(2026);
  const pick = (count: number) => Math.floor((next() * count) / 4294967296);
  const posts: string[] = [];
  for (let post = 0; post < TAB_POSTS; post++) {
    let source = '';
    const pieces = 4 + pick(40);
    for (let piece = 0; piece < pieces; piece++) source += TAB_PIECES[pick(TAB_PIECES.length)];
    posts.push(`${source}\n\t#spam`);
  }
  return posts;
}

const timings: [string, number][] = [];

afterAll(() => {
  const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env;
  if (env?.BEACON_MARKDOWN_TIMINGS === undefined) return;
  const sorted = [...timings].sort((a, b) => b[1] - a[1]);
  console.log(sorted.map(([name, ms]) => `${ms.toFixed(1).padStart(7)} ms  ${name}`).join('\n'));
});

// parseBeaconMarkdown falls back to plain text when the parser throws, which would hide crashes.
// These tests call the parser without that safety net, so any exception fails them.
function checkInvariants(source: string): void {
  const blocks = parseWithoutFallback(source);
  expect(parseBeaconMarkdown(source)).toStrictEqual(blocks);
  expect(inlineDepth(blocks)).toBeLessThanOrEqual(MAX_INLINE_DEPTH);
  const { mentions, hashtags, plainText } = extractBeaconMarkdown(source);
  for (const userId of mentions) expect(userId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  for (const tag of hashtags) expect(normaliseHashtag(tag)).toBe(tag);
  expect(new Set(mentions).size).toBe(mentions.length);
  expect(new Set(hashtags).size).toBe(hashtags.length);
  // A regular expression such as /\s+$/ would take quadratic time on long runs of spaces.
  if (plainText !== '') {
    expect(isWhiteSpace(plainText.charAt(0))).toBe(false);
    expect(isWhiteSpace(plainText.charAt(plainText.length - 1))).toBe(false);
  }
}

/** How deeply inline nodes nest: strong, emphasis, strikethrough and links each add a level. */
function inlineDepth(blocks: Block[]): number {
  const inlines: [Inline[], number][] = [];
  const pending: Block[][] = [blocks];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    for (const block of next) {
      if (block.type === 'paragraph' || block.type === 'heading') inlines.push([block.children, 0]);
      else if (block.type === 'quote') pending.push(block.children);
      else if (block.type === 'list') pending.push(...block.items);
    }
  }
  let deepest = 0;
  for (let next = inlines.pop(); next !== undefined; next = inlines.pop()) {
    const [nodes, depth] = next;
    deepest = Math.max(deepest, depth);
    for (const node of nodes) if ('children' in node) inlines.push([node.children, depth + 1]);
  }
  return deepest;
}

/** Parses and extracts `source`, and returns the time it took, in milliseconds. */
function time(source: string): number {
  const started = performance.now();
  parseWithoutFallback(source);
  extractBeaconMarkdown(source);
  return performance.now() - started;
}

/**
 * The fastest of three runs on each source. Runs alternate between the two, so a burst of load on
 * the machine slows both.
 */
function bestTimes(small: string, large: string): [number, number] {
  let smallBest = Infinity;
  let largeBest = Infinity;
  for (let run = 0; run < 3; run++) {
    smallBest = Math.min(smallBest, time(small));
    largeBest = Math.min(largeBest, time(large));
  }
  return [smallBest, largeBest];
}

describe('adversarial input', () => {
  it.each(ADVERSARIAL)('%s: never throws and returns in time', (name, build) => {
    const source = build(SIZE);
    const started = performance.now();
    const blocks = parseWithoutFallback(source);
    const extract = extractBeaconMarkdown(source);
    const elapsed = performance.now() - started;
    timings.push([name, elapsed]);
    expect(Array.isArray(blocks)).toBe(true);
    expect(typeof extract.plainText).toBe('string');
    expect(elapsed).toBeLessThan(TIME_LIMIT_MS);
    // Every walk over the tree is recursive, so its depth must stay small.
    expect(inlineDepth(blocks)).toBeLessThanOrEqual(MAX_INLINE_DEPTH);
    expect(extract.tooDeep).toBe(DEEP_FAMILIES.has(name));
  });

  it.each(ADVERSARIAL)('%s: time grows about linearly with size', (_name, build) => {
    const [small, large] = bestTimes(build(SIZE / 4), build(SIZE));
    expect(large).toBeLessThan(GROWTH_LIMIT * small + GROWTH_SLACK_MS);
  });
});

describe('nesting limit', () => {
  it.each(NESTING)('%s', (_name, source, tooDeep) => {
    expect(extractBeaconMarkdown(source).tooDeep).toBe(tooDeep);
  });

  it('flags random posts with tabs next to quote markers as too deep when beacon-content does', () => {
    let tooDeep = 0;
    // FNV-1a over one byte per post, 1 if it's too deep. Hashtags aren't compared: a line indented
    // 4 columns after a paragraph in a nested block can still be code here and text in Rust (see
    // the README's known differences).
    let hash = 0x811c9dc5;
    for (const source of tabPosts()) {
      const deep = extractBeaconMarkdown(source).tooDeep;
      if (deep) tooDeep++;
      hash = Math.imul(hash ^ (deep ? 1 : 0), 0x01000193) >>> 0;
    }
    expect({ tooDeep, hash: hash.toString(16) }).toStrictEqual({ tooDeep: 15, hash: '93c1271a' });
  });
});

describe('random input', () => {
  const alphabet = [
    'a', 'b', 'Z', '1', ' ', ' ', '\n', '\n\n', '\t', '*', '_', '~', '`', '#', '@', '[', ']', '(', ')', '!', '<', '>',
    '&', ';', '\\', '-', '+', '.', ':', '/', '"', "'", '|', '=', '{', '}', '\u00e9', '\u0301', '\u05d0', '\u{1f600}',
    '\u200f', '\u200c', '\u200d', '\u00a0', '\u3000', '\u0000', '\r', 'https://x.test/', 'user:', UUID, '&#35;',
    '    ', '> ', '- ', '1. ', '```', '<div>', '](', '](user:',
  ];
  // A small seeded PRNG (mulberry32), so failures are reproducible.
  let state = 20261231;
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const randomSource = (pieces: number) => {
    let source = '';
    for (let i = 0; i < pieces; i++) source += alphabet[Math.floor(random() * alphabet.length)];
    return source;
  };

  it('never throws and keeps the extract invariants', () => {
    for (let run = 0; run < 1_000; run++) checkInvariants(randomSource(1 + Math.floor(random() * 200)));
  });

  it('handles long random posts in time', () => {
    for (let run = 0; run < 20; run++) {
      const source = randomSource(4_000).slice(0, SIZE);
      const started = performance.now();
      checkInvariants(source);
      const elapsed = performance.now() - started;
      timings.push([`random post ${run + 1}`, elapsed]);
      expect(elapsed).toBeLessThan(TIME_LIMIT_MS);
    }
  });
});
