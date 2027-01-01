// Lines indented 4 or more columns that CommonMark reads as text of a paragraph, where a writer
// most likely meant a list item, quote, fence, heading or break, and where markdown-it 15.3 can
// read code instead (see BeaconMarkdownExtract.ambiguousIndentLine). The server refuses such a
// post: crates/content/src/indent.rs applies the same line rule to pulldown-cmark's paragraphs
// and link definitions, so both report the same line.

import type { MarkdownIt, Token } from 'markdown-it';
import { listMarkerLength } from './text';

/** A line that continues a paragraph, heading or link definition, read after its quote markers. */
export interface ContinuationLine {
  /** How many block quote markers it starts with. */
  quoteMarkers: number;
  /**
   * Whether 4 or more columns of whitespace follow them, and then the start of a list item, block
   * quote, fenced code block, ATX heading or thematic break.
   */
  indentedBlockStart: boolean;
  /** The index of the first character after the markers and that whitespace. */
  textStart: number;
  /** How many columns that whitespace takes. */
  indent: number;
}

/**
 * Reads `line` (without its line ending) as CommonMark matches block quote markers: up to 3
 * columns of indentation, a `>`, and one optional space that belongs to the marker. Tab stops are
 * every 4 columns from the start of the line. List items aren't taken into account, so a marker
 * that a list item indents by 4 or more columns counts as text. The same as
 * `read_continuation_line` in crates/content/src/indent.rs.
 */
export function readContinuationLine(line: string): ContinuationLine {
  let quoteMarkers = 0;
  let index = 0;
  // The column of `line[index]`, and the column where the text after the last marker starts.
  let column = 0;
  let content = 0;
  for (;;) {
    let next = index;
    let nextColumn = column;
    for (; next < line.length; next++) {
      const unit = line.charCodeAt(next);
      if (unit === 0x20) nextColumn++;
      else if (unit === 0x09) nextColumn += 4 - (nextColumn % 4);
      else break;
    }
    const indent = Math.max(0, nextColumn - content);
    if (line.charCodeAt(next) === 0x3e && indent <= 3) {
      quoteMarkers++;
      index = next + 1;
      column = nextColumn + 1;
      content = column;
      const after = line.charCodeAt(index);
      if (after === 0x20) {
        index++;
        column++;
        content = column;
      } else if (after === 0x09) {
        // The marker takes the tab's first column; the rest is indentation.
        content = column + 1;
      }
      continue;
    }
    return { quoteMarkers, indentedBlockStart: indent >= 4 && startsABlock(line, next), textStart: next, indent };
  }
}

/**
 * Whether `line` from `at` starts like a list item, block quote, fenced code block, ATX heading or
 * thematic break: the blocks markdown-it lets interrupt a paragraph (raw HTML is off).
 */
function startsABlock(line: string, at: number): boolean {
  if (at >= line.length) return false;
  const first = line.charAt(at);
  switch (first) {
    case '>':
      return true;
    case '`':
    case '~':
      return line.charAt(at + 1) === first && line.charAt(at + 2) === first;
    case '#': {
      let hashes = 0;
      while (line.charAt(at + hashes) === '#') hashes++;
      const after = line.charAt(at + hashes);
      return hashes <= 6 && (after === '' || after === ' ' || after === '\t');
    }
    case '*':
    case '-':
    case '_': {
      if (listMarkerLength(line, at, line.length) > 0) return true;
      let marks = 0;
      for (let index = at; index < line.length; index++) {
        const char = line.charAt(index);
        if (char === first) marks++;
        else if (char !== ' ' && char !== '\t') return false;
      }
      return marks >= 3;
    }
    default:
      return listMarkerLength(line, at, line.length) > 0;
  }
}

/**
 * Whether a line read as `read`, in a block inside `quotes` block quotes and `items` list items,
 * is ambiguous. Without a list item around, it must miss at least two of the quotes: when only the
 * innermost misses it, markdown-it reads it as CommonMark does.
 */
function isAmbiguous(read: ContinuationLine, quotes: number, items: number): boolean {
  return read.indentedBlockStart && (items > 0 || read.quoteMarkers + 2 <= quotes);
}

/**
 * The 0-based number of the first ambiguous line of a paragraph or heading inside `quotes` block
 * quotes and `items` list items, or null. Its first line counts only when the paragraph starts at
 * its text, as after a link definition, where CommonMark continues the definition's paragraph;
 * otherwise it holds the markers that opened the block, such as a list marker or an ATX heading's
 * `#`.
 */
function ambiguousParagraphLine(token: Token, inline: Token | undefined, quotes: number, items: number, lines: string[]): number | null {
  if (token.map === null) return null;
  const [start, end] = token.map;
  // A setext heading's map includes its underline.
  const last = token.markup === '=' || token.markup === '-' ? end - 1 : end;
  for (let line = start; line < last; line++) {
    const source = lines[line] ?? '';
    const read = readContinuationLine(source);
    if (!isAmbiguous(read, quotes, items)) continue;
    if (line === start) {
      const firstLine = (inline?.content ?? '').split('\n')[0] ?? '';
      if (source.slice(read.textStart).trimEnd() !== firstLine.trimEnd()) continue;
    }
    return line;
  }
  return null;
}

/**
 * The 0-based number of the first ambiguous line after the first of a link definition inside
 * `quotes` block quotes and `items` list items, or null. CommonMark reads a definition as part of
 * a paragraph while it parses blocks, so a destination or title on a later line continues that
 * paragraph. markdown-it 15.3 can refuse such a line and show it as code.
 */
function ambiguousDefinitionLine(token: Token, quotes: number, items: number, lines: string[]): number | null {
  if (token.map === null) return null;
  const [start, end] = token.map;
  for (let line = start + 1; line < end; line++) {
    if (isAmbiguous(readContinuationLine(lines[line] ?? ''), quotes, items)) return line;
  }
  return null;
}

/** `[label]:` alone: a paragraph that markdown-it ended before a definition's destination. */
const DEFINITION_START = /^\[((?:[^\\[\]]|\\[\s\S])+)\]:/;

/** Whether `line` from `at` holds a definition's destination and maybe its title, and nothing else. */
function completesDefinition(line: string, at: number, md: MarkdownIt): boolean {
  const skipSpaces = (from: number) => {
    while (line[from] === ' ' || line[from] === '\t') from++;
    return from;
  };
  const destination = md.helpers.parseLinkDestination(line, skipSpaces(at), line.length);
  if (!destination.ok) return false;
  const titleStart = skipSpaces(destination.pos);
  if (titleStart === line.length) return true;
  const title = md.helpers.parseLinkTitle(line, titleStart, line.length);
  return title.ok && skipSpaces(title.pos) === line.length;
}

/** The label of `[label]:` alone on `text`, normalised as markdown-it does, or null. */
function labelAlone(text: string, md: MarkdownIt): string | null {
  const start = DEFINITION_START.exec(text);
  if (start?.[1] === undefined || text.slice(start[0].length).trim() !== '') return null;
  return md.utils.normalizeReference(start[1]);
}

/**
 * Whether a paragraph markdown-it read as `content`, ended by indented code whose first line is
 * `line`, is a later definition of a label already defined (one of `labels`) for CommonMark:
 * `[label]:` alone, then a destination and maybe a title on that next line. CommonMark, and so the
 * server, ignores every later definition of a label.
 */
function isLaterDefinition(content: string, line: string, labels: Set<string>, md: MarkdownIt): boolean {
  const label = labelAlone(content, md);
  return label !== null && labels.has(label) && completesDefinition(line, 0, md);
}

/**
 * The 0-based number of the first ambiguous line of what CommonMark goes on with from line `from`,
 * inside `quotes` block quotes and `items` list items, after a later definition, or null. Its lines
 * are lazy, whatever blocks markdown-it makes of them, up to a blank line, a line with more quote
 * markers or one that starts a block less than 4 columns in. More definitions can come first: a
 * later one is skipped, and the line after a first one's `[label]:` is read with the line rule, as
 * the server reads it. What follows them is the paragraph.
 */
function ambiguousLazyLine(
  from: number,
  quotes: number,
  items: number,
  lines: string[],
  labels: Set<string>,
  md: MarkdownIt,
): number | null {
  const lazy = (line: number) => {
    const source = lines[line];
    if (source === undefined || source.trim() === '') return null;
    const read = readContinuationLine(source);
    if (read.quoteMarkers > quotes || (read.indent < 4 && startsABlock(source, read.textStart))) return null;
    return { source, read };
  };
  let definitions = true;
  for (let line = from; ; line++) {
    const current = lazy(line);
    if (current === null) return null;
    const text = current.source.slice(current.read.textStart);
    if (definitions) {
      const label = labelAlone(text, md);
      const next = label === null ? null : lazy(line + 1);
      if (label !== null && next !== null && completesDefinition(next.source, next.read.textStart, md)) {
        if (!labels.has(label) && isAmbiguous(next.read, quotes, items)) return line + 1;
        labels.add(label);
        line++;
        continue;
      }
      const start = DEFINITION_START.exec(text);
      if (start?.[1] !== undefined && completesDefinition(text, start[0].length, md)) {
        labels.add(md.utils.normalizeReference(start[1]));
        continue;
      }
      definitions = false;
    }
    if (isAmbiguous(current.read, quotes, items)) return line;
  }
}

/**
 * The 1-based line extractBeaconMarkdown reports as ambiguousIndentLine, or null: the first line
 * any of these finds.
 * - A line of a paragraph or heading inside a block quote or list item that continues it with 4 or
 *   more columns of whitespace after its quote markers before what starts a list item, quote,
 *   fence, ATX heading or break (see ambiguousParagraphLine). It's the server's rule, applied to
 *   the paragraphs markdown-it finds.
 * - A later line of a link definition there, read the same way (see ambiguousDefinitionLine).
 *   pulldown-cmark, on the server, keeps only the first definition of a label, so later ones are
 *   skipped, as there.
 * - The first line of an indented code block that starts on the line right after a paragraph or a
 *   link definition, with no blank line and no new quote or list item between them. CommonMark
 *   never allows that: a definition belongs to a paragraph there, and indented code can't
 *   interrupt a paragraph. So markdown-it ended a paragraph that CommonMark continues, and the
 *   server reads that line as the paragraph's. Except when that paragraph is `[label]:` alone
 *   and the line completes a later definition of a label (see isLaterDefinition): CommonMark and
 *   the server ignore it, so only the paragraph that follows it is read, with the line rule, as
 *   far as CommonMark continues it (see ambiguousLazyLine).
 *
 * The parser keeps markdown-it's `reference_definition` tokens for this.
 */
export function ambiguousIndentLine(tokens: Token[], source: string, md: MarkdownIt): number | null {
  let lines: string[] | undefined;
  const sourceLines = () => {
    // As markdown-it normalises the source before reading it.
    lines ??= source.replace(/\r\n?/g, '\n').replace(/\0/g, '\uFFFD').split('\n');
    return lines;
  };
  const labels = new Set<string>();
  let quotes = 0;
  let items = 0;
  // Where the last paragraph, definition, heading, code block or break ended, and whether it was a
  // paragraph or a definition.
  let leafEnd = -1;
  let afterParagraph = false;
  let containerStart = -1;
  // The last paragraph, while it's the last leaf: its text and the blocks around it.
  let paragraph: { content: string; quotes: number; items: number } | null = null;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === undefined) continue;
    switch (token.type) {
      case 'blockquote_open':
        quotes++;
        break;
      case 'blockquote_close':
        quotes--;
        break;
      case 'list_item_open':
        items++;
        break;
      case 'list_item_close':
        items--;
        break;
      default:
        break;
    }
    if (token.map === null) continue;
    const [start, end] = token.map;
    let found: number | null = null;
    switch (token.type) {
      case 'code_block':
        if (start === leafEnd && afterParagraph && start !== containerStart) {
          const firstLine = token.content.split('\n')[0] ?? '';
          if (paragraph === null || !isLaterDefinition(paragraph.content, firstLine, labels, md)) return start + 1;
          found = ambiguousLazyLine(start + 1, paragraph.quotes, paragraph.items, sourceLines(), labels, md);
        }
        leafEnd = end;
        afterParagraph = false;
        paragraph = null;
        break;
      case 'reference_definition': {
        const label = String((token.meta as { label?: unknown } | null)?.label ?? '');
        if (quotes + items > 0 && !labels.has(label)) found = ambiguousDefinitionLine(token, quotes, items, sourceLines());
        labels.add(label);
        leafEnd = end;
        afterParagraph = true;
        paragraph = null;
        break;
      }
      case 'paragraph_open':
      case 'heading_open':
        if (quotes + items > 0) found = ambiguousParagraphLine(token, tokens[index + 1], quotes, items, sourceLines());
        leafEnd = end;
        afterParagraph = token.type === 'paragraph_open';
        paragraph = afterParagraph ? { content: tokens[index + 1]?.content ?? '', quotes, items } : null;
        break;
      case 'fence':
      case 'hr':
        leafEnd = end;
        afterParagraph = false;
        paragraph = null;
        break;
      default:
        if (token.nesting === 1) containerStart = start;
    }
    if (found !== null) return found + 1;
  }
  return null;
}
