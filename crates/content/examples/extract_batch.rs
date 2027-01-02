//! Extracts a batch of posts for `packages/core/scripts/cross-check.mjs`, which compares the
//! results with `extractBeaconMarkdown` in `@beacon/core`.
//!
//! Reads one post per line from standard input, each a JSON string, and writes one JSON object per
//! line with the fields of `extractBeaconMarkdown`'s result:
//!
//! ```sh
//! echo '"1. First\n    2. Second"' | cargo run -q --release -p beacon-content --example extract_batch
//! ```

use std::io::{self, BufRead, BufWriter, Write};

use serde_json::json;

fn main() -> io::Result<()> {
    let stdin = io::stdin().lock();
    let mut out = BufWriter::new(io::stdout().lock());
    for line in stdin.lines() {
        let line = line?;
        let post: String = serde_json::from_str(&line)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
        let extracted = beacon_content::extract(&post);
        let mentions: Vec<String> = extracted.mentions.iter().map(ToString::to_string).collect();
        let images: Vec<_> = extracted
            .images
            .iter()
            .map(|image| json!({"attachmentId": image.attachment.to_string(), "alt": image.alt}))
            .collect();
        let result = json!({
            "mentions": mentions,
            "hashtags": extracted.hashtags,
            "links": extracted.links,
            "plainText": extracted.plain_text,
            "images": images,
            "tooDeep": extracted.too_deep,
            "ambiguousIndentLine": extracted.ambiguous_indent_line,
        });
        serde_json::to_writer(&mut out, &result)?;
        out.write_all(b"\n")?;
    }
    out.flush()
}
