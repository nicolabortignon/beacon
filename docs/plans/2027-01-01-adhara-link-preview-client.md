# Adhara: link previews fetched by a byte-budgeted client

> **For Claude:** one track (`feature/adhara-link-preview-client`, from `origin/develop`), test-first (superpowers:test-driven-development). Server only and dark: nothing changes for people, the API or the contracts. Ships as its own release once reviewed; a security review follows.

**Goal:** a security review found that reqwest can't enforce a true byte budget on what a link preview reads: status lines, headers, interim `1xx` responses and body framing all escape its limits, and it skips `1xx` responses however many come (endless `103 Early Hints` cost about 1 s of CPU per second, bounded only by the 3 s wait for headers). `crates/linkpreview` replaces reqwest with hyper 1.x's low-level `hyper::client::conn::http1` over `tokio-rustls`, and meters every byte read from the socket: about **8 MiB per preview**, across all its requests.

**Not in scope:** HTTP/2, connection reuse, decompression (there is none today, and there still won't be), and anything in `crates/server` beyond what the new error variants need (nothing: the server matches only `Busy`).

---

## Budgets

Per preview unless the table says otherwise. "New" limits are what Adhara adds; the rest are F4's, unchanged.

| Limit | Value | Counts | When it's reached | |
|---|---|---|---|---|
| Bytes read from the network | 8 MiB | Everything read from every socket of the preview: TLS handshakes and records, status lines, headers, interim responses, chunk framing, bodies (redirects' and images' included) | `TooMuchData`; a page keeps the metadata that arrived | New |
| Reads from the network | 8,192 | Socket reads that returned bytes, on every connection of the preview | `Fragmented`; a page keeps the metadata that arrived | New |
| TLS records | 16,384 | Records read on every `https` connection of the preview, handshakes included, counted from their headers below TLS | `Fragmented`; a page keeps the metadata that arrived | New (after the security review) |
| Response head | 64 KiB | Status line and headers, per response; each interim response on its own; chunked trailers too | `HeadersTooLarge` | New (was hyper's ~400 KB buffer) |
| Header fields | 100 | Per response, and per trailer section | `HeadersTooLarge` | New, stated outright (hyper's default) |
| Interim `1xx` responses | 8 | Per request, before its final response | `TooManyInterimResponses` | New (was unlimited) |
| Pieces of bodies | 16,384 | Body frames, as the connection delivers them | `Fragmented` for an image; a page keeps what arrived | F4 |
| HTML | 1 MiB | Up to `</head>` | Parsed as far as it got | F4 |
| Image | 5 MiB | Declared `Content-Length` checked first | `ImageTooLarge` | F4 |
| Redirects | 5 | Per fetch | `TooManyRedirects` | F4 |
| Requests | 10 | Page, redirects and images together | `TooManyRequests` | F4 |
| Image URLs tried | 3 | | | F4 |
| Addresses per name | 8 | The first 8 the policy allows, tried in order | | F4 |
| Connecting | 3 s | Resolving, TCP and the TLS handshake, per connection | `Timeout` | F4 |
| Waiting for responses to start | 3 s | Across the preview's requests: connecting, sending, status line and headers | `Timeout` | F4 |
| Whole preview | 6 s | Image included | `Timeout`; a late image is dropped | F4 |
| Previews at once | 2 | A fetcher and its clones; others wait until only 3 s are left | `Busy`, not cached | F4 |
| Parsing | 250 ms of CPU | Across a page's parses | Keeps what it found | F4 |

Why 8 MiB: a legitimate preview reads at most 1 MiB of HTML and a 5 MiB image, plus heads, redirects and framing, so about 6.2 MiB; 8 MiB leaves room for that and no more. A page whose first image fails after 5 MiB may not have the budget left for a second large one, which is fine: the preview comes without an image.

Why count reads as well as bytes: a byte costs little, a read costs a system call and a wakeup (about 5 µs on the owner's Mac). A drip of single bytes would cost 8 million reads within the byte budget; 8,192 reads bound those system calls and wakeups whatever part of the response arrives, headers included, where F4's body-piece limit saw only bodies. 8,192 reads average 1 KiB over 8 MiB, less than a TCP segment (1,220 bytes at IPv6's minimum MTU), so a site sending whole segments runs out of bytes first; the worst legitimate case, a 1 MiB page and a 5 MiB image over a slow link at one segment a read, takes about 4,400.

Why count TLS records as well: reads don't bound what TLS costs. rustls decrypts every record a read brings, and a 4 KiB read can bring about 150 records of 27 bytes; a TLS 1.3 KeyUpdate record also makes the client derive a key. rustls takes 32 KeyUpdates in a row, but each record of data resets that count, so a server can send 16 KeyUpdates before every byte of its body. The security review measured that at about 0.43 s of CPU per preview in a release build, in about 2,000 reads: only the 8 MiB stopped it. So on `https` connections the meter also reads each record's 5-byte header as the bytes go past, below TLS, and counts records against 16,384 per preview, the same as the pieces of bodies. 8 MiB takes about 512 records of 16 KiB, or about 6,000 records of a TCP segment each. A read may bring more records than are left; the next read is refused, so the overshoot is at most one read's worth.

## Client design (`crates/linkpreview/src/client.rs`)

- **One connection per request.** No pool, no keep-alive reuse: a page's image opens its own connection. Each connection is driven inside the preview's own future (no spawned task), so the preview's time limits and its being dropped stop all its work.
- **Addresses.** A host name goes through the same resolver and policy as before (the resolver is now a plain async function, not reqwest's `Resolve`): the first 8 allowed addresses, tried in order, each with an equal share of what's left of the 3 s. An IP literal is checked before connecting and used as is. Connections go only to `SocketAddr`s the policy allowed; nothing resolves again.
- **TLS.** `tokio-rustls` with the same `rustls::ClientConfig` as before: ring, safe default protocol versions, Mozilla's roots (webpki-roots), no client auth, ALPN `http/1.1`. The server name is the URL's host: SNI for names, no SNI and IP-address checks for IP literals.
- **The meter.** The TCP stream is wrapped, below TLS, in a reader that counts every byte and every read against the preview's meter, and on `https` connections every TLS record, from the records' headers. A read is never offered more than the bytes left, so the preview never takes more than its budget off a socket; near the end of the budget it is offered at most 16 KiB, since the part of the buffer offered has to be zeroed first. Once bytes, reads or records run out, the next read fails, and the fetcher names the reason from the meter rather than from hyper's error text.
- **HTTP/1.1.** `hyper::client::conn::http1` with `max_headers(100)` and `max_header_size(64 KiB)`, HTTP/0.9 responses refused, obsolete line folding refused. Requests are `GET` in origin form, with exactly three headers: `Host`, `User-Agent` and `Accept`. No `Accept-Encoding`, cookies, referrer or language, as before.
- **Interim responses.** `hyper::ext::on_informational` counts them per request. Past 8, the connection's reader refuses further reads, and a final response that was already buffered is refused too.
- **Encodings.** Nothing is decompressed, as before (reqwest was built without gzip, brotli, zstd and deflate, and `asks_for_no_compressed_bodies` checks no `Accept-Encoding` goes out). A response that is compressed anyway (`Content-Encoding` or `Transfer-Encoding` naming gzip, x-gzip, deflate, br, zstd, compress, x-compress, dcb or dcz) is refused as `UnsupportedEncoding` before its body is read, so a compression bomb is never inflated; other codings, such as the `none` some servers send, are read as they come, as before. With no decompression, the decompressed size is the size read, and the byte budget already covers it.
- **Errors.** New `PreviewError` variants: `TooMuchData`, `HeadersTooLarge`, `TooManyInterimResponses` and `UnsupportedEncoding`. `Request` now holds a boxed error instead of `reqwest::Error`. The server logs them and caches the failure for an hour, as for every error but `Busy`.

## Unchanged

- The address policy, every spelling of every address, the deny list, the test seam (production still can't reach a private address), redirect vetting (every hop checked from scratch, loops refused), canonical URLs.
- Charset handling and the HTML parser's limits (1 MiB, `</head>`, four head-end checks, 250 ms of parsing CPU off the runtime).
- Images: up to 3 candidates, 5 MiB, magic bytes, a link straight to an image; the User-Agent; the time limits, `Busy`, and the 2 previews at once.

## Dependencies

- **Out:** `reqwest`, and whatever only it pulled in (the platform verifier among them); `cargo tree -i reqwest` finds nothing.
- **In, directly:** `hyper` (`client`, `http1`), `hyper-util` (`tokio`, for `TokioIo`), `http-body-util` (`Empty` request bodies), `tokio-rustls` (no default features: no aws-lc), `bytes`. All already in `Cargo.lock`, all pure Rust. No `[patch]` entries, no new `-sys` crates, `cc`, `cmake` or OpenSSL.

## Test plan

New tests against a local server (`tests/support`), each measuring the CPU time of the fetcher's thread where it matters:
1. A 1-byte drip of a page and of an image (kept from F4), and of headers: cut off by the read limit.
2. Endless headers: cut off at 64 KiB, with little read.
3. Endless `103` responses: cut off after 8, in milliseconds, where reqwest spent the whole 3 s wait.
4. More than 100 header fields.
5. A body over the byte budget: declared (refused before reading) and undeclared (cut off), for pages and images.
6. Chunked bodies with tiny chunks sent in bulk: cut off by the piece limit.
7. A gzip compression bomb with `Content-Encoding: gzip`, for a page and an image: refused before the body, never inflated.
8. A slowloris on headers: a byte every 100 ms, cut off by the wait for headers.
9. Budget accounting across redirects: heads that fit one at a time exhaust a small budget over several hops; and a page, a failed 5 MiB image and a second 5 MiB image exceed the default 8 MiB.
10. TLS: SNI and the certificate are checked against the host (a self-signed certificate fails), and handshake bytes count.
11. TLS records (after the security review): a server sending 16 TLS 1.3 KeyUpdates before each byte of a page or an image, cut off by the record limit; records counted across a preview's connections; the record counter unit-tested on records split across reads at every offset.

Every F4 test keeps passing, except one whose expectation the interim limit changes: `endless_interim_responses_time_out_early` now fails as `TooManyInterimResponses` instead of waiting for `Timeout`; slow interim responses still time out.

CPU per hostile preview is measured in debug and release builds and reported in the track's summary. Baseline with reqwest, on the owner's Mac: a page drip 0.12–0.14 s (debug) and 0.07 s (release); an image drip 0.11 s and 0.07 s; endless `103`s 4.5 s and 1.0 s for a 1 s wait (3 s in production).

## Measured

Medians of 12 previews on the owner's Mac, CPU time of the fetcher's thread, with four other agents building at the same time (so runs vary by about ±30%):

| Hostile server | reqwest, release | Adhara, release | Adhara, debug |
|---|---|---|---|
| Page sent a byte at a time | 72 ms | 47–62 ms | 100–175 ms |
| Image sent a byte at a time | 60 ms | 48–62 ms | 95–178 ms |
| Head sent a byte at a time | (3 s wait) | 36 ms | 80–126 ms |
| Endless `103`s, production's 3 s wait | 3.0 s | 0.3 ms | 1.3 ms |
| Endless headers | (hyper's ~400 KB) | 0.3 ms | 1.1 ms |
| 1,000,000 one-byte chunks in bulk | | 1.5–1.8 ms | 18–23 ms |
| 16 MiB gzip bomb | | 0.2–0.3 ms | 0.4–0.5 ms |
| Slowloris on headers, a byte every 50 ms | | 0.4 ms over 1 s | 1.4 ms over 1 s |
| An ordinary small page, for scale | 0.24 ms | 0.2 ms | 0.5 ms |
| 16 TLS 1.3 KeyUpdates before each byte of a body | | 26–31 ms (0.51–0.55 s before the record limit) | 195–205 ms (3.9 s before) |

A drip costs about what it did: its floor is the reads a legitimate preview needs (about 5,800 for 8 MiB in whole segments), at about 5 µs each, a system call and a wakeup. The win is everywhere else: nothing that arrives can cost more than 8,192 reads, 16,384 TLS records, 16,384 pieces of bodies and 8 MiB, whatever part of the response it's in. The reads alone don't bound what TLS costs: before the record limit, a KeyUpdate flood cost about half a second of CPU within the 8 MiB (see "Why count TLS records" above). The KeyUpdate row was measured after the security review, six runs each, with other agents building.

