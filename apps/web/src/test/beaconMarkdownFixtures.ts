import type {Block} from '@beacon/core';
import fixtures from '../../../../contracts/beacon-markdown/fixtures.json';

/** A case from the shared Beacon Markdown fixtures (contracts/beacon-markdown/fixtures.json). */
export interface BeaconMarkdownFixture {
  name: string;
  /** The post's Markdown. */
  input: string;
  /** What `parseBeaconMarkdown(input)` returns. */
  ast: Block[];
  mentions: string[];
  hashtags: string[];
  /** What a reader sees. */
  plainText: string;
}

/** Every case, as the parser on web, mobile and the server must read them. */
export const beaconMarkdownFixtures = fixtures as unknown as readonly BeaconMarkdownFixture[];
