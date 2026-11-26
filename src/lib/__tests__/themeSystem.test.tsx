import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { act, createRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MarkdownEditor,
  type MarkdownEditorHandle,
} from "@/components/editor/MarkdownEditor";
import { ThemeSettingsSection } from "@/components/settings/ThemeSettingsSection";
import * as aiApi from "@/lib/tauri/aiApi";
import { generateThemeWithAi } from "@/lib/theme/aiTheme";
import {
  applyAppTheme,
  exportThemeToJson,
  parseImportedThemeJson,
  resolveAppTheme,
  THEME_TOKEN_CSS_VAR_MAP,
} from "@/lib/theme/applyTheme";
import {
  contrastRatio,
  ensureAccessibleThemeTokens,
  normalizeHexColor,
} from "@/lib/theme/contrast";
import { BUILTIN_APP_THEMES, DEFAULT_APP_THEME_ID } from "@/lib/theme/presets";
import { useAppStore } from "@/stores/useAppStore";
import { DEFAULT_AI_SETTINGS, type AiStreamEvent } from "@/types/ai";
import { DEFAULT_EDITOR_PREFS, type EditorPreferences } from "@/types/settings";
import type { AppThemeTokens, CustomAppTheme } from "@/types/theme";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: function* () {},
    }) as unknown as DOMRectList;
}
if (typeof Range !== "undefined" && !Range.prototype.getBoundingClientRect) {
  Range.prototype.getBoundingClientRect = () =>
    ({
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      width: 0,
      height: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
}

describe("Theme System, Contrast Accessibility, AI Palette & CodeMirror Preservation", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    applyAppTheme(resolveAppTheme(DEFAULT_APP_THEME_ID));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await act(async () => {
      root.unmount();
    });
    container.remove();
    applyAppTheme(resolveAppTheme(DEFAULT_APP_THEME_ID));
  });

  it("defines 8 built-in presets with exact paper-light V2 fidelity and WCAG 2.1 contrast", () => {
    const ids = BUILTIN_APP_THEMES.map((t) => t.id);
    expect(ids).toEqual([
      "paper-light",
      "warm-paper",
      "catppuccin-latte",
      "nord-light",
      "solarized-light",
      "github-dark",
      "tokyo-night",
      "catppuccin-mocha",
    ]);

    expect(DEFAULT_APP_THEME_ID).toBe("paper-light");
    expect(DEFAULT_EDITOR_PREFS.appThemeId).toBe("paper-light");

    const paper = BUILTIN_APP_THEMES[0];
    expect(paper.mode).toBe("light");
    expect(paper.recommendedCodeTheme).toBe("github-light");
    expect(paper.tokens.bgApp).toBe("#ffffff");
    expect(paper.tokens.bgSidebar).toBe("#fafafb");
    expect(paper.tokens.bgEditor).toBe("#f8f8f9");
    expect(paper.tokens.textPrimary).toBe("#18181b");
    expect(paper.tokens.link).toBe("#2563eb");

    for (const preset of BUILTIN_APP_THEMES) {
      expect(Object.keys(preset.tokens)).toHaveLength(18);
      expect(
        contrastRatio(preset.tokens.textPrimary, preset.tokens.bgEditor)
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(preset.tokens.textPrimary, preset.tokens.bgApp)
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(preset.tokens.textSecondary, preset.tokens.bgEditor)
      ).toBeGreaterThanOrEqual(3.2);
      expect(
        contrastRatio(preset.tokens.textSecondary, preset.tokens.bgApp)
      ).toBeGreaterThanOrEqual(3.2);
    }
  });

  it("normalizes hex inputs, computes contrast ratios, and fixes inaccessible tokens safely", () => {
    expect(normalizeHexColor("#ABC")).toBe("#aabbcc");
    expect(normalizeHexColor("18181B")).toBe("#18181b");
    expect(normalizeHexColor("  #ffffffaa ")).toBe("#ffffff");
    expect(normalizeHexColor("rgb(24, 24, 27)")).toBe("#18181b");
    expect(normalizeHexColor("not-a-color")).toBeNull();
    expect(normalizeHexColor(null)).toBeNull();

    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 1);
    expect(contrastRatio("not-hex", "#ffffff")).toBe(1);

    const fixedLight = ensureAccessibleThemeTokens(
      {
        bgApp: "#ffffff",
        bgEditor: "#fbf7f0",
        textPrimary: "#d6d3cd",
        textSecondary: "#e5e0d8",
        accent: "#facc15",
        accentFg: "#ffffff",
      },
      "light"
    );
    expect(
      contrastRatio(fixedLight.textPrimary, fixedLight.bgEditor)
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(fixedLight.textSecondary, fixedLight.bgEditor)
    ).toBeGreaterThanOrEqual(3.2);
    expect(
      contrastRatio(fixedLight.accentFg, fixedLight.accent)
    ).toBeGreaterThanOrEqual(4.5);

    const fixedDark = ensureAccessibleThemeTokens(
      {
        bgApp: "#1a1b26",
        bgEditor: "#1a1b26",
        textPrimary: "#24283b",
        textSecondary: "#24283b",
      },
      "dark"
    );
    expect(
      contrastRatio(fixedDark.textPrimary, fixedDark.bgEditor)
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(fixedDark.textSecondary, fixedDark.bgEditor)
    ).toBeGreaterThanOrEqual(3.2);

    // Malformed partial input never throws
    const fallback = ensureAccessibleThemeTokens(
      { bgApp: "invalid", textPrimary: 123 as unknown as string },
      "dark"
    );
    expect(contrastRatio(fallback.textPrimary, fallback.bgApp)).toBeGreaterThanOrEqual(
      4.5
    );
  });

  it("applies --he-* CSS variables, resolves fallback, and round-trips JSON import/export", () => {
    const tokyo = resolveAppTheme("tokyo-night");
    applyAppTheme(tokyo);

    expect(document.documentElement.dataset.appTheme).toBe("tokyo-night");
    expect(document.documentElement.dataset.themeMode).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
    for (const [tokenKey, cssVar] of Object.entries(THEME_TOKEN_CSS_VAR_MAP) as Array<
      [keyof AppThemeTokens, string]
    >) {
      expect(document.documentElement.style.getPropertyValue(cssVar)).toBe(
        tokyo.tokens[tokenKey]
      );
    }

    expect(resolveAppTheme("non-existent-id").id).toBe("paper-light");

    const exported = exportThemeToJson(tokyo);
    const imported = parseImportedThemeJson(exported);
    expect(imported.source).toBe("imported");
    expect(imported.mode).toBe("dark");
    expect(imported.tokens).toEqual(tokyo.tokens);

    // Low-contrast imported JSON is automatically repaired
    const repaired = parseImportedThemeJson(
      JSON.stringify({
        name: "Low Contrast Import",
        mode: "light",
        tokens: {
          bgApp: "#fff",
          bgEditor: "#fff",
          textPrimary: "#eee",
          textSecondary: "#ddd",
        },
      })
    );
    expect(
      contrastRatio(repaired.tokens.textPrimary, repaired.tokens.bgEditor)
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(repaired.tokens.textSecondary, repaired.tokens.bgEditor)
    ).toBeGreaterThanOrEqual(3.2);

    expect(() => parseImportedThemeJson("{invalid")).toThrow();
    expect(() => parseImportedThemeJson(JSON.stringify({ tokens: {} }))).toThrow();
  });

  it("generates an accessible AI theme from stream events and supports cancellation", async () => {
    await expect(
      generateThemeWithAi({
        prompt: "Warm sage paper",
        aiSettings: { ...DEFAULT_AI_SETTINGS, apiKey: "" },
      })
    ).rejects.toThrow();

    let streamListener: ((ev: AiStreamEvent) => void) | null = null;
    vi.spyOn(aiApi, "listenAiStream").mockImplementation(async (fn) => {
      streamListener = fn;
      return () => {
        streamListener = null;
      };
    });
    vi.spyOn(aiApi, "aiRunPrompt").mockImplementation(async (req) => {
      const id = req.requestId ?? "req-theme-1";
      queueMicrotask(() => {
        streamListener?.({
          requestId: id,
          kind: "delta",
          text: "```json\n" +
            JSON.stringify({
              name: "鼠尾草护眼",
              nameEn: "Sage Paper",
              mode: "light",
              recommendedCodeTheme: "atom-one-light",
              tokens: {
                bgApp: "#f2f5f0",
                bgSidebar: "#e9eee6",
                bgEditor: "#f2f5f0",
                bgElevated: "#fafcf9",
                bgMuted: "#e2e8de",
                bgHover: "#d6dfd0",
                borderSubtle: "#d3dccd",
                borderStrong: "#b8c5b0",
                textPrimary: "#c5cec0", // intentionally low-contrast to verify auto-fix
                textSecondary: "#4b5945",
                textMuted: "#687761",
                accent: "#3d6b47",
                accentFg: "#ffffff",
                link: "#2f6b4f",
                codeBg: "#e2e8de",
                inlineCodeText: "#9f3a22",
                terminalBg: "#e9eee6",
                selection: "#cde2cf",
              },
            }) +
            "\n```",
          done: false,
        });
        streamListener?.({
          requestId: id,
          kind: "done",
          text: "",
          done: true,
        });
      });
      return id;
    });

    const aiTheme = await generateThemeWithAi({
      prompt: "柔和鼠尾草浅色",
      aiSettings: { ...DEFAULT_AI_SETTINGS, apiKey: "sk-test-key" },
    });

    expect(aiTheme.source).toBe("ai");
    expect(aiTheme.name).toBe("鼠尾草护眼");
    expect(aiTheme.nameEn).toBe("Sage Paper");
    expect(
      contrastRatio(aiTheme.tokens.textPrimary, aiTheme.tokens.bgEditor)
    ).toBeGreaterThanOrEqual(4.5);

    // Cancellation calls aiCancelPrompt
    const cancelSpy = vi
      .spyOn(aiApi, "aiCancelPrompt")
      .mockResolvedValue(true);
    vi.spyOn(aiApi, "aiRunPrompt").mockImplementation(async (req) => {
      return req.requestId ?? "req-cancel-1";
    });
    const controller = new AbortController();
    const pending = generateThemeWithAi({
      prompt: "Cancel me",
      aiSettings: { ...DEFAULT_AI_SETTINGS, apiKey: "sk-test-key" },
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(cancelSpy).toHaveBeenCalled();
  });

  it("renders ThemeSettingsSection, syncs codeTheme, saves/deletes custom themes, and updates store", async () => {
    const patches: Partial<EditorPreferences>[] = [];

    function Harness() {
      const [prefs, setPrefs] = useState<EditorPreferences>(DEFAULT_EDITOR_PREFS);
      return (
        <ThemeSettingsSection
          locale="zh-CN"
          editorPrefs={prefs}
          onEditorPrefsChange={(patch) => {
            patches.push(patch);
            setPrefs((prev) => ({ ...prev, ...patch }));
          }}
          aiSettings={{ ...DEFAULT_AI_SETTINGS, apiKey: "sk-demo" }}
        />
      );
    }

    await act(async () => {
      root.render(<Harness />);
    });

    // All 8 built-in cards render
    for (const preset of BUILTIN_APP_THEMES) {
      expect(
        container.querySelector(`[data-theme-card="${preset.id}"]`)
      ).not.toBeNull();
    }

    // Selecting Tokyo Night updates appThemeId and codeTheme when sync is on
    const tokyoCard = container.querySelector<HTMLButtonElement>(
      '[data-theme-card="tokyo-night"]'
    )!;
    await act(async () => {
      tokyoCard.click();
    });
    expect(patches[0]).toEqual({
      appThemeId: "tokyo-night",
      codeTheme: "atom-one-dark",
    });

    // Toggle sync off, then pick warm-paper -> codeTheme not changed
    const syncSwitch = container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="同步代码块配色"]'
    )!;
    await act(async () => {
      syncSwitch.click();
    });
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-theme-card="warm-paper"]')!
        .click();
    });
    expect(patches[1]).toEqual({ appThemeId: "warm-paper" });

    // Import JSON via ThemeSettingsSection UI and delete the imported custom theme
    const importToggleBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.includes("导入 JSON")
    )!;
    await act(async () => {
      importToggleBtn.click();
    });
    const textarea = container.querySelector("textarea")!;
    const proto = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value"
    );
    await act(async () => {
      proto?.set?.call(
        textarea,
        JSON.stringify({
          id: "ui-imported-theme",
          name: "UI 导入主题",
          nameEn: "UI Imported Theme",
          mode: "light",
          tokens: BUILTIN_APP_THEMES[1].tokens,
        })
      );
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      textarea.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const applyImportBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.includes("导入并应用")
    )!;
    await act(async () => {
      applyImportBtn.click();
    });

    expect(
      container.querySelector('[data-theme-card="ui-imported-theme"]')
    ).not.toBeNull();
    const deleteBtn = container.querySelector<HTMLButtonElement>(
      '[data-delete-theme="ui-imported-theme"]'
    )!;
    await act(async () => {
      deleteBtn.click();
    });
    expect(
      container.querySelector('[data-theme-card="ui-imported-theme"]')
    ).toBeNull();

    // Store helpers saveCustomTheme & deleteCustomTheme
    const custom: CustomAppTheme = {
      ...BUILTIN_APP_THEMES[1],
      id: "custom-store-theme",
      name: "Store Custom",
      nameEn: "Store Custom",
      source: "custom",
      createdAt: Date.now(),
    };
    useAppStore.getState().saveCustomTheme(custom, true);
    expect(useAppStore.getState().editorPrefs.appThemeId).toBe(
      "custom-store-theme"
    );
    expect(
      useAppStore.getState().editorPrefs.customThemes?.some(
        (t) => t.id === "custom-store-theme"
      )
    ).toBe(true);

    useAppStore.getState().deleteCustomTheme("custom-store-theme");
    expect(useAppStore.getState().editorPrefs.appThemeId).toBe("paper-light");
    expect(
      useAppStore.getState().editorPrefs.customThemes?.some(
        (t) => t.id === "custom-store-theme"
      )
    ).toBe(false);
  });

  it("preserves CodeMirror EditorView instance and undo history across theme switches", async () => {
    const editorRef = createRef<MarkdownEditorHandle>();

    await act(async () => {
      root.render(
        <MarkdownEditor
          ref={editorRef}
          value="Initial line"
          onChange={() => {}}
          tabId="theme-preserve-tab"
        />
      );
    });

    const initialEl = container.querySelector<HTMLElement>(".cm-editor");
    const initialView = EditorView.findFromDOM(initialEl!);
    expect(initialView).not.toBeNull();

    await act(async () => {
      initialView!.dispatch({
        changes: {
          from: initialView!.state.doc.length,
          insert: "\nTyped with undo preserved",
        },
        selection: { anchor: 5 },
      });
    });

    // Switch through multiple light and dark themes via applyAppTheme
    await act(async () => {
      applyAppTheme(resolveAppTheme("tokyo-night"));
    });
    await act(async () => {
      applyAppTheme(resolveAppTheme("warm-paper"));
    });
    await act(async () => {
      applyAppTheme(resolveAppTheme("github-dark"));
    });

    const afterEl = container.querySelector<HTMLElement>(".cm-editor");
    const afterView = EditorView.findFromDOM(afterEl!);

    expect(afterEl).toBe(initialEl);
    expect(afterView).toBe(initialView);
    expect(editorRef.current?.getView()).toBe(initialView);
    expect(afterView!.state.doc.toString()).toContain("Typed with undo preserved");
    expect(afterView!.state.selection.main.anchor).toBe(5);

    let undone = false;
    await act(async () => {
      undone = undo(afterView!);
    });
    expect(undone).toBe(true);
    expect(afterView!.state.doc.toString()).toBe("Initial line");
  });
});
