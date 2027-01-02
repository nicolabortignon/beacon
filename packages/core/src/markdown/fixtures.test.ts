import linkifyPackage from 'linkify-it/package.json';
import { describe, expect, it } from 'vitest';
import fixtures from '../../../../contracts/beacon-markdown/fixtures.json';
import type { Block, PlacedImage } from './ast';
import { extractBeaconMarkdown } from './extract';
import { parseBeaconMarkdown } from './parse';

interface Fixture {
  name: string;
  input: string;
  ast: Block[];
  mentions: string[];
  hashtags: string[];
  plainText: string;
  links: string[];
  /** Present only for posts with image blocks: every one, in order. */
  images?: PlacedImage[];
  /** Present, and true, only for posts whose blocks nest too deep. */
  tooDeep?: boolean;
  /** Present only for posts with an ambiguous indent: the 1-based line. */
  ambiguousIndentLine?: number;
}

const cases = fixtures as unknown as Fixture[];

describe('Beacon Markdown conformance fixtures', () => {
  it('has at least 60 uniquely named cases', () => {
    expect(cases.length).toBeGreaterThanOrEqual(60);
    expect(new Set(cases.map((fixture) => fixture.name)).size).toBe(cases.length);
  });

  it('gives every case its links', () => {
    expect(cases.filter((fixture) => !Array.isArray(fixture.links)).map((fixture) => fixture.name)).toStrictEqual([]);
  });

  it('finds bare URLs with linkify-it 6.1, which the Rust extractor ports', () => {
    // The root package.json pins it with an override. Before moving to another version, compare
    // its rules with crates/content/src/linkify.rs.
    expect(linkifyPackage.version).toMatch(/^6\.1\.\d+$/);
  });

  describe.each(cases)('$name', (fixture) => {
    it('parses to the expected tree', () => {
      expect(parseBeaconMarkdown(fixture.input)).toStrictEqual(fixture.ast);
    });

    it('extracts the expected mentions, hashtags, links, plain text, images and flags', () => {
      expect(extractBeaconMarkdown(fixture.input)).toStrictEqual({
        mentions: fixture.mentions,
        hashtags: fixture.hashtags,
        links: fixture.links,
        plainText: fixture.plainText,
        images: fixture.images ?? [],
        tooDeep: fixture.tooDeep ?? false,
        ambiguousIndentLine: fixture.ambiguousIndentLine ?? null,
      });
    });
  });
});
