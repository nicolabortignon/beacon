//! The form [`crate::Extracted::links`] gives a web link's destination: the `href` the TypeScript
//! tree has (`packages/core/src/markdown/href.ts`), written the same way, so the server's link
//! previews and the composers' agree, and both list the same links.
//!
//! That's markdown-it 15.3's `normalizeLink` with one step added. `mdurl.parse` splits the URL
//! into its parts, the host is mapped (NFKC, then each character lowercased) and converted to
//! punycode as punycode.js does, each part is percent-encoded as `mdurl.encode` does, and
//! `mdurl.format` joins them again. The mapping is what URL parsers do before punycode, near
//! enough: markdown-it alone writes `https://MÜNCHEN.de/` as `https://xn--MNCHEN-psa.de/`, which
//! they refuse.

use unicode_normalization::UnicodeNormalization;

use crate::chars::is_white_space;

/// The characters `mdurl.encode` leaves as they are, besides ASCII letters and digits.
const KEPT: &[u8] = b";/?:@&=+$,-_.!~*'()#";

/// The characters that end a host for `mdurl.parse` (its `nonHostChars`).
const NOT_HOST: &[char] = &[
    '%', '/', '?', ';', '#', '\'', '{', '}', '|', '\\', '^', '`', '<', '>', '"', ' ', '\r', '\n',
    '\t',
];

/// `mdurl.parse` drops a host longer than this, in UTF-16 units.
const HOST_MAX_LENGTH: usize = 255;

/// The destination of a link as [`crate::Extracted::links`] reports it, or `None` when it isn't an
/// `http:` or `https:` URL. The scheme is lowercased first, as the TypeScript tree does.
pub(crate) fn web_href(destination: &str) -> Option<String> {
    let colon = destination.find(':')?;
    let scheme = &destination[..colon];
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return None;
    }
    Some(normalize_link(&format!(
        "{}{}",
        scheme.to_ascii_lowercase(),
        &destination[colon..]
    )))
}

/// markdown-it's `normalizeLink` for a URL whose scheme is `http:` or `https:`, with the host
/// mapped before punycode (see [`map_host`]).
fn normalize_link(url: &str) -> String {
    let url = url.trim_matches(is_javascript_space);
    let protocol_end = url.find(':').map_or(0, |colon| colon + 1);
    let (protocol, rest) = url.split_at(protocol_end);
    let mut href = String::with_capacity(url.len() + 8);
    href.push_str(protocol);
    let Some(after) = rest.strip_prefix("//") else {
        // Without slashes, mdurl finds no host: the rest is the path.
        encode_into(&mut href, rest);
        return href;
    };
    href.push_str("//");
    let authority = Authority::parse(after);
    if let Some(auth) = authority.auth.filter(|auth| !auth.is_empty()) {
        encode_into(&mut href, auth);
        href.push('@');
    }
    let mut hostname = authority.hostname;
    if !hostname.is_empty()
        && let Some(ascii) = to_ascii(&map_host(&hostname))
    {
        hostname = ascii;
    }
    let mut host = String::new();
    encode_into(&mut host, &hostname);
    if host.contains(':') {
        href.push('[');
        href.push_str(&host);
        href.push(']');
    } else {
        href.push_str(&host);
    }
    if !authority.port.is_empty() {
        href.push(':');
        href.push_str(authority.port);
    }
    // mdurl encodes the path, query and fragment one by one, but they only split at `?` and `#`,
    // which are kept and can't be part of an escape, so encoding them together is the same.
    encode_into(&mut href, &authority.tail);
    href
}

/// What `mdurl.parse` finds after `//`.
struct Authority<'a> {
    auth: Option<&'a str>,
    hostname: String,
    port: &'a str,
    /// The path, query and fragment, with any part of the host it gave up on in front.
    tail: String,
}

impl<'a> Authority<'a> {
    fn parse(after: &'a str) -> Self {
        // The user name ends at the last `@` before the first `/`, `?` or `#`.
        let user_end = after.find(['/', '?', '#']).unwrap_or(after.len());
        let (auth, rest) = match after[..user_end].rfind('@') {
            Some(at) => (Some(&after[..at]), &after[at + 1..]),
            None => (None, after),
        };
        let mut end = rest.find(NOT_HOST).unwrap_or(rest.len());
        if rest[..end].ends_with(':') {
            end -= 1;
        }
        let host = &rest[..end];
        let mut tail = rest[end..].to_owned();
        // A port is a colon and digits at the end of the host.
        let digits = host.trim_end_matches(|c: char| c.is_ascii_digit()).len();
        let (name, port) = match host[..digits].strip_suffix(':') {
            Some(name) => (name, &host[digits..]),
            None => (host, ""),
        };
        let bracketed = name.len() >= 2 && name.starts_with('[') && name.ends_with(']');
        let mut hostname = name.to_owned();
        if !bracketed {
            let parts: Vec<&str> = name.split('.').collect();
            for (index, part) in parts.iter().enumerate() {
                if part.is_empty() || is_host_part(part, false) || is_host_part(part, true) {
                    continue;
                }
                // mdurl keeps the labels before this one and what starts it as the host, and puts
                // the rest back in front of the path.
                let mut valid: Vec<&str> = parts[..index].to_vec();
                let mut rejected: Vec<&str> = parts[index + 1..].to_vec();
                if let Some((start, rest)) = host_part_start(part) {
                    valid.push(start);
                    rejected.insert(0, rest);
                }
                if !rejected.is_empty() {
                    tail.insert_str(0, &rejected.join("."));
                }
                hostname = valid.join(".");
                break;
            }
        }
        if hostname.encode_utf16().count() > HOST_MAX_LENGTH {
            hostname.clear();
        }
        if bracketed && !hostname.is_empty() {
            hostname = hostname[1..hostname.len() - 1].to_owned();
        }
        Self {
            auth,
            hostname,
            port,
            tail,
        }
    }
}

/// Whether `part` matches mdurl's `/^[+a-z0-9A-Z_-]{0,63}$/`; with `placeholders`, after each
/// UTF-16 unit above 127 has become `x`, as mdurl tries second.
fn is_host_part(part: &str, placeholders: bool) -> bool {
    part.encode_utf16().count() <= 63
        && part.chars().all(|c| {
            (placeholders && !c.is_ascii())
                || c.is_ascii_alphanumeric()
                || matches!(c, '+' | '_' | '-')
        })
}

/// mdurl's `/^([+a-z0-9A-Z_-]{0,63})(.*)$/` on a label: the (at most 63) host characters it starts
/// with, and the rest. `.` matches no line terminator, so a rest with one doesn't match.
fn host_part_start(part: &str) -> Option<(&str, &str)> {
    let start = part
        .char_indices()
        .take(63)
        .find(|&(_, c)| !(c.is_ascii_alphanumeric() || matches!(c, '+' | '_' | '-')))
        .map_or_else(|| part.len().min(63), |(index, _)| index);
    let rest = &part[start..];
    (!rest.contains(['\n', '\r', '\u{2028}', '\u{2029}'])).then_some((&part[..start], rest))
}

/// A host as URL parsers map it before punycode, near enough: NFKC, then each character
/// lowercased on its own (so `Σ` is always `σ`). When NFKC would make a character a host can't
/// hold, such as `／` or `＠`, the host is only lowercased: URL parsers refuse it then.
fn map_host(hostname: &str) -> String {
    let mapped: String = hostname.nfkc().flat_map(char::to_lowercase).collect();
    let holds_host_characters = mapped.chars().all(|c| {
        !c.is_ascii() || c.is_ascii_lowercase() || c.is_ascii_digit() || ".+_-".contains(c)
    });
    if holds_host_characters {
        mapped
    } else {
        hostname.chars().flat_map(char::to_lowercase).collect()
    }
}

/// punycode.js 2.3's `toASCII`: each label holding anything but ASCII becomes `xn--` and its
/// Punycode. The ideographic full stops separate labels too, and in `user@host` only the host is
/// converted (what follows a second `@` is dropped). `None` where punycode.js overflows.
fn to_ascii(domain: &str) -> Option<String> {
    let mut parts = domain.split('@');
    let first = parts.next().unwrap_or_default();
    let (prefix, host) = match parts.next() {
        Some(host) => (format!("{first}@"), host),
        None => (String::new(), first),
    };
    let host = host.replace(['\u{3002}', '\u{ff0e}', '\u{ff61}'], ".");
    let labels = host
        .split('.')
        .map(|label| {
            if label.is_ascii() {
                Some(label.to_owned())
            } else {
                encode_label(label).map(|encoded| format!("xn--{encoded}"))
            }
        })
        .collect::<Option<Vec<_>>>()?;
    Some(prefix + &labels.join("."))
}

const MAX_INT: u64 = 0x7fff_ffff;
const BASE: u64 = 36;
const T_MIN: u64 = 1;
const T_MAX: u64 = 26;

fn adapt(delta: u64, points: u64, first: bool) -> u64 {
    let mut delta = if first { delta / 700 } else { delta >> 1 };
    delta += delta / points;
    let mut k = 0;
    while delta > ((BASE - T_MIN) * T_MAX) >> 1 {
        delta /= BASE - T_MIN;
        k += BASE;
    }
    k + (BASE - T_MIN + 1) * delta / (delta + 38)
}

fn digit(value: u64) -> char {
    // 0–25 are `a`–`z` and 26–35 are `0`–`9`.
    char::from(if value < 26 { value + 97 } else { value + 22 } as u8)
}

/// RFC 3492 Punycode, as punycode.js 2.3 encodes a label, or `None` on overflow.
fn encode_label(label: &str) -> Option<String> {
    let input: Vec<u64> = label.chars().map(|c| u64::from(u32::from(c))).collect();
    let mut output: String = label.chars().filter(char::is_ascii).collect();
    let basic = output.len();
    let mut handled = basic;
    if basic > 0 {
        output.push('-');
    }
    let (mut n, mut delta, mut bias) = (0x80, 0, 72);
    while handled < input.len() {
        let m = input.iter().copied().filter(|&c| c >= n).min()?;
        // As in punycode.js, the count is taken once per round, even when n occurs more than once.
        let count = handled as u64 + 1;
        if m - n > (MAX_INT - delta) / count {
            return None;
        }
        delta += (m - n) * count;
        n = m;
        for &c in &input {
            if c < n {
                delta += 1;
                if delta > MAX_INT {
                    return None;
                }
            }
            if c != n {
                continue;
            }
            let mut q = delta;
            let mut k = BASE;
            loop {
                let t = if k <= bias {
                    T_MIN
                } else if k >= bias + T_MAX {
                    T_MAX
                } else {
                    k - bias
                };
                if q < t {
                    break;
                }
                output.push(digit(t + (q - t) % (BASE - t)));
                q = (q - t) / (BASE - t);
                k += BASE;
            }
            output.push(digit(q));
            bias = adapt(delta, count, handled == basic);
            delta = 0;
            handled += 1;
        }
        delta += 1;
        n += 1;
    }
    Some(output)
}

/// Appends `text` as `mdurl.encode` writes it: every character other than ASCII letters, digits
/// and `;/?:@&=+$,-_.!~*'()#` percent-encoded as UTF-8, except a `%` already followed by two
/// hexadecimal digits.
fn encode_into(output: &mut String, text: &str) {
    let bytes = text.as_bytes();
    let mut index = 0;
    while let Some(&byte) = bytes.get(index) {
        let escaped = byte == b'%'
            && bytes.get(index + 1).is_some_and(u8::is_ascii_hexdigit)
            && bytes.get(index + 2).is_some_and(u8::is_ascii_hexdigit);
        if escaped {
            output.push_str(&text[index..index + 3]);
            index += 3;
            continue;
        }
        if byte.is_ascii_alphanumeric() || KEPT.contains(&byte) {
            output.push(char::from(byte));
        } else {
            // Every byte of a non-ASCII character is at least 0x80, so it's encoded on its own.
            output.push_str(&format!("%{byte:02X}"));
        }
        index += 1;
    }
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

    fn assert_hrefs(cases: &[(&str, &str)]) {
        for &(destination, href) in cases {
            assert_eq!(
                web_href(destination).as_deref(),
                Some(href),
                "{destination:?}"
            );
        }
    }

    #[test]
    fn writes_destinations_as_markdown_it_writes_hrefs() {
        assert_hrefs(&[
            ("https://example.com", "https://example.com"),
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
            ("https://x.test/ \u{a0}\u{feff}", "https://x.test/"),
            ("https://x.test/\u{85}", "https://x.test/%C2%85"),
            ("https:x.test/ä", "https:x.test/%C3%A4"),
        ]);
    }

    #[test]
    fn maps_hosts_before_punycode() {
        assert_hrefs(&[
            ("HTTPS://EXAMPLE.COM/#Tag", "https://example.com/#Tag"),
            ("https://bücher.example/", "https://xn--bcher-kva.example/"),
            (
                "https://MÜNCHEN.de/events",
                "https://xn--mnchen-3ya.de/events",
            ),
            ("https://ΟΔΟΣ.gr", "https://xn--pxavbq.gr"),
            (
                "https://İstanbul.example",
                "https://xn--istanbul-o0e.example",
            ),
            ("https://ＥＸＡＭＰＬＥ．com/a", "https://example.com/a"),
            ("https://例え。テスト/", "https://xn--r8jz45g.xn--zckzah/"),
            ("https://a.test＠b.test/", "https://a.xn--testb-sj33a.test/"),
        ]);
    }

    #[test]
    fn follows_mdurl_around_users_ports_and_odd_hosts() {
        assert_hrefs(&[
            ("https://[::1]/a", "https://[::1]/a"),
            (
                "http://[2001:DB8::1]:8080/p[q]",
                "http://[2001:db8::1]:8080/p%5Bq%5D",
            ),
            ("https://u:p@[::1]:1/", "https://u:p@[::1]:1/"),
            ("https://a@b@[::1]/", "https://a@b@[::1]/"),
            ("https://[::1]:/a", "https://[::1]:/a"),
            ("https://[::1]`/", "https://[::1]%60/"),
            ("https://[::1]]/", "https://[::1%5D]/"),
            ("https://[abc]/", "https://abc/"),
            ("https://[]/", "https:///"),
            ("https://[::1]@x.test/", "https://%5B::1%5D@x.test/"),
            ("https://[::1]:8a/", "https://%5B::1%5D:8a/"),
            ("https://@x.test/", "https://x.test/"),
            ("https://a[b]:1/", "https://a:1%5Bb%5D/"),
            ("https://a.b[c].d/", "https://a.b%5Bc%5D.d/"),
            (
                "https://例え.テスト``/パス",
                "https://xn--r8jz45g.xn--zckzah%60%60/%E3%83%91%E3%82%B9",
            ),
            ("https://x.test:/a", "https://x.test:/a"),
            ("https://x.test:80", "https://x.test:80"),
        ]);
        // A label over 63 characters ends the host, which goes on as the path; a host over 255
        // characters is dropped.
        let label = format!("https://{}.test/", "a".repeat(300));
        assert_eq!(web_href(&label), Some(label.clone()));
        let host = format!("https://{}/x", vec!["a".repeat(60); 5].join("."));
        assert_eq!(web_href(&host).as_deref(), Some("https:///x"));
    }

    #[test]
    fn encodes_labels_as_punycode_js_does() {
        for (label, encoded) in [
            ("üü", "tdaa"),
            ("aüüb", "ab-xkaa"),
            ("例例例", "fsqaa"),
            ("MÜNCHEN", "MNCHEN-psa"),
            ("😀", "e28h"),
        ] {
            assert_eq!(encode_label(label).as_deref(), Some(encoded), "{label:?}");
        }
    }
}
