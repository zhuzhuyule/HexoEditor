pub mod protocol;
pub mod tools;

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWrite, AsyncWriteExt, BufReader};

pub use tools::McpServerConfig;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpServerInfo {
    pub binary_path: String,
    pub recommended_args: Vec<String>,
    pub example_config_json: String,
    pub supported_clients: Vec<String>,
}

pub fn build_mcp_server_info(site_root: Option<&str>) -> McpServerInfo {
    let binary_path = std::env::current_exe()
        .ok()
        .map(|p| p.to_string_lossy().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "hexo-editor".to_string());

    let mut recommended_args = vec!["--mcp".to_string()];
    if let Some(site) = site_root.map(str::trim).filter(|s| !s.is_empty()) {
        recommended_args.push("--site".to_string());
        recommended_args.push(site.to_string());
    }

    let example_config = json!({
        "mcpServers": {
            "hexo-editor": {
                "command": binary_path,
                "args": recommended_args
            }
        }
    });
    let example_config_json =
        serde_json::to_string_pretty(&example_config).unwrap_or_else(|_| "{}".to_string());

    McpServerInfo {
        binary_path,
        recommended_args,
        example_config_json,
        supported_clients: vec![
            "Claude Desktop".to_string(),
            "Cursor".to_string(),
            "Antigravity".to_string(),
            "OpenCode".to_string(),
        ],
    }
}

pub fn parse_cli_args_with_env(
    args: &[String],
    env_site: Option<&str>,
) -> Result<McpServerConfig, String> {
    let mut site_root: Option<PathBuf> = None;
    let mut allow_publish = false;
    let mut allow_delete = false;

    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        match arg {
            "--mcp" => {}
            "--allow-publish" => allow_publish = true,
            "--allow-delete" => allow_delete = true,
            "--site" => {
                i += 1;
                if i >= args.len() {
                    return Err("Missing directory path after `--site`".to_string());
                }
                let val = args[i].trim();
                if val.is_empty() {
                    return Err("`--site` directory path cannot be empty".to_string());
                }
                site_root = Some(PathBuf::from(val));
            }
            _ if arg.starts_with("--site=") => {
                let val = arg.trim_start_matches("--site=").trim();
                if val.is_empty() {
                    return Err("`--site=` directory path cannot be empty".to_string());
                }
                site_root = Some(PathBuf::from(val));
            }
            other => {
                eprintln!("[hexo-editor-mcp] Ignoring unrecognized argument: {}", other);
            }
        }
        i += 1;
    }

    if site_root.is_none() {
        if let Some(env_val) = env_site.map(str::trim).filter(|s| !s.is_empty()) {
            site_root = Some(PathBuf::from(env_val));
        }
    }

    Ok(McpServerConfig {
        site_root,
        allow_publish,
        allow_delete,
    })
}

pub fn parse_cli_args(args: &[String]) -> Result<McpServerConfig, String> {
    let env_site = std::env::var("HEXO_EDITOR_SITE").ok();
    parse_cli_args_with_env(args, env_site.as_deref())
}

pub async fn run_mcp_stdio<R, W>(
    reader: R,
    mut writer: W,
    config: McpServerConfig,
) -> std::io::Result<()>
where
    R: AsyncBufRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let mut lines = reader.lines();
    while let Some(line) = lines.next_line().await? {
        if line.trim().is_empty() {
            continue;
        }
        let cfg = config.clone();
        let response_opt = tokio::task::spawn_blocking(move || {
            protocol::handle_json_line(&line, &cfg)
        })
        .await
        .map_err(|e| std::io::Error::other(format!("MCP worker join error: {}", e)))?;

        if let Some(response) = response_opt {
            let serialized = serde_json::to_string(&response)
                .map_err(|e| std::io::Error::other(format!("JSON serialize error: {}", e)))?;
            writer.write_all(serialized.as_bytes()).await?;
            writer.write_all(b"\n").await?;
            writer.flush().await?;
        }
    }
    Ok(())
}

pub fn run_mcp_cli(args: &[String]) -> i32 {
    let config = match parse_cli_args(args) {
        Ok(cfg) => cfg,
        Err(msg) => {
            eprintln!("[hexo-editor-mcp] Argument error: {}", msg);
            return 2;
        }
    };

    let rt = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(rt) => rt,
        Err(e) => {
            eprintln!("[hexo-editor-mcp] Failed to start Tokio runtime: {}", e);
            return 1;
        }
    };

    let stdin = BufReader::new(tokio::io::stdin());
    let stdout = tokio::io::stdout();

    match rt.block_on(run_mcp_stdio(stdin, stdout, config)) {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("[hexo-editor-mcp] Stdio transport error: {}", e);
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use std::fs;
    use std::path::Path;
    use tempfile::TempDir;

    fn create_test_hexo_site() -> TempDir {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        fs::write(
            root.join("_config.yml"),
            "title: MCP Test Blog\nsubtitle: Notes\nauthor: Zac\nlanguage: zh-CN\nsource_dir: source\npost_asset_folder: true\n",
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

        fs::write(
            root.join("source/_posts/rust-mcp.md"),
            "---\ntitle: Building Rust MCP\ndate: 2026-05-01 10:00:00\ntags:\n  - Rust\n  - MCP\ncategories:\n  - Engineering\n---\n\nRust makes MCP servers fast and safe.\nSecond Line Keyword.\n",
        )
        .unwrap();
        fs::write(
            root.join("source/_drafts/draft-notes.md"),
            "---\ntitle: Secret Draft Idea\ntags:\n  - DraftTag\ncategories:\n  - Notes\n---\n\nDraft body content with secret phrase.\n",
        )
        .unwrap();

        let asset_dir = root.join("source/_posts/rust-mcp");
        fs::create_dir_all(&asset_dir).unwrap();
        fs::write(asset_dir.join("used.png"), b"png-used").unwrap();
        fs::write(asset_dir.join("orphan.png"), b"png-orphan").unwrap();
        fs::write(
            root.join("source/_posts/rust-mcp.md"),
            "---\ntitle: Building Rust MCP\ndate: 2026-05-01 10:00:00\ntags:\n  - Rust\n  - MCP\ncategories:\n  - Engineering\n---\n\nRust makes MCP servers fast and safe.\nSecond Line Keyword.\n![used](rust-mcp/used.png)\n",
        )
        .unwrap();

        dir
    }

    fn call_rpc(
        method: &str,
        id: Value,
        params: Value,
        config: &McpServerConfig,
    ) -> protocol::JsonRpcResponse {
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        protocol::handle_json_value(req, config).expect("expected JSON-RPC response")
    }

    fn parse_tool_json(resp: &protocol::JsonRpcResponse) -> (bool, Value) {
        let res = resp.result.as_ref().expect("expected result");
        let is_error = res["isError"].as_bool().unwrap_or(false);
        let text = res["content"][0]["text"].as_str().unwrap_or("");
        let parsed = serde_json::from_str(text).unwrap_or_else(|_| Value::String(text.to_string()));
        (is_error, parsed)
    }

    #[test]
    fn test_cli_flag_parsing_and_env_fallback() {
        let args = vec![
            "--mcp".into(),
            "--site=/tmp/my-site".into(),
            "--allow-publish".into(),
        ];
        let cfg = parse_cli_args_with_env(&args, Some("/tmp/env-site")).unwrap();
        assert_eq!(cfg.site_root, Some(PathBuf::from("/tmp/my-site")));
        assert!(cfg.allow_publish);
        assert!(!cfg.allow_delete);

        let args2 = vec![
            "--mcp".into(),
            "--site".into(),
            "/tmp/space-site".into(),
            "--allow-delete".into(),
        ];
        let cfg2 = parse_cli_args_with_env(&args2, None).unwrap();
        assert_eq!(cfg2.site_root, Some(PathBuf::from("/tmp/space-site")));
        assert!(!cfg2.allow_publish);
        assert!(cfg2.allow_delete);

        let args_env = vec!["--mcp".into()];
        let cfg_env = parse_cli_args_with_env(&args_env, Some("/tmp/env-site")).unwrap();
        assert_eq!(cfg_env.site_root, Some(PathBuf::from("/tmp/env-site")));

        let info = build_mcp_server_info(Some("/tmp/demo-site"));
        assert!(!info.binary_path.is_empty());
        assert_eq!(
            info.recommended_args,
            vec!["--mcp", "--site", "/tmp/demo-site"]
        );
        assert!(info.example_config_json.contains("hexo-editor"));
        assert!(info.supported_clients.contains(&"Claude Desktop".to_string()));
    }

    #[test]
    fn test_initialize_ping_and_notifications() {
        let cfg = McpServerConfig::default();

        let resp_2025 = call_rpc(
            "initialize",
            json!(1),
            json!({ "protocolVersion": "2025-03-26" }),
            &cfg,
        );
        let r1 = resp_2025.result.unwrap();
        assert_eq!(r1["protocolVersion"], "2025-03-26");
        assert_eq!(r1["serverInfo"]["name"], "hexo-editor");
        assert!(r1["capabilities"]["tools"].is_object());
        assert!(r1["capabilities"]["resources"].is_object());

        let resp_2024 = call_rpc(
            "initialize",
            json!(2),
            json!({ "protocolVersion": "2024-11-05" }),
            &cfg,
        );
        assert_eq!(resp_2024.result.unwrap()["protocolVersion"], "2024-11-05");

        // Notification must not produce a response
        let notif = json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized"
        });
        assert!(protocol::handle_json_value(notif, &cfg).is_none());

        let ping = call_rpc("ping", json!("p1"), json!({}), &cfg);
        assert_eq!(ping.result.unwrap(), json!({}));
    }

    #[test]
    fn test_tools_list_and_resources_list_read() {
        let site = create_test_hexo_site();
        let cfg = McpServerConfig {
            site_root: Some(site.path().to_path_buf()),
            allow_publish: false,
            allow_delete: false,
        };

        let tools_resp = call_rpc("tools/list", json!(1), json!({}), &cfg);
        let tools_arr = tools_resp.result.unwrap()["tools"].as_array().unwrap().clone();
        let names: Vec<&str> = tools_arr
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        for expected in [
            "get_site_info",
            "list_posts",
            "search_posts",
            "read_post",
            "scan_unused_images",
            "create_post",
            "update_post",
            "toggle_post_draft",
            "rename_post",
            "build_site",
            "publish_site",
            "delete_post",
        ] {
            assert!(names.contains(&expected), "Missing tool {}", expected);
        }

        let res_list = call_rpc("resources/list", json!(2), json!({}), &cfg);
        let uris: Vec<String> = res_list.result.unwrap()["resources"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|r| r["uri"].as_str().map(String::from))
            .collect();
        assert!(uris.contains(&"hexoeditor://site/context".to_string()));
        assert!(uris.contains(&"hexoeditor://site/posts".to_string()));

        let ctx_read = call_rpc(
            "resources/read",
            json!(3),
            json!({ "uri": "hexoeditor://site/context" }),
            &cfg,
        );
        let ctx_text = ctx_read.result.unwrap()["contents"][0]["text"]
            .as_str()
            .unwrap()
            .to_string();
        let ctx_json: Value = serde_json::from_str(&ctx_text).unwrap();
        assert_eq!(ctx_json["site"]["title"], "MCP Test Blog");

        let posts_read = call_rpc(
            "resources/read",
            json!(4),
            json!({ "uri": "hexoeditor://site/posts" }),
            &cfg,
        );
        let posts_text = posts_read.result.unwrap()["contents"][0]["text"]
            .as_str()
            .unwrap()
            .to_string();
        let posts_json: Value = serde_json::from_str(&posts_text).unwrap();
        assert_eq!(posts_json["posts"].as_array().unwrap().len(), 2);

        let unknown_res = call_rpc(
            "resources/read",
            json!(5),
            json!({ "uri": "hexoeditor://site/unknown" }),
            &cfg,
        );
        assert!(unknown_res.error.is_some());
    }

    #[test]
    fn test_read_search_and_path_traversal_protection() {
        let site = create_test_hexo_site();
        let outside = TempDir::new().unwrap();
        let outside_file = outside.path().join("secret.md");
        fs::write(&outside_file, "# Secret Outside File").unwrap();

        let cfg = McpServerConfig {
            site_root: Some(site.path().to_path_buf()),
            allow_publish: false,
            allow_delete: false,
        };

        // get_site_info
        let info_resp = call_rpc(
            "tools/call",
            json!(1),
            json!({ "name": "get_site_info", "arguments": {} }),
            &cfg,
        );
        let (is_err, info_val) = parse_tool_json(&info_resp);
        assert!(!is_err);
        assert_eq!(info_val["site"]["title"], "MCP Test Blog");
        assert_eq!(info_val["context"]["engine"], "hexo");

        // list_posts with filters
        let drafts_resp = call_rpc(
            "tools/call",
            json!(2),
            json!({ "name": "list_posts", "arguments": { "filter": "drafts", "tag": "DraftTag" } }),
            &cfg,
        );
        let (is_err, drafts_val) = parse_tool_json(&drafts_resp);
        assert!(!is_err);
        assert_eq!(drafts_val["total"], 1);
        assert_eq!(drafts_val["posts"][0]["title"], "Secret Draft Idea");

        // search_posts (case-insensitive & case-sensitive)
        let search_resp = call_rpc(
            "tools/call",
            json!(3),
            json!({ "name": "search_posts", "arguments": { "query": "second line keyword", "case_sensitive": false } }),
            &cfg,
        );
        let (is_err, search_val) = parse_tool_json(&search_resp);
        assert!(!is_err);
        assert_eq!(search_val["count"], 1);
        assert_eq!(
            search_val["results"][0]["matches"][0]["line"].as_u64(),
            Some(12)
        );

        let search_cs_miss = call_rpc(
            "tools/call",
            json!(4),
            json!({ "name": "search_posts", "arguments": { "query": "second line keyword", "case_sensitive": true } }),
            &cfg,
        );
        let (_, search_cs_val) = parse_tool_json(&search_cs_miss);
        assert_eq!(search_cs_val["count"], 0);

        // read_post valid (relative path)
        let read_ok = call_rpc(
            "tools/call",
            json!(5),
            json!({ "name": "read_post", "arguments": { "file_path": "source/_posts/rust-mcp.md" } }),
            &cfg,
        );
        let (is_err, read_val) = parse_tool_json(&read_ok);
        assert!(!is_err);
        assert!(read_val["content"]
            .as_str()
            .unwrap()
            .contains("Building Rust MCP"));

        // read_post path traversal rejection (relative & absolute)
        let read_rel_escape = call_rpc(
            "tools/call",
            json!(6),
            json!({ "name": "read_post", "arguments": { "file_path": "../outside.md" } }),
            &cfg,
        );
        let (is_err, err_val) = parse_tool_json(&read_rel_escape);
        assert!(is_err);
        assert!(err_val.as_str().unwrap().contains("escapes"));

        let read_abs_escape = call_rpc(
            "tools/call",
            json!(7),
            json!({ "name": "read_post", "arguments": { "file_path": outside_file.to_string_lossy() } }),
            &cfg,
        );
        let (is_err, err_val) = parse_tool_json(&read_abs_escape);
        assert!(is_err);
        assert!(err_val.as_str().unwrap().contains("escapes"));

        // scan_unused_images
        let scan_img = call_rpc(
            "tools/call",
            json!(8),
            json!({ "name": "scan_unused_images", "arguments": {} }),
            &cfg,
        );
        let (is_err, img_val) = parse_tool_json(&scan_img);
        assert!(!is_err);
        let unused = img_val["unusedImages"].as_array().unwrap();
        assert_eq!(unused.len(), 1);
        assert_eq!(unused[0]["fileName"], "orphan.png");
    }

    #[test]
    fn test_create_update_toggle_and_rename_post() {
        let site = create_test_hexo_site();
        let cfg = McpServerConfig {
            site_root: Some(site.path().to_path_buf()),
            allow_publish: false,
            allow_delete: false,
        };

        // create_post with body
        let create_resp = call_rpc(
            "tools/call",
            json!(1),
            json!({
                "name": "create_post",
                "arguments": {
                    "title": "MCP Lifecycle Post",
                    "is_draft": true,
                    "tags": ["Rust"],
                    "categories": ["Tech"],
                    "body": "# Intro\n\nHello MCP world!"
                }
            }),
            &cfg,
        );
        let (is_err, created_val) = parse_tool_json(&create_resp);
        assert!(!is_err, "create_post failed: {:?}", created_val);
        assert_eq!(created_val["isDraft"], true);
        let created_path = created_val["filePath"].as_str().unwrap().to_string();
        let raw_created = fs::read_to_string(&created_path).unwrap();
        assert!(raw_created.contains("Hello MCP world!"));
        assert!(raw_created.contains("title: MCP Lifecycle Post"));

        // update_post valid
        let updated_content = format!("{}\nAppended paragraph.\n", raw_created.trim_end());
        let update_resp = call_rpc(
            "tools/call",
            json!(2),
            json!({
                "name": "update_post",
                "arguments": {
                    "file_path": created_path,
                    "content": updated_content
                }
            }),
            &cfg,
        );
        let (is_err, _) = parse_tool_json(&update_resp);
        assert!(!is_err);
        assert!(fs::read_to_string(&created_path)
            .unwrap()
            .contains("Appended paragraph."));

        // update_post rejects non-markdown file (_config.yml)
        let update_cfg_resp = call_rpc(
            "tools/call",
            json!(3),
            json!({
                "name": "update_post",
                "arguments": {
                    "file_path": "_config.yml",
                    "content": "hacked: true"
                }
            }),
            &cfg,
        );
        let (is_err, _) = parse_tool_json(&update_cfg_resp);
        assert!(is_err);

        // toggle_post_draft
        let toggle_resp = call_rpc(
            "tools/call",
            json!(4),
            json!({
                "name": "toggle_post_draft",
                "arguments": {
                    "file_path": created_path
                }
            }),
            &cfg,
        );
        let (is_err, toggled_val) = parse_tool_json(&toggle_resp);
        assert!(!is_err);
        assert_eq!(toggled_val["isDraft"], false);
        let published_path = toggled_val["filePath"].as_str().unwrap().to_string();
        assert!(Path::new(&published_path).is_file());
        assert!(!Path::new(&created_path).exists());

        // rename_post
        let rename_resp = call_rpc(
            "tools/call",
            json!(5),
            json!({
                "name": "rename_post",
                "arguments": {
                    "old_file_path": published_path,
                    "new_title_or_slug": "Renamed MCP Post"
                }
            }),
            &cfg,
        );
        let (is_err, rename_val) = parse_tool_json(&rename_resp);
        assert!(!is_err, "rename_post failed: {:?}", rename_val);
        assert_eq!(rename_val["newSlug"], "Renamed-MCP-Post");
        let new_path = rename_val["newFilePath"].as_str().unwrap();
        assert!(Path::new(new_path).is_file());
        assert!(!Path::new(&published_path).exists());
    }

    #[test]
    fn test_guardrails_for_build_publish_and_delete() {
        let site = create_test_hexo_site();
        let target_post = site.path().join("source/_posts/rust-mcp.md");

        // 1. build_site rejects server / deploy
        let cfg_none = McpServerConfig {
            site_root: Some(site.path().to_path_buf()),
            allow_publish: false,
            allow_delete: false,
        };
        let build_server = call_rpc(
            "tools/call",
            json!(1),
            json!({ "name": "build_site", "arguments": { "action": "server" } }),
            &cfg_none,
        );
        let (is_err, _) = parse_tool_json(&build_server);
        assert!(is_err);

        // 2. publish_site denied when --allow-publish is false even with confirm: true
        let pub_denied_flag = call_rpc(
            "tools/call",
            json!(2),
            json!({ "name": "publish_site", "arguments": { "confirm": true } }),
            &cfg_none,
        );
        let (is_err, msg) = parse_tool_json(&pub_denied_flag);
        assert!(is_err);
        assert!(msg.as_str().unwrap().contains("--allow-publish"));

        // 3. publish_site denied when --allow-publish is true but confirm != true
        let cfg_pub = McpServerConfig {
            site_root: Some(site.path().to_path_buf()),
            allow_publish: true,
            allow_delete: false,
        };
        let pub_denied_confirm = call_rpc(
            "tools/call",
            json!(3),
            json!({ "name": "publish_site", "arguments": { "confirm": false } }),
            &cfg_pub,
        );
        let (is_err, msg) = parse_tool_json(&pub_denied_confirm);
        assert!(is_err);
        assert!(msg.as_str().unwrap().contains("confirm: true"));

        // 4. delete_post denied when --allow-delete is false even with confirm: true
        let del_denied_flag = call_rpc(
            "tools/call",
            json!(4),
            json!({
                "name": "delete_post",
                "arguments": { "file_path": target_post.to_string_lossy(), "confirm": true }
            }),
            &cfg_none,
        );
        let (is_err, msg) = parse_tool_json(&del_denied_flag);
        assert!(is_err);
        assert!(msg.as_str().unwrap().contains("--allow-delete"));
        assert!(target_post.is_file());

        // 5. delete_post denied when --allow-delete is true but confirm != true
        let cfg_del = McpServerConfig {
            site_root: Some(site.path().to_path_buf()),
            allow_publish: false,
            allow_delete: true,
        };
        let del_denied_confirm = call_rpc(
            "tools/call",
            json!(5),
            json!({
                "name": "delete_post",
                "arguments": { "file_path": target_post.to_string_lossy(), "confirm": false }
            }),
            &cfg_del,
        );
        let (is_err, msg) = parse_tool_json(&del_denied_confirm);
        assert!(is_err);
        assert!(msg.as_str().unwrap().contains("confirm: true"));
        assert!(target_post.is_file());

        // 6. delete_post rejects path outside site root even when both flag and confirm are true
        let outside = TempDir::new().unwrap();
        let outside_md = outside.path().join("victim.md");
        fs::write(&outside_md, "# Keep me").unwrap();
        let del_escape = call_rpc(
            "tools/call",
            json!(6),
            json!({
                "name": "delete_post",
                "arguments": { "file_path": outside_md.to_string_lossy(), "confirm": true }
            }),
            &cfg_del,
        );
        let (is_err, _) = parse_tool_json(&del_escape);
        assert!(is_err);
        assert!(outside_md.is_file());

        // 7. delete_post succeeds when BOTH --allow-delete AND confirm: true are set
        let del_ok = call_rpc(
            "tools/call",
            json!(7),
            json!({
                "name": "delete_post",
                "arguments": {
                    "file_path": target_post.to_string_lossy(),
                    "delete_asset_folder": true,
                    "confirm": true
                }
            }),
            &cfg_del,
        );
        let (is_err, del_val) = parse_tool_json(&del_ok);
        assert!(!is_err, "delete_post failed: {:?}", del_val);
        assert_eq!(del_val["deleted"], true);
        assert!(!target_post.exists());
        assert!(!site.path().join("source/_posts/rust-mcp").exists());
    }

    #[test]
    fn test_stdio_transport_roundtrip() {
        let site = create_test_hexo_site();
        let cfg = McpServerConfig {
            site_root: Some(site.path().to_path_buf()),
            allow_publish: false,
            allow_delete: false,
        };

        let input = concat!(
            "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2025-03-26\"}}\n",
            "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"get_site_info\",\"arguments\":{}}}\n"
        );

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();

        let output_bytes = rt.block_on(async {
            let reader = BufReader::new(std::io::Cursor::new(input.as_bytes()));
            let mut writer = Vec::new();
            run_mcp_stdio(reader, &mut writer, cfg).await.unwrap();
            writer
        });

        let output_str = String::from_utf8(output_bytes).unwrap();
        let lines: Vec<&str> = output_str.lines().collect();
        // Notification produces no output, so exactly 2 response lines
        assert_eq!(lines.len(), 2);

        let r1: Value = serde_json::from_str(lines[0]).unwrap();
        assert_eq!(r1["id"], 1);
        assert_eq!(r1["result"]["protocolVersion"], "2025-03-26");

        let r2: Value = serde_json::from_str(lines[1]).unwrap();
        assert_eq!(r2["id"], 2);
        assert_eq!(r2["result"]["isError"], false);
    }
}
