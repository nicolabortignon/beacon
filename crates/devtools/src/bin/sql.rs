//! `sql`: run SQL against `DATABASE_URL` without psql or Docker.
//!
//! ```text
//! export DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon
//! cargo run -q -p beacon-devtools --bin sql -- "select count(*) from users"
//! cargo run -q -p beacon-devtools --bin sql < queries.sql
//! ```
//!
//! The SQL (the arguments joined by spaces, or standard input when there are none) runs through
//! Postgres's simple query protocol, so several statements can run at once and every value
//! arrives as text, formatted the way Postgres formats it. Rows print as tab-separated lines
//! under a header line, NULL prints as `NULL`, and statements that return no rows print `OK` on
//! standard error. Development only: the server image doesn't include it.

use std::io::Read;

use anyhow::{Context, Result};
use sqlx::postgres::PgPoolOptions;
use sqlx::{Column, Row};

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let url = std::env::var("DATABASE_URL")
        .context("set DATABASE_URL, e.g. postgres://beacon:beacon@localhost:5432/beacon")?;
    let args: Vec<String> = std::env::args().skip(1).collect();
    let sql = if args.is_empty() {
        let mut sql = String::new();
        std::io::stdin()
            .read_to_string(&mut sql)
            .context("couldn't read SQL from standard input")?;
        sql
    } else {
        args.join(" ")
    };

    let pool = PgPoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await
        .context("couldn't connect to DATABASE_URL")?;
    // Running the developer's own SQL is this tool's whole purpose: there's no untrusted input
    // to inject, so the dynamic string is asserted safe on purpose.
    let rows = sqlx::raw_sql(sqlx::AssertSqlSafe(sql))
        .fetch_all(&pool)
        .await?;

    let mut header: Option<Vec<String>> = None;
    for row in &rows {
        let names: Vec<String> = row.columns().iter().map(|c| c.name().to_owned()).collect();
        if header.as_ref() != Some(&names) {
            println!("{}", names.join("\t"));
            header = Some(names);
        }
        // Simple-protocol values are always text, so reading them as strings unchecked is safe
        // for every column type.
        let values: Vec<String> = (0..row.len())
            .map(|i| match row.try_get_unchecked::<Option<String>, _>(i) {
                Ok(Some(value)) => value,
                Ok(None) => "NULL".to_owned(),
                Err(error) => format!("<{error}>"),
            })
            .collect();
        println!("{}", values.join("\t"));
    }
    if rows.is_empty() {
        eprintln!("OK");
    }
    Ok(())
}
