// The one place screens turn a post body into blocks for <BeaconMarkdown>.
//
// TEMPORARY fallback until `feature/content` lands: replace the body of parsePostBody with
// `return parseBeaconMarkdown(source);` (from `@beacon/core`), and delete this comment and
// the fallback below. Nobody writes a second Markdown parser: this one deliberately interprets
// no Markdown at all, so formatting, links, mentions, hashtags and raw HTML all show as
// literal text.

import type { Block, Inline } from './ast';

/**
 * The blocks for a post body. Until the real parser lands: paragraphs split on blank lines (lines
 * with only whitespace), single newlines as line breaks, and every line as written.
 */
export function parsePostBody(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').trim().split('\n');
  const blocks: Block[] = [];
  let paragraph: Inline[] = [];
  for (const line of [...lines, '']) {
    if (line.trim() !== '') {
      if (paragraph.length > 0) paragraph.push({ type: 'break' });
      paragraph.push({ type: 'text', text: line });
    } else if (paragraph.length > 0) {
      blocks.push({ type: 'paragraph', children: paragraph });
      paragraph = [];
    }
  }
  return blocks;
}
