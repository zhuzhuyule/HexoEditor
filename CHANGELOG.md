# Changelog

All notable changes to HexoEditor will be documented in this file.

## [2.0.0] - 2026-12-05

### Highlights
- **Stable V2 Release**: First non-prerelease of the Tauri v2 rewrite, published directly as a GitHub release.
- **In-App Auto-Update**: Checks GitHub Releases shortly after launch, downloads a new version in the background, and installs it on restart ("立即更新 / Restart to Update"); a manual check lives under Settings → About. Update packages are signed with a Tauri updater key and verified by the app before installation.
- **Signed & Notarized macOS Builds**: The `aarch64` and `x86_64` `.dmg` files are Developer ID signed, notarized, and stapled, so Gatekeeper accepts them without `xattr` workarounds.

### Added since 2.0.0-beta.1
- Multi-site workspace: a site list with "添加站点", plus a plain Markdown directory workspace mode that needs no Hexo / Hugo scaffold.
- Hugo multi-section drafts (`content/d`) with a custom folder / slug and moves between post and draft sections.
- External-change conflict handling: a tab with unsaved edits locks auto-save when its file changes on disk, with unified / split diff and "另存副本继续改" / "采用磁盘版" resolution.
- Light / dark quick toggle, attaching to an already-running `hexo s` / `hugo server` preview, and Hugo deploy strategy detection.
- Built-in MCP stdio server with a settings config card, preset skins with the AI theme generator and JSON import / export, and ACP v1.2 model discovery with Free-First ranking.

### Release Process
- Linux and Windows: pushing a `v*` tag runs the Release workflow, which signs the updater artifacts and publishes a stable release (tags containing `-` are marked prerelease).
- macOS: `node scripts/release-macos.mjs --upload` builds, notarizes, and attaches the signed bundles, then merges the `darwin-*` entries into `latest.json`.

## [2.0.0-beta.1] - 2026-11-26

### Highlights
- **Architecture Rewrite (V1 Electron -> V2 Tauri v2 + Rust)**: Rebuilt from the ground up on Tauri v2, Rust, React 19, Zustand, and CodeMirror 6, reducing macOS bundle size to ~17 MB with native file watching (`notify`) and multi-tab `EditorView` caching.
- **Hexo & Hugo Dual-Engine Support**: Added native Hugo site detection (`hugo.toml` / `config.*` / `config/_default/*`), YAML (`---`) and TOML (`+++`) Front-Matter parsing, Page Bundles (`<slug>/index.md`), and `hugo server -D` / build integration alongside full Hexo support (`_config.yml`, `post_asset_folder`, NexT theme tags, and `hexo s/g/d`).
- **Site-Aware AI & ACP Workbench**:
  - Cross-platform local Agent auto-discovery (`agy acp`, `opencode acp`, Gemini CLI, Goose, Claude Code, Codex CLI) and multi-account custom ACP profiles.
  - Standard API providers (OpenAI-Compatible, Anthropic, Ollama/LM Studio) with local-only key storage and log redaction.
  - `SiteContextSnapshot` injection, Front-Matter completion, inline selection Diff editing, terminal error AI diagnostics, and site-level `.hexoeditor/prompts/*.md` templates.
- **Image Workflow & Document Export**:
  - Clipboard MD5-deduplicated local paste, drag-and-drop import, preview image renaming, and site-wide unused image scanner/cleaner.
  - Multi-provider image bed uploads (PicGo/PicList, S3/R2/MinIO, Aliyun OSS, Tencent COS) with batch link replacement and remote undo.
  - Standalone offline HTML export (inlined Base64 images) and styled PDF print export.
- **UX & Performance Polish**:
  - Non-blocking preview rendering cache with skeleton loading, CJK-aligned Markdown table formatting, and line-anchored bidirectional scroll sync.
  - Fixed-pixel resizable sidebar, small/medium/large UI font sizing, and Overlay/system titlebar mode switching.
