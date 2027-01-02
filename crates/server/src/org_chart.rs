//! The org chart: active people arranged by reporting line, served a level at a time.
//!
//! Lines follow `users.manager_id` to active managers only, as profiles do: someone whose manager
//! is deactivated (or unset) is at the top. Nothing here follows a line without a bound, so data
//! with a reporting loop (which the API can't create) is answered, never looped over.

use axum::Json;
use axum::extract::Path;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::auth::session::AuthSession;
use crate::http::{ApiError, ApiQuery, Problem};
use crate::photos::PersonPhoto;
use crate::policy;

/// A person in the org chart.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct OrgChartPerson {
    pub id: Uuid,
    #[schema(example = "Ada Lovelace")]
    pub display_name: String,
    #[schema(required = true, example = "Analyst")]
    pub job_title: Option<String>,
    #[schema(required = true, example = "Engines")]
    pub department: Option<String>,
    /// Their profile photo; `null` without one, when clients show their initials.
    #[sqlx(rename = "photo_media_id")]
    #[schema(required = true)]
    pub photo: Option<PersonPhoto>,
    /// Active people who report to them directly.
    #[schema(minimum = 0, example = 4)]
    pub report_count: i64,
}

/// A page of one level of the org chart.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct OrgChartPage {
    pub items: Vec<OrgChartPerson>,
    /// Pass as `cursor` for the next page; `null` on the last page.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
}

/// Where a person sits in the org chart.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct OrgChartChain {
    /// From the highest manager reachable down to the person, who comes last. It stops at
    /// someone without an active manager, before meeting anyone twice, or after 64 people.
    pub people: Vec<OrgChartPerson>,
}

/// Paging through a level.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct LevelQuery {
    /// The `nextCursor` of the previous page.
    pub cursor: Option<String>,
    /// Page size, 1 to 200 (default 50).
    #[param(value_type = Option<u32>, minimum = 1, maximum = 200)]
    pub limit: Option<String>,
}

/// Default page size.
const DEFAULT_PAGE: i64 = 50;
/// Largest page.
const MAX_PAGE: i64 = 200;

/// Where a page ends. Opaque to clients: base64url-encoded JSON, tagged with the list it
/// belongs to, so a cursor from one list is refused by another.
#[derive(Debug, Serialize, Deserialize)]
struct Cursor {
    #[serde(rename = "v")]
    version: u8,
    /// Which list: `"top"`, or the manager whose reports these are.
    #[serde(rename = "l")]
    list: String,
    /// The top only: whether the last person had no reports (managers come first).
    #[serde(rename = "z", default, skip_serializing_if = "Option::is_none")]
    no_reports: Option<bool>,
    /// Sort name (lowercase display name) of the last person.
    #[serde(rename = "n")]
    name: String,
    #[serde(rename = "i")]
    id: Uuid,
}

impl Cursor {
    const VERSION: u8 = 1;
    const TOP: &'static str = "top";

    fn encode(&self) -> String {
        URL_SAFE_NO_PAD.encode(serde_json::to_vec(self).expect("cursors serialize"))
    }

    /// The cursor in `text`, if it's one that `list` made: with a name someone listed could have
    /// (a NUL can't even reach Postgres).
    fn decode(text: &str, list: &str) -> Option<Self> {
        let bytes = URL_SAFE_NO_PAD.decode(text).ok()?;
        let cursor: Self = serde_json::from_slice(&bytes).ok()?;
        let top = list == Self::TOP;
        (cursor.version == Self::VERSION
            && cursor.list == list
            && cursor.no_reports.is_some() == top
            && crate::page::fits_cursor(&cursor.name))
        .then_some(cursor)
    }
}

#[derive(sqlx::FromRow)]
struct LevelRow {
    #[sqlx(flatten)]
    person: OrgChartPerson,
    sort_name: String,
}

/// How many active people report directly to the person aliased `$person`, as a literal for
/// `concat!`.
macro_rules! report_count {
    ($person:literal) => {
        concat!(
            "(select count(*) from users r where r.manager_id = ",
            $person,
            ".id and r.status = 'active')"
        )
    };
}

/// The top of the chart: active people without an active manager, those with reports first,
/// then by name, after the cursor `($1, $2, $3)` (all null for the first page), at most `$4`.
/// Sorting needs only whether each person has a report, so reports are counted just for the
/// page returned, after the `limit`. Public so the query-plan test can `EXPLAIN` it.
pub const TOP_SQL: &str = concat!(
    "select top.id, top.display_name, top.job_title, top.department, top.photo_media_id, \
            counts.report_count, top.sort_name \
     from ( \
         select * from ( \
             select u.id, u.display_name, u.job_title, u.department, u.photo_media_id, \
                    lower(u.display_name) as sort_name, \
                    not exists (select 1 from users r \
                                where r.manager_id = u.id and r.status = 'active') as no_reports \
             from users u left join users m on m.id = u.manager_id and m.status = 'active' \
             where u.status = 'active' and m.id is null \
         ) candidates \
         where $1::boolean is null or (no_reports, sort_name, id) > ($1, $2::text, $3::uuid) \
         order by no_reports, sort_name, id limit $4 \
     ) top \
     cross join lateral (select ",
    report_count!("top"),
    " as report_count) counts \
     order by top.no_reports, top.sort_name, top.id"
);

/// The active people reporting to `$1`, by name, after the cursor `($2, $3)` (null for the first
/// page), at most `$4`. Public so the query-plan test can `EXPLAIN` it.
pub const REPORTS_SQL: &str = concat!(
    "select u.id, u.display_name, u.job_title, u.department, u.photo_media_id, ",
    report_count!("u"),
    " as report_count, lower(u.display_name) as sort_name \
     from users u \
     where u.manager_id = $1 and u.status = 'active' \
       and ($2::text is null or (lower(u.display_name), u.id) > ($2, $3::uuid)) \
     order by lower(u.display_name), u.id limit $4"
);

/// The chain above `$1` (an active person) and `$1` itself, from the top down: each step goes
/// to an active manager not already in the chain, for at most 64 people. Public so the
/// query-plan test can `EXPLAIN` it.
pub const CHAIN_SQL: &str = concat!(
    "with recursive chain (id, manager_id, display_name, job_title, department, photo_media_id, \
                          depth, path) as ( \
         select u.id, u.manager_id, u.display_name, u.job_title, u.department, u.photo_media_id, \
                0, array[u.id] \
         from users u where u.id = $1 and u.status = 'active' \
       union all \
         select m.id, m.manager_id, m.display_name, m.job_title, m.department, m.photo_media_id, \
                c.depth + 1, c.path || m.id \
         from chain c join users m on m.id = c.manager_id \
         where m.status = 'active' and m.id <> all(c.path) and c.depth < 63 \
     ) \
     select c.id, c.display_name, c.job_title, c.department, c.photo_media_id, ",
    report_count!("c"),
    " as report_count from chain c order by c.depth desc"
);

/// The top of the org chart
///
/// Active people without an active manager: nobody set, or a manager who has been
/// deactivated. People with reports come first, so the head of the organisation leads, then
/// everyone by name. Paginated with `cursor` and `limit`.
#[utoipa::path(
    get,
    path = "/v1/org-chart",
    tag = "people",
    operation_id = "getOrgChartTop",
    security(("session" = []), ("bearer" = [])),
    params(LevelQuery),
    responses(
        (status = 200, description = "A page of the top of the chart.", body = OrgChartPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `limit` or `cursor`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn top(
    auth: AuthSession,
    ApiQuery(query): ApiQuery<LevelQuery>,
) -> Result<Json<OrgChartPage>, ApiError> {
    let auth = allowed(auth)?;
    let limit = page_size(query.limit.as_deref())?;
    let cursor = cursor(query.cursor.as_deref(), Cursor::TOP)?;
    let rows = sqlx::query_as::<_, LevelRow>(TOP_SQL)
        .bind(cursor.as_ref().and_then(|cursor| cursor.no_reports))
        .bind(cursor.as_ref().map(|cursor| cursor.name.as_str()))
        .bind(cursor.as_ref().map(|cursor| cursor.id))
        .bind(limit + 1)
        .fetch_all(&auth.db)
        .await?;
    Ok(Json(page(rows, limit, Cursor::TOP, true)))
}

/// A person's direct reports
///
/// The active people who report to a person directly, by name, each with their own number of
/// reports. Paginated with `cursor` and `limit`.
#[utoipa::path(
    get,
    path = "/v1/org-chart/{id}/reports",
    tag = "people",
    operation_id = "getOrgChartReports",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The manager's ID."), LevelQuery),
    responses(
        (status = 200, description = "A page of their direct reports.", body = OrgChartPage),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: nobody active has this ID.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed`: a bad `limit` or `cursor`.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn reports(
    auth: AuthSession,
    Path(id): Path<String>,
    ApiQuery(query): ApiQuery<LevelQuery>,
) -> Result<Json<OrgChartPage>, ApiError> {
    let auth = allowed(auth)?;
    let id = active_person(&auth.db, &id).await?;
    let list = id.to_string();
    let limit = page_size(query.limit.as_deref())?;
    let cursor = cursor(query.cursor.as_deref(), &list)?;
    let rows = sqlx::query_as::<_, LevelRow>(REPORTS_SQL)
        .bind(id)
        .bind(cursor.as_ref().map(|cursor| cursor.name.as_str()))
        .bind(cursor.as_ref().map(|cursor| cursor.id))
        .bind(limit + 1)
        .fetch_all(&auth.db)
        .await?;
    Ok(Json(page(rows, limit, &list, false)))
}

/// Where a person sits in the org chart
///
/// The person's managers, from the highest one reachable down to the person, who comes last:
/// what "Show in org chart" opens. Each with their number of reports.
#[utoipa::path(
    get,
    path = "/v1/org-chart/{id}/chain",
    tag = "people",
    operation_id = "getOrgChartChain",
    security(("session" = []), ("bearer" = [])),
    params(("id" = Uuid, Path, description = "The person's ID.")),
    responses(
        (status = 200, description = "Their chain, from the top down.", body = OrgChartChain),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "`not_found`: nobody active has this ID.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn chain(
    auth: AuthSession,
    Path(id): Path<String>,
) -> Result<Json<OrgChartChain>, ApiError> {
    let auth = allowed(auth)?;
    let id: Uuid = id.parse().map_err(|_| ApiError::NotFound)?;
    let people = sqlx::query_as::<_, OrgChartPerson>(CHAIN_SQL)
        .bind(id)
        .fetch_all(&auth.db)
        .await?;
    if people.is_empty() {
        return Err(ApiError::NotFound);
    }
    Ok(Json(OrgChartChain { people }))
}

fn allowed(auth: AuthSession) -> Result<AuthSession, ApiError> {
    if policy::can_see_org_chart(auth.user.org_role) {
        Ok(auth)
    } else {
        Err(ApiError::Forbidden("You can't see the org chart."))
    }
}

/// The ID in a path, if it's an active person's.
async fn active_person(db: &PgPool, id: &str) -> Result<Uuid, ApiError> {
    let id: Uuid = id.parse().map_err(|_| ApiError::NotFound)?;
    let active: bool = sqlx::query_scalar(
        "select exists (select 1 from users where id = $1 and status = 'active')",
    )
    .bind(id)
    .fetch_one(db)
    .await?;
    if active {
        Ok(id)
    } else {
        Err(ApiError::NotFound)
    }
}

fn page_size(limit: Option<&str>) -> Result<i64, ApiError> {
    match limit.map(str::trim) {
        None | Some("") => Ok(DEFAULT_PAGE),
        Some(limit) => limit
            .parse::<i64>()
            .ok()
            .filter(|limit| (1..=MAX_PAGE).contains(limit))
            .ok_or_else(|| ApiError::invalid("limit", "Use a number from 1 to 200.")),
    }
}

fn cursor(text: Option<&str>, list: &str) -> Result<Option<Cursor>, ApiError> {
    match text.filter(|text| !text.is_empty()) {
        None => Ok(None),
        Some(text) => Cursor::decode(text, list)
            .map(Some)
            .ok_or_else(|| ApiError::invalid("cursor", "This cursor isn't valid for this list.")),
    }
}

/// A page from `rows`, fetched one past `limit` to tell whether more follow.
fn page(rows: Vec<LevelRow>, limit: i64, list: &str, top: bool) -> OrgChartPage {
    let more = rows.len() as i64 > limit;
    let rows: Vec<LevelRow> = rows.into_iter().take(limit as usize).collect();
    let next_cursor = more.then(|| rows.last()).flatten().map(|last| {
        Cursor {
            version: Cursor::VERSION,
            list: list.to_owned(),
            no_reports: top.then_some(last.person.report_count == 0),
            name: last.sort_name.clone(),
            id: last.person.id,
        }
        .encode()
    });
    OrgChartPage {
        items: rows.into_iter().map(|row| row.person).collect(),
        next_cursor,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cursor(list: &str, no_reports: Option<bool>) -> Cursor {
        Cursor {
            version: Cursor::VERSION,
            list: list.to_owned(),
            no_reports,
            name: "ada".to_owned(),
            id: Uuid::nil(),
        }
    }

    #[test]
    fn cursors_belong_to_the_list_that_made_them() {
        let manager = Uuid::now_v7().to_string();
        let top = cursor(Cursor::TOP, Some(false)).encode();
        let reports = cursor(&manager, None).encode();

        assert!(Cursor::decode(&top, Cursor::TOP).is_some());
        assert!(Cursor::decode(&reports, &manager).is_some());
        assert!(Cursor::decode(&top, &manager).is_none());
        assert!(Cursor::decode(&reports, Cursor::TOP).is_none());
        assert!(Cursor::decode(&reports, &Uuid::now_v7().to_string()).is_none());
        // The top's cursors say where managers end; reports' don't.
        assert!(Cursor::decode(&cursor(Cursor::TOP, None).encode(), Cursor::TOP).is_none());
        assert!(Cursor::decode(&cursor(&manager, Some(true)).encode(), &manager).is_none());
    }

    #[test]
    fn page_sizes_are_checked() {
        assert_eq!(page_size(None).unwrap(), DEFAULT_PAGE);
        assert_eq!(page_size(Some(" ")).unwrap(), DEFAULT_PAGE);
        assert_eq!(page_size(Some("1")).unwrap(), 1);
        assert_eq!(page_size(Some("200")).unwrap(), 200);
        for bad in ["0", "201", "-3", "many", "1.5"] {
            assert!(page_size(Some(bad)).is_err(), "{bad}");
        }
    }
}
