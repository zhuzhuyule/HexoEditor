import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ExternalChangeBanner } from "@/components/layout/ExternalChangeBanner";
import { TabBar } from "@/components/tabs/TabBar";
import { TooltipProvider } from "@/components/ui/tooltip";
import * as api from "@/lib/tauri/api";
import { DEFAULT_APP_THEME_ID } from "@/lib/theme/presets";
import { useAppStore } from "@/stores/useAppStore";
import type { EditorTab } from "@/types";
import { DEFAULT_EDITOR_PREFS } from "@/types/settings";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeTab(overrides: Partial<EditorTab> = {}): EditorTab {
  return {
    id: overrides.id ?? "tab-1",
    filePath: overrides.filePath ?? "/blog/content/posts/my-vpn/index.md",
    title: overrides.title ?? "VPN 架构指南",
    content: overrides.content ?? "# 初始标题\n\n初始正文",
    savedContent: overrides.savedContent ?? "# 初始标题\n\n初始正文",
    isDirty: overrides.isDirty ?? false,
    isDraft: overrides.isDraft ?? false,
    isStandalone: overrides.isStandalone ?? false,
    siteRoot: overrides.siteRoot ?? "/blog",
    postAssetFolder: overrides.postAssetFolder ?? true,
    sourceDir: overrides.sourceDir ?? "content",
    modifiedMs: overrides.modifiedMs ?? 1000,
    externalChange: overrides.externalChange ?? null,
    externalDiskContent: overrides.externalDiskContent ?? null,
    autoSyncedAt: overrides.autoSyncedAt ?? null,
    cursorLine: 1,
    cursorCol: 1,
  };
}

describe("Smart external sync, conflict lock, diff/fork & 1-click theme mode switch", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({
      locale: "zh-CN",
      tabs: [],
      activeTabId: null,
      posts: [],
      activeSiteRoot: "/blog",
      autoSave: true,
      editorPrefs: { ...DEFAULT_EDITOR_PREFS },
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it("auto-refreshes clean tabs under default prompt policy and shows manually dismissible updated notice without reload button", async () => {
    vi.spyOn(api, "readDocument").mockResolvedValue({
      filePath: "/blog/content/posts/my-vpn/index.md",
      content: "# 初始标题\n\n外部更新后的最新内容",
      modifiedMs: 2000,
    });
    vi.spyOn(api, "scanHexoSite").mockResolvedValue({
      config: {
        engine: "hugo",
        rootPath: "/blog",
        title: "Blog",
        sourceDir: "content",
        postAssetFolder: true,
        defaultLayout: "post",
        hasPostsDir: true,
        hasDraftsDir: true,
        hasScaffoldPost: false,
      },
      posts: [],
      allTags: [],
      allCategories: [],
    });

    const cleanTab = makeTab({ isDirty: false });
    useAppStore.setState({
      tabs: [cleanTab],
      activeTabId: cleanTab.id,
      viewMode: "read",
      editorPrefs: { ...DEFAULT_EDITOR_PREFS, externalChangePolicy: "prompt" },
    });

    await act(async () => {
      useAppStore.getState().handleExternalChange({
        filePath: "/blog/content/posts/my-vpn/index.md",
        kind: "modify",
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    const updatedTab = useAppStore.getState().tabs[0]!;
    expect(updatedTab.content).toBe("# 初始标题\n\n外部更新后的最新内容");
    expect(updatedTab.externalChange).toBeNull();
    expect(updatedTab.autoSyncedAt).toBeTypeOf("number");

    await act(async () => {
      root.render(<ExternalChangeBanner tab={updatedTab} />);
    });

    const banner = container.querySelector(
      '[data-testid="external-auto-sync-banner"]'
    );
    expect(banner).not.toBeNull();
    expect(banner!.textContent).toContain("文章已更新");
    expect(banner!.textContent).not.toContain("重新加载");

    const closeBtn = banner!.querySelector<HTMLButtonElement>("button")!;
    await act(async () => {
      closeBtn.click();
    });

    expect(useAppStore.getState().tabs[0]!.autoSyncedAt).toBeNull();
  });

  it("clears false-positive external change when dirty tab content matches disk content", async () => {
    vi.spyOn(api, "readDocument").mockResolvedValue({
      filePath: "/blog/content/posts/my-vpn/index.md",
      content: "# 相同内容",
      modifiedMs: 3000,
    });

    const sameContentDirtyTab = makeTab({
      content: "# 相同内容",
      savedContent: "# 旧内容",
      isDirty: true,
    });
    useAppStore.setState({
      tabs: [sameContentDirtyTab],
      activeTabId: sameContentDirtyTab.id,
    });

    await act(async () => {
      useAppStore.getState().handleExternalChange({
        filePath: "/blog/content/posts/my-vpn/index.md",
        kind: "modify",
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    const resolvedTab = useAppStore.getState().tabs[0]!;
    expect(resolvedTab.externalChange).toBeNull();
    expect(resolvedTab.isDirty).toBe(false);
    expect(resolvedTab.savedContent).toBe("# 相同内容");
  });

  it("locks dirty tab on conflict (blocking silent auto-save), renders Diff dialog, and forks sibling Page Bundle copy", async () => {
    vi.spyOn(api, "readDocument").mockResolvedValue({
      filePath: "/blog/content/posts/my-vpn/index.md",
      content: "# 标题\n\n磁盘上的外部版本行",
      modifiedMs: 4000,
    });
    const writeSpy = vi.spyOn(api, "writeDocument").mockResolvedValue(5000);
    vi.spyOn(api, "watchPath").mockResolvedValue();
    vi.spyOn(api, "scanHexoSite").mockResolvedValue({
      config: {
        engine: "hugo",
        rootPath: "/blog",
        title: "Blog",
        sourceDir: "content",
        postAssetFolder: true,
        defaultLayout: "post",
        hasPostsDir: true,
        hasDraftsDir: true,
        hasScaffoldPost: false,
      },
      posts: [],
      allTags: [],
      allCategories: [],
    });

    const dirtyTab = makeTab({
      id: "tab-conflict",
      content: "# 标题\n\n本地正在修改的未保存行",
      savedContent: "# 标题\n\n最初版本",
      isDirty: true,
    });
    useAppStore.setState({
      tabs: [dirtyTab],
      activeTabId: dirtyTab.id,
      autoSave: true,
    });

    await act(async () => {
      useAppStore.getState().handleExternalChange({
        filePath: "/blog/content/posts/my-vpn/index.md",
        kind: "modify",
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    const lockedTab = useAppStore.getState().tabs[0]!;
    expect(lockedTab.externalChange).not.toBeNull();
    expect(lockedTab.externalDiskContent).toBe("# 标题\n\n磁盘上的外部版本行");

    // Silent auto-save MUST be blocked while conflict-locked
    const silentSaved = await useAppStore
      .getState()
      .saveTab(lockedTab.id, true);
    expect(silentSaved).toBe(false);
    expect(writeSpy).not.toHaveBeenCalled();

    await act(async () => {
      root.render(<ExternalChangeBanner tab={lockedTab} />);
    });

    const diffBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("对比差异")
    );
    expect(diffBtn).toBeDefined();
    await act(async () => {
      diffBtn!.click();
    });

    expect(document.body.textContent).toContain("外部修改与当前内容对比");
    expect(document.body.textContent).toContain("磁盘上的外部版本行");
    expect(document.body.textContent).toContain("本地正在修改的未保存行");

    // Trigger "另存副本继续改" directly from the dialog
    const forkBtn = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.includes("另存副本继续改")
    );
    expect(forkBtn).toBeDefined();
    await act(async () => {
      forkBtn!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(writeSpy).toHaveBeenCalledWith(
      "/blog/content/posts/my-vpn-copy/index.md",
      "# 标题\n\n本地正在修改的未保存行"
    );

    const allTabs = useAppStore.getState().tabs;
    expect(allTabs).toHaveLength(2);
    // Original tab reloaded cleanly to disk version & unlocked
    expect(allTabs[0]!.filePath).toBe("/blog/content/posts/my-vpn/index.md");
    expect(allTabs[0]!.content).toBe("# 标题\n\n磁盘上的外部版本行");
    expect(allTabs[0]!.isDirty).toBe(false);
    expect(allTabs[0]!.externalChange).toBeNull();

    // New sibling copy tab holds the user's edits and is active
    expect(allTabs[1]!.filePath).toBe(
      "/blog/content/posts/my-vpn-copy/index.md"
    );
    expect(allTabs[1]!.content).toBe("# 标题\n\n本地正在修改的未保存行");
    expect(useAppStore.getState().activeTabId).toBe(allTabs[1]!.id);
  });

  it("switches Light / Dark themes in 1 click from TabBar while remembering preferred light/dark presets and keeping default light", async () => {
    expect(useAppStore.getState().editorPrefs.appThemeId).toBe(
      DEFAULT_APP_THEME_ID
    );

    await act(async () => {
      root.render(
        <TooltipProvider>
          <TabBar
            onRequestCloseTab={() => {}}
            onOpenCommandPalette={() => {}}
            onOpenSettings={() => {}}
            onOpenImageManager={() => {}}
            onExportHtml={() => {}}
            onExportPdf={() => {}}
          />
        </TooltipProvider>
      );
    });

    const toggleBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="toggle-theme-mode-btn"]'
    );
    expect(toggleBtn).not.toBeNull();

    // 1. Default paper-light -> github-dark
    await act(async () => {
      toggleBtn!.click();
    });
    expect(useAppStore.getState().editorPrefs.appThemeId).toBe("github-dark");
    expect(useAppStore.getState().editorPrefs.codeTheme).toBe("github-dark");

    // 2. User picks tokyo-night while in dark mode, then toggles back to light -> returns to paper-light
    await act(async () => {
      useAppStore.getState().setEditorPrefs({
        appThemeId: "tokyo-night",
        codeTheme: "atom-one-dark",
      });
    });
    await act(async () => {
      toggleBtn!.click();
    });
    expect(useAppStore.getState().editorPrefs.appThemeId).toBe("paper-light");
    expect(useAppStore.getState().editorPrefs.codeTheme).toBe("github-light");

    // 3. Toggling dark again remembers tokyo-night!
    await act(async () => {
      toggleBtn!.click();
    });
    expect(useAppStore.getState().editorPrefs.appThemeId).toBe("tokyo-night");
    expect(useAppStore.getState().editorPrefs.codeTheme).toBe("atom-one-dark");

    // 4. Catppuccin Latte smart-pairs with Catppuccin Mocha when no prior dark preference is set
    await act(async () => {
      useAppStore.setState({
        editorPrefs: {
          ...DEFAULT_EDITOR_PREFS,
          appThemeId: "catppuccin-latte",
          codeTheme: "atom-one-light",
        },
      });
      useAppStore.getState().toggleThemeMode();
    });
    expect(useAppStore.getState().editorPrefs.appThemeId).toBe(
      "catppuccin-mocha"
    );
    expect(useAppStore.getState().editorPrefs.codeTheme).toBe("atom-one-dark");
  });
});
