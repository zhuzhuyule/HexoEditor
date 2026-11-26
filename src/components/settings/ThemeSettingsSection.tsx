import {
  Check,
  Copy,
  Download,
  Loader2,
  Palette,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { generateThemeWithAi } from "@/lib/theme/aiTheme";
import {
  exportThemeToJson,
  parseImportedThemeJson,
  resolveAppTheme,
} from "@/lib/theme/applyTheme";
import { BUILTIN_APP_THEMES, DEFAULT_APP_THEME_ID } from "@/lib/theme/presets";
import { cn } from "@/lib/utils";
import type { Locale } from "@/types";
import type { AiSettings, DiscoveredAgent } from "@/types/ai";
import { DEFAULT_AI_SETTINGS } from "@/types/ai";
import type { EditorPreferences } from "@/types/settings";
import type { AppThemePreset, CustomAppTheme } from "@/types/theme";

export interface ThemeSettingsSectionProps {
  locale: Locale;
  editorPrefs: EditorPreferences;
  onEditorPrefsChange: (patch: Partial<EditorPreferences>) => void;
  aiSettings?: AiSettings;
  discoveredAgents?: DiscoveredAgent[];
}

export function ThemeSettingsSection({
  locale,
  editorPrefs,
  onEditorPrefsChange,
  aiSettings = DEFAULT_AI_SETTINGS,
  discoveredAgents = [],
}: ThemeSettingsSectionProps) {
  const isEn = locale === "en-US";
  const customThemes = editorPrefs.customThemes ?? [];
  const activeTheme = resolveAppTheme(editorPrefs.appThemeId, customThemes);

  const [linkCodeTheme, setLinkCodeTheme] = useState(true);
  const [aiPrompt, setAiPrompt] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);

  const [jsonPanelOpen, setJsonPanelOpen] = useState(false);
  const [importJsonText, setImportJsonText] = useState("");
  const [copiedJson, setCopiedJson] = useState(false);

  const abortControllerRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const applyThemeSelection = (theme: AppThemePreset) => {
    onEditorPrefsChange({
      appThemeId: theme.id,
      ...(linkCodeTheme ? { codeTheme: theme.recommendedCodeTheme } : {}),
    });
  };

  const upsertAndApplyCustomTheme = (theme: CustomAppTheme) => {
    const filtered = customThemes.filter((t) => t.id !== theme.id);
    const nextCustomThemes = [theme, ...filtered].slice(0, 50);
    onEditorPrefsChange({
      appThemeId: theme.id,
      customThemes: nextCustomThemes,
      ...(linkCodeTheme ? { codeTheme: theme.recommendedCodeTheme } : {}),
    });
  };

  const handleDeleteCustomTheme = (themeId: string) => {
    const nextCustomThemes = customThemes.filter((t) => t.id !== themeId);
    onEditorPrefsChange({
      customThemes: nextCustomThemes,
      ...(editorPrefs.appThemeId === themeId
        ? { appThemeId: DEFAULT_APP_THEME_ID }
        : {}),
    });
  };

  const handleGenerateAiTheme = async () => {
    const prompt = aiPrompt.trim();
    if (!prompt || isGenerating) return;

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsGenerating(true);
    setStatusMessage(null);
    try {
      const generated = await generateThemeWithAi({
        prompt,
        aiSettings,
        discoveredAgents,
        locale,
        signal: controller.signal,
      });
      upsertAndApplyCustomTheme(generated);
      setAiPrompt("");
      setStatusMessage({
        tone: "success",
        text: isEn
          ? `Generated and applied "${generated.nameEn}".`
          : `已生成并应用主题「${generated.name}」。`,
      });
    } catch (err) {
      setStatusMessage({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setIsGenerating(false);
    }
  };

  const handleCancelGeneration = () => {
    abortControllerRef.current?.abort();
  };

  const handleCopyCurrentJson = async () => {
    const json = exportThemeToJson(activeTheme);
    setImportJsonText(json);
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(json);
      }
      setCopiedJson(true);
      setStatusMessage({
        tone: "success",
        text: isEn
          ? `Copied "${activeTheme.nameEn}" JSON to clipboard.`
          : `已复制「${activeTheme.name}」的 JSON 配置。`,
      });
      setTimeout(() => setCopiedJson(false), 1800);
    } catch {
      setJsonPanelOpen(true);
      setStatusMessage({
        tone: "success",
        text: isEn
          ? "Theme JSON populated below for manual copy."
          : "已在下方填入当前主题 JSON，可手动复制。",
      });
    }
  };

  const handleImportJson = () => {
    setStatusMessage(null);
    try {
      const imported = parseImportedThemeJson(importJsonText);
      upsertAndApplyCustomTheme(imported);
      setImportJsonText("");
      setJsonPanelOpen(false);
      setStatusMessage({
        tone: "success",
        text: isEn
          ? `Imported and applied "${imported.nameEn}".`
          : `已导入并应用主题「${imported.name}」。`,
      });
    } catch (err) {
      setStatusMessage({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const raw = await file.text();
      const imported = parseImportedThemeJson(raw);
      upsertAndApplyCustomTheme(imported);
      setJsonPanelOpen(false);
      setStatusMessage({
        tone: "success",
        text: isEn
          ? `Imported "${imported.nameEn}" from file.`
          : `已从文件导入并应用主题「${imported.name}」。`,
      });
    } catch (err) {
      setStatusMessage({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const renderPaletteDots = (theme: AppThemePreset) => {
    const dots = [
      theme.tokens.bgApp,
      theme.tokens.bgSidebar,
      theme.tokens.accent,
      theme.tokens.textPrimary,
    ];
    return (
      <span className="inline-flex items-center gap-1" aria-hidden="true">
        {dots.map((color, idx) => (
          <span
            key={idx}
            data-theme-swatch="true"
            className="h-2.5 w-2.5 rounded-full border border-black/10"
            style={{ backgroundColor: color }}
          />
        ))}
      </span>
    );
  };

  return (
    <div className="mb-4 space-y-3 border-b border-zinc-100 pb-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-1.5">
          <Palette className="h-3.5 w-3.5 text-zinc-500" />
          <span className="text-xs font-semibold text-zinc-800">
            {isEn ? "Theme & Skin" : "界面主题与皮肤"}
          </span>
        </div>
        <label className="inline-flex items-center gap-2 text-[11px] text-zinc-500 cursor-pointer select-none">
          <span>{isEn ? "Sync code theme" : "同步代码块配色"}</span>
          <Switch
            aria-label={isEn ? "Sync code theme" : "同步代码块配色"}
            checked={linkCodeTheme}
            onCheckedChange={setLinkCodeTheme}
          />
        </label>
      </div>

      {/* Built-in Theme Presets */}
      <div
        role="group"
        aria-label={isEn ? "Built-in themes" : "内置主题预设"}
        className="grid grid-cols-2 gap-2"
      >
        {BUILTIN_APP_THEMES.map((preset) => {
          const isActive = activeTheme.id === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              data-theme-card={preset.id}
              aria-pressed={isActive}
              onClick={() => applyThemeSelection(preset)}
              className={cn(
                "flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors cursor-pointer",
                isActive
                  ? "border-zinc-900 bg-zinc-50/90 ring-1 ring-zinc-900/15"
                  : "border-zinc-200/80 bg-white hover:border-zinc-300 hover:bg-zinc-50/60"
              )}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-xs font-medium text-zinc-900">
                    {isEn ? preset.nameEn : preset.name}
                  </span>
                  <span className="shrink-0 rounded bg-zinc-100 px-1 py-0.5 text-[9.5px] font-medium text-zinc-500">
                    {preset.mode === "dark"
                      ? isEn
                        ? "Dark"
                        : "深色"
                      : isEn
                        ? "Light"
                        : "浅色"}
                  </span>
                </div>
                <div className="mt-1.5 flex items-center gap-2">
                  {renderPaletteDots(preset)}
                </div>
              </div>
              {isActive && (
                <Check className="h-3.5 w-3.5 shrink-0 text-zinc-900" />
              )}
            </button>
          );
        })}
      </div>

      {/* Custom & AI Themes */}
      {customThemes.length > 0 && (
        <div className="space-y-1.5 pt-1">
          <div className="text-[11px] font-medium text-zinc-500">
            {isEn ? "Custom & AI Themes" : "自定义与 AI 主题"}
          </div>
          <div className="grid grid-cols-2 gap-2">
            {customThemes.map((custom) => {
              const isActive = activeTheme.id === custom.id;
              return (
                <div
                  key={custom.id}
                  className={cn(
                    "flex items-center justify-between gap-1.5 rounded-lg border px-2.5 py-1.5 transition-colors",
                    isActive
                      ? "border-zinc-900 bg-zinc-50/90 ring-1 ring-zinc-900/15"
                      : "border-zinc-200/80 bg-white hover:border-zinc-300"
                  )}
                >
                  <button
                    type="button"
                    data-theme-card={custom.id}
                    aria-pressed={isActive}
                    onClick={() => applyThemeSelection(custom)}
                    className="min-w-0 flex-1 text-left cursor-pointer"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-zinc-900">
                        {isEn ? custom.nameEn : custom.name}
                      </span>
                      <span className="shrink-0 rounded bg-zinc-100 px-1 py-0.5 text-[9.5px] font-medium uppercase text-zinc-500">
                        {custom.source === "ai" ? "AI" : "JSON"}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-1.5">
                      {renderPaletteDots(custom)}
                    </div>
                  </button>
                  <button
                    type="button"
                    data-delete-theme={custom.id}
                    aria-label={
                      isEn ? `Delete ${custom.nameEn}` : `删除 ${custom.name}`
                    }
                    onClick={() => handleDeleteCustomTheme(custom.id)}
                    className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-red-600 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* AI Theme Generator */}
      <div className="rounded-lg border border-zinc-200/80 bg-zinc-50/60 p-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-700">
            <Sparkles className="h-3.5 w-3.5 text-zinc-500" />
            <span>{isEn ? "AI Theme Generator" : "AI 一键生成配色"}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => void handleCopyCurrentJson()}
              title={isEn ? "Copy current theme JSON" : "导出当前主题 JSON"}
            >
              {copiedJson ? (
                <Check className="h-3 w-3" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              {isEn ? "Export JSON" : "导出 JSON"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => setJsonPanelOpen((v) => !v)}
            >
              <Upload className="h-3 w-3" />
              {isEn ? "Import JSON" : "导入 JSON"}
            </Button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Input
            aria-label={isEn ? "AI theme prompt" : "AI 主题描述"}
            value={aiPrompt}
            onChange={(e) => setAiPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleGenerateAiTheme();
              }
            }}
            placeholder={
              isEn
                ? 'Describe style, e.g. "Warm sage paper" or "Rose Pine Dawn"'
                : "输入风格描述，如「柔和护眼暖灰」或「Rose Pine 浅色」"
            }
            className="h-7 flex-1 text-xs"
            disabled={isGenerating}
          />
          {isGenerating ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleCancelGeneration}
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {isEn ? "Cancel" : "取消"}
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              disabled={!aiPrompt.trim()}
              onClick={() => void handleGenerateAiTheme()}
            >
              <Sparkles className="h-3.5 w-3.5" />
              {isEn ? "Generate" : "生成"}
            </Button>
          )}
        </div>

        {/* JSON Import / Paste Box */}
        {jsonPanelOpen && (
          <div className="space-y-2 border-t border-zinc-200/70 pt-2">
            <textarea
              aria-label={isEn ? "Theme JSON input" : "主题 JSON 内容"}
              value={importJsonText}
              onChange={(e) => setImportJsonText(e.target.value)}
              rows={4}
              placeholder={
                isEn
                  ? 'Paste theme JSON ({ "name": "...", "mode": "light", "tokens": { ... } })'
                  : '粘贴主题 JSON（包含 name、mode、tokens 等字段）'
              }
              className="w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-[11px] text-zinc-800 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none"
            />
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={(e) => void handleImportFile(e)}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Download className="h-3 w-3" />
                  {isEn ? "From File" : "选择文件"}
                </Button>
              </div>
              <Button
                type="button"
                size="xs"
                disabled={!importJsonText.trim()}
                onClick={handleImportJson}
              >
                {isEn ? "Import & Apply" : "导入并应用"}
              </Button>
            </div>
          </div>
        )}

        {statusMessage && (
          <div
            role={statusMessage.tone === "error" ? "alert" : "status"}
            className={cn(
              "rounded-md px-2.5 py-1.5 text-[11px] leading-snug",
              statusMessage.tone === "error"
                ? "border border-red-200 bg-red-50 text-red-700"
                : "border border-emerald-200 bg-emerald-50 text-emerald-700"
            )}
          >
            {statusMessage.text}
          </div>
        )}
      </div>
    </div>
  );
}
