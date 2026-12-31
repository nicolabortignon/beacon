//! Rewrites a post so that pulldown-cmark parses it the way markdown-it parses it in `@beacon/core`:
//!
//! - **Line endings and NUL**, as markdown-it normalises them.
//! - **Raw HTML is text.** pulldown-cmark can't turn HTML off. Every `<` it reads as HTML (an HTML
//!   block's first lines, or an inline tag) gets [`MARKER`] right after it, which no tag can
//!   contain. The extractor removes the markers from everything it reads, code included.
//! - **Bare URLs are atomic.** markdown-it's linkify rule takes a URL before emphasis, code spans
//!   and links can claim its characters. Every ASCII punctuation character inside a URL becomes
//!   `%`, which means nothing to CommonMark, so pulldown-cmark reads the URL as plain text. The
//!   extractor puts the URL as written in its place.
//!
//! Both rewrites change how the rest of the post parses: a neutralised HTML block becomes a
//! paragraph whose lines may hold tags or start new blocks, and a URL whose backtick or bracket no
//! longer counts can uncover text holding more URLs or HTML. So the post is parsed again after
//! each round, until a round finds nothing new. Rounds only add rewrites, so they end, and a bound
//! keeps adversarial input fast.

use std::ops::Range;

use pulldown_cmark::{Event, Parser, Tag, TagEnd};

use crate::linkify::{UrlRule, url_end, url_rule_at};

/// Placed right after a `<` that pulldown-cmark would read as HTML. As a control character
/// between `<` and a tag name it changes nothing else about the parse. The extractor drops every
/// U+0001, so one written in a post is dropped too; posts have no use for control characters.
pub(crate) const MARKER: char = '\u{1}';

/// Rounds of rewriting before the result is used as it stands; any HTML left is then shown as raw
/// text. One round handles every URL visible at that point and a whole HTML block whose lines all
/// start with a tag, so real posts need one or two.
const MAX_ROUNDS: usize = 32;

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
    // Offsets in `original` of the `<` characters that get a marker, and the bare URLs found so
    // far. Both stay sorted, and URLs never overlap.
    let mut html: Vec<usize> = Vec::new();
    let mut urls: Vec<Range<usize>> = Vec::new();
    for _ in 0..MAX_ROUNDS {
        let source = rewrite(original, &html, &urls);
        let scan = scan(&source, &html);
        let known = html.len();
        html.extend(scan.html);
        html.sort_unstable();
        html.dedup();
        // HTML first: neutralising it can join lines into a paragraph, and so turn text where a
        // URL seemed to start into a link destination.
        if html.len() > known {
            continue;
        }
        // Then URLs in the text, and only once those are settled URLs in image descriptions:
        // a URL can take the `!` that made an image.
        let mut found = find_urls(original, &scan.text, &urls, false);
        if found.is_empty() {
            found = find_urls(original, &scan.text, &urls, true);
        }
        if found.is_empty() {
            return finish(original, source, &html, urls);
        }
        urls.extend(found);
        urls.sort_unstable_by_key(|url| url.start);
    }
    let source = rewrite(original, &html, &urls);
    finish(original, source, &html, urls)
}

/// `original` with ASCII punctuation inside `urls` replaced by `%`, which keeps every offset, and
/// a marker after each `<` at the offsets in `html`.
fn rewrite(original: &str, html: &[usize], urls: &[Range<usize>]) -> String {
    let mut output = String::with_capacity(original.len() + html.len());
    let (mut next_html, mut next_url) = (0, 0);
    for (offset, c) in original.char_indices() {
        while urls.get(next_url).is_some_and(|url| url.end <= offset) {
            next_url += 1;
        }
        let in_url = urls.get(next_url).is_some_and(|url| url.start <= offset);
        output.push(if in_url && c.is_ascii_punctuation() {
            '%'
        } else {
            c
        });
        if html.get(next_html) == Some(&offset) {
            output.push(MARKER);
            next_html += 1;
        }
    }
    output
}

/// Moves the URLs to their place in the rewritten source: each marker before a URL shifts it.
fn finish(original: &str, source: String, html: &[usize], urls: Vec<Range<usize>>) -> Prepared {
    let to_source = |offset: usize| offset + html.partition_point(|&at| at < offset);
    let urls = urls
        .into_iter()
        .map(|url| {
            let text = original.get(url.clone()).unwrap_or_default().to_owned();
            (to_source(url.start)..to_source(url.end), text)
        })
        .collect();
    Prepared { source, urls }
}

/// New bare URLs that start in the runs of text, measured on the original text as linkify-it
/// measures it. markdown-it's inline rule takes its URLs first, while inline content is parsed.
/// The core rule then only sees the text tokens left, which end at the next URL or escape, and
/// never looks inside images. `in_images` picks the runs inside images or the others.
fn find_urls(
    original: &str,
    runs: &[Run],
    known: &[Range<usize>],
    in_images: bool,
) -> Vec<Range<usize>> {
    let bytes = original.as_bytes();
    let mut candidates = Vec::new();
    for run in runs.iter().filter(|run| run.in_image == in_images) {
        for at in run.range.clone() {
            if matches!(bytes.get(at), Some(b'h' | b'H'))
                && let Some(rule) = url_rule_at(original, at)
                && (rule == UrlRule::Inline || !run.in_image)
            {
                candidates.push((at, run.range.end, rule));
            }
        }
    }
    candidates.sort_unstable_by_key(|&(at, ..)| at);

    let mut found = Vec::new();
    let mut covered = 0;
    for &(at, _, rule) in &candidates {
        if rule != UrlRule::Inline || at < covered || inside(known, at) {
            continue;
        }
        // A URL that would run into one found in an earlier round is left out, so rounds only add.
        if let Some(end) = url_end(original, at, original.len(), rule)
            && end <= next_start(known, at)
        {
            found.push(at..end);
            covered = end;
            if changes_what_follows(&original[at..end]) {
                return found;
            }
        }
    }

    let mut taken: Vec<Range<usize>> = known.iter().chain(&found).cloned().collect();
    taken.sort_unstable_by_key(|url| url.start);
    let mut covered = 0;
    for &(at, run_end, rule) in &candidates {
        if rule != UrlRule::Core || at < covered || inside(&taken, at) {
            continue;
        }
        let limit = token_end(original, at, run_end.min(next_start(&taken, at)));
        if let Some(end) = url_end(original, at, limit, rule) {
            found.push(at..end);
            covered = end;
            if changes_what_follows(&original[at..end]) {
                break;
            }
        }
    }
    found
}

/// Whether making `url` plain text can change how the text after it parses, and so where later
/// URLs may start: a final `\\` no longer escapes the next character, a final `!` no longer
/// makes an image of a following `[`, and backticks and brackets no longer pair with ones after
/// the URL. URLs after such a URL wait for the next round.
fn changes_what_follows(url: &str) -> bool {
    url.ends_with(['\\', '!']) || url.contains(['`', '[', ']'])
}

/// Whether `offset` is inside one of the sorted, disjoint `urls`.
fn inside(urls: &[Range<usize>], offset: usize) -> bool {
    let index = urls.partition_point(|url| url.end <= offset);
    urls.get(index).is_some_and(|url| url.start <= offset)
}

/// Where the first of the sorted `urls` that starts after `offset` starts.
fn next_start(urls: &[Range<usize>], offset: usize) -> usize {
    let index = urls.partition_point(|url| url.start <= offset);
    urls.get(index).map_or(usize::MAX, |url| url.start)
}

/// Where markdown-it's text token that `start` is in ends, at the latest `limit`. A backslash
/// followed by any character is a token of its own there, while pulldown-cmark keeps `\\a` in
/// the text around it.
fn token_end(text: &str, start: usize, limit: usize) -> usize {
    let bytes = text.as_bytes();
    let limit = limit.min(bytes.len());
    (start..limit)
        .find(|&at| bytes[at] == b'\\' && at + 1 < bytes.len())
        .unwrap_or(limit)
}

/// What a parse of the rewritten source shows. Offsets are in the original text.
struct Scan {
    /// `<` characters that pulldown-cmark read as HTML.
    html: Vec<usize>,
    /// Runs of text where a bare URL may start.
    text: Vec<Run>,
}

/// Text outside links and code. A run ends where markdown-it's text token would at the latest: at
/// any other element, an escape or a character reference. Unmatched delimiters are text, as
/// markdown-it joins them back into the text around them, and so are single tildes, which
/// pulldown-cmark reads as subscript.
struct Run {
    range: Range<usize>,
    /// Inside an image's description, which markdown-it parses on its own: its inline rule finds
    /// URLs there, even when the image is inside a link.
    in_image: bool,
}

/// Parses the rewritten source. `marked` holds the original offsets of the `<` characters that
/// already have a marker.
fn scan(source: &str, marked: &[usize]) -> Scan {
    // The marker after the `<` at original offset `at` sits at `at + 1`, moved right by the
    // markers before it.
    let markers: Vec<usize> = marked
        .iter()
        .enumerate()
        .map(|(index, &at)| at + 1 + index)
        .collect();
    let to_original = |offset: usize| offset - markers.partition_point(|&at| at < offset);
    let mut html = Vec::new();
    let mut text: Vec<Run> = Vec::new();
    // The links and images the parser is inside: `true` for an image.
    let mut containers: Vec<bool> = Vec::new();
    let mut in_code_block = false;
    let mut in_html_block = false;
    // Within an HTML block: whether its lines are still being neutralised, and whether one has been.
    let mut neutralising = false;
    let mut first_line = false;
    for (event, range) in Parser::new_ext(source, options()).into_offset_iter() {
        match event {
            Event::Start(Tag::Link { .. }) => containers.push(false),
            Event::Start(Tag::Image { .. }) => containers.push(true),
            Event::End(TagEnd::Link | TagEnd::Image) => {
                containers.pop();
            }
            Event::Start(Tag::CodeBlock(_)) => in_code_block = true,
            Event::End(TagEnd::CodeBlock) => in_code_block = false,
            Event::Start(Tag::HtmlBlock) => {
                in_html_block = true;
                neutralising = true;
                first_line = true;
            }
            Event::End(TagEnd::HtmlBlock) => in_html_block = false,
            Event::Html(_) if in_html_block && neutralising => {
                // Neutralise the block's first line, then each following line that also starts
                // with `<`: once neutralised they're all paragraph text. Stop at any other line,
                // which may start a fence or heading that changes what follows.
                let line = &source[range.clone()];
                let indent = line.len() - line.trim_start_matches([' ', '\t']).len();
                let rest = &line[indent..];
                if rest.starts_with('<') && (first_line || !is_autolink(rest)) {
                    html.push(range.start + indent);
                } else if !rest.starts_with('<') {
                    neutralising = false;
                }
                first_line = false;
            }
            Event::InlineHtml(_) => {
                if let Some(offset) = source[range.clone()].find('<') {
                    html.push(range.start + offset);
                }
            }
            // A subscript's tildes: the opening one at the start of its range, the closing one at
            // the end.
            Event::Start(Tag::Subscript) => extend_run(&mut text, range.start..range.start + 1),
            Event::End(TagEnd::Subscript) => {
                extend_run(&mut text, range.end.saturating_sub(1)..range.end);
            }
            Event::Text(content)
                if containers.last() != Some(&false) && !in_code_block && !in_html_block =>
            {
                let verbatim = source.get(range.clone()) == Some(&*content);
                // A backslash written in the post ends markdown-it's text token.
                let escaped = range.start > 0 && source.as_bytes()[range.start - 1] == b'\\';
                let in_image = containers.last() == Some(&true);
                match text.last_mut() {
                    Some(run)
                        if verbatim
                            && !escaped
                            && run.range.end == range.start
                            && run.in_image == in_image =>
                    {
                        run.range.end = range.end;
                    }
                    _ if verbatim => text.push(Run { range, in_image }),
                    // A character reference is a token of its own for markdown-it.
                    _ => {}
                }
            }
            _ => {}
        }
    }
    let html = html.into_iter().map(to_original).collect();
    let text = text
        .into_iter()
        .map(|run| Run {
            range: to_original(run.range.start)..to_original(run.range.end),
            in_image: run.in_image,
        })
        .collect();
    Scan { html, text }
}

/// Adds `range` to the last run of text when it follows right after it.
fn extend_run(runs: &mut [Run], range: Range<usize>) {
    if let Some(run) = runs.last_mut()
        && run.range.end == range.start
    {
        run.range.end = range.end;
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewriting_keeps_offsets_inside_urls_and_marks_html() {
        let text = "<b>x https://x.test/a_(b)";
        let url = text.find("https").unwrap_or_default()..text.len();
        assert_eq!(
            rewrite(text, &[0], &[url]),
            "<\u{1}b>x https%%%x%test%a%%b%"
        );
    }

    #[test]
    fn urls_point_at_their_place_in_the_source() {
        let prepared = prepare("<b>x</b> https://x.test/a_b_ *c*");
        assert_eq!(
            prepared.source,
            "<\u{1}b>x<\u{1}/b> https%%%x%test%a%b% *c*"
        );
        let [(range, text)] = prepared.urls.as_slice() else {
            panic!("one URL expected, got {:?}", prepared.urls);
        };
        assert_eq!(text, "https://x.test/a_b_");
        assert_eq!(&prepared.source[range.clone()], "https%%%x%test%a%b%");
    }

    #[test]
    fn the_core_rule_sees_text_up_to_an_escape() {
        let text = "a.https://x.test/a\\b";
        let backslash = text.find('\\').unwrap_or_default();
        assert_eq!(token_end(text, 2, text.len()), backslash);
        // A backslash that ends the post escapes nothing.
        assert_eq!(token_end("ab\\", 0, 3), 3);
    }
}
