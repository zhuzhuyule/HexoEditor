import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppUpdateBanner } from "@/components/layout/AppUpdateBanner";
import {
  AppUpdateSettings,
  type AppUpdateSettingsProps,
} from "@/components/settings/AppUpdateSettings";
import {
  SettingsDialog,
  type SettingsDialogProps,
} from "@/components/settings/SettingsDialog";
import type { Locale } from "@/types";
import {
  DEFAULT_EDITOR_PREFS,
  DEFAULT_IMAGE_BED_SETTINGS,
} from "@/types/settings";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function findButton(label: string): HTMLButtonElement {
  const button = Array.from(document.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.trim() === label
  );
  if (!button) throw new Error(`button not found: ${label}`);
  return button;
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.click();
  });
}

function makeProps(
  overrides: Partial<AppUpdateSettingsProps> = {}
): AppUpdateSettingsProps {
  return {
    locale: "zh-CN",
    appVersion: "2.0.0",
    status: "idle",
    version: null,
    progress: { downloaded: 0, total: null },
    error: null,
    onCheck: vi.fn(),
    onRetry: vi.fn(),
    onInstall: vi.fn(),
    ...overrides,
  };
}

describe("app update UI", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  describe("AppUpdateSettings", () => {
    it("offers a manual check when idle and reports it", async () => {
      const props = makeProps();
      await act(async () => {
        root.render(<AppUpdateSettings {...props} />);
      });

      await click(findButton("检查更新"));

      expect(props.onCheck).toHaveBeenCalledTimes(1);
    });

    it("disables the check button while a check is running", async () => {
      const props = makeProps({ status: "checking" });
      await act(async () => {
        root.render(<AppUpdateSettings {...props} />);
      });

      const button = findButton("正在检查…");
      expect(button.hasAttribute("disabled")).toBe(true);
      await click(button);

      expect(props.onCheck).not.toHaveBeenCalled();
    });

    it("shows download progress for the announced version", async () => {
      const props = makeProps({
        status: "downloading",
        version: "2.0.1",
        progress: { downloaded: 512, total: 1024 },
      });
      await act(async () => {
        root.render(<AppUpdateSettings {...props} />);
      });

      expect(container.textContent).toContain("2.0.1");
      expect(container.textContent).toContain("50%");
    });

    it("shows the downloaded size when the total is unknown", async () => {
      const props = makeProps({
        status: "downloading",
        version: "2.0.1",
        progress: { downloaded: 1_500_000, total: null },
      });
      await act(async () => {
        root.render(<AppUpdateSettings {...props} />);
      });

      expect(container.textContent).toContain("1.4 MB");
    });

    it("installs a ready update on request", async () => {
      const props = makeProps({ status: "ready", version: "2.0.1" });
      await act(async () => {
        root.render(<AppUpdateSettings {...props} />);
      });

      await click(findButton("重启以完成更新"));

      expect(props.onInstall).toHaveBeenCalledTimes(1);
    });

    it("reports up-to-date and still allows another check", async () => {
      const props = makeProps({ status: "up-to-date" });
      await act(async () => {
        root.render(<AppUpdateSettings {...props} />);
      });

      expect(container.textContent).toContain("已是最新版本");
      await click(findButton("检查更新"));

      expect(props.onCheck).toHaveBeenCalledTimes(1);
    });

    it("surfaces the error and retries on request", async () => {
      const props = makeProps({ status: "error", error: "offline" });
      await act(async () => {
        root.render(<AppUpdateSettings {...props} />);
      });

      expect(container.textContent).toContain("offline");
      await click(findButton("重试"));

      expect(props.onRetry).toHaveBeenCalledTimes(1);
    });

    it("labels the controls in English", async () => {
      const props = makeProps({ locale: "en-US" as Locale });
      await act(async () => {
        root.render(<AppUpdateSettings {...props} />);
      });

      expect(findButton("Check for Updates")).toBeTruthy();
    });
  });

  describe("AppUpdateBanner", () => {
    it("restarts into a ready update or defers it", async () => {
      const props = {
        locale: "zh-CN" as Locale,
        status: "ready" as const,
        version: "2.0.1",
        error: null,
        onInstall: vi.fn(),
        onRetry: vi.fn(),
        onDismiss: vi.fn(),
      };
      await act(async () => {
        root.render(<AppUpdateBanner {...props} />);
      });
      expect(container.textContent).toContain("2.0.1");

      await click(findButton("立即更新"));
      await click(findButton("稍后"));

      expect(props.onInstall).toHaveBeenCalledTimes(1);
      expect(props.onDismiss).toHaveBeenCalledTimes(1);
    });

    it("offers a retry when the update failed", async () => {
      const props = {
        locale: "zh-CN" as Locale,
        status: "error" as const,
        version: "2.0.1",
        error: "disk full",
        onInstall: vi.fn(),
        onRetry: vi.fn(),
        onDismiss: vi.fn(),
      };
      await act(async () => {
        root.render(<AppUpdateBanner {...props} />);
      });

      expect(container.textContent).toContain("disk full");
      await click(findButton("重试"));

      expect(props.onRetry).toHaveBeenCalledTimes(1);
      expect(props.onInstall).not.toHaveBeenCalled();
    });
  });

  describe("SettingsDialog about section", () => {
    it("renders the update panel and forwards its actions", async () => {
      const onCheck = vi.fn();
      const props: SettingsDialogProps = {
        open: true,
        onOpenChange: () => {},
        locale: "zh-CN",
        initialSection: "about",
        appVersion: "2.0.0",
        onLocaleChange: () => {},
        autoSave: true,
        onAutoSaveChange: () => {},
        editorPrefs: DEFAULT_EDITOR_PREFS,
        onEditorPrefsChange: () => {},
        showLineNumbers: true,
        onShowLineNumbersChange: () => {},
        showToolbar: true,
        onShowToolbarChange: () => {},
        syncScroll: true,
        onSyncScrollChange: () => {},
        enableHexoTags: true,
        onEnableHexoTagsChange: () => {},
        themeCssLabel: "",
        hasActiveSite: false,
        imageBed: DEFAULT_IMAGE_BED_SETTINGS,
        onImageBedChange: () => {},
        appUpdate: {
          status: "idle",
          version: null,
          progress: { downloaded: 0, total: null },
          error: null,
          onCheck,
          onRetry: () => {},
          onInstall: () => {},
        },
      };

      await act(async () => {
        root.render(<SettingsDialog {...props} />);
      });
      await click(findButton("检查更新"));

      expect(onCheck).toHaveBeenCalledTimes(1);
    });
  });
});
