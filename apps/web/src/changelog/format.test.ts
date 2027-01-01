import {beaconMarkdownPlainText, parseBeaconMarkdown} from '@beacon/core';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {changelogBlocks, formatReleaseDate} from './format';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('formatReleaseDate', () => {
  it('gives the day, the month in full and the year, in British English', () => {
    expect(formatReleaseDate('2026-12-31')).toBe('31 December 2026');
    expect(formatReleaseDate('2027-01-05')).toBe('5 January 2027');
  });

  it('gives the same day wherever the reader is', () => {
    // Midnight UTC is still the day before in Honolulu, and local midnight in Kiritimati is still
    // the day before in UTC.
    vi.stubEnv('TZ', 'Pacific/Honolulu');
    expect(new Date('2026-12-31T00:00:00Z').getDate()).toBe(30);
    expect(formatReleaseDate('2026-12-31')).toBe('31 December 2026');
    vi.stubEnv('TZ', 'Pacific/Kiritimati');
    expect(new Date(2026, 11, 31).getUTCDate()).toBe(30);
    expect(formatReleaseDate('2026-12-31')).toBe('31 December 2026');
  });
});

describe('changelogBlocks', () => {
  it('reads an entry as Beacon Markdown, code and links included', () => {
    const [paragraph] = changelogBlocks('Rate limits send `Retry-After`; see [the docs](https://example.com/docs).');
    expect(paragraph?.type).toBe('paragraph');
    const children = paragraph?.type === 'paragraph' ? paragraph.children : [];
    expect(children).toContainEqual({type: 'code', text: 'Retry-After'});
    expect(children).toContainEqual({
      type: 'link',
      href: 'https://example.com/docs',
      children: [{type: 'text', text: 'the docs'}]
    });
  });

  it('keeps hashtags and mentions as the words they are, even inside emphasis', () => {
    const text =
      'Posts with @mentions of people and #hashtags, **even #bold ones**, and @[Ada](user:0c6e1d8e-45f7-4d57-9d3c-6bd1f1d3c2a1).';
    // In a post, these would be links to a hashtag's feed and a person's profile.
    expect(JSON.stringify(parseBeaconMarkdown(text))).toMatch(/"type":"hashtag".*"type":"mention"/);
    const blocks = changelogBlocks(text);
    expect(JSON.stringify(blocks)).not.toMatch(/"type":"(hashtag|mention)"/);
    expect(beaconMarkdownPlainText(blocks)).toBe(
      'Posts with @mentions of people and #hashtags, even #bold ones, and @Ada.'
    );
  });
});
