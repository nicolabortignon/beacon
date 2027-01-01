//! The form [`crate::Extracted::links`] gives a web link's destination: close to the `href` that
//! markdown-it's `normalizeLink` gives the TypeScript tree, so the server's link previews and the
//! composers' agree on the first link.
//!
//! markdown-it 15.3 splits a URL into its parts with `mdurl.parse`, converts a non-ASCII host to
//! punycode, percent-encodes each part with `mdurl.encode` and joins them again. Splitting and
//! joining give back the URL as written, trimmed, so encoding the whole URL gives the same text,
//! except for the host: here it stays as written and is percent-encoded with the rest. The `url`
//! crate, and every WHATWG URL parser, decodes a percent-encoded host and converts it to punycode
//! itself, so both forms parse to the same URL.
//!
//! The brackets around an IPv6 host are the one part the join writes itself, so they stay as they
//! are (see [`bracketed_host`]).

use crate::chars::is_white_space;

/// The characters `mdurl.encode` leaves as they are, besides ASCII letters and digits.
const KEPT: &[u8] = b";/?:@&=+$,-_.!~*'()#";

/// The characters that end a host for `mdurl.parse` (its `nonHostChars`).
const NOT_HOST: &[char] = &[
    '%', '/', '?', ';', '#', '\'', '{', '}', '|', '\\', '^', '`', '<', '>', '"', ' ', '\r', '\n',
    '\t',
];

/// The destination of a link as [`crate::Extracted::links`] reports it, or `None` when it isn't an
/// `http:` or `https:` URL: its scheme in lowercase, surrounding whitespace trimmed as
/// JavaScript's `trim()` trims it, and every character other than ASCII letters, digits and
/// `;/?:@&=+$,-_.!~*'()#` percent-encoded as UTF-8. A `%` already followed by two hexadecimal
/// digits stays, and so do the brackets around an IPv6 host.
pub(crate) fn web_href(destination: &str) -> Option<String> {
    let colon = destination.find(':')?;
    let scheme = &destination[..colon];
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return None;
    }
    let rest = destination[colon..].trim_matches(is_javascript_space);
    let brackets = bracketed_host(rest);
    let mut href = String::with_capacity(destination.len() + 8);
    href.push_str(&scheme.to_ascii_lowercase());
    let bytes = rest.as_bytes();
    let mut index = 0;
    while let Some(&byte) = bytes.get(index) {
        let escaped = byte == b'%'
            && bytes.get(index + 1).is_some_and(u8::is_ascii_hexdigit)
            && bytes.get(index + 2).is_some_and(u8::is_ascii_hexdigit);
        if escaped {
            href.push_str(&rest[index..index + 3]);
            index += 3;
            continue;
        }
        if let Some((open, close, written)) = brackets
            && (index == open || index == close)
        {
            if written {
                href.push(char::from(byte));
            }
        } else if byte.is_ascii_alphanumeric() || KEPT.contains(&byte) {
            href.push(char::from(byte));
        } else {
            // Every byte of a non-ASCII character is at least 0x80, so it's encoded on its own.
            href.push_str(&format!("%{byte:02X}"));
        }
        index += 1;
    }
    Some(href)
}

/// Where the brackets are when `mdurl.parse` finds a host in brackets, as in
/// `https://[::1]:8080/`, with offsets in `rest`, which starts at the scheme's colon, and whether
/// the join writes them again. It takes them off the host, and `mdurl.format` writes them back
/// only around a host with a colon in it.
///
/// The host comes after the last `@` before the first `/`, `?` or `#`, and ends at the first of
/// [`NOT_HOST`], or before a colon right before it. A port is a colon and digits at its end.
fn bracketed_host(rest: &str) -> Option<(usize, usize, bool)> {
    let authority = rest.strip_prefix("://")?;
    let user_end = authority.find(['/', '?', '#']).unwrap_or(authority.len());
    let start = authority[..user_end].rfind('@').map_or(0, |at| at + 1);
    let host = &authority[start..];
    let mut end = host.find(NOT_HOST).unwrap_or(host.len());
    if host[..end].ends_with(':') {
        end -= 1;
    }
    let host = &host[..end];
    let digits = host.trim_end_matches(|c: char| c.is_ascii_digit());
    let name = digits.strip_suffix(':').unwrap_or(host);
    let inside = name.strip_prefix('[')?.strip_suffix(']')?;
    let open = rest.len() - authority.len() + start;
    Some((open, open + name.len() - 1, inside.contains(':')))
}

/// What JavaScript's `trim()` removes: Unicode `White_Space`, except U+0085, and U+FEFF.
fn is_javascript_space(c: char) -> bool {
    (is_white_space(c) && c != '\u{85}') || c == '\u{feff}'
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_only_web_links() {
        for destination in [
            "mailto:ana@example.com",
            "ftp://example.com",
            "javascript:alert(1)",
            "user:0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b",
            "/groups",
            "#top",
            "//example.com",
            "example.com",
            "httpx://example.com",
            "",
        ] {
            assert_eq!(web_href(destination), None, "{destination:?}");
        }
    }

    #[test]
    fn writes_destinations_as_markdown_it_writes_hrefs() {
        for (destination, href) in [
            ("https://example.com", "https://example.com"),
            ("HTTPS://EXAMPLE.COM/#Tag", "https://EXAMPLE.COM/#Tag"),
            ("hTtP://x.test/A", "http://x.test/A"),
            ("https://example.com/a b", "https://example.com/a%20b"),
            ("https://x.test/a\\", "https://x.test/a%5C"),
            ("https://x.test/`a`", "https://x.test/%60a%60"),
            ("http://`", "http://%60"),
            (
                "https://x.test/;/?:@&=+$,-_.!~*'()#",
                "https://x.test/;/?:@&=+$,-_.!~*'()#",
            ),
            (
                "https://x.test/\"<>[]^{|}",
                "https://x.test/%22%3C%3E%5B%5D%5E%7B%7C%7D",
            ),
            ("https://x.test/caf%C3%a9", "https://x.test/caf%C3%a9"),
            ("https://x.test/100%", "https://x.test/100%25"),
            ("https://x.test/%4", "https://x.test/%254"),
            ("https://x.test/%zz", "https://x.test/%25zz"),
            (
                "https://x.test/ä?q=é#ü",
                "https://x.test/%C3%A4?q=%C3%A9#%C3%BC",
            ),
            ("https://x.test/😀", "https://x.test/%F0%9F%98%80"),
            ("https://bücher.example/", "https://b%C3%BCcher.example/"),
            ("https://x.test/ \u{a0}\u{feff}", "https://x.test/"),
            ("https://x.test/\u{85}", "https://x.test/%C2%85"),
        ] {
            assert_eq!(
                web_href(destination).as_deref(),
                Some(href),
                "{destination:?}"
            );
        }
    }

    #[test]
    fn keeps_the_brackets_around_a_host_as_markdown_it_does() {
        for (destination, href) in [
            ("https://[::1]/a", "https://[::1]/a"),
            (
                "http://[2001:db8::1]:8080/p[q]",
                "http://[2001:db8::1]:8080/p%5Bq%5D",
            ),
            ("https://u:p@[::1]:1/", "https://u:p@[::1]:1/"),
            ("https://a@b@[::1]/", "https://a@b@[::1]/"),
            ("https://[::1]", "https://[::1]"),
            ("https://[::1]:/a", "https://[::1]:/a"),
            ("https://[::1];x/", "https://[::1];x/"),
            ("https://[::1]`/", "https://[::1]%60/"),
            ("https://[::1]?q=[x]#[f]", "https://[::1]?q=%5Bx%5D#%5Bf%5D"),
            ("https://[::1]]/", "https://[::1%5D]/"),
            ("https://[[::1]/", "https://[%5B::1]/"),
            // `mdurl.format` writes brackets only around a host with a colon in it.
            ("https://[abc]/", "https://abc/"),
            ("https://[]/", "https:///"),
            // Brackets anywhere else are encoded.
            ("https://[::1]@x.test/", "https://%5B::1%5D@x.test/"),
            ("https://[::1]:8a/", "https://%5B::1%5D:8a/"),
            ("https://a[::1]/", "https://a%5B::1%5D/"),
            ("https://x.test/[::1]", "https://x.test/%5B::1%5D"),
            ("https:[::1]", "https:%5B::1%5D"),
        ] {
            assert_eq!(
                web_href(destination).as_deref(),
                Some(href),
                "{destination:?}"
            );
        }
    }
}
