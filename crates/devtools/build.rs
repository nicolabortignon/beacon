//! - Rebuilds when a server migration changes: the load tool's database tests embed them.
//! - Sets `cfg(db_tests)` when `DATABASE_URL` is set, as the server's build script does: tests
//!   that need Postgres run under `#[sqlx::test]` and are reported as ignored without it.

fn main() {
    println!("cargo::rerun-if-changed=../server/migrations");
    println!("cargo::rustc-check-cfg=cfg(db_tests)");
    println!("cargo::rerun-if-env-changed=DATABASE_URL");
    if std::env::var("DATABASE_URL").is_ok_and(|value| !value.trim().is_empty()) {
        println!("cargo::rustc-cfg=db_tests");
    }
}
