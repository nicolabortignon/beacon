//! Search (Capella): people, groups, posts and comments, strictly permission-aware, with
//! plain-text snippets and highlight ranges; and typeahead.
//!
//! Needs Postgres: set `DATABASE_URL` (see `deploy/compose.dev.yaml`).

mod common;

use std::collections::HashSet;
use std::time::{Duration, Instant};

use axum::http::StatusCode;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use beacon_server::AppState;
use common::accounts::TestApp;
use common::engagement::comment_uri;
use common::groups::{Person, answer, code, group_uri, id_of, post_uri};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

/// `q` percent-encoded for a query string.
fn encode(q: &str) -> String {
    form_urlencoded::byte_serialize(q.as_bytes()).collect()
}

impl TestApp {
    /// `GET /search` as `viewer` with the query string `params`, which must answer 200.
    async fn search(&self, viewer: &Person, params: &str) -> Value {
        let uri = format!("/api/v1/search?{params}");
        let (status, body) = answer(self.send(viewer.get(&uri)).await).await;
        assert_eq!(status, StatusCode::OK, "{uri}: {body}");
        body
    }

    /// The results of searching `kind` for `q`, as `viewer`.
    async fn find(&self, viewer: &Person, kind: &str, q: &str) -> Value {
        self.search(viewer, &format!("type={kind}&q={}", encode(q)))
            .await
    }

    /// `GET /search/typeahead?q=` as `viewer`, which must answer 200.
    async fn suggest(&self, viewer: &Person, q: &str) -> Value {
        let uri = format!("/api/v1/search/typeahead?q={}", encode(q));
        let (status, body) = answer(self.send(viewer.get(&uri)).await).await;
        assert_eq!(status, StatusCode::OK, "{uri}: {body}");
        body
    }
}

/// The IDs of the results in `list`, whatever their kind.
fn result_ids(list: &Value) -> Vec<String> {
    list.as_array()
        .expect("a list of results")
        .iter()
        .map(|result| {
            let kind = result["type"].as_str().expect("a type");
            result[kind]["id"].as_str().expect("an id").to_owned()
        })
        .collect()
}

fn id(value: &Value) -> String {
    value["id"].as_str().expect("an id").to_owned()
}

/// The highlighted parts of a `HighlightedText`, sliced by UTF-16 code units as JavaScript would.
fn highlighted(text: &Value) -> Vec<String> {
    let units: Vec<u16> = text["text"].as_str().unwrap().encode_utf16().collect();
    text["highlights"]
        .as_array()
        .unwrap()
        .iter()
        .map(|range| {
            let start = range["start"].as_u64().unwrap() as usize;
            let end = range["end"].as_u64().unwrap() as usize;
            String::from_utf16(&units[start..end]).expect("no split surrogate pair")
        })
        .collect()
}

/// Makes `person` leave `group` through the API.
async fn leave(app: &TestApp, person: &Person, group: &Value) {
    let (status, body) = code(
        app.send(person.delete(&group_uri(group, &format!("/members/{}", person.id))))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn posts_are_found_by_words_in_any_form_with_plain_text_snippets(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    let group = app.group(&owner, "Engines", "open").await;
    let body = format!(
        "## Plans\n\n**Launching** the engine, with @[Ada Lovelace](user:{}) and \
         [the notes](https://notes.invalid/engine) <b>soon</b> #Rocket\n\n- one\n- two",
        ada.id
    );
    let post = app.write(&owner, &group, &body).await;
    app.write(&owner, &group, "Nothing to see here").await;

    let found = app.find(&ada, "posts", "launches").await;

    assert_eq!(result_ids(&found["items"]), [id(&post)]);
    let result = &found["items"][0];
    assert_eq!(result["type"], "post");
    assert_eq!(result["post"]["group"]["name"], "Engines");
    assert_eq!(result["post"]["author"]["id"], owner.id.to_string());
    assert_eq!(result["post"]["editedAt"], Value::Null);
    // What a reader sees, on one line: no Markdown, the mention's name, the link's text, and the
    // writer's literal "<b>" as text.
    assert_eq!(
        result["snippet"]["text"],
        "Plans Launching the engine, with @Ada Lovelace and the notes <b>soon</b> #Rocket one two"
    );
    assert_eq!(highlighted(&result["snippet"]), ["Launching"]);
    assert_eq!(found["nextCursor"], Value::Null);
    assert_eq!(found["topPeople"], json!([]));
    assert_eq!(found["hashtags"], json!([]));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn phrases_exclusions_and_common_words(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let group = app.group(&owner, "Orchard", "open").await;
    let red = app.write(&owner, &group, "A red apple today").await;
    let green = app
        .write(&owner, &group, "A green apple, and a red pear")
        .await;

    let both = app.find(&owner, "posts", "apple").await;
    let mut ids = result_ids(&both["items"]);
    ids.sort();
    let mut expected = vec![id(&red), id(&green)];
    expected.sort();
    assert_eq!(ids, expected);
    assert_eq!(
        result_ids(&app.find(&owner, "posts", "apple -green").await["items"]),
        [id(&red)]
    );
    assert_eq!(
        result_ids(&app.find(&owner, "posts", "\"green apple\"").await["items"]),
        [id(&green)]
    );
    assert_eq!(
        result_ids(&app.find(&owner, "posts", "\"red apple\"").await["items"]),
        [id(&red)]
    );
    // Only common words: nothing to look for in posts, and no error.
    let common = app.find(&owner, "all", "the and").await;
    assert_eq!(common["items"], json!([]));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn left_out_words_and_or_never_match_names(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let marketer = app.person("Mira Jones", "member").await;
    sqlx::query("update users set department = 'Marketing' where id = $1")
        .bind(marketer.id)
        .execute(&app.db)
        .await
        .unwrap();
    let gordon = app.person("Gordon Lake", "member").await;
    let marketing = app.group(&owner, "Marketing", "open").await;
    let crew = app.group(&owner, "Launch crew", "open").await;
    app.group(&owner, "Orchard", "open").await;
    let launch = app.write(&owner, &crew, "Launch day is here").await;
    let campaign = app.write(&owner, &marketing, "Launch marketing plan").await;
    // Asked for, they're found by name.
    assert_eq!(
        result_ids(&app.find(&owner, "people", "marketing").await["items"]),
        [marketer.id.to_string()]
    );
    assert_eq!(
        result_ids(&app.find(&owner, "groups", "marketing").await["items"]),
        [id(&marketing)]
    );

    // Left out with `-`, a word matches no names (trigrams would ignore the "-"), nor does a
    // phrase; the other words still do.
    for q in ["launch -marketing", "launch -\"marketing team\""] {
        let found = app.find(&owner, "all", q).await;
        assert_eq!(found["topPeople"], json!([]), "{q}");
        assert_eq!(result_ids(&found["topGroups"]), [id(&crew)], "{q}");
        assert_eq!(
            app.find(&owner, "people", q).await["items"],
            json!([]),
            "{q}"
        );
        assert_eq!(
            result_ids(&app.find(&owner, "groups", q).await["items"]),
            [id(&crew)],
            "{q}"
        );
    }
    assert_eq!(
        result_ids(&app.find(&owner, "all", "launch -marketing").await["items"]),
        [id(&launch)]
    );

    // `or` joins words; it isn't a word to find in names ("Gordon", "Orchard"). With nothing
    // else asked for, no people or groups are found.
    assert_eq!(
        result_ids(&app.find(&owner, "people", "gordon").await["items"]),
        [gordon.id.to_string()]
    );
    for q in ["or", "-marketing", "-marketing or", "-\"launch crew\""] {
        assert_eq!(
            app.find(&owner, "people", q).await["items"],
            json!([]),
            "{q}"
        );
        assert_eq!(
            app.find(&owner, "groups", q).await["items"],
            json!([]),
            "{q}"
        );
        let all = app.find(&owner, "all", q).await;
        assert_eq!(all["topPeople"], json!([]), "{q}");
        assert_eq!(all["topGroups"], json!([]), "{q}");
    }
    // Either side of `or` still finds posts and groups.
    let found = app.find(&owner, "all", "crew or marketing").await;
    let mut groups = result_ids(&found["topGroups"]);
    groups.sort();
    let mut expected = vec![id(&marketing), id(&crew)];
    expected.sort();
    assert_eq!(groups, expected);
    assert_eq!(result_ids(&found["items"]), [id(&campaign)]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn posts_comments_and_groups_follow_who_may_read_them(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let admin = app.person("Olive Admin", "admin").await;
    let member = app.person("Mo Member", "member").await;
    let insider = app.person("Ivy Insider", "member").await;
    let open = app.group(&owner, "Zebra open", "open").await;
    let closed = app.group(&owner, "Zebra closed", "closed").await;
    let secret = app.group(&owner, "Zebra secret", "closed").await;
    let (status, _) = answer(
        app.send(owner.patch(&group_uri(&secret, ""), json!({"privacy": "secret"})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    for group in [&open, &closed, &secret] {
        app.make_member(group, &insider, "member").await;
    }
    let mut posts = Vec::new();
    let mut comments = Vec::new();
    for group in [&open, &closed, &secret] {
        let post = app
            .write(
                &owner,
                group,
                &format!("Zebra crossing in {}", group["name"]),
            )
            .await;
        comments.push(id(&app.comment(&owner, &post, "Zebras everywhere").await));
        posts.push(id(&post));
    }

    // Members outside see the open group's post and comment, and the open and closed groups,
    // never the secret one. The queries themselves leave the rest out (a page of one holds what
    // they can see, and nothing follows), not just the loading after.
    {
        let outsider = &member;
        for (kind, visible) in [("posts", &posts[0]), ("comments", &comments[0])] {
            let found = app
                .search(outsider, &format!("type={kind}&q=zebra&limit=1"))
                .await;
            assert_eq!(result_ids(&found["items"]), [visible.as_str()], "{kind}");
            assert_eq!(found["nextCursor"], Value::Null, "{kind}");
        }
        let found = app.search(outsider, "type=all&q=zebra&limit=2").await;
        assert_eq!(found["items"].as_array().unwrap().len(), 2);
        assert_eq!(found["nextCursor"], Value::Null);
        let found = app.search(outsider, "type=groups&q=zebra&limit=2").await;
        assert_eq!(found["nextCursor"], Value::Null);
        let found = app.find(outsider, "posts", "zebra").await;
        assert_eq!(result_ids(&found["items"]), [posts[0].clone()]);
        let found = app.find(outsider, "comments", "zebra").await;
        assert_eq!(result_ids(&found["items"]), [comments[0].clone()]);
        let mut groups = result_ids(&app.find(outsider, "groups", "zebra").await["items"]);
        groups.sort();
        let mut visible = vec![id(&open), id(&closed)];
        visible.sort();
        assert_eq!(groups, visible);
        let everything = app.find(outsider, "all", "zebra").await;
        let mut ids = result_ids(&everything["items"]);
        ids.sort();
        let mut expected = vec![posts[0].clone(), comments[0].clone()];
        expected.sort();
        assert_eq!(ids, expected);
        assert_eq!(everything["topGroups"].as_array().unwrap().len(), 2);
        let suggested = app.suggest(outsider, "zebra").await;
        assert_eq!(suggested["groups"].as_array().unwrap().len(), 2);
    }

    // The organisation's owners and admins outside read every group, so they find everything: a
    // page of one has more after it.
    for reader in [&owner, &admin] {
        let found = app.search(reader, "type=posts&q=zebra&limit=1").await;
        assert_eq!(found["items"].as_array().unwrap().len(), 1);
        assert_ne!(found["nextCursor"], Value::Null);
    }
    let found = app.find(&admin, "posts", "zebra").await;
    let mut ids = result_ids(&found["items"]);
    ids.sort();
    let mut expected = posts.clone();
    expected.sort();
    assert_eq!(ids, expected);
    let found = app.find(&admin, "comments", "zebra").await;
    let mut ids = result_ids(&found["items"]);
    ids.sort();
    let mut expected = comments.clone();
    expected.sort();
    assert_eq!(ids, expected);
    let mut groups = result_ids(&app.find(&admin, "groups", "zebra").await["items"]);
    groups.sort();
    let mut every = vec![id(&open), id(&closed), id(&secret)];
    every.sort();
    assert_eq!(groups, every);
    assert_eq!(
        app.suggest(&admin, "zebra").await["groups"]
            .as_array()
            .unwrap()
            .len(),
        3
    );

    // Members see everything in their groups.
    let found = app.find(&insider, "posts", "zebra").await;
    assert_eq!(found["items"].as_array().unwrap().len(), 3);
    let found = app.find(&insider, "comments", "zebra").await;
    assert_eq!(found["items"].as_array().unwrap().len(), 3);
    assert_eq!(
        app.find(&insider, "groups", "zebra").await["items"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert_eq!(
        app.suggest(&insider, "zebra").await["groups"]
            .as_array()
            .unwrap()
            .len(),
        3
    );

    // Leaving takes the closed and secret groups' posts and comments away at once.
    leave(&app, &insider, &closed).await;
    leave(&app, &insider, &secret).await;
    let found = app.find(&insider, "posts", "zebra").await;
    assert_eq!(result_ids(&found["items"]), [posts[0].clone()]);
    let found = app.find(&insider, "comments", "zebra").await;
    assert_eq!(result_ids(&found["items"]), [comments[0].clone()]);
    assert_eq!(
        app.find(&insider, "groups", "zebra").await["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn secret_groups_names_and_descriptions_show_only_to_members_and_org_admins(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let outsider = app.person("Otto Outsider", "member").await;
    let admin = app.person("Olive Admin", "admin").await;
    let group = app.group(&owner, "Lighthouse", "closed").await;
    let (status, _) = answer(
        app.send(owner.patch(
            &group_uri(&group, ""),
            json!({"privacy": "secret", "description": "Quarterly acquisition planning"}),
        ))
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    for q in ["lighthouse", "lighthose", "acquisition", "light"] {
        assert_eq!(
            app.find(&outsider, "groups", q).await["items"],
            json!([]),
            "{q}"
        );
        assert_eq!(app.suggest(&outsider, q).await["groups"], json!([]), "{q}");
    }
    let found = app.find(&owner, "groups", "acquisitions").await;
    assert_eq!(result_ids(&found["items"]), [id(&group)]);
    let result = &found["items"][0];
    assert_eq!(result["group"]["privacy"], "secret");
    assert_eq!(result["group"]["viewerRole"], "admin");
    assert_eq!(result["group"]["memberCount"], 1);
    assert_eq!(
        result["description"]["text"],
        "Quarterly acquisition planning"
    );
    assert_eq!(highlighted(&result["description"]), ["acquisition"]);
    assert_eq!(result["name"]["text"], "Lighthouse");
    // An organisation admin outside finds it too, as a group they aren't in.
    let found = app.find(&admin, "groups", "acquisitions").await;
    assert_eq!(result_ids(&found["items"]), [id(&group)]);
    assert_eq!(found["items"][0]["group"]["viewerRole"], Value::Null);
    assert_eq!(found["items"][0]["group"]["viewerCanPost"], false);
    assert_eq!(
        result_ids(&app.suggest(&admin, "light").await["groups"]),
        [id(&group)]
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn archived_groups_are_searched_as_before_and_secret_ones_stay_hidden_from_members_outside(
    db: PgPool,
) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let outsider = app.person("Otto Outsider", "member").await;
    let admin = app.person("Olive Admin", "admin").await;
    let open = app.group(&owner, "Walrus club", "open").await;
    let secret = app.group(&owner, "Walrus cabal", "closed").await;
    let (status, _) = answer(
        app.send(owner.patch(&group_uri(&secret, ""), json!({"privacy": "secret"})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let open_post = app.write(&owner, &open, "Walrus migration notes").await;
    let open_comment = app.comment(&owner, &open_post, "Walrus photos").await;
    let secret_post = app.write(&owner, &secret, "Walrus migration plans").await;
    let secret_comment = app.comment(&owner, &secret_post, "Walrus maps").await;
    for group in [&open, &secret] {
        let (status, body) =
            answer(app.send(owner.post(&group_uri(group, "/archive"))).await).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_ne!(body["archivedAt"], Value::Null);
    }

    // Members outside still find the archived open group, its posts and comments, and nothing of
    // the archived secret group.
    let posts = app.find(&outsider, "posts", "walrus").await;
    assert_eq!(result_ids(&posts["items"]), [id(&open_post)]);
    let comments = app.find(&outsider, "comments", "walrus").await;
    assert_eq!(result_ids(&comments["items"]), [id(&open_comment)]);
    let groups = app.find(&outsider, "groups", "walrus").await;
    assert_eq!(result_ids(&groups["items"]), [id(&open)]);
    assert_ne!(groups["items"][0]["group"]["archivedAt"], Value::Null);
    let all = app.find(&outsider, "all", "walrus").await;
    assert_eq!(result_ids(&all["topGroups"]), [id(&open)]);
    assert_eq!(all["items"].as_array().unwrap().len(), 2);
    assert_eq!(
        result_ids(&app.suggest(&outsider, "walrus").await["groups"]),
        [id(&open)]
    );

    // Its members find both, and so do the organisation's admins outside it.
    for reader in [&owner, &admin] {
        let mut found = result_ids(&app.find(reader, "all", "walrus").await["items"]);
        found.sort();
        let mut expected = vec![
            id(&open_post),
            id(&open_comment),
            id(&secret_post),
            id(&secret_comment),
        ];
        expected.sort();
        assert_eq!(found, expected);
        assert_eq!(
            app.find(reader, "groups", "walrus").await["items"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn deleted_posts_and_comments_are_never_found(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let group = app.group(&owner, "Archive", "open").await;
    let kept = app.write(&owner, &group, "Quokka post that stays").await;
    let gone = app.write(&owner, &group, "Quokka post that goes").await;
    let on_gone = app
        .comment(&owner, &gone, "Quokka comment on a deleted post")
        .await;
    let top = app
        .comment(&owner, &kept, "Quokka top comment, deleted")
        .await;
    let under_top = app
        .reply(&owner, &kept, &top, "Quokka reply under it")
        .await;
    let other = app.comment(&owner, &kept, "Quokka other comment").await;
    let deleted_reply = app
        .reply(&owner, &kept, &other, "Quokka reply, deleted")
        .await;
    let kept_reply = app
        .reply(&owner, &kept, &other, "Quokka reply that stays")
        .await;
    let all_comments = app.find(&owner, "comments", "quokka").await;
    assert_eq!(all_comments["items"].as_array().unwrap().len(), 6);

    for uri in [
        post_uri(&gone, ""),
        comment_uri(&top, ""),
        comment_uri(&deleted_reply, ""),
    ] {
        let (status, body) = code(app.send(owner.delete(&uri)).await).await;
        assert_eq!(status, StatusCode::NO_CONTENT, "{uri}: {body}");
    }

    let posts = app.search(&owner, "type=posts&q=quokka&limit=1").await;
    assert_eq!(result_ids(&posts["items"]), [id(&kept)]);
    assert_eq!(
        posts["nextCursor"],
        Value::Null,
        "the query leaves deleted posts out"
    );
    let page = app.search(&owner, "type=comments&q=quokka&limit=2").await;
    assert_eq!(page["items"].as_array().unwrap().len(), 2);
    assert_eq!(
        page["nextCursor"],
        Value::Null,
        "the query leaves hidden comments out"
    );
    let comments = app.find(&owner, "comments", "quokka").await;
    let mut ids = result_ids(&comments["items"]);
    ids.sort();
    let mut expected = vec![id(&other), id(&kept_reply)];
    expected.sort();
    assert_eq!(ids, expected);
    for hidden in [&on_gone, &top, &under_top, &deleted_reply] {
        assert!(!ids.contains(&id(hidden)));
    }
    let reply = comments["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|result| result["comment"]["id"] == kept_reply["id"])
        .unwrap();
    assert_eq!(reply["comment"]["postId"], kept["id"]);
    assert_eq!(reply["comment"]["parentId"], other["id"]);
    assert_eq!(reply["comment"]["group"]["id"], group["id"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn deactivated_people_are_left_out_but_their_posts_stay(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let viewer = app.person("Vera Viewer", "member").await;
    let leaver = app.person("Xanthe Leaver", "member").await;
    let group = app.group(&owner, "Office", "open").await;
    app.make_member(&group, &leaver, "member").await;
    let post = app
        .write(&leaver, &group, "Xylophone practice tonight")
        .await;
    assert_eq!(
        app.find(&viewer, "people", "xanthe").await["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );

    app.deactivate(&leaver).await;

    assert_eq!(
        app.find(&viewer, "people", "xanthe").await["items"],
        json!([])
    );
    assert_eq!(
        app.find(&viewer, "all", "xanthe").await["topPeople"],
        json!([])
    );
    assert_eq!(app.suggest(&viewer, "xan").await["people"], json!([]));
    let posts = app.find(&viewer, "posts", "xylophone").await;
    assert_eq!(result_ids(&posts["items"]), [id(&post)]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn people_are_found_like_the_directory_with_their_names_highlighted(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let ada = app.person("Ada Lovelace", "member").await;
    app.person("Adam Smith", "member").await;
    app.person("Brad Pitt", "member").await;

    let found = app.find(&owner, "people", "lovelace").await;
    assert_eq!(result_ids(&found["items"]), [ada.id.to_string()]);
    let result = &found["items"][0];
    assert_eq!(result["type"], "person");
    assert_eq!(result["person"]["displayName"], "Ada Lovelace");
    assert_eq!(highlighted(&result["name"]), ["Lovelace"]);

    // Typos are forgiven, as in the directory.
    let found = app.find(&owner, "people", "lovelase").await;
    assert_eq!(result_ids(&found["items"]), [ada.id.to_string()]);

    let suggested = app.suggest(&owner, "ada").await;
    let names: Vec<&str> = suggested["people"]
        .as_array()
        .unwrap()
        .iter()
        .map(|result| result["person"]["displayName"].as_str().unwrap())
        .collect();
    assert_eq!(names[..2], ["Ada Lovelace", "Adam Smith"]);
    assert_eq!(highlighted(&suggested["people"][0]["name"]), ["Ada"]);
    // Typeahead matches the start of any word of a name, not the middle of one, nor emails.
    let suggested = app.suggest(&owner, "love").await;
    assert_eq!(result_ids(&suggested["people"]), [ada.id.to_string()]);
    assert_eq!(app.suggest(&owner, "ovelace").await["people"], json!([]));
    assert_eq!(app.suggest(&owner, "example").await["people"], json!([]));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn hashtags_find_posts_that_carry_them_newest_first(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let outsider = app.person("Otto Outsider", "member").await;
    let open = app.group(&owner, "Launches", "open").await;
    let secret = app.group(&owner, "Stealth", "closed").await;
    let (status, _) = answer(
        app.send(owner.patch(&group_uri(&secret, ""), json!({"privacy": "secret"})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let first = app.write(&owner, &open, "Getting ready for #Launch").await;
    let second = app
        .write(
            &owner,
            &open,
            "#launch day, and the #beta opens with fireworks",
        )
        .await;
    let hidden = app.write(&owner, &secret, "Secret #launch plans").await;
    app.write(&owner, &open, "Launch without a hashtag").await;
    app.comment(&owner, &first, "Comment with #launch").await;

    let found = app.find(&outsider, "all", "#LAUNCH").await;
    assert_eq!(result_ids(&found["items"]), [id(&second), id(&first)]);
    let page = app
        .search(&outsider, &format!("q={}&limit=2", encode("#launch")))
        .await;
    assert_eq!(
        page["nextCursor"],
        Value::Null,
        "the query leaves the secret post out"
    );
    assert_eq!(found["hashtags"], json!(["launch"]));
    assert_eq!(found["topPeople"], json!([]));
    assert_eq!(highlighted(&found["items"][1]["snippet"]), ["#Launch"]);
    assert_eq!(highlighted(&found["items"][0]["snippet"]), ["#launch"]);

    let members_view = app.find(&owner, "posts", "#launch").await;
    assert_eq!(
        result_ids(&members_view["items"]),
        [id(&hidden), id(&second), id(&first)]
    );
    // Every hashtag, and the words too.
    let both = app.find(&outsider, "posts", "#launch #Beta").await;
    assert_eq!(result_ids(&both["items"]), [id(&second)]);
    assert_eq!(both["hashtags"], json!(["launch", "beta"]));
    let with_words = app.find(&outsider, "posts", "#launch ready").await;
    assert_eq!(result_ids(&with_words["items"]), [id(&first)]);
    assert_eq!(
        highlighted(&with_words["items"][0]["snippet"]),
        ["ready", "#Launch"]
    );
    let with_words = app.find(&outsider, "posts", "#launch firework").await;
    assert_eq!(result_ids(&with_words["items"]), [id(&second)]);
    // Comments don't carry hashtags, and people and groups aren't hashtags.
    for kind in ["comments", "people", "groups"] {
        assert_eq!(
            app.find(&outsider, kind, "#launch").await["items"],
            json!([]),
            "{kind}"
        );
    }
    let (status, body) = answer(
        app.send(outsider.get(&format!("/api/v1/search?q={}", encode("#a #b #c #d #e #f"))))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["errors"][0]["field"], "q");
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn snippets_use_utf16_offsets_and_show_a_window(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let group = app.group(&owner, "International", "open").await;
    app.write(
        &owner,
        &group,
        "\u{1f469}\u{200d}\u{1f469}\u{200d}\u{1f467} Caf\u{e9} \u{5e9}\u{5dc}\u{5d5}\u{5dd} \
         \u{1d49c} \u{130}stanbul launch party \u{1f680}",
    )
    .await;
    let long = format!(
        "{} the launch happens here {}",
        "Filler words before. ".repeat(30),
        "More words after. ".repeat(30)
    );
    app.write(&owner, &group, &long).await;

    let found = app.find(&owner, "posts", "launch").await;
    let snippets: Vec<&Value> = found["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|result| &result["snippet"])
        .collect();
    assert_eq!(snippets.len(), 2);
    let short = snippets
        .iter()
        .find(|snippet| snippet["text"].as_str().unwrap().contains("party"))
        .unwrap();
    assert_eq!(highlighted(short), ["launch"]);
    assert_eq!(short["highlights"][0]["start"], 31, "in UTF-16 code units");
    let window = snippets
        .iter()
        .find(|snippet| snippet["text"].as_str().unwrap().contains("happens"))
        .unwrap();
    let text = window["text"].as_str().unwrap();
    assert!(
        text.starts_with('\u{2026}') && text.ends_with('\u{2026}'),
        "{text}"
    );
    assert!(text.chars().count() <= 242, "{text}");
    assert_eq!(highlighted(window), ["launch"]);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn edits_are_searchable_at_once(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let group = app.group(&owner, "Drafts", "open").await;
    let post = app.write(&owner, &group, "Alpha draft").await;
    let comment = app.comment(&owner, &post, "Alpha comment").await;

    let (status, _) = answer(
        app.send(owner.patch(&post_uri(&post, ""), json!({"body": "Omega final"})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = answer(
        app.send(owner.patch(&comment_uri(&comment, ""), json!({"body": "Omega reply"})))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    assert_eq!(app.find(&owner, "all", "alpha").await["items"], json!([]));
    let found = app.find(&owner, "all", "omega").await;
    let mut ids = result_ids(&found["items"]);
    ids.sort();
    let mut expected = vec![id(&post), id(&comment)];
    expected.sort();
    assert_eq!(ids, expected);
    let edited = found["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|result| result["type"] == "post")
        .unwrap();
    assert_ne!(edited["post"]["editedAt"], Value::Null);
}

/// The reader's text stored with the post or comment `row`, from `table`.
async fn stored_text(app: &TestApp, table: &str, row: &Value) -> Option<String> {
    let sql = match table {
        "posts" => "select plain_text from posts where id = $1",
        "comments" => "select plain_text from comments where id = $1",
        _ => unreachable!("{table} has no reader's text"),
    };
    sqlx::query_scalar(sql)
        .bind(id_of(row))
        .fetch_one(&app.db)
        .await
        .unwrap()
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn every_post_and_comment_is_stored_with_its_readers_text(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let group = app.group(&owner, "Writers", "open").await;
    let patch = async |uri: String, body: &str| {
        let (status, answered) =
            answer(app.send(owner.patch(&uri, json!({"body": body}))).await).await;
        assert_eq!(status, StatusCode::OK, "{uri}: {answered}");
    };

    // Written: posts, polls, comments and replies.
    let post = app.write(&owner, &group, "**Bold** plan for #Launch").await;
    let poll = app
        .write_poll(
            &owner,
            &group,
            "Which _day_ suits?",
            json!({"options": ["Monday", "Friday"]}),
        )
        .await;
    let comment = app.comment(&owner, &post, "_Nice_ plan").await;
    let reply = app.reply(&owner, &post, &comment, "A **reply**").await;
    assert_eq!(
        stored_text(&app, "posts", &post).await.as_deref(),
        Some("Bold plan for #Launch")
    );
    assert_eq!(
        stored_text(&app, "posts", &poll).await.as_deref(),
        Some("Which day suits?")
    );
    assert_eq!(
        stored_text(&app, "comments", &comment).await.as_deref(),
        Some("Nice plan")
    );
    assert_eq!(
        stored_text(&app, "comments", &reply).await.as_deref(),
        Some("A reply")
    );

    // Edited: each stores its new reader's text with its new body.
    patch(post_uri(&post, ""), "Edited [plan](https://plans.invalid/)").await;
    patch(post_uri(&poll, ""), "Which _week_ suits?").await;
    patch(comment_uri(&comment, ""), "Edited _comment_").await;
    patch(comment_uri(&reply, ""), "Edited **reply**").await;
    assert_eq!(
        stored_text(&app, "posts", &post).await.as_deref(),
        Some("Edited plan")
    );
    assert_eq!(
        stored_text(&app, "posts", &poll).await.as_deref(),
        Some("Which week suits?")
    );
    assert_eq!(
        stored_text(&app, "comments", &comment).await.as_deref(),
        Some("Edited comment")
    );
    assert_eq!(
        stored_text(&app, "comments", &reply).await.as_deref(),
        Some("Edited reply")
    );
    // Nothing is left for the backfill. (Sample data: `sample_data_is_searchable`.)
    assert_eq!(
        beacon_server::search::backfill(app.db.clone())
            .await
            .unwrap(),
        0
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn posts_and_comments_written_before_search_are_indexed_by_the_backfill(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let group = app.group(&owner, "History", "open").await;
    let old_post = Uuid::now_v7();
    sqlx::query("insert into posts (id, group_id, author_id, body) values ($1, $2, $3, $4)")
        .bind(old_post)
        .bind(id_of(&group))
        .bind(owner.id)
        .bind("**Walrus** news from @[Old Friend](user:0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b)")
        .execute(&app.db)
        .await
        .unwrap();
    let old_comment = Uuid::now_v7();
    sqlx::query("insert into comments (id, post_id, author_id, body) values ($1, $2, $3, $4)")
        .bind(old_comment)
        .bind(old_post)
        .bind(owner.id)
        .bind("_Walrus_ comment")
        .execute(&app.db)
        .await
        .unwrap();
    assert_eq!(app.find(&owner, "all", "walrus").await["items"], json!([]));

    let indexed = beacon_server::search::backfill(app.db.clone())
        .await
        .unwrap();

    assert_eq!(indexed, 2);
    let found = app.find(&owner, "all", "walrus").await;
    let mut ids = result_ids(&found["items"]);
    ids.sort();
    let mut expected = vec![old_post.to_string(), old_comment.to_string()];
    expected.sort();
    assert_eq!(ids, expected);
    let post = found["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|result| result["type"] == "post")
        .unwrap();
    assert_eq!(post["snippet"]["text"], "Walrus news from @Old Friend");
    assert_eq!(
        beacon_server::search::backfill(app.db.clone())
            .await
            .unwrap(),
        0,
        "nothing left to do"
    );
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn cursors_walk_every_result_once(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let group = app.group(&owner, "Busy", "open").await;
    // More than one backfill batch would be slow here; this checks pages, not batches.
    let seeded: HashSet<String> = app
        .seed_posts(&owner, &group, 25)
        .await
        .into_iter()
        .map(|id| id.to_string())
        .collect();
    beacon_server::search::backfill(app.db.clone())
        .await
        .unwrap();

    for kind in ["posts", "all"] {
        let mut seen = Vec::new();
        let mut cursor: Option<String> = None;
        loop {
            let mut params = format!("type={kind}&q=seeded&limit=10");
            if let Some(cursor) = &cursor {
                params.push_str(&format!("&cursor={}", encode(cursor)));
            }
            let page = app.search(&owner, &params).await;
            seen.extend(result_ids(&page["items"]));
            if cursor.is_some() {
                assert_eq!(page["topPeople"], json!([]), "only the first page");
            }
            match page["nextCursor"].as_str() {
                Some(next) => cursor = Some(next.to_owned()),
                None => break,
            }
        }
        assert_eq!(seen.len(), 25, "{kind}");
        assert_eq!(
            seen.iter().cloned().collect::<HashSet<_>>(),
            seeded,
            "{kind}"
        );
    }

    // People and groups page too.
    for n in 0..4 {
        app.person(&format!("Pager Person{n}"), "member").await;
    }
    let first = app.search(&owner, "type=people&q=pager&limit=3").await;
    assert_eq!(first["items"].as_array().unwrap().len(), 3);
    let next = first["nextCursor"].as_str().unwrap();
    let second = app
        .search(
            &owner,
            &format!("type=people&q=pager&limit=3&cursor={}", encode(next)),
        )
        .await;
    assert_eq!(second["items"].as_array().unwrap().len(), 1);
    assert_eq!(second["nextCursor"], Value::Null);

    // A cursor fits only its own list.
    let posts = app.search(&owner, "type=posts&q=seeded&limit=10").await;
    let cursor = encode(posts["nextCursor"].as_str().unwrap());
    for params in [
        format!("type=comments&q=seeded&cursor={cursor}"),
        format!("type=people&q=seeded&cursor={cursor}"),
        format!("type=posts&q=%23seeded&cursor={cursor}"),
        "type=posts&q=seeded&cursor=not-a-cursor".to_owned(),
    ] {
        let (status, body) = answer(
            app.send(owner.get(&format!("/api/v1/search?{params}")))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{params}: {body}");
        assert_eq!(body["errors"][0]["field"], "cursor", "{params}");
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn cursors_with_names_no_result_could_have_are_refused(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    // Made by hand: the fields of a people or groups cursor, base64url-encoded JSON.
    let cursor = |kind: &str, name: &str| {
        URL_SAFE_NO_PAD.encode(
            json!({"k": kind, "s": 0.5f64.to_bits(), "n": name, "i": Uuid::nil()}).to_string(),
        )
    };
    for name in ["ada lovelace".to_owned(), "a".repeat(200)] {
        for kind in ["people", "groups"] {
            let params = format!("type={kind}&q=ada&cursor={}", cursor(kind, &name));
            app.search(&owner, &params).await;
        }
    }

    // Names can't hold control characters, and a NUL can't even reach Postgres.
    for name in [
        "nul\u{0}byte".to_owned(),
        "bell\u{7}".to_owned(),
        "a".repeat(201),
    ] {
        for kind in ["people", "groups"] {
            let params = format!("type={kind}&q=ada&cursor={}", cursor(kind, &name));
            let (status, body) = answer(
                app.send(owner.get(&format!("/api/v1/search?{params}")))
                    .await,
            )
            .await;
            assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{name:?}: {body}");
            assert_eq!(body["errors"][0]["field"], "cursor", "{name:?}");
        }
    }
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn all_shows_the_best_people_and_groups_first(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    for name in ["Nova One", "Nova Two", "Nova Three", "Nova Four"] {
        app.person(name, "member").await;
    }
    let group = app.group(&owner, "Nova team", "open").await;
    let post = app.write(&owner, &group, "Nova launch").await;
    let comment = app.comment(&owner, &post, "Nova looks great").await;

    let found = app.find(&owner, "all", "nova").await;

    assert_eq!(found["topPeople"].as_array().unwrap().len(), 3);
    assert_eq!(found["morePeople"], true);
    assert_eq!(result_ids(&found["topGroups"]), [id(&group)]);
    assert_eq!(found["moreGroups"], false);
    let mut ids = result_ids(&found["items"]);
    ids.sort();
    let mut expected = vec![id(&post), id(&comment)];
    expected.sort();
    assert_eq!(ids, expected);
    let types: HashSet<&str> = found["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|result| result["type"].as_str().unwrap())
        .collect();
    assert_eq!(types, HashSet::from(["post", "comment"]));

    let people = app.find(&owner, "people", "nova").await;
    assert_eq!(people["items"].as_array().unwrap().len(), 4);
    assert_eq!(people["topPeople"], json!([]));
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn queries_are_validated(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let long = "a".repeat(201);
    for (params, field) in [
        ("q=", "q"),
        ("q=%20%20", "q"),
        ("", "q"),
        (&*format!("q={long}"), "q"),
        ("q=x&type=chats", "type"),
        ("q=x&limit=0", "limit"),
        ("q=x&limit=51", "limit"),
    ] {
        let (status, body) = answer(
            app.send(owner.get(&format!("/api/v1/search?{params}")))
                .await,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{params}: {body}");
        assert_eq!(body["errors"][0]["field"], field, "{params}: {body}");
    }
    assert_eq!(
        answer(
            app.send(owner.get(&format!("/api/v1/search/typeahead?q={long}")))
                .await
        )
        .await
        .0,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    assert_eq!(
        answer(
            app.send(owner.get("/api/v1/search/typeahead?q=a&limit=11"))
                .await
        )
        .await
        .0,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    // Control characters are spaces, and at most 200 characters, not bytes.
    let emoji = "\u{1f680}".repeat(200);
    app.search(&owner, &format!("q={}", encode(&emoji))).await;
    app.search(&owner, &format!("q={}", encode("nul\u{0}byte")))
        .await;
    // Nothing to suggest.
    for q in ["", "  ", "#launch"] {
        assert_eq!(
            app.suggest(&owner, q).await,
            json!({"people": [], "groups": []}),
            "{q:?}"
        );
    }
    // Signed in only.
    let (status, _) = answer(
        app.send(common::accounts::Call::get("/api/v1/search?q=x"))
            .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn searches_are_rate_limited(db: PgPool) {
    let app = TestApp::new(db);
    let owner = app.organisation().await;
    let other = app.person("Other Person", "member").await;
    for _ in 0..60 {
        app.search(&owner, "type=people&q=x").await;
    }
    let response = app.send(owner.get("/api/v1/search?type=people&q=x")).await;
    assert!(response.headers().contains_key("retry-after"));
    let (status, body) = code(response).await;
    assert_eq!(
        (status, body),
        (StatusCode::TOO_MANY_REQUESTS, json!("rate_limited"))
    );
    // Per person.
    app.search(&other, "type=people&q=x").await;
    // Typeahead has its own, larger allowance.
    app.suggest(&owner, "x").await;
}

#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
async fn sample_data_is_searchable(db: PgPool) {
    let app = TestApp::with_state(AppState::for_tests().with_sample_data(true), db);
    let owner = app.organisation().await;
    let (status, body) = answer(
        app.send(
            owner
                .post("/api/v1/admin/sample-data")
                .json(json!({"people": 50})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    let started = Instant::now();
    loop {
        let status = app.read(&owner, "/api/v1/admin/sample-data").await;
        if status["state"] == "ready" {
            break;
        }
        assert_ne!(status["state"], "failed", "{status}");
        assert!(started.elapsed() < Duration::from_secs(120), "{status}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    // Sample posts are written with their reader's text, so nothing waits for the backfill.
    let unindexed: i64 = sqlx::query_scalar(
        "select (select count(*) from posts where plain_text is null) \
              + (select count(*) from comments where plain_text is null)",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(unindexed, 0);
    let tag: String = sqlx::query_scalar(
        "select h.tag from post_hashtags h join posts p on p.id = h.post_id \
         join groups g on g.id = p.group_id where g.is_company limit 1",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    let found = app.find(&owner, "posts", &format!("#{tag}")).await;
    assert!(!found["items"].as_array().unwrap().is_empty());
    let word: String = sqlx::query_scalar(
        "select word from ts_stat('select search_vector from comments') \
         order by ndoc desc, word limit 1",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    let found = app.find(&owner, "all", &word).await;
    assert!(!found["items"].as_array().unwrap().is_empty(), "{word}");
    assert!(
        !app.find(&owner, "people", "a").await["items"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

/// Search's speed at a real organisation's size: 3,000 sample people, with their posts and
/// comments copied, further back in time, to about 30,000 posts and tens of thousands of comments,
/// searched by someone in every group (the largest sets to filter). Prints the median of five
/// runs of each search over HTTP, and the plans of the full-text queries. A measurement, not a
/// check: `cargo test -p beacon-server --test search -- --ignored --nocapture search_timings`.
#[sqlx::test(migrator = "beacon_server::db::MIGRATOR")]
#[ignore = "a timing run: cargo test -p beacon-server --test search -- --ignored --nocapture search_timings"]
async fn search_timings(db: PgPool) {
    let app = TestApp::with_state(AppState::for_tests().with_sample_data(true), db);
    let owner = app.organisation().await;
    let (status, body) = answer(
        app.send(
            owner
                .post("/api/v1/admin/sample-data")
                .json(json!({"people": 3000})),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    loop {
        let status = app.read(&owner, "/api/v1/admin/sample-data").await;
        if status["state"] == "ready" {
            break;
        }
        assert_ne!(status["state"], "failed", "{status}");
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    // Older copies of every post and comment, 3 to 57 days further back each.
    for sql in [
        "insert into posts (id, group_id, author_id, body, plain_text, created_at, \
             link_preview_off) \
         select uuidv7(-(n * interval '3 days')), group_id, author_id, body, plain_text, \
             created_at - n * interval '3 days', true \
         from posts cross join generate_series(1, 19) as n",
        "insert into comments (id, post_id, author_id, body, plain_text, created_at) \
         select uuidv7(-(n * interval '3 days')), post_id, author_id, body, plain_text, \
             created_at - n * interval '3 days' \
         from comments cross join generate_series(1, 9) as n",
        "insert into group_members (group_id, user_id, role) \
         select id, $1, 'member' from groups on conflict do nothing",
        "analyze",
    ] {
        sqlx::query(sql)
            .bind(owner.id)
            .execute(&app.db)
            .await
            .unwrap();
    }
    let (posts, comments): (i64, i64) =
        sqlx::query_as("select (select count(*) from posts), (select count(*) from comments)")
            .fetch_one(&app.db)
            .await
            .unwrap();
    println!("{posts} posts, {comments} comments, 3,000 sample people");
    let common: Vec<(String, i32)> = sqlx::query_as(
        "select word, ndoc from ts_stat('select search_vector from posts') \
         order by ndoc desc, word limit 3",
    )
    .fetch_all(&app.db)
    .await
    .unwrap();
    let rare: (String, i32) = sqlx::query_as(
        "select word, ndoc from ts_stat('select search_vector from posts') \
         where ndoc between 20 and 200 order by ndoc, word limit 1",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    let tag: String = sqlx::query_scalar(
        "select tag from post_hashtags group by tag order by count(*) desc, tag limit 1",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    println!("most common words in posts: {common:?}; a rarer one: {rare:?}; top hashtag: {tag}");
    let top = &common[0].0;
    let two = format!("{} {}", common[0].0, common[1].0);
    let searches = [
        format!("type=all&q={top}"),
        format!("type=posts&q={}", encode(&two)),
        format!("type=comments&q={top}"),
        format!("type=all&q={}", rare.0),
        format!("type=posts&q={}", encode(&format!("#{tag}"))),
        "type=people&q=nova".to_owned(),
        "type=people&q=sam".to_owned(),
        "type=groups&q=club".to_owned(),
    ];
    for params in &searches {
        let mut times = Vec::new();
        for _ in 0..5 {
            let started = Instant::now();
            app.search(&owner, params).await;
            times.push(started.elapsed());
        }
        times.sort();
        println!(
            "GET /search?{params}: median {:?} (fastest {:?})",
            times[2], times[0]
        );
    }
    for q in ["a", "al", "ali", "nova"] {
        let mut times = Vec::new();
        for _ in 0..5 {
            let started = Instant::now();
            app.suggest(&owner, q).await;
            times.push(started.elapsed());
        }
        times.sort();
        println!("GET /search/typeahead?q={q}: median {:?}", times[2]);
    }
    // One more run of a few, with every statement's time (sqlx logs them at debug).
    {
        use tracing_subscriber::layer::SubscriberExt;
        let subscriber = tracing_subscriber::registry()
            .with(tracing_subscriber::EnvFilter::new("sqlx::query=debug"))
            .with(tracing_subscriber::fmt::layer().with_test_writer());
        let _guard = tracing::subscriber::set_default(subscriber);
        for params in [&searches[0], &searches[6]] {
            println!("\nstatements of GET /search?{params}:");
            app.search(&owner, params).await;
        }
        println!("\nstatements of GET /search/typeahead?q=nova:");
        app.suggest(&owner, "nova").await;
    }
    // The directory's people search, as users.rs runs it in search's transaction (sequential
    // scans off, so the trigram index is used), for a selective query and one that matches
    // everyone (every sample address ends `@sample.invalid`).
    let mut tx = app.db.begin().await.unwrap();
    sqlx::query(
        "select set_config('pg_trgm.word_similarity_threshold', '0.4', true), \
                set_config('enable_seqscan', 'off', true)",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    for q in ["nova", "sam"] {
        let plan: Vec<String> = sqlx::query_scalar(
            "explain (analyze, buffers) select * from ( \
                 select u.id, u.display_name, u.job_title, u.department, \
                        lower(u.display_name) as sort_name, \
                        word_similarity($1, u.search_text) as score \
                 from users u where u.status = 'active' \
                   and (u.search_text like $2 or $1 <% u.search_text)) matches \
             order by score desc, sort_name, id limit 21",
        )
        .bind(q)
        .bind(format!("%{q}%"))
        .fetch_all(&mut *tx)
        .await
        .unwrap();
        println!("\nEXPLAIN ANALYZE, people {q:?}:\n{}", plan.join("\n"));
    }
    drop(tx);
    for (q, kind) in [
        (top.as_str(), beacon_server::search::SearchType::All),
        (two.as_str(), beacon_server::search::SearchType::Posts),
    ] {
        let plan = beacon_server::search::explain(&app.db, owner.id, q, kind)
            .await
            .unwrap();
        println!("\nEXPLAIN ANALYZE, {kind:?} {q:?}:\n{plan}");
    }
}
