//! Removing sample data, exactly: everything sample goes, and no real row changes but for the
//! ones the rules name (see the plan's "Removing").
//!
//! One transaction. It first locks what's going in the order other writers take rows (groups,
//! then posts, then comments, then conversations, then people), so a request adding to a sample
//! post, group or conversation either commits first, and its row is removed too, or waits and then
//! finds it gone.
//!
//! Photos: sample people's photos (current, or removed by an admin) go with them. The transaction
//! only lets go of them (no longer theirs, detached so nothing serves them, and due for purging):
//! a change of no size, so it never holds `media_totals`' one row, which every media row added or
//! deleted on the instance updates, for the seconds until its commit. Their rows are deleted once
//! it has committed, a few hundred a statement, then their files, as the clean-up deletes rows and
//! then files, so no row ever points at deleted files; if that fails, or the server stops first,
//! the hourly clean-up purges them. Each person's files are their own (links, in a local store),
//! so deleting them leaves everyone else's photo whole.
//!
//! Chats: sample conversations go whole, and so do one-to-ones with a sample person (both
//! people's messages, whose attachments a trigger marks for purging); sample people's
//! memberships, messages and reactions leave other group conversations (real replies to their
//! messages keep their text and lose the quote), a group left with nobody real in it goes, and one
//! whose admin went gets the person there longest as admin (the one real row removal changes).
//! Real people in chats that go or change are told over the realtime stream, with
//! `message.deleted` for each sample message that leaves a chat that stays, and
//! `message.reactions.changed` for each real message there that loses sample reactions.

use anyhow::Context;
use serde::Serialize;
use serde_json::json;
use sqlx::{AssertSqlSafe, Connection, PgConnection, Postgres, Transaction};
use time::OffsetDateTime;
use uuid::Uuid;

use super::{Progress, Requester, SampleDataCounts, photos};
use crate::audit::{self, Action};
use crate::chat::ChatRole;
use crate::media::Media;
use crate::realtime::{self, Change, Scope};

/// Why removing stopped before deleting anything: something real the owner has to put right
/// first. Its text is the status message.
#[derive(Debug)]
pub(super) struct Refusal(String);

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Refusal {}

/// What removing found and deleted.
struct Doomed {
    groups: Vec<Uuid>,
    posts: Vec<Uuid>,
    comments: Vec<Uuid>,
    /// Sample conversations, one-to-ones with sample people, and groups sample people are in.
    conversations: Vec<Uuid>,
    people: Vec<Uuid>,
}

/// What went: rows by sample people, and rows by real people (what they added to sample posts
/// and inside sample groups), counted apart, and sample people's photos, let go of for deleting
/// after the commit.
#[derive(Default)]
struct Removed {
    sample: SampleDataCounts,
    real: SampleDataCounts,
    photos: Vec<Uuid>,
}

/// The real posts and comments the audit entry names, in ID order.
const NAMED: i64 = 500;

/// A real post or comment that went, for the audit entry.
#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Authored {
    id: Uuid,
    author_id: Uuid,
}

/// Removes everything sample, audits it as `requester`'s, and clears the status, all in one
/// transaction on `conn` (the run's connection), then deletes sample people's photos, rows and
/// files from `media`.
pub(super) async fn remove(
    conn: &mut PgConnection,
    progress: &mut Progress,
    requester: Requester,
    media: Option<&Media>,
) -> anyhow::Result<()> {
    let mut tx = conn.begin().await?;
    let doomed = lock_what_goes(&mut tx).await?;
    refuse_real_reports(&mut tx, &doomed).await?;
    let real_posts = real_ones(&mut tx, "posts", &doomed.posts, &doomed.people).await?;
    let real_comments = real_ones(&mut tx, "comments", &doomed.comments, &doomed.people).await?;
    let hashtag_changes = hashtag_changes(&mut tx, &doomed).await?;
    progress.set(None, 10).await;
    let removed = delete_everything(&mut tx, &doomed, progress).await?;
    // Last, as adding does, so the count rows of groups that stay (Everyone's, say) are locked
    // only for the moment before the commit.
    uncount_hashtags(&mut tx, hashtag_changes).await?;
    // Real people's posts and comments go too (inside sample groups, and on sample posts): the
    // entry counts them apart and names them, so what went can be told to whoever wrote it.
    let more_posts = removed.real.posts - len(&real_posts);
    let more_comments = removed.real.comments - len(&real_comments);
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(requester.user),
            action: Action::SampleDataRemoved,
            target_id: None,
            details: json!({
                "sample": removed.sample,
                "real": removed.real,
                "realPosts": {"items": real_posts, "more": more_posts},
                "realComments": {"items": real_comments, "more": more_comments},
                "photos": removed.photos.len(),
            }),
            ip: requester.ip,
        },
    )
    .await?;
    sqlx::query("delete from sample_data")
        .execute(&mut *tx)
        .await?;
    tx.commit().await.context("committing the removal")?;
    match media {
        Some(media) => photos::purge(conn, media, &removed.photos).await,
        None if !removed.photos.is_empty() => {
            tracing::warn!("no media store, so sample people's photos are left to the clean-up");
        }
        None => {}
    }
    Ok(())
}

/// Locks, and lists, what's going: sample groups; posts written by sample people anywhere or
/// inside sample groups; comments on those posts, comments by sample people anywhere and their
/// replies; and the sample people.
async fn lock_what_goes(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<Doomed> {
    let groups: Vec<Uuid> =
        sqlx::query_scalar("select id from groups where is_sample order by id for update")
            .fetch_all(&mut **tx)
            .await?;
    let posts: Vec<Uuid> = sqlx::query_scalar(
        "select p.id from posts p \
         where p.group_id = any($1) \
            or p.author_id in (select id from users where is_sample) \
         order by p.id for update",
    )
    .bind(&groups)
    .fetch_all(&mut **tx)
    .await?;
    let comments: Vec<Uuid> = sqlx::query_scalar(
        "select c.id from comments c \
         where c.post_id = any($1) \
            or c.author_id in (select id from users where is_sample) \
            or c.parent_id in ( \
                select s.id from comments s \
                where s.author_id in (select id from users where is_sample)) \
         order by c.id for update",
    )
    .bind(&posts)
    .fetch_all(&mut **tx)
    .await?;
    let conversations: Vec<Uuid> = sqlx::query_scalar(
        "select c.id from conversations c \
         where c.is_sample \
            or c.direct_low in (select id from users where is_sample) \
            or c.direct_high in (select id from users where is_sample) \
            or exists (select 1 from conversation_members m join users u on u.id = m.user_id \
                       where m.conversation_id = c.id and u.is_sample) \
         order by c.id for update",
    )
    .fetch_all(&mut **tx)
    .await?;
    let people: Vec<Uuid> =
        sqlx::query_scalar("select id from users where is_sample order by id for update")
            .fetch_all(&mut **tx)
            .await?;
    Ok(Doomed {
        groups,
        posts,
        comments,
        conversations,
        people,
    })
}

/// Refuses while real people report to sample people: deleting their managers would change
/// their rows (the key sets `manager_id` to null). Nothing writes reporting lines yet, but a
/// directory sync might. The sample people are locked, so no new line can point at them.
async fn refuse_real_reports(
    tx: &mut Transaction<'_, Postgres>,
    doomed: &Doomed,
) -> anyhow::Result<()> {
    let reporting: i64 = sqlx::query_scalar(
        "select count(*) from users where manager_id = any($1) and not is_sample",
    )
    .bind(&doomed.people)
    .fetch_one(&mut **tx)
    .await?;
    let message = match reporting {
        0 => return Ok(()),
        1 => "Nothing was removed: 1 real person reports to a sample person. Give them another \
              manager, then remove sample data again."
            .to_owned(),
        n => format!(
            "Nothing was removed: {n} real people report to sample people. Give them other \
             managers, then remove sample data again."
        ),
    };
    Err(Refusal(message).into())
}

fn len(items: &[Authored]) -> i64 {
    i64::try_from(items.len()).unwrap_or(i64::MAX)
}

/// The first of `ids` (rows of `table`, posts or comments) that real people wrote, up to
/// [`NAMED`], in ID order. Real people are everyone but the sample `people` (all of them), which
/// needs no join to `users` (see [`counted`]).
async fn real_ones(
    tx: &mut Transaction<'_, Postgres>,
    table: &'static str,
    ids: &[Uuid],
    people: &[Uuid],
) -> Result<Vec<Authored>, sqlx::Error> {
    // `table` is one of two names written here, never input.
    sqlx::query_as(AssertSqlSafe(format!(
        "select t.id, t.author_id from {table} t \
         where t.id = any($1) and not t.author_id = any($2) order by t.id limit $3"
    )))
    .bind(ids)
    .bind(people)
    .bind(NAMED)
    .fetch_all(&mut **tx)
    .await
}

/// Runs `sql`, a `delete … returning` the person each row was by as `by`, with `$1` the
/// comments, `$2` the posts and `$3` the people going, and counts the rows it deleted by sample
/// and by real people.
async fn delete_by(
    tx: &mut Transaction<'_, Postgres>,
    doomed: &Doomed,
    sql: &'static str,
) -> Result<(i64, i64), sqlx::Error> {
    // `sql` is one of the statements written here, never input.
    sqlx::query_as(AssertSqlSafe(counted(sql)))
        .bind(&doomed.comments)
        .bind(&doomed.posts)
        .bind(&doomed.people)
        .fetch_one(&mut **tx)
        .await
}

/// [`delete_by`]'s statement: `sql`, then how many of the rows it deleted were by sample people
/// and how many by real people. Told apart by `$3`, which holds every sample person, rather than
/// by joining `users`: on statistics that take the tables for empty (see the test), Postgres
/// estimates the delete at one row and makes that join a nested loop reading all of `users_pkey`
/// for each row deleted, hundreds of millions of rows at 3,000 people.
fn counted(sql: &str) -> String {
    format!(
        "with gone as ({sql}) \
         select count(*) filter (where gone.by = any($3)), \
                count(*) filter (where not gone.by = any($3)) \
         from gone"
    )
}

/// Runs `sql` with `$1` the comments, `$2` the posts and `$3` the people going, returning how
/// many rows it deleted (or changed).
async fn delete(
    tx: &mut Transaction<'_, Postgres>,
    doomed: &Doomed,
    sql: &'static str,
) -> Result<i64, sqlx::Error> {
    let result = sqlx::query(sql)
        .bind(&doomed.comments)
        .bind(&doomed.posts)
        .bind(&doomed.people)
        .execute(&mut **tx)
        .await?;
    Ok(i64::try_from(result.rows_affected()).unwrap_or(i64::MAX))
}

async fn delete_everything(
    tx: &mut Transaction<'_, Postgres>,
    doomed: &Doomed,
    progress: &mut Progress,
) -> anyhow::Result<Removed> {
    let mut removed = Removed::default();
    let (sample, real) = (&mut removed.sample, &mut removed.real);

    // What's attached to the comments going, and what sample people did to other comments.
    let (s, r) = delete_by(
        tx,
        doomed,
        "delete from comment_reactions where comment_id = any($1) or user_id = any($3) \
         returning user_id as by",
    )
    .await?;
    (sample.reactions, real.reactions) = (s, r);
    // Mentions of sample people in real comments go too (the rows only; the text stays).
    delete(
        tx,
        doomed,
        "delete from comment_mentions where comment_id = any($1) or user_id = any($3)",
    )
    .await?;
    delete(
        tx,
        doomed,
        "delete from comment_revisions where comment_id = any($1)",
    )
    .await?;
    // Replies and their parents in one statement: the foreign key is checked at its end.
    (sample.comments, real.comments) = delete_by(
        tx,
        doomed,
        "delete from comments where id = any($1) returning author_id as by",
    )
    .await?;
    progress.set(None, 35).await;

    // What's attached to the posts going, and what sample people did to other posts.
    let (s, r) = delete_by(
        tx,
        doomed,
        "delete from post_reactions where post_id = any($2) or user_id = any($3) \
         returning user_id as by",
    )
    .await?;
    (sample.reactions, real.reactions) = (sample.reactions + s, real.reactions + r);
    (sample.views, real.views) = delete_by(
        tx,
        doomed,
        "delete from post_views where post_id = any($2) or user_id = any($3) \
         returning user_id as by",
    )
    .await?;
    progress.set(None, 60).await;
    (sample.votes, real.votes) = delete_by(
        tx,
        doomed,
        "delete from poll_votes where post_id = any($2) or user_id = any($3) \
         returning user_id as by",
    )
    .await?;
    delete(
        tx,
        doomed,
        "delete from poll_options where post_id = any($2)",
    )
    .await?;
    // A poll is its post's author's.
    (sample.polls, real.polls) = delete_by(
        tx,
        doomed,
        "delete from polls using posts p where polls.post_id = any($2) and p.id = polls.post_id \
         returning p.author_id as by",
    )
    .await?;
    delete(
        tx,
        doomed,
        "delete from post_revisions where post_id = any($2)",
    )
    .await?;
    // Mentions of sample people in real posts go too (the rows only; the text stays).
    delete(
        tx,
        doomed,
        "delete from post_mentions where post_id = any($2) or user_id = any($3)",
    )
    .await?;
    // Sample posts have no attachments, but real posts inside sample groups may: they're
    // detached, as editing a post detaches them, and the hourly clean-up deletes the files after
    // 30 days. Removing touches no file itself.
    delete(
        tx,
        doomed,
        "update media set detached_at = now() where detached_at is null \
         and id in (select media_id from post_attachments where post_id = any($2))",
    )
    .await?;
    delete(
        tx,
        doomed,
        "delete from post_attachments where post_id = any($2)",
    )
    .await?;
    delete(
        tx,
        doomed,
        "delete from post_hashtags where post_id = any($2)",
    )
    .await?;
    (sample.posts, real.posts) = delete_by(
        tx,
        doomed,
        "delete from posts where id = any($2) returning author_id as by",
    )
    .await?;
    progress.set(None, 80).await;

    delete_chats(tx, doomed, sample, real).await?;

    // Sample people's requests to join real groups, and their memberships of them (the company
    // group among them); requests and memberships of sample groups, real people's included, go
    // with the groups.
    delete(
        tx,
        doomed,
        "delete from group_join_requests where user_id = any($3) \
         and group_id not in (select id from groups where is_sample)",
    )
    .await?;
    delete(
        tx,
        doomed,
        "delete from group_members where user_id = any($3) \
         and group_id not in (select id from groups where is_sample)",
    )
    .await?;
    sqlx::query("delete from group_hashtag_counts where group_id = any($1)")
        .bind(&doomed.groups)
        .execute(&mut **tx)
        .await?;
    let groups = sqlx::query("delete from groups where id = any($1)")
        .bind(&doomed.groups)
        .execute(&mut **tx)
        .await?;
    sample.groups = i64::try_from(groups.rows_affected()).unwrap_or(i64::MAX);
    // Sample people's photos, current or removed by an admin: the only media they own, since
    // they upload nothing. Only let go of here: no longer theirs, so the people can go; detached,
    // so nothing serves them; and due for purging. No size changes, so `media_totals` isn't
    // touched: deleting the rows here would hold its one row, and every upload on the instance,
    // until the commit. The rows and files go after it (`photos::purge`).
    removed.photos = sqlx::query_scalar(
        "update media set owner_id = null, detached_at = coalesce(detached_at, now()), \
                purge_at = now() \
         where owner_id = any($1) returning id",
    )
    .bind(&doomed.people)
    .fetch_all(&mut **tx)
    .await?;
    sample.people = delete(tx, doomed, "delete from users where id = any($3)").await?;
    progress.set(None, 95).await;
    Ok(removed)
}

/// Takes sample people out of chat: sample conversations and one-to-ones with a sample person go
/// whole, with real people's messages in them; sample people's messages and memberships leave the
/// other groups they're in; a group left with nobody real goes; and a group whose admins went gets
/// the person there longest as its admin. Counts the conversations (sample ones apart) and the
/// messages (by sample and by real people).
async fn delete_chats(
    tx: &mut Transaction<'_, Postgres>,
    doomed: &Doomed,
    sample: &mut SampleDataCounts,
    real: &mut SampleDataCounts,
) -> Result<(), sqlx::Error> {
    // One-to-ones started with a sample person after the conversations were locked, and before
    // the people were, are found here too: the people are locked now, so no more can start. All
    // that go are locked (again, or for the first time) in ID order before anything is deleted,
    // so a send into one of them finishes first.
    let whole: Vec<Uuid> = sqlx::query_scalar(
        "select c.id from conversations c \
         where (c.id = any($1) and (c.is_sample or c.kind = 'direct' or not exists ( \
                   select 1 from conversation_members m join users u on u.id = m.user_id \
                   where m.conversation_id = c.id and not u.is_sample))) \
            or c.direct_low = any($2) or c.direct_high = any($2) \
         order by c.id for update",
    )
    .bind(&doomed.conversations)
    .bind(&doomed.people)
    .fetch_all(&mut **tx)
    .await?;
    // Sample people's reactions go wherever they are. Real messages that stay, in conversations
    // that stay, change their counts, and their readers are told.
    let recounted: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "with gone as (delete from chat_reactions where user_id = any($1) \
             returning message_id) \
         select distinct m.id, m.conversation_id from gone \
         join chat_messages m on m.id = gone.message_id \
         where m.conversation_id <> all($2) and m.author_id <> all($1) \
         order by m.conversation_id, m.id",
    )
    .bind(&doomed.people)
    .bind(&whole)
    .fetch_all(&mut **tx)
    .await?;
    // Real replies to the messages that go keep their text and lose the quote (`set null`).
    let gone: Vec<(Uuid, Uuid, i64, bool, OffsetDateTime)> = sqlx::query_as(
        "with gone as (delete from chat_messages \
             where conversation_id = any($1) or author_id = any($2) \
             returning id, conversation_id, seq, author_id) \
         select gone.id, gone.conversation_id, gone.seq, gone.author_id = any($2), now() \
         from gone \
         order by gone.conversation_id, gone.seq",
    )
    .bind(&whole)
    .bind(&doomed.people)
    .fetch_all(&mut **tx)
    .await?;
    let by_sample = gone.iter().filter(|message| message.3).count();
    (sample.messages, real.messages) = (
        i64::try_from(by_sample).unwrap_or(i64::MAX),
        i64::try_from(gone.len() - by_sample).unwrap_or(i64::MAX),
    );
    // Sample people's messages in conversations that stay leave real people's open threads.
    let messages_gone: Vec<(Scope, Change)> = gone
        .iter()
        .filter(|(_, conversation, ..)| !whole.contains(conversation))
        .map(|&(message_id, conversation, seq, _, deleted_at)| {
            (
                Scope::Conversation(conversation),
                Change::MessageDeleted {
                    message_id,
                    seq,
                    deleted_at,
                    removed_by_moderator: false,
                },
            )
        })
        .collect();
    // Real people whose conversations go are told, so their devices drop them.
    let dropped: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "with gone as (delete from conversation_members \
             where conversation_id = any($1) or user_id = any($2) \
             returning conversation_id, user_id) \
         select conversation_id, user_id from gone \
         where not user_id = any($2) and conversation_id = any($1) \
         order by 1, 2",
    )
    .bind(&whole)
    .bind(&doomed.people)
    .fetch_all(&mut **tx)
    .await?;
    let (sample_ones, real_ones): (i64, i64) = sqlx::query_as(
        "with gone as (delete from conversations where id = any($1) returning is_sample) \
         select count(*) filter (where is_sample), count(*) filter (where not is_sample) from gone",
    )
    .bind(&whole)
    .fetch_one(&mut **tx)
    .await?;
    (sample.conversations, real.conversations) = (sample_ones, real_ones);
    // The groups that stay, each with someone real in it, keep an active admin (as leaving hands
    // the role on): whoever has been there longest, active people first.
    let promoted: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "update conversation_members m set role = 'admin' \
         from (select distinct on (x.conversation_id) x.conversation_id, x.user_id \
               from conversation_members x join users u on u.id = x.user_id \
               where x.conversation_id = any($1) \
               order by x.conversation_id, u.status = 'active' desc, x.joined_at, x.user_id) first \
         where m.conversation_id = first.conversation_id and m.user_id = first.user_id \
           and not exists (select 1 from conversation_members a join users u on u.id = a.user_id \
                           where a.conversation_id = m.conversation_id and a.role = 'admin' \
                             and u.status = 'active') \
         returning m.conversation_id, m.user_id",
    )
    .bind(&doomed.conversations)
    .fetch_all(&mut **tx)
    .await?;
    // The one place removal writes realtime events: a chat that vanished or changed without a word
    // would stay on real people's screens. (Posts and groups are refetched over REST.)
    let staying = doomed
        .conversations
        .iter()
        .filter(|id| !whole.contains(id))
        .map(|id| (Scope::Conversation(*id), Change::ConversationUpdated {}));
    let told = dropped
        .iter()
        .map(|&(conversation, user)| (conversation, user, None))
        .chain(
            promoted
                .iter()
                .map(|&(conversation, user)| (conversation, user, Some(ChatRole::Admin))),
        )
        .map(|(conversation_id, user, role)| {
            (
                Scope::Person(user),
                Change::ConversationMembershipChanged {
                    conversation_id,
                    role,
                },
            )
        });
    let reactions_changed = recounted.into_iter().map(|(message_id, conversation)| {
        (
            Scope::Conversation(conversation),
            Change::MessageReactionsChanged { message_id },
        )
    });
    let events: Vec<(Scope, Change)> = messages_gone
        .into_iter()
        .chain(reactions_changed)
        .chain(told)
        .chain(staying)
        .collect();
    realtime::emit(tx, events).await
}

/// How the hashtag counts of the groups that stay change as the posts going are taken out of
/// them, as deleting them one by one would have: one fewer per undeleted post and tag (deleted
/// posts already stopped counting), by group and tag in the order every writer takes the rows.
/// The counts of sample groups go with the groups. Only reads: the doomed posts are locked, so
/// this holds until the changes are made.
async fn hashtag_changes(
    tx: &mut Transaction<'_, Postgres>,
    doomed: &Doomed,
) -> Result<Vec<(Uuid, String, i32)>, sqlx::Error> {
    sqlx::query_as(
        "select p.group_id, h.tag, -count(*)::int4 from post_hashtags h \
         join posts p on p.id = h.post_id \
         where h.post_id = any($1) and p.deleted_at is null and p.group_id <> all($2) \
         group by p.group_id, h.tag order by p.group_id, h.tag",
    )
    .bind(&doomed.posts)
    .bind(&doomed.groups)
    .fetch_all(&mut **tx)
    .await
}

/// Makes the `changes` to hashtag counts, in their order, deleting counts that reach zero.
async fn uncount_hashtags(
    tx: &mut Transaction<'_, Postgres>,
    changes: Vec<(Uuid, String, i32)>,
) -> Result<(), sqlx::Error> {
    if changes.is_empty() {
        return Ok(());
    }
    let mut groups = Vec::with_capacity(changes.len());
    let mut tags = Vec::with_capacity(changes.len());
    let mut deltas = Vec::with_capacity(changes.len());
    for (group, tag, delta) in changes {
        groups.push(group);
        tags.push(tag);
        deltas.push(delta);
    }
    sqlx::query(
        "insert into group_hashtag_counts (group_id, tag, post_count) \
         select c.group_id, c.tag, c.change \
         from unnest($1::uuid[], $2::text[], $3::int4[]) with ordinality as c (group_id, tag, change, n) \
         order by c.n \
         on conflict (group_id, tag) \
         do update set post_count = group_hashtag_counts.post_count + excluded.post_count",
    )
    .bind(&groups)
    .bind(&tags)
    .bind(&deltas)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "delete from group_hashtag_counts c \
         using unnest($1::uuid[], $2::text[]) as t (group_id, tag) \
         where c.group_id = t.group_id and c.tag = t.tag and c.post_count <= 0",
    )
    .bind(&groups)
    .bind(&tags)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use serde_json::Value;
    use sqlx::PgPool;

    use super::super::{Progress, SampleDataSize, write};
    use super::*;

    /// Every node of a plan from `explain (format json)`.
    fn nodes(plan: &Value) -> Vec<&Value> {
        let mut found = vec![plan];
        for child in plan["Plans"].as_array().into_iter().flatten() {
            found.extend(nodes(child));
        }
        found
    }

    async fn until_waiting_on(db: &PgPool, table: &str) {
        let started = Instant::now();
        loop {
            let waiting: bool = sqlx::query_scalar(
                "select exists (select 1 from pg_locks \
                                where relation = $1::regclass and not granted)",
            )
            .bind(table)
            .fetch_one(db)
            .await
            .unwrap();
            if waiting {
                return;
            }
            assert!(
                started.elapsed() < Duration::from_secs(120),
                "nothing waits for {table}"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// Removing right after adding can meet statistics that take the tables adding filled for
    /// empty: autovacuum, set off by an earlier removal's deletes, may analyse them while adding's
    /// transaction is still open, and an analyse counts none of another transaction's
    /// uncommitted rows. Postgres then estimates every delete at one row, and a count that joined
    /// the rows deleted to `users` became a nested loop reading people for each row
    /// (`post_views`' delete alone took 100 s at 3,000 people). Counting by the IDs removal
    /// already holds reads no people, whatever the statistics.
    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn counting_what_went_reads_no_people_however_stale_the_statistics(db: PgPool) {
        let owner: Uuid = sqlx::query_scalar(
            "insert into users (email, display_name, org_role) \
             values ('olive@example.com', 'Olive', 'owner') returning id",
        )
        .fetch_one(&db)
        .await
        .unwrap();
        sqlx::query(
            "insert into groups (name, privacy, is_company, created_by) \
             values ('Everyone', 'open', true, $1)",
        )
        .bind(owner)
        .execute(&db)
        .await
        .unwrap();
        // Only the test's own analyse, so the statistics stay as it leaves them.
        for table in ["users", "post_views"] {
            sqlx::query(AssertSqlSafe(format!(
                "alter table {table} set (autovacuum_enabled = false)"
            )))
            .execute(&db)
            .await
            .unwrap();
        }

        // Adding, held just before its commit (its audit entry is its last write), is analysed.
        let mut held = db.begin().await.unwrap();
        sqlx::query("lock table audit_log in share mode")
            .execute(&mut *held)
            .await
            .unwrap();
        let mut conn = db.acquire().await.unwrap().detach();
        let mut progress = Progress::new(db.clone());
        let adding = tokio::spawn(async move {
            let size = SampleDataSize::new(300).unwrap();
            let requester = Requester {
                user: owner,
                ip: None,
            };
            write::add(&mut conn, &mut progress, size, requester, None).await
        });
        until_waiting_on(&db, "audit_log").await;
        sqlx::raw_sql(write::ANALYSE).execute(&db).await.unwrap();
        held.rollback().await.unwrap();
        adding.await.unwrap().unwrap();

        let views: i64 = sqlx::query_scalar("select count(*) from post_views")
            .fetch_one(&db)
            .await
            .unwrap();
        let mut tx = db.begin().await.unwrap();
        let doomed = lock_what_goes(&mut tx).await.unwrap();
        let sql = counted(
            "delete from post_views where post_id = any($2) or user_id = any($3) \
             returning user_id as by",
        );
        let plan: Value = sqlx::query_scalar(AssertSqlSafe(format!("explain (format json) {sql}")))
            .bind(&doomed.comments)
            .bind(&doomed.posts)
            .bind(&doomed.people)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        tx.rollback().await.unwrap();

        let plan = &plan[0]["Plan"];
        let nodes = nodes(plan);
        let deleting = nodes
            .iter()
            .find(|node| node["Node Type"] == "ModifyTable")
            .expect("the plan deletes");
        assert!(
            views > 1_000 && deleting["Plan Rows"].as_f64() == Some(1.0),
            "the statistics take {views} views for none: {plan:#}"
        );
        let reading_people: Vec<&&Value> = nodes
            .iter()
            .filter(|node| node["Relation Name"] == "users")
            .collect();
        assert!(
            reading_people.is_empty(),
            "the count reads people: {plan:#}"
        );
    }
}
