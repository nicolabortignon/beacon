//! Snapshots: what was reported, as it was when it was reported, whatever its author does next.
//! Reports in a case share the latest snapshot while the item hasn't been edited since; a report
//! about an item edited since takes a new one, up to [`MAX_SNAPSHOTS`] per case.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use sqlx::types::Json;
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::media::{Attachment, AttachmentKind};

/// Most snapshots a case keeps; reports after that share the latest.
pub const MAX_SNAPSHOTS: i64 = 20;

/// An attachment as it was reported: what it was, never the file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReportedAttachment {
    pub kind: AttachmentKind,
    /// The cleaned file name.
    pub name: String,
    /// The type the server sniffed.
    pub content_type: String,
    /// Bytes.
    pub size: i64,
    #[schema(required = true)]
    pub width: Option<i32>,
    #[schema(required = true)]
    pub height: Option<i32>,
    /// The image's description; empty when there is none.
    pub alt_text: String,
}

impl From<Attachment> for ReportedAttachment {
    fn from(attachment: Attachment) -> Self {
        Self {
            kind: attachment.kind,
            name: attachment.name,
            content_type: attachment.content_type,
            size: attachment.size,
            width: attachment.width,
            height: attachment.height,
            alt_text: attachment.alt_text,
        }
    }
}

/// What was reported, as it was when it was reported.
#[allow(dead_code)] // Until the queue shows cases (the next tasks).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ContentSnapshot {
    pub id: Uuid,
    #[serde(with = "time::serde::rfc3339")]
    pub taken_at: OffsetDateTime,
    /// Beacon Markdown source, as it was. Parse it with `parseBeaconMarkdown`; never render it
    /// as HTML.
    pub body: String,
    /// Its attachments then, in display order: what they were, never the files.
    pub attachments: Vec<ReportedAttachment>,
    /// A poll's options, in order; `null` when it had no poll.
    #[schema(required = true)]
    pub poll_options: Option<Vec<String>>,
    /// When the content was written.
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    /// When the content had last been edited, or `null`.
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub edited_at: Option<OffsetDateTime>,
}

/// The content of an item being reported, as it is now.
#[derive(Debug, Clone)]
pub(super) struct Content {
    pub body: String,
    pub attachments: Vec<ReportedAttachment>,
    pub poll_options: Option<Vec<String>>,
    pub created_at: OffsetDateTime,
    pub edited_at: Option<OffsetDateTime>,
}

/// The snapshot a new report in `case` refers to: the case's latest, while `content` hasn't been
/// edited since it was taken (or the case has [`MAX_SNAPSHOTS`] already), otherwise a new one.
/// Call it holding the item, so the content can't change meanwhile.
pub(super) async fn for_report(
    conn: &mut PgConnection,
    case: Uuid,
    content: &Content,
) -> Result<Uuid, sqlx::Error> {
    let latest: Option<(Uuid, Option<OffsetDateTime>, i64)> = sqlx::query_as(
        "select id, content_edited_at, count(*) over () from content_snapshots \
         where case_id = $1 order by taken_at desc, id desc limit 1",
    )
    .bind(case)
    .fetch_optional(&mut *conn)
    .await?;
    if let Some((id, edited_at, count)) = latest
        && (edited_at == content.edited_at || count >= MAX_SNAPSHOTS)
    {
        return Ok(id);
    }
    sqlx::query_scalar(
        "insert into content_snapshots \
             (case_id, body, attachments, poll_options, content_created_at, content_edited_at) \
         values ($1, $2, $3, $4, $5, $6) returning id",
    )
    .bind(case)
    .bind(&content.body)
    .bind(Json(&content.attachments))
    .bind(content.poll_options.as_ref().map(Json))
    .bind(content.created_at)
    .bind(content.edited_at)
    .fetch_one(conn)
    .await
}

#[allow(dead_code)] // Until the queue shows cases (the next tasks).
#[derive(sqlx::FromRow)]
struct SnapshotRow {
    case_id: Uuid,
    id: Uuid,
    taken_at: OffsetDateTime,
    body: String,
    attachments: Json<Vec<ReportedAttachment>>,
    poll_options: Option<Json<Vec<String>>>,
    content_created_at: OffsetDateTime,
    content_edited_at: Option<OffsetDateTime>,
}

/// The snapshots of `cases`, oldest first, by case.
#[allow(dead_code)] // Until the queue shows cases (the next tasks).
pub(super) async fn of_cases(
    conn: &mut PgConnection,
    cases: &[Uuid],
) -> Result<HashMap<Uuid, Vec<ContentSnapshot>>, sqlx::Error> {
    let rows: Vec<SnapshotRow> = sqlx::query_as(
        "select case_id, id, taken_at, body, attachments, poll_options, content_created_at, \
                content_edited_at \
         from content_snapshots where case_id = any($1) order by case_id, taken_at, id",
    )
    .bind(cases)
    .fetch_all(conn)
    .await?;
    let mut snapshots: HashMap<Uuid, Vec<ContentSnapshot>> = HashMap::new();
    for row in rows {
        snapshots
            .entry(row.case_id)
            .or_default()
            .push(ContentSnapshot {
                id: row.id,
                taken_at: row.taken_at,
                body: row.body,
                attachments: row.attachments.0,
                poll_options: row.poll_options.map(|options| options.0),
                created_at: row.content_created_at,
                edited_at: row.content_edited_at,
            });
    }
    Ok(snapshots)
}
