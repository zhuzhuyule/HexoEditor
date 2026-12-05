use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use chrono::Local;
use regex::Regex;
use serde_yaml::Value;
use walkdir::WalkDir;

use crate::error::{AppError, AppResult};
use crate::models::{
    DocumentContent, HexoSiteConfig, PostSummary, RenamePostResult, SiteScanResult, TaxonomyCount,
};
use crate::watcher::normalize_path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SiteEngine {
    Hexo,
    Hugo,
    Markdown,
}

impl SiteEngine {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Hexo => "hexo",
            Self::Hugo => "hugo",
            Self::Markdown => "markdown",
        }
    }
}

const HUGO_TAXONOMY_DIRS: &[&str] = &["categories", "tags", "series", "authors"];
const HUGO_DRAFT_SECTIONS: &[&str] = &["d", "drafts", "_drafts"];
const IGNORED_MARKDOWN_SCAN_DIRS: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "public",
    "resources",
    "themes",
    "vendor",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrontMatterFormat {
    Yaml,
    Toml,
}

#[derive(Debug, Default)]
pub(crate) struct HugoRawConfig {
    pub title: Option<String>,
    pub base_url: Option<String>,
    pub language_code: Option<String>,
    pub theme: Option<String>,
    pub publish_dir: Option<String>,
    pub has_deployment: bool,
}

const HUGO_CONFIG_LAYERS: &[&str] = &[
    "config.yml",
    "config.yaml",
    "config.toml",
    "hugo.yml",
    "hugo.yaml",
    "hugo.toml",
    "config/_default/config.yml",
    "config/_default/config.yaml",
    "config/_default/config.toml",
    "config/_default/hugo.yml",
    "config/_default/hugo.yaml",
    "config/_default/hugo.toml",
];

pub fn detect_site_engine(root: &Path) -> Option<SiteEngine> {
    if root.join("_config.yml").is_file() {
        return Some(SiteEngine::Hexo);
    }
    if HUGO_CONFIG_LAYERS.iter().any(|rel| root.join(rel).is_file()) {
        return Some(SiteEngine::Hugo);
    }
    None
}

pub(crate) fn is_page_bundle_doc(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.eq_ignore_ascii_case("index.md") || n.eq_ignore_ascii_case("index.markdown"))
        .unwrap_or(false)
}

pub(crate) fn is_hugo_page_bundle(path: &Path) -> bool {
    if !is_page_bundle_doc(path) {
        return false;
    }
    let Some(bundle_dir) = path.parent() else {
        return false;
    };
    // Check ancestors for a Hugo site config
    let mut current = bundle_dir.parent();
    for _ in 0..8 {
        let Some(dir) = current else {
            break;
        };
        if detect_site_engine(dir) == Some(SiteEngine::Hugo) {
            return true;
        }
        current = dir.parent();
    }
    // Fallback heuristic if site config is absent in synthetic paths: .../content/<section>/<slug>/index.md
    let mut anc = bundle_dir.parent();
    for _ in 0..4 {
        let Some(dir) = anc else {
            break;
        };
        if dir
            .file_name()
            .and_then(|n| n.to_str())
            .map(|n| n.eq_ignore_ascii_case("content"))
            .unwrap_or(false)
        {
            return true;
        }
        anc = dir.parent();
    }
    false
}

pub fn sanitize_filename_stem(raw: &str) -> String {
    let trimmed = raw.trim();
    let invalid = ['/', '\\', ':', '*', '?', '"', '<', '>', '|', '\n', '\r', '\t'];
    let cleaned: String = trimmed
        .chars()
        .map(|c| if invalid.contains(&c) { '-' } else { c })
        .collect();
    let collapsed = cleaned
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("-")
        .trim_matches(|c| c == '.' || c == '-')
        .to_string();
    collapsed
}

fn file_modified_ms(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn yaml_value_to_string(val: &Value) -> Option<String> {
    match val {
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        Value::Sequence(seq) => seq.first().and_then(yaml_value_to_string),
        _ => None,
    }
}

fn yaml_value_to_string_list(val: &Value) -> Vec<String> {
    let mut out = Vec::new();
    match val {
        Value::String(s) => {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                out.push(trimmed.to_string());
            }
        }
        Value::Number(n) => out.push(n.to_string()),
        Value::Sequence(seq) => {
            for item in seq {
                out.extend(yaml_value_to_string_list(item));
            }
        }
        _ => {}
    }
    out
}

pub fn percent_encode_path_segment(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        let is_unreserved = byte.is_ascii_alphanumeric()
            || matches!(byte, b'-' | b'_' | b'.' | b'~');
        if is_unreserved {
            out.push(*byte as char);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

fn quote_yaml_scalar(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return "\"\"".to_string();
    }
    let lower = trimmed.to_ascii_lowercase();
    let is_reserved = matches!(lower.as_str(), "true" | "false" | "null" | "~" | "yes" | "no");
    let starts_special = trimmed.starts_with(|c: char| {
        matches!(
            c,
            '-' | '?' | ':' | ',' | '[' | ']' | '{' | '}' | '#' | '&' | '*' | '!' | '|' | '>' | '\'' | '"' | '%' | '@' | '`'
        )
    });
    let contains_special = trimmed.contains(':')
        || trimmed.contains('#')
        || trimmed.contains('"')
        || trimmed.contains('\n')
        || trimmed.contains('\r')
        || trimmed.contains('\t');
    let looks_numeric = trimmed.parse::<f64>().is_ok();

    if is_reserved || starts_special || contains_special || looks_numeric || trimmed != value {
        let escaped = value
            .replace('\\', "\\\\")
            .replace('"', "\\\"")
            .replace('\n', "\\n")
            .replace('\r', "\\r");
        format!("\"{}\"", escaped)
    } else {
        value.to_string()
    }
}

fn split_delimited_block(normalized: &str, delimiter: &str) -> Option<(String, String)> {
    let open = format!("{}\n", delimiter);
    let rest = normalized.strip_prefix(&open)?;

    if let Some(after_empty) = rest.strip_prefix(&open) {
        return Some((String::new(), after_empty.to_string()));
    }
    if rest.trim_end_matches([' ', '\t']) == delimiter {
        return Some((String::new(), String::new()));
    }

    let mut offset = 0usize;
    for line in rest.split_inclusive('\n') {
        let trimmed = line.trim_end_matches('\n').trim_end_matches([' ', '\t']);
        if trimmed == delimiter {
            let fm = rest[..offset].trim_end_matches('\n').to_string();
            let body = rest[offset + line.len()..].to_string();
            return Some((fm, body));
        }
        offset += line.len();
    }

    None
}

pub fn split_front_matter(content: &str) -> (Option<String>, String) {
    let normalized = content.strip_prefix('\u{feff}').unwrap_or(content);
    let normalized = normalized.replace("\r\n", "\n");

    match split_delimited_block(&normalized, "---") {
        Some((fm, body)) => (Some(fm), body),
        None => (None, normalized),
    }
}

pub fn split_front_matter_with_format(
    content: &str,
) -> (Option<FrontMatterFormat>, Option<String>, String) {
    let normalized = content.strip_prefix('\u{feff}').unwrap_or(content);
    let normalized = normalized.replace("\r\n", "\n");

    if let Some((fm, body)) = split_delimited_block(&normalized, "---") {
        return (Some(FrontMatterFormat::Yaml), Some(fm), body);
    }
    if let Some((fm, body)) = split_delimited_block(&normalized, "+++") {
        return (Some(FrontMatterFormat::Toml), Some(fm), body);
    }
    (None, None, normalized)
}

fn toml_value_to_string(val: &toml::Value) -> Option<String> {
    match val {
        toml::Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        toml::Value::Datetime(dt) => Some(dt.to_string()),
        toml::Value::Integer(n) => Some(n.to_string()),
        toml::Value::Float(f) => Some(f.to_string()),
        toml::Value::Boolean(b) => Some(b.to_string()),
        toml::Value::Array(arr) => arr.first().and_then(toml_value_to_string),
        _ => None,
    }
}

fn toml_value_to_string_list(val: &toml::Value) -> Vec<String> {
    let mut out = Vec::new();
    match val {
        toml::Value::String(s) => {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                out.push(trimmed.to_string());
            }
        }
        toml::Value::Integer(n) => out.push(n.to_string()),
        toml::Value::Array(arr) => {
            for item in arr {
                out.extend(toml_value_to_string_list(item));
            }
        }
        _ => {}
    }
    out
}

pub(crate) fn read_hugo_config_values(root: &Path) -> HugoRawConfig {
    let mut cfg = HugoRawConfig::default();

    for rel in HUGO_CONFIG_LAYERS {
        let path = root.join(rel);
        if !path.is_file() {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        let is_toml = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("toml"))
            .unwrap_or(false);

        if is_toml {
            let Ok(parsed) = toml::from_str::<toml::Value>(&raw) else {
                continue;
            };
            let Some(table) = parsed.as_table() else {
                continue;
            };
            if let Some(v) = table.get("title").and_then(toml_value_to_string) {
                cfg.title = Some(v);
            }
            if let Some(v) = table
                .get("baseURL")
                .or_else(|| table.get("baseurl"))
                .and_then(toml_value_to_string)
            {
                cfg.base_url = Some(v);
            }
            if let Some(v) = table
                .get("languageCode")
                .or_else(|| table.get("languagecode"))
                .or_else(|| table.get("defaultContentLanguage"))
                .and_then(toml_value_to_string)
            {
                cfg.language_code = Some(v);
            }
            if let Some(v) = table.get("theme").and_then(toml_value_to_string) {
                cfg.theme = Some(v);
            }
            if let Some(v) = table
                .get("publishDir")
                .or_else(|| table.get("publishdir"))
                .and_then(toml_value_to_string)
            {
                cfg.publish_dir = Some(v);
            }
            if table.get("deployment").is_some() {
                cfg.has_deployment = true;
            }
        } else {
            let Ok(parsed) = serde_yaml::from_str::<Value>(&raw) else {
                continue;
            };
            let Some(map) = parsed.as_mapping() else {
                continue;
            };
            let get_ci = |keys: &[&str]| -> Option<String> {
                for key in keys {
                    if let Some(v) = map
                        .get(Value::String((*key).into()))
                        .and_then(yaml_value_to_string)
                    {
                        return Some(v);
                    }
                }
                None
            };
            if let Some(v) = get_ci(&["title"]) {
                cfg.title = Some(v);
            }
            if let Some(v) = get_ci(&["baseURL", "baseurl"]) {
                cfg.base_url = Some(v);
            }
            if let Some(v) = get_ci(&["languageCode", "languagecode", "defaultContentLanguage"]) {
                cfg.language_code = Some(v);
            }
            if let Some(v) = get_ci(&["theme"]) {
                cfg.theme = Some(v);
            }
            if let Some(v) = get_ci(&["publishDir", "publishdir"]) {
                cfg.publish_dir = Some(v);
            }
            if map.get(Value::String("deployment".into())).is_some() {
                cfg.has_deployment = true;
            }
        }
    }

    if ["config/_default/deployment.toml", "config/_default/deployment.yaml", "config/_default/deployment.yml"]
        .iter()
        .any(|rel| root.join(rel).is_file())
    {
        cfg.has_deployment = true;
    }

    cfg
}

pub(crate) fn detect_hugo_deploy_strategy(root: &Path, raw_cfg: &HugoRawConfig) -> &'static str {
    if root.join("deploy.sh").is_file() {
        "script"
    } else if raw_cfg.has_deployment {
        "hugo_deploy"
    } else if root.join(".git").exists() {
        "git_ci"
    } else if root.join("wrangler.toml").is_file() {
        "wrangler"
    } else {
        "build_only"
    }
}

fn resolve_hugo_posts_dir(root: &Path) -> Option<PathBuf> {
    let posts = root.join("content").join("posts");
    if posts.is_dir() {
        return Some(posts);
    }
    let post = root.join("content").join("post");
    if post.is_dir() {
        return Some(post);
    }
    None
}

fn resolve_hugo_draft_section_dir(root: &Path) -> Option<PathBuf> {
    let content = root.join("content");
    for name in HUGO_DRAFT_SECTIONS {
        let candidate = content.join(name);
        if candidate.is_dir() {
            return Some(candidate);
        }
    }
    None
}

fn is_markdown_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("md") || e.eq_ignore_ascii_case("markdown"))
        .unwrap_or(false)
}

fn is_ignored_scan_dir(name: &str) -> bool {
    name.starts_with('.')
        || IGNORED_MARKDOWN_SCAN_DIRS
            .iter()
            .any(|ignored| name.eq_ignore_ascii_case(ignored))
}

fn has_markdown_files_in_dir(root: &Path) -> bool {
    WalkDir::new(root)
        .max_depth(3)
        .into_iter()
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            if entry.file_type().is_dir() {
                if let Some(name) = entry.file_name().to_str() {
                    return !is_ignored_scan_dir(name);
                }
            }
            true
        })
        .filter_map(Result::ok)
        .any(|entry| entry.file_type().is_file() && is_markdown_file(entry.path()))
}

fn read_hexo_source_dir_name(root: &Path) -> String {
    let config_path = root.join("_config.yml");
    if let Ok(raw) = fs::read_to_string(&config_path) {
        if let Ok(Value::Mapping(map)) = serde_yaml::from_str::<Value>(&raw) {
            if let Some(v) = map
                .get(Value::String("source_dir".into()))
                .and_then(yaml_value_to_string)
            {
                return v;
            }
        }
    }
    "source".to_string()
}

pub(crate) fn resolve_site_root_candidate(input: &Path) -> PathBuf {
    if detect_site_engine(input).is_some() || input.join("source").join("_posts").is_dir() {
        return input.to_path_buf();
    }

    let norm_input = normalize_path(input);
    let mut current = input.parent();
    for _ in 0..4 {
        let Some(anc) = current else {
            break;
        };
        let norm_anc = normalize_path(anc);
        match detect_site_engine(anc) {
            Some(SiteEngine::Hugo) => {
                let allowed = ["content", "archetypes", "static"];
                if allowed
                    .iter()
                    .any(|sub| norm_input.starts_with(norm_anc.join(sub)))
                {
                    return anc.to_path_buf();
                }
            }
            Some(SiteEngine::Hexo) => {
                let source_dir = read_hexo_source_dir_name(anc);
                if norm_input.starts_with(norm_anc.join(&source_dir))
                    || norm_input.starts_with(norm_anc.join("scaffolds"))
                {
                    return anc.to_path_buf();
                }
            }
            Some(SiteEngine::Markdown) | None => {
                if anc.join("source").join("_posts").is_dir()
                    && norm_input.starts_with(norm_anc.join("source"))
                {
                    return anc.to_path_buf();
                }
            }
        }
        current = anc.parent();
    }

    // If input has no top-level Markdown files and wraps a single Hexo/Hugo child repo (e.g. ~/blog -> ~/blog/my-blog)
    let has_top_md = fs::read_dir(input)
        .ok()
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .any(|e| e.path().is_file() && is_markdown_file(&e.path()));
    if !has_top_md {
        if let Ok(entries) = fs::read_dir(input) {
            let mut site_children: Vec<PathBuf> = Vec::new();
            for entry in entries.filter_map(Result::ok) {
                let child = entry.path();
                if !child.is_dir() {
                    continue;
                }
                let hidden = child
                    .file_name()
                    .and_then(|n| n.to_str())
                    .map(|n| n.starts_with('.'))
                    .unwrap_or(false);
                if hidden {
                    continue;
                }
                if detect_site_engine(&child).is_some()
                    || child.join("source").join("_posts").is_dir()
                {
                    site_children.push(child);
                }
            }
            if site_children.len() == 1 {
                return site_children.remove(0);
            }
        }
    }

    input.to_path_buf()
}

fn inspect_hugo_site(root: &Path) -> AppResult<HexoSiteConfig> {
    let raw_cfg = read_hugo_config_values(root);
    let deploy_strategy = detect_hugo_deploy_strategy(root, &raw_cfg).to_string();
    let fallback_title = root
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Hugo Site")
        .to_string();
    let title = raw_cfg.title.unwrap_or(fallback_title);
    let has_posts_dir = resolve_hugo_posts_dir(root).is_some() || root.join("content").is_dir();
    let has_drafts_dir = resolve_hugo_draft_section_dir(root).is_some();
    let has_scaffold_post = root.join("archetypes").join("posts.md").is_file()
        || root.join("archetypes").join("post.md").is_file()
        || root.join("archetypes").join("default.md").is_file();

    Ok(HexoSiteConfig {
        engine: SiteEngine::Hugo.as_str().to_string(),
        root_path: root.to_string_lossy().to_string(),
        title,
        subtitle: None,
        author: None,
        language: raw_cfg.language_code,
        url: raw_cfg.base_url,
        root: "/".to_string(),
        permalink: "/posts/:title/".to_string(),
        source_dir: "content".to_string(),
        post_asset_folder: true,
        default_layout: "post".to_string(),
        has_posts_dir,
        has_drafts_dir,
        has_scaffold_post,
        theme: raw_cfg.theme,
        deploy_strategy: Some(deploy_strategy),
    })
}

fn inspect_markdown_dir(root: &Path) -> AppResult<HexoSiteConfig> {
    let title = root
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Markdown Docs")
        .to_string();

    Ok(HexoSiteConfig {
        engine: SiteEngine::Markdown.as_str().to_string(),
        root_path: root.to_string_lossy().to_string(),
        title,
        subtitle: None,
        author: None,
        language: None,
        url: None,
        root: "/".to_string(),
        permalink: ":title/".to_string(),
        source_dir: ".".to_string(),
        post_asset_folder: false,
        default_layout: "doc".to_string(),
        has_posts_dir: true,
        has_drafts_dir: false,
        has_scaffold_post: false,
        theme: None,
        deploy_strategy: None,
    })
}

fn extract_excerpt(body: &str) -> String {
    let mut text = String::new();
    for line in body.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with('#')
            || trimmed.starts_with("```")
            || trimmed.starts_with("![")
            || trimmed.starts_with("---")
            || trimmed.starts_with("<!--")
        {
            continue;
        }
        if !text.is_empty() {
            text.push(' ');
        }
        text.push_str(trimmed);
        if text.chars().count() >= 140 {
            break;
        }
    }
    let truncated: String = text.chars().take(140).collect();
    if text.chars().count() > 140 {
        format!("{}...", truncated.trim_end())
    } else {
        truncated
    }
}

pub fn inspect_hexo_site(root_path: &str) -> AppResult<HexoSiteConfig> {
    let raw_root = PathBuf::from(root_path);
    if !raw_root.is_dir() {
        return Err(AppError::NotFound(format!(
            "Site directory does not exist: {}",
            root_path
        )));
    }

    let root = resolve_site_root_candidate(&raw_root);

    match detect_site_engine(&root) {
        Some(SiteEngine::Hugo) => return inspect_hugo_site(&root),
        Some(SiteEngine::Hexo) => {}
        Some(SiteEngine::Markdown) | None => {
            if !root.join("source").join("_posts").is_dir() {
                if has_markdown_files_in_dir(&root) {
                    return inspect_markdown_dir(&root);
                }
                return Err(AppError::InvalidPath(format!(
                    "Not a valid Hexo or Hugo site (missing _config.yml or hugo.toml/config.toml): {}",
                    root_path
                )));
            }
        }
    }

    let config_path = root.join("_config.yml");
    let mut title = root
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Hexo Site")
        .to_string();
    let mut subtitle = None;
    let mut author = None;
    let mut language = None;
    let mut url = None;
    let mut root_url = "/".to_string();
    let mut permalink = ":year/:month/:day/:title/".to_string();
    let mut source_dir = "source".to_string();
    let mut post_asset_folder = false;
    let mut default_layout = "post".to_string();
    let mut theme = None;

    if config_path.is_file() {
        let raw = fs::read_to_string(&config_path)?;
        let parsed: Value = serde_yaml::from_str(&raw)?;
        if let Some(map) = parsed.as_mapping() {
            if let Some(v) = map.get(Value::String("title".into())).and_then(yaml_value_to_string) {
                title = v;
            }
            subtitle = map
                .get(Value::String("subtitle".into()))
                .and_then(yaml_value_to_string);
            author = map
                .get(Value::String("author".into()))
                .and_then(yaml_value_to_string);
            language = map
                .get(Value::String("language".into()))
                .and_then(yaml_value_to_string);
            url = map
                .get(Value::String("url".into()))
                .and_then(yaml_value_to_string);
            theme = map
                .get(Value::String("theme".into()))
                .and_then(yaml_value_to_string);
            if let Some(v) = map
                .get(Value::String("root".into()))
                .and_then(yaml_value_to_string)
            {
                root_url = v;
            }
            if let Some(v) = map
                .get(Value::String("permalink".into()))
                .and_then(yaml_value_to_string)
            {
                permalink = v;
            }
            if let Some(v) = map
                .get(Value::String("source_dir".into()))
                .and_then(yaml_value_to_string)
            {
                source_dir = v;
            }
            if let Some(v) = map
                .get(Value::String("post_asset_folder".into()))
                .and_then(|v| v.as_bool())
            {
                post_asset_folder = v;
            }
            if let Some(v) = map
                .get(Value::String("default_layout".into()))
                .and_then(yaml_value_to_string)
            {
                default_layout = v;
            }
        }
    }

    let source_path = root.join(&source_dir);
    let has_posts_dir = source_path.join("_posts").is_dir();
    let has_drafts_dir = source_path.join("_drafts").is_dir();
    let has_scaffold_post = root.join("scaffolds").join("post.md").is_file();

    Ok(HexoSiteConfig {
        engine: SiteEngine::Hexo.as_str().to_string(),
        root_path: root.to_string_lossy().to_string(),
        title,
        subtitle,
        author,
        language,
        url,
        root: root_url,
        permalink,
        source_dir,
        post_asset_folder,
        default_layout,
        has_posts_dir,
        has_drafts_dir,
        has_scaffold_post,
        theme,
        deploy_strategy: Some("hexo_deploy".to_string()),
    })
}

struct ParsedFrontMatterFields {
    title: Option<String>,
    date: Option<String>,
    updated: Option<String>,
    tags: Vec<String>,
    categories: Vec<String>,
    is_draft: bool,
}

fn parse_front_matter_fields(
    format: Option<FrontMatterFormat>,
    fm_raw: Option<&str>,
) -> ParsedFrontMatterFields {
    let mut out = ParsedFrontMatterFields {
        title: None,
        date: None,
        updated: None,
        tags: Vec::new(),
        categories: Vec::new(),
        is_draft: false,
    };
    let Some(fm) = fm_raw else {
        return out;
    };

    match format {
        Some(FrontMatterFormat::Yaml) => {
            if let Ok(Value::Mapping(map)) = serde_yaml::from_str::<Value>(fm) {
                out.title = map
                    .get(Value::String("title".into()))
                    .and_then(yaml_value_to_string);
                out.date = map
                    .get(Value::String("date".into()))
                    .and_then(yaml_value_to_string);
                out.updated = map
                    .get(Value::String("updated".into()))
                    .or_else(|| map.get(Value::String("lastmod".into())))
                    .and_then(yaml_value_to_string);
                if let Some(v) = map.get(Value::String("tags".into())) {
                    out.tags = yaml_value_to_string_list(v);
                }
                if let Some(v) = map.get(Value::String("categories".into())) {
                    out.categories = yaml_value_to_string_list(v);
                }
                if let Some(v) = map.get(Value::String("draft".into())) {
                    out.is_draft = v
                        .as_bool()
                        .or_else(|| yaml_value_to_string(v).map(|s| s.eq_ignore_ascii_case("true")))
                        .unwrap_or(false);
                }
            }
        }
        Some(FrontMatterFormat::Toml) => {
            if let Ok(toml::Value::Table(table)) = toml::from_str::<toml::Value>(fm) {
                out.title = table.get("title").and_then(toml_value_to_string);
                out.date = table.get("date").and_then(toml_value_to_string);
                out.updated = table
                    .get("updated")
                    .or_else(|| table.get("lastmod"))
                    .and_then(toml_value_to_string);
                if let Some(v) = table.get("tags") {
                    out.tags = toml_value_to_string_list(v);
                }
                if let Some(v) = table.get("categories") {
                    out.categories = toml_value_to_string_list(v);
                }
                if let Some(v) = table.get("draft") {
                    out.is_draft = v
                        .as_bool()
                        .or_else(|| v.as_str().map(|s| s.trim().eq_ignore_ascii_case("true")))
                        .unwrap_or(false);
                }
            }
        }
        None => {}
    }

    out
}

fn parse_hugo_post_file(
    site_root: &Path,
    file_path: &Path,
    is_bundle: bool,
) -> AppResult<PostSummary> {
    let raw = fs::read_to_string(file_path)?;
    let (format, fm_raw, body) = split_front_matter_with_format(&raw);

    let file_name = file_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_string();
    let slug = if is_bundle {
        file_path
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_string()
    } else {
        file_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_string()
    };
    let relative_path = file_path
        .strip_prefix(site_root)
        .unwrap_or(file_path)
        .to_string_lossy()
        .replace('\\', "/");

    let fields = parse_front_matter_fields(format, fm_raw.as_deref());
    let title = fields.title.unwrap_or_else(|| slug.clone());
    let has_asset_folder = if is_bundle {
        true
    } else {
        file_path
            .parent()
            .map(|p| p.join(&slug).is_dir())
            .unwrap_or(false)
    };

    Ok(PostSummary {
        file_path: file_path.to_string_lossy().to_string(),
        file_name,
        slug,
        relative_path,
        title,
        date: fields.date,
        updated: fields.updated,
        tags: fields.tags,
        categories: fields.categories,
        is_draft: fields.is_draft,
        has_asset_folder,
        excerpt: extract_excerpt(&body),
        modified_ms: file_modified_ms(file_path),
    })
}

fn parse_post_file(
    site_root: &Path,
    file_path: &Path,
    is_draft: bool,
) -> AppResult<PostSummary> {
    let raw = fs::read_to_string(file_path)?;
    let (fm_raw, body) = split_front_matter(&raw);

    let file_name = file_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_string();
    let slug = file_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_string();
    let relative_path = file_path
        .strip_prefix(site_root)
        .unwrap_or(file_path)
        .to_string_lossy()
        .replace('\\', "/");

    let mut title = slug.clone();
    let mut date = None;
    let mut updated = None;
    let mut tags = Vec::new();
    let mut categories = Vec::new();

    if let Some(fm) = fm_raw {
        if let Ok(Value::Mapping(map)) = serde_yaml::from_str::<Value>(&fm) {
            if let Some(v) = map
                .get(Value::String("title".into()))
                .and_then(yaml_value_to_string)
            {
                title = v;
            }
            date = map
                .get(Value::String("date".into()))
                .and_then(yaml_value_to_string);
            updated = map
                .get(Value::String("updated".into()))
                .and_then(yaml_value_to_string);
            if let Some(v) = map.get(Value::String("tags".into())) {
                tags = yaml_value_to_string_list(v);
            }
            if let Some(v) = map.get(Value::String("categories".into())) {
                categories = yaml_value_to_string_list(v);
            }
        }
    }

    let has_asset_folder = file_path
        .parent()
        .map(|p| p.join(&slug).is_dir())
        .unwrap_or(false);

    Ok(PostSummary {
        file_path: file_path.to_string_lossy().to_string(),
        file_name,
        slug,
        relative_path,
        title,
        date,
        updated,
        tags,
        categories,
        is_draft,
        has_asset_folder,
        excerpt: extract_excerpt(&body),
        modified_ms: file_modified_ms(file_path),
    })
}

fn extract_first_h1_heading(body: &str) -> Option<String> {
    for line in body.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("# ") {
            let clean = rest.trim().trim_end_matches('#').trim();
            if !clean.is_empty() {
                return Some(clean.to_string());
            }
        }
    }
    None
}

fn is_hugo_draft_section_path(content_dir: &Path, file_path: &Path) -> bool {
    let Ok(rel) = file_path.strip_prefix(content_dir) else {
        return false;
    };
    let mut comps = rel.components();
    let Some(std::path::Component::Normal(first)) = comps.next() else {
        return false;
    };
    if comps.next().is_none() {
        return false;
    }
    let Some(section) = first.to_str() else {
        return false;
    };
    HUGO_DRAFT_SECTIONS
        .iter()
        .any(|d| section.eq_ignore_ascii_case(d))
}

fn is_hugo_section_root_dir(content_dir: &Path, dir: &Path) -> bool {
    if dir == content_dir {
        return true;
    }
    if dir.join("_index.md").is_file() || dir.join("_index.markdown").is_file() {
        return true;
    }
    if dir.parent() == Some(content_dir) {
        if let Some(name) = dir.file_name().and_then(|n| n.to_str()) {
            if name.eq_ignore_ascii_case("posts")
                || name.eq_ignore_ascii_case("post")
                || HUGO_DRAFT_SECTIONS.iter().any(|d| name.eq_ignore_ascii_case(d))
            {
                return true;
            }
        }
    }
    false
}

fn scan_hugo_posts(root: &Path) -> Vec<PostSummary> {
    let content_dir = root.join("content");
    if !content_dir.is_dir() {
        return Vec::new();
    }

    let md_files: Vec<PathBuf> = WalkDir::new(&content_dir)
        .into_iter()
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            if entry.file_type().is_dir() {
                let Some(name) = entry.file_name().to_str() else {
                    return true;
                };
                if name.starts_with('.') {
                    return false;
                }
                if entry.depth() == 1
                    && HUGO_TAXONOMY_DIRS
                        .iter()
                        .any(|tax| name.eq_ignore_ascii_case(tax))
                {
                    return false;
                }
            }
            true
        })
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_file())
        .map(|e| e.into_path())
        .filter(|p| is_markdown_file(p))
        .collect();

    let mut bundle_dirs: HashSet<PathBuf> = HashSet::new();
    for path in &md_files {
        if is_page_bundle_doc(path) {
            if let Some(parent) = path.parent() {
                if !is_hugo_section_root_dir(&content_dir, parent) {
                    bundle_dirs.insert(parent.to_path_buf());
                }
            }
        }
    }

    let mut posts = Vec::new();
    for path in &md_files {
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default();
        if file_name.eq_ignore_ascii_case("_index.md")
            || file_name.eq_ignore_ascii_case("_index.markdown")
        {
            continue;
        }
        let is_bundle = is_page_bundle_doc(path)
            && path
                .parent()
                .map(|p| bundle_dirs.contains(p))
                .unwrap_or(false);
        if !is_bundle {
            if let Some(parent) = path.parent() {
                if bundle_dirs.contains(parent) {
                    continue;
                }
            }
        }
        if let Ok(mut summary) = parse_hugo_post_file(root, path, is_bundle) {
            if is_hugo_draft_section_path(&content_dir, path) {
                summary.is_draft = true;
            }
            posts.push(summary);
        }
    }
    posts
}

fn scan_markdown_dir_posts(root: &Path) -> Vec<PostSummary> {
    let md_files: Vec<PathBuf> = WalkDir::new(root)
        .into_iter()
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            if entry.file_type().is_dir() {
                if let Some(name) = entry.file_name().to_str() {
                    return !is_ignored_scan_dir(name);
                }
            }
            true
        })
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_file())
        .map(|e| e.into_path())
        .filter(|p| is_markdown_file(p))
        .collect();

    let mut bundle_dirs: HashSet<PathBuf> = HashSet::new();
    for path in &md_files {
        if is_page_bundle_doc(path) {
            if let Some(parent) = path.parent() {
                if parent != root {
                    bundle_dirs.insert(parent.to_path_buf());
                }
            }
        }
    }

    let mut posts = Vec::new();
    for path in &md_files {
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default();
        if file_name.eq_ignore_ascii_case("_index.md")
            || file_name.eq_ignore_ascii_case("_index.markdown")
        {
            continue;
        }
        let is_bundle = is_page_bundle_doc(path) && path.parent() != Some(root);
        if !is_bundle {
            if let Some(parent) = path.parent() {
                if bundle_dirs.contains(parent) {
                    continue;
                }
            }
        }
        if let Ok(mut summary) = parse_hugo_post_file(root, path, is_bundle) {
            if summary.title == summary.slug {
                if let Ok(raw) = fs::read_to_string(path) {
                    let (_, fm_raw, body) = split_front_matter_with_format(&raw);
                    if fm_raw.is_none() {
                        if let Some(h1) = extract_first_h1_heading(&body) {
                            summary.title = h1;
                        }
                    }
                }
            }
            posts.push(summary);
        }
    }
    posts
}

pub fn scan_hexo_site(root_path: &str) -> AppResult<SiteScanResult> {
    let config = inspect_hexo_site(root_path)?;
    let root = PathBuf::from(&config.root_path);
    let source_path = root.join(&config.source_dir);

    let mut posts = Vec::new();
    let mut tag_counts: HashMap<String, usize> = HashMap::new();
    let mut category_counts: HashMap<String, usize> = HashMap::new();

    if config.engine == SiteEngine::Hugo.as_str() {
        posts = scan_hugo_posts(&root);
        for summary in &posts {
            for t in &summary.tags {
                *tag_counts.entry(t.clone()).or_insert(0) += 1;
            }
            for c in &summary.categories {
                *category_counts.entry(c.clone()).or_insert(0) += 1;
            }
        }
    } else if config.engine == SiteEngine::Markdown.as_str() {
        posts = scan_markdown_dir_posts(&root);
        for summary in &posts {
            for t in &summary.tags {
                *tag_counts.entry(t.clone()).or_insert(0) += 1;
            }
            for c in &summary.categories {
                *category_counts.entry(c.clone()).or_insert(0) += 1;
            }
        }
    } else {
        let dirs = [
            (source_path.join("_posts"), false),
            (source_path.join("_drafts"), true),
        ];

        for (dir, is_draft) in dirs {
            if !dir.is_dir() {
                continue;
            }
            for entry in WalkDir::new(&dir).into_iter().filter_map(Result::ok) {
                if !entry.file_type().is_file() {
                    continue;
                }
                let path = entry.path();
                let is_md = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case("md") || e.eq_ignore_ascii_case("markdown"))
                    .unwrap_or(false);
                if !is_md {
                    continue;
                }
                if let Ok(summary) = parse_post_file(&root, path, is_draft) {
                    for t in &summary.tags {
                        *tag_counts.entry(t.clone()).or_insert(0) += 1;
                    }
                    for c in &summary.categories {
                        *category_counts.entry(c.clone()).or_insert(0) += 1;
                    }
                    posts.push(summary);
                }
            }
        }
    }

    posts.sort_by(|a, b| {
        let cmp = b.date.cmp(&a.date);
        if cmp == std::cmp::Ordering::Equal {
            b.modified_ms.cmp(&a.modified_ms)
        } else {
            cmp
        }
    });

    let mut all_tags: Vec<TaxonomyCount> = tag_counts
        .into_iter()
        .map(|(name, count)| TaxonomyCount { name, count })
        .collect();
    all_tags.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.name.cmp(&b.name)));

    let mut all_categories: Vec<TaxonomyCount> = category_counts
        .into_iter()
        .map(|(name, count)| TaxonomyCount { name, count })
        .collect();
    all_categories.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.name.cmp(&b.name)));

    Ok(SiteScanResult {
        config,
        posts,
        all_tags,
        all_categories,
    })
}

pub fn read_document(file_path: &str) -> AppResult<DocumentContent> {
    let path = PathBuf::from(file_path);
    if !path.is_file() {
        return Err(AppError::NotFound(format!("File not found: {}", file_path)));
    }
    let content = fs::read_to_string(&path)?;
    Ok(DocumentContent {
        file_path: path.to_string_lossy().to_string(),
        content,
        modified_ms: file_modified_ms(&path),
    })
}

pub fn write_document(file_path: &str, content: &str) -> AppResult<u64> {
    let path = PathBuf::from(file_path);
    if let Some(parent) = path.parent() {
        if !parent.exists() {
            fs::create_dir_all(parent)?;
        }
    }
    fs::write(&path, content)?;
    Ok(file_modified_ms(&path))
}

fn inject_yaml_list_field(fm: &str, key: &str, values: &[String]) -> String {
    if values.is_empty() {
        return fm.to_string();
    }
    let list_block = values
        .iter()
        .map(|v| format!("  - {}", quote_yaml_scalar(v)))
        .collect::<Vec<_>>()
        .join("\n");

    let mut lines: Vec<String> = Vec::new();
    let mut replaced = false;
    let key_prefix = format!("{}:", key);

    for line in fm.lines() {
        let trimmed = line.trim();
        if !replaced
            && (trimmed == key_prefix
                || trimmed == format!("{} []", key_prefix)
                || trimmed == format!("{} null", key_prefix))
        {
            lines.push(key_prefix.clone());
            lines.push(list_block.clone());
            replaced = true;
        } else {
            lines.push(line.to_string());
        }
    }

    if !replaced {
        lines.push(key_prefix);
        lines.push(list_block);
    }

    lines.join("\n")
}

fn render_scaffold(
    root: &Path,
    title: &str,
    is_draft: bool,
    tags: &[String],
    categories: &[String],
) -> String {
    let now = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
    let layout = if is_draft { "draft" } else { "post" };

    let scaffold_candidate = if is_draft {
        let draft_scaffold = root.join("scaffolds").join("draft.md");
        if draft_scaffold.is_file() {
            Some(draft_scaffold)
        } else {
            let post_scaffold = root.join("scaffolds").join("post.md");
            if post_scaffold.is_file() {
                Some(post_scaffold)
            } else {
                None
            }
        }
    } else {
        let post_scaffold = root.join("scaffolds").join("post.md");
        if post_scaffold.is_file() {
            Some(post_scaffold)
        } else {
            None
        }
    };

    let escaped_title = quote_yaml_scalar(title);

    let rendered = if let Some(scaffold_path) = scaffold_candidate {
        let raw = fs::read_to_string(scaffold_path)
            .unwrap_or_default()
            .replace("\r\n", "\n");
        let replaced = raw
            .replace("{{ title }}", &escaped_title)
            .replace("{{title}}", &escaped_title)
            .replace("{{ date }}", &now)
            .replace("{{date}}", &now)
            .replace("{{ layout }}", layout)
            .replace("{{layout}}", layout);

        let trimmed = replaced.trim_start();
        if trimmed.starts_with("---") {
            trimmed.to_string()
        } else {
            format!("---\n{}\n", trimmed)
        }
    } else {
        format!(
            "---\ntitle: {}\ndate: {}\ntags:\ncategories:\n---\n\n",
            escaped_title, now
        )
    };

    let mut final_doc = if let (Some(fm), body) = split_front_matter(&rendered) {
        let fm = inject_yaml_list_field(&fm, "tags", tags);
        let fm = inject_yaml_list_field(&fm, "categories", categories);
        format!("---\n{}\n---\n{}", fm, body)
    } else {
        rendered
    };

    if !final_doc.ends_with('\n') {
        final_doc.push('\n');
    }
    final_doc
}

fn render_hugo_post_doc(
    title: &str,
    is_draft: bool,
    omit_draft_field: bool,
    tags: &[String],
    categories: &[String],
) -> String {
    let now = Local::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let escaped_title = quote_yaml_scalar(title);
    let base_fm = if omit_draft_field {
        format!("title: {}\ndate: {}", escaped_title, now)
    } else {
        format!(
            "title: {}\ndate: {}\ndraft: {}",
            escaped_title, now, is_draft
        )
    };
    let fm = inject_yaml_list_field(&base_fm, "categories", categories);
    let fm = inject_yaml_list_field(&fm, "tags", tags);
    format!("---\n{}\n---\n\n", fm)
}

fn resolve_desired_stem(title: &str, slug_override: Option<&str>) -> String {
    if let Some(custom) = slug_override {
        let s = sanitize_filename_stem(custom);
        if !s.is_empty() {
            return s;
        }
    }
    let s = sanitize_filename_stem(title);
    if s.is_empty() {
        format!("untitled-{}", Local::now().format("%Y%m%d-%H%M%S"))
    } else {
        s
    }
}

fn create_hugo_post(
    root: &Path,
    title: &str,
    slug_override: Option<&str>,
    is_draft: bool,
    tags: Vec<String>,
    categories: Vec<String>,
) -> AppResult<PostSummary> {
    let draft_section_dir = if is_draft {
        resolve_hugo_draft_section_dir(root)
    } else {
        None
    };
    let use_section_draft = draft_section_dir.is_some();
    let target_base = draft_section_dir
        .or_else(|| resolve_hugo_posts_dir(root))
        .unwrap_or_else(|| root.join("content").join("posts"));
    fs::create_dir_all(&target_base)?;

    let base_stem = resolve_desired_stem(title, slug_override);

    let mut slug = base_stem.clone();
    let mut counter = 2usize;
    while target_base.join(&slug).exists() || target_base.join(format!("{}.md", slug)).exists() {
        slug = format!("{}-{}", base_stem, counter);
        counter += 1;
    }

    let bundle_dir = target_base.join(&slug);
    fs::create_dir_all(&bundle_dir)?;
    let file_path = bundle_dir.join("index.md");
    let content = render_hugo_post_doc(
        title.trim(),
        is_draft,
        use_section_draft,
        &tags,
        &categories,
    );
    fs::write(&file_path, content)?;

    let mut summary = parse_hugo_post_file(root, &file_path, true)?;
    if use_section_draft {
        summary.is_draft = true;
    }
    Ok(summary)
}

fn create_markdown_dir_post(
    root: &Path,
    title: &str,
    slug_override: Option<&str>,
    is_draft: bool,
    tags: Vec<String>,
    categories: Vec<String>,
) -> AppResult<PostSummary> {
    fs::create_dir_all(root)?;
    let base_stem = resolve_desired_stem(title, slug_override);
    let mut stem = base_stem.clone();
    let mut counter = 2usize;
    while root.join(format!("{}.md", stem)).exists() || root.join(&stem).exists() {
        stem = format!("{}-{}", base_stem, counter);
        counter += 1;
    }

    let file_path = root.join(format!("{}.md", stem));
    let content = render_hugo_post_doc(title.trim(), is_draft, !is_draft, &tags, &categories);
    fs::write(&file_path, content)?;
    parse_hugo_post_file(root, &file_path, false)
}

pub fn create_hexo_post_with_slug(
    root_path: &str,
    title: &str,
    slug_override: Option<&str>,
    is_draft: bool,
    tags: Vec<String>,
    categories: Vec<String>,
) -> AppResult<PostSummary> {
    let config = inspect_hexo_site(root_path)?;
    let root = PathBuf::from(&config.root_path);
    if config.engine == SiteEngine::Hugo.as_str() {
        return create_hugo_post(&root, title, slug_override, is_draft, tags, categories);
    }
    if config.engine == SiteEngine::Markdown.as_str() {
        return create_markdown_dir_post(&root, title, slug_override, is_draft, tags, categories);
    }

    let target_dir = root
        .join(&config.source_dir)
        .join(if is_draft { "_drafts" } else { "_posts" });
    fs::create_dir_all(&target_dir)?;

    let base_stem = resolve_desired_stem(title, slug_override);

    let mut stem = base_stem.clone();
    let mut counter = 2usize;
    while target_dir.join(format!("{}.md", stem)).exists() {
        stem = format!("{}-{}", base_stem, counter);
        counter += 1;
    }

    let file_path = target_dir.join(format!("{}.md", stem));
    let content = render_scaffold(&root, title.trim(), is_draft, &tags, &categories);
    fs::write(&file_path, content)?;

    if config.post_asset_folder {
        let asset_dir = target_dir.join(&stem);
        let _ = fs::create_dir_all(asset_dir);
    }

    parse_post_file(&root, &file_path, is_draft)
}

#[cfg(test)]
pub fn create_hexo_post(
    root_path: &str,
    title: &str,
    is_draft: bool,
    tags: Vec<String>,
    categories: Vec<String>,
) -> AppResult<PostSummary> {
    create_hexo_post_with_slug(root_path, title, None, is_draft, tags, categories)
}

fn update_draft_in_front_matter(content: &str, next_draft: bool) -> String {
    let (format, fm_opt, body) = split_front_matter_with_format(content);
    match (format, fm_opt) {
        (Some(FrontMatterFormat::Yaml), Some(fm)) => {
            let re = Regex::new(r"(?m)^([ \t]*draft\s*:[ \t]*).*$").expect("valid yaml draft regex");
            let updated_fm = if re.is_match(&fm) {
                re.replace(&fm, format!("${{1}}{}", next_draft)).into_owned()
            } else if fm.trim().is_empty() {
                format!("draft: {}", next_draft)
            } else {
                format!("{}\ndraft: {}", fm.trim_end_matches('\n'), next_draft)
            };
            format!("---\n{}\n---\n{}", updated_fm, body)
        }
        (Some(FrontMatterFormat::Toml), Some(fm)) => {
            let re = Regex::new(r"(?m)^([ \t]*draft\s*=[ \t]*).*$").expect("valid toml draft regex");
            let updated_fm = if re.is_match(&fm) {
                re.replace(&fm, format!("${{1}}{}", next_draft)).into_owned()
            } else if fm.trim().is_empty() {
                format!("draft = {}", next_draft)
            } else {
                format!("{}\ndraft = {}", fm.trim_end_matches('\n'), next_draft)
            };
            format!("+++\n{}\n+++\n{}", updated_fm, body)
        }
        _ => format!("---\ndraft: {}\n---\n\n{}", next_draft, body),
    }
}

fn move_hugo_entry_between_sections(
    root: &Path,
    src: &Path,
    src_section_dir: &Path,
    dst_section_dir: &Path,
    target_is_draft: bool,
    clear_fm_draft: bool,
) -> AppResult<PostSummary> {
    fs::create_dir_all(dst_section_dir)?;
    let norm_src_section = normalize_path(src_section_dir);
    let is_bundle = is_page_bundle_doc(src)
        && src
            .parent()
            .map(|p| normalize_path(p) != norm_src_section)
            .unwrap_or(false);

    if is_bundle {
        let src_bundle = src
            .parent()
            .ok_or_else(|| AppError::InvalidPath("Bundle has no parent directory".into()))?;
        let bundle_name = src_bundle
            .file_name()
            .ok_or_else(|| AppError::InvalidPath("Invalid bundle directory name".into()))?;
        let file_name = src
            .file_name()
            .ok_or_else(|| AppError::InvalidPath("Invalid post filename".into()))?;
        let dst_bundle = dst_section_dir.join(bundle_name);
        if dst_bundle.exists() {
            return Err(AppError::AlreadyExists(format!(
                "Target post bundle already exists: {}",
                dst_bundle.display()
            )));
        }
        fs::rename(src_bundle, &dst_bundle)?;
        let dst_file = dst_bundle.join(file_name);
        if clear_fm_draft {
            if let Ok(raw) = fs::read_to_string(&dst_file) {
                let updated = update_draft_in_front_matter(&raw, false);
                let _ = fs::write(&dst_file, updated);
            }
        }
        let mut summary = parse_hugo_post_file(root, &dst_file, true)?;
        summary.is_draft = target_is_draft;
        return Ok(summary);
    }

    let file_name = src
        .file_name()
        .ok_or_else(|| AppError::InvalidPath("Invalid post filename".into()))?;
    let stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_string();
    let dst_file = dst_section_dir.join(file_name);
    if dst_file.exists() {
        return Err(AppError::AlreadyExists(format!(
            "Target post already exists: {}",
            dst_file.display()
        )));
    }
    fs::rename(src, &dst_file)?;
    if !stem.is_empty() {
        if let Some(src_parent) = src.parent() {
            let src_assets = src_parent.join(&stem);
            if src_assets.is_dir() {
                let dst_assets = dst_section_dir.join(&stem);
                if !dst_assets.exists() {
                    let _ = fs::rename(src_assets, dst_assets);
                }
            }
        }
    }
    if clear_fm_draft {
        if let Ok(raw) = fs::read_to_string(&dst_file) {
            let updated = update_draft_in_front_matter(&raw, false);
            let _ = fs::write(&dst_file, updated);
        }
    }
    let mut summary = parse_hugo_post_file(root, &dst_file, false)?;
    summary.is_draft = target_is_draft;
    Ok(summary)
}

fn toggle_hugo_draft(root: &Path, src: &Path) -> AppResult<PostSummary> {
    let raw = fs::read_to_string(src)?;
    let (format, fm_raw, _) = split_front_matter_with_format(&raw);
    let fields = parse_front_matter_fields(format, fm_raw.as_deref());

    if let Some(draft_dir) = resolve_hugo_draft_section_dir(root) {
        let posts_dir = resolve_hugo_posts_dir(root)
            .unwrap_or_else(|| root.join("content").join("posts"));
        let norm_src = normalize_path(src);
        let norm_draft = normalize_path(&draft_dir);
        let norm_posts = normalize_path(&posts_dir);

        if norm_src.starts_with(&norm_draft) {
            return move_hugo_entry_between_sections(
                root,
                src,
                &draft_dir,
                &posts_dir,
                false,
                fields.is_draft,
            );
        }
        if !fields.is_draft && norm_src.starts_with(&norm_posts) {
            return move_hugo_entry_between_sections(
                root,
                src,
                &posts_dir,
                &draft_dir,
                true,
                false,
            );
        }
    }

    let next_draft = !fields.is_draft;
    let updated = update_draft_in_front_matter(&raw, next_draft);
    fs::write(src, updated)?;

    let content_dir = root.join("content");
    let is_bundle = is_page_bundle_doc(src)
        && src
            .parent()
            .map(|p| !is_hugo_section_root_dir(&content_dir, p))
            .unwrap_or_else(|| is_hugo_page_bundle(src));
    parse_hugo_post_file(root, src, is_bundle)
}

pub fn toggle_post_draft(root_path: &str, file_path: &str) -> AppResult<PostSummary> {
    let config = inspect_hexo_site(root_path)?;
    let root = PathBuf::from(&config.root_path);
    let src = PathBuf::from(file_path);
    if !src.is_file() {
        return Err(AppError::NotFound(format!("Post not found: {}", file_path)));
    }

    if config.engine == SiteEngine::Hugo.as_str()
        || config.engine == SiteEngine::Markdown.as_str()
    {
        return toggle_hugo_draft(&root, &src);
    }

    let source_dir = root.join(&config.source_dir);
    let posts_dir = source_dir.join("_posts");
    let drafts_dir = source_dir.join("_drafts");

    let norm_src = normalize_path(&src);
    let norm_posts = normalize_path(&posts_dir);
    let norm_drafts = normalize_path(&drafts_dir);

    let is_currently_draft = if norm_src.starts_with(&norm_drafts) {
        true
    } else if norm_src.starts_with(&norm_posts) {
        false
    } else {
        return Err(AppError::InvalidPath(format!(
            "File is not inside _posts or _drafts: {}",
            file_path
        )));
    };

    let target_dir = if is_currently_draft {
        &posts_dir
    } else {
        &drafts_dir
    };
    fs::create_dir_all(target_dir)?;

    let file_name = src
        .file_name()
        .ok_or_else(|| AppError::InvalidPath("Invalid post filename".into()))?;
    let stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or_else(|| AppError::InvalidPath("Invalid post stem".into()))?
        .to_string();

    let dst = target_dir.join(file_name);
    if dst.exists() {
        return Err(AppError::AlreadyExists(format!(
            "Target post already exists: {}",
            dst.display()
        )));
    }

    fs::rename(&src, &dst)?;

    // Move sibling asset folder if present
    if let Some(src_parent) = src.parent() {
        let src_assets = src_parent.join(&stem);
        if src_assets.is_dir() {
            let dst_assets = target_dir.join(&stem);
            if !dst_assets.exists() {
                let _ = fs::rename(src_assets, dst_assets);
            }
        }
    }

    parse_post_file(&root, &dst, !is_currently_draft)
}

pub fn delete_post(file_path: &str, delete_asset_folder: bool) -> AppResult<()> {
    let path = PathBuf::from(file_path);
    if !path.is_file() {
        return Err(AppError::NotFound(format!("File not found: {}", file_path)));
    }

    if is_hugo_page_bundle(&path) {
        if delete_asset_folder {
            if let Some(bundle_dir) = path.parent() {
                fs::remove_dir_all(bundle_dir)?;
                return Ok(());
            }
        }
        fs::remove_file(&path)?;
        return Ok(());
    }

    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .map(String::from);
    let parent = path.parent().map(Path::to_path_buf);

    fs::remove_file(&path)?;

    if delete_asset_folder {
        if let (Some(p), Some(s)) = (parent, stem) {
            let assets = p.join(s);
            if assets.is_dir() {
                let _ = fs::remove_dir_all(assets);
            }
        }
    }
    Ok(())
}

pub fn rewrite_asset_folder_refs(content: &str, old_stem: &str, new_stem: &str) -> String {
    if old_stem == new_stem || old_stem.is_empty() || new_stem.is_empty() {
        return content.to_string();
    }

    let encoded_old = percent_encode_path_segment(old_stem);
    let stem_alternation = if encoded_old != old_stem {
        format!(
            "(?:{}|{})",
            regex::escape(old_stem),
            regex::escape(&encoded_old)
        )
    } else {
        regex::escape(old_stem)
    };

    // Match markdown image links ![alt](prefix + old_stem/file) and HTML <img ... src="prefix + old_stem/file">
    let md_pattern = format!(
        r#"(!\[[^\]]*\]\(\s*(?:<)?)(\./|/|(?:\.\./)*images/|/images/)?{}(/[^)\n>]+)"#,
        stem_alternation
    );
    let html_pattern = format!(
        r#"(<img\b[^>]*\bsrc=["'])(\./|/|(?:\.\./)*images/|/images/)?{}(/[^"']+)"#,
        stem_alternation
    );

    let mut result = content.to_string();
    if let Ok(re) = Regex::new(&md_pattern) {
        result = re
            .replace_all(&result, |caps: &regex::Captures| {
                let prefix_open = caps.get(1).map(|m| m.as_str()).unwrap_or("");
                let path_prefix = caps.get(2).map(|m| m.as_str()).unwrap_or("");
                let rest = caps.get(3).map(|m| m.as_str()).unwrap_or("");
                format!("{}{}{}{}", prefix_open, path_prefix, new_stem, rest)
            })
            .into_owned();
    }
    if let Ok(re) = Regex::new(&html_pattern) {
        result = re
            .replace_all(&result, |caps: &regex::Captures| {
                let prefix_open = caps.get(1).map(|m| m.as_str()).unwrap_or("");
                let path_prefix = caps.get(2).map(|m| m.as_str()).unwrap_or("");
                let rest = caps.get(3).map(|m| m.as_str()).unwrap_or("");
                format!("{}{}{}{}", prefix_open, path_prefix, new_stem, rest)
            })
            .into_owned();
    }

    result
}

fn rename_hugo_page_bundle(
    old_path: &Path,
    new_slug: &str,
    current_content: &str,
) -> AppResult<RenamePostResult> {
    let old_bundle_dir = old_path
        .parent()
        .ok_or_else(|| AppError::InvalidPath("File has no parent directory".into()))?;
    let bundle_parent = old_bundle_dir
        .parent()
        .ok_or_else(|| AppError::InvalidPath("Bundle directory has no parent".into()))?;
    let old_slug = old_bundle_dir
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| AppError::InvalidPath("Invalid bundle directory name".into()))?
        .to_string();
    let file_name = old_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("index.md");

    if old_slug == new_slug {
        fs::write(old_path, current_content)?;
        return Ok(RenamePostResult {
            old_file_path: old_path.to_string_lossy().to_string(),
            new_file_path: old_path.to_string_lossy().to_string(),
            new_slug: new_slug.to_string(),
            renamed_asset_dirs: Vec::new(),
            updated_content: current_content.to_string(),
        });
    }

    let new_bundle_dir = bundle_parent.join(new_slug);
    let same_case_insensitive = old_slug.eq_ignore_ascii_case(new_slug);
    if !same_case_insensitive && new_bundle_dir.exists() {
        return Err(AppError::AlreadyExists(format!(
            "Target bundle already exists: {}",
            new_bundle_dir.display()
        )));
    }

    fs::rename(old_bundle_dir, &new_bundle_dir)?;
    let new_file_path = new_bundle_dir.join(file_name);
    if let Err(err) = fs::write(&new_file_path, current_content) {
        let _ = fs::rename(&new_bundle_dir, old_bundle_dir);
        return Err(err.into());
    }

    Ok(RenamePostResult {
        old_file_path: old_path.to_string_lossy().to_string(),
        new_file_path: new_file_path.to_string_lossy().to_string(),
        new_slug: new_slug.to_string(),
        renamed_asset_dirs: vec![new_bundle_dir.to_string_lossy().to_string()],
        updated_content: current_content.to_string(),
    })
}

pub fn rename_post_with_assets(
    site_root: Option<&str>,
    old_file_path: &str,
    new_title_or_slug: &str,
    current_content: &str,
) -> AppResult<RenamePostResult> {
    let old_path = PathBuf::from(old_file_path);
    if !old_path.is_file() {
        return Err(AppError::NotFound(format!(
            "Source file not found: {}",
            old_file_path
        )));
    }

    let new_slug = sanitize_filename_stem(new_title_or_slug);
    if new_slug.is_empty() {
        return Err(AppError::InvalidInput(
            "New filename cannot be empty".into(),
        ));
    }

    let is_hugo_site = site_root
        .and_then(|r| detect_site_engine(Path::new(r)))
        == Some(SiteEngine::Hugo);
    if is_page_bundle_doc(&old_path) && (is_hugo_site || is_hugo_page_bundle(&old_path)) {
        return rename_hugo_page_bundle(&old_path, &new_slug, current_content);
    }

    let parent = old_path
        .parent()
        .ok_or_else(|| AppError::InvalidPath("File has no parent directory".into()))?;
    let old_stem = old_path
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or_else(|| AppError::InvalidPath("Invalid file stem".into()))?
        .to_string();
    let ext = old_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("md");

    let new_path = parent.join(format!("{}.{}", new_slug, ext));
    if old_stem == new_slug {
        fs::write(&old_path, current_content)?;
        return Ok(RenamePostResult {
            old_file_path: old_path.to_string_lossy().to_string(),
            new_file_path: old_path.to_string_lossy().to_string(),
            new_slug,
            renamed_asset_dirs: Vec::new(),
            updated_content: current_content.to_string(),
        });
    }

    let same_case_insensitive = old_stem.eq_ignore_ascii_case(&new_slug);
    if !same_case_insensitive && new_path.exists() {
        return Err(AppError::AlreadyExists(format!(
            "Target file already exists: {}",
            new_path.display()
        )));
    }

    let mut renamed_pairs: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut renamed_asset_dirs = Vec::new();

    // 1. Rename sibling post_asset_folder directory if present
    let old_sibling_assets = parent.join(&old_stem);
    let new_sibling_assets = parent.join(&new_slug);
    if old_sibling_assets.is_dir() && (same_case_insensitive || !new_sibling_assets.exists()) {
        fs::rename(&old_sibling_assets, &new_sibling_assets)?;
        renamed_pairs.push((old_sibling_assets, new_sibling_assets.clone()));
        renamed_asset_dirs.push(new_sibling_assets.to_string_lossy().to_string());
    }

    // 2. Rename <source_dir>/images/<old_stem> directory if present (Hexo)
    if let Some(root_str) = site_root {
        if !is_hugo_site {
            let source_dir = inspect_hexo_site(root_str)
                .map(|c| c.source_dir)
                .unwrap_or_else(|_| "source".to_string());
            let images_base = PathBuf::from(root_str).join(source_dir).join("images");
            let old_images_dir = images_base.join(&old_stem);
            let new_images_dir = images_base.join(&new_slug);
            if old_images_dir.is_dir() && (same_case_insensitive || !new_images_dir.exists()) {
                if let Err(err) = fs::rename(&old_images_dir, &new_images_dir) {
                    for (old_d, new_d) in renamed_pairs.iter().rev() {
                        let _ = fs::rename(new_d, old_d);
                    }
                    return Err(err.into());
                }
                renamed_pairs.push((old_images_dir, new_images_dir.clone()));
                renamed_asset_dirs.push(new_images_dir.to_string_lossy().to_string());
            }
        }
    }

    // 3. Rewrite markdown image references and rename file (roll back dirs on failure)
    let updated_content = rewrite_asset_folder_refs(current_content, &old_stem, &new_slug);
    if let Err(err) = fs::rename(&old_path, &new_path) {
        for (old_d, new_d) in renamed_pairs.iter().rev() {
            let _ = fs::rename(new_d, old_d);
        }
        return Err(err.into());
    }
    if let Err(err) = fs::write(&new_path, &updated_content) {
        let _ = fs::rename(&new_path, &old_path);
        for (old_d, new_d) in renamed_pairs.iter().rev() {
            let _ = fs::rename(new_d, old_d);
        }
        return Err(err.into());
    }

    Ok(RenamePostResult {
        old_file_path: old_path.to_string_lossy().to_string(),
        new_file_path: new_path.to_string_lossy().to_string(),
        new_slug,
        renamed_asset_dirs,
        updated_content,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn create_mock_site() -> TempDir {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        fs::write(
            root.join("_config.yml"),
            "title: My Hexo Blog\nsubtitle: Notes\nauthor: Zac\nsource_dir: source\npost_asset_folder: true\n",
        )
        .unwrap();
        fs::create_dir_all(root.join("source/_posts")).unwrap();
        fs::create_dir_all(root.join("source/_drafts")).unwrap();
        fs::create_dir_all(root.join("scaffolds")).unwrap();
        fs::write(
            root.join("scaffolds/post.md"),
            "---\ntitle: {{ title }}\ndate: {{ date }}\ntags:\ncategories:\n---\n",
        )
        .unwrap();
        dir
    }

    #[test]
    fn test_inspect_and_scan_hexo_site() {
        let site = create_mock_site();
        let root = site.path();
        fs::write(
            root.join("source/_posts/hello-world.md"),
            "---\ntitle: Hello Hexo\ndate: 2026-01-02 10:00:00\ntags:\n  - Rust\n  - Tauri\ncategories:\n  - Tech\n---\n\nBody paragraph here.\n",
        )
        .unwrap();
        fs::write(
            root.join("source/_drafts/wip-idea.md"),
            "---\ntitle: Draft Idea\ntags: [Rust]\ncategories: Notes\n---\n\nDraft text.\n",
        )
        .unwrap();

        let scan = scan_hexo_site(root.to_str().unwrap()).unwrap();
        assert_eq!(scan.config.title, "My Hexo Blog");
        assert!(scan.config.post_asset_folder);
        assert_eq!(scan.posts.len(), 2);
        assert_eq!(scan.all_tags[0].name, "Rust");
        assert_eq!(scan.all_tags[0].count, 2);
        assert_eq!(scan.all_categories.len(), 2);
    }

    #[test]
    fn test_create_post_and_toggle_draft() {
        let site = create_mock_site();
        let root_str = site.path().to_str().unwrap();

        let created = create_hexo_post(
            root_str,
            "My New Guide",
            true,
            vec!["Hexo".into()],
            vec!["Guide".into()],
        )
        .unwrap();
        assert!(created.is_draft);
        assert!(Path::new(&created.file_path).exists());
        assert!(created.has_asset_folder);

        let published = toggle_post_draft(root_str, &created.file_path).unwrap();
        assert!(!published.is_draft);
        assert!(Path::new(&published.file_path).exists());
        assert!(!Path::new(&created.file_path).exists());
        assert!(published.has_asset_folder);
    }

    #[test]
    fn test_rename_post_with_assets_updates_dirs_and_refs() {
        let site = create_mock_site();
        let root = site.path();
        let post_path = root.join("source/_posts/old-post.md");
        let asset_dir = root.join("source/_posts/old-post");
        let images_dir = root.join("source/images/old-post");
        fs::create_dir_all(&asset_dir).unwrap();
        fs::create_dir_all(&images_dir).unwrap();
        fs::write(asset_dir.join("pic.png"), b"png").unwrap();
        fs::write(images_dir.join("banner.jpg"), b"jpg").unwrap();

        let content = "---\ntitle: New Post Name\n---\n\n![a](old-post/pic.png)\n![b](./old-post/pic.png)\n![c](/images/old-post/banner.jpg)\n<img src=\"old-post/pic.png\" />\n";
        fs::write(&post_path, content).unwrap();

        let renamed = rename_post_with_assets(
            Some(root.to_str().unwrap()),
            post_path.to_str().unwrap(),
            "New Post Name",
            content,
        )
        .unwrap();

        assert_eq!(renamed.new_slug, "New-Post-Name");
        assert!(Path::new(&renamed.new_file_path).is_file());
        assert!(!post_path.exists());
        assert!(root.join("source/_posts/New-Post-Name/pic.png").is_file());
        assert!(root.join("source/images/New-Post-Name/banner.jpg").is_file());
        assert!(renamed.updated_content.contains("![a](New-Post-Name/pic.png)"));
        assert!(renamed.updated_content.contains("![b](./New-Post-Name/pic.png)"));
        assert!(renamed.updated_content.contains("![c](/images/New-Post-Name/banner.jpg)"));
        assert!(renamed.updated_content.contains("<img src=\"New-Post-Name/pic.png\" />"));
    }

    #[test]
    fn test_sanitize_filename_stem() {
        assert_eq!(sanitize_filename_stem("  Hello: World / Test?  "), "Hello--World---Test");
        assert_eq!(sanitize_filename_stem("我的 Hexo 笔记"), "我的-Hexo-笔记");
    }

    #[test]
    fn test_inspect_invalid_site_returns_error() {
        let dir = TempDir::new().unwrap();
        let err = inspect_hexo_site(dir.path().to_str().unwrap());
        assert!(err.is_err());
    }

    #[test]
    fn test_create_duplicate_post_auto_suffixes_and_rename_collision_errors() {
        let site = create_mock_site();
        let root_str = site.path().to_str().unwrap();

        let p1 = create_hexo_post(root_str, "Same Title", false, vec![], vec![]).unwrap();
        let p2 = create_hexo_post(root_str, "Same Title", false, vec![], vec![]).unwrap();
        assert_eq!(p1.slug, "Same-Title");
        assert_eq!(p2.slug, "Same-Title-2");

        // Renaming p2 onto existing p1 should return AlreadyExists error
        let collision = rename_post_with_assets(
            Some(root_str),
            &p2.file_path,
            "Same Title",
            "---\ntitle: Same Title\n---\n",
        );
        assert!(matches!(collision, Err(AppError::AlreadyExists(_))));
    }

    #[test]
    fn test_scaffold_with_body_hr_and_special_yaml_chars() {
        let site = create_mock_site();
        let root = site.path();
        fs::write(
            root.join("scaffolds/post.md"),
            "---\r\ntitle: {{ title }}\r\ndate: {{ date }}\r\ntags: []\r\n---\r\n\r\nIntro\r\n\r\n---\r\n\r\nSection 2\r\n",
        )
        .unwrap();

        let created = create_hexo_post(
            root.to_str().unwrap(),
            "Rust: 2026 #Guide",
            false,
            vec!["C++: 20".into(), "true".into()],
            vec!["Tech: Systems".into()],
        )
        .unwrap();

        assert_eq!(created.title, "Rust: 2026 #Guide");
        assert_eq!(created.tags, vec!["C++: 20", "true"]);
        assert_eq!(created.categories, vec!["Tech: Systems"]);

        let raw = fs::read_to_string(&created.file_path).unwrap();
        let (fm, body) = split_front_matter(&raw);
        assert!(fm.is_some());
        assert!(body.contains("Intro"));
        assert!(body.contains("\n---\n"));
        assert!(body.contains("Section 2"));
        assert!(!body.contains("tags:"));
        assert!(!body.contains("categories:"));
    }

    #[test]
    fn test_rewrite_asset_folder_refs_percent_encoded_cjk() {
        let encoded_stem = percent_encode_path_segment("我的文章");
        let md = format!(
            "![raw](我的文章/a.png)\n![enc]({}/b.png)\n<img src=\"/images/{}/c.jpg\" />\n",
            encoded_stem, encoded_stem
        );
        let rewritten = rewrite_asset_folder_refs(&md, "我的文章", "新标题");
        assert!(rewritten.contains("![raw](新标题/a.png)"));
        assert!(rewritten.contains("![enc](新标题/b.png)"));
        assert!(rewritten.contains("<img src=\"/images/新标题/c.jpg\" />"));
    }

    #[test]
    fn test_split_front_matter_empty_block_and_toggle_draft_guard() {
        let (fm, body) = split_front_matter("---\n---\nHello body\n");
        assert_eq!(fm.as_deref(), Some(""));
        assert_eq!(body, "Hello body\n");

        let site = create_mock_site();
        let outside = site.path().join("source/about.md");
        fs::write(&outside, "# About").unwrap();
        let err = toggle_post_draft(site.path().to_str().unwrap(), outside.to_str().unwrap());
        assert!(matches!(err, Err(AppError::InvalidPath(_))));
    }

    fn create_mock_hugo_site() -> TempDir {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        fs::write(
            root.join("hugo.toml"),
            "baseURL = \"https://example.org/\"\nlanguageCode = \"en-US\"\ntitle = \"Root Title\"\ntheme = \"base\"\n",
        )
        .unwrap();
        fs::create_dir_all(root.join("config/_default")).unwrap();
        fs::write(
            root.join("config/_default/hugo.toml"),
            "baseURL = 'https://blog.ause.cc/'\nlanguageCode = 'zh-CN'\ntitle = 'Zac Hugo'\ntheme = \"lowkey\"\n",
        )
        .unwrap();
        fs::create_dir_all(root.join("content/posts")).unwrap();
        dir
    }

    #[test]
    fn test_detect_site_engine_and_hugo_config_precedence() {
        let empty = TempDir::new().unwrap();
        assert_eq!(detect_site_engine(empty.path()), None);

        let hexo = create_mock_site();
        assert_eq!(detect_site_engine(hexo.path()), Some(SiteEngine::Hexo));
        let hexo_cfg = inspect_hexo_site(hexo.path().to_str().unwrap()).unwrap();
        assert_eq!(hexo_cfg.engine, "hexo");

        let hugo = create_mock_hugo_site();
        assert_eq!(detect_site_engine(hugo.path()), Some(SiteEngine::Hugo));
        let hugo_cfg = inspect_hexo_site(hugo.path().to_str().unwrap()).unwrap();
        assert_eq!(hugo_cfg.engine, "hugo");
        assert_eq!(hugo_cfg.title, "Zac Hugo");
        assert_eq!(hugo_cfg.url.as_deref(), Some("https://blog.ause.cc/"));
        assert_eq!(hugo_cfg.language.as_deref(), Some("zh-CN"));
        assert_eq!(hugo_cfg.source_dir, "content");
        assert!(hugo_cfg.post_asset_folder);
        assert_eq!(hugo_cfg.default_layout, "post");

        let yaml_hugo = TempDir::new().unwrap();
        fs::write(yaml_hugo.path().join("hugo.yaml"), "title: YAML Hugo\nbaseURL: https://yaml.example/\n").unwrap();
        assert_eq!(detect_site_engine(yaml_hugo.path()), Some(SiteEngine::Hugo));
        let yaml_cfg = inspect_hexo_site(yaml_hugo.path().to_str().unwrap()).unwrap();
        assert_eq!(yaml_cfg.title, "YAML Hugo");
        assert_eq!(yaml_cfg.url.as_deref(), Some("https://yaml.example/"));
    }

    #[test]
    fn test_scan_hugo_site_page_bundles_toml_and_skip_index() {
        let hugo = create_mock_hugo_site();
        let root = hugo.path();

        fs::write(root.join("content/posts/_index.md"), "---\ntitle: Posts\n---\n").unwrap();

        // Page bundle with YAML front-matter and sibling .md that should be ignored
        let bundle = root.join("content/posts/my-bundle");
        fs::create_dir_all(&bundle).unwrap();
        fs::write(
            bundle.join("index.md"),
            "---\ntitle: Bundle Post\ndate: 2026-04-15\ntags:\n  - Hugo\ncategories:\n  - Tech\n---\n\nBundle body.\n",
        )
        .unwrap();
        fs::write(bundle.join("notes.md"), "# Sibling resource note").unwrap();
        fs::write(bundle.join("cover.png"), b"png").unwrap();

        // Nested standalone post with TOML +++ front-matter
        let nested = root.join("content/posts/2026");
        fs::create_dir_all(&nested).unwrap();
        fs::write(
            nested.join("toml-guide.md"),
            "+++\ntitle = \"TOML Guide\"\ndate = 2026-05-01T10:00:00+08:00\nlastmod = 2026-05-02T12:00:00+08:00\ntags = [\"Rust\", \"Hugo\"]\ncategories = [\"Notes\"]\ndraft = true\n+++\n\nTOML body.\n",
        )
        .unwrap();

        let scan = scan_hexo_site(root.to_str().unwrap()).unwrap();
        assert_eq!(scan.config.engine, "hugo");
        assert_eq!(scan.posts.len(), 2);

        let toml_post = scan.posts.iter().find(|p| p.slug == "toml-guide").unwrap();
        assert_eq!(toml_post.title, "TOML Guide");
        assert!(toml_post.is_draft);
        assert!(toml_post.updated.as_deref().unwrap().starts_with("2026-05-02"));
        assert_eq!(toml_post.tags, vec!["Rust", "Hugo"]);
        assert_eq!(toml_post.categories, vec!["Notes"]);

        let bundle_post = scan.posts.iter().find(|p| p.slug == "my-bundle").unwrap();
        assert_eq!(bundle_post.title, "Bundle Post");
        assert!(!bundle_post.is_draft);
        assert!(bundle_post.has_asset_folder);
        assert_eq!(bundle_post.relative_path, "content/posts/my-bundle/index.md");
    }

    #[test]
    fn test_hugo_post_lifecycle_create_toggle_draft_rename_and_delete() {
        let hugo = create_mock_hugo_site();
        let root = hugo.path();
        let root_str = root.to_str().unwrap();

        // Create creates Page Bundle content/posts/<slug>/index.md
        let created = create_hexo_post(
            root_str,
            "My Hugo Bundle",
            true,
            vec!["Hugo".into()],
            vec!["Guide".into()],
        )
        .unwrap();
        assert!(created.is_draft);
        assert!(created.has_asset_folder);
        assert_eq!(created.slug, "My-Hugo-Bundle");
        assert!(Path::new(&created.file_path).ends_with("content/posts/My-Hugo-Bundle/index.md"));
        assert!(Path::new(&created.file_path).is_file());

        // Toggle draft in-place without moving file
        let published = toggle_post_draft(root_str, &created.file_path).unwrap();
        assert!(!published.is_draft);
        assert_eq!(published.file_path, created.file_path);
        let raw_after_pub = fs::read_to_string(&published.file_path).unwrap();
        assert!(raw_after_pub.contains("draft: false"));

        let back_to_draft = toggle_post_draft(root_str, &published.file_path).unwrap();
        assert!(back_to_draft.is_draft);
        assert_eq!(back_to_draft.file_path, created.file_path);

        // Toggle TOML +++ front-matter draft in-place too
        let toml_post = root.join("content/posts/toml-only.md");
        fs::write(&toml_post, "+++\ntitle = \"Toml\"\ndraft = false\n+++\n\nHi\n").unwrap();
        let toggled_toml = toggle_post_draft(root_str, toml_post.to_str().unwrap()).unwrap();
        assert!(toggled_toml.is_draft);
        assert!(fs::read_to_string(&toml_post).unwrap().contains("draft = true"));

        // Add sibling image to bundle and rename bundle directory
        let bundle_dir = Path::new(&created.file_path).parent().unwrap();
        fs::write(bundle_dir.join("cover.png"), b"png-bytes").unwrap();
        let content_with_img = format!("{}\n![cover](cover.png)\n", fs::read_to_string(&created.file_path).unwrap());
        let renamed = rename_post_with_assets(
            Some(root_str),
            &created.file_path,
            "Renamed Bundle",
            &content_with_img,
        )
        .unwrap();
        assert_eq!(renamed.new_slug, "Renamed-Bundle");
        assert!(Path::new(&renamed.new_file_path).ends_with("content/posts/Renamed-Bundle/index.md"));
        assert!(!bundle_dir.exists());
        assert!(root.join("content/posts/Renamed-Bundle/cover.png").is_file());
        assert!(renamed.updated_content.contains("![cover](cover.png)"));

        // Delete with delete_asset_folder = false removes only index.md
        delete_post(&renamed.new_file_path, false).unwrap();
        assert!(!Path::new(&renamed.new_file_path).exists());
        assert!(root.join("content/posts/Renamed-Bundle/cover.png").is_file());

        // Delete with delete_asset_folder = true removes entire bundle directory
        fs::write(&renamed.new_file_path, "---\ntitle: Recreated\n---\n").unwrap();
        delete_post(&renamed.new_file_path, true).unwrap();
        assert!(!root.join("content/posts/Renamed-Bundle").exists());
    }

    #[test]
    fn test_hugo_multi_section_draft_dir_and_custom_slug_lifecycle() {
        let hugo = create_mock_hugo_site();
        let root = hugo.path();
        let root_str = root.to_str().unwrap();

        // Create taxonomy _index.md files that must be skipped
        fs::create_dir_all(root.join("content/categories/tech")).unwrap();
        fs::write(root.join("content/categories/_index.md"), "---\ntitle: Categories\n---\n").unwrap();
        fs::write(root.join("content/categories/tech/_index.md"), "---\ntitle: Tech\n---\n").unwrap();
        fs::create_dir_all(root.join("content/tags")).unwrap();
        fs::write(root.join("content/tags/_index.md"), "---\ntitle: Tags\n---\n").unwrap();

        // Create custom content/d draft section (Cloudflare Access preview convention) + content/notes section
        fs::create_dir_all(root.join("content/d/fxpeek-ext")).unwrap();
        fs::write(root.join("content/d/_index.md"), "---\ntitle: 草稿\n---\n").unwrap();
        fs::write(
            root.join("content/d/fxpeek-ext/index.md"),
            "---\ntitle: FxPeek 扩展实战\ndate: 2026-12-01\ntags: [Chrome]\n---\n\nDraft body.\n",
        )
        .unwrap();
        fs::create_dir_all(root.join("content/notes")).unwrap();
        fs::write(
            root.join("content/notes/quick-note.md"),
            "---\ntitle: Quick Note\ndate: 2026-06-01\n---\n\nNote body.\n",
        )
        .unwrap();

        // Subfolder selection (content/posts) auto-resolves up to Hugo site root
        let sub_posts = root.join("content/posts");
        let resolved_cfg = inspect_hexo_site(sub_posts.to_str().unwrap()).unwrap();
        assert_eq!(Path::new(&resolved_cfg.root_path), root);
        assert!(resolved_cfg.has_drafts_dir);

        let scan = scan_hexo_site(sub_posts.to_str().unwrap()).unwrap();
        assert_eq!(scan.posts.len(), 2);
        let draft_post = scan.posts.iter().find(|p| p.slug == "fxpeek-ext").unwrap();
        assert!(draft_post.is_draft);
        let note_post = scan.posts.iter().find(|p| p.slug == "quick-note").unwrap();
        assert!(!note_post.is_draft);

        // Create published post with explicit English slug + Chinese title
        let vpn_post = create_hexo_post_with_slug(
            root_str,
            "自建多区域 VPN 节点架构指南",
            Some("diy-multi-region-vpn-stack"),
            false,
            vec!["VPN".into(), "VPS".into()],
            vec!["架构".into()],
        )
        .unwrap();
        assert_eq!(vpn_post.slug, "diy-multi-region-vpn-stack");
        assert_eq!(vpn_post.title, "自建多区域 VPN 节点架构指南");
        assert!(!vpn_post.is_draft);
        assert!(Path::new(&vpn_post.file_path).ends_with("content/posts/diy-multi-region-vpn-stack/index.md"));

        // Move published bundle into content/d/ and publish it back to content/posts/
        let moved_draft = toggle_post_draft(root_str, &vpn_post.file_path).unwrap();
        assert!(moved_draft.is_draft);
        assert!(moved_draft
            .file_path
            .ends_with("content/d/diy-multi-region-vpn-stack/index.md"));
        assert!(!Path::new(&vpn_post.file_path).exists());

        let republished = toggle_post_draft(root_str, &moved_draft.file_path).unwrap();
        assert!(!republished.is_draft);
        assert!(republished
            .file_path
            .ends_with("content/posts/diy-multi-region-vpn-stack/index.md"));
    }

    #[test]
    fn test_plain_markdown_docs_directory_workspace() {
        let docs_dir = TempDir::new().unwrap();
        fs::write(
            docs_dir.path().join("diy-vpn-node-architecture-guide.md"),
            "# DIY 多区域 VPN 节点架构总览\n\n正文架构说明。\n",
        )
        .unwrap();
        fs::create_dir_all(docs_dir.path().join("node_modules/pkg")).unwrap();
        fs::write(
            docs_dir.path().join("node_modules/pkg/README.md"),
            "# Ignored Vendor Doc\n",
        )
        .unwrap();

        let scan = scan_hexo_site(docs_dir.path().to_str().unwrap()).unwrap();
        assert_eq!(scan.config.engine, "markdown");
        assert_eq!(scan.posts.len(), 1);
        assert_eq!(scan.posts[0].slug, "diy-vpn-node-architecture-guide");
        assert_eq!(scan.posts[0].title, "DIY 多区域 VPN 节点架构总览");
    }

    #[test]
    fn test_read_only_compatibility_with_real_hugo_blog() {
        let real_blog = Path::new("/Users/zac/code/github/blog/my-blog");
        if !real_blog.is_dir() {
            return;
        }
        let scan = scan_hexo_site(real_blog.to_str().unwrap()).unwrap();
        assert_eq!(scan.config.engine, "hugo");
        assert_eq!(scan.config.title, "Zac");
        assert_eq!(scan.config.url.as_deref(), Some("https://blog.ause.cc/"));
        assert_eq!(scan.config.source_dir, "content");
        assert!(scan.posts.len() >= 6);
        assert!(scan.posts.iter().any(|p| p.relative_path.starts_with("content/posts/") && !p.is_draft));
        assert!(scan.posts.iter().any(|p| p.relative_path.starts_with("content/d/") && p.is_draft));
        assert!(scan.posts.iter().all(|p| !p.file_name.eq_ignore_ascii_case("_index.md")));

        // Selecting content/posts subdirectory resolves to the exact same Hugo root
        let sub_scan = scan_hexo_site("/Users/zac/code/github/blog/my-blog/content/posts").unwrap();
        assert_eq!(sub_scan.config.root_path, "/Users/zac/code/github/blog/my-blog");
        assert_eq!(sub_scan.posts.len(), scan.posts.len());
    }
}
