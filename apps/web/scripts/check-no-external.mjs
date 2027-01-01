// Fails the build if dist/ could make the app reach a third party at runtime:
// - any mention of Typekit, Adobe's font CDN (S2's font loader is stubbed out; this proves the
//   stub still applies after dependency upgrades). "adobe-clean" is allowed: it remains in S2's
//   fallback font stacks but loads nothing;
// - any absolute http(s) URL in a text file (HTML, JS, CSS...) that isn't one of the few
//   identifiers below, which appear in the bundle but are never requested. Binary files are
//   skipped: font metadata, for instance, can hold licence URLs;
// - any HTML page that doesn't turn off DNS prefetching: posts link anywhere, and browsers would
//   otherwise look up the hosts of the links on screen before anyone follows them.
//
// Usage: node scripts/check-no-external.mjs [dir]   (default: dist next to this script)
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const TYPEKIT = /typekit/i;
const ABSOLUTE_URL = /https?:\/\/[^\s"'`()<>\\]+/g;
const TEXT_FILE = /\.(html|js|mjs|css|json|svg|txt|webmanifest)$/i;
const DNS_PREFETCH_OFF = /<meta\s+http-equiv=["']x-dns-prefetch-control["']\s+content=["']off["']/i;

const ALLOWED_URLS = [
  // XML namespace identifiers (SVG, XLink, MathML, XML), used by React DOM and S2's icons.
  /^https?:\/\/www\.w3\.org\//,
  // The page React's production error messages point to; shown as text, not fetched.
  /^https:\/\/react\.dev\/errors\//,
  // TanStack Router's fallback origin for parsing URLs when the page has none.
  /^http:\/\/localhost$/,
  // The page Lexical's production error messages point to; shown as text, not fetched.
  /^https:\/\/lexical\.dev\/docs\/error$/,
  // The links in CHANGELOG.md's introduction. The What's new page builds the whole file in as text
  // but shows only its releases, so these are never shown, let alone fetched.
  /^https:\/\/keepachangelog\.com\/en\/1\.1\.0\/$/,
  /^https:\/\/semver\.org\/$/,
  // A scheme followed by nothing but one template placeholder names no host: code that adds a
  // scheme to an address it was given (Lexical's link helpers; markdown-it's and linkify-it's
  // normalisers, in @beacon/core's parser). A placeholder with a host or path around it is still
  // reported.
  /^https?:\/\/\$\{[\w$.]+\}$/
];

/**
 * @param {string} dir
 * @returns {string[]} absolute paths of every file under `dir`
 */
function listFiles(dir) {
  return readdirSync(dir, {recursive: true, withFileTypes: true})
    .filter(entry => entry.isFile())
    .map(entry => path.join(entry.parentPath, entry.name));
}

/**
 * Lists the files under `dir` (relative paths) whose contents mention Typekit.
 *
 * @param {string} dir
 * @returns {string[]}
 */
export function findTypekitReferences(dir) {
  return listFiles(dir)
    .filter(file => TYPEKIT.test(readFileSync(file, 'latin1')))
    .map(file => path.relative(dir, file));
}

/**
 * The absolute http(s) URLs in `text` that aren't on the allowlist, each listed once.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function externalUrlsIn(text) {
  return [...new Set(text.match(ABSOLUTE_URL) ?? [])].filter(
    url => !ALLOWED_URLS.some(allowed => allowed.test(url))
  );
}

/**
 * Lists the absolute http(s) URLs in text files under `dir` that aren't on the allowlist.
 *
 * @param {string} dir
 * @returns {{file: string, url: string}[]}
 */
export function findExternalUrls(dir) {
  return listFiles(dir)
    .filter(file => TEXT_FILE.test(file))
    .flatMap(file =>
      externalUrlsIn(readFileSync(file, 'utf8')).map(url => ({file: path.relative(dir, file), url}))
    );
}

/**
 * Lists the HTML pages under `dir` (relative paths) that don't turn off DNS prefetching.
 *
 * @param {string} dir
 * @returns {string[]}
 */
export function findDnsPrefetchingPages(dir) {
  return listFiles(dir)
    .filter(file => /\.html$/i.test(file) && !DNS_PREFETCH_OFF.test(readFileSync(file, 'utf8')))
    .map(file => path.relative(dir, file));
}

function main() {
  const dir = path.resolve(
    process.argv[2] ?? fileURLToPath(new URL('../dist', import.meta.url))
  );
  if (!existsSync(dir)) {
    console.error(`check-no-external: ${dir} doesn't exist. Run the build first.`);
    process.exit(1);
  }
  const typekit = findTypekitReferences(dir);
  const urls = findExternalUrls(dir);
  const prefetching = findDnsPrefetchingPages(dir);
  if (typekit.length > 0) {
    console.error(
      'check-no-external: the build references Typekit, a third-party font CDN, in:\n' +
        typekit.map(file => `  - ${file}\n`).join('') +
        'Check that plugins/stub-s2-fonts.ts still matches the installed @react-spectrum/s2.'
    );
  }
  if (urls.length > 0) {
    console.error(
      'check-no-external: the build contains absolute URLs to other hosts:\n' +
        urls.map(({file, url}) => `  - ${url} (in ${file})\n`).join('') +
        'Beacon makes no third-party calls at runtime. Remove the dependency on that host, or, if\n' +
        'the URL is never requested (a namespace or similar identifier), add it to ALLOWED_URLS\n' +
        'in scripts/check-no-external.mjs.'
    );
  }
  if (prefetching.length > 0) {
    console.error(
      'check-no-external: these pages let the browser look up linked hosts ahead of time:\n' +
        prefetching.map(file => `  - ${file}\n`).join('') +
        'Add <meta http-equiv="x-dns-prefetch-control" content="off"> to their <head>.'
    );
  }
  if (typekit.length > 0 || urls.length > 0 || prefetching.length > 0) process.exit(1);
  console.log(
    `check-no-external: no Typekit references or external URLs in ${path.relative(process.cwd(), dir) || '.'}`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
