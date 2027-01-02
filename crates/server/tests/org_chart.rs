//! The org chart: `GET /org-chart` (the top), `GET /org-chart/{id}/reports` and
//! `GET /org-chart/{id}/chain`, built from active people and their managers.
//!
//! Needs Postgres: with `deploy/compose.dev.yaml` running, set
//! `DATABASE_URL=postgres://beacon:beacon@localhost:5432/beacon`.

mod common;

use std::collections::{HashMap, HashSet, VecDeque};
use std::time::{Duration, Instant};

use axum::http::StatusCode;
use beacon_server::{AppState, org_chart};
use common::accounts::{Call, TestApp};
use common::groups::{Person, answer};
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, PgPool};
use uuid::Uuid;

const TOP: &str = "/api/v1/org-chart";

fn reports_uri(id: Uuid) -> String {
    format!("/api/v1/org-chart/{id}/reports")
}

fn chain_uri(id: Uuid) -> String {
    format!("/api/v1/org-chart/{id}/chain")
}

/// The owner, signed in.
async fn owner(app: &TestApp) -> Person {
    app.organisation().await
}

/// Someone active, with a job title and a department, who can't sign in (they don't need to).
async fn someone(app: &TestApp, name: &str, manager: Option<Uuid>) -> Uuid {
    let id = Uuid::now_v7();
    let email = format!("{}@example.com", name.to_lowercase().replace(' ', "."));
    sqlx::query(
        "insert into users (id, email, display_name, job_title, department, org_role, manager_id) \
         values ($1, $2, $3, $4, $5, 'member', $6)",
    )
    .bind(id)
    .bind(email)
    .bind(name)
    .bind(format!("{name}'s job"))
    .bind("Engines")
    .bind(manager)
    .execute(&app.db)
    .await
    .unwrap();
    id
}

async fn set_manager(app: &TestApp, person: Uuid, manager: Option<Uuid>) {
    sqlx::query("update users set manager_id = $2 where id = $1")
        .bind(person)
        .bind(manager)
        .execute(&app.db)
        .await
        .unwrap();
}

async fn deactivate(app: &TestApp, person: Uuid) {
    sqlx::query("update users set status = 'deactivated', deactivated_at = now() where id = $1")
        .bind(person)
        .execute(&app.db)
        .await
        .unwrap();
}

/// A successful answer's JSON.
async fn ok(app: &TestApp, call: Call) -> Value {
    let (status, body) = answer(app.send(call).await).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body
}

/// `(displayName, reportCount)` of each item.
fn rows(list: &Value) -> Vec<(String, i64)> {
    list.as_array()
        .expect("a list")
        .iter()
        .map(|person| {
            (
                person["displayName"].as_str().unwrap().to_owned(),
                person["reportCount"].as_i64().unwrap(),
            )
        })
        .collect()
}

fn row(name: &str, reports: i64) -> (String, i64) {
    (name.to_owned(), reports)
}

/// Every page of a list, following `nextCursor`, `limit` at a time.
async fn every_page(app: &TestApp, viewer: &Person, uri: &str, limit: u32) -> Vec<Value> {
    let mut items = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let page_uri = match &cursor {
            None => format!("{uri}?limit={limit}"),
            Some(cursor) => format!("{uri}?limit={limit}&cursor={cursor}"),
        };
        let page = ok(app, viewer.get(&page_uri)).await;
        let page_items = page["items"].as_array().unwrap();
        assert!(page_items.len() <= limit as usize);
        items.extend(page_items.iter().cloned());
        match page["nextCursor"].as_str() {
            Some(next) => cursor = Some(next.to_owned()),
            None => return items,
        }
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_top_is_everyone_without_an_active_manager_managers_first(db: PgPool) {
    let app = TestApp::new(db);
    let owner = owner(&app).await;
    let ceo = someone(&app, "Zara Chief", None).await;
    let vp = someone(&app, "Victor Vice", Some(ceo)).await;
    someone(&app, "Ivy Engineer", Some(vp)).await;
    // Her manager left, so she's at the top, like a profile showing "No manager set".
    let left = someone(&app, "Lena Left", None).await;
    let orphan = someone(&app, "bea Orphan", Some(left)).await;
    deactivate(&app, left).await;
    // A deactivated person never shows, even at the top.
    let gone = someone(&app, "Gus Gone", None).await;
    deactivate(&app, gone).await;
    set_manager(&app, owner.id, Some(ceo)).await;

    let top = ok(&app, owner.get(TOP)).await;

    assert_eq!(
        rows(&top["items"]),
        [row("Zara Chief", 2), row("bea Orphan", 0)],
        "managers first, then by name, ignoring case"
    );
    assert_eq!(top["nextCursor"], Value::Null);
    let first = &top["items"][0];
    assert_eq!(first["id"], ceo.to_string());
    assert_eq!(first["jobTitle"], "Zara Chief's job");
    assert_eq!(first["department"], "Engines");
    let keys: HashSet<&str> = first
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(
        keys,
        HashSet::from([
            "id",
            "displayName",
            "jobTitle",
            "department",
            "photo",
            "reportCount"
        ])
    );
    assert_eq!(top["items"][1]["id"], orphan.to_string());
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn reports_are_active_people_by_name_with_their_own_counts(db: PgPool) {
    let app = TestApp::new(db);
    let owner = owner(&app).await;
    let ceo = someone(&app, "Zara Chief", None).await;
    let zed = someone(&app, "Zed Director", Some(ceo)).await;
    let amy = someone(&app, "amy Director", Some(ceo)).await;
    let gone = someone(&app, "Gus Gone", Some(ceo)).await;
    someone(&app, "Pat Report", Some(zed)).await;
    someone(&app, "Quinn Report", Some(zed)).await;
    let left = someone(&app, "Rae Left", Some(zed)).await;
    deactivate(&app, gone).await;
    deactivate(&app, left).await;
    someone(&app, "Sam Report", Some(amy)).await;

    let reports = ok(&app, owner.get(&reports_uri(ceo))).await;

    assert_eq!(
        rows(&reports["items"]),
        [row("amy Director", 1), row("Zed Director", 2)]
    );
    assert_eq!(reports["nextCursor"], Value::Null);
    let leaves = ok(&app, owner.get(&reports_uri(amy))).await;
    assert_eq!(rows(&leaves["items"]), [row("Sam Report", 0)]);
    let none = ok(&app, owner.get(&reports_uri(owner.id))).await;
    assert_eq!(none, json!({"items": [], "nextCursor": null}));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn unknown_and_deactivated_people_are_not_found(db: PgPool) {
    let app = TestApp::new(db);
    let owner = owner(&app).await;
    let gone = someone(&app, "Gus Gone", None).await;
    deactivate(&app, gone).await;

    for id in [gone.to_string(), Uuid::now_v7().to_string(), "nope".into()] {
        for uri in [
            format!("/api/v1/org-chart/{id}/reports"),
            format!("/api/v1/org-chart/{id}/chain"),
        ] {
            let (status, body) = answer(app.send(owner.get(&uri)).await).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{uri}: {body}");
            assert_eq!(body["code"], "not_found", "{uri}");
        }
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn levels_page_without_repeats_or_gaps(db: PgPool) {
    let app = TestApp::new(db);
    let owner = owner(&app).await;
    let ceo = someone(&app, "Zara Chief", None).await;
    for index in 0..7 {
        let report = someone(&app, &format!("Report {index}"), Some(ceo)).await;
        if index % 3 == 0 {
            someone(&app, &format!("Team {index}"), Some(report)).await;
        }
    }
    for index in 0..4 {
        someone(&app, &format!("Loner {index}"), None).await;
    }

    let reports = every_page(&app, &owner, &reports_uri(ceo), 2).await;
    let top = every_page(&app, &owner, TOP, 2).await;

    let names = |items: &[Value]| -> Vec<String> {
        items
            .iter()
            .map(|item| item["displayName"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(
        names(&reports),
        (0..7).map(|i| format!("Report {i}")).collect::<Vec<_>>()
    );
    assert_eq!(
        names(&top),
        [
            "Zara Chief",
            "Loner 0",
            "Loner 1",
            "Loner 2",
            "Loner 3",
            "Olive Owner"
        ]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_top_keeps_managers_first_across_pages(db: PgPool) {
    let app = TestApp::new(db);
    let owner = owner(&app).await;
    // Managers and people without reports, their names interleaved.
    someone(&app, "Amy Solo", None).await;
    let bob = someone(&app, "Bob Boss", None).await;
    someone(&app, "Cal Solo", None).await;
    let dee = someone(&app, "dee Boss", None).await;
    let eve = someone(&app, "Eve Boss", None).await;
    let fay = someone(&app, "Fay Solo", None).await;
    for (manager, reports) in [(bob, 2), (dee, 1), (eve, 3)] {
        for index in 0..reports {
            someone(&app, &format!("Report {manager} {index}"), Some(manager)).await;
        }
    }
    // Eve has one report fewer once one leaves; Fay's only report has left, so she has none.
    let leaver = someone(&app, "Lee Leaver", Some(eve)).await;
    deactivate(&app, leaver).await;
    let gone = someone(&app, "Gil Gone", Some(fay)).await;
    deactivate(&app, gone).await;

    let expected = [
        row("Bob Boss", 2),
        row("dee Boss", 1),
        row("Eve Boss", 3),
        row("Amy Solo", 0),
        row("Cal Solo", 0),
        row("Fay Solo", 0),
        row("Olive Owner", 0),
    ];
    for limit in [1, 2, 3, 200] {
        let top = every_page(&app, &owner, TOP, limit).await;
        assert_eq!(rows(&Value::Array(top)), expected, "{limit} at a time");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn paging_parameters_are_validated(db: PgPool) {
    let app = TestApp::new(db);
    let owner = owner(&app).await;
    let ceo = someone(&app, "Zara Chief", None).await;
    for index in 0..3 {
        someone(&app, &format!("Report {index}"), Some(ceo)).await;
    }
    let top_page = ok(&app, owner.get(&format!("{TOP}?limit=1"))).await;
    let top_cursor = top_page["nextCursor"].as_str().unwrap().to_owned();
    let reports_page = ok(&app, owner.get(&format!("{}?limit=1", reports_uri(ceo)))).await;
    let reports_cursor = reports_page["nextCursor"].as_str().unwrap().to_owned();

    let cases = [
        (format!("{TOP}?limit=0"), "limit"),
        (format!("{TOP}?limit=201"), "limit"),
        (format!("{TOP}?limit=ten"), "limit"),
        (format!("{TOP}?cursor=not-a-cursor"), "cursor"),
        // A cursor belongs to the list that made it.
        (format!("{TOP}?cursor={reports_cursor}"), "cursor"),
        (
            format!("{}?cursor={top_cursor}", reports_uri(ceo)),
            "cursor",
        ),
        (format!("{}?limit=-1", reports_uri(ceo)), "limit"),
    ];
    for (uri, field) in cases {
        let (status, body) = answer(app.send(owner.get(&uri)).await).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{uri}: {body}");
        assert_eq!(body["code"], "validation_failed", "{uri}");
        assert_eq!(body["errors"][0]["field"], field, "{uri}");
    }
    let most = ok(&app, owner.get(&format!("{TOP}?limit=200"))).await;
    assert_eq!(most["items"].as_array().unwrap().len(), 2);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_chain_runs_from_the_top_down_to_the_person(db: PgPool) {
    let app = TestApp::new(db);
    let owner = owner(&app).await;
    let ceo = someone(&app, "Zara Chief", None).await;
    let vp = someone(&app, "Victor Vice", Some(ceo)).await;
    let lead = someone(&app, "Lee Lead", Some(vp)).await;
    let ivy = someone(&app, "Ivy Engineer", Some(lead)).await;
    someone(&app, "Nia Peer", Some(lead)).await;

    let chain = ok(&app, owner.get(&chain_uri(ivy))).await;

    assert_eq!(
        rows(&chain["people"]),
        [
            row("Zara Chief", 1),
            row("Victor Vice", 1),
            row("Lee Lead", 2),
            row("Ivy Engineer", 0)
        ]
    );
    assert_eq!(chain["people"][3]["id"], ivy.to_string());
    let top = ok(&app, owner.get(&chain_uri(ceo))).await;
    assert_eq!(rows(&top["people"]), [row("Zara Chief", 1)]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_chain_stops_at_a_deactivated_manager(db: PgPool) {
    let app = TestApp::new(db);
    let owner = owner(&app).await;
    let ceo = someone(&app, "Zara Chief", None).await;
    let left = someone(&app, "Lena Left", Some(ceo)).await;
    let ivy = someone(&app, "Ivy Engineer", Some(left)).await;
    deactivate(&app, left).await;

    let chain = ok(&app, owner.get(&chain_uri(ivy))).await;

    assert_eq!(rows(&chain["people"]), [row("Ivy Engineer", 0)]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn a_reporting_loop_never_loops(db: PgPool) {
    let app = TestApp::new(db);
    let owner = owner(&app).await;
    // The API can't make a loop, but data from elsewhere might: Ann → Ben → Cat → Ann.
    let ann = someone(&app, "Ann Loop", None).await;
    let ben = someone(&app, "Ben Loop", Some(ann)).await;
    let cat = someone(&app, "Cat Loop", Some(ben)).await;
    set_manager(&app, ann, Some(cat)).await;
    let dan = someone(&app, "Dan Below", Some(ann)).await;

    let chain = ok(&app, owner.get(&chain_uri(dan))).await;
    let loop_chain = ok(&app, owner.get(&chain_uri(ben))).await;
    let reports = ok(&app, owner.get(&reports_uri(ann))).await;
    let top = ok(&app, owner.get(TOP)).await;

    assert_eq!(
        rows(&chain["people"]),
        [
            row("Ben Loop", 1),
            row("Cat Loop", 1),
            row("Ann Loop", 2),
            row("Dan Below", 0)
        ],
        "the chain stops before meeting anyone twice"
    );
    assert_eq!(
        rows(&loop_chain["people"]),
        [row("Cat Loop", 1), row("Ann Loop", 2), row("Ben Loop", 1)]
    );
    assert_eq!(
        rows(&reports["items"]),
        [row("Ben Loop", 1), row("Dan Below", 0)]
    );
    assert_eq!(
        rows(&top["items"]),
        [row("Olive Owner", 0)],
        "nobody in a loop lacks a manager"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn long_chains_stop_after_64_levels(db: PgPool) {
    let app = TestApp::new(db);
    let owner = owner(&app).await;
    let mut manager = None;
    let mut last = Uuid::nil();
    for level in 0..70 {
        last = someone(&app, &format!("Level {level:02}"), manager).await;
        manager = Some(last);
    }

    let chain = ok(&app, owner.get(&chain_uri(last))).await;

    let people = chain["people"].as_array().unwrap();
    assert_eq!(people.len(), 64);
    assert_eq!(people[0]["displayName"], "Level 06");
    assert_eq!(people[63]["displayName"], "Level 69");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn the_org_chart_needs_a_session(db: PgPool) {
    let app = TestApp::new(db);
    let owner = owner(&app).await;

    for uri in [TOP.to_owned(), reports_uri(owner.id), chain_uri(owner.id)] {
        let (status, body) = answer(app.send(Call::get(&uri)).await).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{uri}");
        assert_eq!(body["code"], "unauthorized", "{uri}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn members_and_admins_see_the_chart_too(db: PgPool) {
    let app = TestApp::new(db);
    let owner = owner(&app).await;
    let member = app.person("Mo Member", "member").await;
    let admin = app.person("Al Admin", "admin").await;
    set_manager(&app, member.id, Some(owner.id)).await;

    for viewer in [&member, &admin] {
        let top = ok(&app, viewer.get(TOP)).await;
        assert_eq!(rows(&top["items"])[0], row("Olive Owner", 1));
        let chain = ok(&app, viewer.get(&chain_uri(member.id))).await;
        assert_eq!(chain["people"].as_array().unwrap().len(), 2);
    }
}

// The sample organisation.

/// A server with sample data turned on.
fn sample_app(db: PgPool) -> TestApp {
    TestApp::with_state(AppState::for_tests().with_sample_data(true), db)
}

/// Adds `people` sample people as `owner` and waits until they're there.
async fn add_sample_data(app: &TestApp, owner: &Person, people: u32) {
    const URI: &str = "/api/v1/admin/sample-data";
    let (status, body) = answer(
        app.send(owner.post(URI).json(json!({"people": people})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    let started = Instant::now();
    loop {
        let body = ok(app, owner.get(URI)).await;
        match body["state"].as_str() {
            Some("ready") => return,
            Some("adding") => {}
            _ => panic!("sample data didn't add: {body}"),
        }
        assert!(started.elapsed() < Duration::from_secs(300), "still adding");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn walking_the_sample_organisation_reaches_everyone_once(db: PgPool) {
    let app = sample_app(db);
    let owner = owner(&app).await;
    add_sample_data(&app, &owner, 300).await;
    let active: i64 = sqlx::query_scalar("select count(*) from users where status = 'active'")
        .fetch_one(&app.db)
        .await
        .unwrap();

    // Breadth first from the top, 100 at a time, as the web app asks.
    let mut seen: HashMap<String, (i64, Vec<String>)> = HashMap::new();
    let mut queue: VecDeque<(Value, Vec<String>)> = VecDeque::new();
    for person in every_page(&app, &owner, TOP, 100).await {
        queue.push_back((person, Vec::new()));
    }
    let mut depth = 0;
    while let Some((person, above)) = queue.pop_front() {
        let id = person["id"].as_str().unwrap().to_owned();
        let count = person["reportCount"].as_i64().unwrap();
        depth = depth.max(above.len() + 1);
        let mut line = above.clone();
        line.push(id.clone());
        assert!(
            seen.insert(id.clone(), (count, line.clone())).is_none(),
            "{id} twice"
        );
        if count > 0 {
            let uuid: Uuid = id.parse().unwrap();
            let reports = every_page(&app, &owner, &reports_uri(uuid), 100).await;
            assert_eq!(reports.len() as i64, count, "{id}'s count");
            for report in reports {
                queue.push_back((report, line.clone()));
            }
        }
    }

    assert_eq!(seen.len() as i64, active, "everyone active, once");
    assert!(depth >= 4, "a real tree, {depth} levels deep");
    // Every chain matches the path the walk took to the person.
    for (id, (_, line)) in seen
        .iter()
        .filter(|(_, (_, line))| line.len() >= 3)
        .take(25)
    {
        let uuid: Uuid = id.parse().unwrap();
        let chain = ok(&app, owner.get(&chain_uri(uuid))).await;
        let ids: Vec<String> = chain["people"]
            .as_array()
            .unwrap()
            .iter()
            .map(|person| person["id"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(&ids, line, "{id}'s chain");
    }
}

/// Times each endpoint and prints the query plans at 3,000 sample people, for the plan.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[ignore = "slow: run with --ignored --nocapture to see the query plans"]
async fn org_chart_query_plans(db: PgPool) {
    let app = sample_app(db);
    let owner = owner(&app).await;
    add_sample_data(&app, &owner, 3000).await;
    sqlx::query("analyze users").execute(&app.db).await.unwrap();
    let ceo = ok(&app, owner.get(TOP)).await["items"][0]["id"]
        .as_str()
        .unwrap()
        .parse::<Uuid>()
        .unwrap();
    let deepest: Uuid = sqlx::query_scalar(
        "with recursive walk(id, depth) as ( \
             select id, 0 from users where manager_id is null and is_sample \
             union all select u.id, w.depth + 1 from users u join walk w on u.manager_id = w.id) \
         select id from walk order by depth desc, id limit 1",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();

    for (label, uri) in [
        ("top", format!("{TOP}?limit=100")),
        (
            "reports of the CEO",
            format!("{}?limit=100", reports_uri(ceo)),
        ),
        ("chain of the deepest person", chain_uri(deepest)),
    ] {
        ok(&app, owner.get(&uri)).await;
        let started = Instant::now();
        for _ in 0..20 {
            ok(&app, owner.get(&uri)).await;
        }
        println!("{label}: {:?} a request", started.elapsed() / 20);
    }
    let explain = |sql: &str| AssertSqlSafe(format!("explain (analyze, buffers) {sql}"));
    let top: Vec<String> = sqlx::query_scalar(explain(org_chart::TOP_SQL))
        .bind(None::<bool>)
        .bind(None::<String>)
        .bind(None::<Uuid>)
        .bind(100_i64)
        .fetch_all(&app.db)
        .await
        .unwrap();
    let reports: Vec<String> = sqlx::query_scalar(explain(org_chart::REPORTS_SQL))
        .bind(ceo)
        .bind(None::<String>)
        .bind(None::<Uuid>)
        .bind(100_i64)
        .fetch_all(&app.db)
        .await
        .unwrap();
    let chain: Vec<String> = sqlx::query_scalar(explain(org_chart::CHAIN_SQL))
        .bind(deepest)
        .fetch_all(&app.db)
        .await
        .unwrap();
    for (label, plan) in [("top", top), ("reports", reports), ("chain", chain)] {
        println!("\n{label}:\n{}", plan.join("\n"));
    }
}
