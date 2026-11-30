use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaKind {
    Image,
    Video,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VideoVariant {
    pub quality: String,
    pub label: String,
    pub width: u32,
    pub height: u32,
    pub size_bytes: u64,
    pub file_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaItem {
    pub id: String,
    pub title: String,
    pub original_name: String,
    pub media_type: MediaKind,
    pub mime_type: String,
    pub size_bytes: u64,
    pub storage_name: String,
    pub thumb_name: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub duration_sec: Option<f64>,
    #[serde(default)]
    pub variants: Vec<VideoVariant>,
    #[serde(default)]
    pub transcode_status: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct VaultCatalog {
    pub items: Vec<MediaItem>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AppConfigPublic {
    pub pin_required: bool,
    pub using_default_pin: bool,
    pub ffmpeg_available: bool,
    pub chunk_size_bytes: u64,
    pub max_upload_bytes: u64,
    pub total_items: usize,
    pub image_count: usize,
    pub video_count: usize,
    pub total_bytes: u64,
}

#[derive(Debug, Deserialize)]
pub struct UnlockRequest {
    pub pin: String,
}

#[derive(Debug, Serialize)]
pub struct UnlockResponse {
    pub token: String,
    pub unlocked: bool,
}

#[derive(Debug, Deserialize)]
pub struct UploadInitRequest {
    pub filename: String,
    pub mime_type: Option<String>,
    pub total_size: u64,
    pub total_chunks: u32,
    pub title: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub duration_sec: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct UploadInitResponse {
    pub upload_id: String,
    pub chunk_size_bytes: u64,
    pub total_chunks: u32,
}

#[derive(Debug, Clone)]
pub struct UploadSession {
    pub upload_id: String,
    pub media_id: String,
    pub title: String,
    pub original_name: String,
    pub media_type: MediaKind,
    pub mime_type: String,
    pub extension: String,
    pub total_size: u64,
    pub total_chunks: u32,
    pub received_chunks: Vec<bool>,
    pub thumb_name: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub duration_sec: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub struct RenameRequest {
    pub title: String,
}

#[derive(Debug, Deserialize, Default)]
pub struct MediaListQuery {
    pub kind: Option<String>,
    pub q: Option<String>,
    pub sort: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct StreamFileQuery {
    pub quality: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct MediaListResponse {
    pub items: Vec<MediaItem>,
    pub total_items: usize,
    pub image_count: usize,
    pub video_count: usize,
    pub total_bytes: u64,
}
