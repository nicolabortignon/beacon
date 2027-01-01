//! Cases the shared fixtures leave out because the web composer can't write them back exactly;
//! `packages/core/src/markdown/links.test.ts` checks the same.

#[test]
fn a_url_in_the_text_of_a_link_shown_as_text_stays_text() {
    let extracted =
        beacon_content::extract("[https://x.test/shown](javascript:x) [b](https://x.test/b)");
    assert_eq!(extracted.links, ["https://x.test/b"]);
    assert_eq!(extracted.plain_text, "https://x.test/shown b");
}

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
