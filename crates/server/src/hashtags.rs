//! Hashtags: the ones in use, for typeahead and discovery, counted over the posts the caller may
//! read, so a secret group's hashtags never show to outsiders (the organisation's owners and
//! admins read every group, so theirs include them). Counts come from `group_hashtag_counts`
//! (posts per group and tag, kept in step by every write), summed over the groups the caller may
//! read: open groups and their own, and for owners and admins every group. Nothing global is consulted, not even
//! to choose candidates, so a tag used only in groups the caller can't read never shows and never
//! pushes another tag out of the list.

use axum::Json;
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};

use crate::auth::session::AuthSession;
use crate::content;
use crate::http::{ApiError, ApiQuery, Problem};
use crate::page;
use crate::policy::{self, sql_can_read_posts};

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

/// The tags meeting `$tag_condition`, with their posts summed over the groups the caller (`$1`,
/// who reads every group when `$3`) may read, most used first (`$2` of them).
///
/// The readable groups are gathered into an array first rather than joined: with a join,
/// Postgres 19 pre-aggregates the counts by (tag, group) below it, which is their primary key,
/// so it groups every row for nothing (about four times slower over 114,000 counts). The array
/// also lets a prefix walk the primary key: group by group, a range of tags.
macro_rules! sum_readable_counts {
    ($tag_condition:literal) => {
        concat!(
            "select c.tag, sum(c.post_count)::int8 as post_count \
             from group_hashtag_counts c \
             where ",
            $tag_condition,
            " and c.group_id = any (array( \
               select g.id from groups g \
               left join group_members vm on vm.group_id = g.id and vm.user_id = $1 \
               where ",
            sql_can_read_posts!("$3"),
            ")) group by c.tag order by post_count desc, c.tag limit $2"
        )
    };
}

/// The first string after every string that starts with `prefix`, in byte order (which is code
/// point order): `prefix` with its last character replaced by the next one. `None` when there is
/// none, as when every character is U+10FFFF.
fn prefix_end(prefix: &str) -> Option<String> {
    let mut chars: Vec<char> = prefix.chars().collect();
    while let Some(last) = chars.pop() {
        if let Some(next) = (u32::from(last) + 1..=u32::from(char::MAX)).find_map(char::from_u32) {
            chars.push(next);
            return Some(chars.into_iter().collect());
        }
    }
    None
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
    let reads_all = policy::reads_every_group(auth.user.org_role);
    let items = if prefix.is_empty() {
        sqlx::query_as::<_, HashtagCount>(sum_readable_counts!("true"))
            .bind(auth.user.id)
            .bind(limit)
            .bind(reads_all)
            .fetch_all(&auth.db)
            .await?
    } else {
        // Tags never contain U+10FFFF, so none starts with a prefix that has no end.
        let Some(end) = prefix_end(&prefix) else {
            return Ok(Json(HashtagList { items: Vec::new() }));
        };
        // A range rather than LIKE: the index serves it even under a generic plan.
        sqlx::query_as::<_, HashtagCount>(sum_readable_counts!("c.tag >= $4 and c.tag < $5"))
            .bind(auth.user.id)
            .bind(limit)
            .bind(reads_all)
            .bind(&prefix)
            .bind(end)
            .fetch_all(&auth.db)
            .await?
    };
    Ok(Json(HashtagList { items }))
}

#[cfg(test)]
mod tests {
    use super::prefix_end;

    #[test]
    fn a_prefix_ends_where_its_last_character_would_be_followed() {
        assert_eq!(prefix_end("lau").as_deref(), Some("lav"));
        assert_eq!(prefix_end("z").as_deref(), Some("{"));
        assert_eq!(prefix_end("caf\u{e9}").as_deref(), Some("caf\u{ea}"));
        assert_eq!(prefix_end("i\u{307}").as_deref(), Some("i\u{308}"));
        assert_eq!(
            prefix_end("\u{d7ff}").as_deref(),
            Some("\u{e000}"),
            "past the surrogates"
        );
        assert_eq!(prefix_end("a\u{10ffff}").as_deref(), Some("b"));
        assert_eq!(prefix_end("\u{10ffff}"), None);
        assert_eq!(prefix_end(""), None);
    }
}
