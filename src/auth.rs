use axum::http::{header, HeaderMap};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use tokio::sync::RwLock;
use uuid::Uuid;

const MAX_PERSISTED_TOKENS: usize = 32;

#[derive(Debug, Default, Serialize, Deserialize)]
struct PersistedSessions {
    pin_digest: String,
    tokens: Vec<String>,
}

/// Manages PIN authentication and issued session bearer tokens with optional disk persistence.
pub struct AuthManager {
    pin: String,
    pin_digest: String,
    using_default_pin: bool,
    sessions_path: Option<PathBuf>,
    tokens: RwLock<VecDeque<String>>,
}

impl AuthManager {
    #[cfg(test)]
    pub fn new(configured_pin: Option<String>) -> Self {
        Self::with_session_file(configured_pin, None)
    }

    pub fn with_session_file(configured_pin: Option<String>, sessions_path: Option<PathBuf>) -> Self {
        let trimmed = configured_pin.unwrap_or_default().trim().to_string();
        let (pin, using_default_pin) = if trimmed.is_empty() {
            ("1234".to_string(), true)
        } else {
            (trimmed, false)
        };
        let pin_digest = compute_pin_digest(&pin);
        let restored = sessions_path
            .as_deref()
            .map(|p| load_persisted_tokens(p, &pin_digest))
            .unwrap_or_default();

        Self {
            pin,
            pin_digest,
            using_default_pin,
            sessions_path,
            tokens: RwLock::new(restored),
        }
    }

    pub fn using_default_pin(&self) -> bool {
        self.using_default_pin
    }

    /// Compares user PIN in constant time relative to length and issues a random bearer token.
    pub async fn unlock(&self, candidate: &str) -> Option<String> {
        if !constant_time_eq(self.pin.as_bytes(), candidate.trim().as_bytes()) {
            return None;
        }
        let token = format!("lv3d_{}", Uuid::new_v4().simple());
        let snapshot = {
            let mut guard = self.tokens.write().await;
            guard.push_back(token.clone());
            while guard.len() > MAX_PERSISTED_TOKENS {
                guard.pop_front();
            }
            guard.iter().cloned().collect::<Vec<_>>()
        };

        if let Some(ref path) = self.sessions_path {
            let _ = save_persisted_tokens(path, &self.pin_digest, &snapshot).await;
        }
        Some(token)
    }

    pub async fn is_valid_token(&self, token: &str) -> bool {
        let guard = self.tokens.read().await;
        guard.iter().any(|existing| existing == token)
    }
}

pub fn extract_bearer_token(headers: &HeaderMap) -> Option<&str> {
    let raw = headers.get(header::AUTHORIZATION)?.to_str().ok()?.trim();
    raw.strip_prefix("Bearer ")
        .or_else(|| raw.strip_prefix("bearer "))
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let max_len = a.len().max(b.len());
    let mut diff: u8 = (a.len() != b.len()) as u8;
    for i in 0..max_len {
        let ba = *a.get(i).unwrap_or(&0);
        let bb = *b.get(i).unwrap_or(&0);
        diff |= ba ^ bb;
    }
    diff == 0
}

fn compute_pin_digest(pin: &str) -> String {
    // Deterministic 64-bit FNV-1a digest solely to invalidate saved sessions if VAULT_PIN changes.
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in pin.as_bytes() {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

fn load_persisted_tokens(path: &Path, expected_digest: &str) -> VecDeque<String> {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return VecDeque::new();
    };
    let Ok(parsed) = serde_json::from_str::<PersistedSessions>(&raw) else {
        return VecDeque::new();
    };
    if parsed.pin_digest != expected_digest {
        return VecDeque::new();
    }
    parsed.tokens.into_iter().collect()
}

async fn save_persisted_tokens(
    path: &Path,
    pin_digest: &str,
    tokens: &[String],
) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    let payload = PersistedSessions {
        pin_digest: pin_digest.to_string(),
        tokens: tokens.to_vec(),
    };
    let json = serde_json::to_string_pretty(&payload)?;
    let tmp = path.with_extension("json.tmp");
    tokio::fs::write(&tmp, json.as_bytes()).await?;
    tokio::fs::rename(&tmp, path).await?;
    Ok(())
}

/// Loads simple KEY=VALUE lines from `.env` without overriding existing environment variables.
pub fn load_dotenv_file(path: &Path) {
    let Ok(contents) = std::fs::read_to_string(path) else {
        return;
    };
    for line in contents.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let Some((k, v)) = trimmed.split_once('=') else {
            continue;
        };
        let key = k.trim();
        let val = v.trim().trim_matches('"').trim_matches('\'');
        if !key.is_empty() && std::env::var_os(key).is_none() {
            std::env::set_var(key, val);
        }
    }
}
