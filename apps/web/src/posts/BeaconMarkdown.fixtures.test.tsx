import type {Block, Inline} from '@beacon/core';
import {render} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {hashtagHref, personHref} from '../lib/links';
import {beaconMarkdownFixtures} from '../test/beaconMarkdownFixtures';
import {BeaconMarkdown} from './BeaconMarkdown';

// The renderer against every case of the shared fixtures: readers see the fixture's plain text,
// every link, mention and hashtag is a link to the right place, and nothing else is. Image blocks
// go to the post's image renderer (here a stand-in without text, as a placed image shows none).

/** The elements a post's body may contain. `span` is the "opens in a new tab" note. */
const ELEMENTS = new Set(
  'div p h3 h4 h5 blockquote ul ol li pre code hr strong em del a br span'.split(' ')
);
const BLOCKS = new Set('P H3 H4 H5 BLOCKQUOTE UL OL LI PRE HR'.split(' '));
const NEW_TAB_NOTE = ' (opens in a new tab)';

/** The text a reader sees, with blocks, list items and line breaks apart. */
function visibleText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (!(node instanceof HTMLElement)) return '';
  if (node.tagName === 'BR') return '\n';
  const inner = [...node.childNodes].map(visibleText).join('');
  return BLOCKS.has(node.tagName) ? `\n${inner}\n` : inner;
}

/** Text compared without regard to how it's spaced or broken into lines. */
const collapsed = (text: string) => text.replace(/\s+/g, ' ').trim();

/** How many links the tree holds: links, mentions and hashtags. */
function linksIn(nodes: readonly (Block | Inline)[]): number {
  return nodes.reduce((count, node) => {
    switch (node.type) {
      case 'link':
        return count + 1 + linksIn(node.children);
      case 'mention':
      case 'hashtag':
        return count + 1;
      case 'list':
        return count + linksIn(node.items.flat());
      case 'paragraph':
      case 'heading':
      case 'quote':
      case 'strong':
      case 'em':
      case 'del':
        return count + linksIn(node.children);
      default:
        return count;
    }
  }, 0);
}

/** How many image blocks the tree holds, wherever they are. */
function imagesIn(blocks: readonly Block[]): number {
  return blocks.reduce((count, block) => {
    if (block.type === 'image') return count + 1;
    if (block.type === 'quote') return count + imagesIn(block.children);
    if (block.type === 'list') return count + imagesIn(block.items.flat());
    return count;
  }, 0);
}

describe.each(beaconMarkdownFixtures)('BeaconMarkdown: $name', fixture => {
  it('shows what a reader should see, linked as it should be', () => {
    const {container} = render(
      <BeaconMarkdown
        blocks={fixture.ast}
        renderImage={(block, key) => <span key={key} data-attachment={block.attachmentId} />}
      />
    );
    expect(container.querySelectorAll('[data-attachment]')).toHaveLength(imagesIn(fixture.ast));

    expect(collapsed(visibleText(container).replaceAll(NEW_TAB_NOTE, ''))).toBe(
      collapsed(fixture.plainText)
    );
    for (const element of container.querySelectorAll('*')) {
      expect(ELEMENTS).toContain(element.localName);
    }

    const links = [...container.querySelectorAll('a')];
    expect(links).toHaveLength(linksIn(fixture.ast));
    const hrefs = links.map(link => link.getAttribute('href'));
    for (const userId of fixture.mentions) expect(hrefs).toContain(personHref(userId));
    for (const tag of fixture.hashtags) expect(hrefs).toContain(hashtagHref(tag));
    for (const link of links) {
      const href = link.getAttribute('href') ?? '';
      if (/^https?:/i.test(href)) {
        expect(link.getAttribute('target')).toBe('_blank');
        expect(link.getAttribute('rel')).toBe('noopener noreferrer');
        expect(link.textContent).toContain(NEW_TAB_NOTE.trim());
      } else {
        expect(href).toMatch(/^(?:mailto:|\/people\/|\/hashtags\/)/i);
        expect(link.hasAttribute('target')).toBe(false);
      }
    }
  });
});
