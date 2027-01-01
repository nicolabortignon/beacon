// Lines indented 4 or more columns that CommonMark reads as text of a paragraph, where a writer
// most likely meant a list item, quote, fence, heading or break, and where markdown-it 15.3 can
// read code instead (see BeaconMarkdownExtract.ambiguousIndentLine). The server refuses such a
// post: crates/content/src/indent.rs applies the same line rule to pulldown-cmark's paragraphs
// and link definitions, so both report the same line.

import type { Token } from 'markdown-it';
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
    return { quoteMarkers, indentedBlockStart: indent >= 4 && startsABlock(line, next), textStart: next };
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

/**
 * A label alone (see labelAlone): where its `[` is on its first line, the line where it ends, and
 * whether a list marker comes right before it, so that it starts a list item.
 */
interface LabelAlone {
  bracket: number;
  close: number;
  item: boolean;
}

/**
 * If `lines[open]`, after its block prefix (spaces, tabs, `>` and list markers), starts a link
 * definition's label that ends with `]:` and nothing after it, so that its destination comes on
 * the next line, where its `[` is and the number of the line where the label ends; otherwise null.
 * The label can go on over later lines, each read after its spaces, tabs and `>`, up to a blank
 * one. It needs a character other than a space or tab, and no unescaped bracket. The same as
 * `label_alone_end` in crates/content/src/indent.rs.
 */
function labelAlone(lines: string[], open: number): LabelAlone | null {
  let line = lines[open] ?? '';
  let index = 0;
  let item = false;
  for (;;) {
    const unit = line.charCodeAt(index);
    if (unit === 0x20 || unit === 0x09) index++;
    else if (unit === 0x3e) {
      index++;
      item = false;
    } else {
      const marker = listMarkerLength(line, index, line.length);
      if (marker === 0) break;
      index += marker;
      item = true;
    }
  }
  if (line.charAt(index) !== '[') return null;
  const bracket = index;
  let close = open;
  let text = false;
  for (index++; ; index++) {
    if (index >= line.length) {
      close++;
      if (close >= lines.length) return null;
      line = lines[close] ?? '';
      index = 0;
      while (index < line.length && ' \t>'.includes(line.charAt(index))) index++;
      if (index >= line.length) return null;
    }
    const char = line.charAt(index);
    if (char === ']') break;
    if (char === '[') return null;
    if (char === '\\' && index + 1 < line.length) index++;
    else if (char === ' ' || char === '\t') continue;
    text = true;
  }
  if (!text || line.charAt(index + 1) !== ':') return null;
  for (index += 2; index < line.length; index++) {
    const char = line.charAt(index);
    if (char !== ' ' && char !== '\t') return null;
  }
  return { bracket, close, item };
}

/** The column of `line[index]`, with tab stops every 4 columns from the start of the line. */
function columnOf(line: string, index: number): number {
  let column = 0;
  for (let at = 0; at < index && at < line.length; at++) column = line.charCodeAt(at) === 0x09 ? column + 4 - (column % 4) : column + 1;
  return column;
}

/**
 * Whether `line`, read as `read`, starts a block nested where a label alone whose `[` is at
 * `column`, on a line with `quoteMarkers` quote markers, goes on: with as many quote markers, and
 * its text from that column to 3 columns past it, such as a nested list. Both engines read such a
 * block as ending the label's paragraph, so the label is text and hides nothing. The same as
 * `nests_under_label` in crates/content/src/indent.rs.
 */
function nestsUnderLabel(line: string, read: ContinuationLine, column: number, quoteMarkers: number): boolean {
  if (read.quoteMarkers !== quoteMarkers || !startsABlock(line, read.textStart)) return false;
  const textColumn = columnOf(line, read.textStart);
  return textColumn >= column && textColumn < column + 4;
}

/** Whether `line` holds nothing but spaces, tabs and quote markers. */
function isBlank(line: string): boolean {
  return /^[ \t>]*$/.test(line);
}

/**
 * The 0-based number of the first ambiguous line inside `quotes` block quotes and `items` list
 * items after a line from `start` to `end` that starts a label alone (see labelAlone), up to the
 * line after the label, or null. A line that nests under the label (see nestsUnderLabel) doesn't
 * count when the label starts a list item or a paragraph after a blank line: one that continues a
 * paragraph, as a later definition can, may be lazy, less indented than its list item, where
 * markdown-it measures the next line wrongly.
 */
function ambiguousLineAfterLabel(start: number, end: number, quotes: number, items: number, lines: string[]): number | null {
  for (let open = start; open < end; open++) {
    const label = labelAlone(lines, open);
    if (label === null) continue;
    const first = lines[open] ?? '';
    const column = columnOf(first, label.bracket);
    const quoteMarkers = readContinuationLine(first).quoteMarkers;
    const starts = label.item || open === 0 || isBlank(lines[open - 1] ?? '');
    for (let line = open + 1; line <= label.close + 1; line++) {
      const text = lines[line] ?? '';
      const read = readContinuationLine(text);
      if (isAmbiguous(read, quotes, items) && !(starts && nestsUnderLabel(text, read, column, quoteMarkers))) return line;
    }
  }
  return null;
}

/** The smaller of two line numbers, either of which may be missing. */
function firstLine(one: number | null, other: number | null): number | null {
  return one === null ? other : other === null ? one : Math.min(one, other);
}

/**
 * The 1-based line extractBeaconMarkdown reports as ambiguousIndentLine, or null: the first line
 * any of these finds.
 * - A line of a paragraph or heading inside a block quote or list item that continues it with 4 or
 *   more columns of whitespace after its quote markers before what starts a list item, quote,
 *   fence, ATX heading or break (see ambiguousParagraphLine). It's the server's rule, applied to
 *   the paragraphs markdown-it finds.
 * - A later line of the first link definition of a label there, read the same way (see
 *   ambiguousDefinitionLine). pulldown-cmark, on the server, keeps only that one.
 * - A line after one that starts a link label alone there, `[label]:` with nothing after it, in a
 *   paragraph, heading or any link definition, up to the line after the label, read the same way
 *   unless it starts a block nested under the label (see ambiguousLineAfterLabel). The server
 *   reads every such line, whether it defines a label or not, so it needs no definitions
 *   pulldown-cmark drops. A later definition's destination that markdown-it shows as code would
 *   hide what follows.
 * - The first line of an indented code block that starts on the line right after a paragraph or a
 *   link definition, with no blank line and no new quote or list item between them. CommonMark
 *   never allows that: a definition belongs to a paragraph there, and indented code can't
 *   interrupt a paragraph. So markdown-it ended a paragraph that CommonMark continues, and the
 *   server reads that line as the paragraph's.
 *
 * The parser keeps markdown-it's `reference_definition` tokens for this.
 */
export function ambiguousIndentLine(tokens: Token[], source: string): number | null {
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
        if (start === leafEnd && afterParagraph && start !== containerStart) return start + 1;
        leafEnd = end;
        afterParagraph = false;
        break;
      case 'reference_definition': {
        const label = String((token.meta as { label?: unknown } | null)?.label ?? '');
        if (quotes + items > 0) {
          const lines = sourceLines();
          const first = labels.has(label) ? null : ambiguousDefinitionLine(token, quotes, items, lines);
          found = firstLine(first, ambiguousLineAfterLabel(start, end, quotes, items, lines));
        }
        labels.add(label);
        leafEnd = end;
        afterParagraph = true;
        break;
      }
      case 'paragraph_open':
      case 'heading_open':
        if (quotes + items > 0) {
          const lines = sourceLines();
          found = firstLine(ambiguousParagraphLine(token, tokens[index + 1], quotes, items, lines), ambiguousLineAfterLabel(start, end, quotes, items, lines));
        }
        leafEnd = end;
        afterParagraph = token.type === 'paragraph_open';
        break;
      case 'fence':
      case 'hr':
        leafEnd = end;
        afterParagraph = false;
        break;
      default:
        if (token.nesting === 1) containerStart = start;
    }
    if (found !== null) return found + 1;
  }
  return null;
}
