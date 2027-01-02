import type { BeaconMarkdownExtract, Block, Inline, PlacedImage } from './ast';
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
    case 'image':
      return '';
  }
}

/**
 * What a reader sees, block by block, in order: the text of each paragraph, heading and code block,
 * wherever it is (quotes and lists have no text of their own), line breaks as `\n`. Empty ones are
 * left out. The texts of `beacon_content::extract`'s `blocks`, for excerpts.
 */
export function beaconMarkdownBlockTexts(blocks: Block[]): string[] {
  const texts: string[] = [];
  const visit = (block: Block): void => {
    switch (block.type) {
      case 'paragraph':
      case 'heading':
      case 'code': {
        const text = block.type === 'code' ? block.text : inlineText(block.children);
        if (text !== '') texts.push(text);
        break;
      }
      case 'quote':
        block.children.forEach(visit);
        break;
      case 'list':
        for (const item of block.items) item.forEach(visit);
        break;
      case 'divider':
      case 'image':
        break;
    }
  };
  blocks.forEach(visit);
  return texts;
}

/** Every image block, wherever it is, in order, repeats kept. */
export function beaconMarkdownImages(blocks: readonly Block[]): PlacedImage[] {
  const images: PlacedImage[] = [];
  const visit = (block: Block): void => {
    if (block.type === 'image') images.push({ attachmentId: block.attachmentId, alt: block.alt });
    else if (block.type === 'quote') block.children.forEach(visit);
    else if (block.type === 'list') for (const item of block.items) item.forEach(visit);
  };
  blocks.forEach(visit);
  return images;
}

/** An `href` the tree gives a web link: its scheme is already lowercase. */
const WEB_HREF = /^https?:/;

/** Mentions, hashtags and web links, each in order of first appearance. */
interface Found {
  mentions: Set<string>;
  hashtags: Set<string>;
  links: Set<string>;
}

function collect(nodes: Inline[], found: Found): void {
  for (const node of nodes) {
    if (node.type === 'mention') found.mentions.add(node.userId);
    else if (node.type === 'hashtag') found.hashtags.add(node.tag);
    else if (node.type === 'strong' || node.type === 'em' || node.type === 'del') collect(node.children, found);
    else if (node.type === 'link') {
      // Links never nest, so the children hold no other link.
      if (WEB_HREF.test(node.href)) found.links.add(node.href);
      collect(node.children, found);
    }
  }
}

function collectBlocks(blocks: Block[], found: Found): void {
  for (const block of blocks) {
    if (block.type === 'paragraph' || block.type === 'heading') collect(block.children, found);
    else if (block.type === 'quote') collectBlocks(block.children, found);
    else if (block.type === 'list') for (const item of block.items) collectBlocks(item, found);
  }
}

/** The plain text of a parsed post: what a reader sees. */
export function beaconMarkdownPlainText(blocks: Block[]): string {
  return trimWhiteSpace(joinParts(blocks.map(blockText)));
}

/**
 * Mentions, hashtags, links and plain text of a post, and whether it can't be sent: its blocks nest
 * too deep, or a line's indentation is ambiguous. The server computes the same with the Rust crate
 * `beacon-content`; both follow contracts/beacon-markdown/fixtures.json. Never throws.
 */
export function extractBeaconMarkdown(source: string): BeaconMarkdownExtract {
  const { blocks, ambiguousIndentLine } = parsePost(source);
  const found: Found = { mentions: new Set(), hashtags: new Set(), links: new Set() };
  collectBlocks(blocks, found);
  return {
    mentions: [...found.mentions],
    hashtags: [...found.hashtags],
    links: [...found.links],
    plainText: beaconMarkdownPlainText(blocks),
    images: beaconMarkdownImages(blocks),
    tooDeep: blockDepth(blocks) >= MAX_BLOCK_DEPTH,
    ambiguousIndentLine,
  };
}
