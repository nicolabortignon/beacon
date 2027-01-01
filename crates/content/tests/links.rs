//! Link cases checked outside the shared fixtures. `packages/core/src/markdown/links.test.ts`
//! checks the TypeScript side of those both languages share.

#[test]
fn a_url_after_a_hyphen_ends_where_the_text_left_by_later_urls_does() {
    // markdown-it's core rule finds a URL after a hyphen once inline parsing is done, when the
    // later URL has taken the `_` that could otherwise close emphasis after `#`.
    let extracted = beacon_content::extract("-https://x.test/a#_x https://x.test/b_");
    assert_eq!(
        extracted.links,
        ["https://x.test/a#_x", "https://x.test/b_"]
    );
}

#[test]
fn a_url_ends_at_a_direction_mark_as_if_the_text_ended_there() {
    // linkify-it turns down a host that a mark and then `_` follow, but not one at the end of the
    // text, so the mark must cut the text first.
    for post in ["_https://x.test\u{200e}_", "a_https://x.test\u{200e}_b_c"] {
        assert_eq!(
            beacon_content::extract(post).links,
            ["https://x.test"],
            "{post:?}"
        );
    }
    let extracted = beacon_content::extract("https://x.test/a\u{200f}\u{5e9} https://y.test/b");
    assert_eq!(extracted.links, ["https://x.test/a", "https://y.test/b"]);
}

#[test]
fn keeps_the_brackets_around_an_ipv6_host() {
    let extracted = beacon_content::extract(
        "<http://[::1]:8080/a> and http://[2001:db8::1]/b and [c](https://[::1]/c[d])",
    );
    assert_eq!(
        extracted.links,
        [
            "http://[::1]:8080/a",
            "http://[2001:db8::1]/b",
            "https://[::1]/c%5Bd%5D"
        ]
    );
}

#[test]
fn a_link_reads_as_url_parsers_read_its_destination() {
    // The host is mapped before punycode, as WHATWG URL parsers map it: markdown-it alone would
    // write `https://xn--MNCHEN-psa.de/`, which they refuse.
    for destination in [
        "https://MÜNCHEN.de/events",
        "https://Ärzteblatt.de",
        "https://École.fr/Cours",
        "https://İstanbul.example",
        "https://Пример.рф",
        "https://ΟΔΟΣ.gr",
        "https://ＥＸＡＭＰＬＥ.com/a",
        "https://ｅｘａｍｐｌｅ．ｃｏｍ/b",
        "https://X.test/Path?Q#F",
        "http://[2001:DB8::1]:8080/",
    ] {
        let extracted = beacon_content::extract(&format!("[x](<{destination}>)"));
        let [href] = extracted.links.as_slice() else {
            panic!("{destination}: links {:?}", extracted.links);
        };
        assert_eq!(
            url::Url::parse(href).map(String::from),
            url::Url::parse(destination).map(String::from),
            "{destination}"
        );
    }
}
