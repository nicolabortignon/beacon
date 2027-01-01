import MarkdownIt from 'markdown-it';
import type { MarkdownIt as MarkdownItInstance, Token } from 'markdown-it';
import type { Block, Inline } from './ast';
import { splitHashtags } from './hashtags';
import { createHrefEncoder } from './href';
import { ambiguousIndentLine } from './indent';
import { classifyDestination } from './links';
import { normaliseBlockTabs, trimWhiteSpace } from './text';

interface Parser {
  md: MarkdownItInstance;
  /** markdown-it's normalizeLink, host mapping added (see href.ts): percent-encoding and punycode. */
  encodeHref: (url: string) => string | null;
}

let parser: Parser | undefined;

// Created on first use: building linkify-it's regular expressions costs a few milliseconds, which
// an app shouldn't pay at startup.
function getParser(): Parser {
  if (parser !== undefined) return parser;
  const md = new MarkdownIt('commonmark', { html: false, linkify: true });
  const encodeHref = createHrefEncoder(md.utils.lib.mdurl);
  // Raw HTML is text. text_join would merge escapes and character references into the text
  // around them; they're kept apart so an escaped `#` or `@` stays literal.
  md.disable(['html_block', 'html_inline', 'text_join']);
  // Link definitions keep their tokens, which nothing renders: ambiguousIndentLine needs to know
  // where each one ends.
  md.disable('strip_references');
  // `linkify` names both the inline rule (bare URLs found while parsing, before emphasis) and the
  // core rule (URLs left in text afterwards).
  md.enable(['strikethrough', 'linkify']);
  md.linkify.set({ fuzzyLink: false, fuzzyEmail: false, fuzzyIP: false });
  md.linkify.add('ftp:', null).add('//', null).add('mailto:', null);
  endUrlsAtDirectionMarks(md.linkify);
  // By default markdown-it drops links it considers unsafe (javascript:, data: and so on) and
  // leaves their source as text. Every link is kept here, with its destination as CommonMark
  // decoded it, and the schemes are checked when the tree is built: a disallowed link renders as
  // its text, not as `[text](javascript:…)`.
  md.validateLink = () => true;
  md.normalizeLink = (url) => url;
  // Autolinks and bare URLs show the URL exactly as written.
  md.normalizeLinkText = (text) => text;
  parser = { md, encodeHref };
  return parser;
}

/** The left-to-right, right-to-left and Arabic letter marks. */
const DIRECTION_MARK = /[\u200e\u200f\u061c]/g;

/**
 * Makes both linkify rules end a bare URL before a direction mark, as if the text ended there.
 * Right-to-left text often puts one right after a URL, and linkify-it would take it into the host
 * or path, which breaks the link. crates/content/src/linkify.rs ends URLs at the same marks.
 */
function endUrlsAtDirectionMarks(linkify: MarkdownItInstance['linkify']): void {
  const matchAtStart = linkify.matchAtStart.bind(linkify);
  const test = linkify.test.bind(linkify);
  const match = linkify.match.bind(linkify);
  /** The runs of `text` between direction marks, and where each starts. */
  const runs = (text: string): Array<{ start: number; text: string }> => {
    const found: Array<{ start: number; text: string }> = [];
    let start = 0;
    for (const mark of text.matchAll(DIRECTION_MARK)) {
      found.push({ start, text: text.slice(start, mark.index) });
      start = mark.index + mark[0].length;
    }
    found.push({ start, text: text.slice(start) });
    return found;
  };
  // markdown-it's inline rule calls this at every `://`, with the rest of the paragraph: only the
  // link found is searched for a mark, so a long paragraph isn't read again at each one.
  linkify.matchAtStart = (text) => {
    const link = matchAtStart(text);
    const mark = link === null ? -1 : text.slice(0, link.lastIndex).search(DIRECTION_MARK);
    return mark < 0 ? link : matchAtStart(text.slice(0, mark));
  };
  linkify.test = (text) => (text.search(DIRECTION_MARK) < 0 ? test(text) : runs(text).some((run) => test(run.text)));
  linkify.match = (text) => {
    if (text.search(DIRECTION_MARK) < 0) return match(text);
    const found = runs(text).flatMap((run) =>
      (match(run.text) ?? []).map((link) =>
        Object.assign(Object.create(Object.getPrototypeOf(link) as object) as typeof link, link, {
          index: link.index + run.start,
          lastIndex: link.lastIndex + run.start,
        }),
      ),
    );
    return found.length > 0 ? found : null;
  };
}

/** A parsed post: its blocks, and the first line markdown-it may read differently from the server. */
export interface ParsedPost {
  blocks: Block[];
  /** See BeaconMarkdownExtract.ambiguousIndentLine. */
  ambiguousIndentLine: number | null;
}

/**
 * Parses Beacon Markdown into its syntax tree. Never throws: input that the parser can't handle
 * comes back as one paragraph of plain text. Tabs next to `>` in block prefixes are expanded first
 * (see normaliseBlockTabs).
 */
export function parseBeaconMarkdown(source: string): Block[] {
  return parsePost(source).blocks;
}

/** parseBeaconMarkdown, with the line extractBeaconMarkdown reports as ambiguousIndentLine. */
export function parsePost(source: string): ParsedPost {
  if (typeof source !== 'string') return { blocks: [], ambiguousIndentLine: null };
  const normalised = normaliseBlockTabs(source);
  try {
    return parseNormalised(normalised);
  } catch {
    const text = trimWhiteSpace(normalised);
    const blocks: Block[] = text === '' ? [] : [{ type: 'paragraph', children: [{ type: 'text', text }] }];
    return { blocks, ambiguousIndentLine: null };
  }
}

/** The parser without the safety net, so tests can see any exception. Not exported publicly. */
export function parseWithoutFallback(source: string): Block[] {
  return parseNormalised(normaliseBlockTabs(source)).blocks;
}

function parseNormalised(source: string): ParsedPost {
  const { md, encodeHref } = getParser();
  const tokens = md.parse(source, {});
  return { blocks: convertBlocks(tokens, md, encodeHref), ambiguousIndentLine: ambiguousIndentLine(tokens, source) };
}

type BlockFrame =
  | { kind: 'container'; blocks: Block[]; close: (blocks: Block[]) => Block | null }
  | { kind: 'list'; ordered: boolean; start: number | null; items: Block[][] };

function convertBlocks(tokens: Token[], md: MarkdownItInstance, encodeHref: (url: string) => string | null): Block[] {
  const root: Block[] = [];
  const stack: BlockFrame[] = [];
  const add = (block: Block) => {
    const top = stack[stack.length - 1];
    if (top === undefined) root.push(block);
    else if (top.kind === 'container') top.blocks.push(block);
  };
  let pending: { type: 'paragraph' } | { type: 'heading'; level: 1 | 2 | 3 } | null = null;

  for (const token of tokens) {
    switch (token.type) {
      case 'paragraph_open':
        pending = { type: 'paragraph' };
        break;
      case 'heading_open': {
        const level = Number(token.tag.slice(1));
        pending = { type: 'heading', level: level <= 1 ? 1 : level === 2 ? 2 : 3 };
        break;
      }
      case 'inline': {
        const children = convertInline(token.children ?? [], encodeHref);
        if (pending?.type === 'heading') add({ type: 'heading', level: pending.level, children });
        else add({ type: 'paragraph', children });
        pending = null;
        break;
      }
      case 'blockquote_open':
        stack.push({ kind: 'container', blocks: [], close: (children) => ({ type: 'quote', children }) });
        break;
      case 'list_item_open':
        stack.push({
          kind: 'container',
          blocks: [],
          close: (blocks) => {
            const list = stack[stack.length - 1];
            if (list?.kind === 'list') list.items.push(blocks);
            return null;
          },
        });
        break;
      case 'bullet_list_open':
        stack.push({ kind: 'list', ordered: false, start: null, items: [] });
        break;
      case 'ordered_list_open': {
        const start = Number(token.attrGet('start') ?? 1);
        stack.push({ kind: 'list', ordered: true, start: Number.isFinite(start) ? start : 1, items: [] });
        break;
      }
      case 'blockquote_close':
      case 'list_item_close':
      case 'bullet_list_close':
      case 'ordered_list_close': {
        const frame = stack.pop();
        if (frame === undefined) break;
        if (frame.kind === 'list') add({ type: 'list', ordered: frame.ordered, start: frame.start, items: frame.items });
        else {
          const block = frame.close(frame.blocks);
          if (block !== null) add(block);
        }
        break;
      }
      case 'code_block':
        add({ type: 'code', lang: null, text: withoutFinalNewline(token.content) });
        break;
      case 'fence': {
        const lang = md.utils.unescapeAll(token.info).trim().split(/\s+/)[0] ?? '';
        add({ type: 'code', lang: lang === '' ? null : lang, text: withoutFinalNewline(token.content) });
        break;
      }
      case 'hr':
        add({ type: 'divider' });
        break;
      default:
        break;
    }
  }
  return root;
}

function withoutFinalNewline(text: string): string {
  return text.endsWith('\n') ? text.slice(0, -1) : text;
}

/**
 * The `href` of an allowed destination: its scheme in lowercase, so renderers can compare it
 * exactly, then percent-encoding and punycode (see href.ts). Allowed destinations start with
 * `http:`, `https:` or `mailto:`, so the first colon ends the scheme. Null for a web URL whose
 * host URL parsers read differently: the link renders as its text.
 */
function linkHref(destination: string, encodeHref: (url: string) => string | null): string | null {
  const colon = destination.indexOf(':');
  return encodeHref(destination.slice(0, colon).toLowerCase() + destination.slice(colon));
}

/** A text node while the tree is built: `literal` holds the indices of escaped characters. */
interface RawText {
  type: 'text';
  text: string;
  literal: number[];
}

type RawInline =
  | RawText
  | { type: 'strong' | 'em' | 'del'; children: RawInline[] }
  | { type: 'code'; text: string }
  | { type: 'link'; href: string; children: RawInline[] }
  | { type: 'mention'; userId: string; name: string }
  | { type: 'break' };

/**
 * Formatting nested deeper than this adds no structure: its content joins the level above. It keeps
 * the tree, and the recursive walks over it, shallow. markdown-it has no such limit for emphasis
 * and strikethrough; the Rust extractor applies the same one.
 */
const MAX_GROUP_DEPTH = 64;

type InlineFrame =
  | { kind: 'root' | 'strong' | 'em' | 'del'; children: RawInline[] }
  | { kind: 'link'; href: string; children: RawInline[] }
  | { kind: 'mention'; userId: string; children: RawInline[] }
  /** A link with a disallowed destination: its content takes its place. */
  | { kind: 'unwrap'; children: RawInline[] };

/** Appends a node, merging adjacent text nodes and dropping empty ones. */
function append(children: RawInline[], node: RawInline): void {
  if (node.type !== 'text') {
    children.push(node);
    return;
  }
  if (node.text === '') return;
  const last = children[children.length - 1];
  if (last?.type === 'text') {
    const offset = last.text.length;
    last.text += node.text;
    for (const index of node.literal) last.literal.push(index + offset);
  } else {
    children.push({ type: 'text', text: node.text, literal: [...node.literal] });
  }
}

function literalText(text: string): RawText {
  const literal: number[] = [];
  for (let i = 0; i < text.length; i++) literal.push(i);
  return { type: 'text', text, literal };
}

/** Plain text of an image description: formatting is dropped and line breaks become spaces. */
function altText(tokens: Token[], into: RawInline[]): void {
  for (const token of tokens) {
    if (token.type === 'text' || token.type === 'code_inline') append(into, { type: 'text', text: token.content, literal: [] });
    else if (token.type === 'text_special') append(into, literalText(token.content));
    else if (token.type === 'softbreak' || token.type === 'hardbreak') append(into, { type: 'text', text: ' ', literal: [] });
    else if (token.type === 'image') altText(token.children ?? [], into);
  }
}

/** Plain text of a mention's name: formatting is dropped and line breaks become spaces. */
function plainName(nodes: RawInline[]): string {
  let name = '';
  for (const node of nodes) {
    if (node.type === 'text' || node.type === 'code') name += node.text;
    else if (node.type === 'break') name += ' ';
    else if (node.type === 'mention') name += `@${node.name}`;
    else name += plainName(node.children);
  }
  return name;
}

function convertInline(tokens: Token[], encodeHref: (url: string) => string | null): Inline[] {
  const root: InlineFrame = { kind: 'root', children: [] };
  const stack: InlineFrame[] = [root];
  const top = () => stack[stack.length - 1] ?? root;
  const insideLink = () => stack.some((frame) => frame.kind === 'link' || frame.kind === 'mention');
  // Strong, emphasis and strikethrough frames on the stack, and their opening tokens ignored past
  // MAX_GROUP_DEPTH. Tokens nest properly, so the next closing tokens belong to ignored ones first.
  let groups = 0;
  let ignored = 0;

  const openGroup = (kind: 'strong' | 'em' | 'del') => {
    if (groups >= MAX_GROUP_DEPTH) {
      ignored++;
    } else {
      groups++;
      stack.push({ kind, children: [] });
    }
  };

  const closeGroup = () => {
    if (ignored > 0) {
      ignored--;
      return;
    }
    const kind = top().kind;
    if (kind === 'strong' || kind === 'em' || kind === 'del') close();
  };

  const closeLink = () => {
    const kind = top().kind;
    if (kind === 'link' || kind === 'mention' || kind === 'unwrap') close();
  };

  const close = () => {
    const frame = stack.length > 1 ? stack.pop() : undefined;
    if (frame === undefined) return;
    const parent = top().children;
    switch (frame.kind) {
      case 'strong':
      case 'em':
      case 'del':
        groups--;
        parent.push({ type: frame.kind, children: frame.children });
        break;
      case 'link':
        parent.push({ type: 'link', href: frame.href, children: frame.children });
        break;
      case 'mention': {
        const name = trimWhiteSpace(plainName(frame.children));
        if (name === '') {
          // Not a mention, and `user:` isn't an allowed scheme: the link renders as its text.
          for (const child of frame.children) append(parent, child);
          break;
        }
        // One unescaped `@` right before the link belongs to the mention.
        const last = parent[parent.length - 1];
        if (last?.type === 'text' && last.text.endsWith('@') && !last.literal.includes(last.text.length - 1)) {
          last.text = last.text.slice(0, -1);
          if (last.text === '') parent.pop();
        }
        parent.push({ type: 'mention', userId: frame.userId, name });
        break;
      }
      default:
        for (const child of frame.children) append(parent, child);
    }
  };

  for (const token of tokens) {
    switch (token.type) {
      case 'text':
        append(top().children, { type: 'text', text: token.content, literal: [] });
        break;
      case 'text_special':
        append(top().children, literalText(token.content));
        break;
      case 'softbreak':
      case 'hardbreak':
        top().children.push({ type: 'break' });
        break;
      case 'code_inline':
        top().children.push({ type: 'code', text: token.content });
        break;
      case 'strong_open':
        openGroup('strong');
        break;
      case 'em_open':
        openGroup('em');
        break;
      case 's_open':
        openGroup('del');
        break;
      case 'link_open': {
        const href = String(token.attrGet('href') ?? '');
        const destination = insideLink() ? ({ kind: 'text' } as const) : classifyDestination(href);
        const encoded = destination.kind === 'link' ? linkHref(href, encodeHref) : null;
        if (destination.kind === 'mention') stack.push({ kind: 'mention', userId: destination.userId, children: [] });
        else if (encoded !== null) stack.push({ kind: 'link', href: encoded, children: [] });
        else stack.push({ kind: 'unwrap', children: [] });
        break;
      }
      case 'strong_close':
      case 'em_close':
      case 's_close':
        closeGroup();
        break;
      case 'link_close':
        closeLink();
        break;
      case 'image': {
        const alt: RawInline[] = [];
        altText(token.children ?? [], alt);
        const src = String(token.attrGet('src') ?? '');
        const encoded = !insideLink() && classifyDestination(src).kind === 'link' ? linkHref(src, encodeHref) : null;
        if (encoded !== null) {
          top().children.push({ type: 'link', href: encoded, children: alt });
        } else {
          for (const node of alt) append(top().children, node);
        }
        break;
      }
      default:
        if (token.content !== '') append(top().children, { type: 'text', text: token.content, literal: [] });
    }
  }
  while (stack.length > 1) close();
  return finishInline(root.children, true);
}

/** Turns built nodes into the public tree, finding hashtags in text outside links and mentions. */
function finishInline(nodes: RawInline[], hashtags: boolean): Inline[] {
  const out: Inline[] = [];
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        // A loop rather than push(...pieces), which puts every piece on the stack: a long text can
        // hold thousands.
        if (hashtags) for (const piece of splitHashtags(node.text, new Set(node.literal))) out.push(piece);
        else out.push({ type: 'text', text: node.text });
        break;
      case 'strong':
      case 'em':
      case 'del':
        out.push({ type: node.type, children: finishInline(node.children, hashtags) });
        break;
      case 'link':
        out.push({ type: 'link', href: node.href, children: finishInline(node.children, false) });
        break;
      default:
        out.push(node);
    }
  }
  return out;
}
