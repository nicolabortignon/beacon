//! A mention written the way `serializeMention` in `@beacon/core` writes it, with every ASCII
//! punctuation character in the name backslash-escaped, keeps its name exactly, whatever the name
//! holds. Names are single-line, hold no control characters other than tab and don't start or end
//! with whitespace.

use beacon_content::extract;
use uuid::Uuid;

const ANA: &str = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const ASCII_PUNCTUATION: &str = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";

/// `@[Name](user:<uuid>)`, as `serializeMention` writes it.
fn serialize_mention(name: &str, user_id: &str) -> String {
    let mut escaped = String::with_capacity(name.len() * 2);
    for character in name.chars() {
        if character.is_ascii_punctuation() {
            escaped.push('\\');
        }
        escaped.push(character);
    }
    format!("@[{escaped}](user:{})", user_id.to_ascii_lowercase())
}

fn assert_round_trip(name: &str) {
    let source = serialize_mention(name, &ANA.to_ascii_uppercase());
    let extracted = extract(&source);
    let ana = Uuid::parse_str(ANA).expect("valid UUID");
    assert_eq!(extracted.mentions, vec![ana], "mentions of {source:?}");
    assert!(
        extracted.hashtags.is_empty(),
        "hashtags of {source:?}: {:?}",
        extracted.hashtags
    );
    assert_eq!(
        extracted.plain_text,
        format!("@{name}"),
        "plain text of {source:?}"
    );
}

#[test]
fn escaped_names_round_trip() {
    for name in [
        "Ana",
        "Ana Lima",
        "Ada [Lovelace]",
        "Ana]",
        "[Ana",
        "A*B*C",
        "O'Brien & Co <x>",
        "back\\slash",
        "back\\slash\\",
        "\\",
        ASCII_PUNCTUATION,
        "*Ana*",
        "**Ana**",
        "_Ana_",
        "~~Ana~~",
        "~Ana~",
        "`Ana`",
        "``",
        "Tom &amp; Jerry",
        "&#35;tag",
        "<b>Ana</b>",
        "<!-- x -->",
        "<https://example.com>",
        "https://example.com/#a",
        "www.example.com",
        "ana@example.com",
        "#team",
        "@ana",
        "![img](x)",
        "[x](https://example.com)",
        "[x]: https://example.com",
        "1. Ana",
        "> Ana",
        "# Ana",
        "---",
        "O\u{2019}Neil-Smith",
        "\u{5d3}\u{5e0}\u{5d4} \u{5dc}\u{5d5}\u{5d9}",
        "\u{644}\u{64a}\u{644}\u{649} (\u{639}\u{644}\u{64a})",
        "\u{200f}RTL\u{200f}",
        "\u{1f469}\u{200d}\u{1f4bb}",
        "\u{1d49c}na",
        "Ana\tLima",
        "Ana\u{a0}Lima",
    ] {
        assert_round_trip(name);
    }
}

/// A small seeded PRNG (SplitMix64), so the random test is reproducible.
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

    fn pick<'a>(&mut self, items: &[&'a str]) -> &'a str {
        items[self.below(items.len())]
    }
}

/// Pieces names are made of. None is whitespace, so names never start or end with whitespace.
const PIECES: &[&str] = &[
    // Letters, including an astral one
    "a",
    "Z",
    "7",
    "\u{e9}",
    "\u{3a9}",
    "\u{df}",
    "\u{130}",
    "\u{1d49c}",
    // Emoji: plain, ZWJ sequences, a flag, a skin tone and a keycap
    "\u{1f600}",
    "\u{1f469}\u{200d}\u{1f4bb}",
    "\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467}",
    "\u{1f1e7}\u{1f1f7}",
    "\u{1f44d}\u{1f3fd}",
    "1\u{fe0f}\u{20e3}",
    // Hebrew, Arabic, and Persian with a ZWNJ
    "\u{5d3}\u{5e0}\u{5d4}",
    "\u{644}\u{64a}\u{644}\u{649}",
    "\u{645}\u{6cc}\u{200c}\u{62e}\u{648}\u{627}\u{647}\u{645}",
    // ZWJ, ZWNJ, and bidi marks, embeddings and isolates
    "\u{200d}",
    "\u{200c}",
    "\u{200e}",
    "\u{200f}",
    "\u{61c}",
    "\u{202b}",
    "\u{202c}",
    "\u{2067}",
    "\u{2069}",
    // Combining marks
    "e\u{301}",
    "\u{308}",
    // Zero width space, byte order mark, replacement character
    "\u{200b}",
    "\u{feff}",
    "\u{fffd}",
];
const INNER_SPACES: &[&str] = &[
    " ", "  ", "\t", "\u{a0}", "\u{2009}", "\u{3000}", "\u{2028}",
];

#[test]
fn random_escaped_names_round_trip() {
    let punctuation: Vec<String> = ASCII_PUNCTUATION.chars().map(String::from).collect();
    let mut pieces: Vec<&str> = PIECES.to_vec();
    pieces.extend(punctuation.iter().map(String::as_str));

    let mut random = Random(20_261_231);
    for _ in 0..2_000 {
        let mut name = String::from(random.pick(&pieces));
        let length = random.below(16);
        for _ in 0..length {
            let piece = if random.below(5) == 0 {
                random.pick(INNER_SPACES)
            } else {
                random.pick(&pieces)
            };
            name.push_str(piece);
        }
        if length > 0 {
            name.push_str(random.pick(&pieces));
        }
        assert_round_trip(&name);
    }
}
