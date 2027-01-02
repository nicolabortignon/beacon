// The post body renderer against the Beacon Markdown conformance fixtures: what it shows matches what
// a reader should see, every mention and hashtag becomes something to press with the right target,
// and links only ever open http, https or mailto.

import { parseBeaconMarkdown, type Block } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import fixtures from '../../../../../contracts/beacon-markdown/fixtures.json';
import { codeBlockText, flattenInlines, type InlineRun } from './renderModel';

interface Fixture {
  readonly name: string;
  readonly input: string;
  readonly ast: Block[];
  readonly mentions: string[];
  readonly hashtags: string[];
  readonly plainText: string;
}

const cases = fixtures as unknown as Fixture[];

/** Every run the renderer draws for the blocks, block by block, as BeaconMarkdown walks them. */
function runsOf(blocks: readonly Block[]): InlineRun[][] {
  return blocks.flatMap((block): InlineRun[][] => {
    switch (block.type) {
      case 'paragraph':
      case 'heading':
        return [flattenInlines(block.children)];
      case 'quote':
        return runsOf(block.children);
      case 'list':
        return block.items.flatMap((item) => runsOf(item));
      case 'code':
        return [[{ kind: 'text', text: codeBlockText(block.text), strong: false, em: false, del: false, code: true }]];
      case 'divider':
      // An image block adds nothing to the text: the post card draws its image.
      case 'image':
        return [];
    }
  });
}

/**
 * What the person sees, list markers and the divider aside. A link without text shows where it goes
 * (so it's never invisible); that isn't part of the post's text, so it's left out here.
 */
function shownText(blocks: readonly Block[]): string {
  const textOf = (run: InlineRun) => (run.kind !== 'link' ? run.text : run.showsDestination ? '' : run.children.map((child) => child.text).join(''));
  return runsOf(blocks)
    .map((runs) => runs.map(textOf).join(''))
    .filter((text) => text !== '')
    .join('\n');
}

/** Whitespace collapsed, as the Rust conformance check compares plain text. */
const collapsed = (text: string) => text.replace(/\s+/gu, ' ').trim();

const unique = (values: string[]) => [...new Set(values)];

describe('the post body renderer, against the Beacon Markdown fixtures', () => {
  it('has the fixtures', () => {
    expect(cases.length).toBeGreaterThanOrEqual(60);
  });

  describe.each(cases)('$name', (fixture) => {
    const blocks = parseBeaconMarkdown(fixture.input);
    const runs = runsOf(blocks).flat();

    it('shows what a reader should see', () => {
      expect(collapsed(shownText(blocks))).toBe(collapsed(fixture.plainText));
    });

    it('makes every mention and hashtag something to press, opening the right person or tag', () => {
      expect(unique(runs.flatMap((run) => (run.kind === 'mention' ? [run.userId] : [])))).toStrictEqual(fixture.mentions);
      expect(unique(runs.flatMap((run) => (run.kind === 'hashtag' ? [run.tag] : [])))).toStrictEqual(fixture.hashtags);
    });

    it('opens links only with http, https or mailto, and shows where a link without text goes', () => {
      for (const run of runs) {
        if (run.kind !== 'link') continue;
        expect(run.href).toMatch(/^(https?|mailto):/i);
        if (run.showsDestination) expect(run.children.map((child) => child.text).join('')).toBe(run.href);
      }
    });
  });
});
