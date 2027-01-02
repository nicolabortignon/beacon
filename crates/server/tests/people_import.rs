//! Importing people from a CSV file (Enif, part 2): `POST /admin/people/import/preview` and
//! `POST /admin/people/import`.
//!
//! Needs Postgres: with `deploy/compose.dev.yaml` running, set
//! `DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon`.

mod common;

use std::time::Instant;

use axum::http::StatusCode;
use common::accounts::{Call, PASSWORD, TestApp};
use common::groups::{Person, answer, code, send_in_background, until_waiting_for_locks};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const PREVIEW: &str = "/api/v1/admin/people/import/preview";
const IMPORT: &str = "/api/v1/admin/people/import";

fn preview_call(by: &Person, csv: &str) -> Call {
    by.post(PREVIEW).json(json!({"csv": csv}))
}

fn import_call(by: &Person, csv: &str) -> Call {
    by.post(IMPORT).json(json!({"csv": csv}))
}

async fn preview(app: &TestApp, by: &Person, csv: &str) -> Value {
    let (status, body) = answer(app.send(preview_call(by, csv)).await).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body
}

async fn import(app: &TestApp, by: &Person, csv: &str) -> Value {
    let (status, body) = answer(app.send(import_call(by, csv)).await).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body
}

/// Each row's email and outcome.
fn outcomes(answer: &Value) -> Vec<(String, String)> {
    answer["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| {
            (
                row["email"].as_str().unwrap().to_owned(),
                row["outcome"].as_str().unwrap().to_owned(),
            )
        })
        .collect()
}

/// The result file's rows, header first, as cells.
fn result_rows(result: &Value) -> Vec<Vec<String>> {
    csv_rows(result["resultCsv"].as_str().unwrap())
}

/// A tiny CSV reader for the result file (quoted cells, CRLF).
fn csv_rows(text: &str) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut cell = String::new();
    let mut quoted = false;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match (quoted, c) {
            (true, '"') if chars.peek() == Some(&'"') => {
                chars.next();
                cell.push('"');
            }
            (true, '"') => quoted = false,
            (true, c) => cell.push(c),
            (false, '"') => quoted = true,
            (false, ',') => row.push(std::mem::take(&mut cell)),
            (false, '\r') => {}
            (false, '\n') => {
                row.push(std::mem::take(&mut cell));
                rows.push(std::mem::take(&mut row));
            }
            (false, c) => cell.push(c),
        }
    }
    rows
}

struct Stored {
    id: Uuid,
    status: String,
    org_role: String,
    display_name: String,
    job_title: Option<String>,
    manager: Option<String>,
}

async fn stored(app: &TestApp, email: &str) -> Stored {
    let row: (Uuid, String, String, String, Option<String>, Option<String>) = sqlx::query_as(
        "select u.id, u.status, u.org_role, u.display_name, u.job_title, m.email::text \
         from users u left join users m on m.id = u.manager_id where u.email = $1",
    )
    .bind(email)
    .fetch_one(&app.db)
    .await
    .unwrap_or_else(|error| panic!("{email}: {error}"));
    Stored {
        id: row.0,
        status: row.1,
        org_role: row.2,
        display_name: row.3,
        job_title: row.4,
        manager: row.5,
    }
}

async fn count(app: &TestApp, sql: &str) -> i64 {
    sqlx::query_scalar(sqlx::AssertSqlSafe(sql.to_owned()))
        .fetch_one(&app.db)
        .await
        .unwrap()
}

/// The token at the end of an invite link.
fn token(link: &str) -> &str {
    link.rsplit('/').next().unwrap()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn owners_and_admins_preview_and_nothing_changes(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let max = app.person("Max Member", "member").await;
    let csv = "email,name,title\nnew@example.com,Nia New,Analyst\nada.admin@example.com,,Lead\n";
    let before = count(&app, "select count(*) from users").await;

    for by in [&owner, &ada] {
        let answer = preview(&app, by, csv).await;
        assert_eq!(
            outcomes(&answer),
            [
                ("new@example.com".into(), "create".into()),
                ("ada.admin@example.com".into(), "update".into()),
            ]
        );
        assert_eq!(
            answer["counts"],
            json!({"create": 1, "update": 1, "unchanged": 0, "problem": 0})
        );
        assert_eq!(answer["rows"][0]["changes"], json!(["name", "title"]));
        assert_eq!(answer["rows"][0]["newLink"], true);
        assert_eq!(answer["rows"][1]["name"], "Ada Admin");
    }
    assert_eq!(count(&app, "select count(*) from users").await, before);
    assert_eq!(stored(&app, "ada.admin@example.com").await.job_title, None);
    assert_eq!(
        code(app.send(preview_call(&max, csv)).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
    assert_eq!(
        code(app.send(import_call(&max, csv)).await).await,
        (StatusCode::FORBIDDEN, json!("forbidden"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn files_that_cant_be_read_are_refused_whole(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let (status, problem) =
        answer(app.send(preview_call(&owner, "phone,name\n1,Ada\n")).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let messages: Vec<&str> = problem["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|error| {
            assert_eq!(error["field"], "csv");
            error["message"].as_str().unwrap()
        })
        .collect();
    assert_eq!(messages.len(), 2, "{problem}");
    assert!(messages[1].contains("needs an “email” column"), "{problem}");

    // A file over 1 MiB gets its own answer, not the body limit's.
    let big = format!(
        "email,name\na@example.com,{}\n",
        "x".repeat(1024 * 1024 + 1)
    );
    let (status, problem) = answer(app.send(import_call(&owner, &big)).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        problem["errors"][0]["message"],
        "The file is larger than 1 MiB. Split it into smaller files."
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn importing_invites_new_people_with_links_that_work(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let csv = "\u{feff}Email,Name,Title,Department,Manager Email,Role\r\n\
               nia@example.com,Nia New,Analyst,Engines,boss@example.com,\r\n\
               boss@example.com,Bea Boss,Head of Engines,Engines,,admin\r\n\
               \"=cmd@example.com\",\"=HYPERLINK(\"\"x\"\")\",,,,\r\n";

    let result = import(&app, &owner, csv).await;

    assert_eq!(
        result["counts"],
        json!({"create": 3, "update": 0, "unchanged": 0, "problem": 0})
    );
    assert_eq!(result["invitesSent"], 3);
    let nia = stored(&app, "nia@example.com").await;
    assert_eq!(
        (
            nia.status.as_str(),
            nia.org_role.as_str(),
            nia.display_name.as_str()
        ),
        ("invited", "member", "Nia New")
    );
    assert_eq!(nia.job_title.as_deref(), Some("Analyst"));
    assert_eq!(nia.manager.as_deref(), Some("boss@example.com"));
    assert_eq!(stored(&app, "boss@example.com").await.org_role, "admin");

    let file = result_rows(&result);
    assert_eq!(
        file[0],
        ["email", "name", "result", "invite link", "link expires"]
    );
    assert_eq!(file.len(), 4);
    assert_eq!(&file[1][..3], ["nia@example.com", "Nia New", "Invited"]);
    // Cells a spreadsheet would run as formulas are written as text.
    assert_eq!(file[3][0], "'=cmd@example.com");
    assert_eq!(file[3][1], "'=HYPERLINK(\"x\")");
    let expires: time::Date = time::Date::parse(
        &file[1][4],
        &time::format_description::well_known::Iso8601::DATE,
    )
    .unwrap();
    assert!(expires > time::OffsetDateTime::now_utc().date());

    // Nia's link works, and joining keeps what the import set.
    let accept = app
        .send(
            Call::post(&format!("/api/v1/invites/{}/accept", token(&file[1][3]))).json(json!({
                "displayName": "Nia", "password": PASSWORD, "client": "mobile",
            })),
        )
        .await;
    assert_eq!(accept.status(), StatusCode::CREATED);
    let nia = stored(&app, "nia@example.com").await;
    assert_eq!(nia.status, "active");
    assert_eq!(nia.job_title.as_deref(), Some("Analyst"));
    assert_eq!(nia.manager.as_deref(), Some("boss@example.com"));

    let created = app.audit("invite.created").await;
    assert_eq!(created.len(), 3);
    assert!(
        created
            .iter()
            .all(|entry| entry.details["via"] == "import" && entry.actor_user_id == Some(owner.id))
    );
    let imported = app.audit("people.imported").await;
    assert_eq!(imported.len(), 1);
    assert_eq!(imported[0].target_type, "instance");
    assert_eq!(
        imported[0].details,
        json!({"rows": 3, "created": 3, "updated": 0, "unchanged": 0, "invitesSent": 3})
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn active_people_get_the_organisations_facts_but_keep_names_and_roles(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    app.person("Bo Boss", "member").await;
    let csv = "email,name,title,location,manager email,role\n\
               ada.admin@example.com,Someone Else,Chief,London,bo.boss@example.com,member\n\
               bo.boss@example.com,,,,,\n";

    let result = import(&app, &owner, csv).await;

    assert_eq!(
        outcomes(&result),
        [
            ("ada.admin@example.com".into(), "update".into()),
            ("bo.boss@example.com".into(), "unchanged".into()),
        ]
    );
    assert_eq!(
        result["rows"][0]["changes"],
        json!(["title", "location", "managerEmail"])
    );
    assert_eq!(result["rows"][0]["notes"].as_array().unwrap().len(), 2);
    assert_eq!(result["invitesSent"], 0);
    let stored_ada = stored(&app, "ada.admin@example.com").await;
    assert_eq!(stored_ada.display_name, "Ada Admin");
    assert_eq!(stored_ada.org_role, "admin");
    assert_eq!(stored_ada.job_title.as_deref(), Some("Chief"));
    assert_eq!(stored_ada.manager.as_deref(), Some("bo.boss@example.com"));
    assert_eq!(
        app.audited("user.updated", ada.id).await,
        [json!({"fields": ["jobTitle", "location", "manager"], "via": "import"})]
    );
    let file = result_rows(&result);
    assert_eq!(&file[1][2..], ["Updated", "", ""]);
    assert_eq!(&file[2][2..], ["Unchanged", "", ""]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn invited_people_get_a_new_link_when_their_role_changes_or_theirs_stopped(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    for email in ["ivy@example.com", "ian@example.com", "ida@example.com"] {
        let (status, _) = answer(
            app.send(owner.post("/api/v1/invites").json(json!({"email": email})))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::CREATED);
    }
    let ian = stored(&app, "ian@example.com").await;
    sqlx::query("update invites set expires_at = now() - interval '1 minute' where user_id = $1")
        .bind(ian.id)
        .execute(&app.db)
        .await
        .unwrap();
    let old: Uuid = sqlx::query_scalar("select id from invites where user_id = $1")
        .bind(ian.id)
        .fetch_one(&app.db)
        .await
        .unwrap();
    let csv = "email,name,role\n\
               ivy@example.com,Ivy,admin\n\
               ian@example.com,,\n\
               ida@example.com,Ida,\n";

    let result = import(&app, &owner, csv).await;

    assert_eq!(result["invitesSent"], 2);
    let rows = result["rows"].as_array().unwrap();
    assert_eq!(
        rows.iter()
            .map(|row| row["newLink"].clone())
            .collect::<Vec<_>>(),
        [json!(true), json!(true), json!(false)]
    );
    assert_eq!(stored(&app, "ivy@example.com").await.org_role, "admin");
    assert_eq!(stored(&app, "ida@example.com").await.display_name, "Ida");
    let file = result_rows(&result);
    assert_eq!(file[2][2], "New link");
    assert!(!file[2][3].is_empty());
    assert!(file[3][3].is_empty());
    // Ian's dead link was replaced: revoked, and named by the new one.
    assert_eq!(
        app.audited("invite.revoked", old).await[0]["via"],
        "new_link"
    );
    let new: Vec<Value> = app
        .audit("invite.created")
        .await
        .into_iter()
        .filter(|entry| entry.details["replaces"] == json!([old]))
        .map(|entry| entry.details)
        .collect();
    assert_eq!(new.len(), 1);
    // Ivy's new link makes her an admin.
    let accept = app
        .send(
            Call::post(&format!("/api/v1/invites/{}/accept", token(&file[1][3]))).json(json!({
                "displayName": "Ivy", "password": PASSWORD, "client": "mobile",
            })),
        )
        .await;
    assert_eq!(accept.status(), StatusCode::CREATED);
    assert_eq!(stored(&app, "ivy@example.com").await.org_role, "admin");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn files_with_problems_change_nothing_and_admins_cant_import_admins(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let csv = "email,title,role\nnew@example.com,Analyst,\nboss@example.com,Head,admin\n";
    let before = count(&app, "select count(*) from users").await;

    let answer_of_preview = preview(&app, &ada, csv).await;
    assert_eq!(answer_of_preview["counts"]["problem"], 1);
    assert_eq!(
        answer_of_preview["rows"][1]["problems"],
        json!([{"column": "role", "message": "Only owners can import admins."}])
    );
    let (status, problem) = answer(app.send(import_call(&ada, csv)).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        problem["errors"],
        json!([{"field": "csv", "message": "1 row has a problem. Preview the file to see what to fix."}])
    );
    assert_eq!(count(&app, "select count(*) from users").await, before);
    assert!(app.audit("people.imported").await.is_empty());

    // The owner may.
    let result = import(&app, &owner, csv).await;
    assert_eq!(result["counts"]["create"], 2);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn importing_the_same_file_again_changes_nothing(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    app.person("Ada Admin", "admin").await;
    let csv = "email,name,title,manager email\n\
               nia@example.com,Nia,Analyst,ada.admin@example.com\n\
               ada.admin@example.com,,Lead,\n";
    import(&app, &owner, csv).await;
    let invites = count(&app, "select count(*) from invites").await;

    let again = import(&app, &owner, csv).await;

    assert_eq!(
        again["counts"],
        json!({"create": 0, "update": 0, "unchanged": 2, "problem": 0})
    );
    assert_eq!(again["invitesSent"], 0);
    assert_eq!(count(&app, "select count(*) from invites").await, invites);
    assert_eq!(app.audit("user.updated").await.len(), 1);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reporting_loops_through_people_the_file_leaves_out_are_refused(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ann = app.person("Ann", "member").await;
    let cy = app.person("Cy", "member").await;
    // Cy reports to Ann already.
    sqlx::query("update users set manager_id = $1 where id = $2")
        .bind(ann.id)
        .bind(cy.id)
        .execute(&app.db)
        .await
        .unwrap();

    let answer = preview(
        &app,
        &owner,
        "email,manager email\nann@example.com,cy@example.com\n",
    )
    .await;

    assert_eq!(
        answer["rows"][0]["problems"],
        json!([{
            "column": "managerEmail",
            "message": "This makes a reporting loop: ann@example.com → cy@example.com → ann@example.com."
        }])
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_caller_is_asked_again_under_the_consoles_lock(db: PgPool) {
    let app = TestApp::new(db);
    app.organisation().await;
    let ada = app.person("Ada Admin", "admin").await;
    let mut held = app.db.begin().await.unwrap();
    sqlx::query("select pg_advisory_xact_lock(1346719568, 1)")
        .execute(&mut *held)
        .await
        .unwrap();
    let importing = send_in_background(&app, import_call(&ada, "email\nnew@example.com\n"));
    until_waiting_for_locks(&app, 1).await;
    sqlx::query("update users set org_role = 'member' where id = $1")
        .bind(ada.id)
        .execute(&app.db)
        .await
        .unwrap();
    held.rollback().await.unwrap();

    let (status, problem) = importing.await.unwrap();
    assert_eq!(status, StatusCode::FORBIDDEN, "{problem}");
    assert_eq!(
        count(
            &app,
            "select count(*) from users where email = 'new@example.com'"
        )
        .await,
        0
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn sending_an_invite_waits_for_the_consoles_lock(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mut held = app.db.begin().await.unwrap();
    sqlx::query("select pg_advisory_xact_lock(1346719568, 1)")
        .execute(&mut *held)
        .await
        .unwrap();
    let inviting = send_in_background(
        &app,
        owner
            .post("/api/v1/invites")
            .json(json!({"email": "new@example.com"})),
    );
    until_waiting_for_locks(&app, 1).await;
    held.rollback().await.unwrap();
    assert_eq!(inviting.await.unwrap().0, StatusCode::CREATED);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_address_taken_while_importing_changes_nothing(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    // Someone is being added with the file's address, not yet committed.
    let mut adding = app.db.begin().await.unwrap();
    sqlx::query(
        "insert into users (email, display_name, org_role) values ('new@example.com', 'N', 'member')",
    )
    .execute(&mut *adding)
    .await
    .unwrap();
    let importing = send_in_background(
        &app,
        import_call(
            &owner,
            "email,title\nold@example.com,T\nnew@example.com,T\n",
        ),
    );
    until_waiting_for_locks(&app, 1).await;
    adding.commit().await.unwrap();

    let (status, problem) = importing.await.unwrap();
    assert_eq!(status, StatusCode::CONFLICT, "{problem}");
    assert_eq!(problem["code"], "email_taken");
    assert_eq!(
        count(
            &app,
            "select count(*) from users where email = 'old@example.com'"
        )
        .await,
        0
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn imports_are_limited_to_10_an_hour(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let csv = "email,role\nx@example.com,owner\n";
    // Files refused as a whole count too: the limit comes before reading.
    let unreadable = "phone\n1\n";
    for n in 0..10 {
        let file = if n % 2 == 0 { csv } else { unreadable };
        assert_eq!(
            app.send(import_call(&owner, file)).await.status(),
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }
    assert_eq!(
        code(app.send(import_call(&owner, csv)).await).await,
        (StatusCode::TOO_MANY_REQUESTS, json!("rate_limited"))
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn hostile_files_are_refused_quickly_and_cheaply(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let fill = |mut text: String| {
        while text.len() + 2 <= 1024 * 1024 {
            text.push_str("a\n");
        }
        text
    };
    let cases = [
        (
            fill(format!("email\n{}1\n", ",".repeat(499))),
            "Line 2 has more than 64 columns. Beacon imports 7: remove the others.",
        ),
        (
            fill(format!("email,{}\n", "h,".repeat(340_000))),
            "Line 1 has more than 64 columns. Beacon imports 7: remove the others.",
        ),
        (
            fill("email\n".to_owned()),
            "The file has more than 3,000 people. Import at most 3,000 at a time.",
        ),
    ];
    for (csv, message) in cases {
        let started = Instant::now();
        let (status, problem) = answer(app.send(preview_call(&owner, &csv)).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            problem["errors"],
            json!([{"field": "csv", "message": message}])
        );
        assert!(
            started.elapsed().as_secs() < 5,
            "{message}: {:?}",
            started.elapsed()
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn an_address_repeated_3000_times_gives_a_preview_of_bounded_size(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let csv = format!("email\n{}", "a@example.com\n".repeat(3000));

    let response = app.send(preview_call(&owner, &csv)).await;

    assert_eq!(response.status(), StatusCode::OK);
    let body = common::body_bytes(response).await;
    // About 250 bytes a row; listing every other line made it 57 MB.
    assert!(body.len() < 1024 * 1024, "{} bytes", body.len());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn names_people_chose_are_guarded_in_the_result_file(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    for (name, email) in [
        ("Mal;=1+1", "mal@example.com"),
        ("Com,=2+2", "com@example.com"),
    ] {
        let person = app.person("Someone", "member").await;
        sqlx::query("update users set display_name = $2, email = $3 where id = $1")
            .bind(person.id)
            .bind(name)
            .bind(email)
            .execute(&app.db)
            .await
            .unwrap();
    }

    let result = import(&app, &owner, "email\nmal@example.com\ncom@example.com\n").await;

    let file = result_rows(&result);
    // The `'` goes before the formula: a spreadsheet splitting the name at `;` gets `'=1+1`.
    assert_eq!(file[1][1], "Mal;'=1+1");
    assert_eq!(file[2][1], "Com,'=2+2");
    // Every cell is quoted, so a spreadsheet splitting at semicolons keeps the name whole.
    assert!(
        result["resultCsv"]
            .as_str()
            .unwrap()
            .contains("\"Mal;'=1+1\"")
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_long_heading_repeated_gives_an_answer_of_bounded_size(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    // “email”, 900,000 spaces and “address” name the email column; 63 short headings repeat it.
    let csv = format!(
        "email{}address{}\na@example.com\n",
        " ".repeat(900_000),
        ",email".repeat(63)
    );

    let response = app.send(preview_call(&owner, &csv)).await;

    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let body = common::body_bytes(response).await;
    // Each message quoted the long heading in full: 0.9 MB in, 57 MB out.
    assert!(body.len() < 64 * 1024, "{} bytes", body.len());
    let problem: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        problem["errors"][0]["message"],
        "The column “email” repeats “email address”. Keep one."
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn three_thousand_people_at_once(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let mut csv = String::from("email,name,title,department,location,manager email\n");
    for n in 0..3000 {
        let manager = if n == 0 {
            String::new()
        } else {
            format!("p{}@example.com", n / 10)
        };
        csv.push_str(&format!(
            "p{n}@example.com,Person {n},Title {n},Department {},London,{manager}\n",
            n % 40
        ));
    }

    let started = Instant::now();
    let preview_answer = preview(&app, &owner, &csv).await;
    let previewed = started.elapsed();
    assert_eq!(preview_answer["counts"]["create"], 3000);
    let started = Instant::now();
    let result = import(&app, &owner, &csv).await;
    let imported = started.elapsed();
    println!("3,000 rows: preview {previewed:?}, import {imported:?}");

    assert_eq!(result["invitesSent"], 3000);
    assert_eq!(
        count(
            &app,
            "select count(*) from users where status = 'invited' and manager_id is not null"
        )
        .await,
        2999
    );
    let again = preview(&app, &owner, &csv).await;
    assert_eq!(again["counts"]["unchanged"], 3000);
}
