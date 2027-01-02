//! Importing people from a CSV file on Admin › People (Enif, part 2): a preview of every row,
//! then the whole file at once. See `docs/plans/2027-01-01-enif-admin-people.md` (decisions 14
//! to 19).
//!
//! The file is read ([`file`]), then planned against the people it names ([`plan`]): the same
//! code answers a preview and checks an import. An import runs in one transaction under the
//! console's lock, with the caller's role read again under it, and refuses any file with a
//! problem, so it never half-imports. New people become invited people with invites; the links
//! are returned once, in the result file.

pub mod file;
pub mod plan;

use std::collections::{BTreeSet, HashMap, HashSet};

use axum::Json;
use axum::extract::State;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgConnection;
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use self::file::{Column, Row};
use self::plan::{Change, Counts, ImportRow, Line, Manager, Outcome, Person, Plan};
use crate::audit::{self, Action};
use crate::auth::rate_limit::{self, Limit};
use crate::auth::session::AuthSession;
use crate::auth::token::Token;
use crate::http::{ApiError, ApiJson, FieldError, Problem};
use crate::invites::{self, InviteRole};
use crate::users::{OrgRole, UserStatus};
use crate::{AppState, people_admin, policy};

/// The largest request body on the import routes: a 1 MiB file, escaped as a JSON string.
pub const MAX_REQUEST_BYTES: usize = 4 * file::MAX_BYTES;

/// A file to import.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImportPeopleRequest {
    /// The CSV file's text: UTF-8, at most 1 MiB, with a header row.
    #[schema(example = "email,name,title\nada@example.com,Ada Lovelace,Analyst\n")]
    pub csv: String,
}

/// What importing a file would do: every row, in the file's order.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreview {
    pub rows: Vec<ImportRow>,
    pub counts: Counts,
}

/// What an import did.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub rows: Vec<ImportRow>,
    pub counts: Counts,
    /// Invite links sent: one per new person, and per invited person given a new link.
    #[schema(minimum = 0)]
    pub invites_sent: usize,
    /// The result file, CSV: each row's email, name and result, and the new invite links with
    /// when they expire. The links are nowhere else: Beacon keeps only their fingerprints.
    pub result_csv: String,
}

/// The file's rows, or `422` on `csv` saying why it can't be read.
fn read(request: &ImportPeopleRequest) -> Result<Vec<Row>, ApiError> {
    file::read(&request.csv).map_err(|messages| {
        ApiError::Validation(
            messages
                .into_iter()
                .map(|message| FieldError::new("csv", message))
                .collect(),
        )
    })
}

fn may_import(auth: &AuthSession) -> Result<(), ApiError> {
    if policy::can_manage_people(auth.user.org_role) {
        Ok(())
    } else {
        Err(ApiError::Forbidden(
            "Only owners and admins can import people.",
        ))
    }
}

#[derive(sqlx::FromRow)]
struct PersonRow {
    id: Uuid,
    email: String,
    key: String,
    display_name: String,
    job_title: Option<String>,
    department: Option<String>,
    location: Option<String>,
    manager_id: Option<Uuid>,
    #[sqlx(try_from = "String")]
    org_role: OrgRole,
    #[sqlx(try_from = "String")]
    status: UserStatus,
    is_sample: bool,
}

/// Every email address the file names in `columns`, once each, as written.
fn addresses(rows: &[Row], columns: &[Column]) -> Vec<String> {
    rows.iter()
        .flat_map(|row| columns.iter().filter_map(|column| row.get(*column)))
        .map(str::to_owned)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

/// What a plan needs from the database.
struct Known {
    /// The people the file names, as people or managers, and whether their links still work.
    people: Vec<Person>,
    /// The reporting lines above them.
    lines: Vec<Line>,
    /// Each address in the file as the database compares it: `citext` compares `lower()`s, and
    /// Rust's lower case differs from it for a few letters.
    folded: HashMap<String, String>,
}

impl Known {
    fn fold(&self, email: &str) -> String {
        self.folded
            .get(email)
            .cloned()
            .unwrap_or_else(|| email.to_lowercase())
    }
}

async fn known(conn: &mut PgConnection, rows: &[Row]) -> Result<Known, ApiError> {
    let emails = addresses(rows, &[Column::Email, Column::ManagerEmail]);
    let folded: HashMap<String, String> =
        sqlx::query_as("select e, lower(e) from unnest($1::text[]) as e")
            .bind(&emails)
            .fetch_all(&mut *conn)
            .await?
            .into_iter()
            .collect();
    let found: Vec<PersonRow> = sqlx::query_as(
        "select id, email::text as email, lower(email::text) as key, display_name, job_title, \
                department, location, manager_id, org_role, status, is_sample \
         from users where email = any($1::text[]::citext[])",
    )
    .bind(&emails)
    .fetch_all(&mut *conn)
    .await?;
    let invited: Vec<Uuid> = found
        .iter()
        .filter(|person| person.status == UserStatus::Invited)
        .map(|person| person.id)
        .collect();
    let open: Vec<(Uuid, String, String)> = sqlx::query_as(
        "select i.user_id, b.org_role, i.org_role from invites i join users b on b.id = i.invited_by \
         where i.user_id = any($1) and i.accepted_at is null and i.revoked_at is null \
           and i.expires_at > now() and b.status = 'active'",
    )
    .bind(&invited)
    .fetch_all(&mut *conn)
    .await?;
    let mut working = HashSet::new();
    for (person, sender, role) in open {
        if invites::carries_authority(&sender, &role)? {
            working.insert(person);
        }
    }
    let ids: Vec<Uuid> = found.iter().map(|person| person.id).collect();
    // Each reporting line upwards, once: `union` stops at anyone met before, so even a loop
    // already in the data ends.
    let lines: Vec<(Uuid, String, Option<Uuid>)> = sqlx::query_as(
        "with recursive above(id, email, manager_id) as ( \
             select id, email::text, manager_id from users where id = any($1) \
             union \
             select u.id, u.email::text, u.manager_id from users u join above a on u.id = a.manager_id \
         ) \
         select id, lower(email), manager_id from above",
    )
    .bind(&ids)
    .fetch_all(&mut *conn)
    .await?;
    let people = found
        .into_iter()
        .map(|row| Person {
            link_works: working.contains(&row.id),
            id: row.id,
            email: row.email,
            key: row.key,
            display_name: row.display_name,
            job_title: row.job_title,
            department: row.department,
            location: row.location,
            manager_id: row.manager_id,
            org_role: row.org_role,
            status: row.status,
            is_sample: row.is_sample,
        })
        .collect();
    let lines = lines
        .into_iter()
        .map(|(id, key, manager_id)| Line {
            id,
            email: key.clone(),
            key,
            manager_id,
        })
        .collect();
    Ok(Known {
        people,
        lines,
        folded,
    })
}

/// Preview an import
///
/// Reads a CSV file of people and says what importing it would do, row by row: who would be
/// invited, who updated and who left as they are, and any problems to fix first, with the
/// file's line numbers. Changes nothing. For owners and admins.
#[utoipa::path(
    post,
    path = "/v1/admin/people/import/preview",
    tag = "admin",
    operation_id = "previewPeopleImport",
    security(("session" = []), ("bearer" = [])),
    request_body = ImportPeopleRequest,
    responses(
        (status = 200, description = "What importing the file would do.", body = ImportPreview),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed` on `csv`: the file can't be read as a whole (too large, empty, unknown or missing columns, too many rows).", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`: 30 previews a minute.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn preview(
    State(state): State<AppState>,
    auth: AuthSession,
    ApiJson(request): ApiJson<ImportPeopleRequest>,
) -> Result<Json<ImportPreview>, ApiError> {
    may_import(&auth)?;
    state
        .rate_limiter()
        .check(&[(Limit::ImportPreview, rate_limit::user_key(auth.user.id))])?;
    let rows = read(&request)?;
    let mut conn = auth.db.acquire().await?;
    let known = known(&mut conn, &rows).await?;
    let plan = plan::plan(
        &rows,
        &known.people,
        &known.lines,
        auth.user.org_role,
        &|email| known.fold(email),
    );
    Ok(Json(ImportPreview {
        rows: plan.rows(),
        counts: plan.counts(),
    }))
}

/// Import people
///
/// Imports a CSV file of people, all of it or nothing: new people are invited (their links are
/// in `resultCsv`, and nowhere else), invited people are updated and get a new link when theirs
/// must change, and active people's job title, department, location and manager are updated.
/// Names of people who have joined, roles and status are never changed. Refuses a file with
/// any problem (preview it to see them). Importing the same file again changes nothing. For
/// owners and admins; only owners import admins.
#[utoipa::path(
    post,
    path = "/v1/admin/people/import",
    tag = "admin",
    operation_id = "importPeople",
    security(("session" = []), ("bearer" = [])),
    request_body = ImportPeopleRequest,
    responses(
        (status = 200, description = "What the import did, and the result file.", body = ImportResult),
        (status = 401, description = "`unauthorized`.", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "`forbidden`: not an owner or admin.", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "`email_taken`: someone was added with one of the file's new addresses while it was importing. Nothing changed; preview it again.", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "`validation_failed` on `csv`: the file can't be read, or rows have problems. Nothing changed.", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "`rate_limited`: 10 imports an hour.", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn apply(
    State(state): State<AppState>,
    auth: AuthSession,
    ApiJson(request): ApiJson<ImportPeopleRequest>,
) -> Result<Json<ImportResult>, ApiError> {
    may_import(&auth)?;
    // Counted before the file is read, so files refused as a whole count too.
    state
        .rate_limiter()
        .check(&[(Limit::ImportPeople, rate_limit::user_key(auth.user.id))])?;
    let rows = read(&request)?;

    let mut tx = auth.db.begin().await?;
    let actor = people_admin::lock_console(&mut tx, &auth).await?;
    // The people the file names, locked in the order accepting an invite takes them: their open
    // invites, then them.
    let emails = addresses(&rows, &[Column::Email]);
    let named: Vec<(Uuid, String)> =
        sqlx::query_as("select id, status from users where email = any($1::text[]::citext[])")
            .bind(&emails)
            .fetch_all(&mut *tx)
            .await?;
    let invited: Vec<Uuid> = named
        .iter()
        .filter(|(_, status)| status == "invited")
        .map(|(id, _)| *id)
        .collect();
    let open: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "select id, user_id from invites \
         where user_id = any($1) and accepted_at is null and revoked_at is null \
         order by user_id, created_at, id for update",
    )
    .bind(&invited)
    .fetch_all(&mut *tx)
    .await?;
    let ids: Vec<Uuid> = named.iter().map(|(id, _)| *id).collect();
    sqlx::query("select 1 from users where id = any($1) order by id for no key update")
        .bind(&ids)
        .execute(&mut *tx)
        .await?;

    let known = known(&mut tx, &rows).await?;
    let plan = plan::plan(&rows, &known.people, &known.lines, actor, &|email| {
        known.fold(email)
    });
    let counts = plan.counts();
    if counts.problem > 0 {
        let rows = if counts.problem == 1 {
            "1 row has a problem".to_owned()
        } else {
            format!("{} rows have problems", file::thousands(counts.problem))
        };
        return Err(ApiError::Validation(vec![FieldError::new(
            "csv",
            format!("{rows}. Preview the file to see what to fix."),
        )]));
    }
    let links = carry_out(&mut tx, &auth, &plan, &open).await?;
    // Recorded even when nothing changed: a bulk import is an admin action worth a line in the
    // log either way (decision 17).
    audit::record(
        &mut tx,
        audit::Entry {
            actor: Some(auth.user.id),
            action: Action::PeopleImported,
            target_id: None,
            details: json!({
                "rows": plan.rows.len(),
                "created": counts.create,
                "updated": counts.update,
                "unchanged": counts.unchanged,
                "invitesSent": links.len(),
            }),
            ip: auth.meta.ip,
        },
    )
    .await?;
    tx.commit().await?;

    let result_csv = result_file(&auth, &plan, &links);
    Ok(Json(ImportResult {
        rows: plan.rows(),
        counts,
        invites_sent: links.len(),
        result_csv,
    }))
}

/// A new invite link: its token, which is nowhere else, and when it expires.
struct Link {
    token: Token,
    expires_at: OffsetDateTime,
}

/// The profile fields an import changed, as `user.updated` names them.
fn field_name(column: Column) -> &'static str {
    match column {
        Column::Email => "email",
        Column::Name => "displayName",
        Column::Title => "jobTitle",
        Column::Department => "department",
        Column::Location => "location",
        Column::ManagerEmail => "manager",
        Column::Role => "orgRole",
    }
}

/// Carries out `plan` (which has no problems): creates the new invited people, updates the rest,
/// links managers once everyone exists, then replaces and sends invite links, auditing each
/// change. `open` are the invites of the file's invited people, locked. Returns the new links,
/// by row.
async fn carry_out(
    conn: &mut PgConnection,
    auth: &AuthSession,
    plan: &Plan,
    open: &[(Uuid, Uuid)],
) -> Result<HashMap<usize, Link>, ApiError> {
    // New people, as invited people.
    let mut new_ids = Vec::new();
    let mut new_emails = Vec::new();
    let mut new_names = Vec::new();
    let mut new_titles = Vec::new();
    let mut new_departments = Vec::new();
    let mut new_locations = Vec::new();
    let mut new_roles = Vec::new();
    for planned in &plan.rows {
        if let Change::Create(new) = &planned.change {
            new_ids.push(Uuid::now_v7());
            new_emails.push(new.email.clone());
            new_names.push(new.name.clone().unwrap_or_default());
            new_titles.push(new.job_title.clone());
            new_departments.push(new.department.clone());
            new_locations.push(new.location.clone());
            new_roles.push(new.role.as_str());
        }
    }
    let created: Vec<Uuid> = sqlx::query_scalar(
        "insert into users (id, email, display_name, job_title, department, location, org_role, \
                            status) \
         select n.id, n.email::citext, n.name, n.title, n.department, n.location, n.role, \
                'invited' \
         from unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], \
                     $7::text[]) as n(id, email, name, title, department, location, role) \
         on conflict (email) do nothing returning id",
    )
    .bind(&new_ids)
    .bind(&new_emails)
    .bind(&new_names)
    .bind(&new_titles)
    .bind(&new_departments)
    .bind(&new_locations)
    .bind(&new_roles)
    .fetch_all(&mut *conn)
    .await?;
    if created.len() != new_ids.len() {
        return Err(ApiError::EmailTaken(
            "Someone was added with one of the file’s new email addresses while it was \
             importing. Nothing changed: preview the file again.",
        ));
    }
    let mut new_by_email: HashMap<String, Uuid> = HashMap::new();
    let new_keys = plan
        .rows
        .iter()
        .filter_map(|planned| match &planned.change {
            Change::Create(new) => Some(new.key.clone()),
            _ => None,
        });
    for (id, key) in new_ids.iter().zip(new_keys) {
        new_by_email.insert(key, *id);
    }
    // Each row's person.
    let mut next_new = new_ids.iter();
    let person_of: Vec<Option<Uuid>> = plan
        .rows
        .iter()
        .map(|planned| match &planned.change {
            Change::Create(_) => next_new.next().copied(),
            Change::Update { id, .. } => Some(*id),
            Change::Nothing => None,
        })
        .collect();

    // People already here. Names and roles only ever change for invited people, whatever the
    // plan says.
    let mut ids = Vec::new();
    let mut names = Vec::new();
    let mut titles = Vec::new();
    let mut departments = Vec::new();
    let mut locations = Vec::new();
    let mut roles = Vec::new();
    for planned in &plan.rows {
        if let Change::Update { id, fields } = &planned.change
            && *fields != plan::Update::default()
        {
            ids.push(*id);
            names.push(fields.name.clone());
            titles.push(fields.job_title.clone());
            departments.push(fields.department.clone());
            locations.push(fields.location.clone());
            roles.push(fields.role.map(InviteRole::as_str));
        }
    }
    sqlx::query(
        "update users u set \
             display_name = case when u.status = 'invited' \
                                 then coalesce(c.name, u.display_name) else u.display_name end, \
             job_title = coalesce(c.title, u.job_title), \
             department = coalesce(c.department, u.department), \
             location = coalesce(c.location, u.location), \
             org_role = case when u.status = 'invited' \
                             then coalesce(c.role, u.org_role) else u.org_role end, \
             updated_at = now() \
         from unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[]) \
              as c(id, name, title, department, location, role) \
         where u.id = c.id and u.status in ('active', 'invited') and not u.is_sample",
    )
    .bind(&ids)
    .bind(&names)
    .bind(&titles)
    .bind(&departments)
    .bind(&locations)
    .bind(&roles)
    .execute(&mut *conn)
    .await?;

    // Managers, now that everyone exists.
    let mut reports = Vec::new();
    let mut managers = Vec::new();
    for (planned, person) in plan.rows.iter().zip(&person_of) {
        let (Some(manager), Some(person)) = (&planned.manager, person) else {
            continue;
        };
        let manager = match manager {
            Manager::Person(id) => *id,
            Manager::New(email) => *new_by_email
                .get(email)
                .ok_or_else(|| anyhow::anyhow!("a new manager wasn't created"))?,
        };
        reports.push(*person);
        managers.push(manager);
    }
    sqlx::query(
        "update users u set manager_id = m.manager, updated_at = now() \
         from unnest($1::uuid[], $2::uuid[]) as m(id, manager) \
         where u.id = m.id and u.status in ('active', 'invited') and not u.is_sample",
    )
    .bind(&reports)
    .bind(&managers)
    .execute(&mut *conn)
    .await?;

    let mut entries = Vec::new();
    for (planned, person) in plan.rows.iter().zip(&person_of) {
        if let (Change::Update { .. }, Some(person)) = (&planned.change, person)
            && !planned.row.changes.is_empty()
        {
            let fields: Vec<&str> = planned.row.changes.iter().map(|c| field_name(*c)).collect();
            entries.push(audit::Entry {
                actor: Some(auth.user.id),
                action: Action::UserUpdated,
                target_id: Some(*person),
                details: json!({"fields": fields, "via": "import"}),
                ip: auth.meta.ip,
            });
        }
    }

    // New links: the old ones they replace are revoked first.
    let linked: HashSet<Uuid> = plan
        .rows
        .iter()
        .zip(&person_of)
        .filter_map(|(planned, person)| planned.link_as.and(*person))
        .collect();
    let replaced: Vec<Uuid> = open
        .iter()
        .filter(|(_, person)| linked.contains(person))
        .map(|(invite, _)| *invite)
        .collect();
    let revoked: Vec<(Uuid, Uuid, String, String)> = sqlx::query_as(
        "update invites set revoked_at = now() where id = any($1) and revoked_at is null \
         returning id, user_id, email::text, org_role",
    )
    .bind(&replaced)
    .fetch_all(&mut *conn)
    .await?;
    let mut replaces: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
    for (invite, person, email, role) in revoked {
        replaces.entry(person).or_default().push(invite);
        entries.push(audit::Entry {
            actor: Some(auth.user.id),
            action: Action::InviteRevoked,
            target_id: Some(invite),
            details: json!({"email": email, "orgRole": role, "via": "new_link"}),
            ip: auth.meta.ip,
        });
    }

    let mut invite_ids = Vec::new();
    let mut invitees = Vec::new();
    let mut invite_roles = Vec::new();
    let mut hashes = Vec::new();
    let mut tokens = Vec::new();
    for (index, (planned, person)) in plan.rows.iter().zip(&person_of).enumerate() {
        if let (Some(role), Some(person)) = (planned.link_as, person) {
            let token = Token::generate();
            invite_ids.push(Uuid::now_v7());
            invitees.push(*person);
            invite_roles.push(role.as_str());
            hashes.push(token.hash().to_vec());
            tokens.push((index, token));
        }
    }
    let sent: Vec<(Uuid, Uuid, String, OffsetDateTime)> = sqlx::query_as(
        "insert into invites (id, email, org_role, invited_by, token_hash, expires_at, user_id) \
         select n.id, u.email, n.role, $5, n.hash, now() + make_interval(days => $6), u.id \
         from unnest($1::uuid[], $2::uuid[], $3::text[], $4::bytea[]) as n(id, person, role, hash) \
         join users u on u.id = n.person and u.status = 'invited' \
         returning id, user_id, email::text, expires_at",
    )
    .bind(&invite_ids)
    .bind(&invitees)
    .bind(&invite_roles)
    .bind(&hashes)
    .bind(auth.user.id)
    .bind(invites::VALID_DAYS)
    .fetch_all(&mut *conn)
    .await?;
    if sent.len() != invite_ids.len() {
        return Err(anyhow::anyhow!("an invite wasn't sent").into());
    }
    let mut expiry: HashMap<Uuid, OffsetDateTime> = HashMap::new();
    let role_of: HashMap<Uuid, &str> = invite_ids
        .iter()
        .copied()
        .zip(invite_roles.iter().copied())
        .collect();
    for (invite, person, email, expires_at) in sent {
        expiry.insert(person, expires_at);
        let mut details = json!({
            "email": email,
            "orgRole": role_of.get(&invite).copied().unwrap_or_default(),
            "via": "import",
        });
        if let Some(old) = replaces.get(&person) {
            details["replaces"] = json!(old);
        }
        entries.push(audit::Entry {
            actor: Some(auth.user.id),
            action: Action::InviteCreated,
            target_id: Some(invite),
            details,
            ip: auth.meta.ip,
        });
    }
    audit::record_all(conn, &entries).await?;

    let mut links = HashMap::new();
    for (index, token) in tokens {
        let expires_at = person_of[index]
            .and_then(|person| expiry.get(&person).copied())
            .ok_or_else(|| anyhow::anyhow!("a new link has no expiry"))?;
        links.insert(index, Link { token, expires_at });
    }
    Ok(links)
}

/// The result file: each row's email, name, result, and its new invite link with when it
/// expires (UTC).
fn result_file(auth: &AuthSession, plan: &Plan, links: &HashMap<usize, Link>) -> String {
    let mut rows = vec![
        ["email", "name", "result", "invite link", "link expires"]
            .map(str::to_owned)
            .to_vec(),
    ];
    for (index, planned) in plan.rows.iter().enumerate() {
        let row = &planned.row;
        let result = match row.outcome {
            Outcome::Create => "Invited",
            Outcome::Update if row.changes.is_empty() => "New link",
            Outcome::Update => "Updated",
            Outcome::Unchanged => "Unchanged",
            Outcome::Problem => "Not imported",
        };
        let (link, expires) = match links.get(&index) {
            Some(link) => (
                invites::invite_url(&auth.meta, &link.token),
                link.expires_at.date().to_string(),
            ),
            None => (String::new(), String::new()),
        };
        rows.push(vec![
            row.email.clone(),
            row.name.clone().unwrap_or_default(),
            result.to_owned(),
            link,
            expires,
        ]);
    }
    file::write(&rows)
}
