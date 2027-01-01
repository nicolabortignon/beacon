//! Driving the engagement API in tests: comments, reactions, views and polls.

use axum::http::StatusCode;
use serde_json::{Value, json};

use super::accounts::TestApp;
use super::groups::{Person, answer, id_of, post_uri};

/// The seven reactions, in display order.
pub const REACTIONS: [&str; 7] = [
    "like",
    "love",
    "celebrate",
    "thanks",
    "insightful",
    "funny",
    "sad",
];

/// `/api/v1/comments/{id}` and below.
pub fn comment_uri(comment: &Value, rest: &str) -> String {
    format!("/api/v1/comments/{}{rest}", id_of(comment))
}

/// Reaction counts with `counts` for the named types and zero for the others.
pub fn counts(counts: &[(&str, i64)]) -> Value {
    let mut all = serde_json::Map::new();
    for reaction in REACTIONS {
        let count = counts
            .iter()
            .find(|(named, _)| *named == reaction)
            .map_or(0, |(_, count)| *count);
        all.insert(reaction.to_owned(), json!(count));
    }
    Value::Object(all)
}

/// A reaction summary with no reactions.
pub fn no_reactions() -> Value {
    json!({"counts": counts(&[]), "total": 0, "viewerReaction": null})
}

impl TestApp {
    /// Comments `body` on `post` as `by`, returning the comment.
    pub async fn comment(&self, by: &Person, post: &Value, body: &str) -> Value {
        let (status, comment) = answer(
            self.send(
                by.post(&post_uri(post, "/comments"))
                    .json(json!({"body": body})),
            )
            .await,
        )
        .await;
        assert_eq!(
            status,
            StatusCode::CREATED,
            "commenting {body:?}: {comment}"
        );
        comment
    }

    /// Replies `body` to `parent` (a comment on `post`) as `by`, returning the reply.
    pub async fn reply(&self, by: &Person, post: &Value, parent: &Value, body: &str) -> Value {
        let (status, reply) = answer(
            self.send(
                by.post(&post_uri(post, "/comments"))
                    .json(json!({"body": body, "parentId": parent["id"]})),
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "replying {body:?}: {reply}");
        reply
    }

    /// `GET uri` as `viewer`, which must answer 200, returning the body.
    pub async fn read(&self, viewer: &Person, uri: &str) -> Value {
        let (status, body) = answer(self.send(viewer.get(uri)).await).await;
        assert_eq!(status, StatusCode::OK, "{uri}: {body}");
        body
    }
}

/// `time` from now, as RFC 3339.
pub fn from_now(time: time::Duration) -> String {
    (time::OffsetDateTime::now_utc() + time)
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap()
}

impl TestApp {
    /// Posts `body` to `group` as `by`, with `poll`, returning the post.
    pub async fn write_poll(&self, by: &Person, group: &Value, body: &str, poll: Value) -> Value {
        let (status, post) = answer(
            self.send(
                by.post(&super::groups::group_uri(group, "/posts"))
                    .json(json!({"body": body, "poll": poll})),
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "posting a poll: {post}");
        post
    }
}
