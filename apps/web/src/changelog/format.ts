import {type Block, type Inline, parseBeaconMarkdown} from '@beacon/core';

// A release date names a day, not a moment, so it's read and written in UTC: the same day for
// every reader.
const releaseDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC'
});

/** "31 December 2026", from a release date (yyyy-mm-dd). */
export function formatReleaseDate(iso: string): string {
  return releaseDate.format(new Date(`${iso}T00:00:00Z`));
}

/**
 * A changelog entry as Beacon Markdown blocks, for the renderer posts use: code, emphasis and links
 * work, and raw HTML shows as text. Hashtags and mentions stay the words they are, since a
 * changelog names features, not topics or people.
 */
export function changelogBlocks(text: string): Block[] {
  return parseBeaconMarkdown(text).map(plainBlock);
}

function plainBlock(block: Block): Block {
  switch (block.type) {
    case 'paragraph':
    case 'heading':
      return {...block, children: block.children.map(plainInline)};
    case 'quote':
      return {...block, children: block.children.map(plainBlock)};
    case 'list':
      return {...block, items: block.items.map(item => item.map(plainBlock))};
    default:
      return block;
  }
}

function plainInline(node: Inline): Inline {
  switch (node.type) {
    case 'hashtag':
      return {type: 'text', text: `#${node.text}`};
    case 'mention':
      return {type: 'text', text: `@${node.name}`};
    case 'strong':
    case 'em':
    case 'del':
    case 'link':
      return {...node, children: node.children.map(plainInline)};
    default:
      return node;
  }
}
