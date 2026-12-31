import type { BeaconMarkdownExtract, Block, Inline } from './ast';
import { parseBeaconMarkdown } from './parse';
import { trimWhiteSpace } from './text';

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
 * Mentions, hashtags and plain text of a post. The server computes the same with the Rust crate
 * `beacon-content`; both follow contracts/beacon-markdown/fixtures.json. Never throws.
 */
export function extractBeaconMarkdown(source: string): BeaconMarkdownExtract {
  const blocks = parseBeaconMarkdown(source);
  const mentions = new Set<string>();
  const hashtags = new Set<string>();
  collectBlocks(blocks, mentions, hashtags);
  return { mentions: [...mentions], hashtags: [...hashtags], plainText: beaconMarkdownPlainText(blocks) };
}
