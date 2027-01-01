// What the post body renderer (components/BeaconMarkdown.tsx) draws, without React Native: link
// safety, inline runs, heading styles, list markers and how deep blocks indent.
// Pure, so it can be unit-tested in Node.

import type { TypeStyleName } from '@beacon/tokens';
import type { Inline } from '@beacon/core';

// Links

const SAFE_SCHEMES: ReadonlySet<string> = new Set(['http', 'https', 'mailto']);
/** A URI scheme and its colon (RFC 3986 §3.1). */
const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
/**
 * Whitespace, control characters, and invisible format characters such as zero-width spaces and
 * bidirectional controls. Browsers drop some of these from URLs (so `java\nscript:` still runs),
 * and others disguise where a link goes.
 */
const UNSAFE_CHARACTER = /[\s\p{Cc}\p{Cf}]/u;

/**
 * The URL to open for a link, or null unless it's an absolute `http:`, `https:` or `mailto:` URL
 * with no whitespace or control characters. The parser already drops other links; this checks again
 * because the result goes straight to `Linking.openURL`. The scheme comes back in lower case.
 */
export function safeLinkHref(href: string): string | null {
  if (UNSAFE_CHARACTER.test(href)) return null;
  const scheme = SCHEME.exec(href)?.[1]?.toLowerCase();
  if (scheme === undefined || !SAFE_SCHEMES.has(scheme)) return null;
  return scheme + href.slice(scheme.length);
}

// Inline runs

export interface TextMarks {
  readonly strong: boolean;
  readonly em: boolean;
  readonly del: boolean;
  /** Inline code. */
  readonly code: boolean;
}

/** Text in one style. */
export interface TextRun extends TextMarks {
  readonly kind: 'text';
  readonly text: string;
}

/** A link to a safe destination. */
export interface LinkRun {
  readonly kind: 'link';
  /** Checked by `safeLinkHref`. */
  readonly href: string;
  /** The visible text, for screen readers. */
  readonly label: string;
  /** True when the link had no visible text, so it shows (and is named by) its destination. */
  readonly showsDestination: boolean;
  readonly children: readonly TextRun[];
}

export interface MentionRun extends TextMarks {
  readonly kind: 'mention';
  readonly userId: string;
  readonly name: string;
  /** What's shown: `@` and the name. */
  readonly text: string;
}

export interface HashtagRun extends TextMarks {
  readonly kind: 'hashtag';
  /** The normalised tag, which identifies the hashtag feed. */
  readonly tag: string;
  /** What's shown: `#` and the tag as written. */
  readonly text: string;
}

export type InlineRun = TextRun | LinkRun | MentionRun | HashtagRun;

const NO_MARKS: TextMarks = { strong: false, em: false, del: false, code: false };

/**
 * Flattens a paragraph's or heading's inlines into runs, so it renders as one `Text` with a nested
 * `Text` per run (and per styled run inside a link). Neighbouring text with the same marks is one
 * run; a line break is a newline. A link with an unsafe destination is just its text, and so is
 * anything inside a link, since an action can't hold another action.
 */
export function flattenInlines(inlines: readonly Inline[]): InlineRun[] {
  const runs: InlineRun[] = [];
  flatten(inlines, NO_MARKS, true, runs);
  return runs;
}

/** Appends `inlines` to `runs`. With `actions` off, links, mentions and hashtags become text. */
function flatten(inlines: readonly Inline[], marks: TextMarks, actions: boolean, runs: InlineRun[]): void {
  for (const node of inlines) {
    switch (node.type) {
      case 'text':
        appendText(runs, node.text, marks);
        break;
      case 'break':
        appendText(runs, '\n', marks);
        break;
      case 'code':
        appendText(runs, node.text, { ...marks, code: true });
        break;
      case 'strong':
      case 'em':
      case 'del':
        flatten(node.children, { ...marks, [node.type]: true }, actions, runs);
        break;
      case 'link': {
        const href = actions ? safeLinkHref(node.href) : null;
        if (href === null) flatten(node.children, marks, false, runs);
        else runs.push(linkRun(href, node.children, marks));
        break;
      }
      case 'mention': {
        const text = `@${node.name}`;
        if (actions) runs.push({ kind: 'mention', userId: node.userId, name: node.name, text, ...marks });
        else appendText(runs, text, marks);
        break;
      }
      case 'hashtag': {
        const text = `#${node.text}`;
        if (actions) runs.push({ kind: 'hashtag', tag: node.tag, text, ...marks });
        else appendText(runs, text, marks);
        break;
      }
    }
  }
}

function linkRun(href: string, inlines: readonly Inline[], marks: TextMarks): LinkRun {
  const children: TextRun[] = [];
  flatten(inlines, marks, false, children);
  const label = children.map((child) => child.text).join('');
  if (label.trim() === '') {
    // A link without visible text would be invisible and unnamed: show where it goes instead.
    return { kind: 'link', href, label: href, showsDestination: true, children: [{ kind: 'text', text: href, ...marks }] };
  }
  return { kind: 'link', href, label, showsDestination: false, children };
}

/** Adds text, joining it to the last run when that's text with the same marks. */
function appendText(runs: InlineRun[], text: string, marks: TextMarks): void {
  if (text === '') return;
  const last: InlineRun | undefined = runs[runs.length - 1];
  if (last?.kind === 'text' && sameMarks(last, marks)) {
    runs[runs.length - 1] = { ...last, text: last.text + text };
  } else {
    runs.push({ kind: 'text', text, ...marks });
  }
}

function sameMarks(a: TextMarks, b: TextMarks): boolean {
  return a.strong === b.strong && a.em === b.em && a.del === b.del && a.code === b.code;
}

// Blocks

/**
 * The type ramp style for a heading level: all Switzer and above the 17px body text, so a post's
 * headings stay modest next to the card's own title.
 */
export function headingVariant(level: 1 | 2 | 3): TypeStyleName {
  switch (level) {
    case 1:
      return 'headingSm'; // 24px ExtraBold
    case 2:
      return 'headingXs'; // 22px ExtraBold
    default:
      return 'title'; // 19px Bold; the contract renders levels 4–6 as 3
  }
}

/** A list item's marker: a bullet, or its number counting from the list's start (1 by default). */
export function listMarker(ordered: boolean, start: number | null, index: number): string {
  return ordered ? `${(start ?? 1) + index}.` : '•';
}

/** A code block's text as shown: without the final newline, which would show as an empty last line. */
export function codeBlockText(text: string): string {
  return text.replace(/\n$/, '');
}

/** Quotes and lists nested deeper than this still render, flush with their parent. */
const MAX_INDENTED_DEPTH = 4;

/**
 * Whether a quote or list inside `depth` other quotes and lists is drawn indented. Deeper ones
 * aren't indented further, so text never gets squashed into a narrow column.
 */
export function isIndented(depth: number): boolean {
  return depth < MAX_INDENTED_DEPTH;
}
