// Cross-checks the two Beacon Markdown extractors on generated posts: `extractBeaconMarkdown` in
// this package and `beacon_content::extract` on the server (through the `extract_batch` example in
// crates/content). It's a manual check, not part of the test suites or CI.
//
// The target is the ambiguous-indent rule: no post that the server flags and the composers don't,
// and the same line whenever both flag. Posts that both find too deep are counted apart: markdown-it
// hides part of them, so it can't see every line, and both refuse them anyway. The other fields
// are compared too, for posts neither flags nor finds too deep, and their differences are listed;
// contracts/beacon-markdown/README.md explains the known ones. Links and image blocks are compared
// exactly, and the first link (the one a post's preview shows) is counted for every post the
// server accepts. The check fails on an ambiguous indent that Rust alone flags, a different line,
// or image blocks that place different attachments, which the server checks; a different alt text
// alone is listed.
//
// Run it from the repository root after `source scripts/dev/env.sh`:
//
//   node packages/core/scripts/cross-check.mjs [--posts 500000] [--seed 20270101] [--examples 5] [--out file.json] [--no-build] [--only "image blocks"]
//
// Posts come from seven generators, a seventh each (or only the one `--only` names): random tokens, structured blocks (quotes, lists,
// fences, headings, breaks, definitions, tabs, CRLF and CR), mutated fixtures, sections of the
// repository's Markdown files and of the Markdown files in node_modules (some of them wrapped in
// quotes or list items), chat-like messages (links, capitalised and internationalised hosts,
// right-to-left text, mentions, hashtags, formatting), duplicate link definitions in quotes
// and lists, and image blocks (attachment images beside whitespace, empty links and mentions,
// images, formatting and breaks, links that span lines, in quotes, lists and headings; no tildes
// or bare URLs touching brackets, known differences that can move image blocks too). The same
// seed gives the same posts.

import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');

// The sources import each other without extensions, as the bundlers and Vitest allow.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith('.') && !/\.(?:[cm]?[jt]s|json)$/.test(specifier)) return nextResolve(`${specifier}.ts`, context);
      throw error;
    }
  },
});
const { extractBeaconMarkdown } = await import('../src/markdown/index.ts');

const options = { posts: 500_000, seed: 20270101, examples: 5, out: null, build: true, only: null };
for (let index = 2; index < process.argv.length; index++) {
  const argument = process.argv[index];
  if (argument === '--posts') options.posts = Number(process.argv[++index]);
  else if (argument === '--seed') options.seed = Number(process.argv[++index]);
  else if (argument === '--examples') options.examples = Number(process.argv[++index]);
  else if (argument === '--out') options.out = process.argv[++index];
  else if (argument === '--no-build') options.build = false;
  else if (argument === '--only') options.only = process.argv[++index];
  else {
    console.error(`unknown argument ${argument}`);
    process.exit(2);
  }
}

const binary = join(root, 'target/release/examples/extract_batch');
if (options.build) {
  const build = spawnSync('cargo', ['build', '--quiet', '--release', '-p', 'beacon-content', '--example', 'extract_batch'], {
    cwd: root,
    stdio: 'inherit',
  });
  if (build.status !== 0) process.exit(build.status ?? 1);
}

// mulberry32: small, seeded and fast.
function generator(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const random = generator(options.seed);
const below = (count) => Math.floor(random() * count);
const pick = (items) => items[below(items.length)];
const chance = (probability) => random() < probability;

const UUID = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const MENTION = `@[V](user:${UUID})`;

// --- Random tokens ---------------------------------------------------------------------------

const TOKENS = [
  'a', 'word', 'x y', ' ', ' ', '  ', '   ', '    ', '\t', '\n', '\n', '\n', '\n\n', '\r\n', '\r', '>', '> ', '>>', '>\t',
  '- ', '* ', '+ ', '-', '1. ', '2) ', '3. ', '10. ', '1.\t', '#', '# ', '## ', '###### ', '```', '~~~', '***', '---',
  '___', '===', '*', '_', '~~', '`', '[', ']', '(', ')', '[r]', '[r]: /u', '[r]: https://x.test/r', '"t"', '!', '<',
  '<div>', '&amp;', '&#35;', '\\', 'https://x.test/a', '#tag', MENTION, '|', '.', ',', 'é', '\u05d0', '\u00a0',
];

function randomTokens() {
  let post = '';
  const pieces = 1 + below(80);
  for (let piece = 0; piece < pieces; piece++) post += pick(TOKENS);
  return post;
}

// --- Structured blocks -----------------------------------------------------------------------

const LIST_MARKERS = ['-', '*', '+', '1.', '2)', '3.', '9.', '10.', '123.'];
const AFTER_MARKER = [' ', ' ', ' ', '  ', '   ', '    ', '     ', '\t', ''];
const INDENTS = ['', '', '', '', ' ', '  ', '   ', '    ', '    ', '     ', '      ', '       ', '        ', '\t', ' \t', '\t\t', '  \t', '\t '];
const CONTENTS = [
  'text', 'Hello world', 'more text #tag', MENTION, 'https://x.test/p', '`code`', '- item', '* item', '+ item', '-', '1. one',
  '2. two', '3) three', '10. ten', '0. zero', '1234567890. no', '> quote', '>', '```', '```js', '~~~', '``', '``` a`b',
  '# heading', '## h2', '###### h6', '####### h7', '#nospace', '#', '***', '---', '___', '- - -', '* * *', '===', '--',
  '[r]: /u', '[r]: https://x.test/r "t"', '[r]:', '"title"', '<div>', '</div>', '|a|b|', '1) x', '\\- escaped',
];

/** 0 to 3 block quote and list markers, with varied spacing. */
function containerPrefix() {
  let prefix = '';
  const containers = pick([0, 1, 1, 1, 2, 2, 2, 3]);
  for (let container = 0; container < containers; container++) {
    prefix += pick(['', '', '', '', ' ', '  ', '   ']);
    prefix += chance(0.5) ? `>${pick(['', ' ', ' ', '  ', '\t'])}` : `${pick(LIST_MARKERS)}${pick(AFTER_MARKER)}`;
  }
  return prefix;
}

/** The prefix of a line that continues `prefix`'s blocks: quote markers stay, list markers become spaces. */
function continuation(prefix) {
  return prefix.replace(/(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$)/g, (marker) => ' '.repeat(marker.length));
}

/** `prefix` with some of its markers dropped, so the line may continue lazily. */
function partial(prefix) {
  const parts = continuation(prefix).split('>');
  const keep = below(parts.length);
  return parts.slice(0, keep + 1).join('>').replace(/>?$/, '');
}

function lineEnding() {
  const roll = random();
  return roll < 0.92 ? '\n' : roll < 0.97 ? '\r\n' : '\r';
}

function structured() {
  let context = containerPrefix();
  let post = '';
  const count = 2 + below(7);
  for (let line = 0; line < count; line++) {
    let prefix = context;
    if (line > 0) {
      const roll = random();
      if (roll < 0.3) prefix = continuation(context);
      else if (roll < 0.5) prefix = partial(context);
      else if (roll < 0.65) prefix = '';
      else if (roll < 0.8) prefix = context = containerPrefix();
      else prefix = context.replace(/[ \t]+$/, '');
    }
    post += `${prefix}${pick(INDENTS)}${pick(CONTENTS)}`;
    if (line < count - 1) post += chance(0.08) ? `${lineEnding()}${lineEnding()}` : lineEnding();
  }
  return post;
}

// --- Mutated fixtures ------------------------------------------------------------------------

const fixtures = JSON.parse(readFileSync(join(root, 'contracts/beacon-markdown/fixtures.json'), 'utf8')).map((fixture) => fixture.input);

function lineStarts(text) {
  const starts = [0];
  for (let index = 0; index < text.length; index++) if (text[index] === '\n') starts.push(index + 1);
  return starts;
}

function mutate(text) {
  const at = below(text.length + 1);
  const starts = lineStarts(text);
  const lineStart = pick(starts);
  switch (below(7)) {
    case 0:
      return text.slice(0, at) + pick(TOKENS) + text.slice(at);
    case 1:
      return text.slice(0, lineStart) + pick(INDENTS) + text.slice(lineStart);
    case 2:
      return text.slice(0, lineStart) + pick(['> ', '>> ', '- ', '1. ', '  ', '> - ', '- > ']) + text.slice(lineStart);
    case 3:
      return text.slice(0, at) + text.slice(at + 1 + below(5));
    case 4: {
      const end = text.indexOf('\n', lineStart);
      const line = text.slice(lineStart, end < 0 ? text.length : end);
      return `${text.slice(0, lineStart)}${line}\n${text.slice(lineStart)}`;
    }
    case 5:
      return text.replace('\n', pick(['\n    ', '\n\t', '\n     ', '\n>     ', '\n   ']));
    default:
      return text.slice(0, at) + pick(CONTENTS) + lineEnding() + text.slice(at);
  }
}

function mutatedFixture() {
  let post = pick(fixtures);
  const mutations = 1 + below(3);
  for (let mutation = 0; mutation < mutations; mutation++) post = mutate(post);
  return post;
}

// --- Sections of Markdown files --------------------------------------------------------------

function markdownFiles(directory, found, depth) {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (depth < 8 && entry.name !== '.git' && entry.name !== 'target' && !entry.name.startsWith('.')) markdownFiles(path, found, depth + 1);
    } else if (/\.(?:md|markdown)$/i.test(entry.name)) {
      found.push(path);
    }
  }
}

const gitFiles = spawnSync('git', ['ls-files', '*.md'], { cwd: root, encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
const moduleFiles = [];
markdownFiles(join(root, 'node_modules'), moduleFiles, 0);
const corpus = [...gitFiles.map((file) => join(root, file)), ...moduleFiles]
  .filter((file) => statSync(file).size < 2_000_000)
  // C0 controls other than tab and newline never reach the extractors: the server refuses them.
  .map((file) => readFileSync(file, 'utf8').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').split(/\r\n|\r|\n/));

const WRAPS = [
  ['> ', '> '],
  ['>> ', '>> '],
  ['- ', '  '],
  ['1. ', '   '],
  ['> - ', '>   '],
  ['- > ', '  > '],
  ['10. ', '    '],
  ['  * ', '    '],
];

function markdownSection() {
  const lines = pick(corpus);
  const start = below(lines.length);
  let section = lines.slice(start, start + 1 + below(25));
  if (chance(0.4)) {
    const [first, rest] = pick(WRAPS);
    section = section.map((line, index) => (index === 0 ? first : rest) + line);
  }
  return section.join('\n').slice(0, 20_000);
}

// --- Chat-like messages -----------------------------------------------------------------------

const WORDS = ['see', 'the', 'notes', 'for', 'today', 'Thanks!', 'FYI', 'meeting', 'at', '3pm', 'please', 'review', 'ok', 'done', 'new', 'build', 'is', 'out'];
const RTL = ['ראו', 'עכשיו', 'תודה', 'انظر', 'شكرا', 'الآن'];
const HOSTS = ['example.com', 'Example.com', 'wiki.example.org', 'MÜNCHEN.de', 'münchen.de', 'Ärzteblatt.de', 'École.fr', 'İstanbul.example', 'Пример.рф', 'ΟΔΟΣ.gr', 'ＥＸＡＭＰＬＥ.com', 'ｅｘａｍｐｌｅ．ｃｏｍ', '例え.テスト', 'X.test', 'xn--mnchen-3ya.de', '[::1]:8080', 'docs.example.com:8443'];
const PATHS = ['', '/', '/a', '/Release_notes_2', '/wiki/Foo_(bar)', '/ä?q=é', '/p?x=1&y=2#Top', '/a/b.html', '/100%', '/straße'];
const MARKS = ['', '', '', '\u200f', '\u200e', '\u061c'];
const TRAILS = ['', '', '', '.', ',', '!', '?', ')', ':', '*', '_'];

function chatUrl() {
  return `${pick(['https', 'https', 'http', 'HTTPS'])}://${pick(HOSTS)}${pick(PATHS)}`;
}

function chatPiece() {
  const url = chatUrl();
  switch (below(14)) {
    case 0: return `[${pick(WORDS)}](${url})`;
    case 1: return `<${url}>`;
    case 2: return `![${pick(WORDS)}](${url})`;
    case 3: return `[![${pick(WORDS)} ${chance(0.5) ? MENTION : `[x](${chatUrl()})`}](${url})](${chatUrl()})`;
    case 4: return `(${url})`;
    case 5: return url.replace('://', '\\://');
    case 6: return MENTION;
    case 7: return `#${pick(['Launch', 'release_notes', 'café', 'Q3'])}`;
    case 8: return `*${pick(WORDS)}*`;
    case 9: return `**${url}**`;
    case 10: return `\`${url}\``;
    case 11: return pick(RTL);
    default: return `${url}${pick(MARKS)}${pick(TRAILS)}`;
  }
}

function chatMessage() {
  const lines = [];
  for (let line = 0, count = 1 + below(4); line < count; line++) {
    const words = [];
    for (let word = 0, length = 1 + below(8); word < length; word++) words.push(chance(0.4) ? chatPiece() : pick([...WORDS, ...RTL]));
    lines.push(pick(['', '', '', '- ', '1. ', '> ', '>> ', '  ']) + words.join(' '));
  }
  return lines.join(pick(['\n', '\n', '\n\n']));
}

// --- Duplicate link definitions ---------------------------------------------------------------

const DEFINITION_PREFIXES = ['', '> ', '>> ', '- ', '1. ', '- > ', '> - ', '>> - '];
const DEFINITION_CONTINUATIONS = ['', ' ', '   ', '    ', '\t', '      ', '> ', '>     ', '>> ', '>>\t'];
const DEFINITION_TAILS = (destination) => [destination, '#', '- x', '> x', '```', '***', `"${destination}"`, `${destination} "t"`, '1. x', '# h', `${destination} x`];

function definition(label, destination) {
  const prefix = pick(DEFINITION_PREFIXES);
  if (chance(0.2)) return `${prefix}[${label}]: ${destination}`;
  return `${prefix}[${label}]:\n${pick(DEFINITION_CONTINUATIONS)}${pick(DEFINITION_TAILS(destination))}`;
}

function duplicateDefinitions() {
  const parts = [definition('r', 'https://first.test/'), definition(pick(['r', 'R', ' r ']), 'https://second.test/')];
  if (chance(0.3)) parts.push(definition('r', 'https://third.test/'));
  const post = parts.join(pick(['\n\n', '\n']));
  return chance(0.5) ? `${post}\n\n[a][r]` : `[a][r] ${pick(WORDS)}\n\n${post}`;
}

// --- Image blocks ----------------------------------------------------------------------------

const ATTACHMENTS = ['01940000-0000-7000-8000-00000000000a', '01940000-0000-7000-8000-00000000000B'];
const ALTS = ['', '', ' ', 'a', 'The office', '#tag', '@', 'x@', '*em*', '`c`', 'a\nb', '\\*', '&#32;', '&nbsp;', MENTION, '[x](https://x.test/)', '![i](/i)'];
const SCHEMES = ['attachment:', 'attachment:', 'attachment:', 'ATTACHMENT:', 'attachment: ', 'user:'];

function attachmentImage() {
  const id = pick(ATTACHMENTS);
  if (chance(0.05)) return `![${pick(ALTS)}][r]`;
  return `![${pick(ALTS)}](${pick(SCHEMES)}${chance(0.05) ? id.slice(1) : id}${chance(0.1) ? ' "title"' : ''})`;
}

// What can share a line with an attachment image: whitespace, text, links, mentions and images
// that show nothing or only whitespace, formatting, code, and the halves of a link or emphasis
// that spans lines. Tildes and a bare URL followed by brackets are left out: the engines pair them
// differently (see Known differences in the README), which can move an image block.
const IMAGE_NEIGHBOURS = [
  '', ' ', ' ', '  ', '\t', '&#32;', '&nbsp;', '&#x2003;', 'text', '#tag', '@', MENTION, `[](user:${UUID})`, `[ ](user:${UUID})`,
  `[\n](user:${UUID})`, '[](/rel)', '[ ](/rel)', '[&#32;](/rel)', '[](javascript:x)', '[x](/rel)', '[](https://x.test/)', '[ ](https://x.test/)',
  `[](attachment:${ATTACHMENTS[0]})`, '![](/rel)', '![ ](/rel)', '![b](/rel)', '![](https://x.test/i.png)', '<https://x.test/>', '<x:y>',
  'https://x.test/ ', '`c`', '` `', '*', '**', '_', '\\', '[', ']', '](/rel)', '](https://x.test/)', `](user:${UUID})`, '*x*',
  '** **', '!', '<b>', '&amp;', '\u200b', '\u00a0',
];
const IMAGE_BREAKS = ['\n', '\n', '\n', '\\\n', '  \n', ' \\\n', '\n\n', '\r\n', '\n> ', '\n   '];
const IMAGE_PREFIXES = ['', '', '', '', '> ', '>> ', '- ', '1. ', '# ', '## ', '  ', '    ', '- > '];

function imageLine() {
  let line = '';
  for (let piece = 0, count = 1 + below(4); piece < count; piece++) line += chance(0.45) ? attachmentImage() : pick(IMAGE_NEIGHBOURS);
  return line;
}

function imageBlocks() {
  let post = pick(IMAGE_PREFIXES);
  for (let line = 0, count = 1 + below(6); line < count; line++) {
    if (line > 0) post += pick(IMAGE_BREAKS) + (chance(0.2) ? pick(IMAGE_PREFIXES) : '');
    post += imageLine();
  }
  if (chance(0.1)) post = `${pick(['*', '**', '[', '_'])}${post}${pick(['*', '**', '](/rel)', '](https://x.test/)', `](user:${UUID})`, '_'])}`;
  if (chance(0.15)) post += `\n\n[r]: ${pick(SCHEMES)}${pick(ATTACHMENTS)}`;
  return post;
}

// --- Comparison ------------------------------------------------------------------------------

const GENERATORS = [
  ['random tokens', randomTokens],
  ['structured blocks', structured],
  ['mutated fixtures', mutatedFixture],
  ['Markdown sections', markdownSection],
  ['chat-like messages', chatMessage],
  ['duplicate definitions', duplicateDefinitions],
  ['image blocks', imageBlocks],
].filter(([name]) => options.only === null || name === options.only);
if (GENERATORS.length === 0) {
  console.error(`no generator named ${options.only}`);
  process.exit(2);
}

const collapse = (text) => text.split(/\s+/u).filter(Boolean).join(' ');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const totals = { posts: 0, flaggedByBoth: 0, flaggedByRust: 0, flaggedByTypeScript: 0, rustOnly: 0, typeScriptOnly: 0, differentLine: 0, bothTooDeep: 0 };
const perGenerator = Object.fromEntries(
  GENERATORS.map(([name]) => [name, { posts: 0, flagged: 0, rustOnly: 0, typeScriptOnly: 0, differentLine: 0, bothTooDeep: 0, accepted: 0, withLinks: 0, firstLink: 0 }]),
);
const others = { compared: 0, tooDeep: 0, mentions: 0, hashtags: 0, links: 0, plainText: 0, images: 0, imageAlts: 0, withImages: 0 };
const examples = { rustOnly: [], typeScriptOnly: [], differentLine: [], bothTooDeep: [], tooDeep: [], firstLink: [], mentions: [], hashtags: [], links: [], plainText: [], images: [], imageAlts: [] };
const mismatches = [];
const keep = (list, item) => {
  if (list.length < options.examples) list.push(item);
};

const BATCH = 10_000;
const started = performance.now();
let typeScriptTime = 0;
for (let done = 0; done < options.posts; done += BATCH) {
  const batch = [];
  for (let index = 0; index < Math.min(BATCH, options.posts - done); index++) {
    const [name, generate] = GENERATORS[(done + index) % GENERATORS.length];
    // Cutting text can split a surrogate pair. Posts reach the server as UTF-8, where that can't
    // happen, so a lone surrogate becomes U+FFFD, as the browser's encoder makes it.
    batch.push([name, generate().toWellFormed()]);
  }
  const run = spawnSync(binary, { input: `${batch.map(([, post]) => JSON.stringify(post)).join('\n')}\n`, encoding: 'utf8', maxBuffer: 1 << 30 });
  if (run.status !== 0) {
    console.error(run.stderr);
    process.exit(1);
  }
  const rust = run.stdout.trimEnd().split('\n').map((line) => JSON.parse(line));
  batch.forEach(([name, post], index) => {
    const before = performance.now();
    const ts = extractBeaconMarkdown(post);
    typeScriptTime += performance.now() - before;
    const rs = rust[index];
    const stats = perGenerator[name];
    totals.posts++;
    stats.posts++;
    const tsLine = ts.ambiguousIndentLine;
    const rsLine = rs.ambiguousIndentLine;
    // The first link of every post the server accepts: what its preview shows.
    if (rsLine === null && !rs.tooDeep) {
      stats.accepted++;
      if (ts.links.length > 0 || rs.links.length > 0) stats.withLinks++;
      if ((ts.links[0] ?? null) !== (rs.links[0] ?? null)) {
        stats.firstLink++;
        keep(examples.firstLink, { post, typeScript: ts.links[0] ?? null, rust: rs.links[0] ?? null });
      }
    }
    if (tsLine !== null) totals.flaggedByTypeScript++;
    if (rsLine !== null) totals.flaggedByRust++;
    if (tsLine !== null || rsLine !== null) stats.flagged++;
    if (tsLine !== null && rsLine !== null) totals.flaggedByBoth++;
    let category = null;
    if (tsLine === rsLine) category = null;
    else if (ts.tooDeep && rs.tooDeep) category = 'bothTooDeep';
    else if (rsLine !== null && tsLine === null) category = 'rustOnly';
    else if (tsLine !== null && rsLine === null) category = 'typeScriptOnly';
    else category = 'differentLine';
    if (category !== null) {
      totals[category]++;
      stats[category]++;
      keep(examples[category], { post, typeScript: tsLine, rust: rsLine });
      mismatches.push({ category, generator: name, post, typeScript: tsLine, rust: rsLine });
      return;
    }
    if (tsLine !== null) return;
    others.compared++;
    if (ts.tooDeep !== rs.tooDeep) {
      others.tooDeep++;
      keep(examples.tooDeep, { post, typeScript: ts.tooDeep, rust: rs.tooDeep });
    }
    if (ts.tooDeep || rs.tooDeep) return;
    if (ts.images.length > 0 || rs.images.length > 0) others.withImages++;
    for (const [field, a, b] of [
      ['mentions', ts.mentions, rs.mentions],
      ['hashtags', ts.hashtags, rs.hashtags],
      ['links', ts.links, rs.links],
      ['plainText', collapse(ts.plainText), collapse(rs.plainText)],
      ['images', ts.images.map((image) => image.attachmentId), rs.images.map((image) => image.attachmentId)],
    ]) {
      if (!same(a, b)) {
        others[field]++;
        keep(examples[field], { post, typeScript: a, rust: b });
      }
    }
    const alts = (images) => images.map(({ attachmentId, alt }) => [attachmentId, alt]);
    if (same(ts.images.map((image) => image.attachmentId), rs.images.map((image) => image.attachmentId)) && !same(alts(ts.images), alts(rs.images))) {
      others.imageAlts++;
      keep(examples.imageAlts, { post, typeScript: alts(ts.images), rust: alts(rs.images) });
    }
  });
}
const seconds = (performance.now() - started) / 1000;

console.log(`\n${totals.posts} posts in ${seconds.toFixed(1)} s (TypeScript extraction ${(typeScriptTime / 1000).toFixed(1)} s), seed ${options.seed}`);
console.log('\nAmbiguous indents');
console.log(`  flagged by Rust:           ${totals.flaggedByRust}`);
console.log(`  flagged by TypeScript:     ${totals.flaggedByTypeScript}`);
console.log(`  flagged by both:           ${totals.flaggedByBoth}`);
console.log(`  Rust only (target 0):      ${totals.rustOnly}`);
console.log(`  different line (target 0): ${totals.differentLine}`);
console.log(`  TypeScript only:           ${totals.typeScriptOnly}`);
console.log(`  either, too deep for both: ${totals.bothTooDeep}`);
console.log('\n  by generator:');
for (const [name, stats] of Object.entries(perGenerator)) {
  console.log(
    `    ${name.padEnd(21)} ${String(stats.posts).padStart(7)} posts, ${String(stats.flagged).padStart(6)} flagged by either, Rust only ${stats.rustOnly}, different line ${stats.differentLine}, TypeScript only ${stats.typeScriptOnly}, too deep for both ${stats.bothTooDeep}`,
  );
}
console.log('\nFirst links, for the posts the server accepts');
for (const [name, stats] of Object.entries(perGenerator)) {
  console.log(`    ${name.padEnd(21)} ${String(stats.accepted).padStart(7)} accepted, ${String(stats.withLinks).padStart(6)} with links, first link differs in ${stats.firstLink}`);
}
console.log(`\nOther fields, for the ${others.compared} posts neither flags (the README lists known differences)`);
console.log(`  tooDeep differs: ${others.tooDeep}; for posts neither finds too deep: mentions ${others.mentions}, hashtags ${others.hashtags}, links ${others.links}, plain text ${others.plainText}`);
console.log(`  image blocks (target 0): ${others.images} place different attachments, of ${others.withImages} posts where either finds one; ${others.imageAlts} more differ only in an alt text`);
for (const [category, list] of Object.entries(examples)) {
  if (list.length === 0) continue;
  console.log(`\nExamples: ${category}`);
  for (const example of list) console.log(`  ${JSON.stringify(example)}`);
}
if (options.out !== null) {
  writeFileSync(options.out, `${JSON.stringify(mismatches, null, 2)}\n`);
  console.log(`\n${mismatches.length} ambiguous-indent mismatches written to ${options.out}`);
}
process.exitCode = totals.rustOnly === 0 && totals.differentLine === 0 && others.images === 0 ? 0 : 1;
