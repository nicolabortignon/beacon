//! How the people import's file reader copes with hostile 1 MiB files: how long it takes, and
//! (under `/usr/bin/time -l` on macOS, `-v` on Linux) how much memory.
//!
//! ```sh
//! cargo build --release -p beacon-server --example import_reader
//! /usr/bin/time -l target/release/examples/import_reader many-rows
//! ```
//!
//! Cases: `many-rows` (a 1 MiB file of one-cell rows, about 524,000 of them), `wide-row-500` and
//! `wide-row-2000` (one row of that many empty cells among them), `wide-row-values` (one row of
//! 500 cells, the last with a value), `wide-header` (a header of about 340,000 columns, then
//! rows), `empty-headings` (10,000 empty headings, then 3,000 rows).

use std::time::Instant;

use beacon_server::people_import::file::{self, MAX_BYTES};

/// `start`, then `line` as many times as fit in the largest file.
fn fill(mut text: String, line: &str) -> String {
    while text.len() + line.len() <= MAX_BYTES {
        text.push_str(line);
    }
    text
}

fn build(case: &str) -> String {
    match case {
        "many-rows" => fill("email\n".into(), "a\n"),
        "wide-row-500" => fill(format!("email\n{}\n", ",".repeat(499)), "a\n"),
        "wide-row-2000" => fill(format!("email\n{}\n", ",".repeat(1999)), "a\n"),
        "wide-row-values" => fill(format!("email\n{}1\n", ",".repeat(499)), "a\n"),
        "wide-header" => fill(format!("email{}\n", ",".repeat(340_000)), "a\n"),
        "empty-headings" => {
            let mut text = format!("email{}\n", ",".repeat(10_000));
            for _ in 0..3000 {
                text.push_str("a\n");
            }
            text
        }
        other => panic!("no case {other:?}"),
    }
}

fn main() {
    let case = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "many-rows".into());
    let text = build(&case);
    let started = Instant::now();
    let read = file::read(&text);
    let elapsed = started.elapsed();
    let answer = match read {
        Ok(rows) => format!("{} rows", rows.len()),
        Err(errors) => format!("refused: {}", errors.join(" | ")),
    };
    println!("{case}: {} bytes in {elapsed:?}: {answer}", text.len());
}
