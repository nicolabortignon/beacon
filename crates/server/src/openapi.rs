//! The OpenAPI 3.1 description of Beacon's HTTP API, generated from the handlers.

use utoipa::openapi::security::{ApiKey, ApiKeyValue, Http, HttpAuthScheme, SecurityScheme};
use utoipa::{Modify, OpenApi};
use utoipa_axum::router::OpenApiRouter;

use crate::AppState;
use crate::http::{API_PREFIX, documented_api_routes};
use crate::realtime::{RealtimeClientMessage, RealtimeMessage};

#[derive(OpenApi)]
#[openapi(
    info(
        title = "Beacon API",
        // The API's version, not the server's (which `/api/health` reports), so releases don't
        // change the contract.
        version = "1",
        description = "HTTP API of Beacon, the self-hosted company communications platform.\n\n\
                       Version 1 lives under `/api/v1`; the operational endpoints `/api/health` \
                       and `/api/ready` are unversioned. Errors use RFC 9457 problem details \
                       (`application/problem+json`).",
    ),
    tags(
        (name = "system", description = "Liveness, readiness and build identity."),
        (name = "setup", description = "First-run setup, and what anyone may see of the organisation before signing in: its name and its logo."),
        (name = "auth", description = "Signing in and out, changing your password, and password reset links."),
        (name = "sessions", description = "The caller's signed-in devices."),
        (name = "preferences", description = "The caller's own settings: the colour theme, and whether others see when they're active and when they've read their messages."),
        (name = "people", description = "Profiles and the people directory."),
        (name = "invites", description = "Inviting people by link."),
        (name = "groups", description = "Groups, their members and requests to join."),
        (name = "posts", description = "Writing, editing, deleting and pinning posts, and the caller's own settings for them: saved, following, muted."),
        (name = "feeds", description = "The home feed, group feeds, hashtag feeds and the caller's saved posts."),
        (name = "hashtags", description = "Hashtags in use."),
        (name = "search", description = "Searching people, groups, posts and comments, and typeahead."),
        (name = "comments", description = "Comments on posts, with one level of replies."),
        (name = "reactions", description = "Reactions to posts and comments, and who reacted."),
        (name = "views", description = "Who has seen posts."),
        (name = "polls", description = "Voting in polls, closing them, and who voted."),
        (name = "media", description = "Uploads, the images and files attached to posts, and link previews."),
        (name = "notifications", description = "The caller's notifications, and their unread counts."),
        (name = "announcements", description = "Company announcements, pinned until acknowledged, and who has acknowledged them."),
        (name = "chat", description = "One-to-one and group conversations, their people and messages, the caller's last-read marker, read receipts for the caller's own messages, and the mention marker. Only members can read a conversation or learn that it exists."),
        (name = "realtime", description = "The realtime event stream: a WebSocket telling clients what changed, with resume."),
        (name = "moderation", description = "The moderation queue: reports about posts, comments and chat messages, gathered by what they're about, and the decisions on them. For organisation owners and admins, and a group's admins and moderators for its posts and comments."),
        (name = "admin", description = "Running the organisation: people (their roles, deactivating and reactivating them, invited people's invites, and importing people from a CSV file), groups (every group, appointing admins, privacy, deleting and restoring, and required groups), the organisation's name and logo, the audit log, and the current deployment's numbers, for owners and admins, and sample data, for owners."),
    ),
    // Schemas only query parameters refer to, which utoipa doesn't collect by itself, and the
    // messages of the realtime stream, both ways, which a WebSocket carries outside any response.
    components(schemas(
        crate::announcements::AcknowledgementStatus,
        crate::search::SearchType,
        crate::groups_admin::GroupState,
        RealtimeMessage,
        RealtimeClientMessage
    )),
    modifiers(&SecuritySchemes),
)]
struct ApiDoc;

/// How clients authenticate: the web app with the session cookie (and `X-Beacon-Client: web`
/// on unsafe requests), the mobile apps with a bearer token.
struct SecuritySchemes;

impl Modify for SecuritySchemes {
    fn modify(&self, openapi: &mut utoipa::openapi::OpenApi) {
        let components = openapi.components.get_or_insert_with(Default::default);
        components.add_security_scheme(
            "session",
            SecurityScheme::ApiKey(ApiKey::Cookie(ApiKeyValue::with_description(
                "beacon_session",
                "The web app's HttpOnly session cookie: `beacon_session` over plain HTTP, \
                 `__Host-beacon_session` over HTTPS (only that name counts there). Unsafe \
                 requests (POST, PUT, PATCH, DELETE) must also send `X-Beacon-Client: web`.",
            ))),
        );
        components.add_security_scheme(
            "bearer",
            SecurityScheme::Http(
                Http::builder()
                    .scheme(HttpAuthScheme::Bearer)
                    .description(Some("The mobile apps' session token."))
                    .build(),
            ),
        );
    }
}

/// The OpenAPI document.
pub fn document() -> utoipa::openapi::OpenApi {
    let mut document = OpenApiRouter::<AppState>::with_openapi(ApiDoc::openapi())
        .nest(API_PREFIX, documented_api_routes())
        .into_openapi();
    // Cargo always sets CARGO_PKG_LICENSE (empty here), which utoipa turns into an empty license.
    document.info.license = None;
    document
}

/// The OpenAPI document as pretty-printed JSON with a trailing newline: the exact content of
/// `contracts/openapi.json`. Map keys are sorted, so the output is stable.
pub fn to_json() -> String {
    let mut json =
        serde_json::to_string_pretty(&document()).expect("the OpenAPI document serializes");
    json.push('\n');
    json
}
