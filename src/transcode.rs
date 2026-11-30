use crate::models::VideoVariant;
use crate::storage::VaultStorage;
use serde::Deserialize;
use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use tokio::fs;
use tokio::process::Command;
use tokio::sync::Semaphore;

struct QualityPreset {
    quality: &'static str,
    label: &'static str,
    target_short_side: u32,
    max_bitrate: &'static str,
    crf: &'static str,
}

// Ordered lowest-to-highest so fast smooth presets become selectable first.
const PRESETS: &[QualityPreset] = &[
    QualityPreset {
        quality: "360p",
        label: "360p Nhanh",
        target_short_side: 360,
        max_bitrate: "600k",
        crf: "25",
    },
    QualityPreset {
        quality: "480p",
        label: "480p Ổn định",
        target_short_side: 480,
        max_bitrate: "1100k",
        crf: "24",
    },
    QualityPreset {
        quality: "720p",
        label: "720p HD",
        target_short_side: 720,
        max_bitrate: "2400k",
        crf: "23",
    },
    QualityPreset {
        quality: "1080p",
        label: "1080p Full HD",
        target_short_side: 1080,
        max_bitrate: "4500k",
        crf: "23",
    },
];

/// Runs serialized background FFmpeg transcoding for smoother adaptive playback.
pub struct VideoTranscoder {
    ffmpeg_available: bool,
    permit: Arc<Semaphore>,
}

impl VideoTranscoder {
    pub fn detect() -> Self {
        let ffmpeg_ok = std::process::Command::new("ffmpeg")
            .arg("-version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);

        Self {
            ffmpeg_available: ffmpeg_ok,
            permit: Arc::new(Semaphore::new(1)),
        }
    }

    pub fn is_available(&self) -> bool {
        self.ffmpeg_available
    }

    pub fn enqueue(&self, storage: Arc<VaultStorage>, media_id: String) {
        if !self.ffmpeg_available {
            tokio::spawn(async move {
                let _ = storage
                    .update_video_metadata(&media_id, None, None, None, None, Some("unavailable".into()))
                    .await;
            });
            return;
        }

        let permit = Arc::clone(&self.permit);
        tokio::spawn(async move {
            let Ok(_guard) = permit.acquire_owned().await else {
                return;
            };
            process_video_job(&storage, &media_id).await;
        });
    }
}

async fn process_video_job(storage: &VaultStorage, media_id: &str) {
    let Ok((item, input_path)) = storage.resolve_media_path(media_id).await else {
        return;
    };

    let _ = storage
        .update_video_metadata(media_id, None, None, None, None, Some("processing".into()))
        .await;

    let probed = probe_video(&input_path).await;
    let src_w = probed.as_ref().and_then(|p| p.0).or(item.width);
    let src_h = probed.as_ref().and_then(|p| p.1).or(item.height);
    let duration = probed.as_ref().and_then(|p| p.2).or(item.duration_sec);

    let mut thumb_name = None;
    if item.thumb_name.is_none() {
        let generated_name = format!("{media_id}_thumb.jpg");
        let thumb_path = storage.thumbs_dir().join(&generated_name);
        if extract_thumbnail(&input_path, &thumb_path).await {
            thumb_name = Some(generated_name);
        }
    }

    let _ = storage
        .update_video_metadata(media_id, src_w, src_h, duration, thumb_name, None)
        .await;

    let variant_dir = storage.variants_dir().join(media_id);
    if fs::create_dir_all(&variant_dir).await.is_err() {
        let _ = storage
            .update_video_metadata(media_id, None, None, None, None, Some("failed".into()))
            .await;
        return;
    }

    let short_side = match (src_w, src_h) {
        (Some(w), Some(h)) if w > 0 && h > 0 => w.min(h),
        _ => 720,
    };

    let selected: Vec<&QualityPreset> = PRESETS
        .iter()
        .filter(|p| p.target_short_side <= short_side)
        .collect();

    // Always produce at least one faststart web-friendly stream if source < 360p.
    let mut generated_any = false;
    if selected.is_empty() {
        let target_h = short_side.max(240);
        if let Some(variant) = transcode_preset(
            &input_path,
            &variant_dir,
            "360p",
            "360p Tối ưu",
            target_h,
            "500k",
            "24",
        )
        .await
        {
            if storage.get_media(media_id).await.is_ok() {
                let _ = storage.upsert_variant(media_id, variant).await;
                generated_any = true;
            }
        }
    } else {
        for preset in selected {
            if storage.get_media(media_id).await.is_err() {
                let _ = fs::remove_dir_all(&variant_dir).await;
                return;
            }
            if let Some(variant) = transcode_preset(
                &input_path,
                &variant_dir,
                preset.quality,
                preset.label,
                preset.target_short_side,
                preset.max_bitrate,
                preset.crf,
            )
            .await
            {
                let _ = storage.upsert_variant(media_id, variant).await;
                generated_any = true;
            }
        }
    }

    let final_status = if generated_any { "ready" } else { "failed" };
    let _ = storage
        .update_video_metadata(media_id, None, None, None, None, Some(final_status.into()))
        .await;
}

async fn transcode_preset(
    input_path: &Path,
    variant_dir: &Path,
    quality: &str,
    label: &str,
    target_short: u32,
    max_bitrate: &str,
    crf: &str,
) -> Option<VideoVariant> {
    let file_name = format!("{quality}.mp4");
    let tmp_path = variant_dir.join(format!("{quality}.tmp.mp4"));
    let final_path = variant_dir.join(&file_name);

    let scale_filter = format!(
        "scale='if(gt(iw,ih),-2,min({target_short},iw))':'if(gt(iw,ih),min({target_short},ih),-2)'"
    );

    let status = Command::new("ffmpeg")
        .arg("-y")
        .arg("-i")
        .arg(input_path)
        .args([
            "-vf",
            &scale_filter,
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            crf,
            "-maxrate",
            max_bitrate,
            "-bufsize",
            "2400k",
            "-pix_fmt",
            "yuv420p",
            "-g",
            "48",
            "-c:a",
            "aac",
            "-b:a",
            "96k",
            "-ac",
            "2",
            "-movflags",
            "+faststart",
        ])
        .arg(&tmp_path)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .await
        .ok()?;

    if !status.success() {
        let _ = fs::remove_file(&tmp_path).await;
        return None;
    }

    if fs::rename(&tmp_path, &final_path).await.is_err() {
        let _ = fs::remove_file(&tmp_path).await;
        return None;
    }

    let meta = fs::metadata(&final_path).await.ok()?;
    let dims = probe_video(&final_path).await;
    Some(VideoVariant {
        quality: quality.to_string(),
        label: label.to_string(),
        width: dims.as_ref().and_then(|d| d.0).unwrap_or(target_short),
        height: dims.as_ref().and_then(|d| d.1).unwrap_or(target_short),
        size_bytes: meta.len(),
        file_name,
    })
}

async fn extract_thumbnail(input_path: &Path, thumb_path: &Path) -> bool {
    for seek in ["1", "0"] {
        let ok = Command::new("ffmpeg")
            .arg("-y")
            .args(["-ss", seek])
            .arg("-i")
            .arg(input_path)
            .args(["-vframes", "1", "-vf", "scale='min(720,iw)':-2", "-q:v", "4"])
            .arg(thumb_path)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .await
            .map(|s| s.success())
            .unwrap_or(false);
        if ok && fs::try_exists(thumb_path).await.unwrap_or(false) {
            return true;
        }
    }
    false
}

#[derive(Deserialize)]
struct FfprobeOutput {
    #[serde(default)]
    streams: Vec<FfprobeStream>,
    format: Option<FfprobeFormat>,
}

#[derive(Deserialize)]
struct FfprobeStream {
    width: Option<u32>,
    height: Option<u32>,
}

#[derive(Deserialize)]
struct FfprobeFormat {
    duration: Option<String>,
}

async fn probe_video(input_path: &Path) -> Option<(Option<u32>, Option<u32>, Option<f64>)> {
    let out = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height",
            "-show_entries",
            "format=duration",
            "-of",
            "json",
        ])
        .arg(input_path)
        .output()
        .await
        .ok()?;

    if !out.status.success() {
        return None;
    }

    let parsed: FfprobeOutput = serde_json::from_slice(&out.stdout).ok()?;
    let stream = parsed.streams.first();
    let w = stream.and_then(|s| s.width);
    let h = stream.and_then(|s| s.height);
    let dur = parsed
        .format
        .and_then(|f| f.duration)
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|d| d.is_finite() && *d > 0.0);
    Some((w, h, dur))
}
