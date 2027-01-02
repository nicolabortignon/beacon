//! Company announcements (Altair): posts in the company group that their authors, the
//! organisation's owners and admins, published as announcements. A live announcement stays
//! pinned for everyone who can read it until they acknowledge it (or dismiss it, when it doesn't
//! ask for acknowledgement); its author and the organisation's owners and admins see who has and
//! who hasn't. Ending one unpins it for everyone; un-publishing takes it back. The post stays
//! either way. See `docs/plans/2027-01-01-altair-announcements.md`, and
//! `packages/core/src/announcements.ts` for the types' TypeScript side.
//!
//! Everything about an announcement follows its post: whoever can't read the post, or finds it
//! deleted, gets `404 not_found` ([`policy::read_engagement`]).
//!
//! **The audience** is worked out when asked, never stored: the active members of the post's
//! group (the company group, so everyone who can sign in) who joined it before the announcement
//! ended (while it's live: before now), except its author and sample data's made-up people.
//! People deactivated since leave it, and their acknowledgements leave the counts and lists,
//! though the rows stay.

use std::collections::HashMap;
use std::net::IpAddr;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{PgConnection, PgExecutor};
use time::OffsetDateTime;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::AppState;
use crate::audit::{self, Action};
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::content::{self, BlockKind};
use crate::engagement;
use crate::groups::{GroupPosting, GroupPrivacy, GroupRef, GroupRole};
use crate::http::{ApiError, ApiJson, ApiQuery, Problem};
use crate::page::{self, Cursor};
use crate::policy::{self, Actor, GroupFacts, sql_can_read_posts};
use crate::realtime::{self, AnnouncementEndReason, Change, Scope};
use crate::users::{User, UserSummary};
use crate::validate;

/// Longest title, in characters.
pub const MAX_TITLE: usize = 120;
/// Longest excerpt, in characters, the ellipsis included.
pub const MAX_EXCERPT: usize = 280;

/// The advisory lock that makes publishing happen one at a time, for the limit on live
/// announcements: the two-key form, which can't collide with the one-key locks used elsewhere.
const PUBLISH_LOCK_CLASS: i32 = 0x414E_4E43; // "ANNC"
const PUBLISH_LOCK_KEY: i32 = 1;

// What the API shows.

/// How an announcement is doing: for its author and the organisation's owners and admins.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AnnouncementReport {
    /// Who it's pinned for (or was, when it ended): the active members of its group who joined
    /// before it ended, except its author and sample data's made-up people.
    pub audience: i64,
    /// Members of the audience who acknowledged it, or dismissed it when it doesn't require
    /// acknowledgement.
    pub acknowledged: i64,
}

/// What the caller may do with an announcement.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AnnouncementViewer {
    /// When the caller acknowledged it (or dismissed it), or `null`.
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub acknowledged_at: Option<OffsetDateTime>,
    /// It's live and the caller didn't publish it. Repeating an acknowledgement is fine, so
    /// clients offer it while `acknowledgedAt` is `null`: "Acknowledge", or "Dismiss" when it
    /// doesn't require acknowledgement.
    pub can_acknowledge: bool,
    /// It's live and the caller is an organisation owner or admin.
    pub can_end: bool,
    /// The caller is an organisation owner or admin.
    pub can_unpublish: bool,
    /// The caller published it, or is an organisation owner or admin: `report` is filled in.
    pub can_see_report: bool,
}

/// A company announcement: a post in the company group, published by its author.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Announcement {
    pub id: Uuid,
    /// The post it announces, which holds the full text (`/posts/{postId}`).
    pub post_id: Uuid,
    /// The post's group: the company group.
    pub group: GroupRef,
    /// The post's author, who published it.
    pub author: UserSummary,
    #[schema(example = "The office is closed on Friday")]
    pub title: String,
    /// The start of the post as plain text on one line, at most 280 characters and cut at a word
    /// with "…". Markdown is left out, whitespace collapsed, and lines that don't end in
    /// punctuation are separated by " · ". A first heading that repeats the title is left out.
    /// Empty when the post has no other text, as when it has only attachments.
    pub excerpt: String,
    /// Whether people acknowledge it (`true`) or dismiss it (`false`). Both are
    /// `POST /announcements/{id}/acknowledge`.
    pub requires_acknowledgement: bool,
    #[serde(with = "time::serde::rfc3339")]
    pub published_at: OffsetDateTime,
    /// When it was ended, unpinning it for everyone; `null` while it's live.
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub ended_at: Option<OffsetDateTime>,
    /// For its author and the organisation's owners and admins (`viewer.canSeeReport`); `null`
    /// for everyone else, and in the pending list.
    #[schema(required = true)]
    pub report: Option<AnnouncementReport>,
    pub viewer: AnnouncementViewer,
}

/// A post to publish as an announcement.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PublishAnnouncementRequest {
    /// One of the caller's undeleted posts in the company group.
    pub post_id: Uuid,
    /// One line of 1 to 120 characters after trimming.
    #[schema(example = "The office is closed on Friday")]
    pub title: String,
    /// `true` (the default): people acknowledge it. `false`: they dismiss it.
    #[serde(default, deserialize_with = "crate::groups::not_null")]
    #[schema(nullable = false)]
    pub requires_acknowledgement: Option<bool>,
}

/// The caller's pending announcements.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PendingAnnouncements {
    /// Live announcements the caller can read, didn't publish and hasn't acknowledged, newest
    /// published first. At most 3, since that many can be live. Their `report` is always
    /// `null`, since banners don't show it: `GET /announcements/{id}` has it.
    pub items: Vec<Announcement>,
    /// Whether the caller may publish announcements (organisation owners and admins), so clients
    /// know whether to offer it on the caller's own posts in the company group.
    pub viewer_can_publish: bool,
}

/// A page of announcements.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AnnouncementPage {
    /// Live and ended announcements the caller can read, newest published first.
    pub items: Vec<Announcement>,
    /// Pass as `cursor` for the next page; `null` on the last page.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
    /// As in `PendingAnnouncements`.
    pub viewer_can_publish: bool,
}

/// Which side of an announcement's audience to list.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum AcknowledgementStatus {
    /// Who has acknowledged it (or dismissed it), newest first.
    Acknowledged,
    /// Who hasn't yet, by name.
    Pending,
}

/// Someone in an announcement's audience.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AcknowledgementEntry {
    pub user: UserSummary,
    /// When they acknowledged it (or dismissed it); `null` in the pending list.
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub acknowledged_at: Option<OffsetDateTime>,
}

/// A page of who has acknowledged an announcement, or who hasn't.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AcknowledgementsPage {
    pub items: Vec<AcknowledgementEntry>,
    /// Pass as `cursor` for the next page; `null` on the last page.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
    /// Everyone on this side of the audience.
    pub total: i64,
}

/// Announcement list query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct AnnouncementListQuery {
    /// The `nextCursor` of the previous page.
    pub cursor: Option<String>,
    /// Page size, 1 to 50 (default 20).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 50)]
    pub limit: Option<String>,
}

/// Acknowledgement list query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct AcknowledgementsQuery {
    /// `acknowledged`: who has, newest first. `pending`: who hasn't, by name. Read after the
    /// permission checks, so people who may not see the lists learn nothing from a bad value.
    #[param(value_type = AcknowledgementStatus, required = true)]
    pub status: Option<String>,
    /// The `nextCursor` of the previous page of the same list.
    pub cursor: Option<String>,
    /// Page size, 1 to 50 (default 20).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 50)]
    pub limit: Option<String>,
}

// Cursors. Each list has its own field names, so a cursor from one doesn't fit another.

/// Where a page of announcements ends: the last one's publication time and ID.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct AnnouncementCursor {
    #[serde(rename = "p", with = "page::moment")]
    published_at: OffsetDateTime,
    #[serde(rename = "a")]
    id: Uuid,
}

impl Cursor for AnnouncementCursor {}

/// Where a page of who has acknowledged ends: the last one's time and ID.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct AcknowledgedCursor {
    #[serde(rename = "k", with = "page::moment")]
    acknowledged_at: OffsetDateTime,
    #[serde(rename = "u")]
    user: Uuid,
}

impl Cursor for AcknowledgedCursor {}

/// Where a page of who hasn't acknowledged ends: the last one's sort name and ID.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct PendingCursor {
    #[serde(rename = "n")]
    name: String,
    #[serde(rename = "i")]
    user: Uuid,
}

impl Cursor for PendingCursor {}

// Realtime.

/// Why an announcement stopped being pinned.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum EndReason {
    /// An owner or admin ended it.
    Ended,
    /// An owner or admin un-published it.
    Unpublished,
    /// Its post was deleted.
    PostDeleted,
}

impl EndReason {
    /// As the `announcement.ended` event and audit entry name it.
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Ended => "ended",
            Self::Unpublished => "unpublished",
            Self::PostDeleted => "post_deleted",
        }
    }
}

/// Something that happened to an announcement, for the realtime stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Event {
    /// `announcement.published {announcementId}`, to the audience: refetch the pending list.
    Published { announcement: Uuid },
    /// `announcement.ended {announcementId, reason}`, to the audience: drop it.
    Ended {
        announcement: Uuid,
        reason: EndReason,
    },
    /// `announcement.acknowledged {announcementId}`, to `user`'s other devices: drop it there.
    Acknowledged { announcement: Uuid, user: Uuid },
}

impl EndReason {
    fn for_realtime(self) -> AnnouncementEndReason {
        match self {
            Self::Ended => AnnouncementEndReason::Ended,
            Self::Unpublished => AnnouncementEndReason::Unpublished,
            Self::PostDeleted => AnnouncementEndReason::PostDeleted,
        }
    }
}

/// The realtime hook: adds `event` to the realtime stream's outbox, inside the transaction that
/// made it happen, so it's sent exactly when the change commits. Published and ended go to
/// whoever can read the announcement's post (its group's readers, decided on delivery);
/// acknowledged to the person's own sockets. Call [`crate::realtime::Realtime::wake`] once
/// committed.
async fn emit(conn: &mut PgConnection, event: Event) -> Result<(), sqlx::Error> {
    let change = match event {
        Event::Acknowledged { announcement, user } => {
            let acknowledged = Change::AnnouncementAcknowledged {
                announcement_id: announcement,
            };
            return realtime::emit(conn, [(Scope::Person(user), acknowledged)]).await;
        }
        Event::Published { announcement } => (announcement, None),
        Event::Ended {
            announcement,
            reason,
        } => (announcement, Some(reason)),
    };
    let (announcement, ended) = change;
    let (post_id, group_id): (Uuid, Uuid) = sqlx::query_as(
        "select a.post_id, p.group_id from announcements a join posts p on p.id = a.post_id \
         where a.id = $1",
    )
    .bind(announcement)
    .fetch_one(&mut *conn)
    .await?;
    let change = match ended {
        None => Change::AnnouncementPublished {
            announcement_id: announcement,
            post_id,
        },
        Some(reason) => Change::AnnouncementEnded {
            announcement_id: announcement,
            post_id,
            reason: reason.for_realtime(),
        },
    };
    realtime::emit(conn, [(Scope::Group(group_id), change)]).await
}

// Loading.

/// An announcement as stored, with its post, its group, and the caller's membership and
/// acknowledgement.
#[derive(Debug, sqlx::FromRow)]
struct AnnouncementRow {
    id: Uuid,
    post_id: Uuid,
    title: String,
    requires_acknowledgement: bool,
    published_at: OffsetDateTime,
    ended_at: Option<OffsetDateTime>,
    body: String,
    author_id: Uuid,
    author_display_name: String,
    author_job_title: Option<String>,
    author_department: Option<String>,
    group_id: Uuid,
    group_name: String,
    #[sqlx(try_from = "String")]
    group_privacy: GroupPrivacy,
    #[sqlx(try_from = "String")]
    group_posting: GroupPosting,
    group_is_company: bool,
    group_archived: bool,
    group_deleted: bool,
    viewer_role: Option<String>,
    acknowledged_at: Option<OffsetDateTime>,
}

/// Selects [`AnnouncementRow`]s for the caller `$1`: announcements that aren't un-published, on
/// undeleted posts, followed by more conditions (`and …`), as a literal for `concat!`. `a` is the
/// announcement, `p` its post, `g` the post's group and `vm` the caller's membership of it (null
/// when they aren't a member).
macro_rules! select_announcements {
    () => {
        "select a.id, a.post_id, a.title, a.requires_acknowledgement, a.published_at, \
                a.ended_at, p.body, p.author_id, au.display_name as author_display_name, \
                au.job_title as author_job_title, au.department as author_department, \
                g.id as group_id, g.name as group_name, g.privacy as group_privacy, \
                g.posting as group_posting, g.is_company as group_is_company, \
                g.archived_at is not null as group_archived, \
                g.deleted_at is not null as group_deleted, vm.role as viewer_role, \
                k.acknowledged_at \
         from announcements a join posts p on p.id = a.post_id \
         join groups g on g.id = p.group_id join users au on au.id = p.author_id \
         left join group_members vm on vm.group_id = g.id and vm.user_id = $1 \
         left join announcement_acknowledgements k \
             on k.announcement_id = a.id and k.user_id = $1 \
         where a.unpublished_at is null and p.deleted_at is null "
    };
}

/// The audience of announcement `a`, whose post is `p`, as conditions on a membership `gm` of
/// any group and its person `u`, as a literal for `concat!` (see the module's documentation).
/// Sample data's made-up people are left out: they can't sign in, so they never acknowledge.
macro_rules! in_audience {
    () => {
        "gm.group_id = p.group_id and u.status = 'active' and not u.is_sample \
         and gm.user_id <> p.author_id and gm.joined_at <= coalesce(a.ended_at, now())"
    };
}

impl AnnouncementRow {
    fn facts(&self) -> GroupFacts {
        GroupFacts {
            privacy: self.group_privacy,
            posting: self.group_posting,
            is_company: self.group_is_company,
            archived: self.group_archived,
            deleted: self.group_deleted,
        }
    }

    fn actor(&self, viewer: &User) -> Result<Actor, ApiError> {
        Ok(Actor {
            org_role: viewer.org_role,
            group_role: GroupRole::parse(self.viewer_role.clone())?,
        })
    }

    fn by(&self, viewer: &User) -> bool {
        self.author_id == viewer.id
    }

    fn live(&self) -> bool {
        self.ended_at.is_none()
    }

    /// Refuses unless `viewer` may read it: `not_found` otherwise.
    fn readable_by(&self, viewer: &User) -> Result<(), ApiError> {
        Ok(policy::read_engagement(
            &self.facts(),
            &self.actor(viewer)?,
        )?)
    }

    fn can_see_report(&self, viewer: &User) -> Result<bool, ApiError> {
        Ok(
            policy::see_announcement_report(&self.facts(), &self.actor(viewer)?, self.by(viewer))
                .is_ok(),
        )
    }

    fn into_announcement(
        self,
        viewer: &User,
        excerpt: String,
        report: Option<AnnouncementReport>,
    ) -> Result<Announcement, ApiError> {
        let facts = self.facts();
        let actor = self.actor(viewer)?;
        let is_author = self.by(viewer);
        let manage = policy::manage_announcement(&facts, &actor).is_ok();
        let can_see_report = policy::see_announcement_report(&facts, &actor, is_author).is_ok();
        Ok(Announcement {
            viewer: AnnouncementViewer {
                acknowledged_at: self.acknowledged_at,
                can_acknowledge: policy::acknowledge_announcement(
                    &facts,
                    &actor,
                    is_author,
                    self.live(),
                )
                .is_ok(),
                can_end: manage && self.live(),
                can_unpublish: manage,
                can_see_report,
            },
            id: self.id,
            post_id: self.post_id,
            group: GroupRef {
                id: self.group_id,
                name: self.group_name,
                privacy: self.group_privacy,
            },
            author: UserSummary {
                id: self.author_id,
                display_name: self.author_display_name,
                job_title: self.author_job_title,
                department: self.author_department,
            },
            title: self.title,
            excerpt,
            requires_acknowledgement: self.requires_acknowledgement,
            published_at: self.published_at,
            ended_at: self.ended_at,
            report: report.filter(|_| can_see_report),
        })
    }
}

/// What joins two lines of an excerpt when the first doesn't end in a [`PAUSES`] character.
const SEPARATOR: &str = " · ";

/// Punctuation that ends a line of an excerpt with a pause already, so a plain space is enough
/// before the next: sentence punctuation, the ellipsis and the comma, in their ASCII,
/// full-width, ideographic, Arabic and Devanagari forms.
const PAUSES: &[char] = &[
    '.', '!', '?', ':', ';', ',', '…', '。', '｡', '．', '！', '？', '：', '；', '，', '、', '؟',
    '،', '؛', '۔', '।', '॥',
];

/// Closing quotes and brackets, which may follow the punctuation that ends a line: `"Yes."`,
/// `(See below.)`.
const CLOSERS: &[char] = &[
    '"', '\'', ')', ']', '}', '”', '’', '»', '›', '）', '］', '｝', '」', '』', '〉', '》', '】',
];

/// The start of a post body as plain text on one line, for an announcement titled `title`.
///
/// - Markdown is left out and mentions read `@Name`, as in [`content::Extracted::plain_text`].
/// - Each line a reader sees (a heading, paragraph, list item or code block, or a line of one
///   after a line break, which Beacon Markdown shows) has its whitespace collapsed to single
///   spaces. Lines are joined with " · " so they don't run together, or with a plain space after
///   a line that ends in [`PAUSES`] punctuation, closing quotes and brackets aside. That includes
///   the comma: "Dear all," reads on into the next line, and ", ·" would look cluttered.
/// - A first block that is a heading repeating the title (ignoring case and whitespace) is left
///   out: the banner shows the title right above. Later headings stay.
/// - It's cut at a word to at most [`MAX_EXCERPT`] characters, "…" included, never right after a
///   separator.
pub(crate) fn excerpt(body: &str, title: &str) -> String {
    let extracted = content::extract(body);
    let mut blocks = extracted
        .blocks
        .iter()
        .filter(|block| block.text.chars().any(|c| !c.is_whitespace()))
        .peekable();
    blocks.next_if(|block| block.kind == BlockKind::Heading && same_words(&block.text, title));
    let mut text = String::new();
    let mut length = 0;
    for line in blocks.flat_map(|block| block.text.split('\n')) {
        let mut words = line.split_whitespace().peekable();
        if words.peek().is_none() {
            continue;
        }
        if !text.is_empty() {
            let join = if text.trim_end_matches(CLOSERS).ends_with(PAUSES) {
                " "
            } else {
                SEPARATOR
            };
            text.push_str(join);
            length += join.chars().count();
        }
        for (index, word) in words.enumerate() {
            if index > 0 {
                text.push(' ');
                length += 1;
            }
            text.push_str(word);
            length += word.chars().count();
        }
        // Enough to cut: the rest of a long body needn't be read.
        if length > MAX_EXCERPT {
            break;
        }
    }
    if length <= MAX_EXCERPT {
        return text;
    }
    // Room for the ellipsis, then back to the end of the last whole word, if there is one.
    let cut: String = text.chars().take(MAX_EXCERPT - 1).collect();
    let next = text.chars().nth(MAX_EXCERPT - 1);
    let kept = if next == Some(' ') {
        cut.as_str()
    } else {
        match cut.rfind(' ') {
            Some(end) if end > 0 => &cut[..end],
            _ => cut.as_str(),
        }
    };
    let kept = kept.trim_end();
    let kept = kept.strip_suffix(SEPARATOR.trim_end()).unwrap_or(kept);
    format!("{}…", kept.trim_end())
}

/// Whether `a` and `b` have the same words, ignoring case.
fn same_words(a: &str, b: &str) -> bool {
    a.split_whitespace()
        .map(str::to_lowercase)
        .eq(b.split_whitespace().map(str::to_lowercase))
}

/// The reports of `announcements`, in one query: one pass over each one's audience, joined to
/// its acknowledgements. Works on un-published announcements too, for the audit entry that
/// un-publishing writes.
async fn reports<'e>(
    db: impl PgExecutor<'e>,
    announcements: &[Uuid],
) -> Result<HashMap<Uuid, AnnouncementReport>, sqlx::Error> {
    if announcements.is_empty() {
        return Ok(HashMap::new());
    }
    let rows: Vec<(Uuid, i64, i64)> = sqlx::query_as(concat!(
        "select a.id, count(*), count(k.user_id) \
         from announcements a join posts p on p.id = a.post_id \
         join group_members gm on gm.group_id = p.group_id \
         join users u on u.id = gm.user_id \
         left join announcement_acknowledgements k \
             on k.announcement_id = a.id and k.user_id = gm.user_id \
         where a.id = any($1) and ",
        in_audience!(),
        " group by a.id"
    ))
    .bind(announcements)
    .fetch_all(db)
    .await?;
    let mut counted: HashMap<Uuid, AnnouncementReport> = rows
        .into_iter()
        .map(|(id, audience, acknowledged)| {
            (
                id,
                AnnouncementReport {
                    audience,
                    acknowledged,
                },
            )
        })
        .collect();
    // An announcement with nobody in its audience has no row.
    Ok(announcements
        .iter()
        .map(|id| {
            let report = counted.remove(id).unwrap_or(AnnouncementReport {
                audience: 0,
                acknowledged: 0,
            });
            (*id, report)
        })
        .collect())
}

/// Whether announcements carry their reports.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Reports {
    /// For whoever may see them.
    Include,
    /// `report: null` for everyone: the pending list, which the banners poll and which never
    /// shows reports.
    Skip,
}

/// Turns rows into announcements as `viewer` sees them: excerpts on a blocking thread (parsing
/// up to 20,000 characters of Markdown each is CPU work), and, unless skipped, the reports
/// `viewer` may see in one query.
async fn into_announcements(
    conn: &mut PgConnection,
    rows: Vec<AnnouncementRow>,
    viewer: &User,
    include: Reports,
) -> Result<Vec<Announcement>, ApiError> {
    let mut with_report = Vec::new();
    if include == Reports::Include {
        for row in &rows {
            if row.can_see_report(viewer)? {
                with_report.push(row.id);
            }
        }
    }
    let mut reports = reports(&mut *conn, &with_report).await?;
    let (rows, excerpts) = tokio::task::spawn_blocking(move || {
        let excerpts: Vec<String> = rows
            .iter()
            .map(|row| excerpt(&row.body, &row.title))
            .collect();
        (rows, excerpts)
    })
    .await
    .map_err(|error| ApiError::Internal(anyhow::Error::new(error)))?;
    rows.into_iter()
        .zip(excerpts)
        .map(|(row, excerpt)| {
            let report = reports.remove(&row.id);
            row.into_announcement(viewer, excerpt, report)
        })
        .collect()
}

async fn into_announcement(
    conn: &mut PgConnection,
    row: AnnouncementRow,
    viewer: &User,
) -> Result<Announcement, ApiError> {
    let mut announcements = into_announcements(conn, vec![row], viewer, Reports::Include).await?;
    Ok(announcements.pop().expect("one row makes one announcement"))
}

/// The announcement `id` (not un-published, on an undeleted post), as `viewer` finds it.
async fn load<'e>(
    db: impl PgExecutor<'e>,
    id: Uuid,
    viewer: &User,
) -> Result<Option<AnnouncementRow>, sqlx::Error> {
    sqlx::query_as(concat!(select_announcements!(), "and a.id = $2"))
        .bind(viewer.id)
        .bind(id)
        .fetch_optional(db)
        .await
}

/// The announcement at path `id` if the caller can read it; otherwise `not_found`.
async fn readable<'e>(
    db: impl PgExecutor<'e>,
    id: &str,
    viewer: &User,
) -> Result<AnnouncementRow, ApiError> {
    let id: Uuid = id.parse().map_err(|_| ApiError::NotFound)?;
    let row = load(db, id, viewer).await?.ok_or(ApiError::NotFound)?;
    row.readable_by(viewer)?;
    Ok(row)
}

/// How many announcements are live, across the organisation.
async fn live_count<'e>(db: impl PgExecutor<'e>) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(
        "select count(*) from announcements a join posts p on p.id = a.post_id \
         where a.ended_at is null and a.unpublished_at is null and p.deleted_at is null",
    )
    .fetch_one(db)
    .await
}

/// Whether `post` is an announcement already (live or ended).
async fn announced<'e>(db: impl PgExecutor<'e>, post: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "select exists (select 1 from announcements where post_id = $1 and unpublished_at is null)",
    )
    .bind(post)
    .fetch_one(db)
    .await
}

/// Refuses to publish `post` while it's an announcement already, or while as many as can be are
/// live.
async fn check_room(conn: &mut PgConnection, post: Uuid) -> Result<(), ApiError> {
    if announced(&mut *conn, post).await? {
        return Err(ApiError::AnnouncementExists);
    }
    Ok(policy::announcement_limit(live_count(&mut *conn).await?)?)
}

/// Ends the live announcement of `post`, if it has one, because `by` is deleting the post: in
/// the deletion's transaction, after the post's lock (announcements are always locked after their
/// posts), and audited as `announcement.ended` with the reason `post_deleted`, so an announcement
/// never leaves everyone's feed off the record, even when its author can no longer end it.
/// Ended and un-published announcements simply go with their post.
pub(crate) async fn end_with_post(
    conn: &mut PgConnection,
    post: Uuid,
    by: Uuid,
    ip: Option<IpAddr>,
) -> Result<(), ApiError> {
    // Waits for acknowledgements on their way (see `acknowledge`), so the entry counts them.
    let ended: Option<Uuid> = sqlx::query_scalar(
        "update announcements set ended_at = now(), ended_by = $2 \
         where post_id = $1 and ended_at is null and unpublished_at is null returning id",
    )
    .bind(post)
    .bind(by)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(id) = ended else {
        return Ok(());
    };
    let report = reports(&mut *conn, &[id])
        .await?
        .remove(&id)
        .ok_or_else(|| anyhow::anyhow!("an ended announcement has no report"))?;
    audit::record(
        &mut *conn,
        audit::Entry {
            actor: Some(by),
            action: Action::AnnouncementEnded,
            target_id: Some(id),
            details: json!({
                "postId": post,
                "reason": EndReason::PostDeleted.as_str(),
                "audience": report.audience,
                "acknowledged": report.acknowledged,
            }),
            ip,
        },
    )
    .await?;
    emit(
        conn,
        Event::Ended {
            announcement: id,
            reason: EndReason::PostDeleted,
        },
    )
    .await?;
    Ok(())
}

// Handlers.

/// Publish an announcement
///
/// Makes one of the caller's posts in the company group an announcement, pinned for everyone
/// else until they acknowledge it (or dismiss it, with `requiresAcknowledgement: false`). For
/// organisation owners and admins. A post is one announcement at a time
/// (`announcement_exists`), and at most 3 are live at once (`announcement_limit`). Audited.
/// 10 an hour per person.
#[utoipa::path(
    post,
    path = "/v1/announcements",
    tag = "announcements",
    operation_id = "publishAnnouncement",
    security(("session" = []), ("bearer" = [])),
    request_body = PublishAnnouncementRequest,
    responses(
        (status = 201, description = "Published.", body = Announcement),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin, not the post's author, or not a post in the company group.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such post the caller can read.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`announcement_exists` or `announcement_limit`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: the title, or the request.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn publish(
    State(state): State<AppState>,
    auth: AuthSession,
    ApiJson(request): ApiJson<PublishAnnouncementRequest>,
) -> Result<(StatusCode, Json<Announcement>), ApiError> {
    let may_publish = |post: &engagement::PostTarget| -> Result<(), ApiError> {
        Ok(policy::publish_announcement(
            &post.facts,
            &post.actor,
            post.by(&auth.user),
        )?)
    };
    // Everything is decided before the lock, in the usual order (who may publish, the state,
    // the request, the rate limit), and again under it.
    let post = engagement::load_post(&auth.db, request.post_id, &auth.user)
        .await?
        .ok_or(ApiError::NotFound)?;
    may_publish(&post)?;
    check_room(&mut *auth.db.acquire().await?, post.id).await?;
    let title = validate::required_line(&request.title, MAX_TITLE)
        .map_err(|message| ApiError::invalid("title", message))?;
    state
        .rate_limiter()
        .check(&[(Limit::Announce, rate_limit::user_key(auth.user.id))])?;

    let mut tx = auth.db.begin().await?;
    sqlx::query("select pg_advisory_xact_lock($1, $2)")
        .bind(PUBLISH_LOCK_CLASS)
        .bind(PUBLISH_LOCK_KEY)
        .execute(&mut *tx)
        .await?;
    // The post can't be deleted while it's being published.
    sqlx::query("select 1 from posts where id = $1 for no key update")
        .bind(post.id)
        .execute(&mut *tx)
        .await?;
    let post = engagement::load_post(&mut *tx, post.id, &auth.user)
        .await?
        .ok_or(ApiError::NotFound)?;
    may_publish(&post)?;
    check_room(&mut tx, post.id).await?;
    let requires_acknowledgement = request.requires_acknowledgement.unwrap_or(true);
    let id = Uuid::now_v7();
    sqlx::query(
        "insert into announcements (id, post_id, title, requires_acknowledgement) \
         values ($1, $2, $3, $4)",
    )
    .bind(id)
    .bind(post.id)
    .bind(&title)
    .bind(requires_acknowledgement)
    .execute(&mut *tx)
    .await?;
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(auth.user.id),
            action: Action::AnnouncementPublished,
            target_id: Some(id),
            details: json!({
                "postId": post.id,
                "title": title,
                "requiresAcknowledgement": requires_acknowledgement,
            }),
            ip: auth.meta.ip,
        },
    )
    .await?;
    emit(&mut tx, Event::Published { announcement: id }).await?;
    let row = load(&mut *tx, id, &auth.user)
        .await?
        .ok_or_else(|| anyhow::anyhow!("a new announcement vanished"))?;
    let announcement = into_announcement(&mut tx, row, &auth.user).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok((StatusCode::CREATED, Json(announcement)))
}

/// Announcements
///
/// Live and ended announcements the caller can read, newest published first, paginated with
/// `cursor` and `limit`.
#[utoipa::path(
    get,
    path = "/v1/announcements",
    tag = "announcements",
    operation_id = "listAnnouncements",
    security(("session" = []), ("bearer" = [])),
    params(AnnouncementListQuery),
    responses(
        (status = 200, description = "A page of announcements.", body = AnnouncementPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `limit` or `cursor`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn list(
    auth: AuthSession,
    ApiQuery(query): ApiQuery<AnnouncementListQuery>,
) -> Result<Json<AnnouncementPage>, ApiError> {
    let limit = page::limit(query.limit.as_deref(), page::DEFAULT_LIMIT, page::MAX_LIMIT)?;
    let cursor = AnnouncementCursor::decode(query.cursor.as_deref())?;
    let rows: Vec<AnnouncementRow> = sqlx::query_as(concat!(
        select_announcements!(),
        "and ",
        sql_can_read_posts!(),
        " and (a.published_at, a.id) < (coalesce($2::timestamptz, 'infinity'), \
               coalesce($3::uuid, 'ffffffff-ffff-ffff-ffff-ffffffffffff')) \
         order by a.published_at desc, a.id desc limit $4"
    ))
    .bind(auth.user.id)
    .bind(cursor.as_ref().map(|cursor| cursor.published_at))
    .bind(cursor.as_ref().map(|cursor| cursor.id))
    .bind(limit + 1)
    .fetch_all(&auth.db)
    .await?;
    let (rows, next_cursor) =
        page::split(rows, limit, |last: &AnnouncementRow| AnnouncementCursor {
            published_at: last.published_at,
            id: last.id,
        });
    let mut conn = auth.db.acquire().await?;
    Ok(Json(AnnouncementPage {
        items: into_announcements(&mut conn, rows, &auth.user, Reports::Include).await?,
        next_cursor,
        viewer_can_publish: policy::can_publish_announcements(auth.user.org_role),
    }))
}

/// Pending announcements
///
/// The announcements pinned for the caller: live ones they can read, didn't publish and haven't
/// acknowledged (or dismissed), newest published first. Clients show them above the home feed.
#[utoipa::path(
    get,
    path = "/v1/announcements/pending",
    tag = "announcements",
    operation_id = "listPendingAnnouncements",
    security(("session" = []), ("bearer" = [])),
    responses(
        (status = 200, description = "The caller's pending announcements.", body = PendingAnnouncements),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn pending(auth: AuthSession) -> Result<Json<PendingAnnouncements>, ApiError> {
    let rows: Vec<AnnouncementRow> = sqlx::query_as(concat!(
        select_announcements!(),
        "and a.ended_at is null and p.author_id <> $1 and k.acknowledged_at is null and ",
        sql_can_read_posts!(),
        " order by a.published_at desc, a.id desc"
    ))
    .bind(auth.user.id)
    .fetch_all(&auth.db)
    .await?;
    let mut conn = auth.db.acquire().await?;
    Ok(Json(PendingAnnouncements {
        items: into_announcements(&mut conn, rows, &auth.user, Reports::Skip).await?,
        viewer_can_publish: policy::can_publish_announcements(auth.user.org_role),
    }))
}

/// An announcement
///
/// An announcement the caller can read, live or ended.
#[utoipa::path(
    get,
    path = "/v1/announcements/{id}",
    tag = "announcements",
    operation_id = "getAnnouncement",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The announcement's ID.")),
    responses(
        (status = 200, description = "The announcement.", body = Announcement),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such announcement the caller can read (un-published, or its post deleted, included).", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn get(
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<Announcement>, ApiError> {
    let mut conn = auth.db.acquire().await?;
    let row = readable(&mut *conn, &id, &auth.user).await?;
    Ok(Json(into_announcement(&mut conn, row, &auth.user).await?))
}

/// Acknowledge an announcement
///
/// Acknowledges a live announcement, or dismisses it when it doesn't require acknowledgement:
/// either way it's no longer pinned for the caller, on any device. Records who and when.
/// Idempotent: repeating it changes nothing and answers with the first time. Not for its author
/// (`forbidden`); an ended announcement takes no more (`announcement_ended`). Shares the
/// 120-a-minute limit of reactions and votes.
#[utoipa::path(
    post,
    path = "/v1/announcements/{id}/acknowledge",
    tag = "announcements",
    operation_id = "acknowledgeAnnouncement",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The announcement's ID.")),
    responses(
        (status = 200, description = "Acknowledged: the announcement, with `viewer.acknowledgedAt`.", body = Announcement),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: the caller published it.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`announcement_ended`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn acknowledge(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<Announcement>, ApiError> {
    let may_acknowledge = |row: &AnnouncementRow| -> Result<(), ApiError> {
        Ok(policy::acknowledge_announcement(
            &row.facts(),
            &row.actor(&auth.user)?,
            row.by(&auth.user),
            row.live(),
        )?)
    };
    let row = readable(&auth.db, &id, &auth.user).await?;
    may_acknowledge(&row)?;
    state
        .rate_limiter()
        .check(&[(Limit::React, rate_limit::user_key(auth.user.id))])?;
    let mut tx = auth.db.begin().await?;
    if row.acknowledged_at.is_none() {
        // A share lock, which ending waits for (and which waits for an end on its way), so
        // nothing is acknowledged once an announcement has ended. Acknowledgements don't wait
        // for each other.
        sqlx::query("select 1 from announcements where id = $1 for share")
            .bind(row.id)
            .execute(&mut *tx)
            .await?;
        let current = readable(&mut *tx, &id, &auth.user).await?;
        may_acknowledge(&current)?;
        let inserted = sqlx::query(
            "insert into announcement_acknowledgements (announcement_id, user_id) \
             values ($1, $2) on conflict do nothing",
        )
        .bind(row.id)
        .bind(auth.user.id)
        .execute(&mut *tx)
        .await?
        .rows_affected()
            == 1;
        if inserted {
            emit(
                &mut tx,
                Event::Acknowledged {
                    announcement: row.id,
                    user: auth.user.id,
                },
            )
            .await?;
        }
    }
    let row = readable(&mut *tx, &id, &auth.user).await?;
    let announcement = into_announcement(&mut tx, row, &auth.user).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(announcement))
}

/// End an announcement
///
/// Unpins a live announcement for everyone. It stays, with its report, which stops changing:
/// it takes no more acknowledgements, and its audience stays as it was. For organisation owners
/// and admins. Ending an ended announcement changes nothing. Audited.
#[utoipa::path(
    post,
    path = "/v1/announcements/{id}/end",
    tag = "announcements",
    operation_id = "endAnnouncement",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The announcement's ID.")),
    responses(
        (status = 200, description = "Ended: the announcement, with `endedAt`.", body = Announcement),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn end(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<Announcement>, ApiError> {
    let may_manage = |row: &AnnouncementRow| -> Result<(), ApiError> {
        Ok(policy::manage_announcement(
            &row.facts(),
            &row.actor(&auth.user)?,
        )?)
    };
    let row = readable(&auth.db, &id, &auth.user).await?;
    may_manage(&row)?;
    let mut tx = auth.db.begin().await?;
    if row.live() {
        // Waits for acknowledgements on their way (see `acknowledge`).
        let ended: Option<Uuid> = sqlx::query_scalar(
            "update announcements set ended_at = now(), ended_by = $2 \
             where id = $1 and ended_at is null and unpublished_at is null returning post_id",
        )
        .bind(row.id)
        .bind(auth.user.id)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(post_id) = ended {
            let report = reports(&mut *tx, &[row.id])
                .await?
                .remove(&row.id)
                .ok_or_else(|| anyhow::anyhow!("an ended announcement has no report"))?;
            audit::record(
                &mut tx,
                audit::Entry {
                    actor: Some(auth.user.id),
                    action: Action::AnnouncementEnded,
                    target_id: Some(row.id),
                    details: json!({
                        "postId": post_id,
                        "reason": EndReason::Ended.as_str(),
                        "audience": report.audience,
                        "acknowledged": report.acknowledged,
                    }),
                    ip: auth.meta.ip,
                },
            )
            .await?;
            emit(
                &mut tx,
                Event::Ended {
                    announcement: row.id,
                    reason: EndReason::Ended,
                },
            )
            .await?;
        }
    }
    // Ended meanwhile, or before: as it is now. Un-published or deleted meanwhile: gone.
    let row = readable(&mut *tx, &id, &auth.user).await?;
    may_manage(&row)?;
    let announcement = into_announcement(&mut tx, row, &auth.user).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(announcement))
}

/// Un-publish an announcement
///
/// Takes an announcement back, live or ended: it's unpinned for everyone and gone from the API,
/// and its post is an ordinary post again, which can be published afresh. For organisation
/// owners and admins. Audited, with its report at that moment.
#[utoipa::path(
    delete,
    path = "/v1/announcements/{id}",
    tag = "announcements",
    operation_id = "unpublishAnnouncement",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The announcement's ID.")),
    responses(
        (status = 204, description = "Un-published."),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn unpublish(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let row = readable(&auth.db, &id, &auth.user).await?;
    policy::manage_announcement(&row.facts(), &row.actor(&auth.user)?)?;
    let mut tx = auth.db.begin().await?;
    // Waits for acknowledgements on their way, so the audit entry counts them.
    let unpublished: Option<(Uuid, bool)> = sqlx::query_as(
        "update announcements a set unpublished_at = now(), unpublished_by = $2 \
         from posts p \
         where a.id = $1 and p.id = a.post_id and a.unpublished_at is null \
           and p.deleted_at is null \
         returning a.post_id, a.ended_at is null",
    )
    .bind(row.id)
    .bind(auth.user.id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((post_id, was_live)) = unpublished else {
        // Un-published, or its post deleted, meanwhile.
        return Err(ApiError::NotFound);
    };
    let report = reports(&mut *tx, &[row.id])
        .await?
        .remove(&row.id)
        .ok_or_else(|| anyhow::anyhow!("an un-published announcement has no report"))?;
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(auth.user.id),
            action: Action::AnnouncementUnpublished,
            target_id: Some(row.id),
            details: json!({
                "postId": post_id,
                "title": row.title,
                "audience": report.audience,
                "acknowledged": report.acknowledged,
                "wasLive": was_live,
            }),
            ip: auth.meta.ip,
        },
    )
    .await?;
    emit(
        &mut tx,
        Event::Ended {
            announcement: row.id,
            reason: EndReason::Unpublished,
        },
    )
    .await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(StatusCode::NO_CONTENT)
}

#[derive(sqlx::FromRow)]
struct AcknowledgedRow {
    #[sqlx(flatten)]
    user: UserSummary,
    acknowledged_at: OffsetDateTime,
}

#[derive(sqlx::FromRow)]
struct PendingRow {
    #[sqlx(flatten)]
    user: UserSummary,
    sort_name: String,
}

/// Who has acknowledged an announcement, or who hasn't
///
/// `status=acknowledged`: the audience members who have acknowledged it (or dismissed it),
/// newest first, with when. `status=pending`: those who haven't yet, by name. Paginated with
/// `cursor` and `limit`; `total` counts the whole list. For the announcement's author and the
/// organisation's owners and admins. People deactivated since aren't in either list.
#[utoipa::path(
    get,
    path = "/v1/announcements/{id}/acknowledgements",
    tag = "announcements",
    operation_id = "listAnnouncementAcknowledgements",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The announcement's ID."), AcknowledgementsQuery),
    responses(
        (status = 200, description = "A page of the list.", body = AcknowledgementsPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not its author, an owner or an admin.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a missing or bad `status`, or a bad `limit` or `cursor`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn acknowledgements(
    auth: AuthSession,
    Path(id): Path<String>,
    ApiQuery(query): ApiQuery<AcknowledgementsQuery>,
) -> Result<Json<AcknowledgementsPage>, ApiError> {
    let row = readable(&auth.db, &id, &auth.user).await?;
    policy::see_announcement_report(&row.facts(), &row.actor(&auth.user)?, row.by(&auth.user))?;
    let status = match query.status.as_deref() {
        Some("acknowledged") => AcknowledgementStatus::Acknowledged,
        Some("pending") => AcknowledgementStatus::Pending,
        _ => {
            return Err(ApiError::invalid(
                "status",
                "Use `acknowledged` or `pending`.",
            ));
        }
    };
    let limit = page::limit(query.limit.as_deref(), page::DEFAULT_LIMIT, page::MAX_LIMIT)?;
    let report = reports(&auth.db, &[row.id])
        .await?
        .remove(&row.id)
        .ok_or(ApiError::NotFound)?;
    let page = match status {
        AcknowledgementStatus::Acknowledged => {
            let cursor = AcknowledgedCursor::decode(query.cursor.as_deref())?;
            let rows: Vec<AcknowledgedRow> = sqlx::query_as(concat!(
                "select u.id, u.display_name, u.job_title, u.department, k.acknowledged_at \
                 from announcements a join posts p on p.id = a.post_id \
                 join announcement_acknowledgements k on k.announcement_id = a.id \
                 join group_members gm on gm.user_id = k.user_id \
                 join users u on u.id = k.user_id \
                 where a.id = $1 and ",
                in_audience!(),
                " and (k.acknowledged_at, k.user_id) < (coalesce($2::timestamptz, 'infinity'), \
                       coalesce($3::uuid, 'ffffffff-ffff-ffff-ffff-ffffffffffff')) \
                 order by k.acknowledged_at desc, k.user_id desc limit $4"
            ))
            .bind(row.id)
            .bind(cursor.as_ref().map(|cursor| cursor.acknowledged_at))
            .bind(cursor.as_ref().map(|cursor| cursor.user))
            .bind(limit + 1)
            .fetch_all(&auth.db)
            .await?;
            let (rows, next_cursor) =
                page::split(rows, limit, |last: &AcknowledgedRow| AcknowledgedCursor {
                    acknowledged_at: last.acknowledged_at,
                    user: last.user.id,
                });
            AcknowledgementsPage {
                items: rows
                    .into_iter()
                    .map(|row| AcknowledgementEntry {
                        user: row.user,
                        acknowledged_at: Some(row.acknowledged_at),
                    })
                    .collect(),
                next_cursor,
                total: report.acknowledged,
            }
        }
        AcknowledgementStatus::Pending => {
            let cursor =
                PendingCursor::decode_named(query.cursor.as_deref(), |cursor| &cursor.name)?;
            let rows: Vec<PendingRow> = sqlx::query_as(concat!(
                "select u.id, u.display_name, u.job_title, u.department, \
                        lower(u.display_name) as sort_name \
                 from announcements a join posts p on p.id = a.post_id \
                 join group_members gm on gm.group_id = p.group_id \
                 join users u on u.id = gm.user_id \
                 where a.id = $1 and ",
                in_audience!(),
                " and not exists (select 1 from announcement_acknowledgements k \
                                  where k.announcement_id = a.id and k.user_id = u.id) \
                   and (lower(u.display_name), u.id) > (coalesce($2::text, ''), \
                       coalesce($3::uuid, '00000000-0000-0000-0000-000000000000')) \
                 order by lower(u.display_name), u.id limit $4"
            ))
            .bind(row.id)
            .bind(cursor.as_ref().map(|cursor| cursor.name.as_str()))
            .bind(cursor.as_ref().map(|cursor| cursor.user))
            .bind(limit + 1)
            .fetch_all(&auth.db)
            .await?;
            let (rows, next_cursor) = page::split(rows, limit, |last: &PendingRow| PendingCursor {
                name: last.sort_name.clone(),
                user: last.user.id,
            });
            AcknowledgementsPage {
                items: rows
                    .into_iter()
                    .map(|row| AcknowledgementEntry {
                        user: row.user,
                        acknowledged_at: None,
                    })
                    .collect(),
                next_cursor,
                total: report.audience - report.acknowledged,
            }
        }
    };
    Ok(Json(page))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_apps_know_the_servers_limits() {
        let shared = include_str!("../../../packages/core/src/announcements.ts");
        for constant in [
            format!("titleMaxLength: {MAX_TITLE},"),
            format!("excerptMaxLength: {MAX_EXCERPT},"),
            format!("maxLive: {},", policy::MAX_LIVE_ANNOUNCEMENTS),
            format!("publishesPerHour: {},", Limit::Announce.allowed()),
        ] {
            assert!(
                shared.contains(&constant),
                "packages/core/src/announcements.ts should say `{constant}`"
            );
        }
    }

    #[test]
    fn excerpts_are_plain_text_on_one_line() {
        assert_eq!(
            excerpt(
                "# Big news\n\nHello **everyone**,\n\n- one\n- two\n\nSee [this](https://a.test).",
                "Office news"
            ),
            "Big news · Hello everyone, one · two · See this."
        );
        assert_eq!(
            excerpt(
                "Hi @[Ada Lovelace](user:0190f5a4-1c2d-7e3f-8a9b-0c1d2e3f4a5b) #news",
                ""
            ),
            "Hi @Ada Lovelace #news"
        );
        assert_eq!(excerpt("", ""), "");
    }

    #[test]
    fn lines_without_punctuation_are_kept_apart() {
        // Headings, list items and paragraphs, as in the expenses announcement of the visual QA.
        assert_eq!(
            excerpt(
                "## Reminders\n\n- Claim expenses within 30 days\n\
                 - Travel over 500 EUR needs approval first\n\nQuestions? Ask Ana",
                "Expenses"
            ),
            "Reminders · Claim expenses within 30 days · \
             Travel over 500 EUR needs approval first · Questions? Ask Ana"
        );
        // Beacon Markdown shows a line break inside a paragraph, so it separates too.
        assert_eq!(
            excerpt("Office 3\nMain Street 5\n\n\n```\nfloor 2\n```", ""),
            "Office 3 · Main Street 5 · floor 2"
        );
    }

    #[test]
    fn lines_ending_in_punctuation_are_followed_by_a_space() {
        assert_eq!(
            excerpt(
                "First.\n\nSecond!\n\nThird?\n\n# Fourth:\n\n- a;\n- b…\n\nDear all,\nc",
                ""
            ),
            "First. Second! Third? Fourth: a; b… Dear all, c"
        );
        // Also inside closing quotes and brackets, and in full-width forms.
        assert_eq!(
            excerpt(
                "She said \"yes.\"\n\n(See below.)\n\n締め切り。\n\n次へ",
                ""
            ),
            "She said \"yes.\" (See below.) 締め切り。 次へ"
        );
    }

    #[test]
    fn a_first_heading_that_repeats_the_title_is_left_out() {
        assert_eq!(
            excerpt(
                "# The office is closed on Friday\n\nSee you on Monday.",
                "The office is closed on Friday"
            ),
            "See you on Monday."
        );
        // Whatever the case, spacing and formatting, and for setext headings too.
        assert_eq!(
            excerpt(
                "#   the OFFICE is  closed on *Friday*  \n\nSee you.",
                " The office is closed\ton Friday "
            ),
            "See you."
        );
        assert_eq!(excerpt("Closed\n======\n\nSee you.", "closed"), "See you.");
        // A post that only repeats its title has nothing else to show.
        assert_eq!(excerpt("# Closed", "Closed"), "");
    }

    #[test]
    fn other_headings_and_paragraphs_that_repeat_the_title_stay() {
        // A first heading that says something else.
        assert_eq!(
            excerpt("# Closed Friday\n\nSee you.", "Closed"),
            "Closed Friday · See you."
        );
        // The title repeated by a heading further down.
        assert_eq!(
            excerpt("Hello.\n\n# Closed\n\nSee you.", "Closed"),
            "Hello. Closed · See you."
        );
        // The title repeated by a first paragraph rather than a heading.
        assert_eq!(
            excerpt("**Closed**\n\nSee you.", "Closed"),
            "Closed · See you."
        );
    }

    #[test]
    fn long_excerpts_are_cut_at_a_word_with_an_ellipsis() {
        let body = "word ".repeat(100);

        let cut = excerpt(&body, "");

        assert_eq!(cut.chars().count(), 280);
        assert!(cut.ends_with("word…"), "{cut}");
        assert!(!cut.contains("  "));
        // Exactly the longest that fits is kept whole.
        let fits = "a".repeat(MAX_EXCERPT);
        assert_eq!(excerpt(&fits, ""), fits);
        // A single long word is cut where it must be.
        let word = "é".repeat(400);
        let cut = excerpt(&word, "");
        assert_eq!(cut.chars().count(), MAX_EXCERPT);
        assert!(cut.ends_with("é…"));
        // Many short lines are cut the same way.
        let lines = "- item\n".repeat(100);
        let cut = excerpt(&lines, "");
        assert!(cut.chars().count() <= MAX_EXCERPT, "{cut}");
        assert!(cut.starts_with("item · item · "), "{cut}");
        assert!(cut.ends_with("item…"), "{cut}");
    }

    #[test]
    fn a_cut_just_before_a_space_keeps_the_last_word() {
        // 279 characters of whole words, then a space: the last word fits exactly.
        let words = "abcd ".repeat(56).trim_end().to_owned();
        assert_eq!(words.chars().count(), MAX_EXCERPT - 1);

        let cut = excerpt(&format!("{words} tail"), "");

        assert_eq!(cut, format!("{words}…"));
    }

    #[test]
    fn a_cut_never_ends_in_a_separator() {
        // 277 characters, then " · tail": the cut falls right after the "·".
        let first = format!("{} ab", "abcd ".repeat(55).trim_end());
        assert_eq!(first.chars().count(), MAX_EXCERPT - 3);
        assert_eq!(
            excerpt(&format!("{first}\n\ntail"), ""),
            format!("{first}…")
        );
        // 270 characters, then " · " and a long word: the cut goes back to the "·".
        let first = format!("{}abcde", "abcd ".repeat(53));
        assert_eq!(first.chars().count(), MAX_EXCERPT - 10);
        assert_eq!(
            excerpt(&format!("{first}\n\n{}", "x".repeat(20)), ""),
            format!("{first}…")
        );
    }
}
