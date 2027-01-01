//! Cases the shared fixtures leave out because the web composer can't write them back exactly;
//! `packages/core/src/markdown/links.test.ts` checks the same.

#[test]
fn a_url_in_the_text_of_a_link_shown_as_text_stays_text() {
    let extracted =
        beacon_content::extract("[https://x.test/shown](javascript:x) [b](https://x.test/b)");
    assert_eq!(extracted.links, ["https://x.test/b"]);
    assert_eq!(extracted.plain_text, "https://x.test/shown b");
}
