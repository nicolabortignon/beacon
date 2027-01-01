//! Indexing posts and comments written before search existed (migration 0011): their
//! `plain_text` is `null` until this fills it in. Every writer since stores it with the body, so
//! after the first run on an instance this finds nothing, with one index lookup per table.

use sqlx::PgPool;
use uuid::Uuid;

use super::highlight::stored_text;
use crate::content;

/// How many rows each batch indexes.
pub const BATCH: i64 = 500;

/// Rows of `$table` not indexed yet, after the ID `$1`, in ID order, at most `$2`.
macro_rules! unindexed {
    ($table:literal) => {
        concat!(
            "select id, body from ",
            $table,
            " where plain_text is null and id > coalesce($1, '00000000-0000-0000-0000-000000000000') \
             order by id limit $2"
        )
    };
}

/// Stores the reader's texts `$3` of the rows `$1` of `$table`, unless their body is no longer
/// `$2` or they've been indexed meanwhile (an edit stores its own).
macro_rules! index {
    ($table:literal) => {
        concat!(
            "update ",
            $table,
            " t set plain_text = i.plain_text \
             from unnest($1::uuid[], $2::text[], $3::text[]) as i (id, body, plain_text) \
             where t.id = i.id and t.body = i.body and t.plain_text is null"
        )
    };
}

/// One table to index.
struct Table {
    name: &'static str,
    unindexed: &'static str,
    index: &'static str,
}

const TABLES: [Table; 2] = [
    Table {
        name: "posts",
        unindexed: unindexed!("posts"),
        index: index!("posts"),
    },
    Table {
        name: "comments",
        unindexed: unindexed!("comments"),
        index: index!("comments"),
    },
];

/// Indexes every post and comment whose `plain_text` is `null`, [`BATCH`] at a time, parsing
/// their Markdown on a blocking thread, and returns how many it indexed. Each row is read once,
/// in ID order, so a row that can't be indexed never holds it up. The server runs it after every
/// start; running it again, or on several replicas at once, is harmless.
pub async fn backfill(db: PgPool) -> anyhow::Result<u64> {
    let mut indexed = 0;
    for table in &TABLES {
        let mut after: Option<Uuid> = None;
        loop {
            let rows: Vec<(Uuid, String)> = sqlx::query_as(table.unindexed)
                .bind(after)
                .bind(BATCH)
                .fetch_all(&db)
                .await?;
            let Some(last) = rows.last() else {
                break;
            };
            after = Some(last.0);
            let full = rows.len() as i64 == BATCH;
            let (ids, bodies, texts) = tokio::task::spawn_blocking(move || {
                let mut ids = Vec::with_capacity(rows.len());
                let mut bodies = Vec::with_capacity(rows.len());
                let mut texts = Vec::with_capacity(rows.len());
                for (id, body) in rows {
                    texts.push(stored_text(&content::extract(&body).plain_text));
                    ids.push(id);
                    bodies.push(body);
                }
                (ids, bodies, texts)
            })
            .await?;
            let done = sqlx::query(table.index)
                .bind(&ids)
                .bind(&bodies)
                .bind(&texts)
                .execute(&db)
                .await?;
            indexed += done.rows_affected();
            if !full {
                break;
            }
        }
        tracing::debug!(table = table.name, "search index is up to date");
    }
    Ok(indexed)
}

/// [`backfill`], logging what it did: for the server to run in the background after it starts.
pub(crate) async fn run(db: PgPool) {
    match backfill(db).await {
        Ok(0) => {}
        Ok(indexed) => tracing::info!(indexed, "indexed earlier posts and comments for search"),
        Err(error) => tracing::warn!(
            error = format!("{error:#}"),
            "couldn't index earlier posts and comments for search; they'll be tried again at the next start"
        ),
    }
}
