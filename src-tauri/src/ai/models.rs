use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::process::Command;
use tokio::sync::watch;

use crate::error::{AppError, AppResult};

use super::acp_client::{
    extract_models_from_session_new, probe_acp_models_via_session_new,
};
use super::api_client::{
    build_anthropic_models_url, build_openai_models_url, redact_secret, DEFAULT_OLLAMA_BASE_URL,
};
use super::discovery::{build_ai_path_env, resolve_agent_executable};
use super::{
    terminate_process_group_force, terminate_process_group_graceful, AiProviderConfig,
};

const MODEL_QUERY_HTTP_TIMEOUT_SECS: u64 = 15;
const MODEL_QUERY_CLI_TIMEOUT_SECS: u64 = 15;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[serde(rename_all = "snake_case")]
pub enum ModelCostTier {
    Free = 0,
    FastIncluded = 1,
    Standard = 2,
    Advanced = 3,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpModelDescriptor {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub is_cli_default: bool,
    #[serde(default)]
    pub is_recommended: bool,
    #[serde(default)]
    pub explicit_tier: Option<ModelCostTier>,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RankedAcpModel {
    pub id: String,
    pub name: Option<String>,
    pub provider: Option<String>,
    pub is_cli_default: bool,
    pub is_recommended: bool,
    pub display_name: String,
    pub tier: ModelCostTier,
    pub badges: Vec<String>,
    pub is_zero_cost: bool,
    pub is_local: bool,
    pub original_index: usize,
}

#[derive(Debug, Clone, Default)]
pub struct RankModelsOptions {
    pub default_model_id: Option<String>,
    pub recommended_model_ids: Vec<String>,
    pub prefer_free_for_advisory: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModelSelectionResolution {
    pub effective_model_id: Option<String>,
    pub source: String,
    pub tier: Option<ModelCostTier>,
    pub is_unlisted_user_selection: bool,
    pub ranked_models: Vec<RankedAcpModel>,
}

#[derive(Debug, Clone, Default)]
pub struct ResolveModelSelectionOptions {
    pub user_selected_model_id: Option<String>,
    pub cli_default_model_id: Option<String>,
    pub prefer_free_when_unset: bool,
    pub prefer_free_for_advisory: bool,
    pub require_user_model_in_list: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelListResult {
    pub ok: bool,
    pub cancelled: bool,
    pub provider: String,
    pub source: String,
    pub default_model_id: Option<String>,
    pub models: Vec<RankedAcpModel>,
    pub supports_manual_input: bool,
    pub message: String,
    pub latency_ms: u64,
}

fn is_token_delimiter(c: char) -> bool {
    c.is_whitespace() || matches!(c, '/' | '_' | ':' | '.' | '-')
}

fn contains_token(haystack_lower: &str, tokens: &[&str]) -> bool {
    for token in tokens {
        let mut search_from = 0usize;
        while let Some(rel) = haystack_lower[search_from..].find(token) {
            let start = search_from + rel;
            let end = start + token.len();
            let before_ok = start == 0
                || haystack_lower[..start]
                    .chars()
                    .next_back()
                    .map(is_token_delimiter)
                    .unwrap_or(true);
            let after_ok = end == haystack_lower.len()
                || haystack_lower[end..]
                    .chars()
                    .next()
                    .map(is_token_delimiter)
                    .unwrap_or(true);
            if before_ok && after_ok {
                return true;
            }
            search_from = start + 1;
        }
    }
    false
}

fn is_local_inference_model(desc: &AcpModelDescriptor) -> bool {
    let id_lower = desc.id.trim().to_ascii_lowercase();
    if id_lower.starts_with("ollama/")
        || id_lower.starts_with("omlx/")
        || id_lower.starts_with("lmstudio/")
        || id_lower.starts_with("local/")
    {
        return true;
    }
    if let Some(prov) = desc.provider.as_deref() {
        if matches!(
            prov.trim().to_ascii_lowercase().as_str(),
            "ollama" | "omlx" | "lmstudio" | "local"
        ) {
            return true;
        }
    }
    desc.tags
        .iter()
        .any(|t| t.trim().eq_ignore_ascii_case("local"))
}

fn is_free_suffix_or_tag_model(desc: &AcpModelDescriptor) -> bool {
    let id_lower = desc.id.trim().to_ascii_lowercase();
    if id_lower.ends_with("-free") || id_lower.ends_with(":free") || id_lower.ends_with("/free") {
        return true;
    }
    desc.tags
        .iter()
        .any(|t| t.trim().eq_ignore_ascii_case("free"))
}

/// Classifies a model into the Free-First 4-tier taxonomy aligned with `acp-integration v1.2.0`.
/// Never hardcodes volatile free-model allowlists; relies strictly on dynamic naming/provider rules.
pub fn classify_model_tier(desc: &AcpModelDescriptor) -> ModelCostTier {
    if let Some(explicit) = desc.explicit_tier {
        return explicit;
    }
    if is_free_suffix_or_tag_model(desc) || is_local_inference_model(desc) {
        return ModelCostTier::Free;
    }
    if desc.is_cli_default || desc.is_recommended {
        return ModelCostTier::FastIncluded;
    }
    let probe_text = match desc.name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(name) => format!("{} {}", desc.id.trim(), name).to_ascii_lowercase(),
        None => desc.id.trim().to_ascii_lowercase(),
    };
    if contains_token(
        &probe_text,
        &["flash", "mini", "haiku", "low", "fast", "lite", "nano"],
    ) {
        return ModelCostTier::FastIncluded;
    }
    if contains_token(
        &probe_text,
        &[
            "xhigh",
            "high",
            "opus",
            "max",
            "thinking",
            "orchestrator",
            "ultra",
        ],
    ) {
        return ModelCostTier::Advanced;
    }
    if contains_token(&probe_text, &["medium", "sonnet", "standard", "pro"]) {
        return ModelCostTier::Standard;
    }
    ModelCostTier::Standard
}

pub fn rank_recommended_models(
    models: &[AcpModelDescriptor],
    options: &RankModelsOptions,
) -> Vec<RankedAcpModel> {
    let default_id = options
        .default_model_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let recommended_set: HashSet<String> = options
        .recommended_model_ids
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    let mut seen_ids = HashSet::new();
    let mut annotated: Vec<(RankedAcpModel, bool)> = Vec::new();

    for (idx, raw) in models.iter().enumerate() {
        let id = raw.id.trim().to_string();
        if id.is_empty() || !seen_ids.insert(id.clone()) {
            continue;
        }
        let name = raw
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let provider = raw
            .provider
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        let is_cli_default = raw.is_cli_default || default_id.map(|d| d == id).unwrap_or(false);
        let explicit_recommended = raw.is_recommended || recommended_set.contains(&id);

        let enriched = AcpModelDescriptor {
            id: id.clone(),
            name: name.clone(),
            provider: provider.clone(),
            is_cli_default,
            is_recommended: explicit_recommended,
            explicit_tier: raw.explicit_tier,
            tags: raw.tags.clone(),
        };

        let is_local = is_local_inference_model(&enriched);
        let tier = classify_model_tier(&enriched);
        let is_zero_cost = tier == ModelCostTier::Free;

        let mut badges: Vec<String> = Vec::new();
        if is_local {
            badges.push("Local".to_string());
        }
        if is_zero_cost {
            badges.push("Free".to_string());
        }
        if is_cli_default {
            badges.push("Default".to_string());
        }
        if explicit_recommended || (options.prefer_free_for_advisory && tier == ModelCostTier::Free)
        {
            badges.push("Recommended".to_string());
        }
        if tier == ModelCostTier::FastIncluded && !is_cli_default {
            badges.push("Fast".to_string());
        }

        let display_name = name.clone().unwrap_or_else(|| id.clone());
        let item = RankedAcpModel {
            id,
            name,
            provider,
            is_cli_default,
            is_recommended: explicit_recommended
                || (options.prefer_free_for_advisory && tier == ModelCostTier::Free),
            display_name,
            tier,
            badges,
            is_zero_cost,
            is_local,
            original_index: idx,
        };
        annotated.push((item, explicit_recommended));
    }

    annotated.sort_by(|(a, a_rec), (b, b_rec)| {
        a.tier
            .cmp(&b.tier)
            .then_with(|| b.is_cli_default.cmp(&a.is_cli_default))
            .then_with(|| b_rec.cmp(a_rec))
            .then_with(|| a.original_index.cmp(&b.original_index))
    });

    annotated.into_iter().map(|(item, _)| item).collect()
}

pub fn resolve_effective_model_selection(
    models: &[AcpModelDescriptor],
    opts: &ResolveModelSelectionOptions,
) -> ModelSelectionResolution {
    let effective_cli_default = opts
        .cli_default_model_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    let ranked_models = rank_recommended_models(
        models,
        &RankModelsOptions {
            default_model_id: effective_cli_default.clone(),
            recommended_model_ids: Vec::new(),
            prefer_free_for_advisory: opts.prefer_free_for_advisory || opts.prefer_free_when_unset,
        },
    );

    if let Some(user_selected) = opts
        .user_selected_model_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let matched = ranked_models.iter().find(|m| m.id == user_selected);
        if matched.is_some() || !opts.require_user_model_in_list {
            let tier = matched.map(|m| m.tier).unwrap_or_else(|| {
                classify_model_tier(&AcpModelDescriptor {
                    id: user_selected.to_string(),
                    name: None,
                    provider: None,
                    is_cli_default: false,
                    is_recommended: false,
                    explicit_tier: None,
                    tags: Vec::new(),
                })
            });
            return ModelSelectionResolution {
                effective_model_id: Some(user_selected.to_string()),
                source: "user_selected".to_string(),
                tier: Some(tier),
                is_unlisted_user_selection: matched.is_none(),
                ranked_models,
            };
        }
    }

    if opts.prefer_free_when_unset {
        if let Some(top_free) = ranked_models.iter().find(|m| m.tier == ModelCostTier::Free) {
            return ModelSelectionResolution {
                effective_model_id: Some(top_free.id.clone()),
                source: "recommended_free".to_string(),
                tier: Some(ModelCostTier::Free),
                is_unlisted_user_selection: false,
                ranked_models,
            };
        }
    }

    let cli_fallback = effective_cli_default.or_else(|| {
        ranked_models
            .iter()
            .find(|m| m.is_cli_default)
            .map(|m| m.id.clone())
    });

    if let Some(cli_id) = cli_fallback {
        let matched = ranked_models.iter().find(|m| m.id == cli_id);
        let tier = matched.map(|m| m.tier).unwrap_or_else(|| {
            classify_model_tier(&AcpModelDescriptor {
                id: cli_id.clone(),
                name: None,
                provider: None,
                is_cli_default: true,
                is_recommended: false,
                explicit_tier: None,
                tags: Vec::new(),
            })
        });
        return ModelSelectionResolution {
            effective_model_id: Some(cli_id),
            source: "cli_default".to_string(),
            tier: Some(tier),
            is_unlisted_user_selection: false,
            ranked_models,
        };
    }

    ModelSelectionResolution {
        effective_model_id: None,
        source: "follow_cli_default".to_string(),
        tier: None,
        is_unlisted_user_selection: false,
        ranked_models,
    }
}

pub fn parse_openai_or_anthropic_models_json(
    raw: &str,
    default_provider: Option<&str>,
) -> Vec<AcpModelDescriptor> {
    let Ok(val) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };

    let mut out = Vec::new();
    let arr = val
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| val.get("models").and_then(Value::as_array))
        .or_else(|| val.as_array());

    let Some(items) = arr else {
        return out;
    };

    for item in items {
        if let Some(id_str) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
            out.push(AcpModelDescriptor {
                id: id_str.to_string(),
                name: None,
                provider: default_provider.map(ToString::to_string),
                is_cli_default: false,
                is_recommended: false,
                explicit_tier: None,
                tags: Vec::new(),
            });
            continue;
        }

        let Some(id) = item
            .get("id")
            .or_else(|| item.get("model"))
            .or_else(|| item.get("name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };

        let display_name = item
            .get("display_name")
            .or_else(|| item.get("displayName"))
            .or_else(|| item.get("name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != id)
            .map(ToString::to_string);

        let provider = item
            .get("owned_by")
            .or_else(|| item.get("provider"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| default_provider.map(ToString::to_string));

        let mut tags = Vec::new();
        if default_provider == Some("ollama") {
            tags.push("local".to_string());
        }

        out.push(AcpModelDescriptor {
            id: id.to_string(),
            name: display_name,
            provider,
            is_cli_default: false,
            is_recommended: false,
            explicit_tier: None,
            tags,
        });
    }

    out
}

pub fn parse_cli_models_text(stdout: &str, agent_kind: &str) -> Vec<AcpModelDescriptor> {
    let mut models = Vec::new();
    let trimmed_all = stdout.trim();
    if trimmed_all.starts_with('{') || trimmed_all.starts_with('[') {
        let from_json = parse_openai_or_anthropic_models_json(trimmed_all, None);
        if !from_json.is_empty() {
            return from_json;
        }
    }

    for raw_line in stdout.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let lower = line.to_ascii_lowercase();
        if lower.starts_with("fetching")
            || lower.starts_with("loading")
            || lower.starts_with("available models")
            || lower.starts_with("usage:")
            || lower.starts_with("warning:")
            || lower.starts_with("error:")
            || line.starts_with("---")
            || line.starts_with("===")
        {
            continue;
        }

        // Format 1: `id\tDisplay Name` (e.g., `agy models`)
        if let Some((left, right)) = line.split_once('\t') {
            let id = left.trim().trim_start_matches(['*', '-', '•', ' ']);
            let name = right.trim();
            if !id.is_empty() && !id.contains(' ') {
                models.push(AcpModelDescriptor {
                    id: id.to_string(),
                    name: if name.is_empty() {
                        None
                    } else {
                        Some(name.to_string())
                    },
                    provider: Some(agent_kind.to_string()),
                    is_cli_default: false,
                    is_recommended: false,
                    explicit_tier: None,
                    tags: Vec::new(),
                });
                continue;
            }
        }

        // Format 2: single model ID per line (`opencode models`: `provider/model-id`) or bullet list (`- gemini-2.5-pro (default)`)
        let cleaned = line
            .trim_start_matches(['*', '-', '•', '>', ' '])
            .trim();
        let mut parts = cleaned.splitn(2, char::is_whitespace);
        let candidate_id = parts.next().unwrap_or("").trim().trim_end_matches(':');
        let rest = parts.next().unwrap_or("").trim();

        // Filter out prose lines that aren't model identifiers
        let looks_like_id = !candidate_id.is_empty()
            && candidate_id.len() <= 140
            && candidate_id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '_' | '.' | ':'))
            && (candidate_id.contains('/')
                || candidate_id.contains('-')
                || candidate_id.contains('.'));

        if looks_like_id {
            let is_default = rest.to_ascii_lowercase().contains("default");
            let provider = candidate_id
                .split_once('/')
                .map(|(p, _)| p.to_string())
                .or_else(|| Some(agent_kind.to_string()));
            let name = if rest.is_empty() {
                None
            } else {
                Some(rest.trim_matches(['(', ')', '-', ' ']).to_string())
            };
            models.push(AcpModelDescriptor {
                id: candidate_id.to_string(),
                name: name.filter(|s| !s.is_empty() && s != candidate_id),
                provider,
                is_cli_default: is_default,
                is_recommended: false,
                explicit_tier: None,
                tags: Vec::new(),
            });
        }
    }

    models
}

pub fn detect_agent_family(executable: &str, args: &[String]) -> &'static str {
    let exe_name = Path::new(executable.trim())
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(executable.trim())
        .to_ascii_lowercase();
    let exe_stem = exe_name
        .strip_suffix(".exe")
        .or_else(|| exe_name.strip_suffix(".cmd"))
        .or_else(|| exe_name.strip_suffix(".bat"))
        .unwrap_or(&exe_name);

    if exe_stem == "agy" || exe_stem.starts_with("agy_") || exe_stem.contains("antigravity") {
        return "antigravity";
    }
    if exe_stem == "opencode" {
        return "opencode";
    }
    if exe_stem == "gemini" {
        return "gemini";
    }
    if exe_stem == "claude"
        || args
            .iter()
            .any(|a| a.to_ascii_lowercase().contains("claude-agent-acp") || a.to_ascii_lowercase().contains("claude-code-acp"))
    {
        return "claude";
    }
    if exe_stem == "codex"
        || args
            .iter()
            .any(|a| a.to_ascii_lowercase().contains("codex-acp"))
    {
        return "codex";
    }
    if exe_stem == "hermes" {
        return "hermes";
    }
    if exe_stem == "qwen" {
        return "qwen";
    }
    if exe_stem == "cline" {
        return "cline";
    }
    if exe_stem == "codebuddy" {
        return "codebuddy";
    }
    if exe_stem == "goose" {
        return "goose";
    }
    if exe_stem == "cursor-agent" {
        return "cursor";
    }
    if exe_stem == "qodercli" {
        return "qoder";
    }
    "custom"
}

fn curated_presets_for_cli(family: &str) -> Vec<AcpModelDescriptor> {
    match family {
        "claude" => vec![
            AcpModelDescriptor {
                id: "haiku".to_string(),
                name: Some("Claude Haiku (Fast)".to_string()),
                provider: Some("anthropic".to_string()),
                is_cli_default: false,
                is_recommended: true,
                explicit_tier: Some(ModelCostTier::FastIncluded),
                tags: Vec::new(),
            },
            AcpModelDescriptor {
                id: "sonnet".to_string(),
                name: Some("Claude Sonnet (Standard)".to_string()),
                provider: Some("anthropic".to_string()),
                is_cli_default: true,
                is_recommended: false,
                explicit_tier: Some(ModelCostTier::Standard),
                tags: Vec::new(),
            },
            AcpModelDescriptor {
                id: "opus".to_string(),
                name: Some("Claude Opus (Deep Reasoning)".to_string()),
                provider: Some("anthropic".to_string()),
                is_cli_default: false,
                is_recommended: false,
                explicit_tier: Some(ModelCostTier::Advanced),
                tags: Vec::new(),
            },
        ],
        "codex" => vec![
            AcpModelDescriptor {
                id: "gpt-5-codex-mini".to_string(),
                name: Some("GPT-5 Codex Mini (Fast)".to_string()),
                provider: Some("openai".to_string()),
                is_cli_default: false,
                is_recommended: true,
                explicit_tier: Some(ModelCostTier::FastIncluded),
                tags: Vec::new(),
            },
            AcpModelDescriptor {
                id: "gpt-5-codex".to_string(),
                name: Some("GPT-5 Codex (Standard)".to_string()),
                provider: Some("openai".to_string()),
                is_cli_default: true,
                is_recommended: false,
                explicit_tier: Some(ModelCostTier::Standard),
                tags: Vec::new(),
            },
            AcpModelDescriptor {
                id: "o3".to_string(),
                name: Some("OpenAI o3 (Reasoning)".to_string()),
                provider: Some("openai".to_string()),
                is_cli_default: false,
                is_recommended: false,
                explicit_tier: Some(ModelCostTier::Advanced),
                tags: Vec::new(),
            },
        ],
        _ => Vec::new(),
    }
}

async fn run_cancellable_cli_probe(
    executable: &str,
    args: &[&str],
    env: &HashMap<String, String>,
    cwd: Option<&Path>,
    cancel_rx: &mut watch::Receiver<bool>,
    child_pid: &Arc<AtomicU32>,
) -> AppResult<Option<String>> {
    if *cancel_rx.borrow() {
        return Ok(None);
    }

    let resolved = resolve_agent_executable(executable);
    let mut cmd = Command::new(&resolved);
    cmd.args(args)
        .env("PATH", build_ai_path_env())
        .env("NO_COLOR", "1")
        .env("FORCE_COLOR", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    for (raw_key, val) in env {
        let key = raw_key.trim();
        if !key.is_empty() {
            cmd.env(key, val);
        }
    }

    if let Some(dir) = cwd.filter(|d| d.is_dir()) {
        cmd.current_dir(dir);
    }

    #[cfg(unix)]
    {
        cmd.process_group(0);
    }

    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let child = cmd.spawn().map_err(|e| {
        AppError::Io(std::io::Error::new(
            e.kind(),
            format!("Failed to launch `{}` for model probe: {}", resolved, e),
        ))
    })?;

    let pid = child.id().unwrap_or(0);
    child_pid.store(pid, Ordering::Release);

    let wait_fut = tokio::time::timeout(
        Duration::from_secs(MODEL_QUERY_CLI_TIMEOUT_SECS),
        child.wait_with_output(),
    );
    tokio::pin!(wait_fut);

    let res = tokio::select! {
        _ = cancel_rx.changed() => {
            if *cancel_rx.borrow() {
                if pid > 0 {
                    terminate_process_group_graceful(pid);
                    tokio::time::sleep(Duration::from_millis(120)).await;
                    terminate_process_group_force(pid);
                }
                child_pid.store(0, Ordering::Release);
                return Ok(None);
            }
            wait_fut.await
        }
        out = &mut wait_fut => out,
    };

    child_pid.store(0, Ordering::Release);

    match res {
        Ok(Ok(output)) => {
            if !output.status.success() && output.stdout.is_empty() {
                let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
                return Err(AppError::InvalidInput(if stderr.is_empty() {
                    format!("Model query exited with status {}", output.status)
                } else {
                    stderr.chars().take(240).collect()
                }));
            }
            Ok(Some(String::from_utf8_lossy(&output.stdout).to_string()))
        }
        Ok(Err(e)) => Err(AppError::Io(e)),
        Err(_) => {
            if pid > 0 {
                terminate_process_group_force(pid);
            }
            Err(AppError::Watcher(
                "Timed out while querying available models".into(),
            ))
        }
    }
}

async fn list_api_models(
    provider: &AiProviderConfig,
    cancel_rx: &mut watch::Receiver<bool>,
    started: Instant,
) -> AppResult<AiModelListResult> {
    let mode = provider.mode.trim().to_ascii_lowercase();
    let secret = provider.api_key.as_deref();
    let is_ollama = mode == "ollama";
    let is_anthropic = mode == "anthropic";

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(MODEL_QUERY_HTTP_TIMEOUT_SECS))
        .build()
        .map_err(|e| AppError::InvalidInput(format!("HTTP client error: {}", e)))?;

    let mut urls_to_try: Vec<(String, Option<&'static str>)> = Vec::new();
    if is_anthropic {
        let Some(api_key) = provider
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            return Ok(AiModelListResult {
                ok: false,
                cancelled: false,
                provider: mode,
                source: "api".to_string(),
                default_model_id: None,
                models: Vec::new(),
                supports_manual_input: true,
                message: "API Key is required to query Anthropic models".into(),
                latency_ms: started.elapsed().as_millis() as u64,
            });
        };
        let _ = api_key;
        urls_to_try.push((
            build_anthropic_models_url(provider.base_url.as_deref())?,
            Some("anthropic"),
        ));
    } else {
        if !is_ollama
            && provider
                .api_key
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .is_none()
        {
            return Ok(AiModelListResult {
                ok: false,
                cancelled: false,
                provider: mode,
                source: "api".to_string(),
                default_model_id: None,
                models: Vec::new(),
                supports_manual_input: true,
                message: "API Key is required to query OpenAI-compatible models".into(),
                latency_ms: started.elapsed().as_millis() as u64,
            });
        }
        urls_to_try.push((
            build_openai_models_url(provider.base_url.as_deref(), is_ollama)?,
            if is_ollama { Some("ollama") } else { None },
        ));
        if is_ollama {
            let raw_base = provider
                .base_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(DEFAULT_OLLAMA_BASE_URL)
                .trim_end_matches('/');
            let root = raw_base
                .strip_suffix("/v1/chat/completions")
                .or_else(|| raw_base.strip_suffix("/v1"))
                .unwrap_or(raw_base);
            urls_to_try.push((format!("{}/api/tags", root), Some("ollama")));
        }
    }

    let mut last_err = String::new();
    for (url, default_prov) in urls_to_try {
        if *cancel_rx.borrow() {
            return Ok(AiModelListResult {
                ok: false,
                cancelled: true,
                provider: mode,
                source: "api".to_string(),
                default_model_id: None,
                models: Vec::new(),
                supports_manual_input: true,
                message: "Model query cancelled".into(),
                latency_ms: started.elapsed().as_millis() as u64,
            });
        }

        let mut req = client.get(&url);
        if is_anthropic {
            if let Some(key) = provider
                .api_key
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                req = req
                    .header("x-api-key", key)
                    .header("anthropic-version", "2023-06-01");
            }
        } else if let Some(key) = provider
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            req = req.bearer_auth(key);
        }

        let send_res = tokio::select! {
            _ = cancel_rx.changed() => {
                if *cancel_rx.borrow() {
                    return Ok(AiModelListResult {
                        ok: false,
                        cancelled: true,
                        provider: mode,
                        source: "api".to_string(),
                        default_model_id: None,
                        models: Vec::new(),
                        supports_manual_input: true,
                        message: "Model query cancelled".into(),
                        latency_ms: started.elapsed().as_millis() as u64,
                    });
                }
                continue;
            }
            r = req.send() => r,
        };

        match send_res {
            Ok(resp) => {
                let status = resp.status();
                let body_res = tokio::select! {
                    _ = cancel_rx.changed() => {
                        if *cancel_rx.borrow() {
                            return Ok(AiModelListResult {
                                ok: false,
                                cancelled: true,
                                provider: mode,
                                source: "api".to_string(),
                                default_model_id: None,
                                models: Vec::new(),
                                supports_manual_input: true,
                                message: "Model query cancelled".into(),
                                latency_ms: started.elapsed().as_millis() as u64,
                            });
                        }
                        continue;
                    }
                    b = resp.text() => b,
                };
                let body = body_res.unwrap_or_default();
                if status.is_success() {
                    let parsed = parse_openai_or_anthropic_models_json(&body, default_prov);
                    let ranked = rank_recommended_models(
                        &parsed,
                        &RankModelsOptions {
                            default_model_id: None,
                            recommended_model_ids: Vec::new(),
                            prefer_free_for_advisory: true,
                        },
                    );
                    let latency_ms = started.elapsed().as_millis() as u64;
                    let count = ranked.len();
                    return Ok(AiModelListResult {
                        ok: true,
                        cancelled: false,
                        provider: mode,
                        source: "api".to_string(),
                        default_model_id: None,
                        models: ranked,
                        supports_manual_input: true,
                        message: format!("Loaded {} models ({}ms)", count, latency_ms),
                        latency_ms,
                    });
                } else {
                    let preview: String = body.chars().take(180).collect();
                    last_err = redact_secret(
                        &format!("HTTP {}: {}", status.as_u16(), preview),
                        secret,
                    );
                }
            }
            Err(err) => {
                last_err = redact_secret(&format!("Request failed: {}", err), secret);
            }
        }
    }

    Ok(AiModelListResult {
        ok: false,
        cancelled: false,
        provider: mode,
        source: "api".to_string(),
        default_model_id: None,
        models: Vec::new(),
        supports_manual_input: true,
        message: if last_err.is_empty() {
            "Failed to query API models".to_string()
        } else {
            last_err
        },
        latency_ms: started.elapsed().as_millis() as u64,
    })
}

pub async fn list_provider_models(
    provider: &AiProviderConfig,
    cwd: Option<&Path>,
    mut cancel_rx: watch::Receiver<bool>,
    child_pid: Arc<AtomicU32>,
) -> AppResult<AiModelListResult> {
    let started = Instant::now();
    let mode = provider.mode.trim().to_ascii_lowercase();

    match mode.as_str() {
        "openai_compatible" | "anthropic" | "ollama" => {
            return list_api_models(provider, &mut cancel_rx, started).await;
        }
        "acp" | "cli" => {}
        other => {
            return Err(AppError::InvalidInput(format!(
                "Unsupported AI provider mode for model discovery: {}",
                other
            )));
        }
    }

    let executable = provider
        .executable
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::InvalidInput("Executable path is required".into()))?;
    let family = detect_agent_family(executable, &provider.args);

    if mode == "cli" {
        // Check if CLI has an offline list command
        let cli_probe_args: Option<&[&str]> = match family {
            "opencode" => Some(&["models"]),
            "antigravity" => Some(&["models"]),
            "gemini" => Some(&["--list-models"]),
            _ => None,
        };

        if let Some(probe_args) = cli_probe_args {
            match run_cancellable_cli_probe(
                executable,
                probe_args,
                &provider.env,
                cwd,
                &mut cancel_rx,
                &child_pid,
            )
            .await
            {
                Ok(None) => {
                    return Ok(AiModelListResult {
                        ok: false,
                        cancelled: true,
                        provider: family.to_string(),
                        source: "cli_probe".to_string(),
                        default_model_id: None,
                        models: Vec::new(),
                        supports_manual_input: true,
                        message: "Model query cancelled".into(),
                        latency_ms: started.elapsed().as_millis() as u64,
                    });
                }
                Ok(Some(stdout)) => {
                    let parsed = parse_cli_models_text(&stdout, family);
                    let ranked = rank_recommended_models(
                        &parsed,
                        &RankModelsOptions {
                            default_model_id: None,
                            recommended_model_ids: Vec::new(),
                            prefer_free_for_advisory: true,
                        },
                    );
                    let latency_ms = started.elapsed().as_millis() as u64;
                    let count = ranked.len();
                    return Ok(AiModelListResult {
                        ok: true,
                        cancelled: false,
                        provider: family.to_string(),
                        source: "cli_probe".to_string(),
                        default_model_id: None,
                        models: ranked,
                        supports_manual_input: true,
                        message: format!("Loaded {} models ({}ms)", count, latency_ms),
                        latency_ms,
                    });
                }
                Err(_) => {}
            }
        }

        let presets = curated_presets_for_cli(family);
        let ranked = rank_recommended_models(
            &presets,
            &RankModelsOptions {
                default_model_id: None,
                recommended_model_ids: Vec::new(),
                prefer_free_for_advisory: true,
            },
        );
        let latency_ms = started.elapsed().as_millis() as u64;
        return Ok(AiModelListResult {
            ok: true,
            cancelled: false,
            provider: family.to_string(),
            source: "curated_presets".to_string(),
            default_model_id: ranked
                .iter()
                .find(|m| m.is_cli_default)
                .map(|m| m.id.clone()),
            models: ranked,
            supports_manual_input: true,
            message: format!(
                "Loaded curated presets for {} (manual model ID supported)",
                family
            ),
            latency_ms,
        });
    }

    // ACP mode:
    // 1. For opencode / gemini, prefer fast offline CLI probe first so 100+ models / avoiding MCP hang is instant.
    if matches!(family, "opencode" | "gemini") {
        let probe_args: &[&str] = if family == "opencode" {
            &["models"]
        } else {
            &["--list-models"]
        };
        if let Ok(cli_res) = run_cancellable_cli_probe(
            executable,
            probe_args,
            &provider.env,
            cwd,
            &mut cancel_rx,
            &child_pid,
        )
        .await
        {
            match cli_res {
                None => {
                    return Ok(AiModelListResult {
                        ok: false,
                        cancelled: true,
                        provider: family.to_string(),
                        source: "cli_probe".to_string(),
                        default_model_id: None,
                        models: Vec::new(),
                        supports_manual_input: true,
                        message: "Model query cancelled".into(),
                        latency_ms: started.elapsed().as_millis() as u64,
                    });
                }
                Some(stdout) => {
                    let parsed = parse_cli_models_text(&stdout, family);
                    if !parsed.is_empty() {
                        let ranked = rank_recommended_models(
                            &parsed,
                            &RankModelsOptions {
                                default_model_id: None,
                                recommended_model_ids: Vec::new(),
                                prefer_free_for_advisory: true,
                            },
                        );
                        let latency_ms = started.elapsed().as_millis() as u64;
                        let count = ranked.len();
                        return Ok(AiModelListResult {
                            ok: true,
                            cancelled: false,
                            provider: family.to_string(),
                            source: "cli_probe".to_string(),
                            default_model_id: None,
                            models: ranked,
                            supports_manual_input: true,
                            message: format!("Loaded {} models ({}ms)", count, latency_ms),
                            latency_ms,
                        });
                    }
                }
            }
        }
    }

    // 2. Standard ACP `initialize` + `session/new` model discovery
    let acp_res = probe_acp_models_via_session_new(
        provider,
        cwd,
        &mut cancel_rx,
        &child_pid,
    )
    .await;

    match acp_res {
        Ok(None) => Ok(AiModelListResult {
            ok: false,
            cancelled: true,
            provider: family.to_string(),
            source: "acp_session_new".to_string(),
            default_model_id: None,
            models: Vec::new(),
            supports_manual_input: true,
            message: "Model query cancelled".into(),
            latency_ms: started.elapsed().as_millis() as u64,
        }),
        Ok(Some(session_result)) => {
            let (default_model_id, descriptors) =
                extract_models_from_session_new(&session_result, Some(family));
            if !descriptors.is_empty() {
                let ranked = rank_recommended_models(
                    &descriptors,
                    &RankModelsOptions {
                        default_model_id: default_model_id.clone(),
                        recommended_model_ids: Vec::new(),
                        prefer_free_for_advisory: true,
                    },
                );
                let latency_ms = started.elapsed().as_millis() as u64;
                let count = ranked.len();
                return Ok(AiModelListResult {
                    ok: true,
                    cancelled: false,
                    provider: family.to_string(),
                    source: "acp_session_new".to_string(),
                    default_model_id,
                    models: ranked,
                    supports_manual_input: true,
                    message: format!("Loaded {} ACP models ({}ms)", count, latency_ms),
                    latency_ms,
                });
            }
            // Fallback for antigravity if session/new returned empty
            if family == "antigravity" {
                if let Ok(Some(stdout)) = run_cancellable_cli_probe(
                    executable,
                    &["models"],
                    &provider.env,
                    cwd,
                    &mut cancel_rx,
                    &child_pid,
                )
                .await
                {
                    let parsed = parse_cli_models_text(&stdout, family);
                    if !parsed.is_empty() {
                        let ranked = rank_recommended_models(
                            &parsed,
                            &RankModelsOptions {
                                default_model_id: default_model_id.clone(),
                                recommended_model_ids: Vec::new(),
                                prefer_free_for_advisory: true,
                            },
                        );
                        let latency_ms = started.elapsed().as_millis() as u64;
                        let count = ranked.len();
                        return Ok(AiModelListResult {
                            ok: true,
                            cancelled: false,
                            provider: family.to_string(),
                            source: "cli_probe".to_string(),
                            default_model_id,
                            models: ranked,
                            supports_manual_input: true,
                            message: format!("Loaded {} models ({}ms)", count, latency_ms),
                            latency_ms,
                        });
                    }
                }
            }

            let latency_ms = started.elapsed().as_millis() as u64;
            Ok(AiModelListResult {
                ok: true,
                cancelled: false,
                provider: family.to_string(),
                source: "acp_session_new".to_string(),
                default_model_id,
                models: Vec::new(),
                supports_manual_input: true,
                message: format!(
                    "ACP agent ready ({}ms); no explicit model list advertised, using CLI default or manual ID",
                    latency_ms
                ),
                latency_ms,
            })
        }
        Err(err) => {
            // Fallback for antigravity CLI `agy models` if ACP handshake failed
            if family == "antigravity" && !*cancel_rx.borrow() {
                if let Ok(Some(stdout)) = run_cancellable_cli_probe(
                    executable,
                    &["models"],
                    &provider.env,
                    cwd,
                    &mut cancel_rx,
                    &child_pid,
                )
                .await
                {
                    let parsed = parse_cli_models_text(&stdout, family);
                    if !parsed.is_empty() {
                        let ranked = rank_recommended_models(
                            &parsed,
                            &RankModelsOptions {
                                default_model_id: None,
                                recommended_model_ids: Vec::new(),
                                prefer_free_for_advisory: true,
                            },
                        );
                        let latency_ms = started.elapsed().as_millis() as u64;
                        let count = ranked.len();
                        return Ok(AiModelListResult {
                            ok: true,
                            cancelled: false,
                            provider: family.to_string(),
                            source: "cli_probe".to_string(),
                            default_model_id: None,
                            models: ranked,
                            supports_manual_input: true,
                            message: format!("Loaded {} models ({}ms)", count, latency_ms),
                            latency_ms,
                        });
                    }
                }
            }

            let latency_ms = started.elapsed().as_millis() as u64;
            Ok(AiModelListResult {
                ok: false,
                cancelled: *cancel_rx.borrow(),
                provider: family.to_string(),
                source: "acp_session_new".to_string(),
                default_model_id: None,
                models: Vec::new(),
                supports_manual_input: true,
                message: redact_secret(&err.to_string(), provider.api_key.as_deref()),
                latency_ms,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn desc(id: &str) -> AcpModelDescriptor {
        AcpModelDescriptor {
            id: id.to_string(),
            name: None,
            provider: None,
            is_cli_default: false,
            is_recommended: false,
            explicit_tier: None,
            tags: Vec::new(),
        }
    }

    #[test]
    fn classifies_and_ranks_models_free_first_four_tiers() {
        let raw = vec![
            desc("anthropic/claude-opus-5-5-high"),
            desc("anthropic/claude-sonnet-5-5"),
            desc("anthropic/claude-haiku-5-5"),
            desc("opencode/deepseek-v4.1-flash-free"),
            desc("ollama/qwen3:8b"),
            desc("openrouter/meta-llama-4:free"),
            desc("gemini-pro-orchestrator-neon"),
            desc("claude-sonnet-5-5-high"),
        ];

        let ranked = rank_recommended_models(
            &raw,
            &RankModelsOptions {
                default_model_id: Some("anthropic/claude-sonnet-5-5".to_string()),
                recommended_model_ids: Vec::new(),
                prefer_free_for_advisory: true,
            },
        );

        // Tier 1 Free pinned at top preserving relative order
        assert_eq!(ranked[0].id, "opencode/deepseek-v4.1-flash-free");
        assert_eq!(ranked[0].tier, ModelCostTier::Free);
        assert!(ranked[0].badges.contains(&"Free".to_string()));
        assert!(ranked[0].badges.contains(&"Recommended".to_string()));

        assert_eq!(ranked[1].id, "ollama/qwen3:8b");
        assert_eq!(ranked[1].tier, ModelCostTier::Free);
        assert!(ranked[1].is_local);
        assert!(ranked[1].badges.contains(&"Local".to_string()));

        assert_eq!(ranked[2].id, "openrouter/meta-llama-4:free");
        assert_eq!(ranked[2].tier, ModelCostTier::Free);

        // Tier 2 FastIncluded: CLI default bubbles first, then haiku
        assert_eq!(ranked[3].id, "anthropic/claude-sonnet-5-5");
        assert_eq!(ranked[3].tier, ModelCostTier::FastIncluded);
        assert!(ranked[3].badges.contains(&"Default".to_string()));

        assert_eq!(ranked[4].id, "anthropic/claude-haiku-5-5");
        assert_eq!(ranked[4].tier, ModelCostTier::FastIncluded);
        assert!(ranked[4].badges.contains(&"Fast".to_string()));

        // Tier 4 Advanced: opus, orchestrator, sonnet-high
        assert_eq!(ranked[5].tier, ModelCostTier::Advanced);
        assert_eq!(ranked[6].tier, ModelCostTier::Advanced);
        assert_eq!(ranked[7].tier, ModelCostTier::Advanced);
        assert!(ranked.iter().any(|m| m.id == "claude-sonnet-5-5-high" && m.tier == ModelCostTier::Advanced));
        assert!(ranked.iter().any(|m| m.id == "gemini-pro-orchestrator-neon" && m.tier == ModelCostTier::Advanced));
    }

    #[test]
    fn resolves_effective_model_without_overwriting_user_selection() {
        let raw = vec![
            desc("opencode/beam-free"),
            desc("anthropic/claude-sonnet-5-5"),
        ];

        // 1. Explicit unlisted user selection is preserved
        let res = resolve_effective_model_selection(
            &raw,
            &ResolveModelSelectionOptions {
                user_selected_model_id: Some("custom/my-private-model".to_string()),
                cli_default_model_id: Some("anthropic/claude-sonnet-5-5".to_string()),
                prefer_free_when_unset: true,
                prefer_free_for_advisory: true,
                require_user_model_in_list: false,
            },
        );
        assert_eq!(res.effective_model_id.as_deref(), Some("custom/my-private-model"));
        assert_eq!(res.source, "user_selected");
        assert!(res.is_unlisted_user_selection);

        // 2. When unset and prefer_free_when_unset=true, picks top free model
        let res2 = resolve_effective_model_selection(
            &raw,
            &ResolveModelSelectionOptions {
                user_selected_model_id: None,
                cli_default_model_id: Some("anthropic/claude-sonnet-5-5".to_string()),
                prefer_free_when_unset: true,
                prefer_free_for_advisory: true,
                require_user_model_in_list: false,
            },
        );
        assert_eq!(res2.effective_model_id.as_deref(), Some("opencode/beam-free"));
        assert_eq!(res2.source, "recommended_free");

        // 3. When unset and prefer_free_when_unset=false, falls back to CLI default
        let res3 = resolve_effective_model_selection(
            &raw,
            &ResolveModelSelectionOptions {
                user_selected_model_id: None,
                cli_default_model_id: Some("anthropic/claude-sonnet-5-5".to_string()),
                prefer_free_when_unset: false,
                prefer_free_for_advisory: true,
                require_user_model_in_list: false,
            },
        );
        assert_eq!(res3.effective_model_id.as_deref(), Some("anthropic/claude-sonnet-5-5"));
        assert_eq!(res3.source, "cli_default");
    }

    #[test]
    fn parses_agy_and_opencode_cli_model_outputs() {
        let agy_out = "Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\nclaude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low)\n";
        let agy_models = parse_cli_models_text(agy_out, "antigravity");
        assert_eq!(agy_models.len(), 2);
        assert_eq!(agy_models[0].id, "gemini-4-neon-high");
        assert_eq!(agy_models[0].name.as_deref(), Some("Gemini 4 Neon (High)"));
        assert_eq!(agy_models[1].id, "claude-sonnet-5-5-low");

        let oc_out = "anthropic/claude-opus-5-5\nopencode/beam-free\nollama/qwen3:8b\n";
        let oc_models = parse_cli_models_text(oc_out, "opencode");
        assert_eq!(oc_models.len(), 3);
        assert_eq!(oc_models[1].id, "opencode/beam-free");
        assert_eq!(oc_models[2].provider.as_deref(), Some("ollama"));
    }

    #[test]
    fn parses_openai_anthropic_and_ollama_json_payloads() {
        let openai = r#"{"data":[{"id":"gpt-4o-mini","owned_by":"openai"},{"id":"deepseek/deepseek-r1:free"}]}"#;
        let parsed = parse_openai_or_anthropic_models_json(openai, None);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].id, "gpt-4o-mini");

        let anthropic = r#"{"data":[{"id":"claude-sonnet-4-5","display_name":"Claude Sonnet 4.5"}]}"#;
        let parsed_a = parse_openai_or_anthropic_models_json(anthropic, Some("anthropic"));
        assert_eq!(parsed_a.len(), 1);
        assert_eq!(parsed_a[0].name.as_deref(), Some("Claude Sonnet 4.5"));

        let ollama = r#"{"models":[{"name":"llama3.2:latest"}]}"#;
        let parsed_o = parse_openai_or_anthropic_models_json(ollama, Some("ollama"));
        assert_eq!(parsed_o.len(), 1);
        assert_eq!(parsed_o[0].id, "llama3.2:latest");
        assert!(parsed_o[0].tags.contains(&"local".to_string()));
    }
}
