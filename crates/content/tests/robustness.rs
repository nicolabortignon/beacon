//! Random and adversarial posts never make `extract` panic, and it returns in time.
//!
//! Posts are at most 20,000 code points. The time bound is generous so slow CI machines and debug
//! builds don't make the suite flaky. To print the times:
//!   BEACON_MARKDOWN_TIMINGS=1 cargo test -p beacon-content --test robustness -- --nocapture

use std::collections::HashSet;
use std::time::{Duration, Instant};

use beacon_content::{Extracted, extract, normalise_hashtag};

const TIME_LIMIT: Duration = Duration::from_millis(500);
const SIZE: usize = 20_000;

/// `unit` repeated to about `size` bytes.
fn fill(unit: &str, size: usize) -> String {
    unit.repeat((size / unit.len()).max(1))
}

fn nested_list() -> String {
    let mut lines = Vec::new();
    let mut length = 0;
    let mut depth = 0;
    while length < SIZE {
        let line = format!("{}- item {depth}", "  ".repeat(depth));
        length += line.len() + 1;
        lines.push(line);
        depth += 1;
    }
    lines.join("\n")
}

fn adversarial() -> Vec<(&'static str, String)> {
    let half = SIZE / 2;
    vec![
        ("*[ repeated", fill("*[", SIZE)),
        ("deeply nested quotes", fill("> ", SIZE) + "x"),
        ("quote markers only", fill(">", SIZE)),
        ("deeply nested lists", nested_list()),
        ("list markers on one line", fill("- ", SIZE) + "x"),
        ("ordered list markers on one line", fill("1. ", SIZE) + "x"),
        ("open brackets", fill("[", SIZE)),
        ("close brackets", fill("]", SIZE)),
        ("unclosed links", fill("[a](", SIZE)),
        ("unclosed images", fill("![a](", SIZE)),
        ("nested brackets", fill("[", half) + &fill("]", half)),
        (
            "open parentheses after a link",
            format!("[a]({}", fill("(", SIZE)),
        ),
        ("asterisks", fill("*", SIZE)),
        ("underscores", fill("_", SIZE)),
        ("tildes", fill("~", SIZE)),
        ("runs of three tildes", fill("x~~~ ", SIZE)),
        ("runs of two and three tildes", fill("~~x ~~~y ", SIZE)),
        ("backticks", fill("`", SIZE)),
        ("alternating emphasis", fill("*a", SIZE)),
        ("mixed delimiters", fill("*_~`", SIZE)),
        (
            "deeply nested emphasis",
            fill("*a ", half) + &fill(" a*", half),
        ),
        ("angle brackets", fill("<", SIZE)),
        ("unclosed tags", fill("<a ", SIZE)),
        ("unclosed comments", fill("<!--", SIZE)),
        ("HTML block lines", fill("<div>\n", SIZE)),
        ("inline tags", fill("<b>x</b>", SIZE)),
        ("character references", fill("&#35;", SIZE)),
        ("ampersands", fill("&", SIZE)),
        ("hashes", fill("#", SIZE)),
        ("hashtags without spaces", fill("#a", SIZE)),
        ("hashtags with spaces", fill(" #a", SIZE)),
        ("long hashtag", format!("#{}", fill("a", SIZE))),
        (
            "mentions",
            fill("@[Ana](user:0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b)", SIZE),
        ),
        ("unclosed mentions", fill("@[", SIZE)),
        ("bare URLs", fill("https://x.test/#a ", SIZE)),
        ("URLs without spaces", fill("https://x.test/", SIZE)),
        ("URLs with backticks", fill("https://x.test/`a ", SIZE)),
        (
            "URLs ending in backslashes",
            fill("https://x.test/a\\", SIZE),
        ),
        (
            "URLs in images",
            fill("![https://x.test/_a_](https://y.test) ", SIZE),
        ),
        (
            "URL with open parentheses",
            format!("https://x.test/{}", fill("(", SIZE)),
        ),
        (
            "URL with open brackets and parentheses",
            format!("https://x.test/{}", fill("[(", SIZE)),
        ),
        (
            "URL with dots",
            format!("https://x.test/{}", fill("a.", SIZE)),
        ),
        (
            "URL with quotes",
            format!("https://x.test/{}", fill("\"a", SIZE)),
        ),
        ("backslashes", fill("\\", SIZE)),
        ("backslash line breaks", fill("a\\\n", SIZE)),
        ("newlines", fill("\n", SIZE)),
        ("spaces", fill(" ", SIZE)),
        ("hard breaks", fill("a  \n", SIZE)),
        ("fences", fill("```\n", SIZE)),
        ("indented code", fill("    x\n", SIZE)),
        (
            "reference definitions",
            fill("[x]: https://x.test\n", half) + &fill("[x]", half),
        ),
        ("setext underlines", fill("a\n=\n", SIZE)),
        ("combining marks", format!("#{}", fill("a\u{301}", SIZE))),
        ("astral letters", fill("#\u{1d49c}", SIZE)),
        ("right-to-left marks", fill("\u{200f}#\u{5d0} ", SIZE)),
        ("control characters", fill("\u{1}<\u{0}a\u{1}", SIZE)),
    ]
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
    let plain = &extracted.plain_text;
    assert_eq!(plain.trim(), plain, "plain text of {source:?}");
    assert!(!plain.contains('\u{1}'), "plain text of {source:?}");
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

#[test]
fn adversarial_input_never_panics_and_returns_in_time() {
    let mut timings = Vec::new();
    let mut slow = Vec::new();
    for (name, source) in adversarial() {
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
    "\u{0}",
    "\u{1}",
    "\r",
    "https://x.test/",
    "http://x.test/(#c)",
    "user:",
    "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b",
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
