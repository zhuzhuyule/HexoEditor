<p align="center">
  <img src="docs/images/readme-hero.svg" width="100%" alt="HexoEditor V2：面向 Hexo 与 Hugo 的原生轻量 Markdown 桌面写作工作台">
</p>

<p align="center">
  <a href="https://github.com/zhuzhuyule/HexoEditor/releases/latest"><img src="https://img.shields.io/github/v/release/zhuzhuyule/HexoEditor?style=flat-square" alt="Latest release"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-1F2328?style=flat-square" alt="License: GPL-3.0"></a>
  <a href="https://github.com/zhuzhuyule/HexoEditor/releases/latest"><img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-1F2328?style=flat-square" alt="Platforms: macOS, Windows, Linux"></a>
  <a href="https://github.com/zhuzhuyule/HexoEditor/stargazers"><img src="https://img.shields.io/github/stars/zhuzhuyule/HexoEditor?style=flat-square" alt="GitHub Stars"></a>
</p>

**HexoEditor** 是一个桌面写作工作台：打开博客目录，就能写文章、管图片、调 AI、跑本地预览和部署。它原生识别 **Hexo** 与 **Hugo** 的目录规范，没有站点时也能当普通 Markdown 编辑器用。应用由 Tauri v2 + Rust 构建，不捆绑浏览器内核。

[核心功能](#核心功能) · [支持范围](#支持范围) · [关联的服务](#关联的服务) · [底层变化](#底层变化从-v1-到-v2) · [安装](#安装) · [快捷键](#常用快捷键) · [开发与发布](#开发与构建) · [支持项目](#支持这个项目)

## 界面预览

**双栏写作与实时预览**：可拖拽侧边栏、Front-Matter 属性栏，以及 KaTeX、Mermaid 与主题标签的同步渲染。

![HexoEditor V2 双栏写作与实时预览工作台](docs/images/workbench-split.png)

**站点感知的 AI 写作助手**：自动带入当前博客引擎、主题标签与全站分类词表，AI 结果以 Diff 预览，确认后才回写。

![HexoEditor V2 站点感知 AI 写作助手](docs/images/ai-workbench.png)

**本地 Agent 自动发现与多账号 ACP 配置**

![HexoEditor V2 本地 Agent 自动发现与 ACP 配置](docs/images/settings-acp.png)

## 核心功能

### 写作与编辑

- **多标签，单编辑器实例**：所有标签页共用一个 CodeMirror 6 实例，切换文章时保留各自的滚动位置与选区，百篇规模的站点也能即时切换。
- **Front-Matter 属性栏**：直接编辑标题、日期、分类、标签，YAML（`---`）与 TOML（`+++`）双向同步。
- **实时预览**：Markdown、KaTeX 公式、Mermaid 图表、代码高亮与任务列表，渲染结果按文档缓存，源码与预览双向同步滚动。
- **站点内嵌预览**：在应用里直接打开 `hexo s` / `hugo server` 的页面，并定位到当前文章。
- **外部变更保护**：文件在应用外被修改时，未改动的文档自动刷新；有未保存改动的文档会暂停自动保存，由你对比差异后选择「采用磁盘版」「保留当前」或「另存副本继续改」。

### Hexo 与 Hugo 工程化

打开站点根目录时自动识别引擎，并适配各自的目录规范、资产路径与构建命令：

| 能力维度 | Hexo | Hugo |
| :--- | :--- | :--- |
| **站点配置** | 解析 `_config.yml`（`source_dir`、`post_asset_folder`、`permalink`、`theme`） | 识别 `hugo.toml` / `config.*` 与 `config/_default/*` |
| **Front-Matter** | YAML（`---`） | YAML（`---`）与 TOML（`+++`） |
| **文章与草稿** | `source/_posts`、`source/_drafts` | `content/posts`；`content/d` 草稿分区或 `draft: true` |
| **图片资产** | `post_asset_folder` 同名目录、`source/images` | Page Bundle（`<slug>/index.md`）与同级资产 |
| **主题标签** | 内置 NexT 等主题标签预处理（`note`、`tabs`、`codeblock`、`asset_img` 等），可注入本地主题 CSS | 原生 Markdown 渲染与站点内嵌预览 |
| **控制台命令** | `hexo server` / `generate` / `deploy` / `generate -d` / `clean` | `hugo server` / 构建 / `hugo deploy` / 清理输出目录 |

- **多站点工作区**：侧边栏维护站点列表，随时切换或添加站点。
- **纯 Markdown 目录**：没有 `hexo` / `hugo` 脚手架的文件夹也能当工作区，直接在里面新建和管理文档。
- **单文件模式**：不建站点，直接打开、编辑、保存任意 `.md` / `.markdown` 文件。
- **预览服务接管**：端口被占用时一键释放；检测到已经在运行的 `hexo s` / `hugo server` 时直接接入，不重复启动。

### 图片工作流

- **粘贴与拖拽入库**：剪贴板截图、拖拽图片自动保存到站点，按 MD5 去重。
- **HTML 粘贴转 Markdown**：从网页复制的富文本自动转成 GFM。
- **重命名联动**：在预览里点击图片即可重命名，正文引用同步更新。
- **多图床上传**：PicGo / PicList、S3 兼容存储（Cloudflare R2、MinIO 等）、阿里云 OSS、腾讯云 COS；支持批量替换链接与撤销远端上传。
- **未引用图片扫描**：全站找出不再被文章引用的图片，确认后删除。

### AI 写作助手

- **接入方式**
  - **ACP Agent**：自动发现本机的 Antigravity、OpenCode、Gemini CLI、Hermes Agent、Qwen Code、Cline、CodeBuddy Code、Goose、Claude Code、Codex，可配置多个账号 Profile。
  - **API 与本地模型**：OpenAI-Compatible（DeepSeek、OpenRouter 等）、Anthropic Messages、Ollama / LM Studio。密钥只存在本机。
- **懂你的站点**：每次请求自动附带引擎类型、分类与标签词表、主题能力和当前文档的图片清单，因此可以：
  - 按全站已有的分类和标签补全 Front-Matter；
  - 对选中文本做润色、精简、翻译，结果以红绿 Diff 预览，确认后替换；
  - 在 `hexo` / `hugo` 命令报错时结合站点配置给出诊断。
- **站点级提示词模板**：把常用 Prompt 存进站点的 `.hexoeditor/prompts/*.md`，随 Git 一起共享。
- **内置 MCP Server**：让其它 AI 客户端也能读写你的站点，见[关联的服务](#关联的服务)。

### 界面与主题

- **8 套内置皮肤**：极简纸白、暖纸阅读、Catppuccin Latte / Mocha、Nord Snow、Solarized Light、GitHub Dark Dimmed、Tokyo Night；深浅色一键切换。
- **AI 配色**：用自然语言生成整套配色，带 WCAG 对比度保护，支持 JSON 导入导出。
- **顺手的布局**：固定像素宽的可拖拽侧边栏、三档界面字号、编辑器字体 / 字号 / 行高 / 缩放、Overlay 与系统标题栏切换。
- **四种视图模式**：写作、分栏、阅读、专注。

### 导出与更新

- **离线 HTML**：导出单个自包含 HTML，本地图片内联为 Data URI。
- **PDF**：按排版样式打印导出。
- **应用内自动更新**：新版本在后台下载，重启即可完成覆盖安装，见[自动更新](#自动更新)。

## 支持范围

| 类别 | 支持内容 |
| :--- | :--- |
| **桌面平台** | macOS（Apple Silicon / Intel，签名并公证）· Windows x64 · Linux x64 |
| **安装包** | `.dmg` · `.exe`（NSIS）/ `.msi` · `.AppImage` / `.deb` / `.rpm` |
| **博客引擎** | Hexo · Hugo · 纯 Markdown 目录 · 单个 `.md` / `.markdown` 文件 |
| **Front-Matter** | YAML（`---`）· TOML（`+++`） |
| **内容渲染** | Markdown 与任务列表 · KaTeX 公式 · Mermaid 图表 · 代码高亮（highlight.js）· NexT 等主题标签 |
| **AI Agent** | Antigravity · OpenCode · Gemini CLI · Hermes Agent · Qwen Code · Cline · CodeBuddy Code · Goose · Claude Code · Codex |
| **AI API** | OpenAI-Compatible · Anthropic Messages · Ollama / LM Studio |
| **图床** | PicGo / PicList · S3 / Cloudflare R2 / MinIO · 阿里云 OSS · 腾讯云 COS |
| **MCP 客户端** | Claude Desktop · Cursor · Antigravity · OpenCode，以及任意支持 stdio 的 MCP 客户端 |
| **导出** | 离线单文件 HTML · PDF |
| **界面语言** | 简体中文 · English |

## 关联的服务

HexoEditor 本身是离线应用，写作、预览、导出都不需要联网。下面这些服务决定它能多做多少事，全部可选。

<img src="docs/images/readme-services.svg" width="100%" alt="HexoEditor 关联服务示意：左侧是本机的站点目录、hexo 与 hugo 命令行、ACP Agent 和本地模型；右侧是 AI API、图床服务和 GitHub Releases；下方通过内置 MCP Server 对外提供站点。">

| 服务 | 用途 | 在哪里配置 |
| :--- | :--- | :--- |
| `hexo` / `hugo` 命令行 | 本地预览、构建、部署；纯写作不需要 | 装在本机即可，应用会自动查找（含 nvm / fnm 的 Node 目录） |
| ACP Agent | AI 助手与行内改写 | 设置 → AI 助手 |
| AI API、Ollama / LM Studio | 同上，走云端 API 或本地模型 | 设置 → AI 助手 |
| PicGo / PicList、S3 / R2 / MinIO、阿里云 OSS、腾讯云 COS | 图片上传到图床并替换链接 | 设置 → 图床配置 |
| GitHub Releases | 发布版下载与应用内自动更新（需联网） | 内置，无需配置 |
| MCP 客户端 | 让 Claude Desktop、Cursor 等 Agent 读写站点 | 设置 → AI 助手 → MCP Server，一键复制配置 |

### 内置 MCP Server

HexoEditor 可以把自己当作一个 MCP Server 运行：

```bash
hexo-editor --mcp --site /path/to/blog
```

它提供 12 个工具：`get_site_info`、`list_posts`、`search_posts`、`read_post`、`scan_unused_images`、`create_post`、`update_post`、`toggle_post_draft`、`rename_post`、`build_site`、`publish_site`、`delete_post`，以及「站点 AI 上下文」「站点文章索引」两个资源。发布与删除默认关闭，需要显式加上 `--allow-publish` / `--allow-delete`。

## 底层变化：从 V1 到 V2

V1 基于 Electron，只服务 Hexo，现在保留在 `v1-legacy` 分支与 `v1.x-archive` Tag。V2 重写了整个应用：

| 维度 | V1 | V2 |
| :--- | :--- | :--- |
| **运行时** | Electron 1.x，每个安装包自带 Chromium 与 Node.js | Tauri v2，使用系统自带的 WebView，后端是 Rust |
| **界面** | jQuery + CodeMirror | React 19 + Zustand + CodeMirror 6 + Tailwind CSS |
| **预览与构建** | 应用内自带一套 Hexo 渲染链 | 预览用 markdown-it + KaTeX + Mermaid；构建与部署调用本机的 `hexo` / `hugo`，结果与命令行一致 |
| **网络与存储** | 七牛、腾讯云 SDK | Rust `reqwest` + Apache `opendal`，统一对接 S3 / OSS / COS |
| **博客引擎** | Hexo | Hexo + Hugo + 纯 Markdown 目录 + 单文件 |
| **AI** | 无 | ACP Agent、OpenAI 兼容 / Anthropic / Ollama，内置 MCP Server |
| **安装包** | — | macOS `.dmg` 约 9 MB |

V2 的发布链也是新的：GitHub Actions 构建并发布 Linux / Windows 安装包，macOS 安装包在本机签名并公证，应用启动后自动检查新版本、校验签名后静默下载。

## 安装

前往 [Releases](https://github.com/zhuzhuyule/HexoEditor/releases/latest) 下载对应平台的安装包（体积以 v2.0.0 为例）：

| 平台 | 文件 | 体积 |
| :--- | :--- | :--- |
| macOS · Apple Silicon | `HexoEditor_<版本>_aarch64.dmg` | 约 9 MB |
| macOS · Intel | `HexoEditor_<版本>_x64.dmg` | 约 9.5 MB |
| Windows | `HexoEditor_<版本>_x64-setup.exe`（NSIS）或 `.msi` | 约 7 MB / 9 MB |
| Linux | `.AppImage`、`.deb` 或 `.rpm` | 约 87 MB / 9 MB / 9 MB |

Linux 的 AppImage 把 WebKitGTK 等依赖一起打包，所以比其它包大。

### 上手

1. 打开应用，点「添加站点」选择博客根目录；或者按 `⌘O` 直接打开一个 Markdown 文件。
2. 开始写作。默认手动保存（`⌘S`），需要的话在设置里开启自动保存。
3. 要看真实站点效果或部署时，展开底部的终端控制台。

### 自动更新

应用启动后会自动检查 GitHub Releases 的最新正式版：发现新版本即在后台下载，下载完成后右下角提示「立即更新」，重启应用即完成覆盖安装，无需重新下载安装包。也可以在「设置 → 关于与快捷键 → 应用更新」里手动检查。更新包使用 Tauri Updater 私钥签名，安装前由应用内置的公钥校验。

### macOS 签名与公证

`2.0.0` 起 macOS 安装包均使用 Apple Developer ID 签名并完成公证（notarized + stapled），拖入「应用程序」后可直接打开，不再需要移除隔离属性。可以在终端自行验证：

```bash
codesign --verify --deep --strict /Applications/HexoEditor.app
spctl --assess --type execute -vv /Applications/HexoEditor.app
```

## 常用快捷键

> Windows / Linux 平台请将 `⌘` 替换为 `Ctrl`，`⌥` 替换为 `Alt`。

| 快捷键 | 功能 |
| :--- | :--- |
| `⌘N` | 在当前站点新建文章（无站点时新建临时笔记） |
| `⌘O` | 打开本地 Markdown 文件 |
| `⌘S` | 保存当前文档 |
| `⌘⇧S` | 另存为 |
| `⌘⌥S` | 保存全部已修改标签页 |
| `⌘W` | 关闭当前标签页 |
| `⌘\` | 展开 / 收起左侧侧边栏 |
| `⌘K` | 打开全局命令面板 |
| `⌘,` | 打开设置中心 |
| `⌘⌥1` ~ `⌘⌥4` | 切换视图模式：写作 (`1`) / 分栏 (`2`) / 阅读 (`3`) / 专注 (`4`) |
| `⌘I` / `⌘B` | 选中文本斜体 / 加粗（Markdown 编辑快捷操作） |
| `⌘⇧I` | 插入本地图片 |
| `⌘⇧F` | 格式化当前 Markdown 表格（支持 CJK 等宽对齐） |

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

## 支持这个项目

HexoEditor 开源免费。如果它帮你省下了时间，顺手点一颗 **Star**、分享给身边写博客的朋友，或在 [Issues](https://github.com/zhuzhuyule/HexoEditor/issues) 提一条建议，就是对持续维护最大的支持。

也想请作者喝杯咖啡的话，可以通过下面任一方式（完全自愿）：

<p align="center">
  <a href="https://ko-fi.com/E1V62BT4K7"><img src="https://ko-fi.com/img/githubbutton_sm.svg" alt="在 Ko-fi 上请作者喝杯咖啡"></a>
</p>

- **Ko-fi**：<https://ko-fi.com/E1V62BT4K7>
- **开源支持中心**：<https://support.ause.cc/>

## 开源协议

[GNU General Public License v3.0](./LICENSE)
