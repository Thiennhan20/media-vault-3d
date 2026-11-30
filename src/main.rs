mod auth;
mod handlers;
mod models;
mod storage;
mod transcode;

#[cfg(test)]
mod tests;

use crate::auth::{load_dotenv_file, AuthManager};
use crate::handlers::{build_router, AppState};
use crate::storage::VaultStorage;
use crate::transcode::VideoTranscoder;
use std::path::PathBuf;
use std::sync::Arc;
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};

const DEFAULT_CHUNK_SIZE_BYTES: u64 = 8 * 1024 * 1024; // 8 MiB: safely below Cloudflare's 100 MB request cap

#[tokio::main]
async fn main() {
    load_dotenv_file(std::path::Path::new(".env"));

    tracing_subscriber::registry()
        .with(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "lumen_vault_3d=info,tower_http=warn".into()),
        )
        .with(tracing_subscriber::fmt::layer())
        .init();

    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(3080);

    let data_dir = PathBuf::from(std::env::var("VAULT_DATA_DIR").unwrap_or_else(|_| "data".into()));
    let static_dir = PathBuf::from(std::env::var("VAULT_STATIC_DIR").unwrap_or_else(|_| "static".into()));

    let max_upload_mb: u64 = std::env::var("MAX_UPLOAD_MB")
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|&mb| mb > 0)
        .unwrap_or(2048);
    let max_upload_bytes = max_upload_mb.saturating_mul(1024 * 1024);

    let storage = Arc::new(
        VaultStorage::init(data_dir.clone(), DEFAULT_CHUNK_SIZE_BYTES, max_upload_bytes)
            .await
            .expect("Không thể khởi tạo thư mục lưu trữ"),
    );

    let auth = Arc::new(AuthManager::with_session_file(
        std::env::var("VAULT_PIN").ok(),
        Some(data_dir.join("sessions.json")),
    ));
    if auth.using_default_pin() {
        tracing::warn!("VAULT_PIN chưa được đặt; đang dùng mã PIN mặc định '1234'. Hãy đổi trong .env trước khi public!");
    }

    let transcoder = Arc::new(VideoTranscoder::detect());
    if !transcoder.is_available() {
        tracing::warn!("ffmpeg chưa cài đặt; video sẽ chỉ phát bản gốc.");
    }

    let state = AppState {
        storage,
        auth,
        transcoder,
        static_dir: static_dir.clone(),
    };

    let app = build_router(state);
    let bind_addr = format!("0.0.0.0:{port}");
    let listener = tokio::net::TcpListener::bind(&bind_addr)
        .await
        .unwrap_or_else(|e| panic!("Không thể mở cổng {bind_addr}: {e}"));

    tracing::info!(
        "LumenVault 3D đang lắng nghe tại http://{} (data={}, static={}, max_upload={}MB)",
        bind_addr,
        data_dir.display(),
        static_dir.display(),
        max_upload_mb
    );

    axum::serve(listener, app)
        .await
        .expect("Lỗi khi chạy HTTP server");
}

