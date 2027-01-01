//! Driving the chat API in tests: starting conversations, sending messages, reading them.

use axum::http::StatusCode;
use serde_json::{Value, json};
use uuid::Uuid;

use super::accounts::TestApp;
use super::groups::{Person, answer, id_of};

pub const CONVERSATIONS: &str = "/api/v1/conversations";

/// `/api/v1/conversations/{id}` followed by `rest`.
pub fn conversation_uri(conversation: &Value, rest: &str) -> String {
    format!("{CONVERSATIONS}/{}{rest}", id_of(conversation))
}

/// The bodies of a page's messages, in order.
pub fn bodies(page: &Value) -> Vec<String> {
    page["items"]
        .as_array()
        .expect("items")
        .iter()
        .map(|message| message["body"].as_str().expect("a body").to_owned())
        .collect()
}

impl TestApp {
    /// `by`'s one-to-one with `with`, started if need be.
    pub async fn direct(&self, by: &Person, with: &Person) -> Value {
        let (status, conversation) = answer(
            self.send(
                by.post(&format!("{CONVERSATIONS}/direct"))
                    .json(json!({"userId": with.id})),
            )
            .await,
        )
        .await;
        assert!(
            status == StatusCode::CREATED || status == StatusCode::OK,
            "starting a one-to-one: {status} {conversation}"
        );
        conversation
    }

    /// A group conversation started by `by` with `members`.
    pub async fn group_chat(&self, by: &Person, members: &[&Person], name: Option<&str>) -> Value {
        let ids: Vec<Uuid> = members.iter().map(|person| person.id).collect();
        let (status, conversation) = answer(
            self.send(
                by.post(CONVERSATIONS)
                    .json(json!({"memberIds": ids, "name": name})),
            )
            .await,
        )
        .await;
        assert_eq!(
            status,
            StatusCode::CREATED,
            "starting a group: {conversation}"
        );
        conversation
    }

    /// Sends `body` to `conversation` as `by`, returning the message.
    pub async fn say(&self, by: &Person, conversation: &Value, body: &str) -> Value {
        let (status, message) = answer(
            self.send(
                by.post(&conversation_uri(conversation, "/messages"))
                    .json(json!({"body": body})),
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "sending {body:?}: {message}");
        message
    }

    /// The first page of `conversation`'s messages, as `viewer` reads them.
    pub async fn messages(&self, viewer: &Person, conversation: &Value) -> Value {
        let (status, page) = answer(
            self.send(viewer.get(&conversation_uri(conversation, "/messages?limit=50")))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{page}");
        page
    }

    /// `conversation` as `viewer` sees it.
    pub async fn conversation(&self, viewer: &Person, conversation: &Value) -> Value {
        let (status, conversation) = answer(
            self.send(viewer.get(&conversation_uri(conversation, "")))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{conversation}");
        conversation
    }

    /// The first page of `viewer`'s conversations (up to 50).
    pub async fn conversations(&self, viewer: &Person) -> Vec<Value> {
        let (status, page) = answer(
            self.send(viewer.get(&format!("{CONVERSATIONS}?limit=50")))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{page}");
        page["items"].as_array().expect("items").clone()
    }

    /// `viewer`'s unread counts.
    pub async fn unread_counts(&self, viewer: &Person) -> Value {
        let (status, counts) =
            answer(self.send(viewer.get("/api/v1/me/unread-counts")).await).await;
        assert_eq!(status, StatusCode::OK, "{counts}");
        counts
    }
}
