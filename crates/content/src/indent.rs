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

/// A label alone (see [`label_alone_end`]).
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct LabelAlone {
    /// The byte offset of its `[` on its first line.
    pub(crate) bracket: usize,
    /// The number of the line where it ends.
    pub(crate) close: usize,
    /// Whether a list marker comes right before it, so that it starts a list item.
    pub(crate) item: bool,
}

/// If `lines[open]`, after its block prefix (spaces, tabs, `>` and list markers), starts a link
/// definition's label that ends with `]:` and nothing after it, so that its destination comes on
/// the next line: where it is. The label can go on over later lines, each read after its spaces,
/// tabs and `>`, up to a blank one. It needs a character other than a space or tab, and no
/// unescaped bracket. The same as `labelAlone` in `packages/core/src/markdown/indent.ts`.
pub(crate) fn label_alone_end(lines: &[&str], open: usize) -> Option<LabelAlone> {
    let mut line = lines.get(open)?.as_bytes();
    let mut index = 0;
    let mut item = false;
    loop {
        match line.get(index) {
            Some(b' ' | b'\t') => index += 1,
            Some(b'>') => {
                index += 1;
                item = false;
            }
            Some(_) => match list_marker_length(&line[index..]) {
                0 => break,
                marker => {
                    index += marker;
                    item = true;
                }
            },
            None => return None,
        }
    }
    let bracket = index;
    if line.get(bracket) != Some(&b'[') {
        return None;
    }
    let mut close = open;
    let mut text = false;
    index += 1;
    loop {
        if index >= line.len() {
            close += 1;
            line = lines.get(close)?.as_bytes();
            index = line
                .iter()
                .position(|byte| !matches!(byte, b' ' | b'\t' | b'>'))?;
        }
        match line[index] {
            b']' => break,
            b'[' => return None,
            b'\\' if index + 1 < line.len() => index += 1,
            b' ' | b'\t' => {
                index += 1;
                continue;
            }
            _ => {}
        }
        text = true;
        index += 1;
    }
    let rest = &line[index + 1..];
    let alone = text
        && rest.first() == Some(&b':')
        && rest[1..].iter().all(|&byte| matches!(byte, b' ' | b'\t'));
    alone.then_some(LabelAlone {
        bracket,
        close,
        item,
    })
}

/// The column of `line[index]`, with tab stops every 4 columns from the start of the line.
pub(crate) fn column_of(line: &[u8], index: usize) -> usize {
    line.iter().take(index).fold(0, |column, &byte| {
        if byte == b'\t' {
            column + 4 - column % 4
        } else {
            column + 1
        }
    })
}

/// Whether `line`, read as `read`, starts a block nested where a label alone whose `[` is at
/// `column`, on a line with `quote_markers` quote markers, goes on: with as many quote markers,
/// and its text from that column to 3 columns past it, such as a nested list. Both engines read
/// such a block as ending the label's paragraph, so the label is text and hides nothing. The same
/// as `nestsUnderLabel` in `packages/core/src/markdown/indent.ts`.
pub(crate) fn nests_under_label(
    line: &[u8],
    read: &ContinuationLine,
    column: usize,
    quote_markers: usize,
) -> bool {
    if read.quote_markers != quote_markers || !starts_a_block(&line[read.text_start..]) {
        return false;
    }
    let text_column = column_of(line, read.text_start);
    text_column >= column && text_column < column + 4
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
    fn finds_a_label_alone_after_the_block_prefix() {
        for (post, expected) in [
            ("[r]:", Some((0, 0))),
            (">> [r]:  \t", Some((3, 0))),
            ("> - 12) [ a b ]:", Some((8, 0))),
            ("-\t>[r]:", Some((3, 0))),
            ("    [r]:", Some((4, 0))),
            ("[\\]]:", Some((0, 0))),
            ("[a\\[b]:", Some((0, 0))),
            ("[\u{e9}]:", Some((0, 0))),
            ("[r\n]:\nx", Some((0, 1))),
            (">> [\n>>  r\n> ]: \n/u", Some((3, 2))),
            ("[r]: /a", None),
            ("[r]", None),
            ("[r] :", None),
            ("[ \t]:", None),
            ("[]:", None),
            ("[\n]:", None),
            ("[a[b]:", None),
            ("[a\\]:", None),
            ("[a\n\nb]:", None),
            ("[a\n>>\nb]:", None),
            ("[a\n[b]:", None),
            ("[a", None),
            ("x [r]:", None),
            ("-[r]:", None),
            ("1234567890. [r]:", None),
            ("", None),
        ] {
            let lines: Vec<&str> = post.split('\n').collect();
            let found = label_alone_end(&lines, 0).map(|label| (label.bracket, label.close));
            assert_eq!(found, expected, "{post:?}");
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
