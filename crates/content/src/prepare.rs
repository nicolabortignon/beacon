//! Rewrites a post so that pulldown-cmark parses it the way markdown-it parses it in `@beacon/core`:
//!
//! - **Line endings and NUL**, as markdown-it normalises them.
//! - **Raw HTML is text.** pulldown-cmark can't turn HTML off, so every `<` it reads as HTML (an
//!   HTML block's first line, or an inline tag) gets a backslash and the post is parsed again,
//!   until none is left. Each round can expose more HTML: an escaped HTML block becomes a
//!   paragraph whose lines may hold inline tags or start new blocks.
//! - **Bare URLs are atomic.** markdown-it's linkify rule takes a URL before emphasis, code spans
//!   and links can claim its characters. Every ASCII punctuation character inside a URL gets a
//!   backslash, so pulldown-cmark reads the URL as plain text, and the URL's position is reported
//!   so the extractor can treat it as a link.

use std::ops::Range;

use pulldown_cmark::{Event, Parser, Tag, TagEnd};

use crate::linkify::{is_url_start, url_end};

/// Rounds of HTML escaping before any HTML left is shown as raw text. One round handles a whole
/// HTML block whose lines all start with a tag, so real posts need few.
const MAX_HTML_ROUNDS: usize = 32;

pub(crate) fn options() -> pulldown_cmark::Options {
    // Single tildes become subscript, which the extractor shows as literal tildes again:
    // markdown-it only strikes through `~~text~~`.
    pulldown_cmark::Options::ENABLE_STRIKETHROUGH | pulldown_cmark::Options::ENABLE_SUBSCRIPT
}

/// A post ready for the final parse.
pub(crate) struct Prepared {
    pub(crate) source: String,
    /// Bare URLs: their position in `source` and their text as written.
    pub(crate) urls: Vec<(Range<usize>, String)>,
}

/// `\r\n` and lone `\r` become `\n`; NUL becomes U+FFFD.
pub(crate) fn normalise(source: &str) -> String {
    source
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace('\0', "\u{fffd}")
}

pub(crate) fn prepare(original: &str) -> Prepared {
    // Byte offsets in `original` of the `<` characters to escape.
    let mut escapes: Vec<usize> = Vec::new();
    let mut round = 0;
    loop {
        let (source, inserted) = insert_backslashes(original, &escapes);
        let to_original = |offset: usize| offset - inserted.partition_point(|&at| at < offset);
        let scan = scan(&source);
        if !scan.html.is_empty() && round < MAX_HTML_ROUNDS {
            escapes.extend(scan.html.into_iter().map(to_original));
            escapes.sort_unstable();
            escapes.dedup();
            round += 1;
            continue;
        }

        // URLs start in text, outside links, images and code; their extent is measured on the
        // original text, as linkify-it does.
        let mut urls: Vec<Range<usize>> = Vec::new();
        let mut covered = 0;
        for range in scan.text {
            let (start, end) = (to_original(range.start), to_original(range.end));
            for candidate in start..end {
                if candidate < covered || !matches!(original.as_bytes()[candidate], b'h' | b'H') {
                    continue;
                }
                if !is_url_start(original, candidate) {
                    continue;
                }
                if let Some(url) = url_end(original, candidate) {
                    urls.push(candidate..url);
                    covered = url;
                }
            }
        }

        let mut positions = escapes;
        for url in &urls {
            positions.extend(
                original[url.clone()]
                    .char_indices()
                    .filter(|&(_, c)| c.is_ascii_punctuation())
                    .map(|(offset, _)| url.start + offset),
            );
        }
        positions.sort_unstable();
        positions.dedup();
        let (source, _) = insert_backslashes(original, &positions);
        // A character at original offset x moves right by one for each backslash inserted before it.
        let to_final = |offset: usize| offset + positions.partition_point(|&at| at < offset);
        let urls = urls
            .into_iter()
            .map(|url| {
                (
                    to_final(url.start)..to_final(url.end),
                    original[url].to_owned(),
                )
            })
            .collect();
        return Prepared { source, urls };
    }
}

/// Inserts a backslash before each of the given byte offsets (sorted). Returns the new text and
/// the offsets of the inserted backslashes in it.
fn insert_backslashes(text: &str, positions: &[usize]) -> (String, Vec<usize>) {
    let mut output = String::with_capacity(text.len() + positions.len());
    let mut inserted = Vec::with_capacity(positions.len());
    let mut copied = 0;
    for &position in positions {
        output.push_str(&text[copied..position]);
        inserted.push(output.len());
        output.push('\\');
        copied = position;
    }
    output.push_str(&text[copied..]);
    (output, inserted)
}

struct Scan {
    /// Offsets of `<` characters that pulldown-cmark read as HTML.
    html: Vec<usize>,
    /// Text events where a bare URL may start.
    text: Vec<Range<usize>>,
}

fn scan(source: &str) -> Scan {
    let mut html = Vec::new();
    let mut text = Vec::new();
    let mut link_depth = 0_usize;
    let mut in_code_block = false;
    let mut in_html_block = false;
    // Within an HTML block: whether its lines are still being escaped, and whether one has been.
    let mut escaping_lines = false;
    let mut first_line = false;
    for (event, range) in Parser::new_ext(source, options()).into_offset_iter() {
        match event {
            Event::Start(Tag::Link { .. } | Tag::Image { .. }) => link_depth += 1,
            Event::End(TagEnd::Link | TagEnd::Image) => link_depth = link_depth.saturating_sub(1),
            Event::Start(Tag::CodeBlock(_)) => in_code_block = true,
            Event::End(TagEnd::CodeBlock) => in_code_block = false,
            Event::Start(Tag::HtmlBlock) => {
                in_html_block = true;
                escaping_lines = true;
                first_line = true;
            }
            Event::End(TagEnd::HtmlBlock) => in_html_block = false,
            Event::Html(_) if in_html_block && escaping_lines => {
                // Escape the block's first line, then each following line that also starts with
                // `<`: once escaped they're all paragraph text. Stop at any other line (it may start
                // a fence or heading that changes what follows) and after a line with a backtick
                // (a code span could continue onto the next line).
                let line = &source[range.clone()];
                let indent = line.len() - line.trim_start_matches([' ', '\t']).len();
                let rest = &line[indent..];
                if rest.starts_with('<') && (first_line || !is_autolink(rest)) {
                    html.push(range.start + indent);
                    escaping_lines = !rest.contains('`');
                } else if !rest.starts_with('<') {
                    escaping_lines = false;
                }
                first_line = false;
            }
            Event::InlineHtml(_) => {
                if let Some(offset) = source[range.clone()].find('<') {
                    html.push(range.start + offset);
                }
            }
            Event::Text(_) if link_depth == 0 && !in_code_block && !in_html_block => {
                text.push(range)
            }
            _ => {}
        }
    }
    html.sort_unstable();
    html.dedup();
    Scan { html, text }
}

/// Whether `text` starts with a CommonMark autolink, which stays a link inside a paragraph.
fn is_autolink(text: &str) -> bool {
    let Some(end) = text.find('>') else {
        return false;
    };
    let inner = &text[1..end];
    if inner.is_empty() || inner.contains(|c: char| c.is_ascii_control() || c == ' ' || c == '<') {
        return false;
    }
    if let Some((scheme, _)) = inner.split_once(':') {
        let mut chars = scheme.chars();
        if (2..=32).contains(&scheme.len())
            && chars.next().is_some_and(|c| c.is_ascii_alphabetic())
            && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'))
        {
            return true;
        }
    }
    match inner.split_once('@') {
        Some((local, domain)) => {
            !local.is_empty()
                && local
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || ".!#$%&'*+/=?^_`{|}~-".contains(c))
                && !domain.is_empty()
                && domain.split('.').all(|label| {
                    (1..=63).contains(&label.len())
                        && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
                        && !label.starts_with('-')
                        && !label.ends_with('-')
                })
        }
        None => false,
    }
}
