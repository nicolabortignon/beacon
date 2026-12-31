//! Hashtags: the ones in use, for typeahead and discovery, counted over the posts the caller may
//! read, so a secret group's hashtags never show to outsiders.

use axum::Json;
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};

use crate::auth::session::AuthSession;
use crate::content;
use crate::groups::escape_like;
use crate::http::{ApiError, ApiQuery, Problem};
use crate::page;
use crate::policy::sql_can_read_posts;

/// Default number of hashtags listed.
const DEFAULT_LIMIT: i64 = 10;
/// Most hashtags listed.
const MAX_LIMIT: i64 = 20;

/// Hashtag query parameters.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct HashtagQuery {
    /// The start of the hashtags, with or without `#`; empty lists the most used.
    #[param(example = "lau")]
    pub q: Option<String>,
    /// How many, 1 to 20 (default 10).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 20)]
    pub limit: Option<String>,
}

/// A hashtag and how many posts the caller can read with it.
#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct HashtagCount {
    /// Normalised: NFC, lowercase, without `#`.
    #[schema(example = "launch")]
    pub tag: String,
    /// Posts with it that the caller can read.
    pub post_count: i64,
}

/// Hashtags in use.
#[derive(Debug, Serialize, ToSchema)]
pub struct HashtagList {
    /// Most used first.
    pub items: Vec<HashtagCount>,
}

/// Hashtags
///
/// Hashtags that start with `q`, most used first, counting only posts the caller may read.
#[utoipa::path(
    get,
    path = "/v1/hashtags",
    tag = "hashtags",
    operation_id = "listHashtags",
    security(("session" = []), ("bearer" = [])),
    params(HashtagQuery),
    responses(
        (status = 200, description = "Hashtags.", body = HashtagList),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `limit`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn list(
    auth: AuthSession,
    ApiQuery(query): ApiQuery<HashtagQuery>,
) -> Result<Json<HashtagList>, ApiError> {
    let limit = page::limit(query.limit.as_deref(), DEFAULT_LIMIT, MAX_LIMIT)?;
    let typed = query.q.as_deref().map(str::trim).unwrap_or_default();
    let typed = typed.strip_prefix('#').unwrap_or(typed);
    let prefix = if typed.is_empty() {
        String::new()
    } else {
        match content::normalise_hashtag(typed) {
            Some(prefix) => prefix,
            // No hashtag starts like this.
            None => return Ok(Json(HashtagList { items: Vec::new() })),
        }
    };
    let items = sqlx::query_as::<_, HashtagCount>(concat!(
        "select h.tag, count(*) as post_count \
         from post_hashtags h join posts p on p.id = h.post_id \
         join groups g on g.id = p.group_id \
         left join group_members vm on vm.group_id = g.id and vm.user_id = $1 \
         where h.tag like $2 and p.deleted_at is null and ",
        sql_can_read_posts!(),
        " group by h.tag order by post_count desc, h.tag limit $3"
    ))
    .bind(auth.user.id)
    .bind(format!("{}%", escape_like(&prefix)))
    .bind(limit)
    .fetch_all(&auth.db)
    .await?;
    Ok(Json(HashtagList { items }))
}
