use crate::auth::{extract_bearer_token, AuthManager};
use crate::models::{
    AppConfigPublic, MediaKind, MediaListQuery, RenameRequest, StreamFileQuery, UnlockRequest,
    UnlockResponse, UploadInitRequest, UploadInitResponse,
};
use crate::storage::{StorageError, VaultStorage};
use crate::transcode::VideoTranscoder;
use axum::{
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, Multipart, Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::{delete, get, patch, post, put},
    Json, Router,
};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt, SeekFrom};
use tokio_util::io::ReaderStream;
use tower_http::{cors::CorsLayer, services::ServeDir, trace::TraceLayer};

const STREAM_BUFFER_BYTES: usize = 256 * 1024;

#[derive(Clone)]
pub struct AppState {
    pub storage: Arc<VaultStorage>,
    pub auth: Arc<AuthManager>,
    pub transcoder: Arc<VideoTranscoder>,
    pub static_dir: PathBuf,
}

#[derive(Serialize)]
struct ErrorBody {
    error: String,
}

pub enum ApiError {
    BadRequest(String),
    Unauthorized(String),
    NotFound(String),
    Conflict(String),
    RangeNotSatisfiable(u64),
    Internal(String),
}

impl From<StorageError> for ApiError {
    fn from(err: StorageError) -> Self {
        match err {
            StorageError::BadRequest(m) => Self::BadRequest(m),
            StorageError::NotFound(m) => Self::NotFound(m),
            StorageError::Conflict(m) => Self::Conflict(m),
            StorageError::Internal(m) => Self::Internal(m),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        match self {
            Self::RangeNotSatisfiable(total_len) => {
                let mut res = Response::new(Body::empty());
                *res.status_mut() = StatusCode::RANGE_NOT_SATISFIABLE;
                if let Ok(val) = HeaderValue::from_str(&format!("bytes */{total_len}")) {
                    res.headers_mut().insert(header::CONTENT_RANGE, val);
                }
                res
            }
            Self::BadRequest(msg) => json_error(StatusCode::BAD_REQUEST, msg),
            Self::Unauthorized(msg) => json_error(StatusCode::UNAUTHORIZED, msg),
            Self::NotFound(msg) => json_error(StatusCode::NOT_FOUND, msg),
            Self::Conflict(msg) => json_error(StatusCode::CONFLICT, msg),
            Self::Internal(msg) => json_error(StatusCode::INTERNAL_SERVER_ERROR, msg),
        }
    }
}

fn json_error(status: StatusCode, msg: String) -> Response {
    (status, Json(ErrorBody { error: msg })).into_response()
}

pub fn build_router(state: AppState) -> Router {
    let static_service = ServeDir::new(&state.static_dir);

    let chunk_routes = Router::new()
        .route("/api/upload/{upload_id}/chunk/{index}", put(upload_chunk))
        .route("/api/upload/{upload_id}/thumb", post(upload_thumb))
        .layer(DefaultBodyLimit::max(24 * 1024 * 1024));

    let direct_upload_route = Router::new()
        .route("/api/upload/direct", post(upload_direct_multipart))
        .layer(DefaultBodyLimit::max(96 * 1024 * 1024));

    Router::new()
        .route("/", get(serve_index))
        .route("/api/health", get(health))
        .route("/api/config", get(get_config))
        .route("/api/auth/unlock", post(unlock_pin))
        .route("/api/auth/verify", get(verify_auth))
        .route("/api/media", get(list_media))
        .route("/api/media/{id}", get(get_media))
        .route("/api/media/{id}", patch(rename_media))
        .route("/api/media/{id}", delete(delete_media))
        .route("/api/files/{id}", get(stream_media_file))
        .route("/api/thumbs/{id}", get(serve_thumb))
        .route("/api/upload/init", post(upload_init))
        .route("/api/upload/{upload_id}/complete", post(upload_complete))
        .merge(chunk_routes)
        .merge(direct_upload_route)
        .nest_service("/static", static_service)
        .with_state(state)
        .layer(CorsLayer::permissive())
        .layer(TraceLayer::new_for_http())
}

async fn require_auth(state: &AppState, headers: &HeaderMap) -> Result<(), ApiError> {
    let token = extract_bearer_token(headers)
        .ok_or_else(|| ApiError::Unauthorized("Cần mở khóa mã PIN để thực hiện thao tác này.".into()))?;
    if !state.auth.is_valid_token(token).await {
        return Err(ApiError::Unauthorized(
            "Phiên xác thực đã hết hạn hoặc không hợp lệ. Vui lòng nhập lại mã PIN.".into(),
        ));
    }
    Ok(())
}

async fn serve_index(State(state): State<AppState>) -> Result<Response, ApiError> {
    let index_path = state.static_dir.join("index.html");
    let html = tokio::fs::read_to_string(&index_path)
        .await
        .map_err(|e| ApiError::Internal(format!("Không tải được index.html: {e}")))?;
    Ok((
        [(header::CACHE_CONTROL, "no-cache")],
        Html(html),
    )
        .into_response())
}

async fn health() -> impl IntoResponse {
    Json(serde_json::json!({
        "status": "ok",
        "service": "lumen_vault_3d"
    }))
}

async fn get_config(State(state): State<AppState>) -> impl IntoResponse {
    let (total_items, image_count, video_count, total_bytes) = state.storage.stats().await;
    Json(AppConfigPublic {
        pin_required: true,
        using_default_pin: state.auth.using_default_pin(),
        ffmpeg_available: state.transcoder.is_available(),
        chunk_size_bytes: state.storage.chunk_size_bytes(),
        max_upload_bytes: state.storage.max_upload_bytes(),
        total_items,
        image_count,
        video_count,
        total_bytes,
    })
}

async fn unlock_pin(
    State(state): State<AppState>,
    Json(payload): Json<UnlockRequest>,
) -> Result<Json<UnlockResponse>, ApiError> {
    if let Some(token) = state.auth.unlock(&payload.pin).await {
        return Ok(Json(UnlockResponse {
            token,
            unlocked: true,
        }));
    }
    tokio::time::sleep(Duration::from_millis(160)).await;
    Err(ApiError::Unauthorized("Mã PIN không đúng.".into()))
}

async fn verify_auth(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, ApiError> {
    require_auth(&state, &headers).await?;
    Ok(Json(serde_json::json!({ "unlocked": true })))
}

async fn list_media(
    State(state): State<AppState>,
    Query(query): Query<MediaListQuery>,
) -> impl IntoResponse {
    let res = state
        .storage
        .list_media(
            query.kind.as_deref(),
            query.q.as_deref(),
            query.sort.as_deref(),
        )
        .await;
    Json(res)
}

async fn get_media(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let item = state.storage.get_media(&id).await?;
    Ok(Json(item))
}

async fn upload_init(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<UploadInitRequest>,
) -> Result<impl IntoResponse, ApiError> {
    require_auth(&state, &headers).await?;
    let session = state.storage.init_upload(req).await?;
    Ok((
        StatusCode::CREATED,
        Json(UploadInitResponse {
            upload_id: session.upload_id,
            chunk_size_bytes: state.storage.chunk_size_bytes(),
            total_chunks: session.total_chunks,
        }),
    ))
}

async fn upload_chunk(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((upload_id, index)): Path<(String, u32)>,
    body: Bytes,
) -> Result<impl IntoResponse, ApiError> {
    require_auth(&state, &headers).await?;
    state.storage.write_chunk(&upload_id, index, &body).await?;
    Ok(Json(serde_json::json!({ "ok": true, "index": index })))
}

async fn upload_thumb(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(upload_id): Path<String>,
    body: Bytes,
) -> Result<impl IntoResponse, ApiError> {
    require_auth(&state, &headers).await?;
    state.storage.save_session_thumb(&upload_id, &body).await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn upload_complete(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(upload_id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    require_auth(&state, &headers).await?;
    let item = state.storage.complete_upload(&upload_id).await?;
    if item.media_type == MediaKind::Video {
        state
            .transcoder
            .enqueue(Arc::clone(&state.storage), item.id.clone());
    }
    Ok((StatusCode::CREATED, Json(item)))
}

async fn upload_direct_multipart(
    State(state): State<AppState>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Result<impl IntoResponse, ApiError> {
    require_auth(&state, &headers).await?;
    let mut title_hint: Option<String> = None;
    let mut file_payload: Option<(String, Option<String>, Vec<u8>)> = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| ApiError::BadRequest(format!("Lỗi đọc dữ liệu multipart: {e}")))?
    {
        let field_name = field.name().unwrap_or("").to_string();
        if field_name == "title" {
            let txt = field
                .text()
                .await
                .map_err(|e| ApiError::BadRequest(format!("Lỗi đọc tiêu đề: {e}")))?;
            title_hint = Some(txt);
        } else if field_name == "file" {
            let filename = field
                .file_name()
                .map(ToString::to_string)
                .unwrap_or_else(|| "upload.bin".to_string());
            let content_type = field.content_type().map(ToString::to_string);
            let bytes = field
                .bytes()
                .await
                .map_err(|e| ApiError::BadRequest(format!("Lỗi đọc nội dung file: {e}")))?;
            file_payload = Some((filename, content_type, bytes.to_vec()));
        }
    }

    let (filename, content_type, bytes) =
        file_payload.ok_or_else(|| ApiError::BadRequest("Thiếu trường `file`.".into()))?;
    let item = state
        .storage
        .store_direct_file(&filename, content_type.as_deref(), title_hint.as_deref(), &bytes)
        .await?;
    if item.media_type == MediaKind::Video {
        state
            .transcoder
            .enqueue(Arc::clone(&state.storage), item.id.clone());
    }
    Ok((StatusCode::CREATED, Json(item)))
}

async fn rename_media(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<RenameRequest>,
) -> Result<impl IntoResponse, ApiError> {
    require_auth(&state, &headers).await?;
    let item = state.storage.rename_media(&id, &req.title).await?;
    Ok(Json(item))
}

async fn delete_media(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    require_auth(&state, &headers).await?;
    state.storage.delete_media(&id).await?;
    Ok(Json(serde_json::json!({ "deleted": true, "id": id })))
}

async fn serve_thumb(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let (mime_type, path) = state.storage.resolve_thumb_path(&id).await?;
    let file = File::open(&path)
        .await
        .map_err(|e| ApiError::Internal(format!("Không mở được thumbnail: {e}")))?;
    let meta = file
        .metadata()
        .await
        .map_err(|e| ApiError::Internal(format!("Lỗi đọc metadata thumbnail: {e}")))?;

    let stream = ReaderStream::with_capacity(file, STREAM_BUFFER_BYTES);
    let mut res = Response::new(Body::from_stream(stream));
    *res.status_mut() = StatusCode::OK;
    insert_media_headers(res.headers_mut(), &mime_type, meta.len(), "public, max-age=86400");
    Ok(res)
}

async fn stream_media_file(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(query): Query<StreamFileQuery>,
) -> Result<Response, ApiError> {
    let (mime_type, path) = state
        .storage
        .resolve_media_path_for_quality(&id, query.quality.as_deref())
        .await?;
    let mut file = File::open(&path)
        .await
        .map_err(|e| ApiError::Internal(format!("Không mở được file media: {e}")))?;
    let total_len = file
        .metadata()
        .await
        .map_err(|e| ApiError::Internal(format!("Lỗi đọc kích thước file: {e}")))?
        .len();

    if let Some(range_val) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        if total_len == 0 {
            return Err(ApiError::RangeNotSatisfiable(0));
        }
        let (start, end) =
            parse_byte_range(range_val, total_len).ok_or(ApiError::RangeNotSatisfiable(total_len))?;
        let chunk_len = end - start + 1;
        file.seek(SeekFrom::Start(start))
            .await
            .map_err(|e| ApiError::Internal(format!("Lỗi tua vị trí file: {e}")))?;

        let stream = ReaderStream::with_capacity(file.take(chunk_len), STREAM_BUFFER_BYTES);
        let mut res = Response::new(Body::from_stream(stream));
        *res.status_mut() = StatusCode::PARTIAL_CONTENT;
        insert_media_headers(
            res.headers_mut(),
            &mime_type,
            chunk_len,
            "public, max-age=3600",
        );
        if let Ok(cr) = HeaderValue::from_str(&format!("bytes {start}-{end}/{total_len}")) {
            res.headers_mut().insert(header::CONTENT_RANGE, cr);
        }
        return Ok(res);
    }

    let stream = ReaderStream::with_capacity(file, STREAM_BUFFER_BYTES);
    let mut res = Response::new(Body::from_stream(stream));
    *res.status_mut() = StatusCode::OK;
    insert_media_headers(
        res.headers_mut(),
        &mime_type,
        total_len,
        "public, max-age=3600",
    );
    Ok(res)
}

fn insert_media_headers(headers: &mut HeaderMap, mime: &str, content_length: u64, cache: &str) {
    if let Ok(v) = HeaderValue::from_str(mime) {
        headers.insert(header::CONTENT_TYPE, v);
    }
    if let Ok(v) = HeaderValue::from_str(&content_length.to_string()) {
        headers.insert(header::CONTENT_LENGTH, v);
    }
    if let Ok(v) = HeaderValue::from_str(cache) {
        headers.insert(header::CACHE_CONTROL, v);
    }
    headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
}

/// Parses HTTP `Range: bytes=start-end` header into inclusive byte bounds.
pub fn parse_byte_range(header_val: &str, total_len: u64) -> Option<(u64, u64)> {
    let spec = header_val.trim().strip_prefix("bytes=")?;
    // Handle single byte range; multi-range falls back cleanly to first segment if valid.
    let first = spec.split(',').next()?.trim();
    let (start_s, end_s) = first.split_once('-')?;

    if start_s.is_empty() {
        let suffix: u64 = end_s.trim().parse().ok()?;
        if suffix == 0 || total_len == 0 {
            return None;
        }
        let start = total_len.saturating_sub(suffix);
        return Some((start, total_len - 1));
    }

    let start: u64 = start_s.trim().parse().ok()?;
    if start >= total_len {
        return None;
    }

    let end = if end_s.trim().is_empty() {
        total_len - 1
    } else {
        let parsed: u64 = end_s.trim().parse().ok()?;
        parsed.min(total_len - 1)
    };

    if start > end {
        return None;
    }
    Some((start, end))
}

