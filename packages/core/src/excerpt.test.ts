import { describe, expect, it } from 'vitest';
import fixtures from '../../../contracts/beacon-markdown/excerpts.json';
import { CHAT_LIMITS } from './chat';
import { attachmentSummary, chatExcerpt, excerptLines, trimDanglingSeparator } from './excerpt';

// The server's tests, ported: notifications::excerpt and content::excerpt_lines in crates/server.
// Cases that are a body and its excerpt are in the fixtures both sides run.

interface Fixture {
  name: string;
  input: string;
  excerpt: string | null;
}

const MAX_EXCERPT = CHAT_LIMITS.excerptMaxLength;
const length = (text: string | null) => Array.from(text ?? '').length;

describe('the shared excerpt fixtures', () => {
  it.each(fixtures as Fixture[])('$name', ({ input, excerpt }) => {
    expect(chatExcerpt(input)).toBe(excerpt);
  });
});

describe('chatExcerpt', () => {
  it('cuts long excerpts with an ellipsis', () => {
    const exact = 'x'.repeat(MAX_EXCERPT);
    expect(chatExcerpt(exact)).toBe(exact);
    const cut = chatExcerpt(`${exact}y`);
    expect(length(cut)).toBe(MAX_EXCERPT);
    expect(cut?.endsWith('x…')).toBe(true);
    // Characters, not UTF-16 units.
    expect(length(chatExcerpt('é'.repeat(200)))).toBe(MAX_EXCERPT);
    expect(length(chatExcerpt('😀'.repeat(200)))).toBe(MAX_EXCERPT);
  });

  it('never ends a cut in a separator', () => {
    // 137 characters, then " · tail": the cut falls right after the "·".
    let first = 'x'.repeat(MAX_EXCERPT - 3);
    expect(chatExcerpt(`${first}\n\ntail`)).toBe(`${first}…`);
    // 136 characters, then " · tail": the cut falls right after the space that follows it.
    first = 'x'.repeat(MAX_EXCERPT - 4);
    expect(chatExcerpt(`${first}\n\ntail`)).toBe(`${first}…`);
  });

  it('reads only the start of long bodies', () => {
    const firstLine = 'start '.repeat(100);
    const body = `${firstLine}\n${'[x]: https://example.com\n'.repeat(2_000)}`;
    expect(chatExcerpt(body)?.startsWith('start start')).toBe(true);
    // A body that's one long line is cut where the characters run out.
    expect(chatExcerpt('word '.repeat(1_000))?.startsWith('word word')).toBe(true);
  });
});

describe('excerptLines', () => {
  it('stops after the line that is enough', () => {
    const blocks = ['one two', 'three\nfour', 'five'];
    expect(excerptLines(blocks, 100)).toBe('one two · three · four · five');
    // "one two · three" is 15 characters: past 10, so "four" is never read.
    expect(excerptLines(blocks, 10)).toBe('one two · three');
    expect(excerptLines(blocks, 15)).toBe('one two · three · four');
  });

  it('skips lines with nothing to show', () => {
    expect(excerptLines([' ', 'a\n \n\tb ', '\n'], 100)).toBe('a · b');
    expect(excerptLines([], 100)).toBe('');
  });
});

describe('trimDanglingSeparator', () => {
  it('trims only a separator at the end', () => {
    expect(trimDanglingSeparator('one ·')).toBe('one');
    expect(trimDanglingSeparator('one · ')).toBe('one');
    expect(trimDanglingSeparator('one · two')).toBe('one · two');
    expect(trimDanglingSeparator('one ')).toBe('one');
    expect(trimDanglingSeparator('one·')).toBe('one·');
  });
});

describe('attachmentSummary', () => {
  it('names photos and files when every attachment is one kind', () => {
    expect(attachmentSummary(1, ['image'])).toBe('Photo');
    expect(attachmentSummary(2, ['image', 'image'])).toBe('2 photos');
    expect(attachmentSummary(1, ['file'])).toBe('File');
    expect(attachmentSummary(3, ['file', 'file', 'file'])).toBe('3 files');
  });

  it('says attachments for a mix', () => {
    expect(attachmentSummary(2, ['image', 'file'])).toBe('2 attachments');
    expect(attachmentSummary(10, [...Array<'image'>(9).fill('image'), 'file'])).toBe('10 attachments');
  });

  it('says attachments when only the count is known, as in a list preview', () => {
    expect(attachmentSummary(1)).toBe('Attachment');
    expect(attachmentSummary(3)).toBe('3 attachments');
    // Kinds that don't match the count aren't trusted.
    expect(attachmentSummary(2, ['image'])).toBe('2 attachments');
    expect(attachmentSummary(1, [])).toBe('Attachment');
  });

  it('is null without attachments, or for a count that isn’t one', () => {
    expect(attachmentSummary(0)).toBeNull();
    expect(attachmentSummary(0, [])).toBeNull();
    expect(attachmentSummary(-1)).toBeNull();
    expect(attachmentSummary(1.5)).toBeNull();
    expect(attachmentSummary(Number.NaN)).toBeNull();
  });
});
