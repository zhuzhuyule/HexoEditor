# HexoEditor V2

基于 **Tauri v2 + Rust + React 19 + CodeMirror 6** 打造的原生轻量级桌面写作工作台，**原生支持 Hexo 与 Hugo 双静态博客引擎**（macOS 安装包体积约 ~17 MB）。

> **V1 归档提示**：原 V1 Electron 实现保留在 `v1-legacy` 分支与 `v1.x-archive` Tag，当前开发与发布以 V2 全新架构为准。

---

## 界面预览

### 双栏写作与实时预览工作台

> 支持固定像素宽可拖拽侧边栏、YAML/TOML Front-Matter 双向编辑、CodeMirror 6 单实例秒切，以及 KaTeX 公式、Mermaid 流程图与 Hexo 主题标签同步渲染。

![HexoEditor V2 双栏写作工作台](docs/images/workbench-split.png)

### 站点上下文感知 AI 写作助手

> 自动注入当前博客引擎、主题标签与全站分类词表，支持本地 ACP Agent / 站点 `.hexoeditor/prompts/*.md` 模板一键润色并确认回写。

![HexoEditor V2 站点感知 AI 写作助手](docs/images/ai-workbench.png)

### 本地 Agent 自动发现与多账号 ACP 配置

> 自动扫描本机 `Antigravity`、`OpenCode`、`Claude Code` 与 `Gemini CLI`，并支持通过独立环境变量配置多账号自定义 ACP Profile。

![HexoEditor V2 ACP 与多账号配置](docs/images/settings-acp.png)

---

## 核心特性

### 1. Hexo & Hugo 双引擎原生支持

打开站点根目录时自动识别引擎类型并适配对应的目录规范、Front-Matter 格式、资产目录与本地构建 CLI：

| 能力维度 | Hexo 引擎 | Hugo 引擎 |
| :--- | :--- | :--- |
| **站点配置识别** | 自动解析 `_config.yml`（`source_dir`、`post_asset_folder`、`permalink`、`theme`） | 自动识别 `hugo.toml` / `config.toml` / `config.yml` / `config.yaml` 及 `config/_default/*` |
| **Front-Matter 格式** | YAML (`---`) 双向属性栏与分类/标签全站补全 | 原生兼容 YAML (`---`) 与 TOML (`+++`)，支持 `draft` 状态切换 |
| **文档与图片资产** | 支持 `source/_posts`、`source/_drafts`、`post_asset_folder` 同名资产目录与 `source/images` | 原生支持 Hugo Page Bundles（`<slug>/index.md`）及同级资产自动迁移与相对路径解析 |
| **主题标签与样式** | 内置 NexT 等高频标签预处理（`note` / `tabs` / `codeblock` / `asset_img` 等）及本地主题 CSS 注入 | 原生 Markdown / KaTeX / Mermaid 渲染与实时站点内嵌预览 |
| **本地 CLI 控制台** | 一键运行 `hexo server` / `generate` / `deploy` / `clean` 与端口占用清理 | 一键运行 `hugo server -D` / `hugo` 构建、草稿预览与当前文章直达 URL |

同时支持无站点模式直接打开、编辑与保存任意本地 `.md` / `.markdown` 文件。

### 2. 极简浅色写作工作台

- **单 `EditorView` 缓存秒切**：多标签页切换复用底层 CodeMirror 6 实例与滚动/选区状态，支持百篇级站点毫秒级响应。
- **多级预览缓存与骨架屏**：异步 Markdown / KaTeX / Mermaid 渲染与 LRU 缓存，切换文章和分栏时平滑无卡顿；支持源码行号双向同步滚动。
- **克制可控的界面布局**：
  - 固定像素宽可拖拽侧边栏（全部 / 文章 / 草稿过滤、分类标签筛选、全文搜索、大纲导航）
  - **小 / 中 / 大**三档全局 UI 字号，以及编辑器字体、字号、行高、缩放与代码高亮主题自定义
  - **皮肤切换与 AI 配色**：内置 8 套经典主题（极简纸白、暖纸阅读、Catppuccin Latte/Mocha、Nord、Solarized、GitHub Dark、Tokyo Night），支持自然语言 AI 一键生成配色（含 WCAG 对比度保护）及 JSON 导入导出
  - 支持 **Overlay 无边框** 与 **系统原生标题栏** 一键切换
  - 四种视图模式：纯写作 / 分栏预览 / 纯阅读 / 专注模式（`Esc` 快速退出）
- **外部文件变更感知**：基于 Rust `notify` 监听磁盘变化（内置自写抑制），支持提示重载、自动同步或忽略。

### 3. 图片工作流与离线导出

- **本地图片管理**：剪贴板粘贴自动落盘（MD5 内容去重）、拖拽图片入库、HTML 粘贴转 Markdown（GFM）、点击预览图片快速重命名并同步更新正文引用。
- **多云图床集成**：基于 Rust（`reqwest` + Apache `opendal`）实现 **PicGo / PicList** 本地服务、**S3 / Cloudflare R2 / MinIO**、**阿里云 OSS** 与 **腾讯云 COS** 上传；支持批量替换链接与一键撤销远端上传。
- **未引用图片扫描清理**：全站级扫描文章资产目录与 `source/images` 中的孤儿图片（兼容中文与百分号编码路径），支持安全校验删除。
- **多格式导出**：一键导出静态自包含 **离线内联 HTML**（本地图片自动转 Base64 Data URI）以及基于排版样式的 **PDF 打印导出**。

### 4. 站点感知 AI 与 ACP 生态

- **零配置本地 Agent 自动发现**：跨平台扫描本机已安装的 ACP（Agent Client Protocol）与 CLI 工具，包括 **Antigravity (`agy acp`)**、**OpenCode (`opencode acp`)**、**Gemini CLI**、**Goose**、**Claude Code** 与 **Codex CLI**。
- **多账号自定义 ACP 配置**：支持配置多个自定义 ACP Agent Profile（独立命令、参数与环境变量），复用本地订阅或免费额度。
- **标准 API 与本地模型**：兼容 OpenAI-Compatible（DeepSeek、OpenRouter 等）、Anthropic Messages API 及 **Ollama / LM Studio**，所有密钥仅存本地且日志脱敏。
- **站点上下文深度协同**：请求自动附带精简的 `SiteContextSnapshot`（引擎类型、标签/分类词表、主题能力与当前文档资产）：
  - **Front-Matter 智能补全**：对齐全站已有分类/标签词表生成标题、摘要与关键词
  - **划词行内 Diff**：选中文本触发润色、精简、翻译或主题排版，红绿 Diff 预览确认后一键替换（支持 `⌘Z` 撤销）
  - **终端报错 AI 诊断**：CLI 执行失败或产生 `stderr` 时提供「AI 诊断」入口，结合站点配置定位根因
  - **站点级自定义模板**：在站点 `.hexoeditor/prompts/*.md` 中沉淀可随 Git 共享的自定义写作 Prompt 模板
- **内置 MCP Server（`stdio`）**：通过 `hexo-editor --mcp --site <dir>` 将文章读写检索、草稿切换、未引用图片扫描及受 `--allow-publish` / `--allow-delete` 护栏保护的构建发布能力暴露给 Claude Desktop、Cursor、Antigravity 与 OpenCode，支持设置页一键复制配置 JSON。

---

## 安装说明

前往 GitHub [Releases](../../releases) 下载对应平台安装包：

- **macOS**：`.dmg`（Apple Silicon `aarch64` / Intel `x86_64`）
- **Windows**：`.msi` / `.exe`
- **Linux**：`.deb` / `.AppImage`

### 自动更新

应用启动后会自动检查 GitHub Releases 的最新正式版：发现新版本即在后台下载，下载完成后右下角提示「立即更新」，重启应用即完成覆盖安装，无需重新下载安装包。也可以在「设置 → 关于与快捷键 → 应用更新」里手动检查。更新包使用 Tauri Updater 私钥签名，安装前由应用内置的公钥校验。

### macOS 签名与公证

`2.0.0` 起 macOS 安装包均使用 Apple Developer ID 签名并完成公证（notarized + stapled），拖入「应用程序」后可直接打开，不再需要移除隔离属性。可以在终端自行验证：

```bash
codesign --verify --deep --strict /Applications/HexoEditor.app
spctl --assess --type execute -vv /Applications/HexoEditor.app
```

---

## 常用快捷键速查

> Windows / Linux 平台请将 `⌘` 替换为 `Ctrl`，`⌥` 替换为 `Alt`。

| 快捷键 | 功能 |
| :--- | :--- |
| `⌘N` | 在当前站点新建文章（无站点时新建临时笔记） |
| `⌘O` | 打开本地 Markdown 文件 |
| `⌘S` | 保存当前文档 |
| `⌘⇧S` | 另存为 |
| `⌘⌥S` | 保存全部已修改标签页 |
| `⌘W` | 关闭当前标签页 |
| `⌘\` | 展开 / 收起左侧边栏 |
| `⌘K` | 打开全局命令面板 |
| `⌘,` | 打开设置中心 |
| `⌘⌥1` ~ `⌘⌥4` | 切换视图模式：写作 (`1`) / 分栏 (`2`) / 阅读 (`3`) / 专注 (`4`) |
| `⌘I` / `⌘B` | 选中文本斜体 / 加粗（Markdown 编辑快捷操作） |
| `⌘⇧I` | 插入本地图片 |
| `⌘⇧F` | 格式化当前 Markdown 表格（支持 CJK 等宽对齐） |

---

## 开发与构建

### 环境要求

- **Node.js** >= 20 & **pnpm** 9.x
- **Rust** stable toolchain（含 `clippy`）
- **Linux 额外依赖**（仅 Ubuntu/Debian 构建需要）：
  ```bash
  sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf libssl-dev libxdo-dev
  ```

### 常用命令

```bash
# 1. 安装前端依赖
pnpm install

# 2. 前端类型检查、单元测试与生产构建
pnpm typecheck
pnpm test
pnpm build

# 3. Rust 后端静态检查与单元测试
cd src-tauri && cargo clippy --all-targets -- -D warnings && cargo test

# 4. 启动桌面端开发模式 / 构建安装包
#    本地构建会同时生成签名的更新包，需要 updater 私钥（CI 从仓库 Secret 读取）
pnpm tauri dev
TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/hexoeditor.key)" TAURI_SIGNING_PRIVATE_KEY_PASSWORD="" pnpm tauri build
```

### 发布流程

1. 同步更新 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` 的版本号与 `CHANGELOG.md`。
2. 推送 `v*` Tag：[Release 工作流](.github/workflows/release.yml) 构建 Linux / Windows 安装包，签名更新包并直接发布为正式版（Tag 含 `-` 时标记为预发布）。
3. 在配置好 Apple 签名与公证凭据的 Mac 上构建并上传 macOS 包：

   ```bash
   node scripts/release-macos.mjs --upload
   ```

   凭据放在仓库根目录的 `.env.release.local`（已被 gitignore），格式见脚本头部注释。脚本会签名、公证并 staple 两个架构的 `.dmg` 与更新包，再把 `darwin-*` 条目合并进 `latest.json`。

---

## 开源协议

[GNU General Public License v3.0](./LICENSE)
