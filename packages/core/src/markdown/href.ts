import type { MarkdownIt } from 'markdown-it';

// The href of an allowed link: markdown-it 15.3's normalizeLink, with one step added. markdown-it
// converts a non-ASCII host to punycode as written, so `https://MÜNCHEN.de/` becomes
// `https://xn--MNCHEN-psa.de/`, which URL parsers refuse: they map a host (lowercase, NFKC and a
// little more, UTS #46) before converting it. So the host is lowercased and NFKC-normalised first.
// crates/content/src/href.rs writes the same href.

type Mdurl = MarkdownIt['utils']['lib']['mdurl'];

/** The schemes whose host markdown-it converts to punycode (its RECODE_HOSTNAME_FOR). */
const RECODE_HOSTNAME_FOR = ['http:', 'https:', 'mailto:'];

/** What a host may hold once mapped: non-ASCII, and ASCII letters, digits, `.`, `_`, `+` and `-`. */
const MAPPED_HOST = /^[a-z0-9._+\-\u0080-\u{10FFFF}]*$/u;

/** Each code point lowercased on its own, so `Σ` is always `σ`, as URL parsers map it. */
function lowercaseEach(text: string): string {
  let lowered = '';
  for (const character of text) lowered += character.toLowerCase();
  return lowered;
}

/** NFKC where the runtime supports it (some Hermes builds don't); otherwise the text as it is. */
function toNfkc(text: string): string {
  try {
    return typeof text.normalize === 'function' ? text.normalize('NFKC') : text;
  } catch {
    return text;
  }
}

/** The full stops that separate labels, as punycode.js splits them. */
const LABEL_SEPARATOR = /[.\u3002\uFF0E\uFF61]/g;

/** How many full stops that separate labels `text` holds. */
function separators(text: string): number {
  return text.match(LABEL_SEPARATOR)?.length ?? 0;
}

/**
 * A host as URL parsers map it before punycode, near enough: NFKC, then each code point
 * lowercased. When NFKC would make a character a host can't hold, such as `／` or `＠` (which
 * would read as a path or a user name), or add a full stop, as `․` (U+2024) or `⒈` (U+2488) would,
 * making another host of `good.test․evil.test`, the host is only lowercased: URL parsers refuse
 * it then.
 */
export function mapHost(hostname: string): string {
  const mapped = lowercaseEach(toNfkc(hostname));
  return MAPPED_HOST.test(mapped) && separators(mapped) <= separators(hostname) ? mapped : lowercaseEach(hostname);
}

const MAX_INT = 0x7fffffff;
const BASE = 36;
const T_MIN = 1;
const T_MAX = 26;
const SKEW = 38;
const DAMP = 700;

function adapt(delta: number, points: number, first: boolean): number {
  let k = 0;
  let scaled = first ? Math.floor(delta / DAMP) : delta >> 1;
  scaled += Math.floor(scaled / points);
  for (; scaled > ((BASE - T_MIN) * T_MAX) >> 1; k += BASE) scaled = Math.floor(scaled / (BASE - T_MIN));
  return Math.floor(k + ((BASE - T_MIN + 1) * scaled) / (scaled + SKEW));
}

function digit(value: number): string {
  return String.fromCharCode(value < 26 ? value + 97 : value + 22);
}

/** The code points of a string, each unpaired surrogate as its own value. */
function codePoints(text: string): number[] {
  const points: number[] = [];
  for (const character of text) points.push(character.codePointAt(0) ?? 0);
  return points;
}

/** RFC 3492 Punycode, as punycode.js 2.3 encodes a label. Throws a RangeError on overflow. */
function encodeLabel(label: string): string {
  const input = codePoints(label);
  let output = '';
  for (const point of input) if (point < 0x80) output += String.fromCharCode(point);
  const basic = output.length;
  let handled = basic;
  if (basic > 0) output += '-';
  let n = 0x80;
  let delta = 0;
  let bias = 72;
  while (handled < input.length) {
    let m = MAX_INT;
    for (const point of input) if (point >= n && point < m) m = point;
    // As in punycode.js, the count is taken once per round, even when n occurs more than once.
    const count = handled + 1;
    if (m - n > Math.floor((MAX_INT - delta) / count)) throw new RangeError('Overflow');
    delta += (m - n) * count;
    n = m;
    for (const point of input) {
      if (point < n && ++delta > MAX_INT) throw new RangeError('Overflow');
      if (point !== n) continue;
      let q = delta;
      for (let k = BASE; ; k += BASE) {
        const t = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias;
        if (q < t) break;
        output += digit(t + ((q - t) % (BASE - t)));
        q = Math.floor((q - t) / (BASE - t));
      }
      output += digit(q);
      bias = adapt(delta, count, handled === basic);
      delta = 0;
      handled++;
    }
    delta++;
    n++;
  }
  return output;
}

/**
 * punycode.js 2.3's toASCII: the labels that hold anything but ASCII become `xn--` and their
 * Punycode. The ideographic full stops separate labels too, and in `user@host` only the host is
 * converted.
 */
export function toAscii(domain: string): string {
  const parts = domain.split('@');
  const prefix = parts.length > 1 ? `${parts[0] ?? ''}@` : '';
  const host = parts.length > 1 ? (parts[1] ?? '') : domain;
  const labels = host.replace(/[.\u3002\uFF0E\uFF61]/g, '.').split('.');
  return prefix + labels.map((label) => (/[^\0-\x7F]/.test(label) ? `xn--${encodeLabel(label)}` : label)).join('.');
}

/** The schemes of web links. */
const WEB_PROTOCOL = /^https?:$/i;

/** What an IPv6 address may hold inside its brackets. */
const IPV6 = /^[0-9a-f.]*:[0-9a-f.:]*$/i;

/**
 * Whether URL parsers, as browsers have them, read the host mdurl found in an `http:` or `https:`
 * URL, so that the link leads where it says. mdurl ends the authority at `/`, `?` or `#` and the
 * host at `%`, `;`, `|` and other characters, keeps only the start of a label that isn't up to 63
 * letters, digits, `+`, `_` and `-` and moves the rest to the path, drops a host longer than 255
 * UTF-16 units, and reads no host without `//`. markdown-it then writes `https:///evil.test/`,
 * which a browser reads as `https://evil.test/`. URL parsers also end the authority at `\`. So the
 * host must be all the authority holds, with its port, and brackets must hold an IPv6 address,
 * which mdurl writes back. A user name doesn't count either: the host is what follows its `@`
 * (`https://good.test@evil.test/`), which readers easily miss. The same as
 * `reads_the_same_host` in crates/content/src/href.rs.
 */
function readsTheSameHost(url: string, parsed: ReturnType<Mdurl['parse']>): boolean {
  const hostname = parsed.hostname ?? '';
  const rest = url.trim().slice(parsed.protocol?.length ?? 0);
  if (hostname === '' || !rest.startsWith('//')) return false;
  const after = rest.slice(2);
  const end = after.search(/[/?#]/);
  const authority = end < 0 ? after : after.slice(0, end);
  if (authority.includes('\\') || authority.includes('@')) return false;
  const host = authority;
  const bracketed = host.startsWith('[');
  if (bracketed && !IPV6.test(hostname)) return false;
  const name = bracketed ? `[${hostname}]` : hostname;
  // mdurl drops a colon with no port after it, as URL parsers do.
  return host === name || host === `${name}:${parsed.port ?? ''}`;
}

/**
 * markdown-it's normalizeLink, with the host mapped (see mapHost) before punycode: mdurl splits the
 * URL into its parts, each part is percent-encoded, and mdurl joins them again. An `http:` or
 * `https:` URL whose host URL parsers read differently (see readsTheSameHost) gives null: it
 * isn't a link.
 */
export function createHrefEncoder(mdurl: Mdurl): (url: string) => string | null {
  return (url) => {
    const parsed = mdurl.parse(url, true);
    if (WEB_PROTOCOL.test(parsed.protocol ?? '') && !readsTheSameHost(url, parsed)) return null;
    if (parsed.hostname && (!parsed.protocol || RECODE_HOSTNAME_FOR.includes(parsed.protocol))) {
      try {
        parsed.hostname = toAscii(mapHost(parsed.hostname));
      } catch {
        // punycode.js gives up on overflow, and markdown-it keeps the host then.
      }
    }
    if (parsed.auth) parsed.auth = mdurl.encode(parsed.auth);
    if (parsed.hostname) parsed.hostname = mdurl.encode(parsed.hostname);
    if (parsed.pathname) parsed.pathname = mdurl.encode(parsed.pathname);
    if (parsed.search) parsed.search = mdurl.encode(parsed.search);
    if (parsed.hash) parsed.hash = mdurl.encode(parsed.hash);
    return mdurl.format(parsed);
  };
}
