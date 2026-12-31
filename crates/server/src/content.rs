//! Beacon Markdown, as far as the server needs it: who a post mentions, which hashtags it uses,
//! and what a reader sees.
//!
//! **Temporary stand-in.** The real parser is `beacon-content` (`crates/content`, track E3),
//! tested against the shared fixtures in `contracts/beacon-markdown/`. Until it lands, the
//! `stand_in` module below approximates its results with a few scanning rules: enough for the
//! post limits and the mention and hashtag tables, and nothing like a Markdown parser. To swap
//! in the real crate:
//! 1. add `beacon-content` to the server's dependencies;
//! 2. replace the `pub use stand_in::…` line with
//!    `pub use beacon_content::{Extracted, extract, normalise_hashtag};`;
//! 3. delete `mod stand_in` (and the server's `unicode-normalization` dependency).

// TODO(content): `pub use beacon_content::{Extracted, extract, normalise_hashtag};`
pub use stand_in::{Extracted, extract, normalise_hashtag};

/// STAND-IN for `beacon-content`; see the module documentation.
mod stand_in {
    use std::collections::HashSet;

    use unicode_normalization::UnicodeNormalization;
    use unicode_normalization::char::is_combining_mark;
    use uuid::Uuid;

    /// Longest hashtag, in characters after the `#`.
    const MAX_TAG: usize = 50;
    /// Longest link text the scan looks through, in characters.
    const MAX_LINK_TEXT: usize = 500;
    /// Longest link destination the scan looks through, in characters.
    const MAX_DESTINATION: usize = 2048;

    /// What a post's source contains.
    #[derive(Debug, Clone, Default, PartialEq, Eq)]
    pub struct Extracted {
        /// Mentioned people, each once, in order of first appearance.
        pub mentions: Vec<Uuid>,
        /// Normalised hashtags, each once, in order of first appearance.
        pub hashtags: Vec<String>,
        /// What a reader sees. The stand-in only trims the source.
        pub plain_text: String,
    }

    /// The mentions, hashtags and plain text of `source`. Approximate: code spans and fenced
    /// code blocks are skipped, links (and mentions) are taken out before looking for hashtags,
    /// and nothing else of Markdown is understood.
    pub fn extract(source: &str) -> Extracted {
        let prose = blank_code(source);
        let mut mentions = Vec::new();
        let prose = blank_links(&prose, &mut mentions);
        Extracted {
            mentions,
            hashtags: hashtags(&prose),
            plain_text: source.trim().to_owned(),
        }
    }

    /// A hashtag's normalised form (NFC, then lowercase), or `None` if `text` (with or without
    /// its `#`) isn't a hashtag.
    pub fn normalise_hashtag(text: &str) -> Option<String> {
        let text = text.strip_prefix('#').unwrap_or(text);
        let mut chars = text.chars();
        let valid = chars.next().is_some_and(starts_tag)
            && chars.all(continues_tag)
            && text.chars().count() <= MAX_TAG;
        valid.then(|| text.nfc().collect::<String>().to_lowercase())
    }

    /// `\p{L}`, roughly.
    fn starts_tag(c: char) -> bool {
        c.is_alphabetic()
    }

    /// `\p{L}`, `\p{M}`, `\p{Nd}` or `_`, roughly.
    fn continues_tag(c: char) -> bool {
        c.is_alphabetic() || is_combining_mark(c) || c.is_numeric() || c == '_'
    }

    /// Whether a hashtag may follow `c`: whitespace, an opening bracket or quote, or (standing in
    /// for the start of a text node) an emphasis or quote marker.
    fn opens_tag(c: char) -> bool {
        c.is_whitespace() || "([{\"'“‘«*~>".contains(c)
    }

    fn hashtags(prose: &str) -> Vec<String> {
        let chars: Vec<char> = prose.chars().collect();
        let mut tags: Vec<String> = Vec::new();
        let mut seen = HashSet::new();
        let mut i = 0;
        while i < chars.len() {
            let starts = chars[i] == '#'
                && (i == 0 || opens_tag(chars[i - 1]))
                && chars.get(i + 1).copied().is_some_and(starts_tag);
            if !starts {
                i += 1;
                continue;
            }
            let start = i + 1;
            let mut end = start + 1;
            while end < chars.len() && continues_tag(chars[end]) {
                end += 1;
            }
            let text: String = chars[start..end].iter().collect();
            if let Some(tag) = normalise_hashtag(&text)
                && seen.insert(tag.clone())
            {
                tags.push(tag);
            }
            i = end;
        }
        tags
    }

    /// `source` with fenced code blocks and code spans replaced by spaces.
    fn blank_code(source: &str) -> String {
        let mut out = String::with_capacity(source.len());
        let mut fence: Option<&str> = None;
        for line in source.split_inclusive('\n') {
            let marker = line.trim_start();
            let opens = ["```", "~~~"].into_iter().find(|m| marker.starts_with(m));
            match (fence, opens) {
                (None, Some(m)) => {
                    fence = Some(m);
                    out.push_str(&blank(line));
                }
                (Some(open), Some(m)) if m == open => {
                    fence = None;
                    out.push_str(&blank(line));
                }
                (Some(_), _) => out.push_str(&blank(line)),
                (None, None) => out.push_str(&blank_code_spans(line)),
            }
        }
        out
    }

    fn blank(text: &str) -> String {
        text.chars()
            .map(|c| if c == '\n' { '\n' } else { ' ' })
            .collect()
    }

    fn blank_code_spans(line: &str) -> String {
        let mut out = String::with_capacity(line.len());
        let mut rest = line;
        while let Some(open) = rest.find('`') {
            let ticks = rest[open..].chars().take_while(|c| *c == '`').count();
            let fence = &rest[open..open + ticks];
            let after = &rest[open + ticks..];
            let Some(close) = after.find(fence) else {
                break;
            };
            out.push_str(&rest[..open]);
            out.push_str(&blank(&rest[open..open + ticks + close + ticks]));
            rest = &after[close + ticks..];
        }
        out.push_str(rest);
        out
    }

    /// `prose` with links, images and mentions replaced by spaces, collecting the mentions:
    /// `@[Name](user:<uuid>)` or `[Name](user:<uuid>)` with a non-empty name.
    fn blank_links(prose: &str, mentions: &mut Vec<Uuid>) -> String {
        let mut out = String::with_capacity(prose.len());
        let mut seen = HashSet::new();
        let mut rest = prose;
        while let Some(open) = rest.find('[') {
            let Some((name, destination, end)) = link_at(&rest[open..]) else {
                out.push_str(&rest[..=open]);
                rest = &rest[open + 1..];
                continue;
            };
            let mention = destination
                .strip_prefix("user:")
                .filter(|id| id.len() == 36)
                .and_then(|id| Uuid::parse_str(id).ok())
                .filter(|_| !name.trim().is_empty());
            let start = match mention {
                Some(_) if rest[..open].ends_with('@') => open - 1,
                _ => open,
            };
            if let Some(id) = mention
                && seen.insert(id)
            {
                mentions.push(id);
            }
            out.push_str(&rest[..start]);
            out.push_str(&blank(&rest[start..open + end]));
            rest = &rest[open + end..];
        }
        out.push_str(rest);
        out
    }

    /// At `[`: the link's text, its destination and the length of the whole link. Longer texts
    /// and destinations aren't taken for links, which keeps the scan linear.
    fn link_at(text: &str) -> Option<(&str, &str, usize)> {
        let mut escaped = false;
        let close = text
            .char_indices()
            .skip(1)
            .take(MAX_LINK_TEXT)
            .find_map(|(i, c)| {
                let found = c == ']' && !escaped;
                escaped = c == '\\' && !escaped;
                found.then_some(i)
            })?;
        let after = text[close + 1..].strip_prefix('(')?;
        let end = after
            .char_indices()
            .take(MAX_DESTINATION)
            .find_map(|(i, c)| (c == ')').then_some(i))?;
        Some((&text[1..close], &after[..end], close + 1 + 1 + end + 1))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        const ADA: &str = "0190f5a4-1c2d-7e3f-8a9b-0c1d2e3f4a5b";
        const GRACE: &str = "0190F5A4-1C2D-7E3F-8A9B-0C1D2E3F4A5C";

        #[test]
        fn mentions_are_found_once_each_in_order() {
            let source = format!(
                "Hi @[Ada Lovelace](user:{ADA}) and [Grace](user:{GRACE}), and @[Ada](user:{ADA})"
            );

            let extracted = extract(&source);

            let grace = Uuid::parse_str(GRACE).unwrap();
            assert_eq!(extracted.mentions, [Uuid::parse_str(ADA).unwrap(), grace]);
        }

        #[test]
        fn malformed_mentions_and_ordinary_links_are_not_mentions() {
            let source = format!(
                "[](user:{ADA}) [x](user:not-a-uuid) [x](https://example.com) [x](user:{ADA}0)"
            );

            assert!(extract(&source).mentions.is_empty());
        }

        #[test]
        fn hashtags_are_normalised_and_found_once_each() {
            let extracted = extract("#Rust and (#café) then #rust, «#日本» and #cafe\u{301}");

            assert_eq!(extracted.hashtags, ["rust", "café", "日本"]);
        }

        #[test]
        fn hashtags_need_a_letter_first_and_a_space_or_bracket_before() {
            let extracted = extract("C# page#top https://x.test/#a #1st #_x #ok_2");

            assert_eq!(extracted.hashtags, ["ok_2"]);
        }

        #[test]
        fn overlong_hashtags_are_not_hashtags() {
            let fifty = "a".repeat(50);
            let extracted = extract(&format!("#{fifty} #{fifty}b"));

            assert_eq!(extracted.hashtags, [fifty]);
        }

        #[test]
        fn code_links_and_mentions_hide_hashtags_and_mentions() {
            let source = format!(
                "`#inline @[A](user:{ADA})`\n```\n#fenced\n```\n[#linked](https://x.test) \
                 @[#named](user:{GRACE}) #real"
            );

            let extracted = extract(&source);

            assert_eq!(extracted.hashtags, ["real"]);
            assert_eq!(extracted.mentions, [Uuid::parse_str(GRACE).unwrap()]);
        }

        #[test]
        fn adversarial_input_is_scanned_without_trouble() {
            for unit in ["*[", "[", "[a](", "`", "#", "@[x](user:"] {
                let source = unit.repeat(20_000 / unit.len());

                let extracted = extract(&source);

                assert!(extracted.mentions.is_empty(), "{unit}");
            }
            let tags: String = (0..5000).map(|n| format!("#t{n} ")).collect();
            assert_eq!(extract(&tags).hashtags.len(), 5000);
        }

        #[test]
        fn hashtags_normalise_with_or_without_the_hash() {
            assert_eq!(normalise_hashtag("#Rust").as_deref(), Some("rust"));
            assert_eq!(normalise_hashtag("Café").as_deref(), Some("café"));
            assert_eq!(normalise_hashtag("cafe\u{301}").as_deref(), Some("café"));
            for text in ["", "#", "1st", "c++", "two words", &"a".repeat(51)] {
                assert_eq!(normalise_hashtag(text), None, "{text:?}");
            }
        }
    }
}
