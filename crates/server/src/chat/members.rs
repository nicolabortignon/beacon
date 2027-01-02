//! The people in a conversation: listing them, and, in groups, adding and removing people,
//! changing their roles, and leaving.
//!
//! Group admins add, remove and change roles; anyone leaves. When the last admin leaves, the
//! member there longest becomes admin; when the last member leaves, the conversation is deleted
//! with its messages. Nobody joins or leaves a one-to-one.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use utoipa::ToSchema;
use uuid::Uuid;

use super::{
    ChatRole, ConversationMember, MAX_MEMBERS, MemberRow, Membership, active_people,
    conversation_updated, lock, membership, membership_changed, not_all_active, others, too_many,
};
use crate::AppState;
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::http::{ApiError, ApiJson, Problem};
use crate::policy;

/// Everyone in a conversation.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConversationMembers {
    /// Admins first, then everyone by name.
    pub items: Vec<ConversationMember>,
}

/// Add people to a group conversation.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AddConversationMembersRequest {
    /// Active people; those already in it are skipped. At most 250 people in all.
    pub user_ids: Vec<Uuid>,
    /// `true` shares the chat's history with everyone this adds: they can read what was said
    /// before, as far back as the caller can. Left out or `false`: only the messages sent from
    /// now on. Everyone in the conversation sees which was chosen, and by whom; it can't be
    /// changed afterwards.
    #[serde(default)]
    pub share_history: bool,
}

/// Change someone's role in a group conversation.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChangeConversationRoleRequest {
    pub role: ChatRole,
}

/// Selects [`MemberRow`]s of conversation `$1`, followed by more of the `where` clause, as a
/// literal for `concat!`.
macro_rules! select_members {
    () => {
        concat!(
            "select x.conversation_id, u.id, u.display_name, u.job_title, u.department, \
                    u.photo_media_id, x.role, \
                    case when ",
            super::sql_unsaid_direct!(),
            " then now() else x.joined_at end as joined_at, u.status = 'active' as active, ",
            super::sql_member_history!("x", "ab"),
            " from conversation_members x join users u on u.id = x.user_id \
             join conversations c on c.id = x.conversation_id \
             left join users ab on ab.id = x.added_by \
             where x.conversation_id = $1 "
        )
    };
}

/// Everyone in `conversation`, as `viewer` (a member) reads it: admins first, then by name.
/// Nobody, once `viewer` isn't a member, checked in the same statement.
async fn everyone(
    conn: &mut PgConnection,
    conversation: Uuid,
    viewer: Uuid,
) -> Result<Vec<ConversationMember>, sqlx::Error> {
    let rows: Vec<MemberRow> = sqlx::query_as(concat!(
        select_members!(),
        "and exists (select 1 from conversation_members me \
                     where me.conversation_id = $1 and me.user_id = $2) \
         order by x.role = 'admin' desc, lower(u.display_name), u.id"
    ))
    .bind(conversation)
    .bind(viewer)
    .fetch_all(conn)
    .await?;
    Ok(rows.into_iter().map(MemberRow::into_member).collect())
}

/// `user`'s role in `conversation`, if they're in it.
async fn role_of(
    conn: &mut PgConnection,
    conversation: Uuid,
    user: Uuid,
) -> Result<Option<ChatRole>, ApiError> {
    let role: Option<String> = sqlx::query_scalar(
        "select role from conversation_members where conversation_id = $1 and user_id = $2",
    )
    .bind(conversation)
    .bind(user)
    .fetch_optional(conn)
    .await?;
    role.map(ChatRole::try_from)
        .transpose()
        .map_err(|error| ApiError::Internal(anyhow::anyhow!(error)))
}

/// A member's user ID from a path: anything that isn't one is nobody in the conversation.
fn parse_user(user_id: &str) -> Result<Uuid, ApiError> {
    user_id.parse().map_err(|_| ApiError::NotFound)
}

/// A conversation's people
///
/// Everyone in one of the caller's conversations, admins first, then by name, with who is
/// deactivated (`active: false`).
#[utoipa::path(
    get,
    path = "/v1/conversations/{id}/members",
    tag = "chat",
    operation_id = "listConversationMembers",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The conversation's ID.")),
    responses(
        (status = 200, description = "Everyone in it.", body = ConversationMembers),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such conversation the caller is in.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn list(
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<ConversationMembers>, ApiError> {
    let mut conn = auth.db.acquire().await?;
    let member = membership(&mut *conn, &id, auth.user.id).await?;
    Ok(Json(ConversationMembers {
        items: everyone(&mut conn, member.conversation, auth.user.id).await?,
    }))
}

/// Add people to a group conversation
///
/// Adds active people to a group conversation, as members. For its admins. Those already in it
/// are skipped, and keep what they can read. Newcomers see the messages sent from now on, not the
/// ones before, unless `shareHistory` is `true`: then they can read the chat's history too, as
/// far back as the caller can, arriving already read. Everyone sees the choice, and who made it,
/// in each newcomer's `history` and `addedBy`. Nothing from before is sent to them live: they
/// load it in pages. Each newcomer gets `conversation.membership.changed`, and the members
/// `conversation.updated`. Shares the limit on editing: 30 a minute per person.
#[utoipa::path(
    post,
    path = "/v1/conversations/{id}/members",
    tag = "chat",
    operation_id = "addConversationMembers",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The conversation's ID.")),
    request_body = AddConversationMembersRequest,
    responses(
        (status = 200, description = "Everyone in it now.", body = ConversationMembers),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an admin, or a one-to-one.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such conversation the caller is in.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: `userIds` empty, naming someone who isn't an active person, or past 250 people in all; `shareHistory` not a boolean.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn add(
    State(state): State<AppState>,
    auth: AuthSession,
    Path(id): Path<String>,
    ApiJson(request): ApiJson<AddConversationMembersRequest>,
) -> Result<Json<ConversationMembers>, ApiError> {
    let mut tx = auth.db.begin().await?;
    let member = lock(&mut tx, &id, auth.user.id).await?;
    policy::manage_conversation_members(member.kind, Some(member.role))?;
    let asked = others(&request.user_ids, auth.user.id);
    if asked.is_empty() {
        return Err(ApiError::invalid("userIds", "Add at least one person."));
    }
    if asked.len() >= MAX_MEMBERS {
        return Err(too_many("userIds"));
    }
    state
        .rate_limiter()
        .check(&[(Limit::Edit, rate_limit::user_key(auth.user.id))])?;
    let already: Vec<Uuid> = sqlx::query_scalar(
        "select user_id from conversation_members where conversation_id = $1 and user_id = any($2)",
    )
    .bind(member.conversation)
    .bind(&asked)
    .fetch_all(&mut *tx)
    .await?;
    let newcomers: Vec<Uuid> = asked
        .into_iter()
        .filter(|id| !already.contains(id))
        .collect();
    if !newcomers.is_empty() {
        if active_people(&mut tx, &newcomers).await?.len() != newcomers.len() {
            return Err(not_all_active("userIds"));
        }
        let count: i64 = sqlx::query_scalar(
            "select count(*) from conversation_members where conversation_id = $1",
        )
        .bind(member.conversation)
        .fetch_one(&mut *tx)
        .await?;
        let total = usize::try_from(count).unwrap_or(usize::MAX) + newcomers.len();
        if total > MAX_MEMBERS {
            return Err(too_many("userIds"));
        }
        // They join now, and have read everything so far: the conversation's row is locked, so
        // no message is numbered meanwhile. Their history starts there too, or, shared, where
        // the caller's does. Someone coming back to a history shared with them has their newest
        // message in it (among the last 1,000) for their receipt.
        let (history_from, history) =
            policy::newcomer_history(request.share_history, member.history_from, member.last_seq);
        sqlx::query(
            "with recent as ( \
                 select author_id, max(seq) as seq from ( \
                     select seq, author_id, deleted_at from chat_messages \
                     where conversation_id = $1 order by seq desc limit $7) r \
                 where deleted_at is null and seq > $2 group by author_id) \
             insert into conversation_members \
                 (conversation_id, user_id, role, history_from, joined_seq, last_read_seq, \
                  history, added_by, last_sent_seq) \
             select $1, person, 'member', $2, $3, $3, $4, $5, coalesce(recent.seq, 0) \
             from unnest($6::uuid[]) as person left join recent on recent.author_id = person \
             order by person",
        )
        .bind(member.conversation)
        .bind(history_from)
        .bind(member.last_seq)
        .bind(history.as_str())
        .bind(auth.user.id)
        .bind(&newcomers)
        .bind(super::receipts::RECENT_MESSAGES)
        .execute(&mut *tx)
        .await?;
        membership_changed(
            &mut tx,
            member.conversation,
            &newcomers,
            Some(ChatRole::Member),
        )
        .await?;
        conversation_updated(&mut tx, member.conversation).await?;
    }
    let items = everyone(&mut tx, member.conversation, auth.user.id).await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(ConversationMembers { items }))
}

/// Change someone's role in a group conversation
///
/// Makes someone in a group conversation an admin or a member. For its admins. The last admin
/// can't make themselves a member (`last_admin`). The person gets
/// `conversation.membership.changed`, and the members `conversation.updated`. Shares the limit
/// on editing: 30 a minute per person.
#[utoipa::path(
    patch,
    path = "/v1/conversations/{id}/members/{userId}",
    tag = "chat",
    operation_id = "changeConversationRole",
    security(("session" = []), ("bearer" = [])),
    params(
        ("id" = Uuid, Path, description = "The conversation's ID."),
        ("userId" = Uuid, Path, description = "The member's user ID."),
    ),
    request_body = ChangeConversationRoleRequest,
    responses(
        (status = 200, description = "The member, with their role now.", body = ConversationMember),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an admin, or a one-to-one.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such conversation the caller is in, or nobody with this ID in it.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`last_admin`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: not a role.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn change_role(
    State(state): State<AppState>,
    auth: AuthSession,
    Path((id, user_id)): Path<(String, String)>,
    ApiJson(request): ApiJson<ChangeConversationRoleRequest>,
) -> Result<Json<ConversationMember>, ApiError> {
    let mut tx = auth.db.begin().await?;
    let member = lock(&mut tx, &id, auth.user.id).await?;
    policy::manage_conversation_members(member.kind, Some(member.role))?;
    let user = parse_user(&user_id)?;
    let from = role_of(&mut tx, member.conversation, user)
        .await?
        .ok_or(ApiError::NotFound)?;
    // Only active admins count: a group whose other admins are all deactivated would be left
    // with nobody to run it.
    let other_admins: i64 = sqlx::query_scalar(
        "select count(*) from conversation_members x join users u on u.id = x.user_id \
         where x.conversation_id = $1 and x.role = 'admin' and x.user_id <> $2 \
           and u.status = 'active'",
    )
    .bind(member.conversation)
    .bind(user)
    .fetch_one(&mut *tx)
    .await?;
    policy::keep_a_conversation_admin(from, request.role, other_admins)?;
    state
        .rate_limiter()
        .check(&[(Limit::Edit, rate_limit::user_key(auth.user.id))])?;
    if from != request.role {
        sqlx::query(
            "update conversation_members set role = $3 where conversation_id = $1 and user_id = $2",
        )
        .bind(member.conversation)
        .bind(user)
        .bind(request.role.as_str())
        .execute(&mut *tx)
        .await?;
        membership_changed(&mut tx, member.conversation, &[user], Some(request.role)).await?;
        conversation_updated(&mut tx, member.conversation).await?;
    }
    let row: MemberRow = sqlx::query_as(concat!(select_members!(), "and x.user_id = $2"))
        .bind(member.conversation)
        .bind(user)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    state.realtime().wake();
    Ok(Json(row.into_member()))
}

/// Leave a group conversation, or remove someone
///
/// With the caller's own ID: leaves a group conversation, which anyone in it can do. When the
/// last admin leaves, the person there longest becomes admin; when the last person leaves, the
/// conversation is deleted with its messages. With someone else's: removes them, for its
/// admins. Either way they get `conversation.membership.changed` (with `role: null`) and hear
/// nothing more of it; the others get `conversation.updated`. Nobody leaves a one-to-one.
/// Removing shares the limit on editing (30 a minute per person); leaving isn't limited.
#[utoipa::path(
    delete,
    path = "/v1/conversations/{id}/members/{userId}",
    tag = "chat",
    operation_id = "removeConversationMember",
    security(("session" = []), ("bearer" = [])),
    params(
        ("id" = Uuid, Path, description = "The conversation's ID."),
        ("userId" = Uuid, Path, description = "The member's user ID: the caller's own to leave."),
    ),
    responses(
        (status = 204, description = "Left, or removed."),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: removing someone without being an admin, or a one-to-one.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: no such conversation the caller is in, or nobody with this ID in it.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn remove(
    State(state): State<AppState>,
    auth: AuthSession,
    Path((id, user_id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let mut tx = auth.db.begin().await?;
    let member = lock(&mut tx, &id, auth.user.id).await?;
    let user = parse_user(&user_id).or_else(|not_found| {
        // Only those who could remove someone learn that nobody has this ID.
        policy::manage_conversation_members(member.kind, Some(member.role))?;
        Err(not_found)
    })?;
    if user == auth.user.id {
        policy::leave_conversation(member.kind, Some(member.role))?;
        leave(&mut tx, &member, user).await?;
    } else {
        policy::manage_conversation_members(member.kind, Some(member.role))?;
        role_of(&mut tx, member.conversation, user)
            .await?
            .ok_or(ApiError::NotFound)?;
        state
            .rate_limiter()
            .check(&[(Limit::Edit, rate_limit::user_key(auth.user.id))])?;
        sqlx::query("delete from conversation_members where conversation_id = $1 and user_id = $2")
            .bind(member.conversation)
            .bind(user)
            .execute(&mut *tx)
            .await?;
        membership_changed(&mut tx, member.conversation, &[user], None).await?;
        conversation_updated(&mut tx, member.conversation).await?;
    }
    tx.commit().await?;
    state.realtime().wake();
    Ok(StatusCode::NO_CONTENT)
}

/// `user` leaves the conversation `member` locked: the last admin hands the role to whoever has
/// been there longest, and the last person deletes it.
async fn leave(conn: &mut PgConnection, member: &Membership, user: Uuid) -> Result<(), ApiError> {
    sqlx::query("delete from conversation_members where conversation_id = $1 and user_id = $2")
        .bind(member.conversation)
        .bind(user)
        .execute(&mut *conn)
        .await?;
    membership_changed(conn, member.conversation, &[user], None).await?;
    let left: i64 =
        sqlx::query_scalar("select count(*) from conversation_members where conversation_id = $1")
            .bind(member.conversation)
            .fetch_one(&mut *conn)
            .await?;
    if left == 0 {
        // Nobody could ever read it again. Its members and messages go with it.
        sqlx::query("delete from conversations where id = $1")
            .bind(member.conversation)
            .execute(&mut *conn)
            .await?;
        return Ok(());
    }
    if let Some(heir) = hand_on_admin(conn, member.conversation).await? {
        membership_changed(conn, member.conversation, &[heir], Some(ChatRole::Admin)).await?;
    }
    conversation_updated(conn, member.conversation).await?;
    Ok(())
}

/// Hands on the admin role in every group conversation whose last active admin was `user`, whom
/// the transaction on `conn` has just deactivated: to the active member there longest, with the
/// usual events. Locks those conversations first, in ID order, as chat writes do. Returns how
/// many conversations got a new admin.
pub(crate) async fn hand_on_admin_roles_of(
    conn: &mut PgConnection,
    user: Uuid,
) -> Result<u64, sqlx::Error> {
    let conversations: Vec<Uuid> = sqlx::query_scalar(
        "select c.id from conversations c \
         join conversation_members m on m.conversation_id = c.id \
         where m.user_id = $1 and m.role = 'admin' and c.kind = 'group' \
         order by c.id for update of c",
    )
    .bind(user)
    .fetch_all(&mut *conn)
    .await?;
    let mut handed_on = 0;
    for conversation in conversations {
        // Nobody else in it is active: the role stays where it is.
        if let Some(heir) = hand_on_admin(conn, conversation).await?
            && heir != user
        {
            membership_changed(conn, conversation, &[heir], Some(ChatRole::Admin)).await?;
            conversation_updated(conn, conversation).await?;
            handed_on += 1;
        }
    }
    Ok(handed_on)
}

/// Makes the person who has been in `conversation` longest its admin, preferring active people,
/// if it has no active admin, returning who that is. (Someone deactivated gets it only when
/// nobody in it is active.)
pub(crate) async fn hand_on_admin(
    conn: &mut PgConnection,
    conversation: Uuid,
) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "update conversation_members set role = 'admin' \
         where conversation_id = $1 \
           and user_id = (select x.user_id from conversation_members x \
                          join users u on u.id = x.user_id \
                          where x.conversation_id = $1 \
                          order by u.status = 'active' desc, x.joined_at, x.user_id limit 1) \
           and not exists (select 1 from conversation_members x \
                           join users u on u.id = x.user_id \
                           where x.conversation_id = $1 and x.role = 'admin' \
                             and u.status = 'active') \
         returning user_id",
    )
    .bind(conversation)
    .fetch_optional(conn)
    .await
}
