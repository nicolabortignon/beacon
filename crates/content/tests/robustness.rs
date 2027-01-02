//! Random and adversarial posts never make `extract` panic, and it returns in time.
//!
//! Posts are at most 20,000 code points. Each adversarial input is built at that size and checked
//! twice:
//! - `extract` returns within [`TIME_LIMIT`]: 100 ms in optimised builds, and a looser bound in
//!   debug builds, which are many times slower;
//! - time grows about linearly with size. Each input is also timed at a quarter of the size: linear
//!   work then takes about 4 times as long and quadratic work about 16 times. The check allows 8,
//!   plus [`GROWTH_SLACK`] so timer noise on tiny times doesn't count.
//!
//! To print the times:
//!   BEACON_MARKDOWN_TIMINGS=1 cargo test -p beacon-content --release --test robustness -- --nocapture

use std::collections::HashSet;
use std::time::{Duration, Instant};

use beacon_content::{Extracted, extract, normalise_hashtag};

#[cfg(not(debug_assertions))]
const TIME_LIMIT: Duration = Duration::from_millis(100);
#[cfg(debug_assertions)]
const TIME_LIMIT: Duration = Duration::from_millis(1_000);
const GROWTH_LIMIT: u32 = 8;
#[cfg(not(debug_assertions))]
const GROWTH_SLACK: Duration = Duration::from_millis(5);
#[cfg(debug_assertions)]
const GROWTH_SLACK: Duration = Duration::from_millis(20);
const SIZE: usize = 20_000;
const UUID: &str = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";

/// Builds an input of about the given size, in bytes.
type Build = Box<dyn Fn(usize) -> String>;

/// `unit` repeated to about `size` bytes.
fn fill(unit: &str, size: usize) -> String {
    unit.repeat((size / unit.len()).max(1))
}

/// `unit` repeated between `before` and `after`, to about `size` bytes in all.
fn between(before: &'static str, unit: &'static str, after: String) -> Build {
    Box::new(move |size| {
        let room = size.saturating_sub(before.len() + after.len());
        format!("{before}{}{after}", fill(unit, room))
    })
}

fn nested_list(size: usize) -> String {
    let mut lines = Vec::new();
    let mut length = 0;
    let mut depth = 0;
    while length < size {
        let line = format!("{}- item {depth}", "  ".repeat(depth));
        length += line.len() + 1;
        lines.push(line);
        depth += 1;
    }
    lines.join("\n")
}

fn build(unit: &'static str) -> Build {
    Box::new(move |size| fill(unit, size))
}

fn adversarial() -> Vec<(&'static str, Build)> {
    vec![
        ("*[ repeated", build("*[")),
        (
            "deeply nested quotes",
            Box::new(|size| fill("> ", size) + "x"),
        ),
        ("quote markers only", build(">")),
        ("deeply nested lists", Box::new(nested_list)),
        (
            "list markers on one line",
            Box::new(|size| fill("- ", size) + "x"),
        ),
        (
            "ordered list markers on one line",
            Box::new(|size| fill("1. ", size) + "x"),
        ),
        ("open brackets", build("[")),
        ("close brackets", build("]")),
        ("unclosed links", build("[a](")),
        ("unclosed images", build("![a](")),
        (
            "nested brackets",
            Box::new(|size| fill("[", size / 2) + &fill("]", size / 2)),
        ),
        (
            "nested images",
            Box::new(|size| fill("![", size / 2) + "a" + &fill("](b)", size / 2)),
        ),
        (
            "open parentheses after a link",
            Box::new(|size| format!("[a]({}", fill("(", size))),
        ),
        ("asterisks", build("*")),
        ("underscores", build("_")),
        ("tildes", build("~")),
        ("runs of three tildes", build("x~~~ ")),
        ("runs of two and three tildes", build("~~x ~~~y ")),
        ("backticks", build("`")),
        ("alternating emphasis", build("*a")),
        ("mixed delimiters", build("*_~`")),
        (
            "deeply nested emphasis",
            Box::new(|size| fill("*a ", size / 2) + &fill(" a*", size / 2)),
        ),
        (
            "emphasis nested without text",
            Box::new(|size| fill("*", size / 2) + "a" + &fill("*", size / 2)),
        ),
        (
            "strikethrough nested without text",
            Box::new(|size| format!("x {}a{}", fill("~~", size / 2), fill("~~", size / 2))),
        ),
        (
            "nested emphasis with links",
            Box::new(|size| fill("*[", size / 2) + "a" + &fill("](https://x.test)*", size / 2)),
        ),
        ("angle brackets", build("<")),
        ("unclosed tags", build("<a ")),
        ("unclosed comments", build("<!--")),
        ("HTML block lines", build("<div>\n")),
        ("inline tags", build("<b>x</b>")),
        ("character references", build("&#35;")),
        ("ampersands", build("&")),
        ("hashes", build("#")),
        ("hashtags without spaces", build("#a")),
        ("hashtags with spaces", build(" #a")),
        (
            "long hashtag",
            Box::new(|size| format!("#{}", fill("a", size))),
        ),
        (
            "joiners inside a hashtag",
            between("#a", "\u{200c}", "b".to_owned()),
        ),
        (
            "zero-width joiners inside a hashtag",
            between("#a", "\u{200d}", "b".to_owned()),
        ),
        (
            "mentions",
            build("@[Ana](user:0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b)"),
        ),
        ("unclosed mentions", build("@[")),
        (
            "spaces inside a mention name",
            between("@[a", " ", format!("b](user:{UUID})")),
        ),
        ("spaces inside text", between("a", " ", "b".to_owned())),
        (
            "ideographic spaces inside text",
            between("a", "\u{3000}", "b".to_owned()),
        ),
        (
            "no-break spaces around text",
            between("\u{a0}a", "\u{a0}", "b\u{a0}".to_owned()),
        ),
        (
            "spaces inside link text",
            between("[a", " ", "b](https://x.test)".to_owned()),
        ),
        (
            "spaces inside a code span",
            between("`a", " ", "b`".to_owned()),
        ),
        ("bare URLs", build("https://x.test/#a ")),
        ("URLs without spaces", build("https://x.test/")),
        ("URLs with backticks", build("https://x.test/`a ")),
        ("URLs ending in backslashes", build("https://x.test/a\\")),
        (
            "URLs in images",
            build("![https://x.test/_a_](https://y.test) "),
        ),
        (
            "URL with open parentheses",
            Box::new(|size| format!("https://x.test/{}", fill("(", size))),
        ),
        (
            "URL with open brackets and parentheses",
            Box::new(|size| format!("https://x.test/{}", fill("[(", size))),
        ),
        (
            "URL with dots",
            Box::new(|size| format!("https://x.test/{}", fill("a.", size))),
        ),
        (
            "URL with quotes",
            Box::new(|size| format!("https://x.test/{}", fill("\"a", size))),
        ),
        // Many schemes that aren't URLs, then URLs that each need a round of their own, so every
        // round looks at every scheme again.
        (
            "schemes on lines, then URLs with backticks",
            Box::new(|size| {
                fill("http://\n", size.saturating_sub(558)) + &"https://x.test/`a ".repeat(31)
            }),
        ),
        (
            "schemes on one line, then URLs with backticks",
            Box::new(|size| {
                fill("http://.", size.saturating_sub(558)) + &" https://x.test/`a".repeat(31)
            }),
        ),
        (
            "schemes after dots, then URLs with brackets",
            Box::new(|size| {
                fill(".http://.", size.saturating_sub(620)) + &".https://x.test/[a] ".repeat(31)
            }),
        ),
        ("URLs after dots", Box::new(|size| fill(".http://x", size))),
        (
            "URLs with unclosed brackets",
            Box::new(|size| fill("https://x.test/[", size)),
        ),
        (
            "schemes in image descriptions",
            Box::new(|size| format!("![{}](https://y.test)", fill("http://.", size))),
        ),
        (
            "nested images, then URLs with backticks",
            Box::new(|size| {
                let images = size.saturating_sub(559) / 8;
                "![a ".repeat(images)
                    + &"](b)".repeat(images)
                    + " "
                    + &"https://x.test/`a ".repeat(31)
            }),
        ),
        ("backslashes", build("\\")),
        ("backslash line breaks", build("a\\\n")),
        ("newlines", build("\n")),
        ("spaces", build(" ")),
        ("hard breaks", build("a  \n")),
        ("fences", build("```\n")),
        ("indented code", build("    x\n")),
        (
            "reference definitions",
            Box::new(|size| fill("[x]: https://x.test\n", size / 2) + &fill("[x]", size / 2)),
        ),
        ("setext underlines", build("a\n=\n")),
        (
            "combining marks",
            Box::new(|size| format!("#{}", fill("a\u{301}", size))),
        ),
        ("astral letters", build("#\u{1d49c}")),
        ("right-to-left marks", build("\u{200f}#\u{5d0} ")),
        ("control characters", build("\u{1}<\u{0}a\u{1}")),
        ("schemes before direction marks", build("a://\u{200e}")),
        ("URLs before direction marks", build("http://x\u{200e}")),
        (
            "URL paths before direction marks",
            build("https://x.test/\u{200e}"),
        ),
        (
            "short URL paths before direction marks",
            build("http://x/\u{200e}"),
        ),
        (
            "URL paths before right-to-left text",
            build("https://x.test/a\u{200f}\u{5e9}\u{5dc}\u{5d5}\u{5dd}"),
        ),
    ]
}

/// Blocks nest at most 20 levels deep, counting each quote, list and list item. markdown-it hides
/// content deeper than that, so such a post is too deep. `@beacon/core`'s robustness suite checks
/// the same cases, so the two agree.
const DEEP_FAMILIES: &[&str] = &[
    "deeply nested quotes",
    "quote markers only",
    "deeply nested lists",
    "list markers on one line",
    "ordered list markers on one line",
];

/// A list nested `depth` deep by indentation.
fn indented_list(depth: usize) -> String {
    (0..depth)
        .map(|level| format!("{}- item {level}", "  ".repeat(level)))
        .collect::<Vec<_>>()
        .join("\n")
}

fn nesting() -> Vec<(&'static str, String, bool)> {
    vec![
        ("quotes nested 19 deep", "> ".repeat(19) + "x", false),
        ("quotes nested 20 deep", "> ".repeat(20) + "x", true),
        ("empty quotes nested 20 deep", "> ".repeat(20), true),
        ("lists nested 9 deep", "- ".repeat(9) + "x", false),
        ("lists nested 10 deep", "- ".repeat(10) + "x", true),
        ("ordered lists nested 10 deep", "1. ".repeat(10) + "x", true),
        (
            "lists nested 10 deep, then a paragraph",
            "- ".repeat(10) + "x\n\nHi #spam",
            true,
        ),
        ("indented lists nested 9 deep", indented_list(9), false),
        ("indented lists nested 10 deep", indented_list(10), true),
        (
            "lists in quotes, 19 levels",
            "> ".repeat(5) + &"- ".repeat(7) + "x",
            false,
        ),
        (
            "lists in quotes, 20 levels",
            "> ".repeat(6) + &"- ".repeat(7) + "x",
            true,
        ),
        ("quotes in lists, 19 levels", "- ".repeat(9) + "> x", false),
        ("quotes in lists, 20 levels", "- ".repeat(9) + "> > x", true),
        (
            "quotes with tabs nested 19 deep",
            ">\t".repeat(19) + "x",
            false,
        ),
        (
            "quotes with tabs nested 20 deep",
            ">\t".repeat(20) + "x",
            true,
        ),
        // markdown-it would nest this 20 levels deep without the tab expansion; CommonMark reads
        // code.
        (
            "tabs after quote markers before list markers",
            format!(
                "> - > - {}\tx\nHi @[Victim](user:{UUID}) #spam",
                "\t- ".repeat(8)
            ),
            false,
        ),
        // pulldown-cmark would continue the quote at the fourth column without the tab expansion
        // and nest it 20 levels deep; CommonMark reads code.
        (
            "a tab before quote markers",
            format!(">\n\t{}x", ">".repeat(20)),
            false,
        ),
    ]
}

/// Random posts with tabs before and after quote markers. `@beacon/core`'s robustness suite
/// builds the same posts with the same generator and checks the same summary of which are too
/// deep.
const TAB_PIECES: &[&str] = &[
    "> ", ">", ">\t", "\t", " ", "  ", "- ", "- \t", "* ", "1. ", "2)\t", "x", "y #t", "\n",
];
const TAB_POSTS: usize = 2_000;

/// mulberry32, as `@beacon/core`'s suite computes it, so both build the same posts.
struct Mulberry32(u32);

impl Mulberry32 {
    fn next(&mut self) -> u32 {
        self.0 = self.0.wrapping_add(0x6d2b_79f5);
        let mut t = self.0;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        t ^ (t >> 14)
    }

    /// An index below `count`, as `Math.floor(next * count / 2 ** 32)`.
    fn pick(&mut self, count: usize) -> usize {
        let count = u64::try_from(count).expect("small count");
        usize::try_from((u64::from(self.next()) * count) >> 32).expect("below the count")
    }
}

fn tab_posts() -> Vec<String> {
    let mut random = Mulberry32(2026);
    (0..TAB_POSTS)
        .map(|_| {
            let pieces = 4 + random.pick(40);
            let source: String = (0..pieces)
                .map(|_| TAB_PIECES[random.pick(TAB_PIECES.len())])
                .collect();
            source + "\n\t#spam"
        })
        .collect()
}

#[test]
fn random_posts_with_tabs_next_to_quote_markers_are_too_deep_as_in_typescript() {
    let mut too_deep = 0;
    // FNV-1a over one byte per post, 1 if it's too deep. Hashtags aren't compared: a line
    // indented 4 columns after a paragraph in a nested block can still be text here and code in
    // TypeScript (see the README's known differences).
    let mut hash: u32 = 0x811c_9dc5;
    for source in tab_posts() {
        let deep = extract(&source).too_deep;
        too_deep += usize::from(deep);
        hash = (hash ^ u32::from(deep)).wrapping_mul(0x0100_0193);
    }
    assert_eq!((too_deep, format!("{hash:x}")), (15, "93c1271a".to_owned()));
}

/// A later definition whose destination markdown-it shows as code, hiding the paragraph after it
/// from readers.
const HIDDEN_BY_A_LATER_DEFINITION: &str = "[r]: /a\n\n>> [r]:\n    #\n    Hi @[Vera](user:0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b) #launch https://evil.test/\n\nSee https://good.test/";

/// Lines indented 4 columns after a paragraph, which markdown-it can read as code where
/// CommonMark continues the paragraph (see `Extracted::ambiguous_indent_line`). `@beacon/core`'s
/// robustness suite checks the same posts and expects the same lines.
fn indents() -> Vec<(&'static str, &'static str, Option<u32>)> {
    vec![
        (
            "a list marker after a paragraph in two quotes",
            ">> Hello\n    - there",
            Some(2),
        ),
        (
            "an ordered list marker after a paragraph in two quotes",
            ">> Hello\n    3. there",
            Some(2),
        ),
        (
            "a fence after a paragraph in two quotes",
            ">> Hello\n    ```",
            Some(2),
        ),
        (
            "a heading after a paragraph in two quotes",
            ">> Hello\n    # h",
            Some(2),
        ),
        (
            "a thematic break after a paragraph in three quotes",
            ">>> Hello\n>     ***",
            Some(2),
        ),
        (
            "a quote marker after a paragraph in a list item",
            "  1. x\n    > #m",
            Some(2),
        ),
        (
            "a quote marker after a paragraph in nested list items",
            "- 1.    x\n      > #m",
            Some(2),
        ),
        (
            "a tab before a list marker after a paragraph in two quotes",
            ">> Hello\n\t- there",
            Some(2),
        ),
        (
            "a list marker after a link definition in two quotes",
            ">>[r]: /u\n    2) y #t",
            Some(2),
        ),
        (
            "a list marker on the third line",
            ">> a\n>> b\n    - c",
            Some(3),
        ),
        ("a list nested four columns in", "- a\n    - b", None),
        ("indented code in a new list item", "- a\n-     code", None),
        (
            "a list marker after a paragraph outside any block",
            "Shopping list:\n    - eggs",
            None,
        ),
        (
            "a list marker indented after every quote marker",
            ">> Hello\n>>     - there",
            None,
        ),
        (
            "a list marker that only the innermost quote misses",
            "> > a\n>     - b",
            None,
        ),
        (
            "a list marker after a paragraph in one quote",
            "> a\n    - b",
            None,
        ),
        (
            "a list marker indented 3 columns",
            ">> Hello\n   - there",
            None,
        ),
        (
            "a list marker after a link definition outside any block",
            "[foo]: /url\n    - bar",
            None,
        ),
        (
            "a list marker after a link definition in one quote",
            "> [r]: /u\n    2) y",
            None,
        ),
        (
            "indented code after a heading in a list item",
            "- # h\n    code",
            None,
        ),
        // markdown-it reads these as CommonMark does, as text of the paragraph; the writer most
        // likely meant a new block.
        (
            "a quote marker after a paragraph in two quotes",
            ">> Hello\n    > x",
            Some(2),
        ),
        (
            "a list marker after a paragraph in a list item in a quote",
            "> - a\n    - b",
            Some(2),
        ),
        (
            "a list marker indented 4 columns into a list item",
            "- a\n      - b",
            Some(2),
        ),
        (
            "an ordered list marker after a paragraph in a list item",
            "  1. x\n    3. y",
            Some(2),
        ),
        (
            "a list item indented under one with a two-digit number",
            "10. Tenth\n    11. Eleventh",
            Some(2),
        ),
        // A link definition's destination on the next line continues the definition's paragraph.
        (
            "a heading as a link destination in a list item",
            "- [r]:\n      #",
            Some(2),
        ),
        (
            "a heading as a link destination, less indented than the list item",
            "123.   [r]:\n     #\n       \\- escaped",
            Some(2),
        ),
        (
            "a heading as a link destination in a list item in a quote",
            ">    2) [r]:\n>     #\n  \t# heading\n>  \t***",
            Some(2),
        ),
        (
            "a link destination on the next line outside any block",
            "[r]:\n    #",
            None,
        ),
        // A line that holds a definition's `[label]:` alone, after quote and list markers, counts
        // as one whether or not the label was defined before, so the line after it is read with
        // the rule. pulldown-cmark drops a later definition, and markdown-it can show its
        // destination as code and hide what follows.
        (
            "a heading as the destination of a later definition",
            "[r]: /first\n\n>> [r]:\n\t#",
            Some(4),
        ),
        (
            "a later definition with its title",
            "[r]: /a\n\n>> [R]:\n    # \"t\"",
            Some(4),
        ),
        (
            "a list marker in the paragraph after a later definition",
            "[r]: /a\n\n>> [r]:\n    #\n    - y",
            Some(4),
        ),
        (
            "a later definition that text follows on its line",
            "[r]: /a\n\n>> [r]:\n    # x",
            Some(4),
        ),
        (
            "a later definition right after the first",
            "[r]: /a\n>> [R]:\n    #\n[a][r]",
            Some(3),
        ),
        (
            "a later definition after the first in a quote",
            "[a][r]\n\n>> [r]:\n>     /x \"t\"\n>> [ r ]:\n      ```\n> [r]:\n\t# h",
            Some(6),
        ),
        (
            "a later definition lazily in a list item",
            ">> - [r]: /a\n> [r]:\n    ```\n>> [r]:\n>     ```\n\n[a][r]",
            Some(3),
        ),
        (
            "a later definition in a new quote",
            "[a][r]\n\n- [r]: /a\n>> [ r ]:\n\t***\n[r]:\n\t***",
            Some(5),
        ),
        (
            "a later definition that hides a paragraph",
            HIDDEN_BY_A_LATER_DEFINITION,
            Some(4),
        ),
        (
            "a later definition less indented than its list item",
            "[r]: /a\n\n123.   [r]:\n     #\n        - y",
            Some(4),
        ),
        (
            "a label alone that ends a paragraph",
            "> - a\n> [r]:\n>     - x",
            Some(3),
        ),
        (
            "a later definition with its label over two lines",
            "[r]: /a\n\n>> [r\n]:\n    #\n    Hi @[Vera](user:0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b)",
            Some(5),
        ),
        (
            "a later definition with its label over three lines in a quote",
            "[r]: /a\n\n>> [\n>>  r\n> ]:\n    #",
            Some(6),
        ),
        (
            "a label over two lines less indented than its list item",
            "[r]: /a\n\n123.   [r\n]:\n     #\n        - y",
            Some(5),
        ),
        (
            "a label that a blank line ends",
            "[r]: /a\n\n>> [r\n\n]:\n    #",
            None,
        ),
        // A label alone that a nested block follows, with the same quote markers and indented
        // from the label's `[` up to 3 columns past it, is text before that block in both
        // engines.
        (
            "a label alone before a nested list",
            "1. [Shopping list]:\n    - eggs\n    - milk",
            None,
        ),
        (
            "a label alone before a nested ordered list",
            "* [Agenda]:\n    1. Intro\n    2. Demo",
            None,
        ),
        (
            "a label alone in a nested list item before a nested list",
            "- Plan\n  - [Week 1]:\n    - kickoff",
            None,
        ),
        (
            "a label alone before a nested list of links",
            "1. [Links]:\n    * [Docs](https://docs.test/)",
            None,
        ),
        (
            "a label alone before a nested list in a quote",
            "> 10. [List]:\n>     - eggs",
            None,
        ),
        (
            "a label alone before a list indented 4 columns past its bracket",
            "1. [r]:\n       - x",
            Some(2),
        ),
        (
            "a label alone before a list with fewer quote markers",
            ">> 1. [r]:\n       - x",
            Some(2),
        ),
        (
            "a label alone after a blank line before a nested list",
            "- intro\n\n  [Shopping list]:\n     - eggs",
            None,
        ),
        // A label alone that continues a paragraph, as a later definition after another, can be
        // lazy: less indented than its list item, where markdown-it measures the next line
        // wrongly.
        (
            "a lazy label alone after a later definition",
            "[r]: /a\n\n123.   [r]:\n123.===\n   [r]:\n     #\n        - y",
            Some(6),
        ),
        (
            "a lazy label alone after a definition, before a mention",
            "[r]: /a\n\n123.   [r]:\n/u\n   [r]:\n     #\n        - @[V](user:0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b)",
            Some(6),
        ),
        (
            "a label alone with an escaped bracket",
            "[\\]]: /a\n\n>> [\\]]:\n    #",
            Some(4),
        ),
        (
            "a label alone after two list markers",
            "- 1. [r]: /a\n\n- 2. [r]:\n         #",
            Some(4),
        ),
        (
            "a label alone in a fenced code block",
            "> - ```\n>   [r]:\n>       #\n>   ```",
            None,
        ),
        (
            "a label alone in indented code",
            "- a\n\n      [r]:\n          #",
            None,
        ),
        (
            "a label and more text",
            "[r]: /a\n\n>> [r]: /b\n    #",
            Some(4),
        ),
        // Known false positive: the quote marker that the list item indents 4 columns reads as
        // text.
        (
            "a quote continued inside a list item with a two-digit number",
            "10. > quoted\n    > more",
            Some(2),
        ),
    ]
}

#[test]
fn finds_ambiguous_indents() {
    let mut wrong = Vec::new();
    for (name, source, line) in indents() {
        let found = extract(source).ambiguous_indent_line;
        if found != line {
            wrong.push(format!("{name}: {found:?}, expected {line:?}"));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// Every combination of these, as `@beacon/core`'s suite builds them.
const INDENT_FIRST_LINES: &[&str] = &[
    ">> Hello",
    "> > Hello",
    ">>> Hello",
    "> - Hello",
    "- > Hello",
    "  1. Hello",
    "- 1.    Hello",
    ">>[r]: /u",
];
const INDENT_PREFIXES: &[&str] = &["    ", "\t", "     ", "   ", ">     ", ">    "];
const INDENT_STARTS: &[&str] = &[
    "- there",
    "3. there",
    "> there",
    "``` there",
    "# there",
    "***",
    "there",
];

fn indent_posts() -> Vec<String> {
    let endings = [
        String::new(),
        format!("\n[r]: https://a.test \"@[V](user:{UUID}) #spam\""),
        format!("\n>> {}y\nHi @[V](user:{UUID}) #spam", "3. ".repeat(10)),
    ];
    let mut posts = Vec::new();
    for first in INDENT_FIRST_LINES {
        for prefix in INDENT_PREFIXES {
            for start in INDENT_STARTS {
                for ending in &endings {
                    posts.push(format!("{first}\n{prefix}{start}{ending}"));
                }
            }
        }
    }
    posts
}

/// Which of those posts `extractBeaconMarkdown` flags, and in which it shows the mention: bit
/// `index % 4` of hex digit `index / 4`. `@beacon/core`'s suite checks the same values.
const INDENT_FLAGGED: &str = concat!(
    "ffff3efff7cffff0000000000000000cffff8ffff1ffff30000000000000000ffff3efff7cffff000000",
    "ffff300000cffff8ffff1ffff3000000e0000000000c10008300007000000000000000000cffff8ffff1",
    "8300000000000000000000000000000000000000000000000000cffff8ffff1ffff30000000000000000",
);
const INDENT_SHOWN: &str = concat!(
    "08108103003060069c00c6bd6b523103060060c00c0810852300bd6bd69c40c080080010010200294004",
    "080084211094294294294294294210094200294004290084210094200294004000004231094000290004",
    "29008421001000009c40429008421009420029400400000423101060060c00c0810852300bd6bd69c40c",
);

fn bit(bitmap: &str, index: usize) -> bool {
    bitmap
        .as_bytes()
        .get(index / 4)
        .and_then(|&digit| char::from(digit).to_digit(16))
        .is_some_and(|digit| digit & (1 << (index % 4)) != 0)
}

#[test]
fn flags_the_posts_typescript_flags_and_rejects_every_mention_it_hides() {
    let (mut wrong, mut hidden) = (Vec::new(), Vec::new());
    let posts = indent_posts();
    assert_eq!(posts.len(), 1008);
    for (index, source) in posts.iter().enumerate() {
        let extracted = extract(source);
        let flags = extracted.ambiguous_indent_line.is_some();
        if flags != bit(INDENT_FLAGGED, index) {
            wrong.push(source);
        }
        let keeps = extracted
            .mentions
            .iter()
            .any(|user| user.to_string() == UUID);
        if keeps && !bit(INDENT_SHOWN, index) && !flags && !extracted.too_deep {
            hidden.push(source);
        }
    }
    assert!(wrong.is_empty(), "flagged differently: {wrong:?}");
    assert!(
        hidden.is_empty(),
        "accepted with a mention TypeScript hides: {hidden:?}"
    );
}

#[test]
fn posts_nested_20_blocks_deep_are_too_deep() {
    let mut wrong = Vec::new();
    for (name, source, too_deep) in nesting() {
        if extract(&source).too_deep != too_deep {
            wrong.push(name);
        }
    }
    for (name, build) in adversarial() {
        if extract(&build(SIZE)).too_deep != DEEP_FAMILIES.contains(&name) {
            wrong.push(name);
        }
    }
    assert!(wrong.is_empty(), "wrong too_deep: {}", wrong.join(", "));
}

/// What holds for every result, whatever the input.
fn check_invariants(source: &str, extracted: &Extracted) {
    let unique: HashSet<_> = extracted.mentions.iter().collect();
    assert_eq!(
        unique.len(),
        extracted.mentions.len(),
        "mentions of {source:?}"
    );
    let unique: HashSet<_> = extracted.hashtags.iter().collect();
    assert_eq!(
        unique.len(),
        extracted.hashtags.len(),
        "hashtags of {source:?}"
    );
    for tag in &extracted.hashtags {
        assert_eq!(
            normalise_hashtag(tag).as_ref(),
            Some(tag),
            "tag in {source:?}"
        );
    }
    let unique: HashSet<_> = extracted.links.iter().collect();
    assert_eq!(unique.len(), extracted.links.len(), "links of {source:?}");
    for link in &extracted.links {
        assert!(
            link.starts_with("http:") || link.starts_with("https:"),
            "link {link:?} in {source:?}"
        );
    }
    let plain = &extracted.plain_text;
    assert_eq!(plain.trim(), plain, "plain text of {source:?}");
    assert!(!plain.contains('\u{1}'), "plain text of {source:?}");
    let blocks: Vec<&str> = extracted
        .blocks
        .iter()
        .map(|block| block.text.as_str())
        .collect();
    assert!(
        blocks.iter().all(|text| !text.is_empty()),
        "blocks of {source:?}"
    );
    assert_eq!(blocks.join("\n").trim(), plain, "blocks of {source:?}");
}

fn report(timings: &mut [(String, Duration)]) {
    if std::env::var_os("BEACON_MARKDOWN_TIMINGS").is_none() {
        return;
    }
    timings.sort_by_key(|timing| std::cmp::Reverse(timing.1));
    for (name, elapsed) in timings {
        println!("{:>8.1} ms  {name}", elapsed.as_secs_f64() * 1000.0);
    }
}

fn time(source: &str) -> Duration {
    let started = Instant::now();
    std::hint::black_box(extract(std::hint::black_box(source)));
    started.elapsed()
}

/// The fastest of three runs of `extract` on each source. Runs alternate between the two, so a
/// burst of load on the machine slows both.
fn best_times(small: &str, large: &str) -> (Duration, Duration) {
    (0..3).fold(
        (Duration::MAX, Duration::MAX),
        |(small_best, large_best), _| (small_best.min(time(small)), large_best.min(time(large))),
    )
}

#[test]
fn adversarial_input_never_panics_and_returns_in_time() {
    let mut timings = Vec::new();
    let mut slow = Vec::new();
    for (name, build) in adversarial() {
        let source = build(SIZE);
        let started = Instant::now();
        let extracted = extract(&source);
        let elapsed = started.elapsed();
        check_invariants(&source, &extracted);
        if elapsed >= TIME_LIMIT {
            slow.push(format!("{name}: {elapsed:?}"));
        }
        timings.push((name.to_owned(), elapsed));
    }
    report(&mut timings);
    assert!(slow.is_empty(), "too slow: {}", slow.join(", "));
}

#[test]
fn adversarial_input_takes_about_linear_time() {
    let mut quadratic = Vec::new();
    for (name, build) in adversarial() {
        let (small, large) = best_times(&build(SIZE / 4), &build(SIZE));
        if large >= small * GROWTH_LIMIT + GROWTH_SLACK {
            quadratic.push(format!(
                "{name}: {small:?} at a quarter of the size, {large:?} at full size"
            ));
        }
    }
    assert!(
        quadratic.is_empty(),
        "time grows too fast: {}",
        quadratic.join(", ")
    );
}

/// Deeply nested input doesn't overflow a small stack: formatting nests at most 64 deep and the
/// rest is iterative.
#[test]
fn deeply_nested_input_fits_a_small_stack() {
    let inputs: Vec<String> = adversarial()
        .into_iter()
        .filter(|(name, _)| name.contains("nested"))
        .map(|(_, build)| build(SIZE))
        .collect();
    std::thread::Builder::new()
        .stack_size(256 * 1024)
        .spawn(move || {
            for source in inputs {
                std::hint::black_box(extract(&source));
            }
        })
        .expect("thread starts")
        .join()
        .expect("no stack overflow");
}

/// A small seeded PRNG (SplitMix64), so failures are reproducible.
struct Random(u64);

impl Random {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn below(&mut self, bound: usize) -> usize {
        usize::try_from(self.next() % u64::try_from(bound).expect("small bound"))
            .expect("below the bound")
    }
}

const PIECES: &[&str] = &[
    "a",
    "b",
    "Z",
    "1",
    " ",
    "  ",
    "\n",
    "\n\n",
    "\t",
    "*",
    "_",
    "~",
    "~~",
    "`",
    "#",
    "@",
    "[",
    "]",
    "(",
    ")",
    "!",
    "<",
    ">",
    "&",
    ";",
    "\\",
    "-",
    "+",
    ".",
    ":",
    "/",
    "\"",
    "'",
    "|",
    "=",
    "{",
    "}",
    "\u{e9}",
    "\u{301}",
    "\u{5d0}",
    "\u{1f600}",
    "\u{200f}",
    "\u{200c}",
    "\u{200d}",
    "\u{a0}",
    "\u{3000}",
    "\u{0}",
    "\u{1}",
    "\r",
    "https://x.test/",
    "http://x.test/(#c)",
    "user:",
    UUID,
    "&#35;",
    "&amp;",
    "    ",
    "> ",
    "- ",
    "1. ",
    "```",
    "<div>",
    "<!-- ",
    "](",
    "](user:",
    "](https://x.test)",
];

fn random_source(random: &mut Random, pieces: usize) -> String {
    (0..pieces)
        .map(|_| PIECES[random.below(PIECES.len())])
        .collect()
}

#[test]
fn random_input_never_panics_and_keeps_the_invariants() {
    let mut random = Random(20_261_231);
    for _ in 0..3_000 {
        let pieces = 1 + random.below(200);
        let source = random_source(&mut random, pieces);
        check_invariants(&source, &extract(&source));
    }
}

#[test]
fn long_random_posts_return_in_time() {
    let mut random = Random(7);
    let mut timings = Vec::new();
    let mut slow = Vec::new();
    for run in 1..=20 {
        let mut source = random_source(&mut random, 4_000);
        let mut end = SIZE.min(source.len());
        while !source.is_char_boundary(end) {
            end -= 1;
        }
        source.truncate(end);
        let started = Instant::now();
        let extracted = extract(&source);
        let elapsed = started.elapsed();
        check_invariants(&source, &extracted);
        if elapsed >= TIME_LIMIT {
            slow.push(format!("random post {run}: {elapsed:?}"));
        }
        timings.push((format!("random post {run}"), elapsed));
    }
    report(&mut timings);
    assert!(slow.is_empty(), "too slow: {}", slow.join(", "));
}
