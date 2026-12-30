//! - Rebuilds the crate when a migration is added or edited, so `sqlx::migrate!()` embeds it:
//!   the macro can't tell cargo which files it read.
//! - Sets `cfg(db_tests)` when `DATABASE_URL` is set. Tests that need Postgres run under
//!   `#[sqlx::test]`, which reads that variable, and are reported as ignored without it.

fn main() {
    println!("cargo::rerun-if-changed=migrations");

    println!("cargo::rustc-check-cfg=cfg(db_tests)");
    println!("cargo::rerun-if-env-changed=DATABASE_URL");
    println!("cargo::rerun-if-env-changed=BEACON_TEST_DATABASE_URL");
    let is_set = |name| std::env::var(name).is_ok_and(|value| !value.trim().is_empty());
    if is_set("DATABASE_URL") {
        println!("cargo::rustc-cfg=db_tests");
    } else if is_set("BEACON_TEST_DATABASE_URL") {
        println!(
            "cargo::warning=database tests read DATABASE_URL (sqlx's variable); \
             BEACON_TEST_DATABASE_URL is no longer used"
        );
    }
}
