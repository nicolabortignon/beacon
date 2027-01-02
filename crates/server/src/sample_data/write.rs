//! Writing a generated organisation: one transaction, rows in batches through `unnest`, so
//! thousands of rows cost one statement. Progress goes to the status table (through the pool)
//! after each batch. People's photos are made and stored first, on record but nobody's, and the
//! transaction gives them to their people (see `photos`).

use std::collections::BTreeMap;

use anyhow::Context;
use serde_json::json;
use sqlx::types::Json;
use sqlx::{Connection, PgConnection, Postgres, Transaction};
use time::OffsetDateTime;
use uuid::Uuid;

use super::generate::{self, Place, SampleOrg, Talker};
use super::photos::{self, Stored};
use super::{Progress, Requester, SEED, SampleDataSize, SampleDataStep};
use crate::audit::{self, Action};
use crate::media::Media;

/// Rows per statement.
pub(super) const BATCH: usize = 5_000;

/// Takes the planner's statistics of every table adding fills (see [`analyse`]).
pub(super) const ANALYSE: &str = "analyze users, media, groups, group_members, posts, \
    post_mentions, post_hashtags, polls, poll_options, poll_votes, comments, comment_mentions, \
    post_reactions, comment_reactions, post_views, post_subscriptions, conversations, \
    conversation_members, chat_messages, chat_reactions, group_hashtag_counts";

/// Adds a sample organisation of `size` people, audits it as `requester`'s and marks the status
/// ready, all in one transaction on `conn` (the run's connection). With `media`, two thirds of
/// the people have photos: made and stored before the transaction, and taken back if it fails.
pub(super) async fn add(
    conn: &mut PgConnection,
    progress: &mut Progress,
    size: SampleDataSize,
    requester: Requester,
    media: Option<&Media>,
) -> anyhow::Result<()> {
    let now = OffsetDateTime::now_utc();
    let people = size.people();
    let org = tokio::task::spawn_blocking(move || generate::generate(people, SEED, now))
        .await
        .context("generating sample data")??;
    progress.set(Some(SampleDataStep::People), 2).await;

    let photos = match media {
        Some(media) => {
            let made = photos::make(media, requester.user, &org, progress, (2, 4)).await?;
            let stored =
                photos::store(conn, media, requester.user, &org, &made, progress, (4, 7)).await?;
            Some((media, stored))
        }
        None => None,
    };
    let added = add_in_one_go(
        conn,
        progress,
        &org,
        photos.as_ref().map(|(_, stored)| stored),
        requester,
    )
    .await;
    if let (Err(_), Some((media, stored))) = (&added, &photos) {
        stored.take_back(conn, media).await;
    }
    added
}

/// How long [`analyse`] may wait for a table's lock, and take in all. The run's lock is held
/// meanwhile, and the status already says ready, so adding and removing answer "busy": an
/// analyse queued behind a manual `VACUUM` or an index being built mustn't keep them so for long.
const ANALYSE_LIMITS: &str = "set local lock_timeout = '5s'; set local statement_timeout = '2min'";

/// Brings the planner's statistics of every table adding filled up to date, once its transaction
/// has committed. Until autovacuum analyses them (a minute or more later, longer on a busy
/// server), Postgres plans with what it last saw: nothing at all if autovacuum analysed them
/// while adding was under way (an analyse counts no uncommitted rows, and an earlier removal's
/// deletes set it off), so every query on the new rows is planned for one row, removing them
/// among them. Only for speed: if it fails or runs out of time ([`ANALYSE_LIMITS`]), sample data
/// is there all the same.
pub(super) async fn analyse(conn: &mut PgConnection) {
    let analysed: Result<(), sqlx::Error> = async {
        let mut tx = conn.begin().await?;
        sqlx::raw_sql(ANALYSE_LIMITS).execute(&mut *tx).await?;
        sqlx::raw_sql(ANALYSE).execute(&mut *tx).await?;
        tx.commit().await
    }
    .await;
    if let Err(error) = analysed {
        tracing::warn!(error = %error, "analysing the tables sample data filled");
    }
}

/// Writes `org`, with its people's `photos`, in one transaction, with the audit entry and the
/// status.
async fn add_in_one_go(
    conn: &mut PgConnection,
    progress: &mut Progress,
    org: &SampleOrg,
    photos: Option<&Stored>,
    requester: Requester,
) -> anyhow::Result<()> {
    let mut tx = conn.begin().await?;
    let company: Uuid = sqlx::query_scalar("select id from groups where is_company")
        .fetch_optional(&mut *tx)
        .await?
        .context("there's no company group to add sample people to")?;
    write(&mut tx, org, photos, company, requester.user, progress).await?;
    let counts = org.counts();
    let people = org.people.len();
    // clock_timestamp(): now() would be when the transaction began, not when it finished.
    sqlx::query(
        "update sample_data set state = 'ready', counts = $1, progress = 100, step = null, \
             message = null, finished_at = clock_timestamp(), updated_at = clock_timestamp()",
    )
    .bind(Json(counts))
    .execute(&mut *tx)
    .await?;
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(requester.user),
            action: Action::SampleDataAdded,
            target_id: None,
            details: json!({
                "people": people,
                "counts": counts,
                "photos": photos.map_or(0, Stored::len),
            }),
            ip: requester.ip,
        },
    )
    .await?;
    tx.commit().await.context("committing sample data")?;
    Ok(())
}

/// Reports progress through a step that writes `total` rows, from `from` to `to` percent.
pub(super) struct Stage<'a> {
    progress: &'a mut Progress,
    step: SampleDataStep,
    from: u8,
    to: u8,
    total: usize,
    done: usize,
}

impl<'a> Stage<'a> {
    pub async fn start(
        progress: &'a mut Progress,
        step: SampleDataStep,
        (from, to): (u8, u8),
        total: usize,
    ) -> Stage<'a> {
        progress.set(Some(step), from).await;
        Self {
            progress,
            step,
            from,
            to,
            total: total.max(1),
            done: 0,
        }
    }

    pub async fn wrote(&mut self, rows: usize) {
        self.done = (self.done + rows).min(self.total);
        let span = usize::from(self.to - self.from);
        let percent = self.from + u8::try_from(span * self.done / self.total).unwrap_or(0);
        self.progress.set(Some(self.step), percent).await
    }
}

/// Writes every row of `org`, giving people their `photos`; `company` is the company group's ID,
/// and `owner` the person adding it (in a few chats).
async fn write(
    tx: &mut Transaction<'_, Postgres>,
    org: &SampleOrg,
    photos: Option<&Stored>,
    company: Uuid,
    owner: Uuid,
    progress: &mut Progress,
) -> anyhow::Result<()> {
    let person = |index: usize| org.people[index].id;
    let group_of = |place: Place| match place {
        Place::Company => company,
        Place::Group(group) => org.groups[group].id,
    };

    // People (managers before their reports, so each batch's managers already exist), with their
    // photos.
    let mut stage = Stage::start(progress, SampleDataStep::People, (7, 12), org.people.len()).await;
    for (n, batch) in org.people.chunks(BATCH).enumerate() {
        let photo_ids: Vec<Option<Uuid>> = match photos {
            Some(photos) => photos.by_person[n * BATCH..n * BATCH + batch.len()].to_vec(),
            None => vec![None; batch.len()],
        };
        let sources: Vec<Option<&str>> = photo_ids.iter().map(|id| id.map(|_| "upload")).collect();
        let ids: Vec<Uuid> = batch.iter().map(|p| p.id).collect();
        let emails: Vec<&str> = batch.iter().map(|p| p.email.as_str()).collect();
        let names: Vec<&str> = batch.iter().map(|p| p.display_name.as_str()).collect();
        let titles: Vec<&str> = batch.iter().map(|p| p.job_title.as_str()).collect();
        let departments: Vec<&str> = batch.iter().map(|p| p.department).collect();
        let locations: Vec<&str> = batch.iter().map(|p| p.location).collect();
        let managers: Vec<Option<Uuid>> = batch.iter().map(|p| p.manager.map(person)).collect();
        let pronouns: Vec<Option<&str>> = batch.iter().map(|p| p.pronouns).collect();
        let bios: Vec<Option<&str>> = batch.iter().map(|p| p.bio.as_deref()).collect();
        let zones: Vec<&str> = batch.iter().map(|p| p.time_zone).collect();
        let created: Vec<OffsetDateTime> = batch.iter().map(|p| p.created_at).collect();
        sqlx::query(
            "insert into users (id, email, display_name, job_title, department, location, \
                 manager_id, pronouns, bio, time_zone, org_role, created_at, updated_at, is_sample, \
                 photo_media_id, photo_source) \
             select u.id, u.email, u.display_name, u.job_title, u.department, u.location, \
                 u.manager_id, u.pronouns, u.bio, u.time_zone, 'member', u.created_at, \
                 u.created_at, true, u.photo_media_id, u.photo_source \
             from unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], \
                 $7::uuid[], $8::text[], $9::text[], $10::text[], $11::timestamptz[], $12::uuid[], \
                 $13::text[]) \
                 as u (id, email, display_name, job_title, department, location, manager_id, \
                       pronouns, bio, time_zone, created_at, photo_media_id, photo_source)",
        )
        .bind(&ids)
        .bind(&emails)
        .bind(&names)
        .bind(&titles)
        .bind(&departments)
        .bind(&locations)
        .bind(&managers)
        .bind(&pronouns)
        .bind(&bios)
        .bind(&zones)
        .bind(&created)
        .bind(&photo_ids)
        .bind(&sources)
        .execute(&mut **tx)
        .await?;
        stage.wrote(batch.len()).await;
    }
    if let Some(photos) = photos {
        photos.attach(tx).await?;
    }

    // Groups, and everyone's memberships: sample groups, and the company group as invited
    // members join it (as members).
    let mut memberships: Vec<(Uuid, Uuid, &str, OffsetDateTime)> = Vec::new();
    for group in &org.groups {
        for &(member, role) in &group.members {
            let joined = org.people[member].created_at.max(group.created_at);
            memberships.push((group.id, person(member), role.as_str(), joined));
        }
    }
    for p in &org.people {
        memberships.push((company, p.id, "member", p.created_at));
    }
    let mut stage = Stage::start(
        progress,
        SampleDataStep::Groups,
        (12, 18),
        org.groups.len() + memberships.len(),
    )
    .await;
    let ids: Vec<Uuid> = org.groups.iter().map(|g| g.id).collect();
    let names: Vec<&str> = org.groups.iter().map(|g| g.name.as_str()).collect();
    let descriptions: Vec<&str> = org.groups.iter().map(|g| g.description.as_str()).collect();
    let privacy: Vec<&str> = org.groups.iter().map(|g| g.privacy.as_str()).collect();
    let creators: Vec<Uuid> = org.groups.iter().map(|g| person(g.created_by)).collect();
    let created: Vec<OffsetDateTime> = org.groups.iter().map(|g| g.created_at).collect();
    let last_posts: Vec<Option<OffsetDateTime>> =
        org.groups.iter().map(|g| g.last_post_at).collect();
    sqlx::query(
        "insert into groups (id, name, description, privacy, posting, created_by, created_at, \
             updated_at, last_post_at, is_sample) \
         select g.id, g.name, g.description, g.privacy, 'members', g.created_by, g.created_at, \
             g.created_at, g.last_post_at, true \
         from unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::uuid[], \
             $6::timestamptz[], $7::timestamptz[]) \
             as g (id, name, description, privacy, created_by, created_at, last_post_at)",
    )
    .bind(&ids)
    .bind(&names)
    .bind(&descriptions)
    .bind(&privacy)
    .bind(&creators)
    .bind(&created)
    .bind(&last_posts)
    .execute(&mut **tx)
    .await?;
    stage.wrote(org.groups.len()).await;
    for batch in memberships.chunks(BATCH) {
        let groups: Vec<Uuid> = batch.iter().map(|m| m.0).collect();
        let users: Vec<Uuid> = batch.iter().map(|m| m.1).collect();
        let roles: Vec<&str> = batch.iter().map(|m| m.2).collect();
        let joined: Vec<OffsetDateTime> = batch.iter().map(|m| m.3).collect();
        sqlx::query(
            "insert into group_members (group_id, user_id, role, joined_at) \
             select * from unnest($1::uuid[], $2::uuid[], $3::text[], $4::timestamptz[])",
        )
        .bind(&groups)
        .bind(&users)
        .bind(&roles)
        .bind(&joined)
        .execute(&mut **tx)
        .await?;
        stage.wrote(batch.len()).await;
    }

    // Posts, with their mentions, hashtags and polls.
    let mentions: Vec<(Uuid, Uuid)> = org
        .posts
        .iter()
        .flat_map(|post| post.mentions.iter().map(|user| (post.id, *user)))
        .collect();
    let hashtags: Vec<(Uuid, &str)> = org
        .posts
        .iter()
        .flat_map(|post| post.hashtags.iter().map(|tag| (post.id, tag.as_str())))
        .collect();
    let mut stage = Stage::start(
        progress,
        SampleDataStep::Posts,
        (18, 28),
        org.posts.len() + mentions.len() + hashtags.len(),
    )
    .await;
    for batch in org.posts.chunks(BATCH) {
        let ids: Vec<Uuid> = batch.iter().map(|p| p.id).collect();
        let groups: Vec<Uuid> = batch.iter().map(|p| group_of(p.place)).collect();
        let authors: Vec<Uuid> = batch.iter().map(|p| person(p.author)).collect();
        let bodies: Vec<&str> = batch.iter().map(|p| p.body.as_str()).collect();
        let texts: Vec<&str> = batch.iter().map(|p| p.plain_text.as_str()).collect();
        let created: Vec<OffsetDateTime> = batch.iter().map(|p| p.created_at).collect();
        // Link previews off, so the server never fetches the (`.invalid`) links they hold.
        sqlx::query(
            "insert into posts \
                 (id, group_id, author_id, body, plain_text, created_at, link_preview_off) \
             select p.id, p.group_id, p.author_id, p.body, p.plain_text, p.created_at, true \
             from unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::text[], $5::text[], \
                 $6::timestamptz[]) as p (id, group_id, author_id, body, plain_text, created_at)",
        )
        .bind(&ids)
        .bind(&groups)
        .bind(&authors)
        .bind(&bodies)
        .bind(&texts)
        .bind(&created)
        .execute(&mut **tx)
        .await?;
        // Authors follow their posts, as they do in the app.
        follow(tx, &ids, &authors).await?;
        stage.wrote(batch.len()).await;
    }
    for batch in mentions.chunks(BATCH) {
        let posts: Vec<Uuid> = batch.iter().map(|m| m.0).collect();
        let users: Vec<Uuid> = batch.iter().map(|m| m.1).collect();
        sqlx::query(
            "insert into post_mentions (post_id, user_id) \
             select * from unnest($1::uuid[], $2::uuid[])",
        )
        .bind(&posts)
        .bind(&users)
        .execute(&mut **tx)
        .await?;
        stage.wrote(batch.len()).await;
    }
    for batch in hashtags.chunks(BATCH) {
        let posts: Vec<Uuid> = batch.iter().map(|h| h.0).collect();
        let tags: Vec<&str> = batch.iter().map(|h| h.1).collect();
        sqlx::query(
            "insert into post_hashtags (post_id, tag) select * from unnest($1::uuid[], $2::text[])",
        )
        .bind(&posts)
        .bind(&tags)
        .execute(&mut **tx)
        .await?;
        stage.wrote(batch.len()).await;
    }

    // Engagement: polls and votes, comments and their mentions, reactions.
    let comment_mentions: Vec<(Uuid, Uuid)> = org
        .comments
        .iter()
        .flat_map(|comment| comment.mentions.iter().map(|user| (comment.id, *user)))
        .collect();
    let mut stage = Stage::start(
        progress,
        SampleDataStep::Engagement,
        (28, 50),
        org.polls.len()
            + org.votes.len()
            + org.comments.len()
            + comment_mentions.len()
            + org.post_reactions.len()
            + org.comment_reactions.len(),
    )
    .await;
    write_polls(tx, org).await?;
    stage.wrote(org.polls.len()).await;
    for batch in org.votes.chunks(BATCH) {
        let options: Vec<Uuid> = batch
            .iter()
            .map(|v| org.polls[v.poll].options[v.option].0)
            .collect();
        let posts: Vec<Uuid> = batch
            .iter()
            .map(|v| org.posts[org.polls[v.poll].post].id)
            .collect();
        let users: Vec<Uuid> = batch.iter().map(|v| person(v.person)).collect();
        let at: Vec<OffsetDateTime> = batch.iter().map(|v| v.at).collect();
        sqlx::query(
            "insert into poll_votes (option_id, post_id, user_id, created_at) \
             select * from unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::timestamptz[])",
        )
        .bind(&options)
        .bind(&posts)
        .bind(&users)
        .bind(&at)
        .execute(&mut **tx)
        .await?;
        stage.wrote(batch.len()).await;
    }
    // Top-level comments before replies, whose parents must exist.
    let (top, replies): (Vec<_>, Vec<_>) = org
        .comments
        .iter()
        .partition(|comment| comment.parent.is_none());
    for batch in top.chunks(BATCH).chain(replies.chunks(BATCH)) {
        let ids: Vec<Uuid> = batch.iter().map(|c| c.id).collect();
        let posts: Vec<Uuid> = batch.iter().map(|c| org.posts[c.post].id).collect();
        let parents: Vec<Option<Uuid>> = batch
            .iter()
            .map(|c| c.parent.map(|parent| org.comments[parent].id))
            .collect();
        let authors: Vec<Uuid> = batch.iter().map(|c| person(c.author)).collect();
        let bodies: Vec<&str> = batch.iter().map(|c| c.body.as_str()).collect();
        let texts: Vec<&str> = batch.iter().map(|c| c.plain_text.as_str()).collect();
        let created: Vec<OffsetDateTime> = batch.iter().map(|c| c.created_at).collect();
        sqlx::query(
            "insert into comments (id, post_id, parent_id, author_id, body, plain_text, created_at) \
             select * from unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::uuid[], $5::text[], \
                 $6::text[], $7::timestamptz[])",
        )
        .bind(&ids)
        .bind(&posts)
        .bind(&parents)
        .bind(&authors)
        .bind(&bodies)
        .bind(&texts)
        .bind(&created)
        .execute(&mut **tx)
        .await?;
        // Commenters follow the posts they comment on.
        follow(tx, &posts, &authors).await?;
        stage.wrote(batch.len()).await;
    }
    for batch in comment_mentions.chunks(BATCH) {
        let comments: Vec<Uuid> = batch.iter().map(|m| m.0).collect();
        let users: Vec<Uuid> = batch.iter().map(|m| m.1).collect();
        sqlx::query(
            "insert into comment_mentions (comment_id, user_id) \
             select * from unnest($1::uuid[], $2::uuid[])",
        )
        .bind(&comments)
        .bind(&users)
        .execute(&mut **tx)
        .await?;
        stage.wrote(batch.len()).await;
    }
    for batch in org.post_reactions.chunks(BATCH) {
        let posts: Vec<Uuid> = batch.iter().map(|r| org.posts[r.target].id).collect();
        let users: Vec<Uuid> = batch.iter().map(|r| person(r.person)).collect();
        let kinds: Vec<&str> = batch.iter().map(|r| r.kind).collect();
        let at: Vec<OffsetDateTime> = batch.iter().map(|r| r.at).collect();
        sqlx::query(
            "insert into post_reactions (post_id, user_id, reaction, created_at) \
             select * from unnest($1::uuid[], $2::uuid[], $3::text[], $4::timestamptz[])",
        )
        .bind(&posts)
        .bind(&users)
        .bind(&kinds)
        .bind(&at)
        .execute(&mut **tx)
        .await?;
        stage.wrote(batch.len()).await;
    }
    for batch in org.comment_reactions.chunks(BATCH) {
        let comments: Vec<Uuid> = batch.iter().map(|r| org.comments[r.target].id).collect();
        let users: Vec<Uuid> = batch.iter().map(|r| person(r.person)).collect();
        let kinds: Vec<&str> = batch.iter().map(|r| r.kind).collect();
        let at: Vec<OffsetDateTime> = batch.iter().map(|r| r.at).collect();
        sqlx::query(
            "insert into comment_reactions (comment_id, user_id, reaction, created_at) \
             select * from unnest($1::uuid[], $2::uuid[], $3::text[], $4::timestamptz[])",
        )
        .bind(&comments)
        .bind(&users)
        .bind(&kinds)
        .bind(&at)
        .execute(&mut **tx)
        .await?;
        stage.wrote(batch.len()).await;
    }

    write_chats(tx, org, owner, progress).await?;

    // Who has seen what.
    let mut stage = Stage::start(progress, SampleDataStep::Views, (55, 95), org.views.len()).await;
    for batch in org.views.chunks(BATCH) {
        let posts: Vec<Uuid> = batch.iter().map(|v| org.posts[v.post].id).collect();
        let users: Vec<Uuid> = batch.iter().map(|v| person(v.person)).collect();
        let at: Vec<OffsetDateTime> = batch.iter().map(|v| v.at).collect();
        sqlx::query(
            "insert into post_views (post_id, user_id, seen_at) \
             select * from unnest($1::uuid[], $2::uuid[], $3::timestamptz[])",
        )
        .bind(&posts)
        .bind(&users)
        .bind(&at)
        .execute(&mut **tx)
        .await?;
        stage.wrote(batch.len()).await;
    }

    // Hashtag counts last, as posting keeps them: they're shared with real posts in the company
    // group, so their rows are held for as short a time as possible.
    progress.set(Some(SampleDataStep::Finishing), 96).await;
    count_hashtags(tx, org, company).await?;
    mark_company_posted(tx, org, company).await?;
    Ok(())
}

/// Moves the company group's last post to its latest sample post, as posting does (sample groups
/// are written with theirs), unless a real post there is later. Last of all, after the hashtag
/// counts, as posting takes them: the company group's row is shared with real posts, so it's held
/// for as short a time as possible, and taken in the same order.
async fn mark_company_posted(
    tx: &mut Transaction<'_, Postgres>,
    org: &SampleOrg,
    company: Uuid,
) -> Result<(), sqlx::Error> {
    let latest = org
        .posts
        .iter()
        .filter(|post| post.place == Place::Company)
        .map(|post| post.created_at)
        .max();
    let Some(latest) = latest else {
        return Ok(());
    };
    // `greatest` ignores a null: a company group nobody has posted in yet.
    sqlx::query("update groups set last_post_at = greatest(last_post_at, $2) where id = $1")
        .bind(company)
        .bind(latest)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// Each of `people` follows the post beside it in `posts`, as authors and commenters do in the
/// app (see `crate::post_settings`).
async fn follow(
    tx: &mut Transaction<'_, Postgres>,
    posts: &[Uuid],
    people: &[Uuid],
) -> anyhow::Result<()> {
    sqlx::query(
        "insert into post_subscriptions (post_id, user_id, state) \
         select f.post_id, f.user_id, 'following' from unnest($1::uuid[], $2::uuid[]) \
             as f (post_id, user_id) \
         on conflict do nothing",
    )
    .bind(posts)
    .bind(people)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Writes `org`'s chats, their people, their messages (replies, edits and deletions included) and
/// the reactions to them; `owner` stands in for [`Talker::Owner`].
async fn write_chats(
    tx: &mut Transaction<'_, Postgres>,
    org: &SampleOrg,
    owner: Uuid,
    progress: &mut Progress,
) -> anyhow::Result<()> {
    let talker = |talker: Talker| match talker {
        Talker::Person(index) => org.people[index].id,
        Talker::Owner => owner,
    };
    let members: usize = org.chats.iter().map(|chat| chat.members.len()).sum();
    let mut stage = Stage::start(
        progress,
        SampleDataStep::Engagement,
        (50, 55),
        org.chats.len() + members + org.chat_messages.len() + org.chat_reactions.len(),
    )
    .await;
    let mut last = vec![0_i64; org.chats.len()];
    for message in &org.chat_messages {
        last[message.chat] = message.seq;
    }
    for (n, batch) in org.chats.chunks(BATCH).enumerate() {
        let first = n * BATCH;
        let ids: Vec<Uuid> = batch.iter().map(|c| c.id).collect();
        let kinds: Vec<&str> = batch
            .iter()
            .map(|c| if c.direct { "direct" } else { "group" })
            .collect();
        let names: Vec<Option<&str>> = batch.iter().map(|c| c.name.as_deref()).collect();
        let (lows, highs): (Vec<Option<Uuid>>, Vec<Option<Uuid>>) = batch
            .iter()
            .map(|c| {
                if c.direct {
                    let (a, b) = (talker(c.members[0]), talker(c.members[1]));
                    (Some(a.min(b)), Some(a.max(b)))
                } else {
                    (None, None)
                }
            })
            .unzip();
        let seqs: Vec<i64> = last[first..first + batch.len()].to_vec();
        let created: Vec<OffsetDateTime> = batch.iter().map(|c| c.created_at).collect();
        sqlx::query(
            "insert into conversations (id, kind, name, direct_low, direct_high, last_seq, \
                 created_at, is_sample) \
             select c.id, c.kind, c.name, c.direct_low, c.direct_high, c.last_seq, c.created_at, \
                 true \
             from unnest($1::uuid[], $2::text[], $3::text[], $4::uuid[], $5::uuid[], $6::int8[], \
                 $7::timestamptz[]) \
                 as c (id, kind, name, direct_low, direct_high, last_seq, created_at)",
        )
        .bind(&ids)
        .bind(&kinds)
        .bind(&names)
        .bind(&lows)
        .bind(&highs)
        .bind(&seqs)
        .bind(&created)
        .execute(&mut **tx)
        .await?;
        stage.wrote(batch.len()).await;
    }
    // A group's first member is its admin; one-to-ones have no roles.
    let rows: Vec<(Uuid, Uuid, &str, OffsetDateTime, i64)> = org
        .chats
        .iter()
        .flat_map(|chat| {
            chat.members
                .iter()
                .zip(&chat.read)
                .enumerate()
                .map(move |(i, (member, read))| {
                    let role = if !chat.direct && i == 0 {
                        "admin"
                    } else {
                        "member"
                    };
                    (chat.id, talker(*member), role, chat.created_at, *read)
                })
        })
        .collect();
    for batch in rows.chunks(BATCH) {
        let conversations: Vec<Uuid> = batch.iter().map(|r| r.0).collect();
        let users: Vec<Uuid> = batch.iter().map(|r| r.1).collect();
        let roles: Vec<&str> = batch.iter().map(|r| r.2).collect();
        let joined: Vec<OffsetDateTime> = batch.iter().map(|r| r.3).collect();
        let read: Vec<i64> = batch.iter().map(|r| r.4).collect();
        sqlx::query(
            "insert into conversation_members (conversation_id, user_id, role, joined_at, \
                 history_from, last_read_seq) \
             select m.conversation_id, m.user_id, m.role, m.joined_at, 0, m.last_read_seq \
             from unnest($1::uuid[], $2::uuid[], $3::text[], $4::timestamptz[], $5::int8[]) \
                 as m (conversation_id, user_id, role, joined_at, last_read_seq)",
        )
        .bind(&conversations)
        .bind(&users)
        .bind(&roles)
        .bind(&joined)
        .bind(&read)
        .execute(&mut **tx)
        .await?;
        stage.wrote(batch.len()).await;
    }
    for batch in org.chat_messages.chunks(BATCH) {
        let ids: Vec<Uuid> = batch.iter().map(|m| m.id).collect();
        let conversations: Vec<Uuid> = batch.iter().map(|m| org.chats[m.chat].id).collect();
        let seqs: Vec<i64> = batch.iter().map(|m| m.seq).collect();
        let authors: Vec<Uuid> = batch.iter().map(|m| talker(m.author)).collect();
        let bodies: Vec<&str> = batch.iter().map(|m| m.body.as_str()).collect();
        let created: Vec<OffsetDateTime> = batch.iter().map(|m| m.created_at).collect();
        // A quoted message comes before its reply, in this batch or an earlier one.
        let replies: Vec<Option<Uuid>> = batch
            .iter()
            .map(|m| m.reply_to.map(|quoted| org.chat_messages[quoted].id))
            .collect();
        let edited: Vec<Option<OffsetDateTime>> = batch.iter().map(|m| m.edited_at).collect();
        let deleted: Vec<Option<OffsetDateTime>> = batch.iter().map(|m| m.deleted_at).collect();
        sqlx::query(
            "insert into chat_messages (id, conversation_id, seq, author_id, body, created_at, \
                 reply_to_id, edited_at, deleted_at, deleted_by) \
             select m.id, m.conversation_id, m.seq, m.author_id, m.body, m.created_at, \
                    m.reply_to_id, m.edited_at, m.deleted_at, \
                    case when m.deleted_at is not null then m.author_id end \
             from unnest($1::uuid[], $2::uuid[], $3::int8[], $4::uuid[], $5::text[], \
                 $6::timestamptz[], $7::uuid[], $8::timestamptz[], $9::timestamptz[]) \
                 as m (id, conversation_id, seq, author_id, body, created_at, reply_to_id, \
                       edited_at, deleted_at)",
        )
        .bind(&ids)
        .bind(&conversations)
        .bind(&seqs)
        .bind(&authors)
        .bind(&bodies)
        .bind(&created)
        .bind(&replies)
        .bind(&edited)
        .bind(&deleted)
        .execute(&mut **tx)
        .await?;
        stage.wrote(batch.len()).await;
    }
    for batch in org.chat_reactions.chunks(BATCH) {
        let messages: Vec<Uuid> = batch
            .iter()
            .map(|r| org.chat_messages[r.target].id)
            .collect();
        let users: Vec<Uuid> = batch.iter().map(|r| org.people[r.person].id).collect();
        let kinds: Vec<&str> = batch.iter().map(|r| r.kind).collect();
        let at: Vec<OffsetDateTime> = batch.iter().map(|r| r.at).collect();
        sqlx::query(
            "insert into chat_reactions (message_id, user_id, reaction, created_at) \
             select * from unnest($1::uuid[], $2::uuid[], $3::text[], $4::timestamptz[])",
        )
        .bind(&messages)
        .bind(&users)
        .bind(&kinds)
        .bind(&at)
        .execute(&mut **tx)
        .await?;
        stage.wrote(batch.len()).await;
    }
    Ok(())
}

async fn write_polls(tx: &mut Transaction<'_, Postgres>, org: &SampleOrg) -> anyhow::Result<()> {
    if org.polls.is_empty() {
        return Ok(());
    }
    let posts: Vec<Uuid> = org.polls.iter().map(|p| org.posts[p.post].id).collect();
    let multiple: Vec<bool> = org.polls.iter().map(|p| p.multiple_choice).collect();
    let closes: Vec<Option<OffsetDateTime>> = org.polls.iter().map(|p| p.closes_at).collect();
    let closed: Vec<Option<OffsetDateTime>> = org.polls.iter().map(|p| p.closed_at).collect();
    // Closed by hand by the post's author.
    let closed_by: Vec<Option<Uuid>> = org
        .polls
        .iter()
        .map(|p| p.closed_at.map(|_| org.people[org.posts[p.post].author].id))
        .collect();
    sqlx::query(
        "insert into polls (post_id, multiple_choice, closes_at, closed_at, closed_by) \
         select * from unnest($1::uuid[], $2::bool[], $3::timestamptz[], $4::timestamptz[], \
             $5::uuid[])",
    )
    .bind(&posts)
    .bind(&multiple)
    .bind(&closes)
    .bind(&closed)
    .bind(&closed_by)
    .execute(&mut **tx)
    .await?;
    let mut ids = Vec::new();
    let mut option_posts = Vec::new();
    let mut positions: Vec<i16> = Vec::new();
    let mut texts: Vec<&str> = Vec::new();
    for poll in &org.polls {
        for (position, (id, text)) in poll.options.iter().enumerate() {
            ids.push(*id);
            option_posts.push(org.posts[poll.post].id);
            positions.push(i16::try_from(position)?);
            texts.push(text.as_str());
        }
    }
    sqlx::query(
        "insert into poll_options (id, post_id, position, text) \
         select * from unnest($1::uuid[], $2::uuid[], $3::int2[], $4::text[])",
    )
    .bind(&ids)
    .bind(&option_posts)
    .bind(&positions)
    .bind(&texts)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Counts the sample posts in their groups' hashtag counts, as posting does: one more per post
/// and tag, rows in (group, tag) order as every writer takes them.
async fn count_hashtags(
    tx: &mut Transaction<'_, Postgres>,
    org: &SampleOrg,
    company: Uuid,
) -> Result<(), sqlx::Error> {
    let mut counts: BTreeMap<(Uuid, &str), i32> = BTreeMap::new();
    for post in &org.posts {
        let group = match post.place {
            Place::Company => company,
            Place::Group(group) => org.groups[group].id,
        };
        for tag in &post.hashtags {
            *counts.entry((group, tag.as_str())).or_default() += 1;
        }
    }
    if counts.is_empty() {
        return Ok(());
    }
    let mut groups = Vec::with_capacity(counts.len());
    let mut tags = Vec::with_capacity(counts.len());
    let mut changes = Vec::with_capacity(counts.len());
    for ((group, tag), count) in counts {
        groups.push(group);
        tags.push(tag);
        changes.push(count);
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
    .bind(&changes)
    .execute(&mut **tx)
    .await?;
    Ok(())
}
