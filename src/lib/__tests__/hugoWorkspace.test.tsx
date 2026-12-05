import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FrontMatterBar } from "@/components/editor/FrontMatterBar";
import { LiveSitePreview } from "@/components/preview/LiveSitePreview";
import { NewPostDialog } from "@/components/sidebar/NewPostDialog";
import { Sidebar } from "@/components/sidebar/Sidebar";
import { HexoTerminalDrawer } from "@/components/terminal/HexoTerminalDrawer";
import { getPostSlugFromPath } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe("Hugo Page Bundle slug helpers, workspace UI, live preview & preflight labels", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it("extracts parent bundle slug for index.md while keeping regular file stems", () => {
    expect(
      getPostSlugFromPath(
        "/Users/zac/code/github/blog/my-blog/content/posts/diy-multi-region-vpn-stack/index.md"
      )
    ).toBe("diy-multi-region-vpn-stack");
    expect(
      getPostSlugFromPath(
        "/Users/zac/code/github/blog/my-blog/content/d/fxpeek-chrome-extension/index.md"
      )
    ).toBe("fxpeek-chrome-extension");
    expect(
      getPostSlugFromPath(
        "/Users/zac/code/github/vps-ops/docs/diy-vpn-node-architecture-guide.md"
      )
    ).toBe("diy-vpn-node-architecture-guide");
  });

  it("does not show spurious filename sync button when Page Bundle directory already matches title slug", () => {
    act(() => {
      root.render(
        <FrontMatterBar
          tab={{
            id: "tab-bundle",
            filePath:
              "/Users/zac/code/github/blog/my-blog/content/posts/diy-multi-region-vpn-stack/index.md",
            title: "diy-multi-region-vpn-stack",
            content: "---\ntitle: diy-multi-region-vpn-stack\ndate: 2026-12-02\n---\n\nBody",
            savedContent: "---\ntitle: diy-multi-region-vpn-stack\ndate: 2026-12-02\n---\n\nBody",
            isDirty: false,
            isDraft: false,
            isStandalone: false,
            siteRoot: "/Users/zac/code/github/blog/my-blog",
            postAssetFolder: true,
            sourceDir: "content",
            modifiedMs: 1,
            externalChange: null,
            cursorLine: 1,
            cursorCol: 1,
          }}
        />
      );
    });

    expect(container.textContent).not.toContain("同步重命名文件");
  });

  it("renders Hugo site domain/theme strip, section badges for content/d, and Hugo live preview copy", () => {
    useAppStore.setState({
      locale: "zh-CN",
      sidebarTab: "posts",
      filterTab: "all",
      activeSiteRoot: "/Users/zac/code/github/blog/my-blog",
      sites: [
        {
          rootPath: "/Users/zac/code/github/blog/my-blog",
          title: "Zac",
          addedAt: 1,
          engine: "hugo",
        },
      ],
      siteConfig: {
        engine: "hugo",
        rootPath: "/Users/zac/code/github/blog/my-blog",
        title: "Zac",
        url: "https://blog.ause.cc/",
        theme: "lowkey",
        deployStrategy: "git_ci",
        sourceDir: "content",
        postAssetFolder: true,
        defaultLayout: "post",
        hasPostsDir: true,
        hasDraftsDir: true,
        hasScaffoldPost: true,
      },
      posts: [
        {
          filePath: "/Users/zac/code/github/blog/my-blog/content/posts/blog-setup/index.md",
          fileName: "index.md",
          slug: "blog-setup",
          relativePath: "content/posts/blog-setup/index.md",
          title: "从零搭建 Hugo 博客",
          date: "2026-04-15",
          tags: ["Hugo"],
          categories: ["折腾"],
          isDraft: false,
          hasAssetFolder: true,
          excerpt: "",
          modifiedMs: 1,
        },
        {
          filePath:
            "/Users/zac/code/github/blog/my-blog/content/d/cloudflare/cloudflare-proxy-health-check.md",
          fileName: "cloudflare-proxy-health-check.md",
          slug: "cloudflare-proxy-health-check",
          relativePath: "content/d/cloudflare/cloudflare-proxy-health-check.md",
          title: "Cloudflare 转发与健全检测配置指南",
          date: "2026-04-16",
          tags: ["Cloudflare"],
          categories: ["Cloudflare"],
          isDraft: true,
          hasAssetFolder: false,
          excerpt: "",
          modifiedMs: 2,
        },
      ],
    });

    act(() => {
      root.render(
        <div>
          <Sidebar onRequestNewPost={() => {}} />
          <LiveSitePreview
            serverUrl={null}
            serverRunning={false}
            locale="zh-CN"
            engine="hugo"
          />
          <HexoTerminalDrawer
            status={{
              running: false,
              action: null,
              serverRunning: false,
              serverUrl: null,
              exitCode: null,
              message: null,
            }}
            logs={[]}
            open={false}
            onOpenChange={() => {}}
            onRunAction={() => {}}
            onStop={() => {}}
            onKillPort={() => {}}
            onClearLogs={() => {}}
            engine="hugo"
            deployStrategy="git_ci"
          />
        </div>
      );
    });

    expect(container.textContent).toContain("blog.ause.cc");
    expect(container.textContent).toContain("lowkey");
    expect(container.textContent).toContain("d/cloudflare");
    expect(container.textContent).toContain("Hugo 本地真机预览未启动");
    expect(
      container.querySelector('button[title="构建预检 (hugo --minify)"]')
    ).not.toBeNull();
  });

  it("renders Hugo content/d draft label and forwards custom slug to createNewPost", async () => {
    const createNewPostSpy = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({
      locale: "zh-CN",
      siteConfig: {
        engine: "hugo",
        rootPath: "/Users/zac/code/github/blog/my-blog",
        title: "Zac",
        sourceDir: "content",
        postAssetFolder: true,
        defaultLayout: "post",
        hasPostsDir: true,
        hasDraftsDir: true,
        hasScaffoldPost: true,
      },
      createNewPost: createNewPostSpy,
      allCategories: [],
      allTags: [],
    });

    await act(async () => {
      root.render(<NewPostDialog open={true} onOpenChange={() => {}} />);
    });

    expect(document.body.textContent).toContain("正式文章 (content/posts)");
    expect(document.body.textContent).toContain("草稿 (content/d)");

    const inputs = Array.from(document.body.querySelectorAll("input"));
    const titleInput = inputs[0]!;
    const slugInput = inputs[1]!;

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value"
      )!.set!;
      setter.call(titleInput, "自建多区域 VPN 节点架构指南");
      titleInput.dispatchEvent(new Event("input", { bubbles: true }));
      setter.call(slugInput, "diy-multi-region-vpn-stack");
      slugInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const form = document.body.querySelector("form")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(createNewPostSpy).toHaveBeenCalledWith({
      title: "自建多区域 VPN 节点架构指南",
      slug: "diy-multi-region-vpn-stack",
      isDraft: false,
      categories: [],
      tags: [],
    });
  });
});
