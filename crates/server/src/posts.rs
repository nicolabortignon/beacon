//! Posts: writing them in Beacon Markdown, reading, editing (keeping each earlier version),
//! deleting and pinning. Mentions and hashtags are extracted on every write and kept in step
//! with the body.

use std::collections::{HashMap, HashSet};

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{PgConnection, PgExecutor};
use time::OffsetDateTime;
use unicode_normalization::char::is_combining_mark;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::AppState;
use crate::announcements;
use crate::audit::{self, Action};
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::content::{self, Extracted, PlacedImage};
use crate::db;
use crate::engagement::{self, Poll, PollInput, PostReactionSummary, PostTarget};
use crate::groups::{self, GroupPosting, GroupPrivacy, GroupRef, GroupRole};
use crate::http::{ApiError, ApiJson, Problem};
use crate::link_previews;
use crate::media::attach::{self, Wanted};
use crate::media::{Attachment, AttachmentInput, AttachmentKind, LinkPreview};
use crate::notifications;
use crate::photos::PersonPhoto;
use crate::policy::{self, Actor, GroupFacts};
use crate::polls;
use crate::post_settings::{self, PostSettings};
use crate::realtime::{self, Change, Scope};
use crate::search;
use crate::users::{User, UserSummary};
use crate::validate;

/// Longest post body, in characters (code points) after trimming.
pub const MAX_BODY: usize = 20_000;
/// Most distinct people one post may mention.
pub const MAX_MENTIONS: usize = 50;
/// Most distinct hashtags one post may use.
pub const MAX_HASHTAGS: usize = 30;
/// Longest description of an image placed in a post's text, in characters after trimming.
pub const MAX_IMAGE_ALT_TEXT: usize = 300;
/// The header that makes creating a post safe to retry.
pub const IDEMPOTENCY_KEY: &str = "idempotency-key";

/// What the caller may do with a post.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PostViewer {
    pub can_edit: bool,
    pub can_delete: bool,
    pub can_pin: bool,
    /// Comment and reply: members of the group who can read the post, not in archived groups.
    pub can_comment: bool,
    /// React: members of the group who can read the post, not in archived groups.
    pub can_react: bool,
    /// See who has seen the post: its author and the group's admins and moderators.
    pub can_see_seen_by: bool,
    /// In the caller's Saved list. Private to them, like `following` and `muted`.
    pub saved: bool,
    /// The caller is told about new comments: they wrote the post, commented on it or followed
    /// it, and haven't unfollowed or muted it since.
    pub following: bool,
    /// The post tells the caller nothing, even mentions.
    pub muted: bool,
}

/// A post.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Post {
    pub id: Uuid,
    pub group: GroupRef,
    pub author: UserSummary,
    /// Beacon Markdown source. Parse it with `parseBeaconMarkdown`; never render it as HTML.
    #[schema(
        example = "Welcome, @[Ada Lovelace](user:0190f5a4-1c2d-7e3f-8a9b-0c1d2e3f4a5b)! #hello"
    )]
    pub body: String,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    /// When it was last edited.
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub edited_at: Option<OffsetDateTime>,
    pub pinned: bool,
    /// Photos and files, in display order.
    pub attachments: Vec<Attachment>,
    /// A preview of the body's first link, or `null`: there's none, it's turned off or not
    /// fetched yet, or the post has attachments or a poll.
    #[schema(required = true)]
    pub link_preview: Option<LinkPreview>,
    /// The author turned the link preview off (`linkPreview: false`). It stays off through edits
    /// until an edit sends `linkPreview: true`.
    pub link_preview_off: bool,
    /// The post's poll, whose question is the body, or `null`.
    #[schema(required = true)]
    pub poll: Option<Poll>,
    pub reactions: PostReactionSummary,
    /// Visible comments, replies included.
    pub comment_count: i64,
    /// People other than the author who have seen the post, each counted once.
    pub seen_count: i64,
    /// The last people to see it: at most 3, newest first, as "Seen by" lists them. Empty
    /// unless `viewer.canSeeSeenBy`; never the author.
    #[schema(max_items = 3)] // `engagement::RECENT_PEOPLE`: the openapi_drift test checks.
    pub recently_seen_by: Vec<UserSummary>,
    pub viewer: PostViewer,
}

/// What 0.0.4 adds to a post: its media (track A4b) and its engagement (track A4a).
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct PostExtras {
    pub attachments: Vec<Attachment>,
    pub link_preview: Option<LinkPreview>,
    pub poll: Option<Poll>,
    pub reactions: PostReactionSummary,
    pub comment_count: i64,
    pub seen_count: i64,
    pub recently_seen_by: Vec<UserSummary>,
    pub can_comment: bool,
    pub can_react: bool,
    pub can_see_seen_by: bool,
    /// The caller's own settings for the post (Alpheratz).
    pub settings: PostSettings,
}

/// The one source of placeholders: what a post carries before [`load_extras`] fills in what it
/// has. No attachments, link preview or poll, no reactions, comments or views (and so no
/// faces), and none of the new permissions. Each track's batch loaders in [`load_extras`] fill
/// in its own fields.
pub(crate) fn placeholder_extras() -> PostExtras {
    PostExtras {
        // Media: track A4b.
        attachments: Vec::new(),
        link_preview: None,
        // Engagement: track A4a.
        poll: None,
        reactions: PostReactionSummary::default(),
        comment_count: 0,
        seen_count: 0,
        recently_seen_by: Vec::new(),
        can_comment: false,
        can_react: false,
        can_see_seen_by: false,
        // Saved, following, muted: Alpheratz.
        settings: PostSettings::default(),
    }
}

/// A post as stored, with its group and the caller's role in that group.
#[derive(Debug, sqlx::FromRow)]
pub(crate) struct PostRow {
    id: Uuid,
    body: String,
    created_at: OffsetDateTime,
    edited_at: Option<OffsetDateTime>,
    pinned_at: Option<OffsetDateTime>,
    deleted: bool,
    /// A moderator removed it (Eltanin): deleted, and its address says so.
    removed_by_moderator: bool,
    author_id: Uuid,
    author_display_name: String,
    author_job_title: Option<String>,
    author_department: Option<String>,
    author_photo: Option<PersonPhoto>,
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
    /// The canonical URL the post's preview is for, if it has one.
    link_preview_url: Option<String>,
    /// Its author turned the preview off.
    link_preview_off: bool,
}

/// Selects [`PostRow`]s for the caller `$1`, followed by more joins or a `where` clause, as a
/// literal for `concat!`. `p` is the post, `g` its group, `a` its author and `vm` the caller's
/// membership of the group (null when they aren't a member).
macro_rules! select_posts {
    () => {
        "select p.id, p.body, p.created_at, p.edited_at, p.pinned_at, \
                p.deleted_at is not null as deleted, p.removed_by_moderator, p.author_id, \
                a.display_name as author_display_name, a.job_title as author_job_title, \
                a.department as author_department, a.photo_media_id as author_photo, \
                g.id as group_id, g.name as group_name, \
                g.privacy as group_privacy, g.posting as group_posting, \
                g.is_company as group_is_company, g.archived_at is not null as group_archived, \
                g.deleted_at is not null as group_deleted, vm.role as viewer_role, \
                p.link_preview_url, p.link_preview_off \
         from posts p join groups g on g.id = p.group_id join users a on a.id = p.author_id \
         left join group_members vm on vm.group_id = g.id and vm.user_id = $1 "
    };
}
pub(crate) use select_posts;

impl PostRow {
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

    pub fn id(&self) -> Uuid {
        self.id
    }

    /// Refuses unless `viewer` may read the post: `not_found` for deleted posts and secret
    /// groups, `forbidden` for closed groups they aren't in; the organisation's owners and admins
    /// read every group's ([`policy::read_posts`]).
    pub fn readable_by(&self, viewer: &User) -> Result<(), ApiError> {
        if self.deleted {
            return Err(ApiError::NotFound);
        }
        Ok(policy::read_posts(&self.facts(), &self.actor(viewer)?)?)
    }

    /// The group it's in, with what the rules need to know about it and `viewer` in it.
    pub(crate) fn group(&self, viewer: &User) -> Result<(Uuid, GroupFacts, Actor), ApiError> {
        Ok((self.group_id, self.facts(), self.actor(viewer)?))
    }

    /// What the rules about what's attached to the post need to know.
    fn target(&self, viewer: &User) -> Result<PostTarget, ApiError> {
        Ok(PostTarget {
            id: self.id,
            group_id: self.group_id,
            author_id: self.author_id,
            facts: self.facts(),
            actor: self.actor(viewer)?,
        })
    }

    /// The post as `viewer` sees it, with what they may do with it and what 0.0.4 adds to it
    /// (see [`into_posts`]).
    fn into_post(self, viewer: &User, extras: PostExtras) -> Result<Post, ApiError> {
        let facts = self.facts();
        let actor = self.actor(viewer)?;
        let is_author = self.author_id == viewer.id;
        Ok(Post {
            viewer: PostViewer {
                can_edit: policy::edit_post(&facts, &actor, is_author).is_ok(),
                can_delete: policy::delete_post(&facts, &actor, is_author).is_ok(),
                can_pin: policy::pin_post(&facts, &actor).is_ok(),
                can_comment: extras.can_comment,
                can_react: extras.can_react,
                can_see_seen_by: extras.can_see_seen_by,
                saved: extras.settings.saved,
                following: extras.settings.following,
                muted: extras.settings.muted,
            },
            id: self.id,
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
                photo: self.author_photo,
            },
            body: self.body,
            created_at: self.created_at,
            edited_at: self.edited_at,
            pinned: self.pinned_at.is_some(),
            attachments: extras.attachments,
            link_preview: extras.link_preview,
            link_preview_off: self.link_preview_off,
            poll: extras.poll,
            reactions: extras.reactions,
            comment_count: extras.comment_count,
            seen_count: extras.seen_count,
            recently_seen_by: extras.recently_seen_by,
        })
    }
}

/// Turns rows into posts as `viewer` sees them. What 0.0.4 adds to each is loaded for all of
/// them together, a fixed number of queries whatever the number of posts.
pub(crate) async fn into_posts(
    conn: &mut PgConnection,
    state: &AppState,
    rows: Vec<PostRow>,
    viewer: &User,
) -> Result<Vec<Post>, ApiError> {
    let mut extras = load_extras(conn, state, &rows, viewer).await?;
    rows.into_iter()
        .map(|row| {
            let extras = extras.remove(&row.id).unwrap_or_else(placeholder_extras);
            row.into_post(viewer, extras)
        })
        .collect()
}

/// One post as `viewer` sees it: [`into_posts`] for a single row.
pub(crate) async fn into_post(
    conn: &mut PgConnection,
    state: &AppState,
    row: PostRow,
    viewer: &User,
) -> Result<Post, ApiError> {
    let mut posts = into_posts(conn, state, vec![row], viewer).await?;
    Ok(posts.pop().expect("one row makes one post"))
}

/// What 0.0.4 adds to each of `rows`, as `viewer` sees it: the placeholders, then each track's
/// batch loaders, a fixed number of queries whatever the number of rows.
async fn load_extras(
    conn: &mut PgConnection,
    state: &AppState,
    rows: &[PostRow],
    viewer: &User,
) -> Result<HashMap<Uuid, PostExtras>, ApiError> {
    let ids: Vec<Uuid> = rows.iter().map(|row| row.id).collect();
    let mut extras: HashMap<Uuid, PostExtras> =
        ids.iter().map(|id| (*id, placeholder_extras())).collect();
    // Media: track A4b.
    for (post, attachments) in attach::of_posts(&mut *conn, &ids).await? {
        if let Some(extras) = extras.get_mut(&post) {
            extras.attachments = attachments;
        }
    }
    let preview_urls: Vec<(Uuid, &str)> = rows
        .iter()
        .filter_map(|row| Some((row.id, row.link_preview_url.as_deref()?)))
        .collect();
    for (post, preview) in link_previews::for_posts(&mut *conn, state, &preview_urls).await? {
        if let Some(extras) = extras.get_mut(&post) {
            extras.link_preview = Some(preview);
        }
    }
    // Engagement: track A4a.
    let targets = rows
        .iter()
        .map(|row| row.target(viewer))
        .collect::<Result<Vec<_>, _>>()?;
    for (post, engagement) in engagement::for_posts(&mut *conn, &targets, viewer).await? {
        if let Some(extras) = extras.get_mut(&post) {
            extras.poll = engagement.poll;
            extras.reactions = engagement.reactions;
            extras.comment_count = engagement.comment_count;
            extras.seen_count = engagement.seen_count;
            extras.recently_seen_by = engagement.recently_seen_by;
            extras.can_comment = engagement.can_comment;
            extras.can_react = engagement.can_react;
            extras.can_see_seen_by = engagement.can_see_seen_by;
        }
    }
    // Saved, following, muted: Alpheratz.
    for (post, settings) in post_settings::for_posts(&mut *conn, viewer.id, &ids).await? {
        if let Some(extras) = extras.get_mut(&post) {
            extras.settings = settings;
        }
    }
    Ok(extras)
}

/// The post `id`, deleted or not, with `viewer`'s role in its group.
pub(crate) async fn load<'e>(
    db: impl PgExecutor<'e>,
    id: Uuid,
    viewer: Uuid,
) -> Result<Option<PostRow>, sqlx::Error> {
    sqlx::query_as(concat!(select_posts!(), "where p.id = $2"))
        .bind(viewer)
        .bind(id)
        .fetch_optional(db)
        .await
}

/// The post at path `id` if `allowed` lets `auth`'s user act on it, locked until the
/// transaction ends (with `lock_group`, its group too, taken first). `allowed` is asked before
/// locking, so only people who may act ever wait, and again on the post as it is once locked.
async fn lock_post(
    conn: &mut PgConnection,
    auth: &AuthSession,
    id: &str,
    lock_group: bool,
    allowed: impl Fn(&PostRow) -> Result<(), ApiError>,
) -> Result<PostRow, ApiError> {
    let id: Uuid = id.parse().map_err(|_| ApiError::NotFound)?;
    let post = load(&mut *conn, id, auth.user.id)
        .await?
        .filter(|post| !post.deleted)
        .ok_or(ApiError::NotFound)?;
    allowed(&post)?;
    if lock_group {
        groups::lock_row(&mut *conn, post.group_id).await?;
    }
    sqlx::query("select 1 from posts where id = $1 for no key update")
        .bind(id)
        .execute(&mut *conn)
        .await?;
    // A statement of its own, so it sees whatever changed while waiting for the locks.
    let post = load(&mut *conn, id, auth.user.id)
        .await?
        .filter(|post| !post.deleted)
        .ok_or(ApiError::NotFound)?;
    allowed(&post)?;
    Ok(post)
}

/// A new post.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreatePostRequest {
    /// Beacon Markdown: up to 20,000 characters after trimming, at least one of them visible
    /// unless the body is empty, which only a post with attachments may be. Mentioning at most
    /// 50 people and using at most 30 hashtags. No control characters but tab and newline.
    /// Lists and quotes nest at most 19 levels deep, and no line may be indented so that the
    /// apps could show it as code where CommonMark continues a paragraph.
    ///
    /// An image attachment of the post can be placed in the text as a block on a line of its
    /// own, `![alt text](attachment:<id>)`, its alt text at most 300 characters on one line,
    /// without invisible formatting characters. Placing anything but the post's own images (one
    /// of `attachments`), a file, or the same image twice is `validation_failed` on `body`.
    /// Images not placed show below the text.
    #[schema(
        example = "Welcome, @[Ada Lovelace](user:0190f5a4-1c2d-7e3f-8a9b-0c1d2e3f4a5b)! #hello"
    )]
    pub body: String,
    /// Up to 10 of the caller's unattached uploads, in display order; not with a poll. With
    /// attachments the body may be empty.
    #[serde(default, deserialize_with = "groups::not_null")]
    #[schema(nullable = false)]
    pub attachments: Option<Vec<AttachmentInput>>,
    /// A poll whose question is the body; `null` is none. It can't be added, changed or removed
    /// later.
    #[serde(default)]
    pub poll: Option<PollInput>,
    /// `false` turns off the preview of the body's first link. A post with attachments or a poll
    /// has no preview anyway.
    #[serde(default, deserialize_with = "groups::not_null")]
    #[schema(nullable = false)]
    pub link_preview: Option<bool>,
}

/// Changes to a post: at least one field. Fields left out stay as they are; a poll can't be
/// added, changed or removed.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdatePostRequest {
    /// The new body, with the same rules as a new post's. The earlier version is kept. Images
    /// it places (`![alt text](attachment:<id>)` on a line of its own) must be the post's own
    /// images as the edit leaves them: of the new `attachments` when sent, else of its current
    /// ones. Anything else, a file, or the same image twice is `validation_failed` on `body`.
    /// Images not placed show below the text.
    #[serde(default, deserialize_with = "groups::not_null")]
    #[schema(
        nullable = false,
        example = "Welcome, @[Ada Lovelace](user:0190f5a4-1c2d-7e3f-8a9b-0c1d2e3f4a5b)! #hello"
    )]
    pub body: Option<String>,
    /// The whole new list, in display order: keep, reorder, add, remove or describe. Each is one
    /// of the post's attachments or an unattached upload of the author's; those left out are
    /// detached. A post with a poll takes none. Without a new `body`, leaving out an image the
    /// body places is `validation_failed` on `attachments`: take it out of the text too.
    #[serde(default, deserialize_with = "groups::not_null")]
    #[schema(nullable = false)]
    pub attachments: Option<Vec<AttachmentInput>>,
    /// `false` turns the link preview off and `true` back on; the setting sticks through edits
    /// until it's sent again.
    #[serde(default, deserialize_with = "groups::not_null")]
    #[schema(nullable = false)]
    pub link_preview: Option<bool>,
}

/// What an edit that changes nothing is told.
const NOTHING_TO_CHANGE: &str = "Change the body, the attachments or the link preview.";

/// Everything the checks of a request refused, in one answer: each `validation_failed`'s field
/// errors, in order, or else the first refusal that isn't about fields.
pub(crate) fn one_answer(refusals: impl IntoIterator<Item = ApiError>) -> ApiError {
    let mut errors = Vec::new();
    for refusal in refusals {
        match refusal {
            ApiError::Validation(more) => errors.extend(more),
            other => return other,
        }
    }
    ApiError::Validation(errors)
}

/// Checks a post body, returning it as stored (trimmed, with Windows line endings normalised)
/// and what it contains. A post may place images in its text (image blocks), each at most once
/// and described on one line of at most [`MAX_IMAGE_ALT_TEXT`] characters; whether each is one
/// of the post's own images is for [`create`] and [`update`] to check.
pub(crate) fn check_body(raw: &str) -> Result<(String, Extracted), ApiError> {
    let (body, extracted) = check_any_markdown(raw, MAX_BODY, "post", true)?;
    check_placed_images(&extracted.images)?;
    Ok((body, extracted))
}

/// Each placed image's description is one short line, and no image is placed twice.
fn check_placed_images(images: &[PlacedImage]) -> Result<(), ApiError> {
    let invalid = |message: &str| Err(ApiError::invalid("body", message));
    for image in images {
        match validate::image_description(&image.alt, MAX_IMAGE_ALT_TEXT) {
            Ok(_) => {}
            Err(refused) if refused == validate::ONE_LINE_DESCRIPTION => {
                return invalid(
                    "Keep each image's description on one line, without invisible formatting \
                     characters.",
                );
            }
            Err(_) => {
                return invalid(&format!(
                    "Describe each image in the text in at most {MAX_IMAGE_ALT_TEXT} characters."
                ));
            }
        }
    }
    let mut placed = HashSet::new();
    if images.iter().any(|image| !placed.insert(image.attachment)) {
        return invalid("Each image can be in the text only once.");
    }
    Ok(())
}

/// Refuses a body that places an image that isn't one of `attachments`, the post's attachments
/// as they will be.
fn check_placed_attached(images: &[PlacedImage], attachments: &[Uuid]) -> Result<(), ApiError> {
    if images
        .iter()
        .all(|image| attachments.contains(&image.attachment))
    {
        Ok(())
    } else {
        Err(ApiError::invalid(
            "body",
            "An image in the text isn't attached to this post. Attach it, or take it out of the \
             text.",
        ))
    }
}

/// Refuses a body that places a file, one of `attachments`, the post's attachments as they will
/// be.
fn check_placed_images_only(
    images: &[PlacedImage],
    attachments: &[attach::Listed],
) -> Result<(), ApiError> {
    let is_file = |id: Uuid| {
        attachments
            .iter()
            .any(|attachment| attachment.id == id && attachment.kind == AttachmentKind::File)
    };
    if images.iter().any(|image| is_file(image.attachment)) {
        Err(ApiError::invalid(
            "body",
            "Only images can go in the text. Files stay in the list below the post.",
        ))
    } else {
        Ok(())
    }
}

/// For an edit that changes the attachments but not the body: refuses dropping an image the
/// body places, one of the images `before` (the attachments before the edit) that isn't in
/// `after`. A placement that showed no image before (only in a post written before placements
/// were checked) is left alone: it isn't the edit's doing.
fn check_placed_kept(
    images: &[PlacedImage],
    before: &[attach::Listed],
    after: &[Uuid],
) -> Result<(), ApiError> {
    let dropped = images.iter().any(|image| {
        !after.contains(&image.attachment)
            && before.iter().any(|attachment| {
                attachment.id == image.attachment && attachment.kind == AttachmentKind::Image
            })
    });
    if dropped {
        Err(ApiError::invalid(
            "attachments",
            "An image you removed is still in the text. Take it out of the text too.",
        ))
    } else {
        Ok(())
    }
}

/// What a post's images say, for search (`posts.image_text`): the descriptions of the images its
/// body places, in body order, then its attachments' `descriptions`, in display order; each
/// distinct one once, empty ones left out, one per line.
fn image_text<'a>(
    images: &'a [PlacedImage],
    descriptions: impl IntoIterator<Item = &'a str>,
) -> String {
    let mut seen = HashSet::new();
    let texts: Vec<&str> = images
        .iter()
        .map(|image| image.alt.as_str())
        .chain(descriptions)
        .filter(|text| !text.is_empty() && seen.insert(*text))
        .collect();
    texts.join("\n")
}

/// Checks a Beacon Markdown body of at most `max` characters, the body of one `noun` (a comment
/// or a chat message), returning it as stored (trimmed, with Windows line endings normalised)
/// and what it contains. They follow the rules of posts but for their length, and they place no
/// images in their text: only posts do.
pub(crate) fn check_markdown(
    raw: &str,
    max: usize,
    noun: &str,
) -> Result<(String, Extracted), ApiError> {
    check_any_markdown(raw, max, noun, false)
}

/// [`check_markdown`] for any `noun`: with `images_allowed` (posts), the body may place images
/// in its text; without, an image block is refused.
fn check_any_markdown(
    raw: &str,
    max: usize,
    noun: &str,
    images_allowed: bool,
) -> Result<(String, Extracted), ApiError> {
    let invalid = |message: &str| ApiError::invalid("body", message);
    let body = normalise_body(raw);
    let body = body.as_str();
    if body
        .chars()
        .any(|c| c.is_control() && c != '\t' && c != '\n')
    {
        return Err(invalid("Remove control characters."));
    }
    if !body.chars().any(is_visible_base) {
        return Err(invalid("Write something first."));
    }
    if body.chars().count() > max {
        return Err(invalid(&format!(
            "Use at most {} characters.",
            thousands(max)
        )));
    }
    let extracted = content::extract(body);
    if extracted.too_deep {
        return Err(invalid("Lists and quotes can nest at most 19 levels deep."));
    }
    if let Some(line) = extracted.ambiguous_indent_line {
        return Err(invalid(&format!(
            "Line {line} has extra spaces before a list or quote marker, so it can't be shown \
             reliably. Remove them."
        )));
    }
    if extracted.mentions.len() > MAX_MENTIONS {
        return Err(invalid(&format!(
            "Mention at most {MAX_MENTIONS} people in one {noun}."
        )));
    }
    if extracted.hashtags.len() > MAX_HASHTAGS {
        return Err(invalid(&format!(
            "Use at most {MAX_HASHTAGS} hashtags in one {noun}."
        )));
    }
    if !images_allowed && !extracted.images.is_empty() {
        return Err(invalid("Images can only be placed in posts."));
    }
    Ok((body.to_owned(), extracted))
}

/// `n` with commas between thousands: 20,000.
fn thousands(n: usize) -> String {
    let digits = n.to_string();
    let mut text = String::with_capacity(digits.len() + digits.len() / 3);
    for (i, digit) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            text.push(',');
        }
        text.push(digit);
    }
    text
}

/// Like [`check_body`], but an empty body is fine: a post with attachments needs no text. A body
/// that isn't empty still needs a visible character.
pub(crate) fn check_body_or_empty(raw: &str) -> Result<(String, Extracted), ApiError> {
    if normalise_body(raw).is_empty() {
        return Ok((String::new(), content::extract("")));
    }
    check_body(raw)
}

fn write_something() -> ApiError {
    ApiError::invalid("body", "Write something first.")
}

/// Unicode's Default_Ignorable_Code_Point set (16.0): characters that show nothing by
/// themselves, such as the soft hyphen, zero-width spaces and joiners, bidi controls, Hangul
/// fillers, variation selectors and tag characters.
const DEFAULT_IGNORABLE: [(char, char); 17] = [
    ('\u{00AD}', '\u{00AD}'),
    ('\u{034F}', '\u{034F}'),
    ('\u{061C}', '\u{061C}'),
    ('\u{115F}', '\u{1160}'),
    ('\u{17B4}', '\u{17B5}'),
    ('\u{180B}', '\u{180F}'),
    ('\u{200B}', '\u{200F}'),
    ('\u{202A}', '\u{202E}'),
    ('\u{2060}', '\u{206F}'),
    ('\u{3164}', '\u{3164}'),
    ('\u{FE00}', '\u{FE0F}'),
    ('\u{FEFF}', '\u{FEFF}'),
    ('\u{FFA0}', '\u{FFA0}'),
    ('\u{FFF0}', '\u{FFF8}'),
    ('\u{1BCA0}', '\u{1BCA3}'),
    ('\u{1D173}', '\u{1D17A}'),
    ('\u{E0000}', '\u{E0FFF}'),
];

/// Whether `c` is drawn as a character of its own: not whitespace, a default ignorable code
/// point or the blank Braille pattern, which show nothing, nor a combining mark, which only
/// changes the character before it. A body without one is empty.
pub(crate) fn is_visible_base(c: char) -> bool {
    !(c.is_whitespace()
        || c == '\u{2800}'
        || DEFAULT_IGNORABLE
            .iter()
            .any(|&(first, last)| (first..=last).contains(&c))
        || is_combining_mark(c))
}

/// A body as stored: Windows line endings normalised, surrounding whitespace trimmed.
pub(crate) fn normalise_body(raw: &str) -> String {
    raw.replace("\r\n", "\n").trim().to_owned()
}

/// [`check_body`] on a blocking thread, since parsing up to 20,000 characters of Markdown is CPU
/// work; with `may_be_empty`, [`check_body_or_empty`]. Handlers call it before taking any locks
/// and report its verdict after the permission checks, so outsiders still get their 404 or 403
/// first.
async fn check_body_in_background(
    raw: String,
    may_be_empty: bool,
) -> Result<Result<(String, Extracted), ApiError>, ApiError> {
    tokio::task::spawn_blocking(move || {
        if may_be_empty {
            check_body_or_empty(&raw)
        } else {
            check_body(&raw)
        }
    })
    .await
    .map_err(|error| ApiError::Internal(anyhow::Error::new(error)))
}

/// The `Idempotency-Key` header, if sent: 1 to 64 visible ASCII characters.
pub(crate) fn idempotency_key(headers: &HeaderMap) -> Result<Option<String>, ApiError> {
    let mut values = headers.get_all(IDEMPOTENCY_KEY).iter();
    let Some(value) = values.next() else {
        return Ok(None);
    };
    if values.next().is_some() {
        return Err(ApiError::invalid("Idempotency-Key", "Send this only once."));
    }
    value
        .to_str()
        .ok()
        .filter(|key| (1..=64).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_graphic()))
        .map(|key| Some(key.to_owned()))
        .ok_or_else(|| {
            ApiError::invalid("Idempotency-Key", "Use 1 to 64 visible ASCII characters.")
        })
}

/// Replaces the mentions and hashtags of `post`, an undeleted post in `group` written by
/// `author`, with `extracted`'s, keeps the group's hashtag counts in step, and tells the people
/// it newly mentions: all of them for a new post, and for an edit only those its earlier version
/// didn't mention, so fixing a typo tells nobody anything. Mentions of IDs that aren't people are
/// dropped, and so are mentions of people deleted meanwhile (removing sample data deletes sample
/// people): the people mentioned are locked, in ID order, and only those still there are kept.
async fn save_extracted(
    conn: &mut PgConnection,
    post: Uuid,
    group: Uuid,
    author: Uuid,
    extracted: &Extracted,
) -> Result<(), sqlx::Error> {
    let before: Vec<Uuid> =
        sqlx::query_scalar("delete from post_mentions where post_id = $1 returning user_id")
            .bind(post)
            .fetch_all(&mut *conn)
            .await?;
    let now: Vec<Uuid> = sqlx::query_scalar(
        "insert into post_mentions (post_id, user_id) \
         select $1, id from users where id = any($2) and status <> 'invited' \
         order by id for key share \
         returning user_id",
    )
    .bind(post)
    .bind(&extracted.mentions)
    .fetch_all(&mut *conn)
    .await?;
    let removed: Vec<String> = sqlx::query_scalar(
        "delete from post_hashtags where post_id = $1 and tag <> all($2) returning tag",
    )
    .bind(post)
    .bind(&extracted.hashtags)
    .fetch_all(&mut *conn)
    .await?;
    let added: Vec<String> = sqlx::query_scalar(
        "insert into post_hashtags (post_id, tag) select $1, unnest($2::text[]) \
         on conflict do nothing returning tag",
    )
    .bind(post)
    .bind(&extracted.hashtags)
    .fetch_all(&mut *conn)
    .await?;
    count_hashtags(&mut *conn, group, &added, &removed).await?;
    let newly_mentioned: Vec<Uuid> = now.into_iter().filter(|id| !before.contains(id)).collect();
    notifications::post_mentioned(conn, post, author, &newly_mentioned).await
}

/// Counts one more post in `group` for each `added` tag and one fewer for each `removed` one
/// (never both for a tag), deleting counts that reach zero. One upsert makes every change, rows
/// in tag order: separate statements for the two kinds could deadlock with another writer.
async fn count_hashtags(
    conn: &mut PgConnection,
    group: Uuid,
    added: &[String],
    removed: &[String],
) -> Result<(), sqlx::Error> {
    let mut changes: Vec<(&str, i32)> = added
        .iter()
        .map(|tag| (tag.as_str(), 1))
        .chain(removed.iter().map(|tag| (tag.as_str(), -1)))
        .collect();
    if changes.is_empty() {
        return Ok(());
    }
    // Every writer takes the rows in the same order, so two can't wait for each other.
    changes.sort_unstable();
    let (tags, changes): (Vec<&str>, Vec<i32>) = changes.into_iter().unzip();
    sqlx::query(
        "insert into group_hashtag_counts (group_id, tag, post_count) \
         select $1, c.tag, c.change \
         from unnest($2::text[], $3::int4[]) with ordinality as c (tag, change, n) order by c.n \
         on conflict (group_id, tag) \
         do update set post_count = group_hashtag_counts.post_count + excluded.post_count",
    )
    .bind(group)
    .bind(&tags)
    .bind(&changes)
    .execute(&mut *conn)
    .await?;
    if !removed.is_empty() {
        sqlx::query(
            "delete from group_hashtag_counts \
             where group_id = $1 and tag = any($2) and post_count <= 0",
        )
        .bind(group)
        .bind(removed)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// What a person already posted with an `Idempotency-Key`.
enum Earlier {
    Nothing,
    /// The same post: to the same group, with the body it was first written with (once line
    /// endings and the surrounding whitespace are normalised), however it has been edited since,
    /// and, until it's edited, the same attachments in the same order and the same poll. As
    /// `GET /posts/{id}` answers it now.
    Same(Box<Post>),
    /// A different post: the key was reused by mistake.
    Different,
}

/// What a request to post asks for: a repeat of it with the same `Idempotency-Key` must ask for
/// the same (see [`Earlier::Same`]).
struct Asked<'a> {
    group: Uuid,
    body: &'a str,
    attachments: &'a [Uuid],
    poll: Option<&'a PollInput>,
}

/// What `auth`'s user posted with `key`, compared with what `asked` asks for, read on `conn`.
/// Once the caller holds a group's lock, pass its transaction: every other connection of the
/// pool may be queued for that lock.
async fn posted_with(
    conn: &mut PgConnection,
    state: &AppState,
    auth: &AuthSession,
    key: &str,
    asked: &Asked<'_>,
) -> Result<Earlier, ApiError> {
    let row = sqlx::query_as::<_, PostRow>(concat!(
        select_posts!(),
        "where p.author_id = $1 and p.idempotency_key = $2"
    ))
    .bind(auth.user.id)
    .bind(key)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else {
        return Ok(Earlier::Nothing);
    };
    // What it said before its first edit, if it has been edited.
    let first_body: Option<String> = sqlx::query_scalar(
        "select body from post_revisions where post_id = $1 order by id limit 1",
    )
    .bind(row.id)
    .fetch_optional(&mut *conn)
    .await?;
    let first_body = first_body.as_deref().unwrap_or(&row.body);
    if row.group_id != asked.group || first_body != normalise_body(asked.body) {
        return Ok(Earlier::Different);
    }
    // Until the post is edited, its attachments (in order) and its poll must be the same too.
    if row.edited_at.is_none()
        && (attach::ids_of(&mut *conn, row.id).await? != asked.attachments
            || !polls::same_as_created(&mut *conn, row.id, asked.poll).await?)
    {
        return Ok(Earlier::Different);
    }
    row.readable_by(&auth.user)?;
    Ok(Earlier::Same(Box::new(
        into_post(conn, state, row, &auth.user).await?,
    )))
}

fn reused_key() -> ApiError {
    ApiError::invalid(
        "Idempotency-Key",
        "This key was already used for a different post. Use a new key for each post.",
    )
}

/// Write a post
///
/// Posts to a group, for members (or only admins and moderators, when posting is limited to
/// them). Never in an archived group (`group_archived`). With an `Idempotency-Key`, repeating
/// the request (same group, and the body the post was first written with, even after edits)
/// returns that post with `200` instead of posting again; until the post is edited, its
/// attachments and poll must match too. Reusing the key for a different post is
/// `validation_failed` on `Idempotency-Key`.
/// Creating posts, comments and groups shares one limit: 20 a minute per person.
/// Attachments are up to 10 of the caller's unattached uploads, in display order; with them the
/// body may be empty. A `poll` is created with the post, which then can't have attachments. The
/// body's first link gets a preview, fetched in the background when the cache has none, unless
/// the post has attachments or a poll, or `linkPreview` is `false`.
#[utoipa::path(
    post,
    path = "/v1/groups/{id}/posts",
    tag = "posts",
    operation_id = "createPost",
    security(("session" = []), ("bearer" = [])),
    params(
        ("id" = Uuid, Path, description = "The group's ID."),
        ("Idempotency-Key" = Option<String>, Header, description = "1 to 64 visible ASCII characters, unique per post: repeating it returns the post it created."),
    ),
    request_body = CreatePostRequest,
    responses(
        (status = 201, description = "Posted.", body = Post),
        (status = 200, description = "Already posted with this `Idempotency-Key` (same group, same first body): that post as it is now.", body = Post),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: may not post in this group.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`group_archived`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: the body, attachments, the poll, or an `Idempotency-Key` that's malformed or was used for a different post.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn create(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    headers: HeaderMap,
    ApiJson(request): ApiJson<CreatePostRequest>,
) -> Result<Response, ApiError> {
    let inputs = request.attachments.unwrap_or_default();
    let attachment_ids: Vec<Uuid> = inputs.iter().map(|input| input.id).collect();
    let wanted = attach::check_list(&inputs, request.poll.is_some());
    let checked = check_body_in_background(request.body.clone(), !inputs.is_empty()).await?;
    let key = idempotency_key(&headers);
    // A group the caller can't see is a 404 before anything is said about the request.
    let group = groups::visible(&auth, &id).await?;
    let asked = Asked {
        group: group.id,
        body: &request.body,
        attachments: &attachment_ids,
        poll: request.poll.as_ref(),
    };
    let earlier = match &key {
        Ok(Some(key)) => {
            let mut conn = auth.db.acquire().await?;
            posted_with(&mut conn, &state, &auth, key, &asked).await?
        }
        _ => Earlier::Nothing,
    };
    if let Earlier::Same(post) = earlier {
        return Ok((StatusCode::OK, Json(post)).into_response());
    }
    // Whatever is refused is refused before the group's lock, in the usual order (who may post,
    // then what's wrong with the request, then the rate limit), so only posts that should go
    // through queue for it. The lock's holder decides again on the group as it is then.
    policy::post(&group.facts(), &group.actor(auth.user.org_role)?)?;
    let key = key?;
    if matches!(earlier, Earlier::Different) {
        return Err(reused_key());
    }
    // What's wrong with the body, the attachments and the poll, in one answer. Whether each
    // image the body places is attached needs no database; whether it's an image does.
    let placed = match &checked {
        Ok((_, extracted)) => check_placed_attached(&extracted.images, &attachment_ids),
        Err(_) => Ok(()),
    };
    let ((body, extracted), wanted, poll) = match (
        checked,
        placed,
        wanted,
        polls::validate(request.poll.as_ref()),
    ) {
        (Ok(checked), Ok(()), Ok(wanted), Ok(poll)) => (checked, wanted, poll),
        (checked, placed, wanted, poll) => {
            return Err(one_answer(
                [checked.err(), placed.err(), wanted.err(), poll.err()]
                    .into_iter()
                    .flatten(),
            ));
        }
    };
    state
        .rate_limiter()
        .check(&[(Limit::Create, rate_limit::user_key(auth.user.id))])?;

    let mut tx = auth.db.begin().await?;
    let (group, facts, actor) = groups::lock_visible(&mut tx, &auth, &id).await?;
    policy::post(&facts, &actor)?;
    // A request with the same key may have posted while this one queued for the group's lock:
    // it's a replay, and must be answered as one before its attachments look taken.
    if let Some(key) = key.as_deref() {
        match posted_with(&mut tx, &state, &auth, key, &asked).await? {
            Earlier::Same(post) => return Ok((StatusCode::OK, Json(post)).into_response()),
            Earlier::Different => return Err(reused_key()),
            Earlier::Nothing => {}
        }
    }
    let listed = attach::check_uploads(&mut tx, auth.user.id, None, &wanted).await?;
    check_placed_images_only(&extracted.images, &listed)?;
    let preview_off = request.link_preview == Some(false);
    let preview_url = link_previews::preview_url(
        &extracted.links,
        !wanted.is_empty(),
        request.poll.is_some(),
        preview_off,
    );
    let inserted: Option<Uuid> = sqlx::query_scalar(
        "insert into posts (id, group_id, author_id, body, plain_text, image_text, \
             idempotency_key, link_preview_url, link_preview_off) \
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9) \
         on conflict (author_id, idempotency_key) do nothing \
         returning id",
    )
    .bind(Uuid::now_v7())
    .bind(group.id)
    .bind(auth.user.id)
    .bind(&body)
    .bind(search::stored_text(&extracted.plain_text))
    .bind(image_text(
        &extracted.images,
        listed.iter().map(|attachment| attachment.alt_text.as_str()),
    ))
    .bind(key.as_deref())
    .bind(&preview_url)
    .bind(preview_off)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(post_id) = inserted else {
        // A request with the same key got there first, to another group: one to this group
        // would have been found under the lock. It's read on this transaction's connection,
        // which is then given up.
        let key = key.as_deref().unwrap_or_default();
        let earlier = posted_with(&mut tx, &state, &auth, key, &asked).await?;
        tx.rollback().await?;
        return match earlier {
            Earlier::Same(post) => Ok((StatusCode::OK, Json(post)).into_response()),
            Earlier::Different => Err(reused_key()),
            Earlier::Nothing => Err(anyhow::anyhow!("the post with this key vanished").into()),
        };
    };
    attach::replace(&mut tx, post_id, &wanted).await?;
    polls::create(&mut tx, post_id, poll.as_ref()).await?;
    save_extracted(&mut tx, post_id, group.id, auth.user.id, &extracted).await?;
    // Its author follows it, to hear about its comments.
    post_settings::follow_automatically(&mut tx, post_id, auth.user.id).await?;
    let fetching = match &preview_url {
        Some(url) => {
            link_previews::request_fetch(&mut tx, &state, url, auth.user.id, post_id).await?
        }
        None => false,
    };
    sqlx::query("update groups set last_post_at = now() where id = $1")
        .bind(group.id)
        .execute(&mut *tx)
        .await?;
    let created = Change::PostCreated {
        post_id,
        author_id: auth.user.id,
    };
    realtime::emit(&mut tx, [(Scope::Group(group.id), created)]).await?;
    let row = load(&mut *tx, post_id, auth.user.id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("a new post vanished"))?;
    let post = into_post(&mut tx, &state, row, &auth.user).await?;
    tx.commit().await?;
    state.realtime().wake();
    if fetching {
        state.jobs().wake();
    }
    Ok((StatusCode::CREATED, Json(post)).into_response())
}

/// A post
///
/// A post the caller may read: any in open groups, and in closed and secret groups they're a
/// member of; the organisation's owners and admins read them in every group (opening one in a
/// secret group they aren't in is audited: `group.read_as_org_admin`, at most once an hour per
/// group). One a moderator removed answers `410 content_removed` to those who could read it, so
/// they can show that it was removed; to everyone else it's `not_found`, as a deleted post is.
#[utoipa::path(
    get,
    path = "/v1/posts/{id}",
    tag = "posts",
    operation_id = "getPost",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    responses(
        (status = 200, description = "The post.", body = Post),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: a closed group the caller isn't in, unless they're an owner or admin of the organisation.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such post, deleted, or in a secret group the caller isn't in (and isn't an owner or admin of the organisation).", body = Problem, content_type = "application/problem+json"),
        (status = 410, description = "`content_removed`: a moderator removed it.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn get(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<Post>, ApiError> {
    let id: Uuid = id.parse().map_err(|_| ApiError::NotFound)?;
    let mut conn = auth.db.acquire().await?;
    let post = load(&mut *conn, id, auth.user.id)
        .await?
        .ok_or(ApiError::NotFound)?;
    if post.removed_by_moderator {
        let readable = policy::read_posts(&post.facts(), &post.actor(&auth.user)?).is_ok();
        return Err(if readable {
            ApiError::ContentRemoved("post")
        } else {
            ApiError::NotFound
        });
    }
    post.readable_by(&auth.user)?;
    let target = post.target(&auth.user)?;
    let shown = into_post(&mut conn, &state, post, &auth.user).await?;
    drop(conn);
    groups::audit_reading(&auth, target.group_id, &target.facts, &target.actor).await;
    Ok(Json(shown))
}

/// Edit a post
///
/// Changes a post's body, attachments or link preview setting; the earlier body is kept. For its
/// author, unless the group is archived (`group_archived`). Send at least one field.
/// `attachments` replaces the whole list: the post's own attachments and the author's
/// unattached uploads, in display order; those left out are detached. The body may be empty
/// while the post has attachments. `linkPreview: false` turns the link preview off until it's
/// turned on again with `true`. 30 edits a minute per person.
#[utoipa::path(
    patch,
    path = "/v1/posts/{id}",
    tag = "posts",
    operation_id = "updatePost",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    request_body = UpdatePostRequest,
    responses(
        (status = 200, description = "The edited post.", body = Post),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not the author.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`group_archived`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: the body, attachments, a `poll`, or no field at all.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn update(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    ApiJson(request): ApiJson<UpdatePostRequest>,
) -> Result<Json<Post>, ApiError> {
    if request.body.is_none() && request.attachments.is_none() && request.link_preview.is_none() {
        return Err(ApiError::invalid("body", NOTHING_TO_CHANGE));
    }
    let wanted = request
        .attachments
        .as_deref()
        .map(|inputs| attach::check_list(inputs, false));
    // Whether the body may be empty depends on the attachments it ends up with.
    let checked = match request.body {
        Some(body) => Some(check_body_in_background(body, true).await?),
        None => None,
    };
    let may_edit = |post: &PostRow| -> Result<(), ApiError> {
        let is_author = post.author_id == auth.user.id;
        Ok(policy::edit_post(
            &post.facts(),
            &post.actor(&auth.user)?,
            is_author,
        )?)
    };
    // Whatever is refused is refused before the post's lock, in the usual order (who may edit,
    // then what's wrong with the request, then the rate limit), so only edits that should go
    // through queue for it. The lock's holder decides again on the post as it is then.
    let post_id: Uuid = id.parse().map_err(|_| ApiError::NotFound)?;
    let post = load(&auth.db, post_id, auth.user.id)
        .await?
        .filter(|post| !post.deleted)
        .ok_or(ApiError::NotFound)?;
    may_edit(&post)?;
    let checked = checked.transpose()?;
    let wanted = wanted.transpose()?;
    state
        .rate_limiter()
        .check(&[(Limit::Edit, rate_limit::user_key(auth.user.id))])?;
    let mut tx = auth.db.begin().await?;
    let current = lock_post(&mut tx, &auth, &id, false, may_edit).await?;
    // The post as it will be: its attachments, with their kinds and descriptions, and its body
    // with what it contains. A body the edit keeps is parsed again, once.
    let attachments = match &wanted {
        Some(wanted) => check_new_attachments(&mut tx, &auth, current.id, wanted).await?,
        None => attach::listed(&mut *tx, current.id).await?,
    };
    let body_sent = checked.is_some();
    let (body, extracted) = match checked {
        Some(checked) => checked,
        None => (
            current.body.clone(),
            extract_in_background(current.body.clone()).await?,
        ),
    };
    let has_attachments = !attachments.is_empty();
    if body.is_empty() && !has_attachments {
        return Err(write_something());
    }
    let attachment_ids: Vec<Uuid> = attachments.iter().map(|attachment| attachment.id).collect();
    if body_sent {
        check_placed_attached(&extracted.images, &attachment_ids)?;
        check_placed_images_only(&extracted.images, &attachments)?;
    } else if wanted.is_some() {
        let before = attach::listed(&mut *tx, current.id).await?;
        check_placed_kept(&extracted.images, &before, &attachment_ids)?;
    }

    let images_say = image_text(
        &extracted.images,
        attachments
            .iter()
            .map(|attachment| attachment.alt_text.as_str()),
    );

    let mut edited = false;
    if body_sent && body != current.body {
        sqlx::query(
            "insert into post_revisions (id, post_id, body, edited_by) values ($1, $2, $3, $4)",
        )
        .bind(Uuid::now_v7())
        .bind(current.id)
        .bind(&current.body)
        .bind(auth.user.id)
        .execute(&mut *tx)
        .await?;
        sqlx::query("update posts set body = $2, plain_text = $3, image_text = $4 where id = $1")
            .bind(current.id)
            .bind(&body)
            .bind(search::stored_text(&extracted.plain_text))
            .bind(&images_say)
            .execute(&mut *tx)
            .await?;
        save_extracted(
            &mut tx,
            current.id,
            current.group_id,
            auth.user.id,
            &extracted,
        )
        .await?;
        edited = true;
    }
    if let Some(wanted) = &wanted {
        edited |= attach::replace(&mut tx, current.id, wanted).await?;
    }
    if body_sent || wanted.is_some() {
        // What the images say changes with their descriptions too. Written with the body when it
        // changed, so then this matches nothing.
        sqlx::query("update posts set image_text = $2 where id = $1 and image_text <> $2")
            .bind(current.id)
            .bind(&images_say)
            .execute(&mut *tx)
            .await?;
    }
    if edited {
        sqlx::query("update posts set edited_at = now() where id = $1")
            .bind(current.id)
            .execute(&mut *tx)
            .await?;
    }

    let preview_off = request
        .link_preview
        .map_or(current.link_preview_off, |on| !on);
    let preview_url = link_previews::preview_url(
        &extracted.links,
        has_attachments,
        polls::exists(&mut *tx, current.id).await?,
        preview_off,
    );
    let preview_changed =
        preview_url != current.link_preview_url || preview_off != current.link_preview_off;
    if preview_changed {
        sqlx::query("update posts set link_preview_url = $2, link_preview_off = $3 where id = $1")
            .bind(current.id)
            .bind(&preview_url)
            .bind(preview_off)
            .execute(&mut *tx)
            .await?;
    }
    let fetching = match &preview_url {
        Some(url) => {
            link_previews::request_fetch(&mut tx, &state, url, auth.user.id, current.id).await?
        }
        None => false,
    };
    if edited || preview_changed {
        let updated = Change::PostUpdated {
            post_id: current.id,
        };
        realtime::emit(&mut tx, [(Scope::Group(current.group_id), updated)]).await?;
    }
    tx.commit().await?;
    state.realtime().wake();
    if fetching {
        state.jobs().wake();
    }
    Ok(Json(written(&state, &auth, current.id).await?))
}

/// What a stored body contains, for an edit that keeps it. Parsing is CPU work, so it's done on
/// a blocking thread.
async fn extract_in_background(body: String) -> Result<Extracted, ApiError> {
    tokio::task::spawn_blocking(move || content::extract(&body))
        .await
        .map_err(|error| ApiError::Internal(anyhow::Error::new(error)))
}

/// Checks the attachments an edit asks `post` to have: a poll post takes none, and each must be
/// one of the post's own or an unattached upload of the author's. Returns them with their kinds.
async fn check_new_attachments(
    conn: &mut PgConnection,
    auth: &AuthSession,
    post: Uuid,
    wanted: &[Wanted],
) -> Result<Vec<attach::Listed>, ApiError> {
    if !wanted.is_empty() && polls::exists(&mut *conn, post).await? {
        return Err(ApiError::invalid(
            "attachments",
            "A post with a poll can't have attachments.",
        ));
    }
    attach::check_uploads(conn, auth.user.id, Some(post), wanted).await
}

/// Delete a post
///
/// Deletes a post for everyone. For its author while they can see the group (even after
/// leaving a closed group), and the group's admins and moderators; deleting someone else's post
/// is audited. A live announcement of the post ends with it (audited as `announcement.ended`),
/// and it leaves everyone's Saved list.
#[utoipa::path(
    delete,
    path = "/v1/posts/{id}",
    tag = "posts",
    operation_id = "deletePost",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    responses(
        (status = 204, description = "Deleted."),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn delete(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let mut tx = auth.db.begin().await?;
    let post = lock_post(&mut tx, &auth, &id, false, |post| {
        let is_author = post.author_id == auth.user.id;
        Ok(policy::delete_post(
            &post.facts(),
            &post.actor(&auth.user)?,
            is_author,
        )?)
    })
    .await?;
    let is_author = post.author_id == auth.user.id;
    // Taking down someone else's post is moderation, and counts as moderation does.
    let limit = if is_author {
        Limit::Edit
    } else {
        Limit::Moderate
    };
    state
        .rate_limiter()
        .check(&[(limit, rate_limit::user_key(auth.user.id))])?;
    delete_for_everyone(
        &mut tx,
        Deletion {
            post: post.id,
            group: post.group_id,
            by: auth.user.id,
            ip: auth.meta.ip,
            removed_by_moderator: false,
        },
    )
    .await?;
    if !is_author {
        audit::record(
            &mut tx,
            audit::Entry {
                actor: Some(auth.user.id),
                action: Action::PostRemoved,
                target_id: Some(post.id),
                details: json!({"groupId": post.group_id, "authorId": post.author_id}),
                ip: auth.meta.ip,
            },
        )
        .await?;
    }
    tx.commit().await?;
    state.realtime().wake();
    Ok(StatusCode::NO_CONTENT)
}

/// A post being deleted for everyone.
pub(crate) struct Deletion {
    pub post: Uuid,
    pub group: Uuid,
    /// Who deletes it: its author, a group's admin or moderator, or a moderator deciding reports.
    pub by: Uuid,
    pub ip: Option<std::net::IpAddr>,
    /// A moderator removed it after reports (Eltanin): its address then says so.
    pub removed_by_moderator: bool,
}

/// Deletes a post for everyone, the one way posts are deleted: a live announcement of it ends
/// (on the record), its hashtags stop counting, and whoever can read its group hears
/// `post.deleted`. Call it holding the post's row. Auditing someone else's deletion is the
/// caller's.
pub(crate) async fn delete_for_everyone(
    conn: &mut PgConnection,
    deletion: Deletion,
) -> Result<(), ApiError> {
    let Deletion {
        post,
        group,
        by,
        ip,
        removed_by_moderator,
    } = deletion;
    // A live announcement of the post ends with it, on the record.
    announcements::end_with_post(&mut *conn, post, by, ip).await?;
    sqlx::query(
        "update posts set deleted_at = now(), deleted_by = $2, removed_by_moderator = $3 \
         where id = $1",
    )
    .bind(post)
    .bind(by)
    .bind(removed_by_moderator)
    .execute(&mut *conn)
    .await?;
    // Its hashtags stay with it, for moderation, but no longer count.
    let tags: Vec<String> = sqlx::query_scalar("select tag from post_hashtags where post_id = $1")
        .bind(post)
        .fetch_all(&mut *conn)
        .await?;
    count_hashtags(&mut *conn, group, &[], &tags).await?;
    // Everyone's saves of it and subscriptions to it go: it can't come back.
    post_settings::forget_post(&mut *conn, post).await?;
    let deleted = Change::PostDeleted { post_id: post };
    realtime::emit(&mut *conn, [(Scope::Group(group), deleted)]).await?;
    Ok(())
}

/// Pin a post
///
/// Pins a post to the top of its group. For the group's admins and moderators; a group can
/// have at most 3 pinned posts (`pin_limit`). Pinning a pinned post changes nothing.
#[utoipa::path(
    post,
    path = "/v1/posts/{id}/pin",
    tag = "posts",
    operation_id = "pinPost",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    responses(
        (status = 200, description = "The pinned post.", body = Post),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`pin_limit`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn pin(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<Post>, ApiError> {
    set_pinned(&state, auth, &id, true).await
}

/// Unpin a post
///
/// For the group's admins and moderators. Unpinning a post that isn't pinned changes nothing.
#[utoipa::path(
    delete,
    path = "/v1/posts/{id}/pin",
    tag = "posts",
    operation_id = "unpinPost",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The post's ID.")),
    responses(
        (status = 200, description = "The unpinned post.", body = Post),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn unpin(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<Post>, ApiError> {
    set_pinned(&state, auth, &id, false).await
}

async fn set_pinned(
    state: &AppState,
    auth: AuthSession,
    id: &str,
    pin: bool,
) -> Result<Json<Post>, ApiError> {
    let mut tx = auth.db.begin().await?;
    // Locking the group too makes pins in one group happen one at a time, for the limit. Only
    // those who may pin get that far: everyone else is answered before the lock.
    let post = lock_post(&mut tx, &auth, id, true, |post| {
        post.readable_by(&auth.user)?;
        Ok(policy::pin_post(&post.facts(), &post.actor(&auth.user)?)?)
    })
    .await?;
    if post.pinned_at.is_some() != pin {
        if pin {
            let pinned: i64 = sqlx::query_scalar(
                "select count(*) from posts \
                 where group_id = $1 and pinned_at is not null and deleted_at is null",
            )
            .bind(post.group_id)
            .fetch_one(&mut *tx)
            .await?;
            policy::pin_limit(pinned)?;
        }
        state
            .rate_limiter()
            .check(&[(Limit::Edit, rate_limit::user_key(auth.user.id))])?;
        sqlx::query(
            "update posts set pinned_at = case when $2 then now() end, \
                    pinned_by = case when $2 then $3 end \
             where id = $1",
        )
        .bind(post.id)
        .bind(pin)
        .bind(auth.user.id)
        .execute(&mut *tx)
        .await?;
        audit::record(
            &mut tx,
            audit::Entry {
                actor: Some(auth.user.id),
                action: if pin {
                    Action::PostPinned
                } else {
                    Action::PostUnpinned
                },
                target_id: Some(post.id),
                details: json!({"groupId": post.group_id}),
                ip: auth.meta.ip,
            },
        )
        .await?;
        let updated = Change::PostUpdated { post_id: post.id };
        realtime::emit(&mut tx, [(Scope::Group(post.group_id), updated)]).await?;
    }
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(written(state, &auth, post.id).await?))
}

/// The post `id` as `auth`'s person sees it, for the answer to a write of theirs that has just
/// committed: read after the commit, in one snapshot ([`db::READ_SNAPSHOT`]), so its counts and
/// faces agree, as everywhere else a post is read. Read inside the write's own transaction, which
/// is read committed, each statement would see whatever had committed by then, and a reaction
/// landing between the counts and the faces would show in the faces only.
///
/// The cost: the write has committed (and gone out live) before this read, so if the read fails,
/// or the post is deleted or the writer loses access in between, the answer is an error for a
/// write that happened. Retrying is harmless: pinning is idempotent, and an edit with the same
/// body changes nothing (though it counts against the edit limit again).
async fn written(state: &AppState, auth: &AuthSession, id: Uuid) -> Result<Post, ApiError> {
    let mut snapshot = auth.db.begin_with(db::READ_SNAPSHOT).await?;
    let row = load(&mut *snapshot, id, auth.user.id)
        .await?
        .ok_or(ApiError::NotFound)?;
    let post = into_post(&mut snapshot, state, row, &auth.user).await?;
    snapshot.commit().await?;
    Ok(post)
}

#[cfg(test)]
mod tests {
    use axum::http::HeaderValue;

    use super::*;

    fn message(result: Result<(String, Extracted), ApiError>) -> String {
        match result {
            Err(ApiError::Validation(errors)) => {
                assert_eq!(errors[0].field, "body");
                errors[0].message.clone()
            }
            other => panic!("expected validation_failed, got {other:?}"),
        }
    }

    #[test]
    fn refusals_of_several_checks_are_one_answer() {
        let refused = |field: &str| ApiError::invalid(field, "No.");
        match one_answer([refused("body"), refused("attachments"), refused("poll")]) {
            ApiError::Validation(errors) => {
                let fields: Vec<&str> = errors.iter().map(|error| error.field.as_str()).collect();
                assert_eq!(fields, ["body", "attachments", "poll"]);
            }
            other => panic!("expected validation_failed, got {other:?}"),
        }
        assert!(matches!(
            one_answer([refused("body"), ApiError::NotFound, refused("poll")]),
            ApiError::NotFound
        ));
    }

    #[test]
    fn bodies_are_trimmed_with_unix_line_endings() {
        let (body, _) = check_body("  Hello\r\nworld\t!\n\n").unwrap();

        assert_eq!(body, "Hello\nworld\t!");
    }

    #[test]
    fn bodies_hold_1_to_20000_characters() {
        assert_eq!(message(check_body(" \n\t ")), "Write something first.");
        assert!(check_body(&"é".repeat(MAX_BODY)).is_ok());
        assert_eq!(
            message(check_body(&"é".repeat(MAX_BODY + 1))),
            "Use at most 20,000 characters."
        );
    }

    #[test]
    fn bodies_with_nothing_visible_are_empty() {
        for body in [
            "\u{200B}\u{200C}\u{200D}",
            "\u{200E} \u{200F}\n\u{2066}\u{2069}",
            "\u{FEFF}\u{2060}\t\u{00AD}",
            // Hangul fillers.
            "\u{3164}",
            "\u{FFA0}",
            "\u{115F}\u{1160}",
            // The blank Braille pattern.
            "\u{2800}",
            // Tag characters.
            "\u{E0020}",
            "\u{E0062}\u{E0065}\u{E0061}\u{E0063}\u{E006F}\u{E006E}\u{E007F}",
            // The rest of Unicode's default ignorable code points.
            "\u{034F}\u{061C}",
            "\u{17B4}\u{17B5}",
            "\u{180B}\u{180E}\u{180F}",
            "\u{2065}\u{206A}\u{206F}",
            "\u{FFF0}\u{FFF8}",
            "\u{1BCA0}\u{1BCA3}",
            "\u{1D173}\u{1D17A}",
            "\u{E0000}\u{E0001}\u{E0100}\u{E01EF}\u{E0FFF}",
            // Combining marks with nothing to combine with.
            "\u{0301}",
            "\u{0301}\u{0302}\u{0303}",
            " \u{20DD}\n\u{093E}\u{0E31}",
        ] {
            assert_eq!(
                message(check_body(body)),
                "Write something first.",
                "{body:?}"
            );
        }
        for body in [
            "\u{200F}שלום",
            "e\u{0301}",
            "\u{0915}\u{093F}",
            "\u{2801}",
            "\u{2764}\u{FE0F}",
            "한",
            "\u{3164}a",
            "\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}",
        ] {
            assert!(check_body(body).is_ok(), "{body:?}");
        }
    }

    #[test]
    fn bodies_allow_no_control_characters_but_tab_and_newline() {
        for c in [
            '\0', '\u{7}', '\r', '\u{1b}', '\u{1f}', '\u{7f}', '\u{85}', '\u{9f}',
        ] {
            let body = format!("a{c}b");
            assert_eq!(
                message(check_body(&body)),
                "Remove control characters.",
                "U+{:04X}",
                u32::from(c)
            );
        }
        // Right-to-left writers need bidi marks.
        assert!(check_body("שלום \u{200F}world\u{2067}x\u{2069}").is_ok());
    }

    #[test]
    fn bodies_mention_at_most_50_people_and_use_at_most_30_hashtags() {
        let mentions = |n: usize| -> String {
            (0..n)
                .map(|_| format!("@[A](user:{}) ", Uuid::now_v7()))
                .collect()
        };
        let hashtags = |n: usize| -> String { (0..n).map(|i| format!("#tag{i} ")).collect() };

        assert!(check_body(&mentions(50)).is_ok());
        assert_eq!(
            message(check_body(&mentions(51))),
            "Mention at most 50 people in one post."
        );
        assert!(check_body(&hashtags(30)).is_ok());
        assert_eq!(
            message(check_body(&hashtags(31))),
            "Use at most 30 hashtags in one post."
        );
        // Repeats count once.
        assert!(check_body(&"#same ".repeat(40)).is_ok());
    }

    #[test]
    fn lists_and_quotes_nest_at_most_19_levels_deep() {
        let quotes = |depth: usize| format!("{} deep", "> ".repeat(depth));

        assert!(check_body(&quotes(19)).is_ok());
        assert_eq!(
            message(check_body(&quotes(20))),
            "Lists and quotes can nest at most 19 levels deep."
        );
    }

    #[test]
    fn lines_indented_so_the_apps_could_show_them_as_code_are_refused() {
        // markdown-it would show line 2 as code and lose the link definition after it, while
        // CommonMark continues the paragraph.
        assert_eq!(
            message(check_body(
                ">> Hello\n    - there\n[r]: https://a.test \"x\""
            )),
            "Line 2 has extra spaces before a list or quote marker, so it can't be shown \
             reliably. Remove them."
        );
        assert_eq!(
            message(check_body("Intro\n\n> Quote\n>\n> > Hello\n      > x")),
            "Line 6 has extra spaces before a list or quote marker, so it can't be shown \
             reliably. Remove them."
        );
        // A list nested four columns in starts a list item: it isn't ambiguous.
        assert!(check_body("- a\n    - b").is_ok());
        assert!(check_body("> Quote\n\n    code").is_ok());
    }

    #[test]
    fn nesting_too_deep_is_reported_before_an_ambiguous_indent() {
        let body = format!("{}deep\n\n>> Hello\n    - there", "> ".repeat(20));
        let extracted = content::extract(&body);
        assert!(extracted.too_deep);
        assert!(extracted.ambiguous_indent_line.is_some());

        assert_eq!(
            message(check_body(&body)),
            "Lists and quotes can nest at most 19 levels deep."
        );
    }

    const PHOTO: &str = "0190f5a4-1c2d-7e3f-8a9b-0c1d2e3f4a5b";
    const CHART: &str = "0190f5a4-1c2d-7e3f-8a9b-0c1d2e3f4a5c";

    #[test]
    fn posts_place_images_with_short_one_line_descriptions() {
        let (body, extracted) = check_body(&format!(
            "Look:\n![  The new office  ](attachment:{PHOTO})\n![](attachment:{CHART})"
        ))
        .unwrap();

        assert!(body.starts_with("Look:\n!["));
        let alts: Vec<&str> = extracted.images.iter().map(|i| i.alt.as_str()).collect();
        assert_eq!(alts, ["The new office", ""]);
        let longest = "é".repeat(MAX_IMAGE_ALT_TEXT);
        assert!(check_body(&format!("![{longest}](attachment:{PHOTO})")).is_ok());
    }

    #[test]
    fn placed_images_descriptions_are_at_most_300_characters() {
        let long = "é".repeat(MAX_IMAGE_ALT_TEXT + 1);

        assert_eq!(
            message(check_body(&format!(
                "Intro\n\n![Fine](attachment:{CHART})\n\n![{long}](attachment:{PHOTO})"
            ))),
            "Describe each image in the text in at most 300 characters."
        );
    }

    #[test]
    fn placed_images_descriptions_stay_on_one_line_without_invisible_formatting() {
        // Character references can put in what the parser would otherwise turn into spaces.
        for alt in [
            "A\u{202E}god",
            "A&#x202E;god",
            "A\u{200B}dog",
            "A&#10;dog",
            "A\u{2028}dog",
        ] {
            assert_eq!(
                message(check_body(&format!("![{alt}](attachment:{PHOTO})"))),
                "Keep each image's description on one line, without invisible formatting \
                 characters.",
                "{alt:?}"
            );
        }
        // An image in a paragraph's text is its alt text, as any image: not checked as one.
        assert!(check_body(&format!("See ![A\u{202E}god](attachment:{PHOTO}) here")).is_ok());
    }

    #[test]
    fn each_image_is_placed_at_most_once() {
        let upper = PHOTO.to_uppercase();

        assert_eq!(
            message(check_body(&format!(
                "![One](attachment:{PHOTO})\n\nText\n\n![Two](ATTACHMENT:{upper})"
            ))),
            "Each image can be in the text only once."
        );
    }

    fn placing(ids: &[Uuid]) -> Vec<PlacedImage> {
        ids.iter()
            .map(|id| PlacedImage {
                attachment: *id,
                alt: String::new(),
            })
            .collect()
    }

    fn refusal(result: Result<(), ApiError>) -> (String, String) {
        match result {
            Err(ApiError::Validation(errors)) if errors.len() == 1 => {
                (errors[0].field.clone(), errors[0].message.clone())
            }
            other => panic!("expected one validation error, got {other:?}"),
        }
    }

    #[test]
    fn placed_images_are_the_posts_own_images() {
        let (photo, chart, report) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
        let attachments = [
            attach::Listed {
                id: photo,
                kind: AttachmentKind::Image,
                alt_text: String::new(),
            },
            attach::Listed {
                id: report,
                kind: AttachmentKind::File,
                alt_text: String::new(),
            },
        ];

        assert!(check_placed_attached(&placing(&[photo]), &[report, photo]).is_ok());
        assert!(check_placed_attached(&[], &[]).is_ok());
        assert_eq!(
            refusal(check_placed_attached(&placing(&[photo, chart]), &[photo])),
            (
                "body".to_owned(),
                "An image in the text isn't attached to this post. Attach it, or take it out of \
                 the text."
                    .to_owned()
            )
        );
        assert!(check_placed_images_only(&placing(&[photo]), &attachments).is_ok());
        assert_eq!(
            refusal(check_placed_images_only(
                &placing(&[photo, report]),
                &attachments
            )),
            (
                "body".to_owned(),
                "Only images can go in the text. Files stay in the list below the post.".to_owned()
            )
        );
    }

    #[test]
    fn an_edit_of_the_list_alone_keeps_the_images_the_text_places() {
        let (photo, chart, report) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
        let before = [
            attach::Listed {
                id: photo,
                kind: AttachmentKind::Image,
                alt_text: String::new(),
            },
            attach::Listed {
                id: report,
                kind: AttachmentKind::File,
                alt_text: String::new(),
            },
        ];

        assert!(check_placed_kept(&placing(&[photo]), &before, &[photo]).is_ok());
        assert_eq!(
            refusal(check_placed_kept(&placing(&[photo]), &before, &[report])),
            (
                "attachments".to_owned(),
                "An image you removed is still in the text. Take it out of the text too."
                    .to_owned()
            )
        );
        // Placements that never showed an image (in a post written before the checks) don't
        // hold the list back.
        assert!(check_placed_kept(&placing(&[chart, report]), &before, &[]).is_ok());
    }

    #[test]
    fn image_text_is_what_the_images_say_each_once() {
        let images = [
            PlacedImage {
                attachment: Uuid::now_v7(),
                alt: "The lobby".to_owned(),
            },
            PlacedImage {
                attachment: Uuid::now_v7(),
                alt: String::new(),
            },
            PlacedImage {
                attachment: Uuid::now_v7(),
                alt: "A chart".to_owned(),
            },
        ];

        assert_eq!(
            image_text(
                &images,
                ["A chart", "", "The desk", "The lobby", "the desk"]
            ),
            "The lobby\nA chart\nThe desk\nthe desk"
        );
        assert_eq!(image_text(&[], ["", ""]), "");
    }

    #[test]
    fn comments_and_messages_place_no_images() {
        for noun in ["comment", "message"] {
            assert_eq!(
                message(check_markdown(
                    &format!("Look\n![The office](attachment:{PHOTO})"),
                    8_000,
                    noun
                )),
                "Images can only be placed in posts.",
                "{noun}"
            );
            // An image beside text is its alt text there too.
            assert!(check_markdown(&format!("Look ![x](attachment:{PHOTO})"), 8_000, noun).is_ok());
        }
    }

    #[test]
    fn idempotency_keys_are_short_visible_ascii() {
        let with = |values: &[&str]| {
            let mut headers = HeaderMap::new();
            for value in values {
                headers.append(IDEMPOTENCY_KEY, HeaderValue::from_str(value).unwrap());
            }
            idempotency_key(&headers)
        };

        assert_eq!(with(&[]).unwrap(), None);
        assert_eq!(with(&["k-1!~"]).unwrap().as_deref(), Some("k-1!~"));
        assert!(with(&[&"k".repeat(64)]).is_ok());
        for bad in ["", "has space", &"k".repeat(65)] {
            assert!(with(&[bad]).is_err(), "{bad:?}");
        }
        assert!(with(&["a", "b"]).is_err(), "sent twice");
    }
}
