// What the composer sends reads back the same: segments are serialised to Beacon Markdown, parsed
// with @beacon/core (as every reader of the post does), and give the same mentions and text. Editing
// the post turns its mentions back into the same segments.

import { extractBeaconMarkdown, parseBeaconMarkdown, type Block, type Inline } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { displayText, segmentsFromSource, serializeSegments, type Segment } from './segments';

const ADA = '0190a3c4-5e6f-7a8b-9c0d-1e2f3a4b5c6d';
const GRACE = '0190A3C4-5E6F-7A8B-9C0D-1E2F3A4B5C6E';

const text = (value: string): Segment => ({ kind: 'text', text: value });
const mention = (name: string, userId: string = ADA): Segment => ({ kind: 'mention', userId, name });

/** Mentions in a parsed post, in order. */
function mentionsIn(blocks: readonly Block[]): { userId: string; name: string }[] {
  const inlines = (nodes: readonly Inline[]): { userId: string; name: string }[] =>
    nodes.flatMap((node) => {
      if (node.type === 'mention') return [{ userId: node.userId, name: node.name }];
      return 'children' in node ? inlines(node.children) : [];
    });
  return blocks.flatMap((block) => {
    switch (block.type) {
      case 'paragraph':
      case 'heading':
        return inlines(block.children);
      case 'quote':
        return mentionsIn(block.children);
      case 'list':
        return block.items.flatMap((item) => mentionsIn(item));
      default:
        return [];
    }
  });
}

const cases: { name: string; segments: Segment[] }[] = [
  { name: 'a plain mention', segments: [text('Thanks '), mention('Ada Lovelace'), text(' for the notes.')] },
  { name: 'brackets in a name', segments: [text('Ask '), mention('Ann [Contractor]'), text(' first')] },
  { name: 'Markdown characters in names', segments: [mention('A*B*C'), text(' and '), mention('Under_score `code` <b>', GRACE)] },
  { name: 'backslashes, quotes and apostrophes', segments: [text('Hi '), mention('Back\\slash "Q" O’Brien & O\'Neil')] },
  { name: 'a right-to-left name', segments: [text('شكرا '), mention('مريم العلي'), text(' على المساعدة')] },
  { name: 'emoji and joiners', segments: [mention('Zoë 👩‍💻 Smith'), text(' shipped it')] },
  { name: 'the same person twice, and someone else', segments: [mention('Ada'), text(', '), mention('Grace', GRACE), text(' and '), mention('Ada'), text(' again')] },
  { name: 'a mention on a second line', segments: [text('First line\nthen '), mention('Ada Lovelace'), text(' on the next')] },
];

describe('composer round trip', () => {
  describe.each(cases)('$name', ({ segments }) => {
    const source = serializeSegments(segments);

    it('parses back to the same people, with the same names, in order', () => {
      const expected = segments.flatMap((segment) => (segment.kind === 'mention' ? [{ userId: segment.userId.toLowerCase(), name: segment.name }] : []));
      expect(mentionsIn(parseBeaconMarkdown(source))).toStrictEqual(expected);
    });

    it('reads as the text the person saw in the composer', () => {
      const collapsed = (value: string) => value.replace(/\s+/gu, ' ').trim();
      expect(collapsed(extractBeaconMarkdown(source).plainText)).toBe(collapsed(displayText(segments)));
    });

    it('turns back into the same segments when the post is edited', () => {
      const lowercase = segments.map((segment) => (segment.kind === 'mention' ? { ...segment, userId: segment.userId.toLowerCase() } : segment));
      expect(segmentsFromSource(source)).toStrictEqual(lowercase);
    });
  });
});
