import type { BeaconMarkdownExtract, Block, Inline } from './ast';
import { parsePost } from './parse';
import { trimWhiteSpace } from './text';

/**
 * markdown-it's `commonmark` preset nests block quotes, lists and list items at most this deep. It
 * hides what's inside the deepest ones and, after a list item there, the rest of the quote or post
 * around the list. It still creates the containers at this depth, so the tree shows them.
 */
const MAX_BLOCK_DEPTH = 20;

/** How deeply block quotes, lists and list items nest, counting each of them. */
function blockDepth(blocks: Block[]): number {
  let deepest = 0;
  for (const block of blocks) {
    if (block.type === 'quote') deepest = Math.max(deepest, 1 + blockDepth(block.children));
    else if (block.type === 'list') {
      let items = 0;
      for (const item of block.items) items = Math.max(items, 1 + blockDepth(item));
      deepest = Math.max(deepest, 1 + items);
    }
  }
  return deepest;
}

/** Joins non-empty parts with `\n`: dividers, empty items and empty code blocks add nothing. */
function joinParts(parts: string[]): string {
  return parts.filter((part) => part !== '').join('\n');
}

function inlineText(nodes: Inline[]): string {
  let text = '';
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
      case 'code':
        text += node.text;
        break;
      case 'hashtag':
        text += `#${node.text}`;
        break;
      case 'mention':
        text += `@${node.name}`;
        break;
      case 'break':
        text += '\n';
        break;
      default:
        text += inlineText(node.children);
    }
  }
  return text;
}

function blockText(block: Block): string {
  switch (block.type) {
    case 'paragraph':
    case 'heading':
      return inlineText(block.children);
    case 'quote':
      return joinParts(block.children.map(blockText));
    case 'list':
      return joinParts(block.items.map((item) => joinParts(item.map(blockText))));
    case 'code':
      return block.text;
    case 'divider':
      return '';
  }
}

function collect(nodes: Inline[], mentions: Set<string>, hashtags: Set<string>): void {
  for (const node of nodes) {
    if (node.type === 'mention') mentions.add(node.userId);
    else if (node.type === 'hashtag') hashtags.add(node.tag);
    else if (node.type === 'strong' || node.type === 'em' || node.type === 'del' || node.type === 'link') {
      collect(node.children, mentions, hashtags);
    }
  }
}

function collectBlocks(blocks: Block[], mentions: Set<string>, hashtags: Set<string>): void {
  for (const block of blocks) {
    if (block.type === 'paragraph' || block.type === 'heading') collect(block.children, mentions, hashtags);
    else if (block.type === 'quote') collectBlocks(block.children, mentions, hashtags);
    else if (block.type === 'list') for (const item of block.items) collectBlocks(item, mentions, hashtags);
  }
}

/** The plain text of a parsed post: what a reader sees. */
export function beaconMarkdownPlainText(blocks: Block[]): string {
  return trimWhiteSpace(joinParts(blocks.map(blockText)));
}

/**
 * Mentions, hashtags and plain text of a post, and whether it can't be sent: its blocks nest too
 * deep, or a line's indentation is ambiguous. The server computes the same with the Rust crate
 * `beacon-content`; both follow contracts/beacon-markdown/fixtures.json. Never throws.
 */
export function extractBeaconMarkdown(source: string): BeaconMarkdownExtract {
  const { blocks, ambiguousIndentLine } = parsePost(source);
  const mentions = new Set<string>();
  const hashtags = new Set<string>();
  collectBlocks(blocks, mentions, hashtags);
  return {
    mentions: [...mentions],
    hashtags: [...hashtags],
    plainText: beaconMarkdownPlainText(blocks),
    tooDeep: blockDepth(blocks) >= MAX_BLOCK_DEPTH,
    ambiguousIndentLine,
  };
}
