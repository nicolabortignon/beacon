//! Driving the groups and posts API in tests: an organisation whose people are signed in
//! without the cost of password hashing, groups, posts, and reading the answers.

use std::time::Duration;

use axum::body::Body;
use axum::http::{Response, StatusCode};
use beacon_server::auth::token::Token;
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use tokio::task::JoinHandle;
use uuid::Uuid;

use super::accounts::{Call, TestApp};
use super::body_bytes;

/// Someone signed in on a mobile device.
#[derive(Debug, Clone)]
pub struct Person {
    pub id: Uuid,
    pub token: String,
}

impl Person {
    pub fn get(&self, uri: &str) -> Call {
        Call::get(uri).bearer(&self.token)
    }

    pub fn post(&self, uri: &str) -> Call {
        Call::post(uri).bearer(&self.token)
    }

    pub fn patch(&self, uri: &str, body: Value) -> Call {
        Call::patch(uri).bearer(&self.token).json(body)
    }

    pub fn put(&self, uri: &str, body: Value) -> Call {
        Call::put(uri).bearer(&self.token).json(body)
    }

    pub fn delete(&self, uri: &str) -> Call {
        Call::delete(uri).bearer(&self.token)
    }
}

/// An answer: its status and its JSON body (`null` when empty).
pub async fn answer(response: Response<Body>) -> (StatusCode, Value) {
    let status = response.status();
    let bytes = body_bytes(response).await;
    let body = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).expect("the body is JSON")
    };
    (status, body)
}

/// An answer's status and problem `code` (`null` for success).
pub async fn code(response: Response<Body>) -> (StatusCode, Value) {
    let (status, body) = answer(response).await;
    (status, body.get("code").cloned().unwrap_or(Value::Null))
}

/// The IDs of a list's `items`.
pub fn ids(list: &Value) -> Vec<String> {
    list.as_array()
        .expect("a list")
        .iter()
        .map(|item| item["id"].as_str().expect("an id").to_owned())
        .collect()
}

pub fn id_of(value: &Value) -> Uuid {
    value["id"].as_str().expect("an id").parse().unwrap()
}

impl TestApp {
    /// Completes setup (which creates the company group), returning the owner.
    pub async fn organisation(&self) -> Person {
        let owner = self.set_up().await;
        Person {
            id: owner.id(),
            token: owner.token,
        }
    }

    /// Someone with `org_role` who joined by invite (so they're in the company group), signed
    /// in on a mobile device.
    pub async fn person(&self, name: &str, org_role: &str) -> Person {
        let id = Uuid::now_v7();
        let email = format!("{}@example.com", name.to_lowercase().replace(' ', "."));
        sqlx::query(
            "insert into users (id, email, display_name, org_role) values ($1, $2, $3, $4)",
        )
        .bind(id)
        .bind(email)
        .bind(name)
        .bind(org_role)
        .execute(&self.db)
        .await
        .unwrap();
        sqlx::query(
            "insert into group_members (group_id, user_id, role) \
             select id, $1, case when $2 = 'member' then 'member' else 'admin' end \
             from groups where is_company",
        )
        .bind(id)
        .bind(org_role)
        .execute(&self.db)
        .await
        .unwrap();
        let token = Token::generate();
        sqlx::query(
            "insert into sessions (user_id, token_hash, client, expires_at) \
             values ($1, $2, 'mobile', now() + interval '1 day')",
        )
        .bind(id)
        .bind(&token.hash()[..])
        .execute(&self.db)
        .await
        .unwrap();
        Person {
            id,
            token: token.as_str().to_owned(),
        }
    }

    /// Creates a group as `by` (its admin), returning it.
    pub async fn group(&self, by: &Person, name: &str, privacy: &str) -> Value {
        let response = self
            .send(
                by.post("/api/v1/groups")
                    .json(json!({"name": name, "privacy": privacy})),
            )
            .await;
        let (status, group) = answer(response).await;
        assert_eq!(status, StatusCode::CREATED, "creating {name}: {group}");
        group
    }

    /// Puts `person` in `group` as `role`, straight in the database.
    pub async fn make_member(&self, group: &Value, person: &Person, role: &str) {
        sqlx::query(
            "insert into group_members (group_id, user_id, role) values ($1, $2, $3) \
             on conflict (group_id, user_id) do update set role = excluded.role",
        )
        .bind(id_of(group))
        .bind(person.id)
        .bind(role)
        .execute(&self.db)
        .await
        .unwrap();
    }

    /// The company group.
    pub async fn company_group(&self, viewer: &Person) -> Value {
        let id: Uuid = sqlx::query_scalar("select id from groups where is_company")
            .fetch_one(&self.db)
            .await
            .unwrap();
        let (status, group) =
            answer(self.send(viewer.get(&format!("/api/v1/groups/{id}"))).await).await;
        assert_eq!(status, StatusCode::OK, "{group}");
        group
    }

    /// Posts `body` to `group` as `by`, returning the post.
    pub async fn write(&self, by: &Person, group: &Value, body: &str) -> Value {
        let (status, post) = answer(
            self.send(
                by.post(&format!("/api/v1/groups/{}/posts", id_of(group)))
                    .json(json!({"body": body})),
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "posting {body:?}: {post}");
        post
    }

    /// Writes `count` posts to `group` as `by` straight in the database (past the rate limit),
    /// oldest first, returning their IDs.
    pub async fn seed_posts(&self, by: &Person, group: &Value, count: usize) -> Vec<Uuid> {
        let mut ids = Vec::with_capacity(count);
        for n in 0..count {
            let id = Uuid::now_v7();
            sqlx::query(
                "insert into posts (id, group_id, author_id, body) values ($1, $2, $3, $4)",
            )
            .bind(id)
            .bind(id_of(group))
            .bind(by.id)
            .bind(format!("Seeded post {n}"))
            .execute(&self.db)
            .await
            .unwrap();
            ids.push(id);
        }
        ids
    }

    /// Deactivates `person`, as an admin would.
    pub async fn deactivate(&self, person: &Person) {
        sqlx::query(
            "update users set status = 'deactivated', deactivated_at = now() where id = $1",
        )
        .bind(person.id)
        .execute(&self.db)
        .await
        .unwrap();
    }

    /// The details of the audit entries with `action` about `target`, oldest first.
    pub async fn audited(&self, action: &str, target: Uuid) -> Vec<Value> {
        self.audit(action)
            .await
            .into_iter()
            .filter(|entry| entry.target_id == Some(target))
            .map(|entry| entry.details)
            .collect()
    }
}

/// `fields` of `object`, with a field that's missing answered as `"missing"`, so a field left out
/// can't pass for `null`.
fn fields_of(object: &Value, fields: &[&str]) -> Value {
    fields
        .iter()
        .map(|&field| {
            let value = object.get(field).cloned().unwrap_or(json!("missing"));
            (field.to_owned(), value)
        })
        .collect()
}

/// A post without media: no attachments and no link preview, as a post answers when it has
/// neither (the test servers' link previews are off unless a test turns them on).
pub fn assert_no_media(post: &Value) {
    assert_eq!(
        fields_of(post, &["attachments", "linkPreview"]),
        json!({"attachments": [], "linkPreview": null}),
        "{post}"
    );
}

/// A post nobody has engaged with yet: no poll, no reactions, comments or views, and so no
/// faces. (What the caller may do with it depends on who they are; each test checks that
/// itself.)
pub fn assert_no_engagement(post: &Value) {
    assert_eq!(
        fields_of(
            post,
            &[
                "poll",
                "reactions",
                "commentCount",
                "seenCount",
                "recentlySeenBy"
            ]
        ),
        json!({
            "poll": null,
            "reactions": {
                "counts": {
                    "like": 0, "love": 0, "celebrate": 0, "thanks": 0,
                    "insightful": 0, "funny": 0, "sad": 0,
                },
                "total": 0,
                "viewerReaction": null,
                "recent": [],
            },
            "commentCount": 0,
            "seenCount": 0,
            "recentlySeenBy": [],
        }),
        "{post}"
    );
}

/// Both of the above: a post without media that nobody has engaged with.
pub fn assert_placeholders(post: &Value) {
    assert_no_media(post);
    assert_no_engagement(post);
}

/// `/api/v1/groups/{id}` and below.
pub fn group_uri(group: &Value, rest: &str) -> String {
    format!("/api/v1/groups/{}{rest}", id_of(group))
}

/// `/api/v1/posts/{id}` and below.
pub fn post_uri(post: &Value, rest: &str) -> String {
    format!("/api/v1/posts/{}{rest}", id_of(post))
}

/// Sends `call` from a task of its own, so the test can go on while it waits for a lock.
pub fn send_in_background(app: &TestApp, call: Call) -> JoinHandle<(StatusCode, Value)> {
    let app = app.clone();
    tokio::spawn(async move { answer(app.send(call).await).await })
}

/// Begins a transaction of the test's own that holds the row of `table` with `id` (for polls,
/// the post's ID) locked until it commits or is dropped.
pub async fn hold_row(app: &TestApp, table: &str, id: Uuid) -> Transaction<'static, Postgres> {
    let sql = match table {
        "groups" => "select 1 from groups where id = $1 for update",
        "posts" => "select 1 from posts where id = $1 for update",
        "polls" => "select 1 from polls where post_id = $1 for update",
        "conversations" => "select 1 from conversations where id = $1 for update",
        "moderation_cases" => "select 1 from moderation_cases where id = $1 for update",
        _ => panic!("no lock for {table}"),
    };
    let mut held = app.db.begin().await.unwrap();
    sqlx::query(sql).bind(id).execute(&mut *held).await.unwrap();
    held
}

/// Waits until `count` sessions of the test's database are waiting for a lock.
pub async fn until_waiting_for_locks(app: &TestApp, count: i64) {
    for _ in 0..1000 {
        let waiting: i64 = sqlx::query_scalar(
            "select count(*) from pg_stat_activity \
             where datname = current_database() and wait_event_type = 'Lock'",
        )
        .fetch_one(&app.db)
        .await
        .unwrap();
        if waiting >= count {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("{count} requests never queued for the lock");
}
