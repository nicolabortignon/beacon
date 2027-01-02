//! How the people import's file reader, and the plan it makes of a file, cope with hostile
//! files: how long they take, how large their answer is, and (under `/usr/bin/time -l` on macOS,
//! `-v` on Linux) how much memory.
//!
//! ```sh
//! cargo build --release -p beacon-server --example import_reader
//! /usr/bin/time -l target/release/examples/import_reader many-rows
//! ```
//!
//! Cases: `many-rows` (a 1 MiB file of one-cell rows, about 524,000 of them), `wide-row-500` and
//! `wide-row-2000` (one row of that many empty cells among them), `wide-row-values` (one row of
//! 500 cells, the last with a value), `wide-header` (a header of about 340,000 columns, then
//! rows), `empty-headings` (10,000 empty headings, then 3,000 rows), `long-heading` (a heading of
//! 900,000 spaces between “email” and “address”, then 63 headings repeating it), `loop-3000`
//! (3,000 people in one reporting loop) and `into-loop` (2,998 people leading into a loop of 2).

use std::time::Instant;

use beacon_server::people_import::file::{self, MAX_BYTES};
use beacon_server::people_import::plan;
use beacon_server::users::OrgRole;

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
        "long-heading" => format!(
            "email{}address{}\na@example.com\n",
            " ".repeat(900_000),
            ",email".repeat(63)
        ),
        // Person n reports to n + 1; the last to the first, or the one before, making a loop.
        "loop-3000" | "into-loop" => {
            let mut text = "email,manager email\n".to_owned();
            for n in 0..3000 {
                let manager = match (n, case) {
                    (2999, "loop-3000") => 0,
                    (2999, _) => 2998,
                    _ => n + 1,
                };
                text.push_str(&format!("p{n}@x.org,p{manager}@x.org\n"));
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
    let answer = match file::read(&text) {
        Ok(rows) => {
            let fold = |email: &str| email.to_lowercase();
            let planned = plan::plan(&rows, &[], &[], OrgRole::Owner, &fold);
            let answer = serde_json::to_string(&planned.rows()).unwrap_or_default();
            format!(
                "{} rows, {} with problems; the preview's rows are {} bytes",
                rows.len(),
                planned.counts().problem,
                answer.len()
            )
        }
        Err(errors) => {
            let size: usize = errors.iter().map(String::len).sum();
            let first: String = errors[0].chars().take(120).collect();
            format!(
                "refused, {} messages of {size} bytes, the first: {first}",
                errors.len()
            )
        }
    };
    let elapsed = started.elapsed();
    println!("{case}: {} bytes in {elapsed:?}: {answer}", text.len());
}
