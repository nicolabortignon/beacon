//! Bare `http(s)` URLs, matched exactly as markdown-it's linkify rule matches them, so hashtags
//! inside a URL are skipped on the server just as the clients skip them.
//!
//! This is a port of linkify-it 6's `http:` validator (its `src_host_port`, `src_host_terminator`
//! and `src_path` expressions) with fuzzy links, emails and IP addresses off, plus markdown-it's
//! rules for where a URL may start and its trailing `*` trim. Each step below names the
//! expression it mirrors.

use std::net::Ipv6Addr;
use std::ops::Range;

use crate::chars::{is_pseudo_letter, is_text_separator, is_zcc, is_zpcc};

/// linkify-it's `maxLength`: how far past the scheme it looks, in UTF-16 units.
const MAX_LENGTH: usize = 10_000;
/// linkify-it's nested brackets: four levels, at most 1,000 items per level.
const PAIR_DEPTH: usize = 4;
const PAIR_ITEMS: usize = 1_000;

fn char_at(text: &str, index: usize) -> Option<char> {
    text.get(index..)?.chars().next()
}

fn starts_with_ignore_case(text: &str, prefix: &str) -> bool {
    text.len() >= prefix.len()
        && text.as_bytes()[..prefix.len()].eq_ignore_ascii_case(prefix.as_bytes())
}

/// Whether the character at `index` is backslash-escaped: an odd number of backslashes before it.
pub(crate) fn is_escaped(text: &str, index: usize) -> bool {
    text.as_bytes()[..index]
        .iter()
        .rev()
        .take_while(|&&byte| byte == b'\\')
        .count()
        % 2
        == 1
}

/// Which of markdown-it's two linkify rules finds a URL at a given position.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum UrlRule {
    /// The inline rule, which runs while inline content is parsed: the URL takes its characters
    /// before emphasis, code spans or links can, and trailing `*` characters are left out.
    Inline,
    /// The core rule, which runs on text left once inline content is parsed: the URL stops where
    /// that text does (at emphasis, a code span, a link, an escape or a character reference).
    Core,
}

/// Whether a bare URL may start at `start`, and which rule would find it. It starts with `http://`
/// or `https://`, in any case. What may come before it follows from how markdown-it tokenises:
///
/// - The inline rule needs no scheme character (`[A-Za-z0-9+.-]`) right before the scheme in the
///   same run of text. A backslash escape is a token of its own, so `\a` or `\.` before the scheme
///   doesn't count, but `\h` takes the scheme's first letter, so `\https://…` is never a URL.
/// - The core rule (linkify-it) also accepts punctuation such as `.` and `-` before the scheme.
pub(crate) fn url_rule_at(text: &str, start: usize) -> Option<UrlRule> {
    let rest = text.get(start..)?;
    if !starts_with_ignore_case(rest, "https://") && !starts_with_ignore_case(rest, "http://") {
        return None;
    }
    let Some(before) = text[..start].chars().next_back() else {
        return Some(UrlRule::Inline);
    };
    let before_start = start - before.len_utf8();
    if before == '\\' {
        // An unescaped backslash makes `\h` one token; an escaped one ends the text run.
        return is_escaped(text, before_start).then_some(UrlRule::Inline);
    }
    if is_escaped(text, before_start) {
        return Some(UrlRule::Inline);
    }
    match before {
        '.' | '-' => Some(UrlRule::Core),
        c if c.is_ascii_alphanumeric() || c == '+' => None,
        _ => Some(UrlRule::Inline),
    }
}

/// Matches bare URLs in one text.
///
/// linkify-it only looks [`MAX_LENGTH`] UTF-16 units past a URL's scheme: the text ends there for
/// it. The finder remembers where that view ends. Asked about URLs in increasing order of where
/// they start, the view only moves forward, so finding every URL in a text takes linear time
/// rather than [`MAX_LENGTH`] steps for each place a URL might start. Other orders work too, just
/// more slowly.
pub(crate) struct UrlFinder<'a> {
    text: &'a str,
    /// The last view: it starts after a scheme, ends at `view.end` and holds `units` UTF-16 units.
    view: Range<usize>,
    units: usize,
    /// Where the direction marks are (see [`is_direction_mark`]), in order.
    marks: Vec<usize>,
}

/// The left-to-right, right-to-left and Arabic letter marks. A bare URL ends before one, as if the
/// text ended there: right-to-left text often puts one right after a URL, and linkify-it would
/// take it into the host or path. `@beacon/core` ends URLs at the same marks.
fn is_direction_mark(c: char) -> bool {
    matches!(c, '\u{200e}' | '\u{200f}' | '\u{61c}')
}

impl<'a> UrlFinder<'a> {
    pub(crate) fn new(text: &'a str) -> Self {
        Self {
            text,
            view: 0..0,
            units: 0,
            marks: text
                .char_indices()
                .filter(|&(_, c)| is_direction_mark(c))
                .map(|(index, _)| index)
                .collect(),
        }
    }

    /// Where the bare URL starting at `start` ends (exclusive), if one starts there. linkify-it
    /// sees the text only up to `limit`, or the first direction mark after `start`; the inline
    /// rule's URLs also drop trailing asterisks.
    pub(crate) fn url_end(&mut self, start: usize, limit: usize, rule: UrlRule) -> Option<usize> {
        let mark = self.marks[self.marks.partition_point(|&mark| mark < start)..]
            .first()
            .copied();
        let limit = mark.map_or(limit, |mark| limit.min(mark));
        let rest = self.text.get(start..limit)?;
        let scheme = if starts_with_ignore_case(rest, "https:") {
            6
        } else if starts_with_ignore_case(rest, "http:") {
            5
        } else {
            return None;
        };
        let after_scheme = start + scheme;
        let view = &self.text[..self.view_end(after_scheme).min(limit)];
        if !view[after_scheme..].starts_with("//") {
            return None;
        }
        let host_end = host_port_end(view, after_scheme + 2)?;
        let mut end = path_end(view, host_end);
        if rule == UrlRule::Inline {
            while end > after_scheme && view.as_bytes()[end - 1] == b'*' {
                end -= 1;
            }
        }
        Some(end)
    }

    /// Where linkify-it's view of the text ends for a URL whose scheme ends at `start`.
    fn view_end(&mut self, start: usize) -> usize {
        if start < self.view.start || start > self.view.end {
            self.view = start..start;
            self.units = 0;
        } else {
            let dropped: usize = self.text[self.view.start..start]
                .chars()
                .map(char::len_utf16)
                .sum();
            self.units -= dropped;
            self.view.start = start;
        }
        for c in self.text[self.view.end..].chars() {
            if self.units + c.len_utf16() > MAX_LENGTH {
                break;
            }
            self.units += c.len_utf16();
            self.view.end += c.len_utf8();
        }
        self.view.end
    }
}

/// `(?:ipv6_url_host|(?:(?:domain)\.){0,10}domain)` + `src_port` + `src_host_terminator`.
fn host_port_end(view: &str, start: usize) -> Option<usize> {
    if view[start..].starts_with('[')
        && let Some(close) = view[start..].find(']')
        && view[start + 1..start + close].parse::<Ipv6Addr>().is_ok()
        && let Some(end) = port_and_terminator(view, start + close + 1)
    {
        return Some(end);
    }

    // Labels are maximal runs of host characters and hyphens, separated by single dots. A label
    // followed by a dot can only match whole, so the expression's backtracking comes down to how
    // many of them form the `(?:domain\.){0,10}` groups.
    let mut labels = Vec::new();
    let mut position = start;
    loop {
        let mut end = position;
        while let Some(c) = char_at(view, end).filter(|&c| is_pseudo_letter(c) || c == '-') {
            end += c.len_utf8();
        }
        labels.push((position, end));
        if labels.len() > 11 || !view[end..].starts_with('.') {
            break;
        }
        position = end + 1;
    }
    let groups = labels
        .iter()
        .enumerate()
        .take_while(|&(index, &(label_start, label_end))| {
            index < labels.len() - 1 && is_domain_label(&view[label_start..label_end])
        })
        .count()
        .min(10);
    (0..=groups).rev().find_map(|last| {
        let (label_start, label_end) = labels[last];
        if is_domain_label(&view[label_start..label_end]) {
            port_and_terminator(view, label_end)
        } else {
            None
        }
    })
}

/// `src_domain`: 1–63 host characters and inner hyphens, not starting or ending with a hyphen.
fn is_domain_label(label: &str) -> bool {
    let length = label.chars().count();
    (1..=63).contains(&length) && !label.starts_with('-') && !label.ends_with('-')
}

/// `src_port` (optional) followed by `src_host_terminator`.
fn port_and_terminator(view: &str, position: usize) -> Option<usize> {
    if view[position..].starts_with(':') {
        let digits = view[position + 1..]
            .bytes()
            .take_while(u8::is_ascii_digit)
            .count();
        let end = position + 1 + digits;
        if is_port(&view[position + 1..end]) && is_host_terminator(view, end) {
            return Some(end);
        }
    }
    is_host_terminator(view, position).then_some(position)
}

/// `6(?:[0-4]\d{3}|5(?:[0-4]\d{2}|5(?:[0-2]\d|3[0-5])))|[1-5]?\d{1,4}`, matching all the digits.
fn is_port(digits: &str) -> bool {
    match digits.len() {
        1..=4 => true,
        5 => match digits.as_bytes()[0] {
            b'1'..=b'5' => true,
            b'6' => digits <= "65535",
            _ => false,
        },
        _ => false,
    }
}

/// `(?=$|[><｜]|ZPCc)(?!-|_|:\d|\.-|\.(?!$|ZPCc))`
fn is_host_terminator(view: &str, position: usize) -> bool {
    let Some(c) = char_at(view, position) else {
        return true;
    };
    if !is_text_separator(c) && !is_zpcc(c) {
        return false;
    }
    let next = char_at(view, position + c.len_utf8());
    match c {
        '-' | '_' => false,
        ':' => !next.is_some_and(|n| n.is_ascii_digit()),
        '.' => match next {
            None => true,
            Some('-') => false,
            Some(n) => is_zpcc(n),
        },
        _ => true,
    }
}

/// `(?:[/?#](?:atom){1,maxLength}|\/)?`
fn path_end(view: &str, start: usize) -> usize {
    let Some(first) = char_at(view, start).filter(|c| matches!(c, '/' | '?' | '#')) else {
        return start;
    };
    let mut position = start + 1;
    let mut atoms = 0;
    while atoms < MAX_LENGTH {
        match path_atom(view, position) {
            Some(next) => position = next,
            None => break,
        }
        atoms += 1;
    }
    if atoms > 0 {
        position
    } else if first == '/' {
        start + 1
    } else {
        start
    }
}

/// One alternative of `src_path`'s repeated group, tried in the expression's order.
fn path_atom(view: &str, position: usize) -> Option<usize> {
    let c = char_at(view, position)?;
    let after = position + c.len_utf8();
    let next = char_at(view, after);
    let next_is_ok = |extra: &[char]| next.is_some_and(|n| !is_zcc(n) && !extra.contains(&n));
    match c {
        '[' => nested_pair(view, position, '[', ']', PAIR_DEPTH),
        '(' => nested_pair(view, position, '(', ')', PAIR_DEPTH),
        '{' => nested_pair(view, position, '{', '}', PAIR_DEPTH),
        '"' => quoted(view, position, '"'),
        '\'' => quoted(view, position, '\'').or_else(|| {
            // \'(?=pseudo_letter|[-]|:[a-zA-Z0-9])
            let followed = match next {
                Some(':') => char_at(view, after + 1).is_some_and(|n| n.is_ascii_alphanumeric()),
                Some(n) => n == '-' || is_pseudo_letter(n),
                None => false,
            };
            followed.then_some(after)
        }),
        '.' => {
            // \.{2,20}[:]?[a-zA-Z0-9%/&], then \.(?!ZCc|[.)]|$)
            let dots = view[position..].bytes().take_while(|&b| b == b'.').count();
            if (2..=20).contains(&dots) {
                let end = position + dots;
                let class = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'%' | b'/' | b'&');
                let bytes = view.as_bytes();
                if bytes.get(end) == Some(&b':') && bytes.get(end + 1).copied().is_some_and(class) {
                    return Some(end + 2);
                }
                if bytes.get(end).copied().is_some_and(class) {
                    return Some(end + 1);
                }
            }
            next_is_ok(&['.', ')']).then_some(after)
        }
        // \-{1,20}
        '-' => Some(
            position
                + view[position..]
                    .bytes()
                    .take_while(|&b| b == b'-')
                    .count()
                    .min(20),
        ),
        // ,(?!ZCc|$) and ;(?!ZCc|$)
        ',' | ';' => next_is_ok(&[]).then_some(after),
        '!' => {
            // \!{1,20}(?!ZCc|[!]|$)
            let run = view[position..].bytes().take_while(|&b| b == b'!').count();
            let end = position + run;
            (run <= 20 && char_at(view, end).is_some_and(|n| !is_zcc(n))).then_some(end)
        }
        // \?(?!ZCc|[?]|$)
        '?' => next_is_ok(&['?']).then_some(after),
        '\\' | '/' | ':' | '%' | '@' | '#' | '&' | '=' | '_' | '~' | '*' => Some(after),
        _ => (!is_zpcc(c) && !is_text_separator(c)).then_some(after),
    }
}

/// linkify-it's `nestedPairRE`: balanced brackets, four levels deep, with no whitespace or control
/// characters inside. Items are counted in UTF-16 units, like the regular expression's `.`.
fn nested_pair(view: &str, start: usize, open: char, close: char, depth: usize) -> Option<usize> {
    let mut position = start + open.len_utf8();
    let mut items = 0;
    loop {
        let c = char_at(view, position)?;
        if c == close {
            return Some(position + c.len_utf8());
        }
        if items >= PAIR_ITEMS || is_zcc(c) {
            return None;
        }
        if c == open {
            if depth == 1 {
                return None;
            }
            position = nested_pair(view, position, open, close, depth - 1)?;
            items += 1;
        } else {
            position += c.len_utf8();
            items += c.len_utf16();
        }
    }
}

/// `"(?:(?!ZCc|["]).){1,100}"`, and the same with single quotes.
fn quoted(view: &str, start: usize, quote: char) -> Option<usize> {
    let mut units = 0;
    for (offset, c) in view[start + 1..].char_indices() {
        if c == quote {
            return (units >= 1).then_some(start + 1 + offset + 1);
        }
        units += c.len_utf16();
        if units > 100 || is_zcc(c) {
            return None;
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Option<&str> {
        UrlFinder::new(text)
            .url_end(0, text.len(), UrlRule::Inline)
            .map(|end| &text[..end])
    }

    #[test]
    fn matches_hosts_paths_and_ports() {
        assert_eq!(url("https://example.com"), Some("https://example.com"));
        assert_eq!(url("HTTP://EXAMPLE.COM/A"), Some("HTTP://EXAMPLE.COM/A"));
        assert_eq!(
            url("https://example.com:8080/a b"),
            Some("https://example.com:8080/a")
        );
        assert_eq!(
            url("https://b\u{fc}cher.example/\u{e4}"),
            Some("https://b\u{fc}cher.example/\u{e4}")
        );
        assert_eq!(url("https://[::1]:80/x"), Some("https://[::1]:80/x"));
        assert_eq!(url("https://localhost"), Some("https://localhost"));
    }

    #[test]
    fn rejects_invalid_hosts() {
        assert_eq!(url("https://"), None);
        assert_eq!(url("https:// x"), None);
        assert_eq!(url("https://-x.test"), None);
        assert_eq!(url("https://x-.test/"), None);
        assert_eq!(url("https://x.test:99999"), None);
        assert_eq!(url("https://x_y.test"), None);
        assert_eq!(url("https:example.com"), None);
        assert_eq!(url("ftp://example.com"), None);
    }

    #[test]
    fn ends_before_a_direction_mark() {
        assert_eq!(
            url("https://münchen.de\u{200f}"),
            Some("https://münchen.de")
        );
        assert_eq!(url("https://x.test/a\u{200e}b"), Some("https://x.test/a"));
        assert_eq!(url("https://x.test/a.\u{61c}"), Some("https://x.test/a"));
        assert_eq!(url("https://\u{200f}x.test"), None);
    }

    #[test]
    fn keeps_balanced_brackets_and_drops_trailing_punctuation() {
        assert_eq!(
            url("https://x.test/wiki/Foo_(bar)#x)"),
            Some("https://x.test/wiki/Foo_(bar)#x")
        );
        assert_eq!(url("https://x.test/a(#b"), Some("https://x.test/a"));
        assert_eq!(url("https://x.test/a."), Some("https://x.test/a"));
        assert_eq!(url("https://x.test/a, b"), Some("https://x.test/a"));
        assert_eq!(url("https://x.test/a!"), Some("https://x.test/a"));
        assert_eq!(url("https://x.test/a?"), Some("https://x.test/a"));
        assert_eq!(url("https://x.test/a\"b"), Some("https://x.test/a"));
        assert_eq!(url("https://x.test/\"b\""), Some("https://x.test/\"b\""));
        assert_eq!(url("https://x.test/it's"), Some("https://x.test/it's"));
        assert_eq!(url("https://x.test/a-"), Some("https://x.test/a-"));
        assert_eq!(url("https://x.test/a..b"), Some("https://x.test/a..b"));
        assert_eq!(url("https://x.test/a..."), Some("https://x.test/a"));
        assert_eq!(url("https://x.test/a<b>"), Some("https://x.test/a"));
        assert_eq!(url("https://x.test/"), Some("https://x.test/"));
        assert_eq!(url("https://x.test?"), Some("https://x.test"));
        assert_eq!(url("https://x.test/a*b**"), Some("https://x.test/a*b"));
    }

    #[test]
    fn limits_bracket_nesting() {
        assert_eq!(
            url("https://x.test/((((a))))"),
            Some("https://x.test/((((a))))")
        );
        assert_eq!(url("https://x.test/(((((a)))))"), Some("https://x.test/"));
    }

    #[test]
    fn needs_a_boundary_before_the_scheme() {
        let rule = |text: &str| url_rule_at(text, text.find(['h', 'H']).unwrap_or(0));
        assert_eq!(rule("https://x.test"), Some(UrlRule::Inline));
        assert_eq!(rule("(https://x.test"), Some(UrlRule::Inline));
        assert_eq!(rule("_https://x.test"), Some(UrlRule::Inline));
        assert_eq!(rule("\u{e9}https://x.test"), Some(UrlRule::Inline));
        assert_eq!(rule("xhttps://x.test"), None);
        assert_eq!(rule("1https://x.test"), None);
        assert_eq!(rule("+https://x.test"), None);
        assert_eq!(rule("https:/x.test"), None);
    }

    #[test]
    fn follows_markdown_it_tokens_around_backslashes() {
        let rule = |text: &str, start: usize| url_rule_at(text, start);
        // `\h` is one token, so the scheme loses its first letter.
        assert_eq!(rule("\\https://x.test", 1), None);
        // An escaped backslash, or any other escape, ends the text run before the scheme.
        assert_eq!(rule("\\\\https://x.test", 2), Some(UrlRule::Inline));
        assert_eq!(rule("\\ahttps://x.test", 2), Some(UrlRule::Inline));
        assert_eq!(rule("\\.https://x.test", 2), Some(UrlRule::Inline));
        assert_eq!(rule("\\+https://x.test", 2), Some(UrlRule::Inline));
    }

    #[test]
    fn leaves_urls_after_dots_and_hyphens_to_the_core_rule() {
        assert_eq!(url_rule_at("a.https://x.test", 2), Some(UrlRule::Core));
        assert_eq!(url_rule_at("---https://x.test", 3), Some(UrlRule::Core));
        let text = "https://x.test/a*";
        let mut finder = UrlFinder::new(text);
        assert_eq!(
            finder.url_end(0, text.len(), UrlRule::Core),
            Some(text.len())
        );
        assert_eq!(finder.url_end(0, 15, UrlRule::Core), Some(15));
    }

    #[test]
    fn sees_max_length_utf16_units_past_the_scheme() {
        let text = format!("https://x.test/{}", "a".repeat(MAX_LENGTH));
        let end = UrlFinder::new(&text).url_end(0, text.len(), UrlRule::Inline);
        assert_eq!(end, Some("https:".len() + MAX_LENGTH));
        // An astral letter is two UTF-16 units: after `//x.test/`, 4,995 of them fit.
        let text = format!("https://x.test/{}", "\u{1d49c}".repeat(MAX_LENGTH));
        let end = UrlFinder::new(&text).url_end(0, text.len(), UrlRule::Inline);
        assert_eq!(end, Some("https://x.test/".len() + 4 * 4_995));
    }

    #[test]
    fn finds_the_same_urls_in_any_order() {
        // Views of 10,000 units reach across several URLs, through letters of 1 to 4 bytes.
        let text = ["\u{e9}", "\u{1d49c}", "a", "\u{65e5}"]
            .iter()
            .map(|letter| format!("https://x.test/{} ", letter.repeat(3_000)))
            .collect::<String>()
            .repeat(2);
        let starts: Vec<usize> = text.match_indices("https:").map(|(at, _)| at).collect();
        let fresh: Vec<Option<usize>> = starts
            .iter()
            .map(|&at| UrlFinder::new(&text).url_end(at, text.len(), UrlRule::Inline))
            .collect();
        let mut finder = UrlFinder::new(&text);
        let in_order: Vec<Option<usize>> = starts
            .iter()
            .map(|&at| finder.url_end(at, text.len(), UrlRule::Inline))
            .collect();
        assert_eq!(in_order, fresh);
        let reversed: Vec<Option<usize>> = starts
            .iter()
            .rev()
            .map(|&at| finder.url_end(at, text.len(), UrlRule::Inline))
            .collect();
        assert_eq!(reversed.into_iter().rev().collect::<Vec<_>>(), fresh);
    }
}
