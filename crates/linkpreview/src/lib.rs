//! Link previews for Beacon. Only the server fetches a linked page, so clients never contact the
//! linked site; Beacon stores and serves the preview image itself.
//!
//! - [`canonicalise`] turns a link into the canonical URL that keys the preview cache, or
//!   refuses it.
//! - [`Fetcher::preview`] fetches the page's title, description, site name and image, by the
//!   v0.0.4 plan's rules:
//!   - `http` and `https` only, on ports 80 and 443, with no credentials; system proxies are
//!     ignored;
//!   - every address must be public ([`is_public`]) and outside the owner's deny list
//!     ([`FetchConfig::deny`], which the server reads from `BEACON_LINK_PREVIEW_DENY`). IP
//!     addresses in URLs are checked before connecting. Host names go through a resolver that
//!     drops every other address and fails when none is left, and connections go only to the
//!     addresses it returned;
//!   - redirects are followed by hand, at most 5, each checked again from scratch, and a whole
//!     preview makes at most 10 requests, its images' included;
//!   - 3 seconds to connect, 3 in all for responses to start (connecting included), and 6 for
//!     the whole preview, image included;
//!   - HTML is read up to 1 MiB and no further than `</head>`: `og:*`, then `twitter:*`, then
//!     `<title>` and `<meta name="description">`;
//!   - an image is kept only if it's at most 5 MiB and its bytes say JPEG, PNG, GIF or WebP. A
//!     link straight to such an image becomes a preview of it, titled with its file name;
//!   - a whole preview reads at most 8 MiB from the network, counting everything taken off its
//!     sockets (TLS, status lines, headers, interim responses, chunk framing and bodies, across
//!     redirects and images), in at most 16,384 reads, and at most 16,384 pieces of bodies, since
//!     each read and piece costs CPU time however few its bytes. A page cut off keeps what came
//!     before; an image fails;
//!   - each response head (status line and headers) may have 64 KiB and 100 header fields, and
//!     each request 8 interim (`1xx`) responses before its final one;
//!   - nothing is decompressed: no `Accept-Encoding` is sent, and a response compressed anyway
//!     is refused before its body is read;
//!   - 2 previews are fetched at once, by a fetcher and its clones together, so hostile sites
//!     can't take more of the server than that. Others wait up to 3 seconds for their turn, so
//!     each keeps at least 3 to fetch in, and fail as [`PreviewError::Busy`] if none comes, which
//!     the server doesn't cache;
//!   - the only identifying header is `User-Agent: Mozilla/5.0 (compatible;
//!     BeaconLinkPreview/<version>)`. No cookies, referrer or language are sent.
//! - Text is cleaned for display: entities decoded; control characters and invisible format
//!   characters (bidi overrides and isolates among them) removed, except the joiners and
//!   direction marks text needs; whitespace collapsed; shortened with "…" to 200 code points for
//!   the title, 300 for the description and 80 for the site name.
//! - The image is still untrusted: hand [`FetchedImage::bytes`] to the media pipeline, which
//!   decodes it and stores only what it re-encodes.
//!
//! HTTP is hyper's HTTP/1.1 client connection, one request per connection, driven inside the
//! preview's own future; TLS is tokio-rustls with ring and Mozilla's roots (webpki-roots), as sqlx
//! uses: no OpenSSL, no aws-lc. The server name sent and checked is the URL's host.
//!
//! # Tests
//!
//! Production code has no way to reach private addresses. Tests that need a server on 127.0.0.1
//! enable this crate's `test-util` feature from `[dev-dependencies]`, never `[dependencies]`:
//!
//! ```toml
//! [dev-dependencies]
//! beacon-linkpreview = { path = "../linkpreview", features = ["test-util"] }
//! ```
//!
//! They then build their fetcher with `Fetcher::with_test_seam(config, TestSeam::allowing(addr))`,
//! from the `test_util` module, which also lets them give host names fixed addresses and shorten
//! the time limits.

mod address;
mod canonical;
mod client;
mod fetch;
mod guard;
mod head;
mod sniff;
#[cfg(any(test, feature = "test-util"))]
pub mod test_util;
mod text;

pub use address::is_public;
pub use canonical::{MAX_URL_BYTES, canonicalise};
pub use fetch::{ConfigError, FetchConfig, FetchedImage, Fetcher, PagePreview, PreviewError};
pub use text::{MAX_DESCRIPTION_CHARS, MAX_SITE_NAME_CHARS, MAX_TITLE_CHARS};
