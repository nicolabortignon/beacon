//! Canonical link-preview URLs: the cache key, and the only kind of URL the fetcher requests.

use url::Url;

/// The longest URL [`canonicalise`] accepts, in bytes.
pub const MAX_URL_BYTES: usize = 2_048;

/// The canonical form of a link-preview URL, or `None` when the URL can't have a preview.
///
/// - `http` or `https` only;
/// - no user name or password;
/// - no fragment;
/// - the host lowercased, with internationalised names in punycode, and IPv4 addresses however
///   they were spelt (`2130706433`, `0x7f.1`) written as four decimal numbers: the WHATWG URL
///   parser does all three;
/// - no default port (`:80` for `http`, `:443` for `https`);
/// - at most [`MAX_URL_BYTES`] bytes, both as given and once canonical.
///
/// Other ports and private addresses still canonicalise. The fetcher refuses them, so the cache
/// can remember that failure like any other.
pub fn canonicalise(url: &str) -> Option<Url> {
    if url.len() > MAX_URL_BYTES {
        return None;
    }
    let mut url = Url::parse(url).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    url.set_fragment(None);
    (url.as_str().len() <= MAX_URL_BYTES).then_some(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn canonical(url: &str) -> Option<String> {
        canonicalise(url).map(String::from)
    }

    #[test]
    fn keeps_http_and_https() {
        assert_eq!(
            canonical("http://example.com/").as_deref(),
            Some("http://example.com/")
        );
        assert_eq!(
            canonical("https://example.com/a?b=c").as_deref(),
            Some("https://example.com/a?b=c")
        );
        assert_eq!(
            canonical("HTTPS://example.com").as_deref(),
            Some("https://example.com/")
        );
    }

    #[test]
    fn refuses_other_schemes() {
        for url in [
            "ftp://example.com/",
            "ws://example.com/",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,<p>hi</p>",
            "mailto:someone@example.com",
            "gopher://example.com/",
        ] {
            assert_eq!(canonical(url), None, "{url}");
        }
    }

    #[test]
    fn refuses_what_isnt_an_absolute_url() {
        for url in [
            "",
            "example.com",
            "/path",
            "//example.com/",
            "http://",
            "https://exa mple.com/",
        ] {
            assert_eq!(canonical(url), None, "{url:?}");
        }
    }

    #[test]
    fn refuses_credentials() {
        for url in [
            "http://user@example.com/",
            "http://user:secret@example.com/",
            "https://:secret@example.com/",
            "https://user%40corp:x@example.com/",
        ] {
            assert_eq!(canonical(url), None, "{url}");
        }
        // An empty user name and password is no credential at all.
        assert_eq!(
            canonical("http://@example.com/").as_deref(),
            Some("http://example.com/")
        );
    }

    #[test]
    fn drops_the_fragment() {
        assert_eq!(
            canonical("https://example.com/a#section").as_deref(),
            Some("https://example.com/a")
        );
        assert_eq!(
            canonical("https://example.com/a?q=1#").as_deref(),
            Some("https://example.com/a?q=1")
        );
    }

    #[test]
    fn lowercases_the_host_and_writes_idn_in_punycode() {
        assert_eq!(
            canonical("https://EXAMPLE.Com/Path").as_deref(),
            Some("https://example.com/Path")
        );
        assert_eq!(
            canonical("https://Bücher.example/").as_deref(),
            Some("https://xn--bcher-kva.example/")
        );
        assert_eq!(
            canonical("https://xn--bcher-kva.example/").as_deref(),
            Some("https://xn--bcher-kva.example/")
        );
        assert_eq!(
            canonical("https://%65xample.com/").as_deref(),
            Some("https://example.com/")
        );
    }

    #[test]
    fn drops_default_ports_only() {
        assert_eq!(
            canonical("http://example.com:80/").as_deref(),
            Some("http://example.com/")
        );
        assert_eq!(
            canonical("https://example.com:443/a").as_deref(),
            Some("https://example.com/a")
        );
        assert_eq!(
            canonical("http://example.com:443/").as_deref(),
            Some("http://example.com:443/")
        );
        assert_eq!(
            canonical("https://example.com:80/").as_deref(),
            Some("https://example.com:80/")
        );
        // Other ports canonicalise; the fetcher refuses them.
        assert_eq!(
            canonical("http://example.com:8080/").as_deref(),
            Some("http://example.com:8080/")
        );
    }

    #[test]
    fn writes_ip_literals_one_way() {
        for url in [
            "http://2130706433/",
            "http://0x7f.1/",
            "http://017700000001/",
            "http://127.1/",
            "http://127.0.0.1./",
        ] {
            assert_eq!(
                canonical(url).as_deref(),
                Some("http://127.0.0.1/"),
                "{url}"
            );
        }
        assert_eq!(
            canonical("http://[::FFFF:127.0.0.1]/").as_deref(),
            Some("http://[::ffff:7f00:1]/")
        );
        assert_eq!(
            canonical("http://[0:0:0:0:0:0:0:1]/").as_deref(),
            Some("http://[::1]/")
        );
    }

    #[test]
    fn trims_surrounding_spaces_as_the_url_parser_does() {
        assert_eq!(
            canonical("  https://example.com/\n").as_deref(),
            Some("https://example.com/")
        );
    }

    #[test]
    fn allows_at_most_2048_bytes() {
        let prefix = "https://example.com/";
        let longest = format!("{prefix}{}", "a".repeat(MAX_URL_BYTES - prefix.len()));
        assert_eq!(canonical(&longest).as_deref(), Some(longest.as_str()));

        let too_long = format!("{longest}a");
        assert_eq!(canonical(&too_long), None);

        // Percent-encoding happens before the limit is checked.
        let grows = format!("{prefix}{}", "é".repeat((MAX_URL_BYTES - prefix.len()) / 2));
        assert!(grows.len() <= MAX_URL_BYTES);
        assert_eq!(canonical(&grows), None);
    }
}
