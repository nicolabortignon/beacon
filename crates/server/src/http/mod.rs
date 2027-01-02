//! HTTP routing: the JSON API under `/api`, the web app for every other path.

mod extract;
pub(crate) mod health;
mod middleware;
mod problem;
mod static_files;

use std::sync::LazyLock;

use axum::Router;
use axum::extract::{DefaultBodyLimit, OriginalUri, Request};
use axum::http::{HeaderValue, header};
use axum::middleware::{Next, from_fn, from_fn_with_state};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get};
pub use extract::{ApiJson, ApiQuery, Db, RequestMeta};
pub use problem::{ApiError, ErrorCode, FieldError, Problem};
use utoipa_axum::router::OpenApiRouter;
use utoipa_axum::routes;

use crate::auth::{csrf, handlers as auth, password_change, session};
use crate::chat::{
    self, actions as chat_actions, members as chat_members, messages as chat_messages,
    receipts as chat_receipts,
};
use crate::groups::{self, members, requests};
use crate::media::{serve as media, upload as uploads};
use crate::moderation::{actions as moderation_actions, queue as moderation, reports};
use crate::{
    AppState, announcements, audit_log, comments, deployment, feed, groups_admin, hashtags,
    invites, link_previews, notifications, openapi, org_chart, organisation, password_resets,
    people_admin, people_import, photos, polls, post_settings, posts, preferences, reactions,
    realtime, required_groups, sample_data, search, setup, users, views,
};

/// Where the JSON API is mounted.
pub(crate) const API_PREFIX: &str = "/api";

/// Builds the complete HTTP application.
pub fn app(state: AppState) -> Router {
    let api = Router::from(documented_api_routes())
        .route("/v1/openapi.json", get(openapi_json))
        // Errors under /api are problem+json; the 405 fallback must follow the routes.
        .fallback(problem::not_found)
        .method_not_allowed_fallback(problem::method_not_allowed)
        .layer(from_fn(session::refresh_cookie))
        .layer(from_fn_with_state(state.clone(), csrf::check_origin))
        .layer(from_fn(no_store_for_v1));

    let router = Router::new()
        .nest(API_PREFIX, api)
        // The nested fallback covers `/api` and `/api/<anything>` but not `/api/` itself.
        .route("/api/", any(problem::not_found))
        .merge(static_files::routes(state.web_dir()));
    middleware::wrap(router)
        .layer(from_fn_with_state(
            state.clone(),
            middleware::strict_transport_security,
        ))
        .with_state(state)
}

/// The API endpoints described in the OpenAPI document, relative to [`API_PREFIX`]. Routes and
/// documentation come from the same handlers, so they can't drift apart.
pub(crate) fn documented_api_routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(health::health))
        .routes(routes!(health::ready))
        .routes(routes!(setup::status, setup::complete))
        .routes(routes!(auth::login))
        .routes(routes!(auth::logout))
        .routes(routes!(auth::current))
        .routes(routes!(auth::list_sessions))
        .routes(routes!(auth::revoke_session))
        .routes(routes!(auth::revoke_other_sessions))
        .routes(routes!(password_change::change))
        .routes(routes!(preferences::get, preferences::update))
        .routes(routes!(users::update_me))
        .routes(routes!(users::list))
        .routes(routes!(users::facets))
        .routes(routes!(users::get))
        .routes(routes!(photos::set_mine, photos::remove_mine))
        .routes(routes!(photos::remove_theirs))
        .routes(routes!(org_chart::top))
        .routes(routes!(org_chart::reports))
        .routes(routes!(org_chart::chain))
        .routes(routes!(invites::create, invites::list))
        .routes(routes!(invites::revoke))
        .routes(routes!(invites::preview))
        .routes(routes!(invites::accept))
        .routes(routes!(groups::list, groups::create))
        .routes(routes!(groups::get, groups::update))
        .routes(routes!(groups::archive))
        .routes(routes!(groups::unarchive))
        .routes(routes!(members::join))
        .routes(routes!(requests::cancel))
        .routes(routes!(requests::list))
        .routes(routes!(requests::approve))
        .routes(routes!(requests::decline))
        .routes(routes!(members::list, members::add))
        .routes(routes!(members::change_role, members::remove))
        .routes(routes!(feed::group, posts::create))
        .routes(routes!(posts::get, posts::update, posts::delete))
        .routes(routes!(posts::pin, posts::unpin))
        .routes(routes!(
            post_settings::save_post,
            post_settings::unsave_post
        ))
        .routes(routes!(
            post_settings::follow_post,
            post_settings::unfollow_post
        ))
        .routes(routes!(
            post_settings::mute_post,
            post_settings::unmute_post
        ))
        .routes(routes!(post_settings::list_saved))
        .routes(routes!(feed::home))
        .routes(routes!(feed::seen))
        .routes(routes!(hashtags::list))
        .routes(routes!(feed::hashtag))
        .routes(routes!(search::search))
        .routes(routes!(search::typeahead))
        .routes(routes!(comments::list, comments::create))
        .routes(routes!(comments::replies))
        .routes(routes!(comments::update, comments::delete))
        .routes(routes!(reactions::set_on_post, reactions::remove_from_post))
        .routes(routes!(reactions::list_for_post))
        .routes(routes!(
            reactions::set_on_comment,
            reactions::remove_from_comment
        ))
        .routes(routes!(reactions::list_for_comment))
        .routes(routes!(views::report))
        .routes(routes!(views::seen_by))
        .routes(routes!(polls::vote, polls::withdraw))
        .routes(routes!(polls::close))
        .routes(routes!(polls::voters))
        .routes(routes!(realtime::socket::connect))
        // Uploads stream their own bodies, up to BEACON_UPLOAD_MAX_MB; every other route keeps
        // axum's default limit.
        .merge(
            OpenApiRouter::new()
                .routes(routes!(uploads::create))
                .layer(DefaultBodyLimit::disable()),
        )
        .routes(routes!(uploads::delete))
        .routes(routes!(media::get))
        .routes(routes!(link_previews::preview))
        .routes(routes!(
            sample_data::status,
            sample_data::add,
            sample_data::remove
        ))
        .routes(routes!(notifications::list))
        .routes(routes!(notifications::counts))
        .routes(routes!(notifications::mark_read))
        .routes(routes!(notifications::mark_all_read))
        .routes(routes!(announcements::publish, announcements::list))
        .routes(routes!(announcements::pending))
        .routes(routes!(announcements::get, announcements::unpublish))
        .routes(routes!(announcements::acknowledge))
        .routes(routes!(announcements::end))
        .routes(routes!(announcements::acknowledgements))
        .routes(routes!(audit_log::list))
        .routes(routes!(people_admin::list))
        .routes(routes!(people_admin::change_role))
        .routes(routes!(people_admin::deactivate))
        .routes(routes!(people_admin::reactivate))
        .routes(routes!(
            people_admin::renew_invite,
            people_admin::revoke_invite
        ))
        .routes(routes!(password_resets::create, password_resets::revoke))
        .routes(routes!(password_resets::preview))
        .routes(routes!(password_resets::complete))
        .routes(routes!(groups_admin::list))
        .routes(routes!(groups_admin::appoint_admin))
        .routes(routes!(groups_admin::change_privacy))
        .routes(routes!(groups_admin::delete))
        .routes(routes!(groups_admin::restore))
        .routes(routes!(
            required_groups::get,
            required_groups::set,
            required_groups::stop
        ))
        .routes(routes!(required_groups::preview))
        .routes(routes!(organisation::update))
        .routes(routes!(organisation::set_logo, organisation::remove_logo))
        .routes(routes!(organisation::logo))
        .routes(routes!(deployment::stats::get))
        // Imports carry a file of up to 1 MiB, escaped in JSON.
        .merge(
            OpenApiRouter::new()
                .routes(routes!(people_import::preview))
                .routes(routes!(people_import::apply))
                .layer(DefaultBodyLimit::max(people_import::MAX_REQUEST_BYTES)),
        )
        .routes(routes!(chat::list, chat::create))
        .routes(routes!(chat::start_direct))
        .routes(routes!(chat::get, chat::update))
        .routes(routes!(chat_members::list, chat_members::add))
        .routes(routes!(chat_members::change_role, chat_members::remove))
        .routes(routes!(chat_messages::list, chat_messages::send))
        .routes(routes!(chat_messages::mark_read))
        .routes(routes!(chat_actions::edit, chat_actions::delete))
        .routes(routes!(
            chat_actions::set_reaction,
            chat_actions::remove_reaction
        ))
        .routes(routes!(chat_actions::list_reactions))
        .routes(routes!(chat_receipts::seen_by))
        .routes(routes!(reports::report_post))
        .routes(routes!(reports::report_comment))
        .routes(routes!(reports::report_message))
        .routes(routes!(moderation::overview))
        .routes(routes!(moderation::list))
        .routes(routes!(moderation::get))
        .routes(routes!(moderation_actions::dismiss))
        .routes(routes!(moderation_actions::remove))
}

async fn openapi_json() -> impl IntoResponse {
    static JSON: LazyLock<String> = LazyLock::new(openapi::to_json);
    ([(header::CONTENT_TYPE, "application/json")], JSON.as_str())
}

/// Version 1 responses carry personal data and secrets: no cache may keep them. The
/// operational endpoints keep their own headers.
async fn no_store_for_v1(request: Request, next: Next) -> Response {
    // Inside the nested API router the path has lost its `/api` prefix.
    let path = request
        .extensions()
        .get::<OriginalUri>()
        .map_or(request.uri().path(), |original| original.path());
    let v1 = path.starts_with("/api/v1/");
    let mut response = next.run(request).await;
    if v1 {
        response
            .headers_mut()
            .entry(header::CACHE_CONTROL)
            .or_insert(HeaderValue::from_static("no-store"));
    }
    response
}
