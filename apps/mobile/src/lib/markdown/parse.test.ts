import { describe, expect, it } from 'vitest';
import type { Block, Inline } from './ast';
import { parsePostBody } from './parse';

const paragraph = (...children: Inline[]): Block => ({ type: 'paragraph', children });
const text = (value: string): Inline => ({ type: 'text', text: value });
const br: Inline = { type: 'break' };

describe('parsePostBody (temporary fallback)', () => {
  it('splits paragraphs on blank lines, including lines with only spaces or tabs', () => {
    expect(parsePostBody('First\n\nSecond\n \t \n\n\nThird')).toEqual([
      paragraph(text('First')),
      paragraph(text('Second')),
      paragraph(text('Third')),
    ]);
  });

  it('turns a single newline into a line break and keeps each line as written', () => {
    expect(parsePostBody('Roses are red\n  violets are blue')).toEqual([
      paragraph(text('Roses are red'), br, text('  violets are blue')),
    ]);
  });

  it('treats CRLF and CR line endings like LF', () => {
    expect(parsePostBody('a\r\nb\r\n\r\nc\rd')).toEqual([paragraph(text('a'), br, text('b')), paragraph(text('c'), br, text('d'))]);
  });

  it('trims the source', () => {
    expect(parsePostBody('\n \n  Hello\n\nworld  \n\n')).toEqual([paragraph(text('Hello')), paragraph(text('world'))]);
  });

  it('gives no blocks for empty or whitespace-only source', () => {
    expect(parsePostBody('')).toEqual([]);
    expect(parsePostBody(' \n\t\r\n ')).toEqual([]);
  });

  it('does not interpret Markdown or HTML: it is all literal text', () => {
    const source = '# Not a heading **not bold** <b onclick="x()">hi</b> [x](javascript:alert(1)) #tag @[Ada](user:0190a3c4-0000-7000-8000-000000000001)';
    expect(parsePostBody(source)).toEqual([paragraph(text(source))]);
  });
});
