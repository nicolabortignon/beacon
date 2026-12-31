import { afterAll, describe, expect, it } from 'vitest';
import { extractBeaconMarkdown } from './extract';
import { normaliseHashtag } from './hashtags';
import { parseBeaconMarkdown, parseWithoutFallback } from './parse';

// Posts are at most 20,000 code points. The bound is generous so slow CI machines don't make the
// suite flaky; typical times are a few milliseconds. To print them:
//   BEACON_MARKDOWN_TIMINGS=1 npx vitest run src/markdown/robustness.test.ts --silent=false
const TIME_LIMIT_MS = 500;
const SIZE = 20_000;

const fill = (unit: string, size = SIZE) => unit.repeat(Math.max(1, Math.floor(size / unit.length)));

function nestedList(): string {
  const lines: string[] = [];
  let length = 0;
  for (let depth = 0; length < SIZE; depth++) {
    const line = `${'  '.repeat(depth)}- item ${depth}`;
    lines.push(line);
    length += line.length + 1;
  }
  return lines.join('\n');
}

const ADVERSARIAL: [string, string][] = [
  ['*[ repeated', fill('*[')],
  ['deeply nested quotes', `${fill('> ')}x`],
  ['quote markers only', fill('>')],
  ['deeply nested lists', nestedList()],
  ['list markers on one line', `${fill('- ')}x`],
  ['ordered list markers on one line', `${fill('1. ')}x`],
  ['open brackets', fill('[')],
  ['close brackets', fill(']')],
  ['unclosed links', fill('[a](')],
  ['unclosed images', fill('![a](')],
  ['nested brackets', `${fill('[', SIZE / 2)}${fill(']', SIZE / 2)}`],
  ['open parentheses after a link', `[a](${fill('(')}`],
  ['asterisks', fill('*')],
  ['underscores', fill('_')],
  ['tildes', fill('~')],
  ['runs of three tildes', fill('x~~~ ')],
  ['runs of two and three tildes', fill('~~x ~~~y ')],
  ['backticks', fill('`')],
  ['alternating emphasis', fill('*a')],
  ['mixed delimiters', fill('*_~`')],
  ['deeply nested emphasis', `${fill('*a ', SIZE / 2)}${fill(' a*', SIZE / 2)}`],
  ['angle brackets', fill('<')],
  ['unclosed tags', fill('<a ')],
  ['unclosed comments', fill('<!--')],
  ['HTML block lines', fill('<div>\n')],
  ['inline tags', fill('<b>x</b>')],
  ['character references', fill('&#35;')],
  ['ampersands', fill('&')],
  ['hashes', fill('#')],
  ['hashtags without spaces', fill('#a')],
  ['hashtags with spaces', fill(' #a')],
  ['long hashtag', `#${fill('a')}`],
  ['mentions', fill('@[Ana](user:0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b)')],
  ['unclosed mentions', fill('@[')],
  ['bare URLs', fill('https://x.test/#a ')],
  ['URLs without spaces', fill('https://x.test/')],
  ['URLs with backticks', fill('https://x.test/`a ')],
  ['URLs ending in backslashes', fill('https://x.test/a\\')],
  ['URLs in images', fill('![https://x.test/_a_](https://y.test) ')],
  ['URL with open parentheses', `https://x.test/${fill('(')}`],
  ['URL with open brackets and parentheses', `https://x.test/${fill('[(')}`],
  ['URL with dots', `https://x.test/${fill('a.')}`],
  ['URL with quotes', `https://x.test/${fill('"a')}`],
  ['backslashes', fill('\\')],
  ['backslash line breaks', fill('a\\\n')],
  ['newlines', fill('\n')],
  ['spaces', fill(' ')],
  ['hard breaks', fill('a  \n')],
  ['fences', fill('```\n')],
  ['indented code', fill('    x\n')],
  ['reference definitions', `${fill('[x]: https://x.test\n', SIZE / 2)}${fill('[x]', SIZE / 2)}`],
  ['setext underlines', fill('a\n=\n')],
  ['combining marks', `#${fill('a\u0301')}`],
  ['astral letters', fill('#\u{1d49c}')],
  ['right-to-left marks', fill('\u200f#\u05d0 ')],
  ['control characters', fill('\u0001<\u0000a\u0001')],
];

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
  const { mentions, hashtags, plainText } = extractBeaconMarkdown(source);
  for (const userId of mentions) expect(userId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  for (const tag of hashtags) expect(normaliseHashtag(tag)).toBe(tag);
  expect(new Set(mentions).size).toBe(mentions.length);
  expect(new Set(hashtags).size).toBe(hashtags.length);
  expect(plainText).toBe(plainText.replace(/^[\s\u0085]+|[\s\u0085]+$/g, ''));
}

describe('adversarial input', () => {
  it.each(ADVERSARIAL)('%s: never throws and returns in time', (name, source) => {
    const started = performance.now();
    const blocks = parseWithoutFallback(source);
    const extract = extractBeaconMarkdown(source);
    const elapsed = performance.now() - started;
    timings.push([name, elapsed]);
    expect(Array.isArray(blocks)).toBe(true);
    expect(typeof extract.plainText).toBe('string');
    expect(elapsed).toBeLessThan(TIME_LIMIT_MS);
  });
});

describe('random input', () => {
  const alphabet = [
    'a', 'b', 'Z', '1', ' ', ' ', '\n', '\n\n', '\t', '*', '_', '~', '`', '#', '@', '[', ']', '(', ')', '!', '<', '>',
    '&', ';', '\\', '-', '+', '.', ':', '/', '"', "'", '|', '=', '{', '}', '\u00e9', '\u0301', '\u05d0', '\u{1f600}',
    '\u200f', '\u0000', '\r', 'https://x.test/', 'user:', '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', '&#35;', '    ',
    '> ', '- ', '1. ', '```', '<div>', '](', '](user:',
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
