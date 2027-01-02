//! The committed API contract, `contracts/openapi.json`, matches the code.
//!
//! After changing the API, regenerate it with
//! `UPDATE_CONTRACTS=1 cargo test -p beacon-server --test openapi_drift`.

mod common;

use std::path::PathBuf;

use axum::http::{StatusCode, header};
use beacon_server::{AppState, app, engagement, openapi};
use common::{body_text, get};
use serde_json::{Value, json};

fn contract_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../contracts/openapi.json")
}

#[test]
fn committed_contract_matches_the_code() {
    let generated = openapi::to_json();
    let path = contract_path();

    if std::env::var("UPDATE_CONTRACTS").as_deref() == Ok("1") {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, &generated).unwrap();
        eprintln!("updated {}", path.display());
        return;
    }

    let committed = std::fs::read_to_string(&path).unwrap_or_default();
    if committed != generated {
        let first_difference = committed
            .lines()
            .zip(generated.lines())
            .position(|(committed, generated)| committed != generated)
            .unwrap_or_else(|| committed.lines().count().min(generated.lines().count()));
        panic!(
            "contracts/openapi.json is out of date (first difference on line {}).\n\
             Regenerate it with: UPDATE_CONTRACTS=1 cargo test -p beacon-server --test openapi_drift",
            first_difference + 1
        );
    }
}

#[tokio::test]
async fn the_server_serves_the_same_document() {
    let response = get(app(AppState::for_tests()), "/api/v1/openapi.json").await;

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CONTENT_TYPE], "application/json");
    assert_eq!(body_text(response).await, openapi::to_json());
}

#[test]
fn the_document_describes_health_and_ready_in_openapi_3_1() {
    let document: Value = serde_json::from_str(&openapi::to_json()).unwrap();
    let schemas = &document["components"]["schemas"];

    assert_eq!(document["openapi"], "3.1.0");
    let health = &document["paths"]["/api/health"]["get"]["responses"];
    assert_eq!(
        health["200"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/Health"
    );
    assert_eq!(
        schemas["Health"]["required"],
        json!(["status", "name", "version", "commit", "startedAt"])
    );
    let ready = &document["paths"]["/api/ready"]["get"]["responses"];
    assert_eq!(
        ready["200"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/Ready"
    );
    assert_eq!(
        ready["503"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/NotReady"
    );
    assert_eq!(
        schemas["NotReady"]["properties"]["reason"]["enum"],
        json!(["database", "media"])
    );
}

#[test]
fn the_contract_caps_every_faces_list_at_the_servers_limit() {
    let document: Value = serde_json::from_str(&openapi::to_json()).unwrap();
    let schemas = &document["components"]["schemas"];
    // `PostReactionSummary` is `ReactionSummary` with `recent` added.
    let added = schemas["PostReactionSummary"]["allOf"]
        .as_array()
        .unwrap()
        .iter()
        .find(|part| part["properties"].get("recent").is_some())
        .expect("PostReactionSummary adds `recent`");
    let lists = [
        (
            "Post.recentlySeenBy",
            &schemas["Post"]["properties"]["recentlySeenBy"],
        ),
        ("PostReactionSummary.recent", &added["properties"]["recent"]),
        (
            "ReactionsChangedData.recent",
            &schemas["ReactionsChangedData"]["properties"]["recent"],
        ),
    ];

    for (list, schema) in lists {
        assert_eq!(
            schema["maxItems"],
            json!(engagement::RECENT_PEOPLE),
            "{list}: core reads `maxItems` as its RECENT_PEOPLE"
        );
    }
}
