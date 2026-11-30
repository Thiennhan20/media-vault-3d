use crate::models::{
    MediaItem, MediaKind, MediaListResponse, UploadInitRequest, UploadSession, VaultCatalog,
    VideoVariant,
};
use chrono::Utc;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tokio::fs;
use tokio::io::{AsyncReadExt, AsyncWriteExt, BufWriter};
use tokio::sync::RwLock;
use uuid::Uuid;

#[derive(Debug)]
pub enum StorageError {
    BadRequest(String),
    NotFound(String),
    Conflict(String),
    Internal(String),
}

/// Manages disk files (`uploads/`, `thumbs/`, `variants/`, `chunks/`) and atomic `vault.json` catalog persistence.
pub struct VaultStorage {
    root_dir: PathBuf,
    uploads_dir: PathBuf,
    thumbs_dir: PathBuf,
    variants_dir: PathBuf,
    chunks_dir: PathBuf,
    catalog_path: PathBuf,
    catalog: RwLock<VaultCatalog>,
    sessions: RwLock<HashMap<String, UploadSession>>,
    chunk_size_bytes: u64,
    max_upload_bytes: u64,
}

impl VaultStorage {
    pub async fn init(
        root_dir: PathBuf,
        chunk_size_bytes: u64,
        max_upload_bytes: u64,
    ) -> Result<Self, StorageError> {
        let uploads_dir = root_dir.join("uploads");
        let thumbs_dir = root_dir.join("thumbs");
        let variants_dir = root_dir.join("variants");
        let chunks_dir = root_dir.join("chunks");
        let catalog_path = root_dir.join("vault.json");

        for dir in [&root_dir, &uploads_dir, &thumbs_dir, &variants_dir, &chunks_dir] {
            fs::create_dir_all(dir)
                .await
                .map_err(|e| StorageError::Internal(format!("Không thể tạo thư mục dữ liệu: {e}")))?;
        }

        let catalog = if fs::try_exists(&catalog_path).await.unwrap_or(false) {
            let raw = fs::read_to_string(&catalog_path)
                .await
                .map_err(|e| StorageError::Internal(format!("Không đọc được vault.json: {e}")))?;
            serde_json::from_str::<VaultCatalog>(&raw)
                .map_err(|e| StorageError::Internal(format!("vault.json bị lỗi định dạng: {e}")))?
        } else {
            VaultCatalog::default()
        };

        Ok(Self {
            root_dir,
            uploads_dir,
            thumbs_dir,
            variants_dir,
            chunks_dir,
            catalog_path,
            catalog: RwLock::new(catalog),
            sessions: RwLock::new(HashMap::new()),
            chunk_size_bytes,
            max_upload_bytes,
        })
    }

    pub fn thumbs_dir(&self) -> &Path {
        &self.thumbs_dir
    }

    pub fn variants_dir(&self) -> &Path {
        &self.variants_dir
    }

    pub fn chunk_size_bytes(&self) -> u64 {
        self.chunk_size_bytes
    }

    pub fn max_upload_bytes(&self) -> u64 {
        self.max_upload_bytes
    }

    pub async fn stats(&self) -> (usize, usize, usize, u64) {
        let guard = self.catalog.read().await;
        compute_stats(&guard.items)
    }

    pub async fn list_media(
        &self,
        kind_filter: Option<&str>,
        query: Option<&str>,
        sort: Option<&str>,
    ) -> MediaListResponse {
        let guard = self.catalog.read().await;
        let (total_items, image_count, video_count, total_bytes) = compute_stats(&guard.items);
        let q_lower = query
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty());

        let mut filtered: Vec<MediaItem> = guard
            .items
            .iter()
            .filter(|item| {
                let matches_kind = match kind_filter.unwrap_or("all") {
                    "image" => item.media_type == MediaKind::Image,
                    "video" => item.media_type == MediaKind::Video,
                    _ => true,
                };
                if !matches_kind {
                    return false;
                }
                if let Some(ref needle) = q_lower {
                    item.title.to_lowercase().contains(needle)
                        || item.original_name.to_lowercase().contains(needle)
                } else {
                    true
                }
            })
            .cloned()
            .collect();

        match sort.unwrap_or("newest") {
            "name" => filtered.sort_by(|a, b| a.title.to_lowercase().cmp(&b.title.to_lowercase())),
            "size" => filtered.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes)),
            _ => {}
        }

        MediaListResponse {
            items: filtered,
            total_items,
            image_count,
            video_count,
            total_bytes,
        }
    }

    pub async fn get_media(&self, id: &str) -> Result<MediaItem, StorageError> {
        let guard = self.catalog.read().await;
        guard
            .items
            .iter()
            .find(|item| item.id == id)
            .cloned()
            .ok_or_else(|| StorageError::NotFound("Không tìm thấy tệp media.".into()))
    }

    pub async fn resolve_media_path(&self, id: &str) -> Result<(MediaItem, PathBuf), StorageError> {
        let item = self.get_media(id).await?;
        let path = safe_child_path(&self.uploads_dir, &item.storage_name)?;
        if !fs::try_exists(&path).await.unwrap_or(false) {
            return Err(StorageError::NotFound("Tệp gốc không tồn tại trên đĩa.".into()));
        }
        Ok((item, path))
    }

    pub async fn resolve_media_path_for_quality(
        &self,
        id: &str,
        quality: Option<&str>,
    ) -> Result<(String, PathBuf), StorageError> {
        let item = self.get_media(id).await?;
        if let Some(q) = quality.map(str::trim).filter(|q| !q.is_empty() && *q != "original") {
            if let Some(variant) = item.variants.iter().find(|v| v.quality == q) {
                let item_dir = safe_child_path(&self.variants_dir, id)?;
                let variant_path = safe_child_path(&item_dir, &variant.file_name)?;
                if fs::try_exists(&variant_path).await.unwrap_or(false) {
                    return Ok(("video/mp4".to_string(), variant_path));
                }
            }
        }
        let path = safe_child_path(&self.uploads_dir, &item.storage_name)?;
        if !fs::try_exists(&path).await.unwrap_or(false) {
            return Err(StorageError::NotFound("Tệp gốc không tồn tại trên đĩa.".into()));
        }
        Ok((item.mime_type, path))
    }

    pub async fn resolve_thumb_path(&self, id: &str) -> Result<(String, PathBuf), StorageError> {
        let item = self.get_media(id).await?;
        if let Some(ref thumb) = item.thumb_name {
            let path = safe_child_path(&self.thumbs_dir, thumb)?;
            if fs::try_exists(&path).await.unwrap_or(false) {
                return Ok(("image/jpeg".to_string(), path));
            }
        }
        if item.media_type == MediaKind::Image {
            let path = safe_child_path(&self.uploads_dir, &item.storage_name)?;
            if fs::try_exists(&path).await.unwrap_or(false) {
                return Ok((item.mime_type, path));
            }
        }
        Err(StorageError::NotFound("Chưa có ảnh thu nhỏ cho tệp này.".into()))
    }

    pub async fn init_upload(&self, req: UploadInitRequest) -> Result<UploadSession, StorageError> {
        if req.total_size == 0 || req.total_size > self.max_upload_bytes {
            return Err(StorageError::BadRequest(format!(
                "Dung lượng file không hợp lệ (tối đa {} MB).",
                self.max_upload_bytes / (1024 * 1024)
            )));
        }
        let max_chunks = ((self.max_upload_bytes / self.chunk_size_bytes) + 2) as u32;
        if req.total_chunks == 0 || req.total_chunks > max_chunks {
            return Err(StorageError::BadRequest("Số lượng chunk upload không hợp lệ.".into()));
        }

        let (media_type, ext, canonical_mime) =
            classify_media_type(&req.filename, req.mime_type.as_deref())?;

        let upload_id = Uuid::new_v4().simple().to_string();
        let media_id = Uuid::new_v4().simple().to_string();
        let session_dir = safe_child_path(&self.chunks_dir, &upload_id)?;
        fs::create_dir_all(&session_dir)
            .await
            .map_err(|e| StorageError::Internal(format!("Không tạo được thư mục tạm: {e}")))?;

        let clean_orig = sanitize_display_filename(&req.filename);
        let title = normalize_title(req.title.as_deref(), &clean_orig);

        let session = UploadSession {
            upload_id: upload_id.clone(),
            media_id,
            title,
            original_name: clean_orig,
            media_type,
            mime_type: canonical_mime,
            extension: ext,
            total_size: req.total_size,
            total_chunks: req.total_chunks,
            received_chunks: vec![false; req.total_chunks as usize],
            thumb_name: None,
            width: req.width,
            height: req.height,
            duration_sec: req.duration_sec,
        };

        self.sessions.write().await.insert(upload_id, session.clone());
        Ok(session)
    }

    pub async fn write_chunk(
        &self,
        upload_id: &str,
        chunk_index: u32,
        bytes: &[u8],
    ) -> Result<(), StorageError> {
        if bytes.is_empty() {
            return Err(StorageError::BadRequest("Chunk dữ liệu trống.".into()));
        }
        {
            let guard = self.sessions.read().await;
            let session = guard
                .get(upload_id)
                .ok_or_else(|| StorageError::NotFound("Phiên upload không tồn tại hoặc đã hết hạn.".into()))?;
            if chunk_index >= session.total_chunks {
                return Err(StorageError::BadRequest("Chỉ số chunk vượt quá giới hạn.".into()));
            }
        }

        let session_dir = safe_child_path(&self.chunks_dir, upload_id)?;
        let part_path = session_dir.join(format!("part_{chunk_index:06}"));
        fs::write(&part_path, bytes)
            .await
            .map_err(|e| StorageError::Internal(format!("Không ghi được chunk: {e}")))?;

        let mut guard = self.sessions.write().await;
        if let Some(session) = guard.get_mut(upload_id) {
            if let Some(slot) = session.received_chunks.get_mut(chunk_index as usize) {
                *slot = true;
            }
        }
        Ok(())
    }

    pub async fn save_session_thumb(
        &self,
        upload_id: &str,
        bytes: &[u8],
    ) -> Result<(), StorageError> {
        if bytes.is_empty() || bytes.len() > 5 * 1024 * 1024 {
            return Err(StorageError::BadRequest("Ảnh thu nhỏ không hợp lệ (tối đa 5 MB).".into()));
        }
        let thumb_name = {
            let guard = self.sessions.read().await;
            let session = guard
                .get(upload_id)
                .ok_or_else(|| StorageError::NotFound("Phiên upload không tồn tại.".into()))?;
            format!("{}_thumb.jpg", session.media_id)
        };

        let thumb_path = safe_child_path(&self.thumbs_dir, &thumb_name)?;
        fs::write(&thumb_path, bytes)
            .await
            .map_err(|e| StorageError::Internal(format!("Không lưu được thumbnail: {e}")))?;

        let mut guard = self.sessions.write().await;
        if let Some(session) = guard.get_mut(upload_id) {
            session.thumb_name = Some(thumb_name);
        }
        Ok(())
    }

    pub async fn complete_upload(&self, upload_id: &str) -> Result<MediaItem, StorageError> {
        let session = {
            let guard = self.sessions.read().await;
            guard
                .get(upload_id)
                .cloned()
                .ok_or_else(|| StorageError::NotFound("Phiên upload không tồn tại.".into()))?
        };

        if let Some((missing_idx, _)) = session
            .received_chunks
            .iter()
            .enumerate()
            .find(|(_, ok)| !**ok)
        {
            return Err(StorageError::Conflict(format!(
                "Chưa nhận đủ dữ liệu (thiếu chunk #{missing_idx})."
            )));
        }

        let session_dir = safe_child_path(&self.chunks_dir, upload_id)?;
        let storage_name = format!("{}.{}", session.media_id, session.extension);
        let final_path = safe_child_path(&self.uploads_dir, &storage_name)?;

        let out_file = fs::File::create(&final_path)
            .await
            .map_err(|e| StorageError::Internal(format!("Không tạo được tệp đích: {e}")))?;
        let mut writer = BufWriter::with_capacity(256 * 1024, out_file);
        let mut assembled_size: u64 = 0;

        for idx in 0..session.total_chunks {
            let part_path = session_dir.join(format!("part_{idx:06}"));
            let mut part_file = fs::File::open(&part_path)
                .await
                .map_err(|e| StorageError::Internal(format!("Không đọc được chunk #{idx}: {e}")))?;
            let mut buf = vec![0u8; 64 * 1024];
            loop {
                let n = part_file
                    .read(&mut buf)
                    .await
                    .map_err(|e| StorageError::Internal(format!("Lỗi ghép chunk #{idx}: {e}")))?;
                if n == 0 {
                    break;
                }
                writer
                    .write_all(&buf[..n])
                    .await
                    .map_err(|e| StorageError::Internal(format!("Lỗi ghi file đích: {e}")))?;
                assembled_size += n as u64;
            }
        }
        writer
            .flush()
            .await
            .map_err(|e| StorageError::Internal(format!("Lỗi hoàn tất ghi file: {e}")))?;
        drop(writer);

        if assembled_size != session.total_size {
            let _ = fs::remove_file(&final_path).await;
            return Err(StorageError::BadRequest(format!(
                "Kích thước ghép ({assembled_size}) không khớp tổng dung lượng khai báo ({}).",
                session.total_size
            )));
        }

        let _ = fs::remove_dir_all(&session_dir).await;
        self.sessions.write().await.remove(upload_id);

        let transcode_status = if session.media_type == MediaKind::Video {
            Some("pending".to_string())
        } else {
            None
        };

        let item = MediaItem {
            id: session.media_id,
            title: session.title,
            original_name: session.original_name,
            media_type: session.media_type,
            mime_type: session.mime_type,
            size_bytes: assembled_size,
            storage_name,
            thumb_name: session.thumb_name,
            width: session.width,
            height: session.height,
            duration_sec: session.duration_sec,
            variants: Vec::new(),
            transcode_status,
            created_at: Utc::now().to_rfc3339(),
        };

        self.insert_media_item(item.clone()).await?;
        Ok(item)
    }

    pub async fn store_direct_file(
        &self,
        filename: &str,
        mime_hint: Option<&str>,
        title_hint: Option<&str>,
        bytes: &[u8],
    ) -> Result<MediaItem, StorageError> {
        if bytes.is_empty() || (bytes.len() as u64) > self.max_upload_bytes {
            return Err(StorageError::BadRequest("Dung lượng file không hợp lệ.".into()));
        }
        let (media_type, ext, canonical_mime) = classify_media_type(filename, mime_hint)?;
        let media_id = Uuid::new_v4().simple().to_string();
        let storage_name = format!("{media_id}.{ext}");
        let final_path = safe_child_path(&self.uploads_dir, &storage_name)?;

        fs::write(&final_path, bytes)
            .await
            .map_err(|e| StorageError::Internal(format!("Không ghi được file lên đĩa: {e}")))?;

        let clean_orig = sanitize_display_filename(filename);
        let transcode_status = if media_type == MediaKind::Video {
            Some("pending".to_string())
        } else {
            None
        };
        let item = MediaItem {
            id: media_id,
            title: normalize_title(title_hint, &clean_orig),
            original_name: clean_orig,
            media_type,
            mime_type: canonical_mime,
            size_bytes: bytes.len() as u64,
            storage_name,
            thumb_name: None,
            width: None,
            height: None,
            duration_sec: None,
            variants: Vec::new(),
            transcode_status,
            created_at: Utc::now().to_rfc3339(),
        };

        self.insert_media_item(item.clone()).await?;
        Ok(item)
    }

    pub async fn update_video_metadata(
        &self,
        id: &str,
        width: Option<u32>,
        height: Option<u32>,
        duration_sec: Option<f64>,
        thumb_name: Option<String>,
        transcode_status: Option<String>,
    ) -> Result<(), StorageError> {
        {
            let mut guard = self.catalog.write().await;
            let Some(item) = guard.items.iter_mut().find(|item| item.id == id) else {
                return Err(StorageError::NotFound("Không tìm thấy tệp media.".into()));
            };
            if let Some(w) = width {
                item.width = Some(w);
            }
            if let Some(h) = height {
                item.height = Some(h);
            }
            if let Some(d) = duration_sec {
                item.duration_sec = Some(d);
            }
            if let Some(t) = thumb_name {
                item.thumb_name = Some(t);
            }
            if let Some(s) = transcode_status {
                item.transcode_status = Some(s);
            }
        }
        self.persist_catalog().await
    }

    pub async fn upsert_variant(&self, id: &str, variant: VideoVariant) -> Result<(), StorageError> {
        {
            let mut guard = self.catalog.write().await;
            let Some(item) = guard.items.iter_mut().find(|item| item.id == id) else {
                return Err(StorageError::NotFound("Không tìm thấy tệp media.".into()));
            };
            if let Some(existing) = item.variants.iter_mut().find(|v| v.quality == variant.quality) {
                *existing = variant;
            } else {
                item.variants.push(variant);
            }
            // Keep variants sorted highest quality first (1080p -> 720p -> 480p -> 360p)
            item.variants.sort_by(|a, b| b.height.cmp(&a.height));
        }
        self.persist_catalog().await
    }

    pub async fn rename_media(&self, id: &str, new_title: &str) -> Result<MediaItem, StorageError> {
        let trimmed = new_title.trim();
        if trimmed.is_empty() || trimmed.chars().count() > 140 {
            return Err(StorageError::BadRequest(
                "Tiêu đề phải dài từ 1 đến 140 ký tự.".into(),
            ));
        }

        let updated = {
            let mut guard = self.catalog.write().await;
            let Some(item) = guard.items.iter_mut().find(|item| item.id == id) else {
                return Err(StorageError::NotFound("Không tìm thấy tệp media.".into()));
            };
            item.title = trimmed.to_string();
            item.clone()
        };
        self.persist_catalog().await?;
        Ok(updated)
    }

    pub async fn delete_media(&self, id: &str) -> Result<(), StorageError> {
        let removed = {
            let mut guard = self.catalog.write().await;
            let Some(pos) = guard.items.iter().position(|item| item.id == id) else {
                return Err(StorageError::NotFound("Không tìm thấy tệp media.".into()));
            };
            guard.items.remove(pos)
        };
        self.persist_catalog().await?;

        if let Ok(media_path) = safe_child_path(&self.uploads_dir, &removed.storage_name) {
            let _ = fs::remove_file(media_path).await;
        }
        if let Some(ref thumb) = removed.thumb_name {
            if let Ok(thumb_path) = safe_child_path(&self.thumbs_dir, thumb) {
                let _ = fs::remove_file(thumb_path).await;
            }
        }
        if let Ok(var_dir) = safe_child_path(&self.variants_dir, &removed.id) {
            let _ = fs::remove_dir_all(var_dir).await;
        }
        Ok(())
    }

    async fn insert_media_item(&self, item: MediaItem) -> Result<(), StorageError> {
        {
            let mut guard = self.catalog.write().await;
            guard.items.insert(0, item);
        }
        self.persist_catalog().await
    }

    async fn persist_catalog(&self) -> Result<(), StorageError> {
        let serialized = {
            let guard = self.catalog.read().await;
            serde_json::to_string_pretty(&*guard)
                .map_err(|e| StorageError::Internal(format!("Lỗi serialize metadata: {e}")))?
        };
        let tmp_path = self.root_dir.join("vault.json.tmp");
        fs::write(&tmp_path, serialized.as_bytes())
            .await
            .map_err(|e| StorageError::Internal(format!("Không ghi được vault.json.tmp: {e}")))?;
        fs::rename(&tmp_path, &self.catalog_path)
            .await
            .map_err(|e| StorageError::Internal(format!("Không cập nhật được vault.json: {e}")))?;
        Ok(())
    }
}

fn compute_stats(items: &[MediaItem]) -> (usize, usize, usize, u64) {
    let mut images = 0usize;
    let mut videos = 0usize;
    let mut total_bytes = 0u64;
    for item in items {
        match item.media_type {
            MediaKind::Image => images += 1,
            MediaKind::Video => videos += 1,
        }
        total_bytes = total_bytes.saturating_add(item.size_bytes);
    }
    (items.len(), images, videos, total_bytes)
}

fn safe_child_path(base: &Path, name: &str) -> Result<PathBuf, StorageError> {
    if name.is_empty()
        || name.contains("..")
        || name.contains('/')
        || name.contains('\\')
        || name.contains('\0')
    {
        return Err(StorageError::BadRequest("Tên tệp không hợp lệ.".into()));
    }
    Ok(base.join(name))
}

fn sanitize_display_filename(raw: &str) -> String {
    let base = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(raw)
        .trim();
    if base.is_empty() {
        "untitled".to_string()
    } else {
        base.chars().take(160).collect()
    }
}

fn normalize_title(title_hint: Option<&str>, fallback_filename: &str) -> String {
    let candidate = title_hint.unwrap_or("").trim();
    if !candidate.is_empty() {
        return candidate.chars().take(140).collect();
    }
    let stem = Path::new(fallback_filename)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(fallback_filename)
        .trim();
    if stem.is_empty() {
        "Media không tên".to_string()
    } else {
        stem.chars().take(140).collect()
    }
}

/// Restricts uploads strictly to safe raster images and browser-playable videos.
pub fn classify_media_type(
    filename: &str,
    mime_hint: Option<&str>,
) -> Result<(MediaKind, String, String), StorageError> {
    let ext = Path::new(filename)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    match ext.as_str() {
        "jpg" | "jpeg" => Ok((MediaKind::Image, "jpg".into(), "image/jpeg".into())),
        "png" => Ok((MediaKind::Image, "png".into(), "image/png".into())),
        "webp" => Ok((MediaKind::Image, "webp".into(), "image/webp".into())),
        "gif" => Ok((MediaKind::Image, "gif".into(), "image/gif".into())),
        "avif" => Ok((MediaKind::Image, "avif".into(), "image/avif".into())),
        "bmp" => Ok((MediaKind::Image, "bmp".into(), "image/bmp".into())),
        "mp4" => Ok((MediaKind::Video, "mp4".into(), "video/mp4".into())),
        "m4v" => Ok((MediaKind::Video, "m4v".into(), "video/mp4".into())),
        "webm" => Ok((MediaKind::Video, "webm".into(), "video/webm".into())),
        "mov" => Ok((MediaKind::Video, "mov".into(), "video/quicktime".into())),
        "mkv" => Ok((MediaKind::Video, "mkv".into(), "video/x-matroska".into())),
        "ogv" => Ok((MediaKind::Video, "ogv".into(), "video/ogg".into())),
        "" => match mime_hint.unwrap_or("").trim().to_ascii_lowercase().as_str() {
            "image/jpeg" => Ok((MediaKind::Image, "jpg".into(), "image/jpeg".into())),
            "image/png" => Ok((MediaKind::Image, "png".into(), "image/png".into())),
            "image/webp" => Ok((MediaKind::Image, "webp".into(), "image/webp".into())),
            "video/mp4" => Ok((MediaKind::Video, "mp4".into(), "video/mp4".into())),
            "video/webm" => Ok((MediaKind::Video, "webm".into(), "video/webm".into())),
            _ => Err(StorageError::BadRequest(
                "Chỉ hỗ trợ tải lên ảnh (JPG, PNG, WEBP, GIF, AVIF) và video (MP4, WEBM, MOV, MKV).".into(),
            )),
        },
        _ => Err(StorageError::BadRequest(format!(
            "Định dạng .{ext} không được phép. Chỉ hỗ trợ ảnh (JPG, PNG, WEBP, GIF, AVIF) và video (MP4, WEBM, MOV, MKV)."
        ))),
    }
}

