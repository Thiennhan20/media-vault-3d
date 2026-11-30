use crate::auth::AuthManager;
use crate::handlers::{build_router, parse_byte_range, AppState};
use crate::models::VideoVariant;
use crate::storage::VaultStorage;
use crate::transcode::VideoTranscoder;
use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use tower::ServiceExt;
use uuid::Uuid;

struct TempTestDir(PathBuf);

impl TempTestDir {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("lumen_vault_test_{}", Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        std::fs::create_dir_all(dir.join("static")).expect("create static dir");
        std::fs::write(dir.join("static/index.html"), "<html><body>ok</body></html>").unwrap();
        Self(dir)
    }
}

impl Drop for TempTestDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

async fn make_test_router_with_storage(dir: &TempTestDir, pin: &str) -> (axum::Router, Arc<VaultStorage>) {
    let storage = Arc::new(
        VaultStorage::init(dir.0.join("data"), 8, 10 * 1024 * 1024)
            .await
            .expect("init storage"),
    );
    let auth = Arc::new(AuthManager::new(Some(pin.to_string())));
    let transcoder = Arc::new(VideoTranscoder::detect());
    let state = AppState {
        storage: Arc::clone(&storage),
        auth,
        transcoder,
        static_dir: dir.0.join("static"),
    };
    (build_router(state), storage)
}

async fn make_test_router(dir: &TempTestDir, pin: &str) -> axum::Router {
    make_test_router_with_storage(dir, pin).await.0
}

async fn body_json(res: axum::response::Response) -> Value {
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap()
}

#[test]
fn parses_http_byte_ranges_correctly() {
    assert_eq!(parse_byte_range("bytes=0-3", 10), Some((0, 3)));
    assert_eq!(parse_byte_range("bytes=5-", 10), Some((5, 9)));
    assert_eq!(parse_byte_range("bytes=-4", 10), Some((6, 9)));
    assert_eq!(parse_byte_range("bytes=5-999", 10), Some((5, 9)));
    assert_eq!(parse_byte_range("bytes=10-", 10), None);
    assert_eq!(parse_byte_range("bytes=6-3", 10), None);
}

#[tokio::test]
async fn persisted_pin_tokens_survive_restart_until_pin_changes() {
    let dir = TempTestDir::new();
    let sessions_path = dir.0.join("data/sessions.json");

    let token = {
        let auth = AuthManager::with_session_file(Some("7788".into()), Some(sessions_path.clone()));
        auth.unlock("7788").await.expect("unlock succeeds")
    };

    // Simulated restart with same PIN keeps token valid
    let auth_restarted = AuthManager::with_session_file(Some("7788".into()), Some(sessions_path.clone()));
    assert!(auth_restarted.is_valid_token(&token).await);

    // Changing VAULT_PIN invalidates old tokens cleanly
    let auth_changed = AuthManager::with_session_file(Some("9900".into()), Some(sessions_path));
    assert!(!auth_changed.is_valid_token(&token).await);
}

#[tokio::test]
async fn pin_auth_blocks_unauthenticated_mutations_and_unlocks_flow() {
    let dir = TempTestDir::new();
    let app = make_test_router(&dir, "8899").await;

    // Public read routes succeed without PIN
    let res = app
        .clone()
        .oneshot(Request::get("/api/media").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // Unauthenticated upload init fails 401
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/upload/init")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({"filename":"clip.mp4","total_size":10,"total_chunks":2}).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

    // Wrong PIN returns 401
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/auth/unlock")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"pin":"0000"}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

    // Correct PIN returns bearer token
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/auth/unlock")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"pin":"8899"}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let unlock_data = body_json(res).await;
    let token = unlock_data["token"].as_str().unwrap().to_string();

    // SVG upload is rejected to prevent stored XSS
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/upload/init")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({"filename":"evil.svg","total_size":10,"total_chunks":1}).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn chunked_upload_streams_byte_ranges_renames_and_deletes() {
    let dir = TempTestDir::new();
    let app = make_test_router(&dir, "1234").await;

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/auth/unlock")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"pin":"1234"}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let token = body_json(res).await["token"].as_str().unwrap().to_string();

    let payload = b"0123456789ABCDEF"; // 16 bytes across 2 chunks
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/upload/init")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "filename": "demo.mp4",
                        "mime_type": "video/mp4",
                        "total_size": payload.len(),
                        "total_chunks": 2,
                        "title": "Test Video 3D"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    let upload_id = body_json(res).await["upload_id"]
        .as_str()
        .unwrap()
        .to_string();

    for (idx, slice) in [&payload[..8], &payload[8..]].iter().enumerate() {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::PUT)
                    .uri(format!("/api/upload/{upload_id}/chunk/{idx}"))
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::from(slice.to_vec()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
    }

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/upload/{upload_id}/thumb"))
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::from(vec![0xFF, 0xD8, 0xFF, 0xD9]))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/upload/{upload_id}/complete"))
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    let created = body_json(res).await;
    let media_id = created["id"].as_str().unwrap().to_string();
    assert_eq!(created["size_bytes"], 16);

    // Byte-range stream check (public)
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/files/{media_id}"))
                .header(header::RANGE, "bytes=4-9")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(
        res.headers().get(header::CONTENT_RANGE).unwrap(),
        "bytes 4-9/16"
    );
    let range_bytes = res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&range_bytes[..], b"456789");

    // Rename
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/media/{media_id}"))
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"title": "Renamed Clip"}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(body_json(res).await["title"], "Renamed Clip");

    // Delete
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::DELETE)
                .uri(format!("/api/media/{media_id}"))
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    let res = app
        .oneshot(
            Request::get(format!("/api/files/{media_id}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn quality_query_streams_matching_variant_with_byte_range() {
    let dir = TempTestDir::new();
    let (app, storage) = make_test_router_with_storage(&dir, "1234").await;

    let item = storage
        .store_direct_file("demo.mp4", Some("video/mp4"), Some("Multi Quality"), b"ORIGINAL_BYTES_0123")
        .await
        .expect("store original");

    let var_dir = storage.variants_dir().join(&item.id);
    std::fs::create_dir_all(&var_dir).unwrap();
    std::fs::write(var_dir.join("480p.mp4"), b"480P_STREAM_DATA").unwrap();
    storage
        .upsert_variant(
            &item.id,
            VideoVariant {
                quality: "480p".into(),
                label: "480p Ổn định".into(),
                width: 854,
                height: 480,
                size_bytes: 16,
                file_name: "480p.mp4".into(),
            },
        )
        .await
        .unwrap();

    // Selecting ?quality=480p streams the transcoded variant with 206 Partial Content
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/files/{}?quality=480p", item.id))
                .header(header::RANGE, "bytes=5-10")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
    let body = res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&body[..], b"STREAM");

    // Unknown quality gracefully falls back to original file
    let res_orig = app
        .oneshot(
            Request::get(format!("/api/files/{}?quality=999p", item.id))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_orig.status(), StatusCode::OK);
    let orig_body = res_orig.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&orig_body[..], b"ORIGINAL_BYTES_0123");
}

