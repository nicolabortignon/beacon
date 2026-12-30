//! Rebuilds the crate when a migration is added or edited, so `sqlx::migrate!()` embeds it:
//! the macro can't tell cargo which files it read.

fn main() {
    println!("cargo::rerun-if-changed=migrations");
}
