import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AiAssistantDrawer,
  resolveActiveAiProvider,
} from "@/components/ai/AiAssistantDrawer";
import { SettingsDialog } from "@/components/settings/SettingsDialog";
import {
  classifyModelTier,
  rankRecommendedModels,
  resolveEffectiveModelSelection,
} from "@/lib/ai/models";
import * as aiApi from "@/lib/tauri/aiApi";
import { useAiModelCatalogStore } from "@/stores/useAiModelCatalogStore";
import {
  DEFAULT_AI_SETTINGS,
  type AiModelListResult,
  type AiSettings,
  type DiscoveredAgent,
} from "@/types/ai";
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

const SAMPLE_AGENTS: DiscoveredAgent[] = [
  {
    id: "antigravity",
    label: "Antigravity (ACP)",
    executable: "/Users/test/.local/bin/agy",
    args: ["acp", "--stdio", "--disable-telemetry"],
    protocol: "acp",
    version: "1.5.21",
  },
  {
    id: "opencode",
    label: "OpenCode (ACP / 免费额度)",
    executable: "/Users/test/.opencode/bin/opencode",
    args: ["acp"],
    protocol: "acp",
    version: "2.2.5",
  },
];

describe("ACP Integration v1.2.0: Free-First 4-Tier Model Ranking, Query/Cancel & Per-Provider Selection", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    useAiModelCatalogStore.getState().reset();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it("classifies, ranks Free-First 4 tiers, and never overwrites explicit user model selection", () => {
    expect(classifyModelTier("opencode/deepseek-v4.1-flash-free")).toBe("free");
    expect(classifyModelTier("ollama/qwen3:8b")).toBe("free");
    expect(classifyModelTier("openrouter/meta-llama-4:free")).toBe("free");
    expect(classifyModelTier("anthropic/claude-haiku-5-5")).toBe("fast_included");
    expect(classifyModelTier("claude-sonnet-5-5-high")).toBe("advanced");
    expect(classifyModelTier("gemini-pro-orchestrator-neon")).toBe("advanced");
    expect(classifyModelTier("anthropic/claude-sonnet-5-5")).toBe("standard");

    const ranked = rankRecommendedModels(
      [
        "anthropic/claude-opus-5-5-high",
        "anthropic/claude-sonnet-5-5",
        "opencode/beam-free",
        "ollama/qwen3:8b",
      ],
      { defaultModelId: "anthropic/claude-sonnet-5-5" }
    );

    expect(ranked[0].id).toBe("opencode/beam-free");
    expect(ranked[0].tier).toBe("free");
    expect(ranked[1].id).toBe("ollama/qwen3:8b");
    expect(ranked[1].isLocal).toBe(true);
    expect(ranked[2].id).toBe("anthropic/claude-sonnet-5-5");
    expect(ranked[2].tier).toBe("fast_included");
    expect(ranked[3].id).toBe("anthropic/claude-opus-5-5-high");
    expect(ranked[3].tier).toBe("advanced");

    // Unlisted user selection is preserved
    const resolved = resolveEffectiveModelSelection(ranked, {
      userSelectedModelId: "custom/my-saved-model",
      cliDefaultModelId: "anthropic/claude-sonnet-5-5",
      preferFreeWhenUnset: true,
    });
    expect(resolved.effectiveModelId).toBe("custom/my-saved-model");
    expect(resolved.source).toBe("user_selected");
    expect(resolved.isUnlistedUserSelection).toBe(true);
  });

  it("supports querying, selecting, invoking, and cancelling model queries per ACP agent in AiAssistantDrawer", async () => {
    vi.spyOn(aiApi, "buildSiteAiContext").mockResolvedValue({
      engine: "hexo",
      siteTitle: "Blog",
      language: "zh-CN",
      permalink: ":title/",
      postAssetFolder: true,
      theme: "next",
      markdownConfig: { breaks: false, mathEnabled: false, mermaidEnabled: false },
      enabledThemeTags: [],
      existingCategories: [],
      existingTags: [],
      activeDoc: null,
    });
    vi.spyOn(aiApi, "listSitePrompts").mockResolvedValue([]);
    vi.spyOn(aiApi, "listenAiStream").mockResolvedValue(() => {});
    vi.spyOn(aiApi, "listenAiPermissionRequest").mockResolvedValue(() => {});

    let resolvePendingAgyQuery: ((res: AiModelListResult) => void) | null = null;
    const listModelsSpy = vi
      .spyOn(aiApi, "aiListModels")
      .mockImplementation(async (provider) => {
        if (provider.executable?.includes("opencode")) {
          return {
            ok: true,
            cancelled: false,
            provider: "opencode",
            source: "cli_probe",
            defaultModelId: null,
            models: rankRecommendedModels([
              "anthropic/claude-opus-5-5-high",
              "opencode/beam-free",
              "ollama/qwen3:8b",
            ]),
            supportsManualInput: true,
            message: "Loaded 3 models",
            latencyMs: 32,
          };
        }
        return new Promise<AiModelListResult>((resolve) => {
          resolvePendingAgyQuery = resolve;
        });
      });

    const cancelModelQuerySpy = vi
      .spyOn(aiApi, "aiCancelModelQuery")
      .mockResolvedValue(true);
    const runPromptSpy = vi
      .spyOn(aiApi, "aiRunPrompt")
      .mockResolvedValue("req-model-1");

    function DrawerHarness() {
      const [settings, setSettings] = useState<AiSettings>({
        ...DEFAULT_AI_SETTINGS,
        selectedProviderKey: "agent:opencode",
        providerModels: {},
      });
      return (
        <AiAssistantDrawer
          open
          onOpenChange={() => {}}
          locale="zh-CN"
          aiSettings={settings}
          onAiSettingsChange={(patch) =>
            setSettings((prev) => ({ ...prev, ...patch }))
          }
          discoveredAgents={SAMPLE_AGENTS}
          activeSiteRoot="/blog"
          activeDocPath="/blog/source/_posts/test.md"
          documentContent={"---\ntitle: Test\n---\n\nHello world"}
          selectionText=""
          hasSelection={false}
          terminalLogs={[]}
          onOpenAiSettings={() => {}}
          onApplyTextToEditor={() => {}}
          onApplyFrontMatter={() => {}}
        />
      );
    }

    await act(async () => {
      root.render(<DrawerHarness />);
    });

    // 1. Query OpenCode models
    const queryBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="drawer-ai-model-query-btn"]'
    )!;
    await act(async () => {
      queryBtn.click();
    });

    expect(listModelsSpy).toHaveBeenCalledTimes(1);
    const modelSelect = container.querySelector<HTMLSelectElement>(
      '[data-testid="drawer-ai-model-select"]'
    )!;
    const optionValues = Array.from(modelSelect.options).map((o) => o.value);
    expect(optionValues[0]).toBe("");
    expect(optionValues[1]).toBe("opencode/beam-free");
    expect(optionValues[2]).toBe("ollama/qwen3:8b");
    expect(optionValues[3]).toBe("anthropic/claude-opus-5-5-high");

    // 2. Select Free model and invoke prompt -> passes selected model to backend
    await act(async () => {
      modelSelect.value = "opencode/beam-free";
      modelSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(modelSelect.value).toBe("opencode/beam-free");

    const polishBtn = container.querySelector<HTMLButtonElement>(
      '[data-ai-action="polish"]'
    )!;
    await act(async () => {
      polishBtn.click();
    });
    expect(runPromptSpy).toHaveBeenCalledTimes(1);
    expect(runPromptSpy.mock.calls[0][0].provider.model).toBe(
      "opencode/beam-free"
    );

    // 3. Switch to Antigravity ACP, start query, then cancel query mid-flight
    const providerSelect = container.querySelector<HTMLSelectElement>(
      '[data-testid="ai-provider-select"]'
    )!;
    await act(async () => {
      providerSelect.value = "agent:antigravity";
      providerSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });

    const agyQueryBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="drawer-ai-model-query-btn"]'
    )!;
    await act(async () => {
      agyQueryBtn.click();
    });

    const cancelBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="drawer-ai-model-cancel-query-btn"]'
    )!;
    expect(cancelBtn).not.toBeNull();
    await act(async () => {
      cancelBtn.click();
    });
    expect(cancelModelQuerySpy).toHaveBeenCalledTimes(1);
    expect(
      container.querySelector('[data-testid="drawer-ai-model-query-btn"]')
    ).not.toBeNull();

    // Resolve stale promise to confirm it doesn't corrupt cancelled state
    await act(async () => {
      resolvePendingAgyQuery?.({
        ok: false,
        cancelled: true,
        provider: "antigravity",
        source: "acp_session_new",
        defaultModelId: null,
        models: [],
        supportsManualInput: true,
        message: "Model query cancelled",
        latencyMs: 5,
      });
    });
  });

  it("supports API mode model querying & selection in SettingsDialog and resolves providerModels", async () => {
    vi.spyOn(aiApi, "aiListModels").mockResolvedValue({
      ok: true,
      cancelled: false,
      provider: "openai_compatible",
      source: "api",
      defaultModelId: null,
      models: rankRecommendedModels([
        "deepseek/deepseek-r1:free",
        "gpt-4o-mini",
        "o3-high",
      ]),
      supportsManualInput: true,
      message: "Loaded 3 models",
      latencyMs: 40,
    });

    function SettingsHarness() {
      const [aiSettings, setAiSettings] = useState<AiSettings>({
        ...DEFAULT_AI_SETTINGS,
        apiKey: "sk-test-123",
      });
      return (
        <SettingsDialog
          open
          onOpenChange={() => {}}
          locale="zh-CN"
          initialSection="ai"
          onLocaleChange={() => {}}
          autoSave
          onAutoSaveChange={() => {}}
          editorPrefs={DEFAULT_EDITOR_PREFS}
          onEditorPrefsChange={() => {}}
          showLineNumbers={false}
          onShowLineNumbersChange={() => {}}
          showToolbar={false}
          onShowToolbarChange={() => {}}
          syncScroll
          onSyncScrollChange={() => {}}
          enableHexoTags
          onEnableHexoTagsChange={() => {}}
          imageBed={DEFAULT_IMAGE_BED_SETTINGS}
          onImageBedChange={() => {}}
          aiSettings={aiSettings}
          onAiSettingsChange={(patch) =>
            setAiSettings((prev) => ({ ...prev, ...patch }))
          }
          discoveredAgents={SAMPLE_AGENTS}
          onRefreshAgents={async () => SAMPLE_AGENTS}
        />
      );
    }

    await act(async () => {
      root.render(<SettingsHarness />);
    });

    const apiQueryBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="settings-api-model-query-btn"]'
    )!;
    await act(async () => {
      apiQueryBtn.click();
    });

    const apiSelect = document.body.querySelector<HTMLSelectElement>(
      '[data-testid="settings-api-model-select"]'
    )!;
    await act(async () => {
      apiSelect.value = "deepseek/deepseek-r1:free";
      apiSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });

    const modelInput = document.body.querySelector<HTMLInputElement>(
      "#settings-ai-model"
    )!;
    expect(modelInput.value).toBe("deepseek/deepseek-r1:free");

    // Verify resolveActiveAiProvider picks up agent-specific model from providerModels
    const resolved = resolveActiveAiProvider(
      {
        ...DEFAULT_AI_SETTINGS,
        selectedProviderKey: "agent:antigravity",
        providerModels: {
          "agent:antigravity": "gemini-4-neon-medium",
        },
      },
      SAMPLE_AGENTS
    );
    expect(resolved.mode).toBe("acp");
    expect(resolved.model).toBe("gemini-4-neon-medium");
  });
});
