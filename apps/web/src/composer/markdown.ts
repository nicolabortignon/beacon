import {CodeNode} from '@lexical/code-core';
import {$isAutoLinkNode, $isLinkNode} from '@lexical/link';
import {
  $convertFromMarkdownString,
  $convertToMarkdownString,
  BOLD_ITALIC_STAR,
  BOLD_ITALIC_UNDERSCORE,
  BOLD_STAR,
  BOLD_UNDERSCORE,
  CODE,
  type ElementTransformer,
  INLINE_CODE,
  ITALIC_STAR,
  ITALIC_UNDERSCORE,
  LINK,
  ORDERED_LIST,
  QUOTE,
  STRIKETHROUGH,
  type TextMatchTransformer,
  type Transformer,
  UNORDERED_LIST
} from '@lexical/markdown';
import {
  $createHorizontalRuleNode,
  $isHorizontalRuleNode,
  HorizontalRuleNode
} from '@lexical/react/LexicalHorizontalRuleNode';
import {$createHeadingNode, $isHeadingNode, HeadingNode} from '@lexical/rich-text';
import {
  $findMatchingParent,
  $getRoot,
  $isParagraphNode,
  $isTextNode,
  type ElementNode,
  type LexicalNode,
  ParagraphNode
} from 'lexical';
import {normaliseHashtag, serializeMention} from '../lib/markdown';
import {$createMentionNode, $isMentionNode, MentionNode} from './MentionNode';

// The composer writes Beacon Markdown with @lexical/markdown, plus these rules:
// - mentions are MentionNodes, written as `@[Name](user:<id>)`;
// - plain text is escaped with Beacon's syntax in mind: hashtags and bare URLs are written as
//   they were typed (escaping a `_` in them would end the hashtag or break the link), and
//   everything else that Markdown would read as syntax is escaped;
// - a line of a paragraph, quote or list item that would start a block (`# `, `> `, `- `, `1. `,
//   a rule or a setext underline) is escaped, so text typed as text stays text;
// - headings go up to level 3 (Beacon renders 4–6 as 3).

const NEVER = /(?!)/;

/** A hashtag, by the plan's rule: after a boundary, `#`, a letter, then up to 49 more. */
export const HASHTAG = /(?<=^|[\s([{"'“‘«])#(\p{L}[\p{L}\p{M}\p{Nd}_]{0,49})(?![\p{L}\p{M}\p{Nd}_])/gu;

/** A bare URL, which the parser turns into a link. Written as typed. */
const BARE_URL = /https?:\/\/[^\s<]+/giu;

/** Characters plain text escapes so Markdown reads them literally. */
const SPECIAL = /[\\*_~`[\]<&]/g;

/** Escapes plain text, leaving hashtags and bare URLs as typed. */
export function escapeText(text: string): string {
  const keep: Array<[number, number]> = [];
  for (const pattern of [HASHTAG, BARE_URL]) {
    for (const match of text.matchAll(pattern)) {
      keep.push([match.index, match.index + match[0].length]);
    }
  }
  keep.sort((a, b) => a[0] - b[0]);
  let output = '';
  let position = 0;
  for (const [start, end] of keep) {
    if (start < position) continue;
    output += text.slice(position, start).replace(SPECIAL, '\\$&') + text.slice(start, end);
    position = end;
  }
  return output + text.slice(position).replace(SPECIAL, '\\$&');
}

/**
 * Escapes what would start a block at the start of each line: an ATX heading, a quote, a list
 * item, a thematic break or a setext underline. Leading spaces go (Markdown ignores them, and
 * four would start a code block).
 */
export function escapeLineStarts(markdown: string): string {
  return markdown
    .split('\n')
    .map(line => {
      const text = line.replace(/^[ \t]+/, '');
      const digits = /^(\d{1,9})[.)](?=[ \t]|$)/.exec(text)?.[1];
      if (digits) return `${digits}\\${text.slice(digits.length)}`;
      if (
        /^(?:#{1,6}(?=[ \t]|$)|>|[-+*](?=[ \t]|$)|=+[ \t]*$|(?:[-_*][ \t]*){2,}$)/.test(text)
      ) {
        return `\\${text}`;
      }
      return text;
    })
    .join('\n');
}

/** Plain text (no formatting, no special node): escaped the Beacon way. */
const PLAIN_TEXT: TextMatchTransformer = {
  dependencies: [],
  export: node =>
    $isTextNode(node) && node.getType() === 'text' && node.getFormat() === 0
      ? escapeText(node.getTextContent())
      : null,
  regExp: NEVER,
  type: 'text-match'
};

/** A mention, as `@[Name](user:<id>)`. Also read back from Markdown, and typed in full. */
const MENTION: TextMatchTransformer = {
  dependencies: [MentionNode],
  export: node =>
    $isMentionNode(node) ? serializeMention(node.getName(), node.getUserId()) : null,
  importRegExp: /@\[((?:\\.|[^\\\]\n])+)\]\(user:([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\)/i,
  regExp: /@\[((?:\\.|[^\\\]\n])+)\]\(user:([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\)$/i,
  replace: (textNode, match) => {
    const name = (match[1] ?? '').replace(/\\(.)/g, '$1');
    if (name.trim() === '' || !match[2]) return;
    textNode.replace($createMentionNode(name, match[2]));
  },
  trigger: ')',
  type: 'text-match'
};

/** A link the editor found in the text (a bare URL): written as typed, for the parser to find. */
const AUTOLINK: TextMatchTransformer = {
  dependencies: [],
  export: node => ($isAutoLinkNode(node) ? escapeText(node.getTextContent()) : null),
  regExp: NEVER,
  type: 'text-match'
};

/** Paragraphs, with their lines kept from starting blocks. */
const PARAGRAPH: ElementTransformer = {
  dependencies: [ParagraphNode],
  export: (node, exportChildren) =>
    $isParagraphNode(node) ? escapeLineStarts(exportChildren(node)) : null,
  regExp: NEVER,
  replace: () => false,
  type: 'element'
};

/** Headings 1–3, on one line, with a trailing `#` kept as text. */
const HEADING: ElementTransformer = {
  dependencies: [HeadingNode],
  export: (node, exportChildren) => {
    if (!$isHeadingNode(node)) return null;
    const level = Math.min(3, Number(node.getTag().slice(1)));
    const text = exportChildren(node)
      .replace(/\n/g, ' ')
      .trim()
      // A run of `#` at the end (after a space, or alone) would close the heading.
      .replace(/(^|[ \t])(#+)$/, '$1\\$2');
    return `${'#'.repeat(level)} ${text}`;
  },
  regExp: /^(#{1,3})\s/,
  replace: (parentNode, children, match, isImport) => {
    const heading = $createHeadingNode(`h${match[1]?.length ?? 1}` as 'h1' | 'h2' | 'h3');
    heading.append(...children);
    parentNode.replace(heading);
    if (!isImport) heading.select(0, 0);
  },
  type: 'element'
};

/** A divider: `---`, typed or read back. */
const DIVIDER: ElementTransformer = {
  dependencies: [HorizontalRuleNode],
  export: node => ($isHorizontalRuleNode(node) ? '---' : null),
  regExp: /^(?:---|\*\*\*|___)\s?$/,
  replace: (parentNode, _children, _match, isImport) => {
    const divider = $createHorizontalRuleNode();
    if (isImport || parentNode.getNextSibling() !== null) parentNode.replace(divider);
    else parentNode.insertBefore(divider);
    divider.selectNext();
  },
  type: 'element'
};

/** Wraps a block transformer so each line of its content is kept from starting a block. */
function escapingLineStarts(transformer: ElementTransformer): ElementTransformer {
  return {
    ...transformer,
    export: (node, exportChildren, selection, traverseBlocks) =>
      transformer.export(
        node,
        (element: ElementNode) => escapeLineStarts(exportChildren(element)),
        selection,
        traverseBlocks
      )
  };
}

/**
 * Everything the composer reads and writes. Order matters: for each format, export uses the first
 * transformer listed (so bold is `**` and italic `*`); the underscore forms are for typing.
 */
export const BEACON_TRANSFORMERS: Transformer[] = [
  HEADING,
  DIVIDER,
  escapingLineStarts(QUOTE),
  escapingLineStarts(UNORDERED_LIST),
  escapingLineStarts(ORDERED_LIST),
  PARAGRAPH,
  CODE,
  INLINE_CODE,
  BOLD_ITALIC_STAR,
  BOLD_ITALIC_UNDERSCORE,
  BOLD_STAR,
  BOLD_UNDERSCORE,
  ITALIC_STAR,
  ITALIC_UNDERSCORE,
  STRIKETHROUGH,
  MENTION,
  LINK,
  AUTOLINK,
  PLAIN_TEXT
];

/** Line endings and control characters the server would refuse (tab and newline are fine). */
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

/** The editor's content as Beacon Markdown, ready to send: trimmed, without control characters. */
export function $exportBody(): string {
  return $convertToMarkdownString(BEACON_TRANSFORMERS)
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL_CHARACTERS, '')
    .trim();
}

/**
 * Loads a post's Markdown into the editor, for editing.
 *
 * TEMPORARY: until feature/content lands this uses @lexical/markdown's line-by-line reader.
 * Once `parseBeaconMarkdown` is in @beacon/core, switch to `$importBeaconAst` (importAst.ts),
 * which builds the editor content from the parser's AST and so reads exactly what readers see.
 */
export function $importBody(body: string): void {
  $convertFromMarkdownString(body, BEACON_TRANSFORMERS);
}

/** What the server limits: distinct people mentioned and distinct hashtags. */
export function $countMentionsAndHashtags(): {mentions: number; hashtags: number} {
  const mentions = new Set<string>();
  const hashtags = new Set<string>();
  const visit = (node: LexicalNode) => {
    if ($isMentionNode(node)) {
      mentions.add(node.getUserId());
    } else if ($isTextNode(node)) {
      const inCodeOrLink =
        node.hasFormat('code') ||
        $findMatchingParent(node, parent => parent instanceof CodeNode || $isLinkNode(parent));
      if (!inCodeOrLink && node.getType() === 'text') {
        for (const match of node.getTextContent().matchAll(HASHTAG)) {
          hashtags.add(normaliseHashtag(match[1] ?? ''));
        }
      }
    }
    if ('getChildren' in node && typeof node.getChildren === 'function') {
      for (const child of (node as ElementNode).getChildren()) visit(child);
    }
  };
  visit($getRoot());
  return {mentions: mentions.size, hashtags: hashtags.size};
}
