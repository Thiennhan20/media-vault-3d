use axum::http::{header, HeaderMap};
use std::collections::HashSet;
use std::path::Path;
use tokio::sync::RwLock;
use uuid::Uuid;

/// Manages PIN authentication and issued session bearer tokens.
pub struct AuthManager {
    pin: String,
    using_default_pin: bool,
    tokens: RwLock<HashSet<String>>,
}

impl AuthManager {
    pub fn new(configured_pin: Option<String>) -> Self {
        let trimmed = configured_pin.unwrap_or_default().trim().to_string();
        let (pin, using_default_pin) = if trimmed.is_empty() {
            ("1234".to_string(), true)
        } else {
            (trimmed, false)
        };

        Self {
            pin,
            using_default_pin,
            tokens: RwLock::new(HashSet::new()),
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
        self.tokens.write().await.insert(token.clone());
        Some(token)
    }

    pub async fn is_valid_token(&self, token: &str) -> bool {
        self.tokens.read().await.contains(token)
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

