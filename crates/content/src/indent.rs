//! Lines that continue a paragraph in CommonMark but that markdown-it may read as code.
//!
//! In a paragraph inside nested block quotes or a list item, markdown-it 15.3 checks whether a
//! line interrupts the paragraph against the wrong indentation: a line an outer quote has already
//! taken as a lazy continuation counts as indented -1 (`state.sCount[nextLine] = -1`), and a line
//! less indented than the list item counts from the item's content. So a line indented 4 or more
//! columns that starts like a list item, quote, fence, heading or thematic break can end the
//! paragraph and the blocks around it, and then reads as indented code. CommonMark, and
//! pulldown-cmark with it, keeps it as text of the paragraph.
//!
//! `packages/core/src/markdown/indent.ts` reads lines the same way for the clients.

use crate::prepare::list_marker_length;

/// A line that continues a paragraph, heading or link definition, read after its block quote
/// markers.
pub(crate) struct ContinuationLine {
    /// How many block quote markers it starts with.
    pub(crate) quote_markers: usize,
    /// Whether 4 or more columns of whitespace follow them, and then the start of a list item,
    /// block quote, fenced code block, ATX heading or thematic break.
    pub(crate) indented_block_start: bool,
    /// The byte offset of the first character after the markers and that whitespace.
    pub(crate) text_start: usize,
}

impl ContinuationLine {
    /// Whether the line is ambiguous in a block inside `quotes` block quotes and `items` list
    /// items. Without a list item around, it must miss at least two of the quotes: when only the
    /// innermost misses it, markdown-it reads it as CommonMark does.
    pub(crate) fn is_ambiguous(&self, quotes: usize, items: usize) -> bool {
        self.indented_block_start && (items > 0 || self.quote_markers + 2 <= quotes)
    }
}

/// Reads `line` (without its newline) as CommonMark matches block quote markers: up to 3 columns
/// of indentation, a `>`, and one optional space that belongs to the marker. Tab stops are every 4
/// columns from the start of the line. List items aren't taken into account, so a marker that a
/// list item indents by 4 or more columns counts as text.
pub(crate) fn read_continuation_line(line: &[u8]) -> ContinuationLine {
    let mut quote_markers = 0;
    let mut index = 0;
    // The column of `line[index]`, and the column where the text after the last marker starts.
    let mut column = 0_usize;
    let mut content = 0_usize;
    loop {
        let mut next = index;
        let mut next_column = column;
        while let Some(&byte) = line.get(next) {
            match byte {
                b' ' => next_column += 1,
                b'\t' => next_column += 4 - next_column % 4,
                _ => break,
            }
            next += 1;
        }
        let indent = next_column.saturating_sub(content);
        if line.get(next) == Some(&b'>') && indent <= 3 {
            quote_markers += 1;
            index = next + 1;
            column = next_column + 1;
            content = column;
            match line.get(index) {
                Some(b' ') => {
                    index += 1;
                    column += 1;
                    content = column;
                }
                // The marker takes the tab's first column; the rest is indentation.
                Some(b'\t') => content = column + 1,
                _ => {}
            }
            continue;
        }
        return ContinuationLine {
            quote_markers,
            indented_block_start: indent >= 4 && starts_a_block(&line[next..]),
            text_start: next,
        };
    }
}

/// Whether `text` starts like a list item, block quote, fenced code block, ATX heading or
/// thematic break: the blocks markdown-it lets interrupt a paragraph (raw HTML is off).
fn starts_a_block(text: &[u8]) -> bool {
    let blank_or_end = |at: usize| matches!(text.get(at), None | Some(b' ' | b'\t'));
    match text.first() {
        Some(b'>') => true,
        Some(b'`' | b'~') => text.len() >= 3 && text[1] == text[0] && text[2] == text[0],
        Some(b'#') => {
            let hashes = text.iter().take_while(|&&byte| byte == b'#').count();
            hashes <= 6 && blank_or_end(hashes)
        }
        Some(&mark @ (b'*' | b'-' | b'_')) => {
            list_marker_length(text) > 0
                || (text.iter().filter(|&&byte| byte == mark).count() >= 3
                    && text
                        .iter()
                        .all(|&byte| matches!(byte, b' ' | b'\t') || byte == mark))
        }
        Some(_) => list_marker_length(text) > 0,
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_quote_markers_as_commonmark_matches_them() {
        for (line, markers) in [
            ("x", 0),
            ("> x", 1),
            (">>x", 2),
            ("   > > x", 2),
            ("    > x", 0),
            (">     > x", 1),
            (">    > x", 2),
            ("\t> x", 0),
        ] {
            assert_eq!(
                read_continuation_line(line.as_bytes()).quote_markers,
                markers,
                "{line:?}"
            );
        }
    }

    #[test]
    fn finds_block_starts_indented_4_columns_past_the_quote_markers() {
        for (line, expected) in [
            ("    - there", true),
            ("    * x", true),
            ("    + x", true),
            ("    -", true),
            ("    3. x", true),
            ("    123456789) x", true),
            ("    1234567890) x", false),
            ("    > x", true),
            ("    ```", true),
            ("    ~~~ x", true),
            ("    ``", false),
            ("    # h", true),
            ("    ###### h", true),
            ("    ####### h", false),
            ("    #h", false),
            ("    ***", true),
            ("    _ _ _", true),
            ("    __", false),
            ("    -- x", false),
            ("    x", false),
            ("   - x", false),
            ("\t- x", true),
            ("  \t- x", true),
            (">     - x", true),
            (">    - x", false),
            ("> >     # x", true),
            (">\t    - x", true),
            ("        - x", true),
            ("    =====", false),
            ("    ", false),
        ] {
            assert_eq!(
                read_continuation_line(line.as_bytes()).indented_block_start,
                expected,
                "{line:?}"
            );
        }
    }
}
