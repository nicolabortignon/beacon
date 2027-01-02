import {
  activeTokenAt,
  normaliseHashtag,
  parseBeaconMarkdown,
  serializeImage,
  serializeMention
} from '@beacon/core';
import {CodeNode} from '@lexical/code-core';
import {$isAutoLinkNode, $isLinkNode, type AutoLinkNode} from '@lexical/link';
import {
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
import {$isImageNode, type ImageRef} from './images/ImageNode';
import {$isLiteralHashNode, LiteralHashNode} from './LiteralHashNode';
import {$createMentionNode, $isMentionNode, MentionNode} from './MentionNode';

// The composer writes Beacon Markdown with @lexical/markdown, plus these rules:
// - mentions are MentionNodes, written as `@[Name](user:<id>)`;
// - text is escaped with Beacon's syntax in mind: hashtags and bare URLs are written as they were
//   typed, formatted or not (escaping a `_` in them would end the hashtag or break the link), and
//   everything else that Markdown would read as syntax is escaped;
// - a `#` that was escaped in the post being edited stays escaped (LiteralHashNode);
// - a line of a paragraph, quote or list item that would start a block (`# `, `> `, `- `, `1. `,
//   a rule or a setext underline) is escaped, so text typed as text stays text;
// - headings go up to level 3 (Beacon renders 4–6 as 3);
// - an image placed in the text is an image block, `![alt](attachment:<id>)`, on its own.

const NEVER = /(?!)/;

/** A hashtag in a run of text: where its `#` is, and the tag as written after it. */
export interface HashtagMatch {
  index: number;
  text: string;
}

/** `text` without the zero-width (non-)joiners at its end, which a tag never ends with. */
function withoutTrailingJoiners(text: string): string {
  let end = text.length;
  while (end > 0 && (text.charCodeAt(end - 1) === 0x200c || text.charCodeAt(end - 1) === 0x200d)) {
    end--;
  }
  return text.slice(0, end);
}

/**
 * The hashtags the parser finds in `text` when it's one text node, by @beacon/core's rules:
 * `activeTokenAt` knows where a hashtag may start and how far its characters run, and
 * `normaliseHashtag` whether they make one.
 */
export function hashtagsIn(text: string): HashtagMatch[] {
  const found: HashtagMatch[] = [];
  let from = 0;
  for (;;) {
    const hash = text.indexOf('#', from);
    if (hash === -1) return found;
    from = hash + 1;
    const token = activeTokenAt(text, hash + 1);
    if (token?.kind !== 'hashtag' || token.start !== hash) continue;
    const tag = withoutTrailingJoiners(text.slice(hash + 1, token.end));
    if (normaliseHashtag(tag) !== null) found.push({index: hash, text: tag});
    from = hash + 1 + tag.length;
  }
}

/** A bare URL, which the parser turns into a link. Written as typed. */
const BARE_URL = /https?:\/\/[^\s<]+/giu;

/** Characters plain text escapes so Markdown reads them literally. */
const SPECIAL = /[\\*_~`[\]<&]/g;

/** Applies `outside` and `inside` to the parts of `text` outside and inside hashtags and URLs. */
function mapAroundKept(
  text: string,
  outside: (part: string) => string,
  inside: (part: string) => string
): string {
  const keep: Array<[number, number]> = hashtagsIn(text).map(hashtag => [
    hashtag.index,
    hashtag.index + 1 + hashtag.text.length
  ]);
  for (const match of text.matchAll(BARE_URL)) {
    keep.push([match.index, match.index + match[0].length]);
  }
  keep.sort((a, b) => a[0] - b[0]);
  let output = '';
  let position = 0;
  for (const [start, end] of keep) {
    if (start < position) continue;
    output += outside(text.slice(position, start)) + inside(text.slice(start, end));
    position = end;
  }
  return output + outside(text.slice(position));
}

/** Escapes plain text, leaving hashtags and bare URLs as typed. */
export function escapeText(text: string): string {
  return mapAroundKept(
    text,
    part => part.replace(SPECIAL, '\\$&'),
    part => part
  );
}

/** Whether the export under way is writing the label of a link found in the text. */
let writingLabel = false;

/**
 * Whether `node` is in a link's label. The parser finds no hashtags or bare URLs there, so
 * nothing in it is kept as typed: everything Markdown would read as syntax is escaped.
 */
function $isInLabel(node: LexicalNode): boolean {
  return (
    writingLabel ||
    $findMatchingParent(node, parent => $isLinkNode(parent) && !$isAutoLinkNode(parent)) !== null
  );
}

// Lexical writes formatted text itself (it knows how markers nest), and escapes every special
// character in it. So that hashtags and bare URLs in formatted text are still written as typed,
// their special characters go through as stand-ins, which $exportBody turns back. The stand-ins
// are Unicode noncharacters, kept for internal use; a literal `#` has one too.
const STAND_INS = new Map(
  [...'\\*_~`[]<&'].map((character, index) => [character, String.fromCharCode(0xfdd0 + index)])
);
const LITERAL_HASH_STAND_IN = String.fromCharCode(0xfdd0 + STAND_INS.size);
const RESTORED = new Map([
  ...[...STAND_INS].map(([character, standIn]): [string, string] => [standIn, character]),
  [LITERAL_HASH_STAND_IN, '\\#']
]);
const ANY_STAND_IN = /[\uFDD0-\uFDEF]/;
const STAND_IN = /[\uFDD0-\uFDEF]/g;

/** Whether the export under way may use stand-ins (the text holds none of its own). */
let usingStandIns = false;

/**
 * Escapes what would start a block at the start of each line: an ATX heading, a quote, a list
 * item, a thematic break or a setext underline. Leading spaces go (Markdown ignores them, and
 * four would start a code block).
 */
export function escapeLineStarts(markdown: string): string {
  return markdown
    .split('\n')
    .map(line => {
      // Any kind of space, as `trim()` would take it: otherwise a no-break space could hide a
      // `#` from here, and the body's final trim would then make it a heading.
      const text = line.replace(/^\s+/, '');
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
  export: node => {
    if (!$isTextNode(node) || node.getType() !== 'text' || node.getFormat() !== 0) return null;
    const text = node.getTextContent();
    return $isInLabel(node) ? text.replace(SPECIAL, '\\$&') : escapeText(text);
  },
  regExp: NEVER,
  type: 'text-match'
};

/** Formatted text, where hashtags and bare URLs are kept as typed through stand-ins. */
const FORMATTED_TEXT: TextMatchTransformer = {
  dependencies: [],
  export: (node, _exportChildren, exportFormat) => {
    if (!usingStandIns || !$isTextNode(node) || node.getType() !== 'text') return null;
    if (node.getFormat() === 0 || node.hasFormat('code') || $isInLabel(node)) return null;
    const text = node.getTextContent();
    const kept = mapAroundKept(
      text,
      part => part,
      part => part.replace(SPECIAL, character => STAND_INS.get(character) ?? character)
    );
    return kept === text ? null : exportFormat(node, kept);
  },
  regExp: NEVER,
  type: 'text-match'
};

/** A `#` that must stay text (one escaped in the post being edited): `\#`. */
const LITERAL_HASH: TextMatchTransformer = {
  dependencies: [LiteralHashNode],
  export: (node, _exportChildren, exportFormat) => {
    if (!$isLiteralHashNode(node)) return null;
    return usingStandIns ? exportFormat(node, LITERAL_HASH_STAND_IN) : '\\#';
  },
  regExp: NEVER,
  type: 'text-match'
};

/** A mention, written as `@[Name](user:<id>)`, in its formatting. Also typed in full. */
const MENTION: TextMatchTransformer = {
  dependencies: [MentionNode],
  export: (node, _exportChildren, exportFormat) => {
    if (!$isMentionNode(node)) return null;
    const markdown = serializeMention(node.getName(), node.getUserId());
    // In code it would be text. Formatted, it goes through as stand-ins, as formatted text does.
    if (node.getFormat() === 0 || node.hasFormat('code') || !usingStandIns) return markdown;
    return exportFormat(
      node,
      markdown.replace(SPECIAL, character => STAND_INS.get(character) ?? character)
    );
  },
  regExp: /@\[((?:\\.|[^\\\]\n])+)\]\(user:([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\)$/i,
  replace: (textNode, match) => {
    const name = (match[1] ?? '').replace(/\\(.)/g, '$1');
    if (name.trim() === '' || !match[2]) return;
    textNode.replace($createMentionNode(name, match[2]));
  },
  trigger: ')',
  type: 'text-match'
};

/**
 * Whether the parser finds `link` again when its text is written bare where it stands: what comes
 * before mustn't run into its scheme, nor what follows into its address.
 */
function $readsBackBare(link: AutoLinkNode): boolean {
  const text = link.getTextContent();
  const before = link.getPreviousSibling()?.getTextContent().slice(-1) ?? '';
  const after = /^\S*/.exec(link.getNextSibling()?.getTextContent() ?? '')?.[0] ?? '';
  const [block] = parseBeaconMarkdown(escapeText(before) + text + escapeText(after));
  return (
    block?.type === 'paragraph' &&
    block.children.some(
      child =>
        child.type === 'link' &&
        child.children.length === 1 &&
        child.children[0]?.type === 'text' &&
        child.children[0].text === text
    )
  );
}

/**
 * A link the editor found in the text (a bare URL): written as typed, for the parser to find, or
 * as a link where the parser wouldn't find it bare. Written as typed, its text goes out with the
 * text around it, so formatting can run on across it.
 */
const AUTOLINK: TextMatchTransformer = {
  dependencies: [],
  export: (node, exportChildren) => {
    if (!$isAutoLinkNode(node) || $readsBackBare(node)) return null;
    writingLabel = true;
    try {
      return `[${exportChildren(node)}](<${node.getURL().replace(/[\\<>]/g, '\\$&')}>)`;
    } finally {
      writingLabel = false;
    }
  },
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

/** A UUID in the 8-4-4-4-12 form, as an image block's destination needs it. */
const ATTACHMENT_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/**
 * For the export under way, the attachment an image in the text places, or null when it can't be
 * placed (see ExportOptions); and the attachments already written. Null without a way to look
 * them up: each image is then written with the attachment ID it holds.
 */
let placeImage: ((ref: ImageRef) => string | null) | null = null;
let placedImages: Set<string> | null = null;

/**
 * An image placed in the text, as an image block of its own (blank lines around it, as around a
 * paragraph). One whose attachment can't be placed writes nothing, and neither does a second
 * placement of the same attachment: the server refuses both.
 */
const IMAGE: ElementTransformer = {
  dependencies: [],
  export: node => {
    if (!$isImageNode(node)) return null;
    const ref = node.getRef();
    const id = placeImage ? placeImage(ref) : ref.attachmentId;
    if (id === null || !ATTACHMENT_ID.test(id) || placedImages?.has(id)) return '';
    placedImages?.add(id);
    return serializeImage(node.getAlt(), id);
  },
  regExp: NEVER,
  replace: () => false,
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
  IMAGE,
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
  LITERAL_HASH,
  LINK,
  AUTOLINK,
  FORMATTED_TEXT,
  PLAIN_TEXT
];

/**
 * Control characters the server would refuse: C0 (tab and newline are fine; line endings are
 * normalised first), DEL and C1, next line (U+0085) among them.
 */
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

export interface ExportOptions {
  /**
   * The ID of the attachment an image in the text places, or null when it can't be placed: still
   * uploading, refused, or no longer among the post's attachments (an image brought back by undo
   * after it was removed). The composer passes its attachments' answer; without one, images are
   * written with the attachment ID they hold.
   */
  imageId?: (ref: ImageRef) => string | null;
}

/** The editor's content as Beacon Markdown, ready to send: trimmed, without control characters. */
export function $exportBody({imageId}: ExportOptions = {}): string {
  usingStandIns = !ANY_STAND_IN.test($getRoot().getTextContent());
  placeImage = imageId ?? null;
  placedImages = imageId ? new Set() : null;
  try {
    const markdown = $convertToMarkdownString(BEACON_TRANSFORMERS);
    return (
      usingStandIns
        ? markdown.replace(STAND_IN, standIn => RESTORED.get(standIn) ?? standIn)
        : markdown
    )
      .replace(/\r\n?/g, '\n')
      .replace(CONTROL_CHARACTERS, '')
      .trim();
  } finally {
    usingStandIns = false;
    placeImage = null;
    placedImages = null;
  }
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
        for (const hashtag of hashtagsIn(node.getTextContent())) {
          hashtags.add(normaliseHashtag(hashtag.text) ?? hashtag.text);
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
