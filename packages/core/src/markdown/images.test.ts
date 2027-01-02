// Image blocks beyond the shared fixtures: the same cases as crates/content/tests/images.rs, so the
// two parsers are checked on them alike.
import { describe, expect, it } from 'vitest';
import { extractBeaconMarkdown } from './extract';
import { parseBeaconMarkdown } from './parse';

const A = '01940000-0000-7000-8000-00000000000a';
const B = '01940000-0000-7000-8000-00000000000b';

describe('image blocks', () => {
  it('lists every image block in order, with repeats', () => {
    const source = `![one](attachment:${A})\n\n> ![two](attachment:${B})\n\n- x\n- ![one again](ATTACHMENT:${A.toUpperCase()})`;
    expect(extractBeaconMarkdown(source).images).toStrictEqual([
      { attachmentId: A, alt: 'one' },
      { attachmentId: B, alt: 'two' },
      { attachmentId: A, alt: 'one again' },
    ]);
  });

  it('adds nothing to plain text, mentions, hashtags or links', () => {
    const source = `Before #a\n![#tag @[V](user:0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b) https://x.test/](attachment:${A})\nAfter`;
    const extracted = extractBeaconMarkdown(source);
    expect(extracted.plainText).toBe('Before #a\nAfter');
    expect(extracted.mentions).toStrictEqual([]);
    expect(extracted.hashtags).toStrictEqual(['a']);
    expect(extracted.links).toStrictEqual([]);
    expect(extracted.images).toStrictEqual([{ attachmentId: A, alt: '#tag @V https://x.test/' }]);
  });

  it('makes an attachment image before a mention alt text, whose @ the mention takes', () => {
    const extracted = extractBeaconMarkdown(`![a@](attachment:${A})[Vera](user:0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b) #tag`);
    expect(extracted.images).toStrictEqual([]);
    expect(extracted.plainText).toBe('a@Vera #tag');
    expect(extracted.mentions).toHaveLength(1);
    expect(extracted.hashtags).toStrictEqual(['tag']);
  });

  it('merges alt text beside other text with it, so it can hold a hashtag', () => {
    const extracted = extractBeaconMarkdown(`x ![#launch](attachment:${A})day`);
    expect(extracted.images).toStrictEqual([]);
    expect(extracted.plainText).toBe('x #launchday');
    expect(extracted.hashtags).toStrictEqual(['launchday']);
  });

  it('keeps an attachment image inside formatting that spans lines as its alt text', () => {
    const extracted = extractBeaconMarkdown(`*a\n![shot](attachment:${A})\nb*`);
    expect(extracted.images).toStrictEqual([]);
    expect(extracted.plainText).toBe('a\nshot\nb');
  });

  it('shows a link to an attachment as its text', () => {
    const extracted = extractBeaconMarkdown(`[see it](attachment:${A})`);
    expect(extracted.images).toStrictEqual([]);
    expect(extracted.links).toStrictEqual([]);
    expect(extracted.plainText).toBe('see it');
  });

  it('joins the lines between two image blocks with their breaks, an empty line included', () => {
    expect(parseBeaconMarkdown(`Text\n\\\n![a](attachment:${A})\n\\\nMore`)).toStrictEqual([
      { type: 'paragraph', children: [{ type: 'text', text: 'Text' }, { type: 'break' }] },
      { type: 'image', attachmentId: A, alt: 'a' },
      { type: 'paragraph', children: [{ type: 'break' }, { type: 'text', text: 'More' }] },
    ]);
  });

  it('counts a link, image or mention that shows nothing but whitespace as sharing the line', () => {
    // Each is tokens of its own, so the attachment image isn't alone on its line: it's alt text. So
    // is one on a line that starts inside a link or ends inside one.
    const mention = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
    const cases: [source: string, plainText: string][] = [
      [`![a](attachment:${A})[](/rel)`, 'a'],
      [`![a](attachment:${A})![](/rel)`, 'a'],
      [`![a](attachment:${A})![ ](/rel)`, 'a'],
      [`[](user:${mention})![a](attachment:${A})`, 'a'],
      [`[ ](user:${mention}) ![a](attachment:${A})`, 'a'],
      [`![a](attachment:${A}) [ ](/rel)`, 'a'],
      [`[](attachment:${B})![a](attachment:${A})`, 'a'],
      [`![a](attachment:${A})[\nx](/rel)`, 'a\nx'],
      [`[x\n](/rel)![a](attachment:${A})`, 'x\na'],
      [`[x\n](/rel) ![a](attachment:${A})[](/rel)`, 'x\n a'],
      [`![a](attachment:${A})![b](attachment:${B})[](/rel)`, 'ab'],
      [`![a](attachment:${A})![](attachment:${B})[](/rel)`, 'a'],
    ];
    for (const [source, plainText] of cases) {
      const extracted = extractBeaconMarkdown(source);
      expect(extracted.images, source).toStrictEqual([]);
      expect(extracted.plainText, source).toBe(plainText);
    }
  });

  it('places an attachment image after an invisible link on an earlier line', () => {
    const extracted = extractBeaconMarkdown(`[x\n](/rel)\n![a](attachment:${A})\n[](/rel)b`);
    expect(extracted.images).toStrictEqual([{ attachmentId: A, alt: 'a' }]);
    expect(extracted.plainText).toBe('x\n\nb');
  });

  it('keeps the hashtags of alt text that an invisible link reveals, and the @ of a mention after it', () => {
    const mention = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
    const extracted = extractBeaconMarkdown(
      `x #a![bc](attachment:${A})d[](/rel)[ ](/rel)\n![f@](attachment:${A})[](/rel)[Vera](user:${mention})`,
    );
    expect(extracted.images).toStrictEqual([]);
    expect(extracted.plainText).toBe('x #abcd \nf@Vera');
    expect(extracted.hashtags).toStrictEqual(['abcd']);
    expect(extracted.mentions).toHaveLength(1);
  });

  it('finds every one of many image blocks', () => {
    let source = '';
    for (let n = 0; n < 2_000; n++) source += `line ${n}\n![${n}](attachment:${A})\n`;
    const blocks = parseBeaconMarkdown(source);
    expect(blocks.filter((block) => block.type === 'image')).toHaveLength(2_000);
    expect(blocks.filter((block) => block.type === 'paragraph')).toHaveLength(2_000);
  });
});
