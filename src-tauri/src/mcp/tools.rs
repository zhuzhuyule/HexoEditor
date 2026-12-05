use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::ai::context::build_site_ai_context;
use crate::error::{AppError, AppResult};
use crate::hexo::{
    self, detect_site_engine, split_front_matter_with_format, FrontMatterFormat, SiteEngine,
};
use crate::hexo_cli::{
    clean_hugo_output_dirs, resolve_hexo_invocation, resolve_hugo_invocation, strip_ansi_codes,
    HexoAction, HexoInvocation,
};
use crate::image_bed;
use crate::models::{PostSummary, UnusedLocalImage};
use crate::watcher::normalize_path;

#[derive(Debug, Clone, Default)]
pub struct McpServerConfig {
    pub site_root: Option<PathBuf>,
    pub allow_publish: bool,
    pub allow_delete: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolDefinition {
    pub name: &'static str,
    pub description: &'static str,
    pub input_schema: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolTextContent {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CallToolResult {
    pub content: Vec<ToolTextContent>,
    pub is_error: bool,
}

impl CallToolResult {
    pub fn ok_json<T: Serialize>(value: &T) -> Self {
        let text = serde_json::to_string_pretty(value).unwrap_or_else(|_| "{}".to_string());
        Self {
            content: vec![ToolTextContent { kind: "text", text }],
            is_error: false,
        }
    }

    pub fn err_text(msg: impl Into<String>) -> Self {
        Self {
            content: vec![ToolTextContent {
                kind: "text",
                text: msg.into(),
            }],
            is_error: true,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceDefinition {
    pub uri: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub mime_type: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceContentItem {
    pub uri: String,
    pub mime_type: &'static str,
    pub text: String,
}

pub const RESOURCE_SITE_CONTEXT: &str = "hexoeditor://site/context";
pub const RESOURCE_SITE_POSTS: &str = "hexoeditor://site/posts";

pub fn list_tools() -> Vec<ToolDefinition> {
    vec![
        ToolDefinition {
            name: "get_site_info",
            description: "Inspect Hexo/Hugo site configuration, theme features, taxonomies, and markdown settings.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "site_root": { "type": "string", "description": "Optional path to the Hexo/Hugo site root. Defaults to server --site." }
                }
            }),
        },
        ToolDefinition {
            name: "list_posts",
            description: "List posts and drafts in the site with optional filter, tag, category, query, and limit.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "site_root": { "type": "string" },
                    "filter": { "type": "string", "enum": ["all", "posts", "drafts"], "default": "all" },
                    "tag": { "type": "string" },
                    "category": { "type": "string" },
                    "query": { "type": "string" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 200, "default": 50 }
                }
            }),
        },
        ToolDefinition {
            name: "search_posts",
            description: "Search post titles and Markdown bodies for a query string, returning matching file paths, line numbers, and snippets.",
            input_schema: json!({
                "type": "object",
                "required": ["query"],
                "properties": {
                    "query": { "type": "string", "minLength": 1 },
                    "site_root": { "type": "string" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 200, "default": 20 },
                    "case_sensitive": { "type": "boolean", "default": false }
                }
            }),
        },
        ToolDefinition {
            name: "read_post",
            description: "Read the full Markdown content (including front matter) of a post inside the site root.",
            input_schema: json!({
                "type": "object",
                "required": ["file_path"],
                "properties": {
                    "file_path": { "type": "string" },
                    "site_root": { "type": "string" }
                }
            }),
        },
        ToolDefinition {
            name: "scan_unused_images",
            description: "Scan local post asset folders and site images for unreferenced image files.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "site_root": { "type": "string" },
                    "file_path": { "type": "string", "description": "Optional single post file path to scan. Omit to scan all posts in the site." }
                }
            }),
        },
        ToolDefinition {
            name: "create_post",
            description: "Create a new Hexo or Hugo post/draft using site scaffolds, optionally writing an initial Markdown body.",
            input_schema: json!({
                "type": "object",
                "required": ["title"],
                "properties": {
                    "title": { "type": "string", "minLength": 1 },
                    "slug": { "type": "string", "description": "Optional custom filename or Hugo Page Bundle directory slug (e.g. diy-multi-region-vpn-stack)." },
                    "is_draft": { "type": "boolean", "default": false },
                    "tags": { "type": "array", "items": { "type": "string" } },
                    "categories": { "type": "array", "items": { "type": "string" } },
                    "body": { "type": "string" },
                    "site_root": { "type": "string" }
                }
            }),
        },
        ToolDefinition {
            name: "update_post",
            description: "Update the full content of an existing Markdown post inside the site root.",
            input_schema: json!({
                "type": "object",
                "required": ["file_path", "content"],
                "properties": {
                    "file_path": { "type": "string" },
                    "content": { "type": "string" },
                    "site_root": { "type": "string" }
                }
            }),
        },
        ToolDefinition {
            name: "toggle_post_draft",
            description: "Toggle a post between published and draft state (moves Hexo _posts/_drafts or updates Hugo front matter).",
            input_schema: json!({
                "type": "object",
                "required": ["file_path"],
                "properties": {
                    "file_path": { "type": "string" },
                    "site_root": { "type": "string" }
                }
            }),
        },
        ToolDefinition {
            name: "rename_post",
            description: "Rename a post slug/filename along with its asset folders and Markdown image references.",
            input_schema: json!({
                "type": "object",
                "required": ["old_file_path", "new_title_or_slug"],
                "properties": {
                    "old_file_path": { "type": "string" },
                    "new_title_or_slug": { "type": "string", "minLength": 1 },
                    "site_root": { "type": "string" }
                }
            }),
        },
        ToolDefinition {
            name: "build_site",
            description: "Run Hexo/Hugo static build (`generate` or `clean`) synchronously and capture stdout/stderr and exit code.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["generate", "clean"], "default": "generate" },
                    "site_root": { "type": "string" }
                }
            }),
        },
        ToolDefinition {
            name: "publish_site",
            description: "Deploy the site (`generate_deploy` or `deploy`). Requires server --allow-publish AND confirm=true.",
            input_schema: json!({
                "type": "object",
                "required": ["confirm"],
                "properties": {
                    "action": { "type": "string", "enum": ["generate_deploy", "deploy"], "default": "generate_deploy" },
                    "confirm": { "type": "boolean" },
                    "site_root": { "type": "string" }
                }
            }),
        },
        ToolDefinition {
            name: "delete_post",
            description: "Delete a Markdown post inside the site root. Requires server --allow-delete AND confirm=true.",
            input_schema: json!({
                "type": "object",
                "required": ["file_path", "confirm"],
                "properties": {
                    "file_path": { "type": "string" },
                    "delete_asset_folder": { "type": "boolean", "default": false },
                    "confirm": { "type": "boolean" },
                    "site_root": { "type": "string" }
                }
            }),
        },
    ]
}

pub fn list_resources() -> Vec<ResourceDefinition> {
    vec![
        ResourceDefinition {
            uri: RESOURCE_SITE_CONTEXT,
            name: "Site AI Context",
            description: "Active Hexo/Hugo site configuration, theme tags, markdown settings, categories, and tags.",
            mime_type: "application/json",
        },
        ResourceDefinition {
            uri: RESOURCE_SITE_POSTS,
            name: "Site Posts Index",
            description: "Index of all posts and drafts in the active Hexo/Hugo site.",
            mime_type: "application/json",
        },
    ]
}

pub fn read_resource(uri: &str, config: &McpServerConfig) -> AppResult<ResourceContentItem> {
    let root = resolve_site_root(None, config)?;
    let root_str = root.to_string_lossy().to_string();

    match uri {
        RESOURCE_SITE_CONTEXT => {
            let site = hexo::inspect_hexo_site(&root_str)?;
            let context = build_site_ai_context(&root_str, None)?;
            let payload = json!({
                "site": site,
                "context": context,
            });
            Ok(ResourceContentItem {
                uri: uri.to_string(),
                mime_type: "application/json",
                text: serde_json::to_string_pretty(&payload).unwrap_or_else(|_| "{}".to_string()),
            })
        }
        RESOURCE_SITE_POSTS => {
            let scan = hexo::scan_hexo_site(&root_str)?;
            Ok(ResourceContentItem {
                uri: uri.to_string(),
                mime_type: "application/json",
                text: serde_json::to_string_pretty(&scan).unwrap_or_else(|_| "{}".to_string()),
            })
        }
        _ => Err(AppError::NotFound(format!("Unknown MCP resource URI: {}", uri))),
    }
}

pub fn is_known_tool(name: &str) -> bool {
    list_tools().iter().any(|t| t.name == name)
}

pub fn call_tool(name: &str, args: Value, config: &McpServerConfig) -> CallToolResult {
    let args_obj = match args {
        Value::Null => json!({}),
        Value::Object(_) => args,
        _ => return CallToolResult::err_text("Tool arguments must be a JSON object."),
    };

    let result = match name {
        "get_site_info" => tool_get_site_info(args_obj, config),
        "list_posts" => tool_list_posts(args_obj, config),
        "search_posts" => tool_search_posts(args_obj, config),
        "read_post" => tool_read_post(args_obj, config),
        "scan_unused_images" => tool_scan_unused_images(args_obj, config),
        "create_post" => tool_create_post(args_obj, config),
        "update_post" => tool_update_post(args_obj, config),
        "toggle_post_draft" => tool_toggle_post_draft(args_obj, config),
        "rename_post" => tool_rename_post(args_obj, config),
        "build_site" => tool_build_site(args_obj, config),
        "publish_site" => tool_publish_site(args_obj, config),
        "delete_post" => tool_delete_post(args_obj, config),
        _ => Err(AppError::NotFound(format!("Unknown tool: {}", name))),
    };

    match result {
        Ok(val) => CallToolResult::ok_json(&val),
        Err(err) => CallToolResult::err_text(err.to_string()),
    }
}

fn parse_args<T: for<'de> Deserialize<'de>>(args: Value) -> AppResult<T> {
    serde_json::from_value(args)
        .map_err(|e| AppError::InvalidInput(format!("Invalid tool arguments: {}", e)))
}

fn resolve_site_root(arg_site_root: Option<&str>, config: &McpServerConfig) -> AppResult<PathBuf> {
    let candidate = arg_site_root
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .or_else(|| config.site_root.clone())
        .ok_or_else(|| {
            AppError::InvalidInput(
                "No site_root provided. Pass `site_root`, launch with `--site <DIR>`, or set `HEXO_EDITOR_SITE`.".into(),
            )
        })?;

    if !candidate.is_dir() {
        return Err(AppError::NotFound(format!(
            "Site directory does not exist: {}",
            candidate.display()
        )));
    }

    Ok(normalize_path(&candidate))
}

fn is_markdown_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| matches!(ext.to_ascii_lowercase().as_str(), "md" | "markdown" | "mdx"))
        .unwrap_or(false)
}

fn resolve_contained_path(site_root: &Path, raw_file_path: &str) -> AppResult<PathBuf> {
    let trimmed = raw_file_path.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidPath("file_path cannot be empty".into()));
    }

    let raw_path = Path::new(trimmed);
    let candidate = if raw_path.is_absolute() {
        raw_path.to_path_buf()
    } else {
        site_root.join(raw_path)
    };

    let norm_root = normalize_path(site_root);
    let norm_target = normalize_path(&candidate);

    if !norm_target.starts_with(&norm_root) || norm_target == norm_root {
        return Err(AppError::InvalidPath(format!(
            "Path escapes configured site root ({}): {}",
            norm_root.display(),
            trimmed
        )));
    }

    Ok(norm_target)
}

#[derive(Deserialize)]
struct SiteRootOnlyArgs {
    site_root: Option<String>,
}

fn tool_get_site_info(args: Value, config: &McpServerConfig) -> AppResult<Value> {
    let parsed: SiteRootOnlyArgs = parse_args(args)?;
    let root = resolve_site_root(parsed.site_root.as_deref(), config)?;
    let root_str = root.to_string_lossy().to_string();

    let site = hexo::inspect_hexo_site(&root_str)?;
    let context = build_site_ai_context(&root_str, None)?;

    Ok(json!({
        "site": site,
        "context": context,
    }))
}

#[derive(Deserialize)]
struct ListPostsArgs {
    site_root: Option<String>,
    filter: Option<String>,
    tag: Option<String>,
    category: Option<String>,
    query: Option<String>,
    limit: Option<usize>,
}

fn tool_list_posts(args: Value, config: &McpServerConfig) -> AppResult<Value> {
    let parsed: ListPostsArgs = parse_args(args)?;
    let root = resolve_site_root(parsed.site_root.as_deref(), config)?;
    let root_str = root.to_string_lossy().to_string();

    let filter = parsed
        .filter
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("all")
        .to_ascii_lowercase();
    if !matches!(filter.as_str(), "all" | "posts" | "drafts") {
        return Err(AppError::InvalidInput(format!(
            "Invalid filter `{}`: expected `all`, `posts`, or `drafts`.",
            filter
        )));
    }

    let limit = parsed.limit.unwrap_or(50).clamp(1, 200);
    let tag_filter = parsed.tag.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let cat_filter = parsed
        .category
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let query_lower = parsed
        .query
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);

    let scan = hexo::scan_hexo_site(&root_str)?;
    let filtered: Vec<PostSummary> = scan
        .posts
        .into_iter()
        .filter(|p| match filter.as_str() {
            "posts" => !p.is_draft,
            "drafts" => p.is_draft,
            _ => true,
        })
        .filter(|p| {
            tag_filter
                .map(|t| p.tags.iter().any(|pt| pt.eq_ignore_ascii_case(t)))
                .unwrap_or(true)
        })
        .filter(|p| {
            cat_filter
                .map(|c| p.categories.iter().any(|pc| pc.eq_ignore_ascii_case(c)))
                .unwrap_or(true)
        })
        .filter(|p| {
            query_lower
                .as_ref()
                .map(|q| {
                    p.title.to_ascii_lowercase().contains(q)
                        || p.slug.to_ascii_lowercase().contains(q)
                        || p.relative_path.to_ascii_lowercase().contains(q)
                        || p.excerpt.to_ascii_lowercase().contains(q)
                        || p.tags.iter().any(|t| t.to_ascii_lowercase().contains(q))
                        || p.categories
                            .iter()
                            .any(|c| c.to_ascii_lowercase().contains(q))
                })
                .unwrap_or(true)
        })
        .collect();

    let total = filtered.len();
    let posts: Vec<PostSummary> = filtered.into_iter().take(limit).collect();

    Ok(json!({
        "total": total,
        "returned": posts.len(),
        "posts": posts,
        "allTags": scan.all_tags,
        "allCategories": scan.all_categories,
    }))
}

#[derive(Deserialize)]
struct SearchPostsArgs {
    query: String,
    site_root: Option<String>,
    limit: Option<usize>,
    case_sensitive: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchLineMatch {
    line: usize,
    snippet: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchPostHit {
    file_path: String,
    relative_path: String,
    title: String,
    is_draft: bool,
    title_matched: bool,
    matches: Vec<SearchLineMatch>,
}

fn contains_query(haystack: &str, needle: &str, needle_lower: &str, case_sensitive: bool) -> bool {
    if case_sensitive {
        haystack.contains(needle)
    } else {
        haystack.to_lowercase().contains(needle_lower)
    }
}

fn tool_search_posts(args: Value, config: &McpServerConfig) -> AppResult<Value> {
    let parsed: SearchPostsArgs = parse_args(args)?;
    let needle = parsed.query.trim();
    if needle.is_empty() {
        return Err(AppError::InvalidInput("query cannot be empty".into()));
    }
    let root = resolve_site_root(parsed.site_root.as_deref(), config)?;
    let root_str = root.to_string_lossy().to_string();
    let limit = parsed.limit.unwrap_or(20).clamp(1, 200);
    let case_sensitive = parsed.case_sensitive.unwrap_or(false);
    let needle_lower = needle.to_lowercase();

    let scan = hexo::scan_hexo_site(&root_str)?;
    let mut hits = Vec::new();

    for post in scan.posts {
        if hits.len() >= limit {
            break;
        }
        let title_matched = contains_query(&post.title, needle, &needle_lower, case_sensitive);
        let raw = fs::read_to_string(&post.file_path).unwrap_or_default();
        let mut line_matches = Vec::new();
        for (idx, line) in raw.lines().enumerate() {
            if contains_query(line, needle, &needle_lower, case_sensitive) {
                let snippet: String = line.trim().chars().take(180).collect();
                line_matches.push(SearchLineMatch {
                    line: idx + 1,
                    snippet,
                });
                if line_matches.len() >= 10 {
                    break;
                }
            }
        }

        if title_matched || !line_matches.is_empty() {
            hits.push(SearchPostHit {
                file_path: post.file_path,
                relative_path: post.relative_path,
                title: post.title,
                is_draft: post.is_draft,
                title_matched,
                matches: line_matches,
            });
        }
    }

    Ok(json!({
        "query": needle,
        "count": hits.len(),
        "results": hits,
    }))
}

#[derive(Deserialize)]
struct ReadPostArgs {
    file_path: String,
    site_root: Option<String>,
}

fn tool_read_post(args: Value, config: &McpServerConfig) -> AppResult<Value> {
    let parsed: ReadPostArgs = parse_args(args)?;
    let root = resolve_site_root(parsed.site_root.as_deref(), config)?;
    let target = resolve_contained_path(&root, &parsed.file_path)?;
    let doc = hexo::read_document(&target.to_string_lossy())?;
    Ok(serde_json::to_value(doc).unwrap_or(Value::Null))
}

#[derive(Deserialize)]
struct ScanUnusedImagesArgs {
    site_root: Option<String>,
    file_path: Option<String>,
}

fn tool_scan_unused_images(args: Value, config: &McpServerConfig) -> AppResult<Value> {
    let parsed: ScanUnusedImagesArgs = parse_args(args)?;
    let root = resolve_site_root(parsed.site_root.as_deref(), config)?;
    let root_str = root.to_string_lossy().to_string();
    let site_cfg = hexo::inspect_hexo_site(&root_str)?;

    if let Some(raw_file) = parsed.file_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let target = resolve_contained_path(&root, raw_file)?;
        let doc = hexo::read_document(&target.to_string_lossy())?;
        let res = image_bed::scan_unused_local_images(
            &doc.file_path,
            Some(&root_str),
            site_cfg.post_asset_folder,
            Some(&site_cfg.source_dir),
            &doc.content,
        )?;
        return Ok(serde_json::to_value(res).unwrap_or(Value::Null));
    }

    let scan = hexo::scan_hexo_site(&root_str)?;
    let mut scanned_dirs_set = HashSet::new();
    let mut scanned_dirs = Vec::new();
    let mut seen_unused = HashSet::new();
    let mut unused_images: Vec<UnusedLocalImage> = Vec::new();
    let mut total_local_images = 0usize;
    let mut total_unused_bytes = 0u64;

    for post in &scan.posts {
        let Ok(doc) = hexo::read_document(&post.file_path) else {
            continue;
        };
        let Ok(res) = image_bed::scan_unused_local_images(
            &doc.file_path,
            Some(&root_str),
            scan.config.post_asset_folder,
            Some(&scan.config.source_dir),
            &doc.content,
        ) else {
            continue;
        };
        for dir in res.scanned_dirs {
            if scanned_dirs_set.insert(dir.clone()) {
                scanned_dirs.push(dir);
            }
        }
        total_local_images += res.total_local_images;
        for img in res.unused_images {
            if seen_unused.insert(img.absolute_path.clone()) {
                total_unused_bytes += img.size_bytes;
                unused_images.push(img);
            }
        }
    }

    Ok(json!({
        "scannedPosts": scan.posts.len(),
        "scannedDirs": scanned_dirs,
        "totalLocalImages": total_local_images,
        "unusedImages": unused_images,
        "totalUnusedBytes": total_unused_bytes,
    }))
}

#[derive(Deserialize)]
struct CreatePostArgs {
    title: String,
    slug: Option<String>,
    is_draft: Option<bool>,
    tags: Option<Vec<String>>,
    categories: Option<Vec<String>>,
    body: Option<String>,
    site_root: Option<String>,
}

fn replace_body_after_front_matter(existing: &str, body: &str) -> String {
    let trimmed_body = body.trim_start_matches(['\r', '\n']);
    let (format, fm_opt, _) = split_front_matter_with_format(existing);
    let mut out = match (format, fm_opt) {
        (Some(FrontMatterFormat::Yaml), Some(fm)) => {
            if trimmed_body.is_empty() {
                format!("---\n{}\n---\n\n", fm)
            } else {
                format!("---\n{}\n---\n\n{}", fm, trimmed_body)
            }
        }
        (Some(FrontMatterFormat::Toml), Some(fm)) => {
            if trimmed_body.is_empty() {
                format!("+++\n{}\n+++\n\n", fm)
            } else {
                format!("+++\n{}\n+++\n\n{}", fm, trimmed_body)
            }
        }
        _ => trimmed_body.to_string(),
    };
    if !out.ends_with('\n') {
        out.push('\n');
    }
    out
}

fn tool_create_post(args: Value, config: &McpServerConfig) -> AppResult<Value> {
    let parsed: CreatePostArgs = parse_args(args)?;
    let title = parsed.title.trim();
    if title.is_empty() {
        return Err(AppError::InvalidInput("title cannot be empty".into()));
    }
    let root = resolve_site_root(parsed.site_root.as_deref(), config)?;
    let root_str = root.to_string_lossy().to_string();

    let mut summary = hexo::create_hexo_post_with_slug(
        &root_str,
        title,
        parsed.slug.as_deref(),
        parsed.is_draft.unwrap_or(false),
        parsed.tags.unwrap_or_default(),
        parsed.categories.unwrap_or_default(),
    )?;

    if let Some(body) = parsed.body {
        let doc = hexo::read_document(&summary.file_path)?;
        let updated = replace_body_after_front_matter(&doc.content, &body);
        let modified_ms = hexo::write_document(&summary.file_path, &updated)?;
        summary.modified_ms = modified_ms;
        if let Ok(scan) = hexo::scan_hexo_site(&root_str) {
            if let Some(refreshed) = scan
                .posts
                .into_iter()
                .find(|p| p.file_path == summary.file_path)
            {
                summary = refreshed;
            }
        }
    }

    Ok(serde_json::to_value(summary).unwrap_or(Value::Null))
}

#[derive(Deserialize)]
struct UpdatePostArgs {
    file_path: String,
    content: String,
    site_root: Option<String>,
}

fn tool_update_post(args: Value, config: &McpServerConfig) -> AppResult<Value> {
    let parsed: UpdatePostArgs = parse_args(args)?;
    let root = resolve_site_root(parsed.site_root.as_deref(), config)?;
    let target = resolve_contained_path(&root, &parsed.file_path)?;

    if !target.is_file() {
        return Err(AppError::NotFound(format!(
            "Post file not found: {}",
            target.display()
        )));
    }
    if !is_markdown_ext(&target) {
        return Err(AppError::InvalidPath(format!(
            "Target must be an existing Markdown post (.md/.markdown/.mdx): {}",
            target.display()
        )));
    }

    let target_str = target.to_string_lossy().to_string();
    let modified_ms = hexo::write_document(&target_str, &parsed.content)?;

    Ok(json!({
        "filePath": target_str,
        "modifiedMs": modified_ms,
    }))
}

#[derive(Deserialize)]
struct TogglePostDraftArgs {
    file_path: String,
    site_root: Option<String>,
}

fn tool_toggle_post_draft(args: Value, config: &McpServerConfig) -> AppResult<Value> {
    let parsed: TogglePostDraftArgs = parse_args(args)?;
    let root = resolve_site_root(parsed.site_root.as_deref(), config)?;
    let root_str = root.to_string_lossy().to_string();
    let target = resolve_contained_path(&root, &parsed.file_path)?;
    if !is_markdown_ext(&target) {
        return Err(AppError::InvalidPath(format!(
            "Target must be a Markdown post: {}",
            target.display()
        )));
    }

    let summary = hexo::toggle_post_draft(&root_str, &target.to_string_lossy())?;
    Ok(serde_json::to_value(summary).unwrap_or(Value::Null))
}

#[derive(Deserialize)]
struct RenamePostArgs {
    old_file_path: String,
    new_title_or_slug: String,
    site_root: Option<String>,
}

fn tool_rename_post(args: Value, config: &McpServerConfig) -> AppResult<Value> {
    let parsed: RenamePostArgs = parse_args(args)?;
    let root = resolve_site_root(parsed.site_root.as_deref(), config)?;
    let root_str = root.to_string_lossy().to_string();
    let target = resolve_contained_path(&root, &parsed.old_file_path)?;
    if !is_markdown_ext(&target) {
        return Err(AppError::InvalidPath(format!(
            "Target must be a Markdown post: {}",
            target.display()
        )));
    }

    let target_str = target.to_string_lossy().to_string();
    let doc = hexo::read_document(&target_str)?;
    let res = hexo::rename_post_with_assets(
        Some(&root_str),
        &target_str,
        &parsed.new_title_or_slug,
        &doc.content,
    )?;
    Ok(serde_json::to_value(res).unwrap_or(Value::Null))
}

struct CommandRunOutput {
    exit_code: Option<i32>,
    success: bool,
    stdout: String,
    stderr: String,
}

fn run_invocation_sync(root_path: &Path, invocation: &HexoInvocation) -> AppResult<CommandRunOutput> {
    let mut cmd = std::process::Command::new(&invocation.program);
    cmd.args(&invocation.args)
        .current_dir(root_path)
        .env("PATH", &invocation.path_env)
        .env("NO_COLOR", "1")
        .env("FORCE_COLOR", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = cmd.output().map_err(|e| {
        AppError::Io(std::io::Error::new(
            e.kind(),
            format!(
                "Failed to launch `{}`: {}",
                invocation.program.display(),
                e
            ),
        ))
    })?;

    Ok(CommandRunOutput {
        exit_code: output.status.code(),
        success: output.status.success(),
        stdout: strip_ansi_codes(&String::from_utf8_lossy(&output.stdout)),
        stderr: strip_ansi_codes(&String::from_utf8_lossy(&output.stderr)),
    })
}

fn format_command_failure(action: &str, out: &CommandRunOutput) -> AppError {
    AppError::Io(std::io::Error::other(format!(
        "Command `{}` failed (exit code: {:?}).\nstdout:\n{}\nstderr:\n{}",
        action, out.exit_code, out.stdout, out.stderr
    )))
}

#[derive(Deserialize)]
struct BuildSiteArgs {
    action: Option<String>,
    site_root: Option<String>,
}

fn tool_build_site(args: Value, config: &McpServerConfig) -> AppResult<Value> {
    let parsed: BuildSiteArgs = parse_args(args)?;
    let raw_action = parsed.action.as_deref().unwrap_or("generate");
    let action = HexoAction::parse(raw_action)?;
    if !matches!(action, HexoAction::Generate | HexoAction::Clean) {
        return Err(AppError::InvalidInput(format!(
            "Action `{}` is not allowed in `build_site`. Only `generate` and `clean` are permitted (use `publish_site` for deploy).",
            action.as_str()
        )));
    }

    let root = resolve_site_root(parsed.site_root.as_deref(), config)?;
    let root_str = root.to_string_lossy().to_string();
    let _site = hexo::inspect_hexo_site(&root_str)?;
    let engine = detect_site_engine(&root).unwrap_or(SiteEngine::Hexo);

    if engine == SiteEngine::Hugo && action == HexoAction::Clean {
        let removed = clean_hugo_output_dirs(&root)?;
        return Ok(json!({
            "engine": engine.as_str(),
            "action": "clean",
            "exitCode": 0,
            "removedDirs": removed,
            "stdout": if removed.is_empty() {
                "Nothing to clean (public/ and resources/_gen/ do not exist)."
            } else {
                "Cleaned Hugo output directories."
            },
            "stderr": "",
        }));
    }

    let invocation = match engine {
        SiteEngine::Hexo => resolve_hexo_invocation(&root, action)?,
        SiteEngine::Hugo => resolve_hugo_invocation(&root, vec!["--minify".into()])?,
        SiteEngine::Markdown => {
            return Err(AppError::InvalidInput(
                "Static build requires a Hexo or Hugo site.".into(),
            ));
        }
    };

    let out = run_invocation_sync(&root, &invocation)?;
    if !out.success {
        return Err(format_command_failure(action.as_str(), &out));
    }

    Ok(json!({
        "engine": engine.as_str(),
        "action": action.as_str(),
        "exitCode": out.exit_code,
        "stdout": out.stdout,
        "stderr": out.stderr,
    }))
}

#[derive(Deserialize)]
struct PublishSiteArgs {
    action: Option<String>,
    confirm: Option<bool>,
    site_root: Option<String>,
}

fn tool_publish_site(args: Value, config: &McpServerConfig) -> AppResult<Value> {
    let parsed: PublishSiteArgs = parse_args(args)?;
    if !config.allow_publish {
        return Err(AppError::InvalidInput(
            "Permission denied: `publish_site` is disabled. Relaunch the MCP server with `--allow-publish` to enable site publishing."
                .into(),
        ));
    }
    if parsed.confirm != Some(true) {
        return Err(AppError::InvalidInput(
            "Confirmation required: `publish_site` is a high-risk deployment action. Pass `confirm: true` to proceed."
                .into(),
        ));
    }

    let raw_action = parsed.action.as_deref().unwrap_or("generate_deploy");
    let action = HexoAction::parse(raw_action)?;
    if !matches!(action, HexoAction::GenerateDeploy | HexoAction::Deploy) {
        return Err(AppError::InvalidInput(format!(
            "Action `{}` is not valid for `publish_site`. Expected `generate_deploy` or `deploy`.",
            action.as_str()
        )));
    }

    let root = resolve_site_root(parsed.site_root.as_deref(), config)?;
    let root_str = root.to_string_lossy().to_string();
    let _site = hexo::inspect_hexo_site(&root_str)?;
    let engine = detect_site_engine(&root).unwrap_or(SiteEngine::Hexo);

    match engine {
        SiteEngine::Hexo => {
            let invocation = resolve_hexo_invocation(&root, action)?;
            let out = run_invocation_sync(&root, &invocation)?;
            if !out.success {
                return Err(format_command_failure(action.as_str(), &out));
            }
            Ok(json!({
                "engine": engine.as_str(),
                "action": action.as_str(),
                "exitCode": out.exit_code,
                "stdout": out.stdout,
                "stderr": out.stderr,
            }))
        }
        SiteEngine::Hugo => {
            let mut combined_stdout = String::new();
            let mut combined_stderr = String::new();

            if action == HexoAction::GenerateDeploy {
                let build_inv = resolve_hugo_invocation(&root, Vec::new())?;
                let build_out = run_invocation_sync(&root, &build_inv)?;
                combined_stdout.push_str(&build_out.stdout);
                combined_stderr.push_str(&build_out.stderr);
                if !build_out.success {
                    return Err(format_command_failure("hugo", &build_out));
                }
            }

            let deploy_inv = resolve_hugo_invocation(&root, vec!["deploy".into()])?;
            let deploy_out = run_invocation_sync(&root, &deploy_inv)?;
            if !combined_stdout.is_empty() && !deploy_out.stdout.is_empty() {
                combined_stdout.push('\n');
            }
            combined_stdout.push_str(&deploy_out.stdout);
            if !combined_stderr.is_empty() && !deploy_out.stderr.is_empty() {
                combined_stderr.push('\n');
            }
            combined_stderr.push_str(&deploy_out.stderr);

            if !deploy_out.success {
                return Err(format_command_failure(action.as_str(), &deploy_out));
            }

            Ok(json!({
                "engine": engine.as_str(),
                "action": action.as_str(),
                "exitCode": deploy_out.exit_code,
                "stdout": combined_stdout,
                "stderr": combined_stderr,
            }))
        }
        SiteEngine::Markdown => Err(AppError::InvalidInput(
            "Site publishing requires a Hexo or Hugo site.".into(),
        )),
    }
}

#[derive(Deserialize)]
struct DeletePostArgs {
    file_path: String,
    delete_asset_folder: Option<bool>,
    confirm: Option<bool>,
    site_root: Option<String>,
}

fn tool_delete_post(args: Value, config: &McpServerConfig) -> AppResult<Value> {
    let parsed: DeletePostArgs = parse_args(args)?;
    if !config.allow_delete {
        return Err(AppError::InvalidInput(
            "Permission denied: `delete_post` is disabled. Relaunch the MCP server with `--allow-delete` to enable post deletion."
                .into(),
        ));
    }
    if parsed.confirm != Some(true) {
        return Err(AppError::InvalidInput(
            "Confirmation required: `delete_post` permanently deletes files. Pass `confirm: true` to proceed."
                .into(),
        ));
    }

    let root = resolve_site_root(parsed.site_root.as_deref(), config)?;
    let target = resolve_contained_path(&root, &parsed.file_path)?;
    if !target.is_file() {
        return Err(AppError::NotFound(format!(
            "File not found: {}",
            target.display()
        )));
    }
    if !is_markdown_ext(&target) {
        return Err(AppError::InvalidPath(format!(
            "Refusing to delete non-Markdown file: {}",
            target.display()
        )));
    }

    let target_str = target.to_string_lossy().to_string();
    let delete_asset_folder = parsed.delete_asset_folder.unwrap_or(false);
    hexo::delete_post(&target_str, delete_asset_folder)?;

    Ok(json!({
        "deleted": true,
        "filePath": target_str,
        "deleteAssetFolder": delete_asset_folder,
    }))
}
