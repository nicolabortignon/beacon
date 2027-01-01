//! Writing a generated organisation in one transaction, in batches.

use sqlx::PgConnection;

use super::{Progress, Requester, SampleDataSize};

/// Adds a sample organisation of `size` people, audits it as `requester`'s and marks the status
/// ready, all in one transaction on `conn` (the run's connection).
pub(super) async fn add(
    _conn: &mut PgConnection,
    _progress: &mut Progress,
    _size: SampleDataSize,
    _requester: Requester,
) -> anyhow::Result<()> {
    anyhow::bail!("generating sample data isn't available yet")
}
