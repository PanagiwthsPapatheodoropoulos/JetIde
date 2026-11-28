//! Rust -> Node internal plumbing (per-launch secret, loopback only).
use serde_json::Value;
use std::time::Duration;

#[derive(Clone)]
pub struct NodeLink {
    pub http: reqwest::Client,
    pub port: Option<u16>,
    pub token: String,
    pub key: String,
}

impl NodeLink {
    /// awaited by callers that must not race with the next proxied call. No legacy backend = nothing to tell = true.
    pub async fn post(&self, route: &str, body: &Value) -> bool {
        let Some(lp) = self.port else { return true };
        self.http
            .post(format!("http://127.0.0.1:{lp}{route}"))
            .header("x-jetide-token", &self.token)
            .header("x-jetide-internal", &self.key)
            .header("content-type", "application/json")
            .body(serde_json::to_vec(body).unwrap_or_default())
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map(|r| r.status().is_success())
            .unwrap_or(false)
    }
}
