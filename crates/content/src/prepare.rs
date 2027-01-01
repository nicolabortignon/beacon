//! Rewrites a post so that pulldown-cmark parses it the way markdown-it parses it in `@beacon/core`:
//!
//! - **Line endings and NUL**, as markdown-it normalises them.
//! - **Tabs after a closing code fence.** pulldown-cmark 0.13 only skips spaces there, so a tab
//!   would leave the fence open and turn the rest of the post into code. CommonMark and
//!   markdown-it allow tabs too, so they become spaces.
//! - **Raw HTML is text.** pulldown-cmark can't turn HTML off. Every `<` it reads as HTML (an HTML
//!   block's first lines, or an inline tag) gets [`MARKER`] right after it, which no tag can
//!   contain. The extractor removes the markers from everything it reads, code included.
//! - **Bare URLs are atomic.** markdown-it's linkify rule takes a URL before emphasis, code spans
//!   and links can claim its characters. Every ASCII punctuation character inside a URL becomes
//!   `%`, which means nothing to CommonMark, so pulldown-cmark reads the URL as plain text. The
//!   extractor puts the URL as written in its place.
//! - **Runs of three tildes.** markdown-it reads `~~~` inside a paragraph as a literal `~` and a
//!   `~~` that can open or close strikethrough; pulldown-cmark only pairs runs of equal length. A
//!   backslash before the first tilde gives pulldown-cmark the same `~~`.
//!
//! The rewrites change how the rest of the post parses: a neutralised HTML block becomes a
//! paragraph whose lines may hold tags or start new blocks, and a URL whose backtick or bracket no
//! longer counts can uncover text holding more URLs or HTML. So the post is parsed again after
//! each round, until a round finds nothing new. Rounds only add rewrites, so they end, and a bound
//! keeps adversarial input fast.

use std::ops::Range;

use pulldown_cmark::{Event, LinkType, Parser, Tag, TagEnd};

use crate::chars::is_markdown_punctuation;
use crate::linkify::{UrlFinder, UrlRule, is_escaped, url_rule_at};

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

/// `\r\n` and lone `\r` become `\n`; NUL becomes U+FFFD; tabs next to a `>` in a block prefix
/// (see [`normalise_block_tabs`]) and after a code fence become spaces.
pub(crate) fn normalise(source: &str) -> String {
    let text = source
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace('\0', "\u{fffd}");
    if text.contains('\t') {
        untab_fences(&normalise_block_tabs(&text))
    } else {
        text
    }
}

/// Expands to spaces, up to the next tab stop (every 4 columns from the start of the line), every
/// tab in a line's block prefix that comes after a `>`, or that a `>` follows with only spaces and
/// tabs between. The block prefix is the leading run of spaces, tabs, `>` and list markers (`-`,
/// `*`, `+`, or 1–9 digits and `.` or `)`) followed by a space, a tab or the end of the line.
/// Every other tab stays. Lines end at `\n`, `\r\n` or `\r`.
///
/// Both parsers get tabs next to a `>` wrong. markdown-it 15.3, in the clients, counts tab stops
/// inside a block quote nested in another from the wrong column: its blockquote rule sets
/// `bsCount` without the columns of the quotes around it. pulldown-cmark 0.13 takes a `>` that a
/// tab pushes to the fourth column or beyond as continuing a block quote: `scan_containers` skips
/// three columns of indentation, splitting the tab, then accepts the `>` without checking what is
/// left of the tab. Either makes quotes and lists nest differently, so the clients and the server
/// could disagree about what a post holds. With the tabs expanded first they read the same blocks.
/// [`crate::extract`] does it before anything else, as `parseBeaconMarkdown` and
/// `extractBeaconMarkdown` in `@beacon/core` do, and `normaliseBlockTabs` there does exactly this;
/// posts are stored as written.
///
/// ```
/// assert_eq!(beacon_content::normalise_block_tabs("> >\tx\n\t>x\n-\ty"), "> > x\n    >x\n-\ty");
/// ```
pub fn normalise_block_tabs(source: &str) -> String {
    if !source.contains('\t') {
        return source.to_owned();
    }
    let bytes = source.as_bytes();
    let mut output = String::with_capacity(source.len() + 16);
    let mut copied = 0;
    let mut line_start = 0;
    while line_start <= bytes.len() {
        let end = bytes[line_start..]
            .iter()
            .position(|&b| b == b'\n' || b == b'\r')
            .map_or(bytes.len(), |offset| line_start + offset);
        let mut column = 0;
        let mut quoted = false;
        // The end of the run of spaces and tabs holding the current tab, and whether a `>` follows.
        let mut blanks_end = line_start;
        let mut blanks_before_quote = false;
        let mut index = line_start;
        while index < end {
            match bytes[index] {
                b' ' => {
                    column += 1;
                    index += 1;
                }
                b'\t' => {
                    if index >= blanks_end {
                        blanks_end = index
                            + bytes[index..end]
                                .iter()
                                .position(|&b| b != b' ' && b != b'\t')
                                .unwrap_or(end - index);
                        blanks_before_quote = blanks_end < end && bytes[blanks_end] == b'>';
                    }
                    let width = 4 - column % 4;
                    if quoted || blanks_before_quote {
                        output.push_str(&source[copied..index]);
                        output.extend(std::iter::repeat_n(' ', width));
                        copied = index + 1;
                    }
                    column += width;
                    index += 1;
                }
                b'>' => {
                    quoted = true;
                    column += 1;
                    index += 1;
                }
                _ => match list_marker_length(&bytes[index..end]) {
                    0 => break,
                    marker => {
                        column += marker;
                        index += marker;
                    }
                },
            }
        }
        line_start = end + 1;
    }
    output.push_str(&source[copied..]);
    output
}

/// The length of a list marker at the start of `line` (`-`, `*`, `+`, or 1–9 digits and `.` or `)`)
/// followed by a space, a tab or the end of the line, or 0.
pub(crate) fn list_marker_length(line: &[u8]) -> usize {
    let length = match line.first() {
        Some(b'-' | b'*' | b'+') => 1,
        _ => {
            let digits = line
                .iter()
                .take(9)
                .take_while(|b| b.is_ascii_digit())
                .count();
            if digits == 0 || !matches!(line.get(digits), Some(b'.' | b')')) {
                return 0;
            }
            digits + 1
        }
    };
    match line.get(length) {
        None | Some(b' ' | b'\t') => length,
        Some(_) => 0,
    }
}

/// `text` with spaces for the tabs after a code fence: on each line that is, after indentation
/// and quote markers, a run of at least three backticks or tildes followed only by spaces and
/// tabs. Such a line opens or closes a fence, or it is a line of code, whose trailing whitespace
/// changes nothing that is extracted. Every offset stays the same.
fn untab_fences(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    for line in text.split_inclusive('\n') {
        let content = line.strip_suffix('\n').unwrap_or(line);
        let prefix = content.len() - content.trim_start_matches([' ', '\t', '>']).len();
        let body = &content[prefix..];
        let run = match body.as_bytes().first() {
            Some(&fence @ (b'`' | b'~')) => body.bytes().take_while(|&b| b == fence).count(),
            _ => 0,
        };
        let rest = &body[run..];
        if run >= 3 && rest.contains('\t') && rest.trim_start_matches([' ', '\t']).is_empty() {
            output.push_str(&line[..prefix + run]);
            output.push_str(&line[prefix + run..].replace('\t', " "));
        } else {
            output.push_str(line);
        }
    }
    output
}

pub(crate) fn prepare(original: &str) -> Prepared {
    // Offsets in `original` of the characters that get a marker after them (`<` read as HTML, and
    // the `[` of references markdown-it doesn't take, see Scan::html) and of the tildes that get a
    // backslash, and the bare URLs found so far. All stay sorted, and URLs never overlap.
    let mut html: Vec<usize> = Vec::new();
    let mut tildes: Vec<usize> = Vec::new();
    let mut urls: Vec<Range<usize>> = Vec::new();
    // The syntax of links inside image descriptions, which becomes U+0001 (see Scan::quiet).
    let mut quiet: Vec<Range<usize>> = Vec::new();
    let escapes = escapes(original);
    for _ in 0..MAX_ROUNDS {
        let inserted = insertions(&html, &tildes);
        let source = rewrite(original, &inserted, &urls, &quiet);
        let scan = scan(&source, &inserted);
        let known = html.len();
        html.extend(scan.html);
        html.sort_unstable();
        html.dedup();
        // HTML first: neutralising it can join lines into a paragraph, and so turn text where a
        // URL seemed to start into a link destination.
        if html.len() > known {
            continue;
        }
        // Then links inside image descriptions: without them, brackets around the image can form
        // the link markdown-it forms.
        let known = quiet.len();
        quiet.extend(scan.quiet);
        quiet.sort_unstable_by_key(|range| range.start);
        quiet.dedup();
        if quiet.len() > known {
            continue;
        }
        // Then URLs in the text, and only once those are settled URLs in image descriptions:
        // a URL can take the `!` that made an image.
        let mut found = find_urls(original, &escapes, &scan.text, &urls, &quiet, false);
        if found.is_empty() {
            found = find_urls(original, &escapes, &scan.text, &urls, &quiet, true);
        }
        if !found.is_empty() {
            urls.extend(found);
            urls.sort_unstable_by_key(|url| url.start);
            // A tilde inside a URL is plain text, with no backslash.
            tildes.retain(|&at| !inside(&urls, at));
            continue;
        }
        // Last, runs of three tildes, which only change how strikethrough pairs.
        let known = tildes.len();
        tildes.extend(scan.tildes);
        tildes.sort_unstable();
        tildes.dedup();
        if tildes.len() == known {
            return finish(original, source, &inserted, urls);
        }
    }
    let inserted = insertions(&html, &tildes);
    let source = rewrite(original, &inserted, &urls, &quiet);
    finish(original, source, &inserted, urls)
}

/// The characters to insert, sorted by the original offset each goes before: a marker after each
/// `<` in `html`, and a backslash before each tilde in `tildes`.
fn insertions(html: &[usize], tildes: &[usize]) -> Vec<(usize, char)> {
    let mut inserted: Vec<(usize, char)> = html
        .iter()
        .map(|&at| (at + 1, MARKER))
        .chain(tildes.iter().map(|&at| (at, '\\')))
        .collect();
    inserted.sort_unstable();
    inserted
}

/// `original` with the `inserted` characters added, ASCII punctuation inside `urls` replaced by
/// `%`, and each byte inside `quiet` but line endings by U+0001, which keeps every offset and
/// line. One backtick may stay (see [`kept_backtick`]).
fn rewrite(
    original: &str,
    inserted: &[(usize, char)],
    urls: &[Range<usize>],
    quiet: &[Range<usize>],
) -> String {
    let mut output = String::with_capacity(original.len() + inserted.len());
    let (mut next_insert, mut next_url, mut next_quiet) = (0, 0, 0);
    let mut kept = kept_backtick(original, 0, urls);
    for (offset, c) in original.char_indices() {
        while let Some(&(at, character)) = inserted.get(next_insert)
            && at <= offset
        {
            output.push(character);
            next_insert += 1;
        }
        while urls.get(next_url).is_some_and(|url| url.end <= offset) {
            next_url += 1;
        }
        while quiet
            .get(next_quiet)
            .is_some_and(|range| range.end <= offset)
        {
            next_quiet += 1;
        }
        if quiet
            .get(next_quiet)
            .is_some_and(|range| range.start <= offset)
            && c != '\n'
            && c != '\r'
        {
            for _ in 0..c.len_utf8() {
                output.push(MARKER);
            }
            continue;
        }
        let in_url = urls.get(next_url).is_some_and(|url| url.start <= offset);
        output.push(
            if in_url && c.is_ascii_punctuation() && kept != Some(offset) {
                '%'
            } else {
                c
            },
        );
        if c == '\n' {
            kept = kept_backtick(original, offset + 1, urls);
        }
    }
    for &(_, character) in inserted.get(next_insert..).unwrap_or_default() {
        output.push(character);
    }
    output
}

/// The backtick inside a URL that stays a backtick on the line starting at `line_start`, if any.
///
/// A line that starts with three or more backticks holds text only because another backtick
/// follows them, since a backtick fence's info string can't hold one. If all those backticks are
/// in URLs, making them plain would let the line open a code block, so the first stays. One is
/// enough, and more could pair with each other into a code span.
fn kept_backtick(text: &str, line_start: usize, urls: &[Range<usize>]) -> Option<usize> {
    let rest = &text[line_start..];
    let markers = rest.trim_start_matches(|c: char| {
        matches!(c, ' ' | '\t' | '>' | '-' | '+' | '*' | '.' | ')') || c.is_ascii_digit()
    });
    let run = markers.bytes().take_while(|&b| b == b'`').count();
    if run < 3 {
        return None;
    }
    let info = line_start + (rest.len() - markers.len()) + run;
    let line_end = text[info..].find('\n').map_or(text.len(), |end| info + end);
    let mut kept = None;
    for (at, _) in text[info..line_end].match_indices('`') {
        if !inside(urls, info + at) {
            return None;
        }
        kept.get_or_insert(info + at);
    }
    kept
}

/// Moves the URLs to their place in the rewritten source: each character inserted before a URL
/// shifts it.
fn finish(
    original: &str,
    source: String,
    inserted: &[(usize, char)],
    urls: Vec<Range<usize>>,
) -> Prepared {
    let start = |offset: usize| offset + inserted.partition_point(|&(at, _)| at <= offset);
    let end = |offset: usize| offset + inserted.partition_point(|&(at, _)| at < offset);
    let urls = urls
        .into_iter()
        .map(|url| {
            let text = original.get(url.clone()).unwrap_or_default().to_owned();
            (start(url.start)..end(url.end), text)
        })
        .collect();
    Prepared { source, urls }
}

/// New bare URLs that start in the runs of text, measured on the original text as linkify-it
/// measures it. markdown-it's inline rule takes its URLs first, while inline content is parsed.
/// The core rule then only sees the text tokens left, which end at the next URL or escape (see
/// [`escapes`]), and never looks inside images. Its pass runs only in a round where the inline
/// rule finds nothing new. `in_images` picks the runs inside images or the others.
///
/// Each pass looks at the places a URL may start in increasing order, so it takes linear time,
/// however many there are.
fn find_urls(
    original: &str,
    escapes: &[usize],
    runs: &[Run],
    known: &[Range<usize>],
    quiet: &[Range<usize>],
    in_images: bool,
) -> Vec<Range<usize>> {
    let bytes = original.as_bytes();
    let mut candidates = Vec::new();
    for run in runs.iter().filter(|run| run.in_image == in_images) {
        // The inline rule sees the rest of the paragraph, or of the image description.
        let visible = run.description_end.unwrap_or(original.len());
        for at in run.range.clone() {
            // The syntax of a link inside an image's description is gone (see Scan::quiet).
            if matches!(bytes.get(at), Some(b'h' | b'H'))
                && !inside(quiet, at)
                && let Some(rule) = url_rule_at(original, at)
                && (rule == UrlRule::Inline || !run.in_image)
            {
                candidates.push((at, run.range.end, visible, rule));
            }
        }
    }
    candidates.sort_unstable_by_key(|&(at, ..)| at);

    let mut found = Vec::new();
    let mut covered = 0;
    let mut finder = UrlFinder::new(original);
    for &(at, _, visible, rule) in &candidates {
        if rule != UrlRule::Inline || at < covered || inside(known, at) {
            continue;
        }
        // A URL that would run into one found in an earlier round is left out, so rounds only add.
        if let Some(end) = finder.url_end(at, visible, rule)
            && end <= next_start(known, at)
        {
            found.push(at..end);
            covered = end;
            if changes_what_follows(&original[at..end]) {
                return found;
            }
        }
    }
    // The core rule's text tokens are what the inline rule's URLs leave, and those can change
    // how emphasis pairs around them, so it waits for a round that parses them as plain text.
    if !found.is_empty() {
        return found;
    }

    let mut covered = 0;
    let mut finder = UrlFinder::new(original);
    for &(at, run_end, _, rule) in &candidates {
        if rule != UrlRule::Core || at < covered || inside(known, at) {
            continue;
        }
        let limit = token_end(escapes, at, run_end.min(next_start(known, at)));
        if let Some(end) = finder.url_end(at, limit, rule) {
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

/// Where the backslashes followed by a character are. Each is a token of its own for markdown-it,
/// so it ends the text token before it, while pulldown-cmark keeps `\\a` in the text around it.
fn escapes(text: &str) -> Vec<usize> {
    let bytes = text.as_bytes();
    (0..bytes.len().saturating_sub(1))
        .filter(|&at| bytes[at] == b'\\')
        .collect()
}

/// Where markdown-it's text token that `start` is in ends, at the latest `limit`: at the first of
/// the sorted `escapes` from `start` on.
fn token_end(escapes: &[usize], start: usize, limit: usize) -> usize {
    let index = escapes.partition_point(|&at| at < start);
    escapes.get(index).map_or(limit, |&at| at.min(limit))
}

/// What a parse of the rewritten source shows. Offsets are in the original text.
struct Scan {
    /// `<` characters that pulldown-cmark read as HTML, and the `[` of each shortcut reference
    /// that a blank label follows (see [`blank_label_follows`]): a marker after it keeps the label
    /// from matching its definition, so the reference is text, as in markdown-it.
    html: Vec<usize>,
    /// Runs of text where a bare URL may start.
    text: Vec<Run>,
    /// The first tilde of each run of three that needs a backslash (see [`three_tilde_runs`]).
    tildes: Vec<usize>,
    /// The syntax of each link inside an image's description: its `[`, and from its `]` to its
    /// end, a collapsed reference's `[]` included. markdown-it doesn't look inside an image when
    /// it decides whether brackets around it form a link, while pulldown-cmark, as CommonMark
    /// says, lets no link hold another at any depth, so `[![a [b](c)](d)](e)` only links `e` in
    /// markdown-it. With the syntax gone (the extractor drops U+0001, and line endings stay), the
    /// brackets around pair as there, and the description reads as markdown-it's alt text: the
    /// link's text alone.
    quiet: Vec<Range<usize>>,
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
    /// For a run inside an image, where the description ends: a URL there can't run past it.
    description_end: Option<usize>,
}

/// Parses the rewritten source, which has the `inserted` characters in it.
fn scan(source: &str, inserted: &[(usize, char)]) -> Scan {
    // Where the inserted characters sit in the source: each moves right by the ones before it.
    let added: Vec<usize> = inserted
        .iter()
        .enumerate()
        .map(|(index, &(at, _))| at + index)
        .collect();
    let to_original = |offset: usize| offset - added.partition_point(|&at| at < offset);
    let is_added = |offset: usize| added.binary_search(&offset).is_ok();
    let mut html = Vec::new();
    let mut text: Vec<Run> = Vec::new();
    let mut tildes = Vec::new();
    let mut quiet = Vec::new();
    // For each link the parser is inside: where it starts, where its content ends so far, whether
    // it's an inline or reference link inside an image's description, and whether it's a
    // collapsed reference, whose `[]` its events leave out.
    let mut links: Vec<(usize, usize, bool, bool)> = Vec::new();
    let tilde_runs = TildeRuns::new(source);
    // The links and images the parser is inside: `true` for an image.
    let mut containers: Vec<bool> = Vec::new();
    // Where each image's description ends, as far as the parser has read; the images the parser
    // is inside, as indices into it; and for each run, the image whose description holds it.
    // Filling in each run's description end at the end keeps nested images linear.
    let mut descriptions: Vec<usize> = Vec::new();
    let mut open_images: Vec<usize> = Vec::new();
    let mut run_images: Vec<Option<usize>> = Vec::new();
    let mut in_code_block = false;
    let mut in_html_block = false;
    // The paragraph, heading or tight list item whose text is being read.
    let mut block = 0..source.len();
    // Within an HTML block: whether its lines are still being neutralised, and whether one has been.
    let mut neutralising = false;
    let mut first_line = false;
    for (event, range) in Parser::new_ext(source, options()).into_offset_iter() {
        // A description ends where the last event inside it does. An image's end event spans the
        // whole image, destination included.
        if !matches!(event, Event::End(TagEnd::Image))
            && let Some(end) = open_images
                .last()
                .and_then(|&image| descriptions.get_mut(image))
        {
            *end = (*end).max(range.end);
        }
        // Likewise a link's content. Its end event spans the whole link.
        if !matches!(event, Event::End(TagEnd::Link))
            && let Some((_, end, _, _)) = links.last_mut()
        {
            *end = (*end).max(range.end);
        }
        match event {
            Event::Start(Tag::Link { link_type, .. }) => {
                let in_image = containers.contains(&true);
                let bracketed = matches!(
                    link_type,
                    LinkType::Inline
                        | LinkType::Reference
                        | LinkType::Collapsed
                        | LinkType::Shortcut
                );
                let collapsed = link_type == LinkType::Collapsed;
                if link_type == LinkType::Shortcut
                    && source.as_bytes().get(range.start) == Some(&b'[')
                    && blank_label_follows(&source[range.end..])
                {
                    html.push(range.start);
                }
                links.push((
                    range.start,
                    range.start + 1,
                    in_image && bracketed,
                    collapsed,
                ));
                containers.push(false);
            }
            Event::Start(Tag::Image { link_type, .. }) => {
                if link_type == LinkType::Shortcut
                    && source.as_bytes().get(range.start + 1) == Some(&b'[')
                    && blank_label_follows(&source[range.end..])
                {
                    html.push(range.start + 1);
                }
                containers.push(true);
                open_images.push(descriptions.len());
                descriptions.push(range.start);
            }
            Event::End(TagEnd::Link) => {
                containers.pop();
                if let Some((start, content_end, true, collapsed)) = links.pop()
                    && source.as_bytes().get(start) == Some(&b'[')
                    && source.as_bytes().get(content_end) == Some(&b']')
                {
                    let end = if collapsed && source[range.end..].starts_with("[]") {
                        range.end + 2
                    } else {
                        range.end
                    };
                    quiet.push(to_original(start)..to_original(start) + 1);
                    quiet.push(to_original(content_end)..to_original(end));
                }
            }
            Event::End(TagEnd::Image) => {
                containers.pop();
                open_images.pop();
            }
            Event::Start(Tag::Paragraph | Tag::Heading { .. } | Tag::Item) => {
                block = range.clone();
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
                // which may start a fence or heading that changes what follows. A following line
                // only needs a marker where its `<` could start a tag; elsewhere a marker would
                // change how the delimiters after it pair.
                let line = &source[range.clone()];
                let indent = line.len() - line.trim_start_matches([' ', '\t']).len();
                let rest = &line[indent..];
                if first_line || (could_start_a_tag(rest) && !is_autolink(rest)) {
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
            Event::Text(content) if !in_code_block && !in_html_block => {
                tilde_runs.find_escapes(source, &block, &range, &mut tildes);
                if containers.last() == Some(&false) {
                    continue;
                }
                let verbatim = source.get(range.clone()) == Some(&*content);
                // A backslash written in the post ends markdown-it's text token; one added here
                // doesn't.
                let backslash = range
                    .start
                    .checked_sub(1)
                    .filter(|&at| source.as_bytes()[at] == b'\\');
                let escaped = backslash.is_some_and(|at| !is_added(at));
                let follows = |run: &Run| {
                    run.range.end == range.start
                        || backslash.is_some_and(|at| is_added(at) && run.range.end == at)
                };
                let in_image = containers.last() == Some(&true);
                let image = open_images.last().copied().filter(|_| in_image);
                match text.last_mut() {
                    Some(run)
                        if verbatim
                            && !escaped
                            && follows(run)
                            && run_images.last() == Some(&image) =>
                    {
                        run.range.end = range.end;
                    }
                    _ if verbatim => {
                        text.push(Run {
                            range,
                            in_image,
                            description_end: None,
                        });
                        run_images.push(image);
                    }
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
        .zip(run_images)
        .map(|(run, image)| Run {
            range: to_original(run.range.start)..to_original(run.range.end),
            in_image: run.in_image,
            description_end: image
                .and_then(|image| descriptions.get(image))
                .map(|&end| to_original(end)),
        })
        .collect();
    let tildes = tildes.into_iter().map(to_original).collect();
    Scan {
        html,
        text,
        tildes,
        quiet,
    }
}

/// Whether `rest` starts with a label of spaces and tabs alone, with at most one line ending. After
/// `[text]`, markdown-it takes it as the label of a full reference, which no definition matches
/// (`[b][ ]` isn't a link), while CommonMark doesn't count it as a label and links `[b]` as a
/// shortcut reference.
fn blank_label_follows(rest: &str) -> bool {
    let Some(inside) = rest.strip_prefix('[') else {
        return false;
    };
    let mut line_endings = 0;
    for (index, c) in inside.char_indices() {
        match c {
            ']' => return index > 0,
            ' ' | '\t' => {}
            '\n' if line_endings == 0 => line_endings += 1,
            _ => return false,
        }
    }
    false
}

/// Runs of two and three tildes, found once per parse, for [`TildeRuns::find_escapes`].
struct TildeRuns {
    /// Every unescaped run of exactly two tildes: a `~~` for both engines.
    doubles: Vec<Range<usize>>,
    /// Where each run of exactly three tildes that's followed by a non-space starts. Once its
    /// first tilde is escaped, by the writer or here, pulldown-cmark can open with its `~~`.
    openers: Vec<usize>,
    /// Where each escaped run of three tildes followed by a letter or digit starts. pulldown-cmark
    /// can close with its `~~`, since that follows a tilde; markdown-it can't.
    closers: Vec<usize>,
}

impl TildeRuns {
    fn new(source: &str) -> Self {
        let bytes = source.as_bytes();
        let mut runs = TildeRuns {
            doubles: Vec::new(),
            openers: Vec::new(),
            closers: Vec::new(),
        };
        let mut at = 0;
        while at < bytes.len() {
            if bytes[at] != b'~' {
                at += 1;
                continue;
            }
            let start = at;
            while bytes.get(at) == Some(&b'~') {
                at += 1;
            }
            let escaped = is_escaped(source, start);
            let next = source[at..].chars().next();
            match at - start {
                2 if !escaped => runs.doubles.push(start..at),
                3 => {
                    if next.is_some_and(|c| !c.is_whitespace()) {
                        runs.openers.push(start);
                    }
                    if escaped
                        && next.is_some_and(|c| !c.is_whitespace() && !is_markdown_punctuation(c))
                    {
                        runs.closers.push(start);
                    }
                }
                _ => {}
            }
        }
        runs
    }

    /// Adds the start of each run of exactly three tildes in a piece of text that has whitespace
    /// on one side only. markdown-it reads such a run as a literal `~` and a `~~` that only opens
    /// (whitespace before) or only closes (whitespace after). pulldown-cmark leaves a run of three
    /// alone, but once its first tilde is escaped it reads the `~~` much the same way. Runs with no
    /// whitespace beside them would need markdown-it's punctuation rules to place the literal
    /// tilde, so they're left as they are, like longer runs.
    ///
    /// pulldown-cmark is more lenient about `~~`, though: it lets a run open before punctuation,
    /// and close right after a tilde, so an escaped opening run can close too. A run is only
    /// escaped when a few checks within its `block` find no partner markdown-it wouldn't take:
    /// - a closing run needs the nearest `~~` before it to be one markdown-it can open with;
    /// - an opening run needs no `~~` before it, no run of three before it that pulldown-cmark
    ///   could open with, and no escaped run of three after it that only pulldown-cmark closes with.
    ///
    /// The checks don't catch every case, and they also leave some runs alone that would have been
    /// safe to escape.
    fn find_escapes(
        &self,
        source: &str,
        block: &Range<usize>,
        range: &Range<usize>,
        runs: &mut Vec<usize>,
    ) {
        let bytes = source.as_bytes();
        let mut at = range.start;
        while at < range.end {
            if bytes[at] != b'~' {
                at += 1;
                continue;
            }
            let start = at;
            while bytes.get(at) == Some(&b'~') {
                at += 1;
            }
            // A run that began before this text, or whose first tilde is escaped, is something
            // else.
            if at - start != 3
                || (start > 0 && bytes[start - 1] == b'~')
                || is_escaped(source, start)
            {
                continue;
            }
            let space_before = source[..start]
                .chars()
                .next_back()
                .is_none_or(is_delimiter_space);
            let space_after = source[at..].chars().next().is_none_or(is_delimiter_space);
            if space_before == space_after {
                continue;
            }
            let earlier = self.doubles[..self.doubles.partition_point(|run| run.end <= start)]
                .last()
                .filter(|run| run.start >= block.start);
            let safe = if space_after {
                earlier.is_none_or(|run| markdown_can_open(source, run))
            } else {
                let opener_before = self.openers
                    [..self.openers.partition_point(|&run| run < start)]
                    .last()
                    .is_some_and(|&run| run >= block.start);
                let closer_after = self
                    .closers
                    .get(self.closers.partition_point(|&run| run <= start))
                    .is_some_and(|&run| run < block.end);
                earlier.is_none() && !opener_before && !closer_after
            };
            if safe {
                runs.push(start);
            }
        }
    }
}

fn markdown_can_open(source: &str, run: &Range<usize>) -> bool {
    let before = source[..run.start].chars().next_back().unwrap_or(' ');
    let Some(after) = source[run.end..].chars().next() else {
        return false;
    };
    !is_delimiter_space(after)
        && (!is_markdown_punctuation(after)
            || is_delimiter_space(before)
            || is_markdown_punctuation(before))
}

/// Whitespace as markdown-it's delimiter rules see it (its `isWhiteSpace`).
fn is_delimiter_space(c: char) -> bool {
    matches!(
        c,
        '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{202f}' | '\u{205f}' | '\u{3000}'
    )
}

/// Adds `range` to the last run of text when it follows right after it.
fn extend_run(runs: &mut [Run], range: Range<usize>) {
    if let Some(run) = runs.last_mut()
        && run.range.end == range.start
    {
        run.range.end = range.end;
    }
}

/// Whether `text` starts with `<` and a letter, `/`, `!` or `?`, as every HTML tag, comment,
/// declaration and processing instruction does.
fn could_start_a_tag(text: &str) -> bool {
    text.strip_prefix('<')
        .and_then(|rest| rest.chars().next())
        .is_some_and(|c| c.is_ascii_alphabetic() || matches!(c, '/' | '!' | '?'))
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

    // The same cases as normaliseBlockTabs in `@beacon/core`'s text.test.ts: the two must agree.
    const BLOCK_TABS: &[(&str, &str)] = &[
        ("", ""),
        ("no tabs\n> here", "no tabs\n> here"),
        (">\tx", ">   x"),
        ("> >\tx", "> > x"),
        (">>\t\tx", ">>      x"),
        ("\t>\tx", "    >   x"),
        ("> -\tx", "> - x"),
        ("-\t>\tx", "-   >   x"),
        ("> 1.\tx", "> 1.    x"),
        ("> 123456789)\tx", "> 123456789)    x"),
        ("> 1234567890.\tx", "> 1234567890.\tx"),
        ("> -x\ty", "> -x\ty"),
        ("> x\t>\ty", "> x\t>\ty"),
        (">\t\r\n>\t\r>\tx\n-\tx", ">   \r\n>   \r>   x\n-\tx"),
        ("*\t>\t*", "*   >   *"),
        ("> \t", ">   "),
        (">  \t  >\t", ">     > "),
        ("    >\tcode", "    >   code"),
        ("+\t>\t+x", "+   >   +x"),
        ("> \u{e9}\t", "> \u{e9}\t"),
        ("\t>", "    >"),
        (" \t \t>x", "        >x"),
        ("\t-\t>x", "\t-   >x"),
        ("-\t\t>x", "-       >x"),
        ("1.\t>", "1.  >"),
        ("\t\t\t>", "            >"),
        ("> \t>\tx", ">   >   x"),
        ("\t\tx\n\t1.\tx", "\t\tx\n\t1.\tx"),
        ("x\t>", "x\t>"),
    ];

    #[test]
    fn block_tabs_next_to_a_quote_marker_expand_to_tab_stops() {
        for &(input, expected) in BLOCK_TABS {
            assert_eq!(normalise_block_tabs(input), expected, "{input:?}");
        }
    }

    #[test]
    fn rewriting_keeps_offsets_inside_urls_and_marks_html() {
        let text = "<b>x https://x.test/a_(b)";
        let url = text.find("https").unwrap_or_default()..text.len();
        assert_eq!(
            rewrite(text, &insertions(&[0], &[]), &[url], &[]),
            "<\u{1}b>x https%%%x%test%a%%b%"
        );
    }

    #[test]
    fn escapes_runs_of_three_tildes_with_whitespace_on_one_side() {
        assert_eq!(prepare("~~#a~~~ x").source, "~~#a\\~~~ x");
        assert_eq!(prepare("x ~~~#a~~ y").source, "x \\~~~#a~~ y");
        // Whitespace on both sides or neither, longer runs, escaped runs, fences and code are
        // left alone.
        for text in [
            "x ~~~ y",
            "a~~~b",
            "a ~~~~ b~",
            "a \\~~~b",
            "~~~\ncode ~~~x\n~~~",
            "`~~~ a` x",
        ] {
            assert_eq!(prepare(text).source, text, "{text:?}");
        }
    }

    #[test]
    fn leaves_runs_alone_when_pulldown_cmark_could_pair_them_differently() {
        // The nearest `~~` before a closing run can open for markdown-it: escape.
        assert_eq!(prepare("~~a b~~~ c").source, "~~a b\\~~~ c");
        // It can't (a letter before, punctuation after), though pulldown-cmark would let it.
        assert_eq!(prepare("a~~. b~~~ c").source, "a~~. b~~~ c");
        // An opening run with a `~~` before it could close it for pulldown-cmark.
        assert_eq!(prepare("~~a ~~~b").source, "~~a ~~~b");
        // A `~~` in an earlier paragraph doesn't count.
        assert_eq!(prepare("a~~.\n\nb~~~ c").source, "a~~.\n\nb\\~~~ c");
    }

    #[test]
    fn a_backslash_before_a_tilde_moves_the_urls_after_it() {
        let prepared = prepare("~~a~~~ https://x.test/b");
        assert_eq!(prepared.source, "~~a\\~~~ https%%%x%test%b");
        let [(range, text)] = prepared.urls.as_slice() else {
            panic!("one URL expected, got {:?}", prepared.urls);
        };
        assert_eq!(text, "https://x.test/b");
        assert_eq!(&prepared.source[range.clone()], "https%%%x%test%b");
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
    fn tabs_after_a_fence_become_spaces() {
        assert_eq!(normalise("```\ta\n```\t \t\n"), "```\ta\n```   \n");
        assert_eq!(normalise("> ~~~~\t\r\n\t```\t"), "> ~~~~ \n\t``` ");
        // Tabs elsewhere stay: before the fence, in an info string, and after two backticks.
        assert_eq!(normalise("\t```\n```\tx\t\n``\t"), "\t```\n```\tx\t\n``\t");
    }

    #[test]
    fn the_core_rule_sees_text_up_to_an_escape() {
        let text = "a.https://x.test/a\\b";
        let backslash = text.find('\\').unwrap_or_default();
        assert_eq!(token_end(&escapes(text), 2, text.len()), backslash);
        assert_eq!(token_end(&escapes(text), 2, 10), 10);
        // A backslash that ends the post escapes nothing.
        assert_eq!(token_end(&escapes("ab\\"), 0, 3), 3);
    }
}
