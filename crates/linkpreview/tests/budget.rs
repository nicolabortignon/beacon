//! The fetcher's byte budget, and its limits on reads, heads, interim responses and encodings,
//! against hostile local servers, over plain TCP and TLS. Nothing here touches the internet.
//!
//! Tests that measure CPU time print it (`cargo test -- --nocapture` shows it). Tests run on a
//! runtime of one thread, with hostile servers on threads of their own, so the CPU time of the
//! test's thread is all the fetcher's work but parsing.

mod support;

use std::net::IpAddr;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use beacon_linkpreview::test_util::{Limits, TestSeam};
use beacon_linkpreview::{FetchConfig, Fetcher, PreviewError};
use cpu_time::ThreadTime;
use support::{Reply, Server, png, test_ca};

const KIB: usize = 1024;
const MIB: usize = 1024 * KIB;

/// CPU time a hostile preview may cost in a debug build, where the same work takes two or three
/// times as long as in a release build. Each test prints what it measured.
const HOSTILE_CPU: Duration = Duration::from_millis(500);

fn fetcher(seam: TestSeam) -> Fetcher {
    let config = FetchConfig {
        version: "0.0.4".into(),
        ..FetchConfig::default()
    };
    Fetcher::with_test_seam(config, seam).unwrap()
}

/// Production's limits, with `limits` applied by the caller.
fn within(server: &Server, limits: Limits) -> Fetcher {
    fetcher(TestSeam::allowing(server.addr).limits(limits))
}

/// Production's limits, but 30 seconds for the whole preview, so only the limit under test can
/// stop it.
fn patient(server: &Server) -> Fetcher {
    within(server, patient_limits())
}

fn patient_limits() -> Limits {
    Limits {
        total_timeout: Duration::from_secs(30),
        ..Limits::default()
    }
}

/// Awaits `future`, returning its output, the CPU time this thread spent meanwhile, and the wall
/// time it took, and prints both under `label`.
async fn measure<T>(label: &str, future: impl Future<Output = T>) -> (T, Duration, Duration) {
    let cpu = ThreadTime::now();
    let started = Instant::now();
    let output = future.await;
    let wall = started.elapsed();
    // Work the fetcher left running would be counted meanwhile.
    tokio::time::sleep(Duration::from_millis(200)).await;
    let cpu = cpu.elapsed();
    eprintln!("{label}: {cpu:?} of CPU, {wall:?} in all");
    (output, cpu, wall)
}

#[tokio::test]
async fn sends_only_host_user_agent_and_accept() {
    let server = Server::start(|_| Reply::html("<title>Headers</title>")).await;
    patient(&server).preview(&server.url("/")).await.unwrap();
    let request = &server.requests()[0];
    let names: Vec<&str> = request
        .headers
        .iter()
        .map(|(name, _)| name.as_str())
        .collect();
    assert_eq!(names, ["host", "user-agent", "accept"]);
    assert_eq!(
        request.header("host"),
        Some(server.addr.to_string().as_str())
    );
}

#[tokio::test]
async fn a_head_sent_a_byte_at_a_time_is_cut_short() {
    let server = Server::start_on_own_thread(|_| Reply::HeaderDrip);

    let (preview, cpu, wall) = measure(
        "a head dripped a byte at a time",
        patient(&server).preview(&server.url("/")),
    )
    .await;

    // Whichever comes first: the 8,192 reads, or the 64 KiB a head may have.
    let error = preview.unwrap_err();
    assert!(
        matches!(
            error,
            PreviewError::Fragmented | PreviewError::HeadersTooLarge
        ),
        "{error:?}"
    );
    assert!(cpu < HOSTILE_CPU, "used {cpu:?} of CPU");
    assert!(wall < Duration::from_secs(10), "took {wall:?}");
}

#[tokio::test]
async fn reads_are_counted_across_heads_and_bodies() {
    let server = Server::start_on_own_thread(|request| match request.path.as_str() {
        "/head" => Reply::HeaderDrip,
        "/page" => Reply::Drip {
            content_type: "text/html".into(),
            prefix: b"<html><head><title>Drip</title>".to_vec(),
        },
        _ => Reply::Drip {
            content_type: "image/png".into(),
            prefix: png(16),
        },
    });
    // Far fewer reads than pieces of bodies, so the reads are what run out.
    let fetcher = within(
        &server,
        Limits {
            max_reads: 100,
            ..patient_limits()
        },
    );

    let error = fetcher.preview(&server.url("/head")).await.unwrap_err();
    assert!(matches!(error, PreviewError::Fragmented), "{error:?}");
    let preview = fetcher.preview(&server.url("/page")).await.unwrap();
    assert_eq!(preview.title.as_deref(), Some("Drip"));
    let error = fetcher.preview(&server.url("/drip.png")).await.unwrap_err();
    assert!(matches!(error, PreviewError::Fragmented), "{error:?}");
}

#[tokio::test]
async fn endless_headers_are_cut_off_at_64_kib() {
    let server = Server::start_on_own_thread(|_| Reply::EndlessHeaders);

    let (preview, cpu, _) = measure(
        "endless headers",
        patient(&server).preview(&server.url("/")),
    )
    .await;

    let error = preview.unwrap_err();
    assert!(matches!(error, PreviewError::HeadersTooLarge), "{error:?}");
    assert!(cpu < HOSTILE_CPU, "used {cpu:?} of CPU");
    // What the server wrote before it saw the connection close: the 64 KiB read plus whatever
    // the sockets buffered.
    tokio::time::sleep(Duration::from_millis(200)).await;
    let sent = server.endless_bytes.load(Ordering::Relaxed);
    assert!(sent < 8 * MIB, "the server sent {sent} bytes");
}

/// A 200 response whose head has `fields` header fields in all, or `size` bytes in all.
fn head_of(fields: usize) -> Reply {
    // A whole reply already has Content-Length, Connection and Content-Type.
    let extra: Vec<(String, String)> = (3..fields)
        .map(|n| (format!("X-Field-{n}"), "value".to_owned()))
        .collect();
    let extra: Vec<(&str, &str)> = extra
        .iter()
        .map(|(name, value)| (name.as_str(), value.as_str()))
        .collect();
    Reply::with_headers("text/html", &extra, "<title>Many fields</title>")
}

#[tokio::test]
async fn a_head_may_have_100_header_fields_and_no_more() {
    let server = Server::start(|request| match request.path.as_str() {
        "/100" => head_of(100),
        _ => head_of(101),
    })
    .await;
    let fetcher = patient(&server);

    let preview = fetcher.preview(&server.url("/100")).await.unwrap();
    assert_eq!(preview.title.as_deref(), Some("Many fields"));
    let error = fetcher.preview(&server.url("/101")).await.unwrap_err();
    assert!(matches!(error, PreviewError::HeadersTooLarge), "{error:?}");
}

#[tokio::test]
async fn a_head_may_be_64_kib_and_no_more() {
    let padded = |size: usize| {
        Reply::with_headers(
            "text/html",
            &[("X-Padding", &"p".repeat(size))],
            "<title>Padded</title>",
        )
    };
    let server = Server::start(move |request| match request.path.as_str() {
        "/small" => padded(60 * KIB),
        _ => padded(64 * KIB),
    })
    .await;
    let fetcher = patient(&server);

    let preview = fetcher.preview(&server.url("/small")).await.unwrap();
    assert_eq!(preview.title.as_deref(), Some("Padded"));
    let error = fetcher.preview(&server.url("/large")).await.unwrap_err();
    assert!(matches!(error, PreviewError::HeadersTooLarge), "{error:?}");
}

#[tokio::test]
async fn a_request_may_have_8_interim_responses_and_no_more() {
    let server = Server::start(|request| match request.path.as_str() {
        // Nine hints and the final response in one write, so they arrive in one read.
        "/9-at-once" => {
            let mut wire = b"HTTP/1.1 103 Early Hints\r\n\r\n".repeat(9);
            wire.extend(
                b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 26\r\n\r\n",
            );
            wire.extend(b"<title>After hints</title>");
            Reply::Raw(wire)
        }
        path => Reply::Interim {
            hints: path[1..].parse().unwrap(),
            pause: Duration::ZERO,
            then: Box::new(Reply::html("<title>After hints</title>")),
        },
    })
    .await;
    let fetcher = patient(&server);

    let preview = fetcher.preview(&server.url("/8")).await.unwrap();
    assert_eq!(preview.title.as_deref(), Some("After hints"));
    // A final response read along with the ninth hint is refused too.
    for path in ["/9", "/9-at-once"] {
        let error = fetcher.preview(&server.url(path)).await.unwrap_err();
        assert!(
            matches!(error, PreviewError::TooManyInterimResponses),
            "{path}: {error:?}"
        );
    }
}

#[tokio::test]
async fn slow_interim_responses_still_time_out() {
    let server = Server::start(|_| Reply::Interim {
        hints: 5,
        pause: Duration::from_millis(400),
        then: Box::new(Reply::html("<title>Too late</title>")),
    })
    .await;
    let limits = Limits {
        headers_timeout: Duration::from_secs(1),
        ..patient_limits()
    };

    let error = within(&server, limits)
        .preview(&server.url("/"))
        .await
        .unwrap_err();

    assert!(matches!(error, PreviewError::Timeout), "{error:?}");
}

#[tokio::test]
async fn a_slowloris_on_headers_times_out() {
    let server = Server::start_on_own_thread(|_| Reply::SlowHeaders {
        every: Duration::from_millis(50),
    });
    let limits = Limits {
        headers_timeout: Duration::from_secs(1),
        ..patient_limits()
    };

    let (preview, cpu, wall) = measure(
        "a slowloris on headers",
        within(&server, limits).preview(&server.url("/")),
    )
    .await;

    let error = preview.unwrap_err();
    assert!(matches!(error, PreviewError::Timeout), "{error:?}");
    assert!(
        wall >= Duration::from_secs(1) && wall < Duration::from_secs(3),
        "took {wall:?}"
    );
    assert!(cpu < HOSTILE_CPU, "used {cpu:?} of CPU");
}

/// HTML that never ends its head, `size` bytes long, starting with a title and `images`.
fn endless_head(size: usize, images: &[&str]) -> Vec<u8> {
    let mut page = br#"<html><head><meta property="og:title" content="Big page">"#.to_vec();
    for image in images {
        page.extend(format!(r#"<meta property="og:image" content="{image}">"#).bytes());
    }
    page.resize(size, b' ');
    page
}

#[tokio::test]
async fn a_body_over_the_budget_is_cut_off() {
    let server = Server::start(|request| match request.path.as_str() {
        "/page" => Reply::ok("text/html", endless_head(200 * KIB, &[])),
        "/declared.png" => Reply::ok("image/png", png(100 * KIB)),
        _ => Reply::Endless {
            content_type: "image/png".into(),
            prefix: png(16),
        },
    })
    .await;
    let fetcher = within(
        &server,
        Limits {
            max_bytes: 64 * KIB,
            ..patient_limits()
        },
    );

    // A page keeps the metadata that arrived before its budget ran out.
    let preview = fetcher.preview(&server.url("/page")).await.unwrap();
    assert_eq!(preview.title.as_deref(), Some("Big page"));
    // An image that says it won't fit isn't read at all; one that doesn't say is cut off.
    for path in ["/declared.png", "/endless.png"] {
        let error = fetcher.preview(&server.url(path)).await.unwrap_err();
        assert!(
            matches!(error, PreviewError::TooMuchData),
            "{path}: {error:?}"
        );
    }
}

#[tokio::test]
async fn a_head_over_the_budget_is_cut_off() {
    let server = Server::start(|_| {
        Reply::with_headers(
            "text/html",
            &[("X-Padding", &"p".repeat(2 * KIB))],
            "<title>No</title>",
        )
    })
    .await;
    let limits = Limits {
        max_bytes: KIB,
        ..patient_limits()
    };

    let error = within(&server, limits)
        .preview(&server.url("/"))
        .await
        .unwrap_err();

    assert!(matches!(error, PreviewError::TooMuchData), "{error:?}");
}

/// An image response, chunked in 100-byte chunks, exactly as it goes over the wire.
fn chunked_image() -> (Vec<u8>, Vec<u8>) {
    let image = png(1_000);
    let mut wire =
        b"HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nTransfer-Encoding: chunked\r\n\r\n"
            .to_vec();
    for chunk in image.chunks(100) {
        wire.extend(format!("{:x}\r\n", chunk.len()).bytes());
        wire.extend(chunk);
        wire.extend(b"\r\n");
    }
    wire.extend(b"0\r\n\r\n");
    (wire, image)
}

#[tokio::test]
async fn the_budget_counts_status_lines_headers_and_framing() {
    let (wire, image) = chunked_image();
    let size = wire.len();
    let server = Server::start(move |_| Reply::Raw(wire.clone())).await;
    let exactly = |max_bytes| {
        within(
            &server,
            Limits {
                max_bytes,
                ..patient_limits()
            },
        )
    };

    let preview = exactly(size)
        .preview(&server.url("/image.png"))
        .await
        .unwrap();
    assert_eq!(preview.image.unwrap().bytes, image);
    let error = exactly(size - 1)
        .preview(&server.url("/image.png"))
        .await
        .unwrap_err();
    assert!(matches!(error, PreviewError::TooMuchData), "{error:?}");
}

#[tokio::test]
async fn tiny_chunks_sent_in_bulk_are_cut_off() {
    let server = Server::start_on_own_thread(|request| Reply::TinyChunks {
        content_type: if request.path == "/page" {
            "text/html".into()
        } else {
            "image/png".into()
        },
        prefix: if request.path == "/page" {
            b"<html><head><title>Tiny chunks</title>".to_vec()
        } else {
            png(16)
        },
        chunks: 1_000_000,
    });
    let fetcher = patient(&server);

    let (preview, cpu, _) = measure(
        "a page in tiny chunks",
        fetcher.preview(&server.url("/page")),
    )
    .await;
    assert_eq!(preview.unwrap().title.as_deref(), Some("Tiny chunks"));
    assert!(cpu < HOSTILE_CPU, "used {cpu:?} of CPU");

    let (preview, cpu, _) = measure(
        "an image in tiny chunks",
        fetcher.preview(&server.url("/image.png")),
    )
    .await;
    let error = preview.unwrap_err();
    assert!(matches!(error, PreviewError::Fragmented), "{error:?}");
    assert!(cpu < HOSTILE_CPU, "used {cpu:?} of CPU");
}

/// A gzip file of 16 MiB of zeros, in about 100 KiB: a fixed-Huffman deflate stream of one
/// literal zero and then matches of 258 bytes at distance 1, which is how a compression bomb is
/// made.
fn gzip_bomb() -> Vec<u8> {
    const INFLATED: usize = 16 * MIB;
    let mut bits = Bits::default();
    bits.put(1, 1); // the final block
    bits.put(1, 2); // fixed Huffman codes
    bits.code(0x30, 8); // literal 0
    for _ in 0..(INFLATED - 1) / 258 {
        bits.code(0xc5, 8); // length 258 (symbol 285)
        bits.code(0, 5); // distance 1
    }
    for _ in 0..(INFLATED - 1) % 258 {
        bits.code(0x30, 8); // literal 0
    }
    bits.code(0, 7); // end of block
    let mut gzip = vec![0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff];
    gzip.extend(bits.finish());
    gzip.extend(crc32_of_zeros(INFLATED).to_le_bytes());
    gzip.extend((INFLATED as u32).to_le_bytes());
    gzip
}

#[derive(Default)]
struct Bits {
    out: Vec<u8>,
    pending: u64,
    count: u32,
}

impl Bits {
    /// `count` bits of `value`, least significant first, as deflate writes numbers.
    fn put(&mut self, value: u32, count: u32) {
        self.pending |= u64::from(value) << self.count;
        self.count += count;
        while self.count >= 8 {
            self.out.push(self.pending as u8);
            self.pending >>= 8;
            self.count -= 8;
        }
    }

    /// A Huffman code of `length` bits, most significant first, as deflate writes codes.
    fn code(&mut self, code: u32, length: u32) {
        self.put(code.reverse_bits() >> (32 - length), length);
    }

    fn finish(mut self) -> Vec<u8> {
        if self.count > 0 {
            self.out.push(self.pending as u8);
        }
        self.out
    }
}

fn crc32_of_zeros(length: usize) -> u32 {
    let mut crc = !0u32;
    for _ in 0..length {
        for _ in 0..8 {
            crc = if crc & 1 == 1 {
                (crc >> 1) ^ 0xedb8_8320
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

#[tokio::test]
async fn a_compression_bomb_is_never_inflated() {
    let bomb = gzip_bomb();
    assert!(bomb.len() < 200 * KIB, "{} bytes", bomb.len());
    let server = Server::start_on_own_thread(move |request| {
        let (content_type, coding) = match request.path.as_str() {
            "/page" => ("text/html", ("Content-Encoding", "gzip")),
            "/bomb.png" => ("image/png", ("Content-Encoding", "GZip")),
            "/transfer" => ("text/html", ("Transfer-Encoding", "x-gzip")),
            // Codings that don't compress are read as they come.
            "/identity" | "/none" => {
                return Reply::with_headers(
                    "text/html",
                    &[("Content-Encoding", &request.path[1..])],
                    "<title>Plain</title>",
                );
            }
            _ => {
                return Reply::html(
                    r#"<meta property="og:title" content="Bombed"><meta property="og:image" content="/bomb.png">"#,
                );
            }
        };
        let mut wire = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\n{}: {}\r\nConnection: close\r\n\r\n",
            coding.0, coding.1
        )
        .into_bytes();
        wire.extend(&bomb);
        Reply::Raw(wire)
    });
    let fetcher = patient(&server);

    for (path, coding) in [
        ("/page", "gzip"),
        ("/bomb.png", "gzip"),
        ("/transfer", "x-gzip"),
    ] {
        let (preview, cpu, _) = measure(
            &format!("a compression bomb at {path}"),
            fetcher.preview(&server.url(path)),
        )
        .await;
        let error = preview.unwrap_err();
        assert!(
            matches!(&error, PreviewError::UnsupportedEncoding(found) if found == coding),
            "{path}: {error:?}"
        );
        assert!(
            cpu < Duration::from_millis(100),
            "{path}: used {cpu:?} of CPU"
        );
    }
    let preview = fetcher.preview(&server.url("/with-image")).await.unwrap();
    assert_eq!(preview.title.as_deref(), Some("Bombed"));
    assert!(preview.image.is_none());
    for path in ["/identity", "/none"] {
        let preview = fetcher.preview(&server.url(path)).await.unwrap();
        assert_eq!(preview.title.as_deref(), Some("Plain"), "{path}");
    }
}

#[tokio::test]
async fn the_budget_spans_redirects() {
    // Five redirects, each with a 30,000-byte head, then the page.
    let server = Server::start(|request| {
        let hop: usize = request.path.trim_start_matches("/hop/").parse().unwrap();
        if hop == 5 {
            return Reply::html("<title>Arrived</title>");
        }
        Reply::Full {
            status: 302,
            headers: vec![
                ("Location".into(), format!("/hop/{}", hop + 1)),
                ("X-Padding".into(), "p".repeat(30_000)),
            ],
            body: Vec::new(),
        }
    })
    .await;

    // Each head fits the budget on its own; three and a bit use it up.
    let limits = Limits {
        max_bytes: 100_000,
        ..patient_limits()
    };
    let error = within(&server, limits)
        .preview(&server.url("/hop/0"))
        .await
        .unwrap_err();
    assert!(matches!(error, PreviewError::TooMuchData), "{error:?}");
    assert_eq!(server.paths(), ["/hop/0", "/hop/1", "/hop/2", "/hop/3"]);

    let preview = patient(&server)
        .preview(&server.url("/hop/0"))
        .await
        .unwrap();
    assert_eq!(preview.title.as_deref(), Some("Arrived"));
}

#[tokio::test]
async fn the_budget_spans_a_page_and_its_images() {
    let server = Server::start(|request| match request.path.as_str() {
        "/" => Reply::ok(
            "text/html",
            endless_head(MIB, &["/endless.png", "/fits.png"]),
        ),
        "/alone" => Reply::html(r#"<meta property="og:image" content="/fits.png">"#),
        "/fits.png" => Reply::ok("image/png", png(4 * MIB)),
        _ => Reply::Endless {
            content_type: "image/png".into(),
            prefix: png(16),
        },
    })
    .await;
    let fetcher = patient(&server);

    // 1 MiB of HTML and 5 MiB of an image too large leave too little of the 8 MiB for 4 more.
    let preview = fetcher.preview(&server.url("/")).await.unwrap();
    assert_eq!(preview.title.as_deref(), Some("Big page"));
    assert!(preview.image.is_none());
    assert_eq!(server.paths(), ["/", "/endless.png", "/fits.png"]);

    // On its own, the same image fits.
    let preview = fetcher.preview(&server.url("/alone")).await.unwrap();
    assert_eq!(preview.image.unwrap().bytes.len(), 4 * MIB);
}

fn localhost() -> IpAddr {
    "127.0.0.1".parse().unwrap()
}

#[tokio::test]
async fn fetches_over_tls_checking_the_certificate_against_the_host() {
    let server = Server::start_tls(|_| Reply::html("<title>Secure</title>")).await;
    let seam = TestSeam::allowing(server.addr)
        .host("site.test", &[localhost()])
        .host("other.test", &[localhost()])
        .trusting(&test_ca());
    let fetcher = fetcher(seam);

    let preview = fetcher
        .preview(&server.https("site.test", "/"))
        .await
        .unwrap();
    assert_eq!(preview.title.as_deref(), Some("Secure"));
    // The certificate also names 127.0.0.1; IP addresses aren't sent as server names.
    let preview = fetcher
        .preview(&server.https("127.0.0.1", "/"))
        .await
        .unwrap();
    assert_eq!(preview.title.as_deref(), Some("Secure"));
    let sni: Vec<Option<String>> = server.requests().into_iter().map(|r| r.sni).collect();
    assert_eq!(sni, [Some("site.test".to_owned()), None]);

    // The certificate doesn't name other.test.
    let error = fetcher
        .preview(&server.https("other.test", "/"))
        .await
        .unwrap_err();
    assert!(matches!(error, PreviewError::Request(_)), "{error:?}");
    assert!(error.to_string().contains("certificate"), "{error}");
    assert_eq!(server.requests().len(), 2);
}

#[tokio::test]
async fn an_untrusted_certificate_fails() {
    let server = Server::start_tls(|_| Reply::html("<title>Secure</title>")).await;
    let seam = TestSeam::allowing(server.addr).host("site.test", &[localhost()]);

    let error = fetcher(seam)
        .preview(&server.https("site.test", "/"))
        .await
        .unwrap_err();

    assert!(matches!(error, PreviewError::Request(_)), "{error:?}");
    assert!(error.to_string().contains("certificate"), "{error}");
    assert!(server.requests().is_empty());
}

#[tokio::test]
async fn the_tls_handshake_counts_against_the_budget() {
    let server = Server::start_tls(|_| Reply::html("<title>Secure</title>")).await;
    let seam = |max_bytes| {
        TestSeam::allowing(server.addr)
            .host("site.test", &[localhost()])
            .trusting(&test_ca())
            .limits(Limits {
                max_bytes,
                ..patient_limits()
            })
    };

    // The server's handshake messages alone are over 512 bytes.
    let error = fetcher(seam(512))
        .preview(&server.https("site.test", "/"))
        .await
        .unwrap_err();
    assert!(matches!(error, PreviewError::TooMuchData), "{error:?}");
    assert!(server.requests().is_empty());

    let preview = fetcher(seam(8 * KIB))
        .preview(&server.https("site.test", "/"))
        .await
        .unwrap();
    assert_eq!(preview.title.as_deref(), Some("Secure"));
}

#[tokio::test]
async fn a_key_update_flood_is_cut_short() {
    // Each byte of the body comes after 16 TLS 1.3 KeyUpdate messages: rustls takes 32 in a row,
    // and each byte resets the count. Every update is a record of 27 bytes that costs a key
    // derivation, and rustls decrypts every record in a read, about 150 of them in 4 KiB, so 8 MiB
    // of them would take only about 2,000 reads.
    let server = Server::start_tls_on_own_thread(|request| {
        let page = request.path == "/page";
        Reply::KeyUpdates {
            content_type: if page { "text/html" } else { "image/png" }.into(),
            prefix: if page {
                b"<html><head><title>Key updates</title>".to_vec()
            } else {
                png(16)
            },
            key_updates: 16,
        }
    });
    let seam = TestSeam::allowing(server.addr)
        .host("site.test", &[localhost()])
        .trusting(&test_ca())
        .limits(patient_limits());
    let fetcher = fetcher(seam);

    let (preview, cpu, _) = measure(
        "a page among key updates",
        fetcher.preview(&server.https("site.test", "/page")),
    )
    .await;
    assert_eq!(preview.unwrap().title.as_deref(), Some("Key updates"));
    assert!(cpu < HOSTILE_CPU, "used {cpu:?} of CPU");

    // The TLS records run out long before the bytes or the reads.
    let (preview, cpu, _) = measure(
        "an image among key updates",
        fetcher.preview(&server.https("site.test", "/image.png")),
    )
    .await;
    let error = preview.unwrap_err();
    assert!(matches!(error, PreviewError::Fragmented), "{error:?}");
    assert!(cpu < HOSTILE_CPU, "used {cpu:?} of CPU");
}

#[tokio::test]
async fn tls_records_are_counted_across_connections() {
    // Five redirects, each over a connection of its own, then the page.
    let server = Server::start_tls(|request| match request.path.as_str() {
        "/5" => Reply::html("<title>Arrived</title>"),
        path => Reply::redirect(&format!("/{}", path[1..].parse::<u8>().unwrap() + 1)),
    })
    .await;
    let seam = |max_tls_records| {
        TestSeam::allowing(server.addr)
            .host("site.test", &[localhost()])
            .trusting(&test_ca())
            .limits(Limits {
                max_tls_records,
                ..patient_limits()
            })
    };

    // A connection takes about six records, the handshake's and the response's, and six of them
    // about 34.
    let preview = fetcher(seam(20))
        .preview(&server.https("site.test", "/5"))
        .await
        .unwrap();
    assert_eq!(preview.title.as_deref(), Some("Arrived"));
    let error = fetcher(seam(20))
        .preview(&server.https("site.test", "/0"))
        .await
        .unwrap_err();
    assert!(matches!(error, PreviewError::Fragmented), "{error:?}");
    assert!(server.paths().len() < 1 + 6, "{:?}", server.paths());
}
